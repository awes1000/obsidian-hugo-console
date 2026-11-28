import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type {
  BuildJob,
  GitLogResponse,
  HealthResponse,
  ManifestResponse,
  ReleasesResponse,
  RollbackResponse
} from '@hugo-console/shared';
import { createHugoConsoleApp, type HugoConsoleApp } from '../src/app.js';
import type { ServerConfig } from '../src/config.js';

const TOKEN = 'test-secret-token-123456';
const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!;
    await fn();
  }
});

async function createTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  cleanups.push(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });
  return dir;
}

async function seedYamlHugoSite(srcDir: string): Promise<void> {
  await fs.mkdir(path.join(srcDir, 'content', 'posts', '2026-10-24-keyboard'), { recursive: true });
  await fs.mkdir(path.join(srcDir, 'assets', 'css', 'extended'), { recursive: true });
  await fs.mkdir(path.join(srcDir, 'i18n'), { recursive: true });
  await fs.mkdir(path.join(srcDir, 'layouts'), { recursive: true });
  await fs.mkdir(path.join(srcDir, 'static'), { recursive: true });
  await fs.mkdir(path.join(srcDir, 'themes', 'SomeTheme'), { recursive: true });
  await fs.mkdir(path.join(srcDir, 'public'), { recursive: true });

  await fs.writeFile(
    path.join(srcDir, 'hugo.yaml'),
    `baseURL: "https://demo.example.com/"
title: "Demo Blog"
theme: "PaperMod"
timeZone: "Asia/Shanghai"
permalinks:
  posts: "/posts/:slugorcontentbasename/"
params:
  mainSections: ["posts"]
`,
    'utf8'
  );

  await fs.writeFile(
    path.join(srcDir, 'content', 'posts', '2026-10-24-keyboard', 'index.md'),
    `---
title: "换了个键盘"
date: 2026-10-24T22:40:00+08:00
draft: false
tags: ["杂记"]
---

初始内容。
`,
    'utf8'
  );

  await fs.writeFile(path.join(srcDir, 'content', 'about.md'), `---\ntitle: "About"\n---\nHi\n`, 'utf8');
  await fs.writeFile(path.join(srcDir, 'assets', 'css', 'extended', 'custom.css'), `body { color: #111; }\n`, 'utf8');
  await fs.writeFile(path.join(srcDir, 'i18n', 'zh-cn.yaml'), `- id: home\n  translation: "首页"\n`, 'utf8');
  await fs.writeFile(path.join(srcDir, 'layouts', '404.html'), `<h1>404</h1>\n`, 'utf8');
  await fs.writeFile(path.join(srcDir, 'static', 'robots.txt'), `User-agent: *\n`, 'utf8');

  // Protected dirs that must NEVER appear in manifest
  await fs.writeFile(path.join(srcDir, 'themes', 'SomeTheme', 'theme.toml'), `name = "secret"\n`, 'utf8');
  await fs.writeFile(path.join(srcDir, 'public', 'index.html'), `<html>old</html>\n`, 'utf8');
}

async function seedTomlConfigDirSite(srcDir: string): Promise<void> {
  await fs.mkdir(path.join(srcDir, 'config', '_default'), { recursive: true });
  await fs.mkdir(path.join(srcDir, 'content', 'blog', 'first-post'), { recursive: true });
  await fs.mkdir(path.join(srcDir, 'data'), { recursive: true });
  await fs.mkdir(path.join(srcDir, 'archetypes'), { recursive: true });

  await fs.writeFile(
    path.join(srcDir, 'config', '_default', 'hugo.toml'),
    `baseURL = "https://toml.example.org/"
title = "TOML Site"
languageCode = "en"
timeZone = "UTC"
`,
    'utf8'
  );
  await fs.writeFile(
    path.join(srcDir, 'config', '_default', 'params.toml'),
    `mainSections = ["blog"]\n`,
    'utf8'
  );
  await fs.writeFile(
    path.join(srcDir, 'content', 'blog', 'first-post', 'index.md'),
    `+++\ntitle = "First TOML Post"\ndate = "2026-11-01T00:00:00Z"\ndraft = false\n+++\n\nHello!\n`,
    'utf8'
  );
  await fs.writeFile(path.join(srcDir, 'data', 'links.json'), `{"friends":[]}\n`, 'utf8');
  await fs.writeFile(path.join(srcDir, 'archetypes', 'default.md'), `---\ntitle: "{{ .Name }}"\n---\n`, 'utf8');
}

