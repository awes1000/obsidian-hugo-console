import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  EDITABLE_ROOT_DIRS,
  ROOT_CONFIG_FILENAMES,
  buildSiteProfile,
  classifyVaultPath,
  detectConfigFormat,
  isEditableServerPath,
  isEditableVaultDir,
  isEditableVaultPath,
  normalizeRelativePath,
  serverPathToVaultPath,
  validateHugoConfig,
  vaultPathToServerPath,
  type FileManifestEntry,
  type HugoSiteProfile,
  type SiteConfigFileInput
} from '@hugo-console/shared';

export class StoreError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number,
    public readonly code: string,
    public readonly details?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'StoreError';
  }
}

interface HashCacheEntry {
  mtimeMs: number;
  size: number;
  sha256: string;
}

export function sha256Hex(data: Buffer): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

export class HugoFileStore {
  private readonly srcDir: string;
  private readonly hashCache = new Map<string, HashCacheEntry>();

  constructor(srcDir: string) {
    this.srcDir = path.resolve(srcDir);
  }

  getSrcDir(): string {
    return this.srcDir;
  }

  resolveSafeServerPath(vaultPath: string): { vaultPath: string; serverPath: string; absPath: string } {
    const normVault = normalizeRelativePath(vaultPath);
    if (!normVault || !isEditableVaultPath(normVault)) {
      throw new StoreError(`Path is not in editable Hugo categories: ${vaultPath}`, 400, 'INVALID_PATH');
    }
    const serverPath = vaultPathToServerPath(normVault);
    if (!serverPath) {
      throw new StoreError(`Cannot map vault path to server path: ${vaultPath}`, 400, 'INVALID_PATH');
    }
    const absPath = this.assertInsideSrc(serverPath);
    return { vaultPath: normVault, serverPath, absPath };
  }

  resolveSafeServerDir(vaultDir: string): { vaultDir: string; serverDir: string; absPath: string } {
    const normDir = normalizeRelativePath(vaultDir);
    if (!normDir || !isEditableVaultDir(normDir)) {
      throw new StoreError(`Directory is not editable or cannot be moved: ${vaultDir}`, 400, 'INVALID_DIR');
    }
    const absPath = this.assertInsideSrc(normDir);
    return { vaultDir: normDir, serverDir: normDir, absPath };
  }

