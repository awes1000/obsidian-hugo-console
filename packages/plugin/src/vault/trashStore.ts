import { isEditableVaultPath } from '@hugo-console/shared';
import type { IndexedPost } from './indexer.js';

export interface TrashStorageAdapter {
  exists(normalizedPath: string): Promise<boolean>;
  mkdir(normalizedPath: string): Promise<void>;
  read(normalizedPath: string): Promise<string>;
  readBinary(normalizedPath: string): Promise<ArrayBuffer>;
  write(normalizedPath: string, data: string): Promise<void>;
  writeBinary(normalizedPath: string, data: ArrayBuffer): Promise<void>;
  remove(normalizedPath: string): Promise<void>;
  rmdir(normalizedPath: string, recursive: boolean): Promise<void>;
}

export interface TrashedFileRecord {
  originalPath: string;
  relativePath: string;
}

export interface TrashedPostEntry {
  id: string;
  title: string;
  originalPath: string;
  section: string;
  isBundle: boolean;
  bundleDir?: string;
  slugBase: string;
  date: string;
  tags: string[];
  categories: string[];
  deletedAt: string;
  files: TrashedFileRecord[];
}

interface TrashManifestFile {
  version: 1;
  items: TrashedPostEntry[];
}

/**
 * Local-only Trash store stored under `.obsidian/plugins/<id>/trash/`.
 * Strictly outside Hugo editable roots so trashed items and the trash category
 * are NEVER synced to the remote server.
 */
export class LocalTrashStore {
  private readonly trashRoot: string;
  private readonly manifestPath: string;

  constructor(
    private readonly adapter: TrashStorageAdapter,
    pluginDir: string
  ) {
    this.trashRoot = `${pluginDir}/trash`;
    this.manifestPath = `${this.trashRoot}/manifest.json`;
    // Safety invariant: trash storage must never be classified as syncable Hugo content
    if (isEditableVaultPath(this.manifestPath)) {
      throw new Error(`Unsafe trash root inside editable directory: ${this.trashRoot}`);
    }
  }

  getTrashRoot(): string {
    return this.trashRoot;
  }

  async list(): Promise<TrashedPostEntry[]> {
    const manifest = await this.loadManifest();
    return [...manifest.items].sort((a, b) => b.deletedAt.localeCompare(a.deletedAt));
  }

  async movePostToTrash(post: IndexedPost): Promise<TrashedPostEntry> {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const entryDir = `${this.trashRoot}/${id}`;
    await this.ensureDir(entryDir);

    const sourceFiles = Array.from(new Set([post.path, ...post.assets]));
    const copied: TrashedFileRecord[] = [];

    for (const srcPath of sourceFiles) {
      if (!(await this.adapter.exists(srcPath))) continue;
      const relativePath =
        post.isBundle && post.bundleDir && srcPath.startsWith(`${post.bundleDir}/`)
          ? srcPath.slice(post.bundleDir.length + 1)
          : srcPath.split('/').pop() || 'index.md';

      const destPath = `${entryDir}/${relativePath}`;
      await this.ensureParentDir(destPath);
      const bin = await this.adapter.readBinary(srcPath);
      await this.adapter.writeBinary(destPath, bin);
      copied.push({ originalPath: srcPath, relativePath });
    }

    if (copied.length === 0) {
      throw new Error(`未找到可移入回收站的源文件：${post.path}`);
    }

    const entry: TrashedPostEntry = {
      id,
      title: post.title,
      originalPath: post.path,
      section: post.section,
      isBundle: post.isBundle,
      bundleDir: post.bundleDir,
      slugBase: post.slugBase,
      date: post.date,
      tags: [...post.tags],
      categories: [...post.categories],
      deletedAt: new Date().toISOString(),
      files: copied
    };

    const manifest = await this.loadManifest();
    manifest.items.unshift(entry);
    await this.saveManifest(manifest);

    // Remove original files from content/ after safe copy & manifest commit
    if (post.isBundle && post.bundleDir && (await this.adapter.exists(post.bundleDir))) {
      await this.adapter.rmdir(post.bundleDir, true);
    } else {
      for (const rec of copied) {
        if (await this.adapter.exists(rec.originalPath)) {
          await this.adapter.remove(rec.originalPath);
        }
      }
    }

    return entry;
  }

