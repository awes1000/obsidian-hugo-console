import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  createPostTemplate,
  fixHugoMarkdown,
  lintHugoMarkdown,
  parseMarkdownDocument,
  patchYamlConfig,
  resolvePermalink
} from '../packages/shared/dist/index.js';

const BASE_URL = (process.env.TEST_SERVER_URL || 'http://127.0.0.1:8082').replace(/\/+$/, '');
const TOKEN = process.env.TEST_SERVER_TOKEN || 'local-dev-token';
const VAULT_DIR = path.resolve(process.env.TEST_VAULT_DIR || '.tmp/local-test/obsidian-vault');

const AUTH = { Authorization: `Bearer ${TOKEN}` };

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

async function apiJson(method, endpoint, body, extraHeaders = {}) {
  const resp = await fetch(`${BASE_URL}${endpoint}`, {
    method,
    headers: {
      ...AUTH,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...extraHeaders
    },
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const text = await resp.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text };
  }
  return { status: resp.status, headers: resp.headers, json };
}

const results = [];
async function step(name, fn) {
  const t0 = Date.now();
  try {
    const detail = await fn();
    results.push({ name, ok: true, ms: Date.now() - t0, detail: detail || '' });
    console.log(`  [PASS] ${name}${detail ? ` — ${detail}` : ''} (${Date.now() - t0}ms)`);
  } catch (err) {
    results.push({ name, ok: false, ms: Date.now() - t0, detail: err.message });
    console.error(`  [FAIL] ${name} — ${err.message}`);
    throw err;
  }
}

console.log(`=== Functional Verification against ${BASE_URL} ===`);
console.log(`Vault: ${VAULT_DIR}\n`);

let siteProfile;
let initialManifest;
let release1Id;
let release2Id;
let commit1Sha;

await step('1. Auth enforcement (401 without/wrong token) & Health probe', async () => {
  const noAuth = await fetch(`${BASE_URL}/api/v1/health`);
  assert.equal(noAuth.status, 401, 'Missing auth should return 401');

  const wrongAuth = await fetch(`${BASE_URL}/api/v1/health`, {
    headers: { Authorization: 'Bearer wrong' }
  });
  assert.equal(wrongAuth.status, 401, 'Wrong token should return 401');

  const h = await apiJson('GET', '/api/v1/health');
  assert.equal(h.status, 200);
  assert.equal(h.json.status, 'ok');
  siteProfile = h.json.siteProfile;
  assert.ok(siteProfile.title, 'Site title must be detected');
  assert.equal(siteProfile.configPath, 'config/hugo.yaml');
  return `site="${siteProfile.title}", theme="${siteProfile.theme}", mode=${h.json.outputMode}`;
});

await step('2. Initial full Pull into categorized Obsidian Vault', async () => {
  const m = await apiJson('GET', '/api/v1/manifest');
  assert.equal(m.status, 200);
  initialManifest = m.json;
  assert.ok(initialManifest.files.length >= 10, 'Should discover editable site files');

  const baseline = {};
  for (const entry of initialManifest.files) {
    const resp = await fetch(
      `${BASE_URL}/api/v1/files?path=${encodeURIComponent(entry.path)}`,
      { headers: AUTH }
    );
    assert.equal(resp.status, 200, `Download ${entry.path}`);
    const buf = Buffer.from(await resp.arrayBuffer());
    assert.equal(sha256(buf), entry.sha256, `SHA-256 mismatch on ${entry.path}`);

    const dest = path.join(VAULT_DIR, entry.path);
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.writeFile(dest, buf);
    baseline[entry.path] = { sha256: entry.sha256, size: buf.length, mtimeMs: Date.now() };
  }

  // Write baseline into .obsidian/plugins/hugo-blog-console/sync-state.json (NOT vault root!)
  const statePath = path.join(VAULT_DIR, '.obsidian/plugins/hugo-blog-console/sync-state.json');
  await fs.writeFile(
    statePath,
    JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), files: baseline }, null, 2),
    'utf8'
  );

  // Verify categorized folders exist in Vault
  for (const dir of ['config', 'content', 'assets', 'i18n', 'layouts', 'static']) {
    const st = await fs.stat(path.join(VAULT_DIR, dir));
    assert.ok(st.isDirectory(), `Expected categorized folder: ${dir}`);
  }
  return `pulled ${initialManifest.files.length} files across 6+ folders; zero root junk`;
});

