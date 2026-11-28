import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import type { ServerConfig } from '../src/config.js';
import { HugoBuilder } from '../src/hugo/builder.js';
import {
  compareSemver,
  detectThemeMinHugoVersion,
  parseHugoSemver,
  runSiteDoctor
} from '../src/hugo/doctor.js';
import { HugoFileStore } from '../src/store/fileStore.js';
import { HugoGitStore } from '../src/store/gitStore.js';
import { ensureAuthAndTemplate, formatOnboardingBanner } from '../src/tokenInit.js';

const execFileAsync = promisify(execFile);
const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!();
  }
});

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  cleanups.push(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

describe('HugoGitStore: .gitignore merge & nested .git migration', () => {
  it('idempotently merges missing managed rules into existing .gitignore without losing user rules', async () => {
    const srcDir = await makeTempDir('hugo-gitignore-');
    await fs.writeFile(srcDir + '/.gitignore', '# My custom rules\n*.bak\npublic/\n', 'utf8');

    const gitStore = new HugoGitStore(srcDir, true, 'Tester', 'test@localhost');
    const missingBefore = await gitStore.checkMissingGitignoreRules();
    expect(missingBefore).toContain('.hugo-console-tmp-*');
    expect(missingBefore).toContain('_remotely-save-metadata*');
    expect(missingBefore).not.toContain('public/');

    const added1 = await gitStore.ensureGitignoreRules();
    expect(added1.length).toBe(missingBefore.length);

    const content = await fs.readFile(path.join(srcDir, '.gitignore'), 'utf8');
    expect(content).toContain('*.bak');
    expect(content).toContain('.hugo-console-tmp-*');
    expect(content).toContain('_remotely-save-metadata*');

    // Second run must be 100% idempotent
    const added2 = await gitStore.ensureGitignoreRules();
    expect(added2).toEqual([]);
  });

  it('detects nested content/.git, blocks broken gitlink commits, and safely archives & migrates to unified root repo', async () => {
    const srcDir = await makeTempDir('hugo-nested-git-');
    const backupDir = await makeTempDir('hugo-nested-bak-');
    const contentDir = path.join(srcDir, 'content');
    const postDir = path.join(contentDir, 'posts', '2026-11-28-hello');
    await fs.mkdir(postDir, { recursive: true });
    await fs.writeFile(path.join(srcDir, 'hugo.yaml'), 'title: "Nested Test"\n', 'utf8');
    await fs.writeFile(path.join(postDir, 'index.md'), '---\ntitle: "V1"\n---\nfirst version\n', 'utf8');

    // Simulate legacy setup where content/ has its own nested .git repository
    await execFileAsync('git', ['-C', contentDir, 'init']);
    await execFileAsync('git', ['-C', contentDir, 'add', '-A']);
    await execFileAsync('git', [
      '-C',
      contentDir,
      '-c',
      'user.name=Old',
      '-c',
      'user.email=old@localhost',
      'commit',
      '-m',
      'legacy content commit'
    ]);

    const gitStore = new HugoGitStore(srcDir, true, 'Console', 'console@localhost');
    expect(await gitStore.detectNestedGitRepos()).toEqual(['content/.git']);

    // commitSnapshot must refuse to silently create a broken gitlink
    const blockedSha = await gitStore.commitSnapshot('should not create gitlink');
    expect(blockedSha).toBeNull();

    // Migrate nested .git cleanly
    const mig = await gitStore.migrateNestedGitRepos(backupDir);
    expect(mig.migrated).toEqual(['content/.git']);
    expect(mig.backups).toHaveLength(1);
    expect(mig.commitSha).toBeTruthy();

    // Backup archive exists and nested .git is gone
    await expect(fs.access(mig.backups[0])).resolves.toBeUndefined();
    expect(await gitStore.detectNestedGitRepos()).toEqual([]);
    expect(await gitStore.detectGitlinks()).toEqual([]);

    // Subsequent edits in content/posts/ are now properly tracked & restorable!
    await fs.writeFile(path.join(postDir, 'index.md'), '---\ntitle: "V2"\n---\nsecond version\n', 'utf8');
    const sha2 = await gitStore.commitSnapshot('update to V2');
    expect(sha2).toBeTruthy();
    expect(sha2).not.toBe(mig.commitSha);

    await gitStore.restore(mig.commitSha!, 'content/posts/2026-11-28-hello/index.md');
    const restored = await fs.readFile(path.join(postDir, 'index.md'), 'utf8');
    expect(restored).toContain('first version');
  });
});

describe('doctor: upward-compatible Hugo SemVer & theme min_version checks', () => {
  it('compares Hugo versions strictly numerically (upward compatible across 0.x and 1.x)', () => {
    const v146 = parseHugoSemver('hugo v0.146.0-abc+extended linux/amd64')!;
    const v158 = parseHugoSemver('0.158')!;
    const v169 = parseHugoSemver('hugo v0.169.0+extended linux/amd64')!;
    const v200 = parseHugoSemver('hugo v0.200.1+extended linux/amd64')!;
    const v100 = parseHugoSemver('hugo v1.0.0+extended linux/amd64')!;

    expect(compareSemver(v146, v158)).toBe(-1);
    expect(compareSemver(v169, v158)).toBe(1);
    expect(compareSemver(v200, v158)).toBe(1);
    expect(compareSemver(v100, v158)).toBe(1);
  });

  it('flags HUGO_VERSION_TOO_OLD when installed Hugo < theme min_version, and accepts higher versions', async () => {
    const srcDir = await makeTempDir('hugo-theme-ver-');
    await fs.mkdir(path.join(srcDir, 'themes', 'PaperMod'), { recursive: true });
    await fs.writeFile(path.join(srcDir, 'hugo.yaml'), 'title: "T"\ntheme: "PaperMod"\n', 'utf8');
    await fs.writeFile(
      path.join(srcDir, 'themes', 'PaperMod', 'theme.toml'),
      'name = "PaperMod"\nmin_version = "0.158.0"\n',
      'utf8'
    );

    expect(await detectThemeMinHugoVersion(srcDir, 'PaperMod')).toBe('0.158.0');

    const baseCfg: ServerConfig = {
      host: '127.0.0.1',
      port: 8082,
      token: 'tok',
      dataDir: srcDir,
      srcDir,
      outputMode: 'directory',
      destDir: path.join(srcDir, 'public'),
      siteDir: path.join(srcDir, 'site'),
      keepReleases: 5,
      buildMode: 'local',
      hugoBin: 'hugo',
      hugoArgs: [],
      dockerBin: 'docker',
      gitEnabled: false,
      gitAuthorName: 'T',
      gitAuthorEmail: 't@localhost',
      corsOrigin: '*',
      maxBodyBytes: 1024 * 1024,
      mockBuild: false,
      printConfigOnStart: false
    };

    const fileStore = new HugoFileStore(srcDir);
    const gitStore = new HugoGitStore(srcDir, false, 'T', 't@localhost');

    // Old Hugo 0.146.0 -> HUGO_VERSION_TOO_OLD error
    const oldBuilder = new HugoBuilder(baseCfg, fileStore, gitStore);
    oldBuilder.getHugoVersion = async () => 'hugo v0.146.0+extended linux/amd64';
    const badReport = await runSiteDoctor({ config: baseCfg, fileStore, gitStore, builder: oldBuilder });
    expect(badReport.ok).toBe(false);
    expect(badReport.warnings.some((w) => w.code === 'HUGO_VERSION_TOO_OLD')).toBe(true);

    // Newer Hugo 0.169.0 & future 1.2.0 -> upward compatible OK!
    const okBuilder = new HugoBuilder(baseCfg, fileStore, gitStore);
    okBuilder.getHugoVersion = async () => 'hugo v0.169.0+extended linux/amd64';
    const okReport = await runSiteDoctor({ config: baseCfg, fileStore, gitStore, builder: okBuilder });
    expect(okReport.warnings.some((w) => w.code === 'HUGO_VERSION_TOO_OLD')).toBe(false);

    const futureBuilder = new HugoBuilder(baseCfg, fileStore, gitStore);
    futureBuilder.getHugoVersion = async () => 'hugo v1.2.0+extended linux/amd64';
    const futureReport = await runSiteDoctor({
      config: baseCfg,
      fileStore,
      gitStore,
      builder: futureBuilder
    });
    expect(futureReport.warnings.some((w) => w.code === 'HUGO_VERSION_TOO_OLD')).toBe(false);
  });

  it('injects HUGO_PLUGIN_FORBIDDEN_PATTERNS into template and supports raw --json output', async () => {
    const dataDir = await makeTempDir('hugo-tpl-');
    const cfg: ServerConfig = {
      host: '127.0.0.1',
      port: 8082,
      token: 'AUTO',
      publicUrl: 'https://sync.example.com',
      dataDir,
      srcDir: dataDir,
      outputMode: 'releases',
      destDir: path.join(dataDir, 'public'),
      siteDir: path.join(dataDir, 'site'),
      keepReleases: 5,
      buildMode: 'local',
      hugoBin: 'hugo',
      hugoArgs: [],
      dockerBin: 'docker',
      gitEnabled: false,
      gitAuthorName: 'T',
      gitAuthorEmail: 't@localhost',
      corsOrigin: '*',
      pluginForbiddenPatterns: ['internal\\.example\\.net', 'bad-cdn\\.com'],
      maxBodyBytes: 1024 * 1024,
      mockBuild: false,
      printConfigOnStart: false
    };

    const res = await ensureAuthAndTemplate(cfg);
    expect(res.pluginDataTemplate.forbiddenPatterns).toEqual([
      'internal\\.example\\.net',
      'bad-cdn\\.com'
    ]);

    const jsonOnly = formatOnboardingBanner(res, { jsonOnly: true });
    const parsed = JSON.parse(jsonOnly);
    expect(parsed.apiToken).toBe(res.token);
    expect(parsed.forbiddenPatterns).toEqual(['internal\\.example\\.net', 'bad-cdn\\.com']);
  });
});
