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

const DEFAULT_GITIGNORE = `# Managed by Hugo Console Agent
themes/
public/
resources/
node_modules/
.obsidian/
.trash/
.hugo-site/
.hugo-console-tmp-*
_remotely-save-metadata*
.DS_Store
Thumbs.db
`;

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

      const gitignorePath = path.join(this.srcDir, '.gitignore');
      try {
        await fs.access(gitignorePath);
      } catch {
        await fs.writeFile(gitignorePath, DEFAULT_GITIGNORE, 'utf8');
      }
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