  private assertInsideSrc(relServerPath: string): string {
    const abs = path.resolve(this.srcDir, relServerPath);
    const rel = path.relative(this.srcDir, abs);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new StoreError('Path escapes Hugo source directory', 403, 'PATH_TRAVERSAL');
    }
    return abs;
  }

  async discoverSections(): Promise<string[]> {
    const contentDir = path.join(this.srcDir, 'content');
    try {
      const entries = await fs.readdir(contentDir, { withFileTypes: true });
      return entries
        .filter((e) => e.isDirectory() && !e.name.startsWith('.') && e.name !== 'tags' && e.name !== 'categories')
        .map((e) => e.name)
        .sort();
    } catch {
      return [];
    }
  }

  async getSiteProfile(): Promise<HugoSiteProfile> {
    const configInputs: SiteConfigFileInput[] = [];

    // 1. Root config files (hugo.yaml, hugo.toml, config.yaml, etc.)
    for (const filename of ROOT_CONFIG_FILENAMES) {
      const abs = path.join(this.srcDir, filename);
      try {
        const content = await fs.readFile(abs, 'utf8');
        configInputs.push({ path: `config/${filename}`, content });
      } catch {
        // file does not exist
      }
    }

    // 2. Directory configs (config/_default/* etc.)
    const configDir = path.join(this.srcDir, 'config');
    try {
      const files = await this.walkDir(configDir, 'config');
      for (const rel of files) {
        if (!detectConfigFormat(rel)) continue;
        try {
          const content = await fs.readFile(path.join(this.srcDir, rel), 'utf8');
          configInputs.push({ path: rel, content });
        } catch {
          // ignore unreadable
        }
      }
    } catch {
      // no config/ dir
    }

    const sections = await this.discoverSections();
    return buildSiteProfile(configInputs, sections);
  }

  async listManifest(): Promise<{ siteProfile: HugoSiteProfile; files: FileManifestEntry[] }> {
    const siteProfile = await this.getSiteProfile();
    const serverPaths: string[] = [];

    // Root config files
    for (const filename of ROOT_CONFIG_FILENAMES) {
      const abs = path.join(this.srcDir, filename);
      try {
        const st = await fs.stat(abs);
        if (st.isFile()) serverPaths.push(filename);
      } catch {
        // ignore
      }
    }

    // Editable root directories
    for (const dir of EDITABLE_ROOT_DIRS) {
      const absDir = path.join(this.srcDir, dir);
      try {
        const st = await fs.stat(absDir);
        if (!st.isDirectory()) continue;
        const found = await this.walkDir(absDir, dir);
        serverPaths.push(...found);
      } catch {
        // dir doesn't exist in this Hugo site, which is completely normal
      }
    }

    const seenVaultPaths = new Set<string>();
    const files: FileManifestEntry[] = [];
    const sectionSet = new Set([...siteProfile.mainSections, ...siteProfile.sections]);

    for (const sp of serverPaths.sort()) {
      if (!isEditableServerPath(sp)) continue;
      const vp = serverPathToVaultPath(sp);
      if (!vp || seenVaultPaths.has(vp)) continue;
      seenVaultPaths.add(vp);

      const abs = path.join(this.srcDir, sp);
      try {
        const st = await fs.stat(abs);
        if (!st.isFile()) continue;
        const sha256 = await this.getFileSha256(abs, st.mtimeMs, st.size);
        files.push({
          path: vp,
          serverPath: sp,
          sha256,
          size: st.size,
          mtimeMs: Math.round(st.mtimeMs),
          category: classifyVaultPath(vp, sectionSet)
        });
      } catch {
        // file disappeared mid-scan
      }
    }

    return { siteProfile, files };
  }

  async readFile(vaultPath: string): Promise<{
    buffer: Buffer;
    sha256: string;
    size: number;
    mtimeMs: number;
    vaultPath: string;
    serverPath: string;
  }> {
    const { vaultPath: vp, serverPath, absPath } = this.resolveSafeServerPath(vaultPath);
    try {
      const [buffer, st] = await Promise.all([fs.readFile(absPath), fs.stat(absPath)]);
      const sha256 = sha256Hex(buffer);
      this.hashCache.set(absPath, { mtimeMs: st.mtimeMs, size: st.size, sha256 });
      return {
        buffer,
        sha256,
        size: buffer.length,
        mtimeMs: Math.round(st.mtimeMs),
        vaultPath: vp,
        serverPath
      };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new StoreError(`File not found: ${vp}`, 404, 'NOT_FOUND');
      }
      throw err;
    }
  }

  async writeFile(
    vaultPath: string,
    buffer: Buffer,
    options?: { ifMatch?: string }
  ): Promise<{ vaultPath: string; serverPath: string; sha256: string; size: number; mtimeMs: number }> {
    const { vaultPath: vp, serverPath, absPath } = this.resolveSafeServerPath(vaultPath);

    // Pre-validate Hugo config files before persisting
    if (vp.startsWith('config/')) {
      const fmt = detectConfigFormat(vp);
      if (fmt) {
        const check = validateHugoConfig(buffer.toString('utf8'), fmt);
        if (!check.valid) {
          throw new StoreError(
            `Invalid ${fmt.toUpperCase()} syntax in ${vp}: ${check.error}`,
            400,
            'INVALID_CONFIG_SYNTAX',
            { parseError: check.error }
          );
        }
      }
    }

    // Optimistic concurrency check via If-Match
    if (options?.ifMatch) {
      const expected = stripQuotes(options.ifMatch);
      const current = await this.getCurrentShaOrNull(absPath);
      if (expected === 'none' || expected === '') {
        if (current !== null) {
          throw new StoreError(`File already exists with different content: ${vp}`, 409, 'CONFLICT', {
            currentSha256: current
          });
        }
      } else if (current !== expected) {
        throw new StoreError(`Remote file changed concurrently: ${vp}`, 409, 'CONFLICT', {
          expectedSha256: expected,
          currentSha256: current
        });
      }
    }

    const dir = path.dirname(absPath);
    await fs.mkdir(dir, { recursive: true });

    const tmpPath = path.join(
      dir,
      `.hugo-console-tmp-${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`
    );
    await fs.writeFile(tmpPath, buffer);
    await fs.rename(tmpPath, absPath);

    const st = await fs.stat(absPath);
    const sha256 = sha256Hex(buffer);
    this.hashCache.set(absPath, { mtimeMs: st.mtimeMs, size: st.size, sha256 });

    return {
      vaultPath: vp,
      serverPath,
      sha256,
      size: buffer.length,
      mtimeMs: Math.round(st.mtimeMs)
    };
  }

  async deleteFile(vaultPath: string, options?: { ifMatch?: string }): Promise<{ deleted: boolean }> {
    const { vaultPath: vp, absPath } = this.resolveSafeServerPath(vaultPath);

    const current = await this.getCurrentShaOrNull(absPath);
    if (current === null) {
      return { deleted: false };
    }

    if (options?.ifMatch) {
      const expected = stripQuotes(options.ifMatch);
      if (expected && current !== expected) {
        throw new StoreError(`Remote file changed before delete: ${vp}`, 409, 'CONFLICT', {
          expectedSha256: expected,
          currentSha256: current
        });
      }
    }

    await fs.unlink(absPath);
    this.hashCache.delete(absPath);

    // Prune empty subdirectories beneath category/section roots (e.g. deleted page bundle folder)
    await this.pruneEmptyParentDirs(path.dirname(absPath));
    return { deleted: true };
  }

  async movePath(
    fromVaultPath: string,
    toVaultPath: string,
    isDirectory?: boolean
  ): Promise<Array<{ from: string; to: string }>> {
    if (isDirectory) {
      const from = this.resolveSafeServerDir(fromVaultPath);
      const to = this.resolveSafeServerDir(toVaultPath);

      let fromStat;
      try {
        fromStat = await fs.stat(from.absPath);
      } catch {
        throw new StoreError(`Source directory not found: ${from.vaultDir}`, 404, 'NOT_FOUND');
      }
      if (!fromStat.isDirectory()) {
        throw new StoreError(`Source is not a directory: ${from.vaultDir}`, 400, 'NOT_A_DIRECTORY');
      }

      try {
        await fs.access(to.absPath);
        throw new StoreError(`Destination already exists: ${to.vaultDir}`, 409, 'CONFLICT');
      } catch (err) {
        if (err instanceof StoreError) throw err;
      }

      const filesBefore = await this.walkDir(from.absPath, from.serverDir);
      await fs.mkdir(path.dirname(to.absPath), { recursive: true });
      await fs.rename(from.absPath, to.absPath);
      this.hashCache.clear();

      return filesBefore.map((rel) => {
        const suffix = rel.slice(from.serverDir.length);
        return {
          from: `${from.vaultDir}${suffix}`,
          to: `${to.vaultDir}${suffix}`
        };
      });
    }

    const from = this.resolveSafeServerPath(fromVaultPath);
    const to = this.resolveSafeServerPath(toVaultPath);

    try {
      await fs.access(from.absPath);
    } catch {
      throw new StoreError(`Source file not found: ${from.vaultPath}`, 404, 'NOT_FOUND');
    }

    try {
      await fs.access(to.absPath);
      throw new StoreError(`Destination already exists: ${to.vaultPath}`, 409, 'CONFLICT');
    } catch (err) {
      if (err instanceof StoreError) throw err;
    }

    await fs.mkdir(path.dirname(to.absPath), { recursive: true });
    await fs.rename(from.absPath, to.absPath);
    this.hashCache.delete(from.absPath);
    await this.pruneEmptyParentDirs(path.dirname(from.absPath));

    return [{ from: from.vaultPath, to: to.vaultPath }];
  }

  private async getCurrentShaOrNull(absPath: string): Promise<string | null> {
    try {
      const st = await fs.stat(absPath);
      if (!st.isFile()) return null;
      return await this.getFileSha256(absPath, st.mtimeMs, st.size);
    } catch {
      return null;
    }
  }

  private async getFileSha256(absPath: string, mtimeMs: number, size: number): Promise<string> {
    const cached = this.hashCache.get(absPath);
    if (cached && cached.mtimeMs === mtimeMs && cached.size === size) {
      return cached.sha256;
    }
    const buf = await fs.readFile(absPath);
    const sha256 = sha256Hex(buf);
    this.hashCache.set(absPath, { mtimeMs, size, sha256 });
    return sha256;
  }

  private async walkDir(absDir: string, relPrefix: string): Promise<string[]> {
    const results: string[] = [];
    const entries = await fs.readdir(absDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith('.hugo-console-tmp-')) continue;
      const rel = `${relPrefix}/${entry.name}`;
      if (!isEditableServerPath(rel)) continue;
      const full = path.join(absDir, entry.name);
      if (entry.isDirectory()) {
        results.push(...(await this.walkDir(full, rel)));
      } else if (entry.isFile()) {
        results.push(rel);
      }
    }
    return results;
  }

  private async pruneEmptyParentDirs(startDir: string): Promise<void> {
    let dir = path.resolve(startDir);
    while (dir.startsWith(this.srcDir) && dir !== this.srcDir) {
      const rel = normalizeRelativePath(path.relative(this.srcDir, dir));
      if (!rel) break;
      const depth = rel.split('/').length;
      // Preserve top-level editable roots and content/<section> directories
      if (depth <= 1 || (rel.startsWith('content/') && depth <= 2)) {
        break;
      }
      try {
        const remaining = await fs.readdir(dir);
        if (remaining.length > 0) break;
        await fs.rmdir(dir);
        dir = path.dirname(dir);
      } catch {
        break;
      }
    }
  }
}

function stripQuotes(s: string): string {
  return s.trim().replace(/^W\//i, '').replace(/^"|"$/g, '');
}