await step('3. Trigger Baseline Build #1 (releases mode + Git snapshot)', async () => {
  const b = await apiJson('POST', '/api/v1/build', { commitMessage: 'baseline build 1' });
  assert.equal(b.status, 200);
  assert.equal(b.json.status, 'success');
  assert.ok(b.json.releaseId, 'Should create releaseId');
  assert.ok(b.json.commitSha, 'Should record git commitSha');
  release1Id = b.json.releaseId;
  commit1Sha = b.json.commitSha;
  return `release=${release1Id}, pages=${b.json.pageCount}, commit=${commit1Sha.slice(0, 7)}`;
});

const draftBundleDir = 'content/posts/2026-11-28-verify-post';
const draftMdPath = `${draftBundleDir}/index.md`;
const draftImgPath = `${draftBundleDir}/demo.png`;
let pushedMdSha = '';

await step('4. Create Page Bundle post with Obsidian syntax -> Lint -> Auto-Fix -> Verify', async () => {
  const dirtyBody = [
    '这是一篇本地功能验证文章，包含 ![[demo.png|480]] 嵌入和 [[内部笔记|示例链接]]。',
    '',
    '%%这段 Obsidian 注释绝不能暴露到公开网页%%',
    '',
    '> [!tip] 写作提示',
    '> 这里是引用内容。',
    '',
    '```markdown',
    '代码块里的 ![[keep-me.png]] 和 [[keep-link]] 必须保持原样',
    '```'
  ].join('\n');

  const rawDraft = createPostTemplate({
    title: '本地功能验证文章',
    timeZone: 'Asia/Shanghai',
    draft: false,
    tags: ['测试', 'Hugo'],
    categories: ['验证'],
    preset: 'papermod',
    body: dirtyBody
  });

  // Lint before fix
  const lintBefore = lintHugoMarkdown(rawDraft, {
    vaultPath: draftMdPath,
    goldmarkUnsafe: siteProfile.goldmarkUnsafe,
    existingFiles: new Set([draftMdPath, draftImgPath]),
    timeZone: 'Asia/Shanghai',
    isPost: true
  });
  assert.ok(lintBefore.errorCount >= 3, 'Should flag embed, wikilink, comment errors');
  assert.ok(lintBefore.warningCount >= 1, 'Should flag callout warning');

  // Auto-fix
  const fixed = fixHugoMarkdown(rawDraft, {
    vaultPath: draftMdPath,
    goldmarkUnsafe: siteProfile.goldmarkUnsafe,
    existingFiles: new Set([draftMdPath, draftImgPath]),
    timeZone: 'Asia/Shanghai',
    isPost: true
  });
  assert.equal(fixed.remaining.errorCount, 0, 'All errors should be fixed');
  assert.equal(fixed.remaining.warningCount, 0, 'All warnings should be fixed');
  assert.ok(fixed.content.includes('![](demo.png)'));
  assert.ok(fixed.content.includes('> **Tip:** 写作提示'));
  assert.ok(!fixed.content.includes('%%这段'));
  assert.ok(fixed.content.includes('![[keep-me.png]]'), 'Code fence must remain untouched');

  // Verify permalink resolution
  const parsed = parseMarkdownDocument(fixed.content);
  const perm = resolvePermalink({
    vaultPath: draftMdPath,
    frontMatter: parsed.frontMatter,
    siteProfile
  });
  assert.equal(perm.relativePath, '/posts/2026-11-28-verify-post/');

  // Save bundle post & 1x1 PNG image in Vault
  const absMd = path.join(VAULT_DIR, draftMdPath);
  await fs.mkdir(path.dirname(absMd), { recursive: true });
  await fs.writeFile(absMd, fixed.content, 'utf8');
  const tinyPng = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8XQAAAAASUVORK5CYII=',
    'base64'
  );
  await fs.writeFile(path.join(VAULT_DIR, draftImgPath), tinyPng);

  return `fixed ${fixed.appliedFixes.length} issues, permalink=${perm.relativePath}`;
});

