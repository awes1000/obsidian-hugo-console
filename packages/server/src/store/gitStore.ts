import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  EDITABLE_ROOT_DIRS,
  ROOT_CONFIG_FILENAMES,
  vaultPathToServerPath,
  type GitCommitEntry
} from '@hugo-console/shared';

const execFileAsync = promisify(execFile);

export const MANAGED_GITIGNORE_RULES = [
  'themes/',
  'public/',
  'resources/',
  'node_modules/',
  '.obsidian/',
  '.trash/',
  '.hugo-site/',
  '.hugo-console-data/',
  '.hugo-console-tmp-*',
  '_remotely-save-metadata*',
  '.DS_Store',
  'Thumbs.db'
] as const;

export interface NestedGitMigrationResult {
  migrated: string[];
  backups: string[];
  gitignoreAdded: string[];
  commitSha: string | null;
}

function formatUtcStamp(date: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}` +
    `T${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`
  );
}

export class HugoGitStore {
  constructor(
    private readonly srcDir: string,
    private readonly enabled: boolean,
    private readonly authorName: string,
    private readonly authorEmail: string
  ) {}

  isEnabled(): boolean {
    return this.enabled;
  }

  private async runGit(args: string[]): Promise<{ stdout: string; stderr: string }> {
    return execFileAsync('git', ['-c', 'safe.directory=*', '-C', this.srcDir, ...args], {
      maxBuffer: 10 * 1024 * 1024
    });
  }

  /**
   * Returns managed .gitignore rules currently missing from `${srcDir}/.gitignore`.
   */
  async checkMissingGitignoreRules(): Promise<string[]> {
    const gitignorePath = path.join(this.srcDir, '.gitignore');
    let existing = '';
    try {
      existing = await fs.readFile(gitignorePath, 'utf8');
    } catch {
      return [...MANAGED_GITIGNORE_RULES];
    }

    const existingSet = new Set(
      existing
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith('#'))
    );

    return MANAGED_GITIGNORE_RULES.filter((rule) => !existingSet.has(rule));
  }

  /**
   * Idempotently merges missing managed ignore rules into `${srcDir}/.gitignore`
   * without overwriting or deleting any user-defined rules.
   */
  async ensureGitignoreRules(): Promise<string[]> {
    const missing = await this.checkMissingGitignoreRules();
    if (missing.length === 0) return [];

    const gitignorePath = path.join(this.srcDir, '.gitignore');
    let existing = '';
    try {
      existing = await fs.readFile(gitignorePath, 'utf8');
    } catch {
      existing = '';
    }

    const trimmedEnd = existing.trimEnd();
    const blockHeader = '# Managed by Hugo Console Agent';
    const addition = trimmedEnd.includes(blockHeader)
      ? `${missing.join('\n')}\n`
      : `${blockHeader}\n${missing.join('\n')}\n`;

    const nextContent = trimmedEnd ? `${trimmedEnd}\n\n${addition}` : addition;
    await fs.writeFile(gitignorePath, nextContent, 'utf8');
    return missing;
  }

  /**
   * Recursively scans editable root directories for nested `.git` directories/files
   * (e.g., `content/.git`), which would otherwise become broken gitlink (160000) entries.
   */
  async detectNestedGitRepos(): Promise<string[]> {
    const found: string[] = [];

    const walk = async (absDir: string, relDir: string) => {
      let entries;
      try {
        entries = await fs.readdir(absDir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        const rel = `${relDir}/${entry.name}`;
        if (entry.name === '.git') {
          found.push(rel);
          continue;
        }
        if (entry.isDirectory()) {
          await walk(path.join(absDir, entry.name), rel);
        }
      }
    };

    for (const root of EDITABLE_ROOT_DIRS) {
      const abs = path.join(this.srcDir, root);
      try {
        const st = await fs.stat(abs);
        if (st.isDirectory()) {
          await walk(abs, root);
        }
      } catch {
        // directory does not exist
      }
    }

    return found.sort();
  }

  /**
   * Detects accidental gitlink (mode 160000 submodule placeholder) entries in root Git index.
   */
  async detectGitlinks(): Promise<string[]> {
    try {
      await fs.access(path.join(this.srcDir, '.git'));
    } catch {
      return [];
    }
    try {
      const { stdout } = await this.runGit(['ls-files', '--stage']);
      if (!stdout.trim()) return [];
      const links: string[] = [];
      for (const line of stdout.trim().split(/\r?\n/)) {
        const m = line.match(/^160000\s+[0-9a-f]+\s+\d+\t(.+)$/i);
        if (m) links.push(m[1]);
      }
      return links;
    } catch {
      return [];
    }
  }

  /**
   * Safely archives any nested `.git` directories (e.g. `content/.git`) into `backupDir`,
   * removes the nested `.git`, clears any broken 160000 gitlinks, merges `.gitignore`,
   * initializes the unified root repo, and creates a clean baseline commit.
   */
  async migrateNestedGitRepos(backupDir: string): Promise<NestedGitMigrationResult> {
    const nested = await this.detectNestedGitRepos();
    const backups: string[] = [];
    const stamp = formatUtcStamp();

    if (nested.length > 0) {
      await fs.mkdir(backupDir, { recursive: true });
    }

    for (const relGit of nested) {
      const absGit = path.join(this.srcDir, relGit);
      const safeName = relGit.replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
      const tarPath = path.join(backupDir, `nested-${safeName}-${stamp}.tar.gz`);
      const dirBackupPath = path.join(backupDir, `nested-${safeName}-${stamp}`);

      let backedUpPath = '';
      try {
        await execFileAsync('tar', ['-czf', tarPath, '-C', path.dirname(absGit), path.basename(absGit)]);
        const st = await fs.stat(tarPath);
        if (st.size > 0) backedUpPath = tarPath;
      } catch {
        // Fallback when `tar` is unavailable: full recursive copy
        await fs.cp(absGit, dirBackupPath, { recursive: true, force: true });
        backedUpPath = dirBackupPath;
      }

      if (!backedUpPath) {
        throw new Error(`Failed to back up nested git repository: ${relGit}`);
      }
      backups.push(backedUpPath);

      // Safe to remove nested .git now that verified archive exists
      await fs.rm(absGit, { recursive: true, force: true });
    }

    const gitignoreAdded = await this.ensureGitignoreRules();

    // Ensure root repo exists
    try {
      await fs.access(path.join(this.srcDir, '.git'));
    } catch {
      await this.runGit(['init']);
    }

    // Remove any broken 160000 gitlink index entries so real files inside can be tracked
    const gitlinks = await this.detectGitlinks();
    for (const link of gitlinks) {
      await this.runGit(['rm', '--cached', '--ignore-unmatch', link]);
    }

    // Stage .gitignore + all editable content & commit clean baseline
    const targets = await this.listExistingEditablePaths();
    try {
      await fs.access(path.join(this.srcDir, '.gitignore'));
      targets.push('.gitignore');
    } catch {
      // ignore
    }

    let commitSha: string | null = null;
    if (targets.length > 0) {
      await this.runGit(['add', '-A', '--', ...targets]);
      const { stdout: status } = await this.runGit(['status', '--porcelain', '--', ...targets]);
      if (status.trim()) {
        await this.runGit([
          '-c',
          `user.name=${this.authorName}`,
          '-c',
          `user.email=${this.authorEmail}`,
          'commit',
          '-m',
          nested.length > 0
            ? `chore: unify site git repository (migrated ${nested.join(', ')})`
            : 'chore: initialize unified site git baseline'
        ]);
      }
      commitSha = await this.getHeadSha();
    }

    return {
      migrated: nested,
      backups,
      gitignoreAdded,
      commitSha
    };
  }

  async ensureRepo(): Promise<boolean> {
    if (!this.enabled) return false;
    try {
      const gitDir = path.join(this.srcDir, '.git');
      let exists = false;
      try {
        await fs.access(gitDir);
        exists = true;
      } catch {
        exists = false;
      }

      if (!exists) {
        await this.runGit(['init']);
      }

      await this.ensureGitignoreRules();
      return true;
    } catch {
      return false;
    }
  }

  private async listExistingEditablePaths(): Promise<string[]> {
    const targets: string[] = [];
    for (const f of ROOT_CONFIG_FILENAMES) {
      try {
        await fs.access(path.join(this.srcDir, f));
        targets.push(f);
      } catch {
        // ignore
      }
    }
    for (const d of EDITABLE_ROOT_DIRS) {
      try {
        await fs.access(path.join(this.srcDir, d));
        targets.push(d);
      } catch {
        // ignore
      }
    }
    return targets;
  }

  async commitSnapshot(message: string): Promise<string | null> {
    if (!this.enabled) return null;

    // Guard against silently creating broken gitlink (160000) entries when nested .git exists
    const nested = await this.detectNestedGitRepos();
    if (nested.length > 0) {
      console.warn(
        `[hugo-console-agent] Skipping git snapshot: nested .git repo(s) detected (${nested.join(', ')}). Run "node server.mjs --migrate-nested-git" to safely archive and unify.`
      );
      return null;
    }

    const ok = await this.ensureRepo();
    if (!ok) return null;

    try {
      const paths = await this.listExistingEditablePaths();
      if (paths.length === 0) return null;

      await this.runGit(['add', '-A', '--', ...paths]);
      const { stdout: status } = await this.runGit(['status', '--porcelain', '--', ...paths]);
      if (!status.trim()) {
        return await this.getHeadSha();
      }

      await this.runGit([
        '-c',
        `user.name=${this.authorName}`,
        '-c',
        `user.email=${this.authorEmail}`,
        'commit',
        '-m',
        message
      ]);
      return await this.getHeadSha();
    } catch {
      return null;
    }
  }

  async getHeadSha(): Promise<string | null> {
    try {
      const { stdout } = await this.runGit(['rev-parse', 'HEAD']);
      return stdout.trim() || null;
    } catch {
      return null;
    }
  }

  async getLog(options?: { limit?: number; vaultPath?: string }): Promise<GitCommitEntry[]> {
    if (!this.enabled) return [];
    const ok = await this.ensureRepo();
    if (!ok) return [];

    const limit = Math.min(100, Math.max(1, options?.limit ?? 20));
    const args = [
      'log',
      `-${limit}`,
      '--date=iso-strict',
      '--pretty=format:%H%x1f%h%x1f%ad%x1f%an%x1f%s'
    ];

    if (options?.vaultPath) {
      const sp = vaultPathToServerPath(options.vaultPath);
      if (sp) {
        args.push('--', sp);
      }
    }

    try {
      const { stdout } = await this.runGit(args);
      if (!stdout.trim()) return [];
      return stdout
        .trim()
        .split(/\r?\n/)
        .map((line) => {
          const [sha, shortSha, date, author, message] = line.split('\x1f');
          return { sha, shortSha, date, author, message };
        })
        .filter((e) => Boolean(e.sha));
    } catch {
      return [];
    }
  }

  async restore(sha: string, vaultPath?: string): Promise<{ snapshotSha: string | null }> {
    if (!this.enabled) {
      throw new Error('Git snapshot store is disabled');
    }
    if (!/^[0-9a-f]{7,40}$/i.test(sha)) {
      throw new Error(`Invalid commit SHA: ${sha}`);
    }

    const nested = await this.detectNestedGitRepos();
    if (nested.length > 0) {
      throw new Error(
        `Cannot restore while nested .git exists (${nested.join(', ')}). Run --migrate-nested-git first.`
      );
    }

    await this.ensureRepo();
    const snapshotSha = await this.commitSnapshot(`pre-restore safety snapshot before ${sha.slice(0, 7)}`);

    if (vaultPath) {
      const sp = vaultPathToServerPath(vaultPath);
      if (!sp) throw new Error(`Invalid vault path for restore: ${vaultPath}`);
      await this.runGit(['checkout', sha, '--', sp]);
    } else {
      const targets = await this.listExistingEditablePaths();
      if (targets.length > 0) {
        await this.runGit(['checkout', sha, '--', ...targets]);
      }
    }

    await this.commitSnapshot(
      vaultPath ? `restore ${vaultPath} from ${sha.slice(0, 7)}` : `restore site content from ${sha.slice(0, 7)}`
    );
    return { snapshotSha };
  }
}
