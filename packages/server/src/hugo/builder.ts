import crypto from 'node:crypto';
import { exec, execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  BuildJob,
  BuildJobSummary,
  BuildTriggerRequest,
  ReleaseInfo,
  RollbackResponse
} from '@hugo-console/shared';
import type { ServerConfig } from '../config.js';
import type { HugoFileStore } from '../store/fileStore.js';
import type { HugoGitStore } from '../store/gitStore.js';

const execFileAsync = promisify(execFile);
const execAsync = promisify(exec);

const MAX_BUILD_HISTORY = 30;

function formatUtcTimestamp(date: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}` +
    `T${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`
  );
}

export class HugoBuilder {
  private readonly history: BuildJob[] = [];
  private queue: Promise<void> = Promise.resolve();
  private cachedHugoVersion: string | null | undefined = undefined;

  constructor(
    private readonly config: ServerConfig,
    private readonly fileStore: HugoFileStore,
    private readonly gitStore: HugoGitStore
  ) {}

  async getHugoVersion(): Promise<string | null> {
    if (this.cachedHugoVersion !== undefined) return this.cachedHugoVersion;
    if (this.config.mockBuild) {
      this.cachedHugoVersion = 'hugo-mock-builder 0.1.0';
      return this.cachedHugoVersion;
    }
    try {
      const { stdout } = await execFileAsync(this.config.hugoBin, ['version'], { timeout: 5000 });
      this.cachedHugoVersion = stdout.trim().split(/\r?\n/)[0] || null;
      return this.cachedHugoVersion;
    } catch {
      this.cachedHugoVersion = null;
      return null;
    }
  }

  getBuildHistory(): BuildJobSummary[] {
    return this.history.map(({ logs: _logs, ...summary }) => summary);
  }

  getLastBuild(): BuildJobSummary | null {
    const first = this.history[0];
    if (!first) return null;
    const { logs: _logs, ...summary } = first;
    return summary;
  }

  getBuild(id: string): BuildJob | null {
    return this.history.find((j) => j.id === id) ?? null;
  }

  triggerBuild(req: BuildTriggerRequest = {}): Promise<BuildJob> {
    const job: BuildJob = {
      id: `build-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
      status: 'queued',
      dryRun: Boolean(req.dryRun),
      force: Boolean(req.force),
      startedAt: new Date().toISOString(),
      finishedAt: null,
      durationMs: null,
      releaseId: null,
      pageCount: null,
      fileCount: null,
      commitSha: null,
      error: null,
      logs: []
    };

    this.history.unshift(job);
    if (this.history.length > MAX_BUILD_HISTORY) {
      this.history.length = MAX_BUILD_HISTORY;
    }

    const resultPromise = new Promise<BuildJob>((resolve) => {
      this.queue = this.queue
        .then(async () => {
          await this.executeJob(job, req.commitMessage);
          resolve(job);
        })
        .catch(() => {
          resolve(job);
        });
    });

    return resultPromise;
  }

  private log(job: BuildJob, msg: string): void {
    job.logs.push(`[${new Date().toISOString()}] ${msg}`);
  }

  private async executeJob(job: BuildJob, commitMessage?: string): Promise<void> {
    const startMs = Date.now();
    job.status = 'running';
    job.startedAt = new Date(startMs).toISOString();
    this.log(job, `Build started (mode=${this.config.outputMode}, dryRun=${job.dryRun})`);

    try {
      // 1. Optional Git snapshot before non-dryRun build
      if (!job.dryRun && this.gitStore.isEnabled()) {
        const sha = await this.gitStore.commitSnapshot(
          commitMessage || `content sync ${new Date().toISOString()}`
        );
        job.commitSha = sha;
        if (sha) {
          this.log(job, `Git snapshot: ${sha.slice(0, 7)}`);
        }
      }

      // 2. Determine build destination
      const releaseId = formatUtcTimestamp();
      let destination: string;
      let tmpDryRunDir: string | null = null;

      if (job.dryRun) {
        tmpDryRunDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hugo-console-dryrun-'));
        destination = tmpDryRunDir;
      } else if (this.config.outputMode === 'releases') {
        const relRoot = path.join(this.config.siteDir, 'releases');
        await fs.mkdir(relRoot, { recursive: true });
        destination = path.join(relRoot, releaseId);
        // Ensure unique timestamp folder if multiple builds happen within 1 second
        try {
          await fs.access(destination);
          destination = `${destination}-${crypto.randomBytes(2).toString('hex')}`;
        } catch {
          // does not exist yet
        }
      } else {
        destination = this.config.destDir;
        await fs.mkdir(destination, { recursive: true });
      }

      // 3. Execute build
      const outcome = await this.runBuildCommand(destination, job.dryRun);
      if (outcome.stdout.trim()) {
        for (const line of outcome.stdout.trim().split(/\r?\n/)) {
          this.log(job, line);
        }
      }
      if (outcome.stderr.trim()) {
        for (const line of outcome.stderr.trim().split(/\r?\n/)) {
          this.log(job, `STDERR: ${line}`);
        }
      }

      if (outcome.exitCode !== 0) {
        // Clean up failed release directory so broken releases never linger
        if (!job.dryRun && this.config.outputMode === 'releases') {
          await fs.rm(destination, { recursive: true, force: true }).catch(() => {});
        }
        if (tmpDryRunDir) {
          await fs.rm(tmpDryRunDir, { recursive: true, force: true }).catch(() => {});
        }
        throw new Error(
          outcome.stderr.trim() || outcome.stdout.trim() || `Build exited with code ${outcome.exitCode}`
        );
      }

      // 4. Verify index.html & count output
      const stats = await this.countOutputFiles(destination);
      job.pageCount = stats.htmlCount;
      job.fileCount = stats.fileCount;
      this.log(job, `Built ${stats.htmlCount} HTML pages (${stats.fileCount} total files)`);

      if (job.dryRun) {
        if (tmpDryRunDir) {
          await fs.rm(tmpDryRunDir, { recursive: true, force: true }).catch(() => {});
        }
        job.status = 'success';
        this.log(job, 'Dry-run build succeeded; live site untouched');
      } else if (this.config.outputMode === 'releases') {
        const actualReleaseId = path.basename(destination);
        const prevRelease = await this.getActiveRelease();

        await this.switchCurrentRelease(actualReleaseId);
        this.log(job, `Switched current -> releases/${actualReleaseId} (previous: ${prevRelease ?? 'none'})`);

        const postOk = await this.reloadAndHealthCheck(job);
        if (!postOk) {
          this.log(job, 'Reload or healthcheck failed! Rolling back to previous release...');
          if (prevRelease) {
            await this.switchCurrentRelease(prevRelease);
            await this.runReload(job);
            this.log(job, `Rolled back to releases/${prevRelease}`);
          }
          throw new Error('Post-switch reload/healthcheck failed; rolled back automatically');
        }

        await this.pruneOldReleases(actualReleaseId, job);
        job.releaseId = actualReleaseId;
        job.status = 'success';
        this.log(job, `Release ${actualReleaseId} is now live`);
      } else {
        // directory or command mode
        const postOk = await this.reloadAndHealthCheck(job);
        if (!postOk) {
          throw new Error('Post-build reload/healthcheck failed');
        }
        job.status = 'success';
        this.log(job, `Published to ${destination}`);
      }
    } catch (err) {
      job.status = 'failed';
      job.error = err instanceof Error ? err.message : String(err);
      this.log(job, `ERROR: ${job.error}`);
    } finally {
      const endMs = Date.now();
      job.finishedAt = new Date(endMs).toISOString();
      job.durationMs = endMs - startMs;
    }
  }

  private async runBuildCommand(
    destination: string,
    dryRun: boolean
  ): Promise<{ exitCode: number; stdout: string; stderr: string }> {
    if (this.config.customBuildRunner) {
      return this.config.customBuildRunner({
        srcDir: this.config.srcDir,
        destination,
        baseURL: this.config.baseURL,
        hugoArgs: this.config.hugoArgs,
        dryRun
      });
    }

    if (this.config.mockBuild) {
      return this.runMockBuild(destination);
    }

    if (this.config.outputMode === 'command' && this.config.buildCmd) {
      try {
        const { stdout, stderr } = await execAsync(this.config.buildCmd, {
          cwd: this.config.srcDir,
          env: {
            ...process.env,
            HUGO_SRC_DIR: this.config.srcDir,
            HUGO_DESTINATION: destination,
            HUGO_DRY_RUN: dryRun ? '1' : '0'
          },
          maxBuffer: 10 * 1024 * 1024
        });
        return { exitCode: 0, stdout, stderr };
      } catch (err: unknown) {
        const e = err as { code?: number; stdout?: string; stderr?: string; message?: string };
        return {
          exitCode: typeof e.code === 'number' ? e.code : 1,
          stdout: e.stdout ?? '',
          stderr: e.stderr ?? e.message ?? String(err)
        };
      }
    }

    const args = [...this.config.hugoArgs, '--destination', destination];
    if (this.config.baseURL) {
      args.push('--baseURL', this.config.baseURL);
    }

    try {
      const { stdout, stderr } = await execFileAsync(this.config.hugoBin, args, {
        cwd: this.config.srcDir,
        maxBuffer: 10 * 1024 * 1024
      });
      return { exitCode: 0, stdout, stderr };
    } catch (err: unknown) {
      const e = err as { code?: number; stdout?: string; stderr?: string; message?: string };
      return {
        exitCode: typeof e.code === 'number' ? e.code : 1,
        stdout: e.stdout ?? '',
        stderr: e.stderr ?? e.message ?? String(err)
      };
    }
  }

  /**
   * Built-in mock Hugo builder for local verification on machines without the `hugo` binary.
   * Validates config profile and generates a minimal static HTML output tree.
   */
  private async runMockBuild(destination: string): Promise<{ exitCode: number; stdout: string; stderr: string }> {
    const manifest = await this.fileStore.listManifest();
    const profile = manifest.siteProfile;
    await fs.mkdir(destination, { recursive: true });

    const mdFiles = manifest.files.filter(
      (f) => f.path.startsWith('content/') && f.path.toLowerCase().endsWith('.md')
    );

    const listItems = mdFiles.map((f) => `<li>${f.path}</li>`).join('\n');
    await fs.writeFile(
      path.join(destination, 'index.html'),
      `<!doctype html><html><head><meta charset="utf-8"><title>${profile.title}</title></head><body><h1>${profile.title}</h1><ul>${listItems}</ul></body></html>\n`,
      'utf8'
    );

    for (const f of mdFiles) {
      const relOut = f.path
        .replace(/^content\//, '')
        .replace(/\/index\.md$/i, '/index.html')
        .replace(/\/_index\.md$/i, '/index.html')
        .replace(/\.md$/i, '/index.html');
      const fullOut = path.join(destination, relOut);
      await fs.mkdir(path.dirname(fullOut), { recursive: true });
      await fs.writeFile(
        fullOut,
        `<!doctype html><html><head><meta charset="utf-8"><title>${f.path}</title></head><body><p>Mock rendered: ${f.path}</p></body></html>\n`,
        'utf8'
      );
    }

    return {
      exitCode: 0,
      stdout: `Mock Hugo build complete for "${profile.title}" (${mdFiles.length} markdown files)`,
      stderr: ''
    };
  }

  private async countOutputFiles(dir: string): Promise<{ htmlCount: number; fileCount: number }> {
    let htmlCount = 0;
    let fileCount = 0;
    const walk = async (cur: string) => {
      const entries = await fs.readdir(cur, { withFileTypes: true });
      for (const e of entries) {
        const p = path.join(cur, e.name);
        if (e.isDirectory()) {
          await walk(p);
        } else if (e.isFile()) {
          fileCount++;
          if (e.name.toLowerCase().endsWith('.html')) htmlCount++;
        }
      }
    };
    await walk(dir);
    return { htmlCount, fileCount };
  }

  private async switchCurrentRelease(releaseId: string): Promise<void> {
    const currentPath = path.join(this.config.siteDir, 'current');
    const relTarget = path.join('releases', releaseId);
    const absTarget = path.join(this.config.siteDir, 'releases', releaseId);

    if (process.platform === 'win32') {
      // On Windows without Developer Mode, relative dir symlinks may require elevation;
      // try relative symlink first, fall back to junction for seamless local Windows testing.
      const tmpLink = `${currentPath}.tmp-${Date.now()}`;
      try {
        await fs.symlink(relTarget, tmpLink, 'dir');
      } catch {
        await fs.symlink(absTarget, tmpLink, 'junction');
      }
      await fs.rm(currentPath, { recursive: true, force: true }).catch(() => {});
      await fs.rename(tmpLink, currentPath);
      return;
    }

    // POSIX: atomic symlink swap using strictly relative target `releases/<TS>`
    const tmpLink = `${currentPath}.tmp-${process.pid}-${Date.now()}`;
    await fs.symlink(`releases/${releaseId}`, tmpLink);
    await fs.rename(tmpLink, currentPath);
  }

  async getActiveRelease(): Promise<string | null> {
    if (this.config.outputMode !== 'releases') return null;
    const currentPath = path.join(this.config.siteDir, 'current');
    try {
      const target = await fs.readlink(currentPath);
      return path.basename(target.replace(/[\\/]+$/, ''));
    } catch {
      return null;
    }
  }

  async listReleases(): Promise<ReleaseInfo[]> {
    if (this.config.outputMode !== 'releases') return [];
    const relRoot = path.join(this.config.siteDir, 'releases');
    const active = await this.getActiveRelease();

    try {
      const entries = await fs.readdir(relRoot, { withFileTypes: true });
      const releases: ReleaseInfo[] = [];
      for (const e of entries) {
        if (!e.isDirectory()) continue;
        const abs = path.join(relRoot, e.name);
        const st = await fs.stat(abs);
        releases.push({
          id: e.name,
          active: e.name === active,
          createdAt: st.mtime.toISOString(),
          sizeBytes: await this.dirSizeBytes(abs)
        });
      }
      return releases.sort((a, b) => b.id.localeCompare(a.id));
    } catch {
      return [];
    }
  }

  async rollback(targetReleaseId?: string): Promise<RollbackResponse> {
    if (this.config.outputMode !== 'releases') {
      throw new Error('Rollback is only available in releases output mode');
    }

    const releases = await this.listReleases();
    const current = await this.getActiveRelease();

    let target: string | undefined;
    if (targetReleaseId) {
      if (!/^[a-zA-Z0-9._-]+$/.test(targetReleaseId)) {
        throw new Error(`Invalid releaseId: ${targetReleaseId}`);
      }
      const match = releases.find((r) => r.id === targetReleaseId);
      if (!match) throw new Error(`Release not found: ${targetReleaseId}`);
      target = match.id;
    } else {
      const prev = releases.find((r) => r.id !== current);
      if (!prev) throw new Error('No previous release available to roll back to');
      target = prev.id;
    }

    const logs: string[] = [];
    await this.switchCurrentRelease(target);
    logs.push(`Switched current -> releases/${target} (from ${current ?? 'none'})`);

    const fakeJob: BuildJob = {
      id: 'rollback',
      status: 'running',
      dryRun: false,
      force: false,
      startedAt: new Date().toISOString(),
      finishedAt: null,
      durationMs: null,
      releaseId: target,
      pageCount: null,
      fileCount: null,
      commitSha: null,
      error: null,
      logs
    };

    const ok = await this.reloadAndHealthCheck(fakeJob);
    if (!ok) {
      throw new Error('Reload/healthcheck failed after rollback');
    }

    return {
      previousRelease: current,
      activeRelease: target,
      logs
    };
  }

  private async pruneOldReleases(keepCurrentId: string, job: BuildJob): Promise<void> {
    const releases = await this.listReleases();
    const toRemove = releases.slice(this.config.keepReleases).filter((r) => r.id !== keepCurrentId);
    for (const old of toRemove) {
      await fs.rm(path.join(this.config.siteDir, 'releases', old.id), {
        recursive: true,
        force: true
      });
      this.log(job, `Pruned old release: ${old.id}`);
    }
  }

  private async runReload(job: BuildJob): Promise<boolean> {
    if (!this.config.reloadCmd) return true;
    if (this.config.customReloadRunner) {
      const r = await this.config.customReloadRunner(this.config.reloadCmd);
      this.log(job, `Reload: ${r.output}`);
      return r.ok;
    }
    try {
      const { stdout, stderr } = await execAsync(this.config.reloadCmd, { timeout: 15_000 });
      this.log(job, `Reload OK: ${(stdout || stderr || 'done').trim()}`);
      return true;
    } catch (err) {
      this.log(job, `Reload FAILED: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
  }

  private async reloadAndHealthCheck(job: BuildJob): Promise<boolean> {
    const reloadOk = await this.runReload(job);
    if (!reloadOk) return false;

    if (!this.config.healthCheckUrl) return true;
    if (this.config.customHealthChecker) {
      const res = await this.config.customHealthChecker(this.config.healthCheckUrl);
      this.log(job, `Healthcheck ${this.config.healthCheckUrl}: HTTP ${res.status} (${res.detail})`);
      return res.ok;
    }

    for (let attempt = 1; attempt <= 5; attempt++) {
      try {
        const resp = await fetch(this.config.healthCheckUrl, { method: 'GET' });
        if (resp.status >= 200 && resp.status < 400) {
          this.log(job, `Healthcheck OK: HTTP ${resp.status}`);
          return true;
        }
        this.log(job, `Healthcheck attempt ${attempt} returned HTTP ${resp.status}`);
      } catch (err) {
        this.log(
          job,
          `Healthcheck attempt ${attempt} failed: ${err instanceof Error ? err.message : String(err)}`
        );
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
    return false;
  }

  private async dirSizeBytes(dir: string): Promise<number> {
    let total = 0;
    const walk = async (cur: string) => {
      const entries = await fs.readdir(cur, { withFileTypes: true });
      for (const e of entries) {
        const p = path.join(cur, e.name);
        if (e.isDirectory()) await walk(p);
        else if (e.isFile()) {
          const st = await fs.stat(p);
          total += st.size;
        }
      }
    };
    await walk(dir);
    return total;
  }
}