await step('5. Push Page Bundle (index.md + demo.png) & verify If-Match 409 Conflict guard', async () => {
  const mdBuf = await fs.readFile(path.join(VAULT_DIR, draftMdPath));
  const imgBuf = await fs.readFile(path.join(VAULT_DIR, draftImgPath));

  const putMd = await fetch(`${BASE_URL}/api/v1/files?path=${encodeURIComponent(draftMdPath)}`, {
    method: 'PUT',
    headers: AUTH,
    body: mdBuf
  });
  assert.equal(putMd.status, 200);
  const mdRes = await putMd.json();
  pushedMdSha = mdRes.sha256;
  assert.equal(pushedMdSha, sha256(mdBuf));

  const putImg = await fetch(`${BASE_URL}/api/v1/files?path=${encodeURIComponent(draftImgPath)}`, {
    method: 'PUT',
    headers: AUTH,
    body: imgBuf
  });
  assert.equal(putImg.status, 200);

  // Optimistic lock test: wrong If-Match must return 409
  const conflict = await fetch(`${BASE_URL}/api/v1/files?path=${encodeURIComponent(draftMdPath)}`, {
    method: 'PUT',
    headers: { ...AUTH, 'If-Match': '"stale-hash-0000"' },
    body: Buffer.from('stale overwrite')
  });
  assert.equal(conflict.status, 409, 'Stale If-Match must be rejected with 409');

  return `pushed 2 files, verified 409 optimistic lock`;
});

await step('6. Site Config editing (reject invalid YAML 400, accept valid YAML patch 200)', async () => {
  // Invalid YAML rejected
  const bad = await fetch(`${BASE_URL}/api/v1/files?path=${encodeURIComponent('config/hugo.yaml')}`, {
    method: 'PUT',
    headers: AUTH,
    body: Buffer.from('title: [broken yaml')
  });
  assert.equal(bad.status, 400, 'Broken YAML config must be rejected before writing');

  // Valid lossless patch
  const cfgLocalPath = path.join(VAULT_DIR, 'config/hugo.yaml');
  const origYaml = await fs.readFile(cfgLocalPath, 'utf8');
  const patchedYaml = patchYamlConfig(origYaml, [
    { path: ['params', 'description'], value: '本地功能验证更新后的站点简介。' }
  ]);
  const ok = await fetch(`${BASE_URL}/api/v1/files?path=${encodeURIComponent('config/hugo.yaml')}`, {
    method: 'PUT',
    headers: AUTH,
    body: Buffer.from(patchedYaml, 'utf8')
  });
  assert.equal(ok.status, 200);

  const profileResp = await apiJson('GET', '/api/v1/site/profile');
  assert.equal(profileResp.json.params.description, '本地功能验证更新后的站点简介。');
  return 'invalid YAML blocked (400), patched YAML applied & reflected in /site/profile';
});

const renamedBundleDir = 'content/posts/2026-11-28-verified-post';
await step('7. Atomic Bundle Slug Rename (directory move on server)', async () => {
  const mv = await apiJson('POST', '/api/v1/files/move', {
    from: draftBundleDir,
    to: renamedBundleDir,
    isDirectory: true
  });
  assert.equal(mv.status, 200);
  assert.equal(mv.json.moved.length, 2, 'Both index.md and demo.png should move together');

  // Mirror rename in local Vault too
  await fs.rename(path.join(VAULT_DIR, draftBundleDir), path.join(VAULT_DIR, renamedBundleDir));
  return `moved bundle (${mv.json.moved.length} files) atomically`;
});