async function startTestApp(overrides: Partial<ServerConfig>): Promise<{ app: HugoConsoleApp; baseUrl: string }> {
  const srcDir = overrides.srcDir ?? (await createTempDir('hugo-src-'));
  const siteDir = overrides.siteDir ?? (await createTempDir('hugo-site-'));
  const dataDir = overrides.dataDir ?? (await createTempDir('hugo-data-'));
  const destDir = overrides.destDir ?? path.join(srcDir, 'public');

  const config: ServerConfig = {
    host: '127.0.0.1',
    port: 0,
    token: TOKEN,
    dataDir,
    srcDir,
    outputMode: 'directory',
    destDir,
    siteDir,
    keepReleases: 2,
    buildMode: 'local',
    hugoBin: 'hugo',
    hugoArgs: ['--minify'],
    dockerBin: 'docker',
    gitEnabled: true,
    gitAuthorName: 'Test Bot',
    gitAuthorEmail: 'test@localhost',
    corsOrigin: '*',
    maxBodyBytes: 8 * 1024 * 1024,
    mockBuild: true,
    printConfigOnStart: false,
    ...overrides
  };

  const app = createHugoConsoleApp(config);
  const info = await app.start();
  cleanups.push(() => app.close());
  return { app, baseUrl: info.url };
}

function authHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    Authorization: `Bearer ${TOKEN}`,
    ...extra
  };
}