  async readTrashedMarkdown(entry: TrashedPostEntry): Promise<string> {
    const mdRec =
      entry.files.find((f) => f.originalPath === entry.originalPath) ??
      entry.files.find((f) => f.relativePath.toLowerCase().endsWith('.md'));
    if (!mdRec) return '';
    const full = `${this.trashRoot}/${entry.id}/${mdRec.relativePath}`;
    if (!(await this.adapter.exists(full))) return '';
    return this.adapter.read(full);
  }

  async restore(id: string): Promise<string> {
    const manifest = await this.loadManifest();
    const idx = manifest.items.findIndex((i) => i.id === id);
    if (idx === -1) throw new Error('回收站中未找到该文章');

    const entry = manifest.items[idx];
    const entryDir = `${this.trashRoot}/${entry.id}`;

    // Determine destination without clobbering existing active posts
    let targetBaseDir = entry.bundleDir;
    let targetMainPath = entry.originalPath;

    if (entry.isBundle && entry.bundleDir) {
      if (await this.adapter.exists(entry.bundleDir)) {
        const suffix = new Date().toISOString().replace(/[-:T]/g, '').slice(8, 14);
        targetBaseDir = `${entry.bundleDir}-restored-${suffix}`;
        targetMainPath = `${targetBaseDir}/index.md`;
      }
    } else if (await this.adapter.exists(entry.originalPath)) {
      const suffix = new Date().toISOString().replace(/[-:T]/g, '').slice(8, 14);
      targetMainPath = entry.originalPath.replace(/(\.md)$/i, `-restored-${suffix}$1`);
    }

    for (const rec of entry.files) {
      const src = `${entryDir}/${rec.relativePath}`;
      if (!(await this.adapter.exists(src))) continue;

      let dest = rec.originalPath;
      if (entry.isBundle && targetBaseDir && entry.bundleDir && targetBaseDir !== entry.bundleDir) {
        dest = `${targetBaseDir}/${rec.relativePath}`;
      } else if (!entry.isBundle && rec.originalPath === entry.originalPath) {
        dest = targetMainPath;
      }

      await this.ensureParentDir(dest);
      const bin = await this.adapter.readBinary(src);
      await this.adapter.writeBinary(dest, bin);
    }

    // Remove from local trash after successful restore
    if (await this.adapter.exists(entryDir)) {
      await this.adapter.rmdir(entryDir, true);
    }
    manifest.items.splice(idx, 1);
    await this.saveManifest(manifest);
    return targetMainPath;
  }

  async permanentlyDelete(id: string): Promise<void> {
    const manifest = await this.loadManifest();
    const idx = manifest.items.findIndex((i) => i.id === id);
    if (idx === -1) return;

    const entryDir = `${this.trashRoot}/${id}`;
    if (await this.adapter.exists(entryDir)) {
      await this.adapter.rmdir(entryDir, true);
    }
    manifest.items.splice(idx, 1);
    await this.saveManifest(manifest);
  }

  async emptyTrash(): Promise<number> {
    const manifest = await this.loadManifest();
    const count = manifest.items.length;
    for (const item of manifest.items) {
      const entryDir = `${this.trashRoot}/${item.id}`;
      if (await this.adapter.exists(entryDir)) {
        await this.adapter.rmdir(entryDir, true);
      }
    }
    manifest.items = [];
    await this.saveManifest(manifest);
    return count;
  }

  private async loadManifest(): Promise<TrashManifestFile> {
    try {
      if (!(await this.adapter.exists(this.manifestPath))) {
        return { version: 1, items: [] };
      }
      const raw = await this.adapter.read(this.manifestPath);
      const parsed = JSON.parse(raw) as TrashManifestFile;
      return {
        version: 1,
        items: Array.isArray(parsed?.items) ? parsed.items : []
      };
    } catch {
      return { version: 1, items: [] };
    }
  }

  private async saveManifest(manifest: TrashManifestFile): Promise<void> {
    await this.ensureDir(this.trashRoot);
    await this.adapter.write(this.manifestPath, JSON.stringify(manifest, null, 2));
  }

  private async ensureParentDir(filePath: string): Promise<void> {
    const dir = filePath.split('/').slice(0, -1).join('/');
    if (dir) await this.ensureDir(dir);
  }

  private async ensureDir(dirPath: string): Promise<void> {
    const parts = dirPath.split('/').filter(Boolean);
    let cur = '';
    for (const part of parts) {
      cur = cur ? `${cur}/${part}` : part;
      if (!(await this.adapter.exists(cur))) {
        await this.adapter.mkdir(cur);
      }
    }
  }
}