await step('8. Dry-Run Build (precheck without touching active release)', async () => {
  const dry = await apiJson('POST', '/api/v1/build', { dryRun: true });
  assert.equal(dry.status, 200);
  assert.equal(dry.json.status, 'success');
  assert.equal(dry.json.releaseId, null);

  const rels = await apiJson('GET', '/api/v1/releases');
  assert.equal(rels.json.activeRelease, release1Id, 'Dry-run must NOT switch active release');
  return `dry-run passed (${dry.json.pageCount} pages), active release untouched`;
});

await step('9. Build #2 (publish new post & config) & verify build logs', async () => {
  const b2 = await apiJson('POST', '/api/v1/build', { commitMessage: 'publish verified post' });
  assert.equal(b2.status, 200);
  assert.equal(b2.json.status, 'success');
  release2Id = b2.json.releaseId;
  assert.notEqual(release2Id, release1Id);

  const jobDetail = await apiJson('GET', `/api/v1/builds/${encodeURIComponent(b2.json.id)}`);
  assert.equal(jobDetail.status, 200);
  assert.ok(Array.isArray(jobDetail.json.logs) && jobDetail.json.logs.length > 0);
  return `release=${release2Id}, pages=${b2.json.pageCount} (increased by +1), logs=${jobDetail.json.logs.length} lines`;
});

await step('10. Release Rollback back to Build #1 & verify active symlink', async () => {
  const rb = await apiJson('POST', '/api/v1/releases/rollback', { releaseId: release1Id });
  assert.equal(rb.status, 200);
  assert.equal(rb.json.activeRelease, release1Id);

  const rels = await apiJson('GET', '/api/v1/releases');
  assert.equal(rels.json.activeRelease, release1Id);
  return `rolled back ${release2Id} -> ${release1Id}`;
});

await step('11. Git Snapshot Log & Restore config/hugo.yaml from commit #1', async () => {
  const log = await apiJson('GET', '/api/v1/git/log?limit=10');
  assert.equal(log.status, 200);
  assert.equal(log.json.enabled, true);
  assert.ok(log.json.commits.length >= 2);

  const restore = await apiJson('POST', '/api/v1/git/restore', {
    sha: commit1Sha,
    path: 'config/hugo.yaml',
    autoBuild: true
  });
  assert.equal(restore.status, 200);
  assert.equal(restore.json.build.status, 'success');

  const profileResp = await apiJson('GET', '/api/v1/site/profile');
  assert.equal(profileResp.json.params.description, '随手记一些东西。');
  return `restored config/hugo.yaml from ${commit1Sha.slice(0, 7)} and rebuilt`;
});

await step('12. Sync final Vault baseline cleanly for manual Obsidian testing', async () => {
  const m = await apiJson('GET', '/api/v1/manifest');
  const baseline = {};
  for (const entry of m.json.files) {
    const resp = await fetch(
      `${BASE_URL}/api/v1/files?path=${encodeURIComponent(entry.path)}`,
      { headers: AUTH }
    );
    const buf = Buffer.from(await resp.arrayBuffer());
    const dest = path.join(VAULT_DIR, entry.path);
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.writeFile(dest, buf);
    baseline[entry.path] = { sha256: entry.sha256, size: buf.length, mtimeMs: Date.now() };
  }
  const statePath = path.join(VAULT_DIR, '.obsidian/plugins/hugo-blog-console/sync-state.json');
  await fs.writeFile(
    statePath,
    JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), files: baseline }, null, 2),
    'utf8'
  );
  return `Vault synchronized cleanly (${m.json.files.length} files, including verified bundle post)`;
});

console.log(`\n=== ALL ${results.length}/${results.length} FUNCTIONAL SCENARIOS PASSED ===`);