describe('Hugo Console Server E2E', () => {
  it('enforces Bearer auth, CORS preflight, and scans YAML site excluding protected paths', async () => {
    const srcDir = await createTempDir('hugo-yaml-');
    await seedYamlHugoSite(srcDir);
    const { baseUrl } = await startTestApp({ srcDir });

    // Missing auth -> 401
    const unauth = await fetch(`${baseUrl}/api/v1/health`);
    expect(unauth.status).toBe(401);

    // Wrong token -> 401
    const badAuth = await fetch(`${baseUrl}/api/v1/health`, {
      headers: { Authorization: 'Bearer wrong-token' }
    });
    expect(badAuth.status).toBe(401);

    // CORS preflight -> 204
    const preflight = await fetch(`${baseUrl}/api/v1/manifest`, { method: 'OPTIONS' });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-origin')).toBe('*');

    // Health check
    const healthResp = await fetch(`${baseUrl}/api/v1/health`, { headers: authHeaders() });
    expect(healthResp.status).toBe(200);
    const health = (await healthResp.json()) as HealthResponse;
    expect(health.status).toBe('ok');
    expect(health.siteProfile.title).toBe('Demo Blog');

    // Manifest lists all editable categories & maps hugo.yaml -> config/hugo.yaml, excluding themes & public
    const manifestResp = await fetch(`${baseUrl}/api/v1/manifest`, { headers: authHeaders() });
    expect(manifestResp.status).toBe(200);
    const manifest = (await manifestResp.json()) as ManifestResponse;
    const paths = manifest.files.map((f) => f.path);

    expect(paths).toContain('config/hugo.yaml');
    expect(paths).toContain('content/posts/2026-10-24-keyboard/index.md');
    expect(paths).toContain('content/about.md');
    expect(paths).toContain('assets/css/extended/custom.css');
    expect(paths).toContain('i18n/zh-cn.yaml');
    expect(paths).toContain('layouts/404.html');
    expect(paths).toContain('static/robots.txt');
    expect(paths.some((p) => p.includes('themes/'))).toBe(false);
    expect(paths.some((p) => p.includes('public/'))).toBe(false);
  });

  it('supports TOML config/_default/* sites with data/ and archetypes/', async () => {
    const srcDir = await createTempDir('hugo-toml-');
    await seedTomlConfigDirSite(srcDir);
    const { baseUrl } = await startTestApp({ srcDir });

    const manifestResp = await fetch(`${baseUrl}/api/v1/manifest`, { headers: authHeaders() });
    const manifest = (await manifestResp.json()) as ManifestResponse;
    expect(manifest.siteProfile.title).toBe('TOML Site');
    expect(manifest.siteProfile.configFormat).toBe('toml');
    expect(manifest.siteProfile.mainSections).toEqual(['blog']);

    const paths = manifest.files.map((f) => f.path);
    expect(paths).toContain('config/_default/hugo.toml');
    expect(paths).toContain('config/_default/params.toml');
    expect(paths).toContain('content/blog/first-post/index.md');
    expect(paths).toContain('data/links.json');
    expect(paths).toContain('archetypes/default.md');
  });

  it('handles file CRUD, If-Match 409 conflicts, config syntax validation, and atomic bundle move', async () => {
    const srcDir = await createTempDir('hugo-crud-');
    await seedYamlHugoSite(srcDir);
    const { baseUrl } = await startTestApp({ srcDir });

    // Path traversal blocked
    const traversal = await fetch(`${baseUrl}/api/v1/files?path=../../etc/passwd`, {
      headers: authHeaders()
    });
    expect(traversal.status).toBe(400);

    // Invalid YAML config rejected before writing
    const badYaml = await fetch(`${baseUrl}/api/v1/files?path=config/hugo.yaml`, {
      method: 'PUT',
      headers: authHeaders(),
      body: 'title: [unclosed'
    });
    expect(badYaml.status).toBe(400);

    // Read file and get ETag
    const getResp = await fetch(
      `${baseUrl}/api/v1/files?path=${encodeURIComponent('content/posts/2026-10-24-keyboard/index.md')}`,
      { headers: authHeaders() }
    );
    expect(getResp.status).toBe(200);
    const etag = getResp.headers.get('etag')!;
    expect(etag).toBeTruthy();

    // Update with wrong If-Match -> 409 Conflict
    const conflictResp = await fetch(
      `${baseUrl}/api/v1/files?path=${encodeURIComponent('content/posts/2026-10-24-keyboard/index.md')}`,
      {
        method: 'PUT',
        headers: authHeaders({ 'If-Match': '"deadbeef"' }),
        body: 'overwrite attempt'
      }
    );
    expect(conflictResp.status).toBe(409);

    // Update with matching If-Match -> 200
    const okPut = await fetch(
      `${baseUrl}/api/v1/files?path=${encodeURIComponent('content/posts/2026-10-24-keyboard/index.md')}`,
      {
        method: 'PUT',
        headers: authHeaders({ 'If-Match': etag }),
        body: '---\ntitle: "换了个新键盘"\ndate: 2026-10-24T22:40:00+08:00\n---\n更新正文。\n'
      }
    );
    expect(okPut.status).toBe(200);

    // Atomic directory move (rename post bundle slug)
    const moveResp = await fetch(`${baseUrl}/api/v1/files/move`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        from: 'content/posts/2026-10-24-keyboard',
        to: 'content/posts/2026-10-24-new-keyboard',
        isDirectory: true
      })
    });
    expect(moveResp.status).toBe(200);
    const moveData = (await moveResp.json()) as { moved: Array<{ from: string; to: string }> };
    expect(moveData.moved).toEqual([
      {
        from: 'content/posts/2026-10-24-keyboard/index.md',
        to: 'content/posts/2026-10-24-new-keyboard/index.md'
      }
    ]);
  });

  it('supports releases mode builds, failure isolation, healthcheck auto-rollback, manual rollback, and git restore', async () => {
    const srcDir = await createTempDir('hugo-rel-src-');
    const siteDir = await createTempDir('hugo-rel-site-');
    await seedYamlHugoSite(srcDir);

    let shouldFailBuild = false;
    let shouldFailHealth = false;

    const { baseUrl } = await startTestApp({
      srcDir,
      siteDir,
      outputMode: 'releases',
      keepReleases: 2,
      reloadCmd: 'mock-reload',
      healthCheckUrl: 'http://mock-health.local/',
      mockBuild: false,
      customBuildRunner: async (ctx) => {
        if (shouldFailBuild) {
          return { exitCode: 1, stdout: '', stderr: 'Error: template syntax error at layouts/404.html:1' };
        }
        await fs.mkdir(ctx.destination, { recursive: true });
        const content = await fs.readFile(
          path.join(ctx.srcDir, 'content', 'posts', '2026-10-24-keyboard', 'index.md'),
          'utf8'
        );
        await fs.writeFile(path.join(ctx.destination, 'index.html'), `<html>${content}</html>`, 'utf8');
        return { exitCode: 0, stdout: 'Built 1 page', stderr: '' };
      },
      customReloadRunner: async () => ({ ok: true, output: 'reloaded' }),
      customHealthChecker: async () =>
        shouldFailHealth
          ? { ok: false, status: 502, detail: 'Bad Gateway' }
          : { ok: true, status: 200, detail: 'OK' }
    });

    // Build #1 (initial)
    const b1Resp = await fetch(`${baseUrl}/api/v1/build`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ commitMessage: 'initial build' })
    });
    expect(b1Resp.status).toBe(200);
    const b1 = (await b1Resp.json()) as BuildJob;
    expect(b1.status).toBe('success');
    expect(b1.releaseId).toBeTruthy();
    expect(b1.commitSha).toBeTruthy();

    // Update post and run Build #2
    await fetch(
      `${baseUrl}/api/v1/files?path=${encodeURIComponent('content/posts/2026-10-24-keyboard/index.md')}`,
      {
        method: 'PUT',
        headers: authHeaders(),
        body: '---\ntitle: "V2"\ndate: 2026-10-24T22:40:00+08:00\n---\n第二版内容。\n'
      }
    );
    const b2Resp = await fetch(`${baseUrl}/api/v1/build`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ commitMessage: 'v2 update' })
    });
    const b2 = (await b2Resp.json()) as BuildJob;
    expect(b2.status).toBe('success');
    expect(b2.releaseId).not.toBe(b1.releaseId);

    // Dry-run build should NOT alter active release
    const dryResp = await fetch(`${baseUrl}/api/v1/build`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ dryRun: true })
    });
    const dryJob = (await dryResp.json()) as BuildJob;
    expect(dryJob.status).toBe('success');
    expect(dryJob.releaseId).toBeNull();

    // Failing build leaves active release intact
    shouldFailBuild = true;
    const failResp = await fetch(`${baseUrl}/api/v1/build`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({})
    });
    expect(failResp.status).toBe(500);
    const failJob = (await failResp.json()) as BuildJob;
    expect(failJob.status).toBe('failed');
    expect(failJob.error).toContain('template syntax error');
    shouldFailBuild = false;

    let rels = (await (await fetch(`${baseUrl}/api/v1/releases`, { headers: authHeaders() })).json()) as ReleasesResponse;
    expect(rels.activeRelease).toBe(b2.releaseId);

    // Healthcheck failure triggers automatic rollback to b2
    shouldFailHealth = true;
    const badHealthResp = await fetch(`${baseUrl}/api/v1/build`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({})
    });
    expect(badHealthResp.status).toBe(500);
    shouldFailHealth = false;

    rels = (await (await fetch(`${baseUrl}/api/v1/releases`, { headers: authHeaders() })).json()) as ReleasesResponse;
    expect(rels.activeRelease).toBe(b2.releaseId);

    // Manual rollback to b1
    const rbResp = await fetch(`${baseUrl}/api/v1/releases/rollback`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ releaseId: b1.releaseId })
    });
    expect(rbResp.status).toBe(200);
    const rb = (await rbResp.json()) as RollbackResponse;
    expect(rb.activeRelease).toBe(b1.releaseId);

    // Git log & restore back to b1's commit
    const gitLogResp = await fetch(`${baseUrl}/api/v1/git/log`, { headers: authHeaders() });
    const gitLog = (await gitLogResp.json()) as GitLogResponse;
    expect(gitLog.enabled).toBe(true);
    expect(gitLog.commits.length).toBeGreaterThanOrEqual(2);

    const restoreResp = await fetch(`${baseUrl}/api/v1/git/restore`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        sha: b1.commitSha,
        path: 'content/posts/2026-10-24-keyboard/index.md',
        autoBuild: true
      })
    });
    expect(restoreResp.status).toBe(200);

    const restoredFile = await fetch(
      `${baseUrl}/api/v1/files?path=${encodeURIComponent('content/posts/2026-10-24-keyboard/index.md')}`,
      { headers: authHeaders() }
    );
    const restoredText = await restoredFile.text();
    expect(restoredText).toContain('初始内容');
  });
});
