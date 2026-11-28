import { execSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const testRoot = path.join(repoRoot, '.tmp', 'local-test');
const hugoSrc = path.join(testRoot, 'hugo-src');
const hugoSite = path.join(testRoot, 'hugo-site');
const vaultDir = path.join(testRoot, 'obsidian-vault');
const obsDir = path.join(vaultDir, '.obsidian');
const pluginDest = path.join(obsDir, 'plugins', 'hugo-blog-console');

const args = process.argv.slice(2);
const reset = args.includes('--reset');
const skipBuild = args.includes('--skip-build');
const sourceSite = process.env.LOCAL_SOURCE_SITE || 'C:\\Users\\Doge_King\\Desktop\\codex\\blog';
const token = process.env.LOCAL_SERVER_TOKEN || 'local-dev-token';
const port = Number(process.env.LOCAL_SERVER_PORT || 8082);

if (!skipBuild) {
  console.log('>> [1/4] Building shared, server, and plugin bundles...');
  execSync('npm run build', { cwd: repoRoot, stdio: 'inherit' });
}

if (reset) {
  console.log('>> Resetting existing .tmp/local-test...');
  await fs.rm(testRoot, { recursive: true, force: true });
}

console.log(`>> [2/4] Preparing isolated Hugo site copy at ${hugoSrc}`);
await fs.mkdir(hugoSrc, { recursive: true });
await fs.mkdir(hugoSite, { recursive: true });
await fs.mkdir(pluginDest, { recursive: true });

const SKIP_TOP = new Set(['.git', 'public', 'resources', 'themes', 'node_modules']);
const hasConfig =
  (await exists(path.join(hugoSrc, 'hugo.yaml'))) ||
  (await exists(path.join(hugoSrc, 'hugo.toml'))) ||
  (await exists(path.join(hugoSrc, 'config')));

if (!hasConfig) {
  if (await exists(sourceSite)) {
    const entries = await fs.readdir(sourceSite, { withFileTypes: true });
    for (const entry of entries) {
      if (SKIP_TOP.has(entry.name)) continue;
      await fs.cp(path.join(sourceSite, entry.name), path.join(hugoSrc, entry.name), {
        recursive: true,
        force: true
      });
    }
    console.log(`   Copied reference Hugo site from ${sourceSite}`);
  } else {
    // Fallback: generate a minimal universal Hugo fixture site
    await fs.mkdir(path.join(hugoSrc, 'content', 'posts', '2026-11-28-welcome'), { recursive: true });
    await fs.writeFile(
      path.join(hugoSrc, 'hugo.yaml'),
      `baseURL: "https://example.com/"\ntitle: "Local Test Hugo Blog"\ntimeZone: "Asia/Shanghai"\nparams:\n  mainSections: ["posts"]\n`,
      'utf8'
    );
    await fs.writeFile(
      path.join(hugoSrc, 'content', 'posts', '2026-11-28-welcome', 'index.md'),
      `---\ntitle: "Welcome"\ndate: 2026-11-28T12:00:00+08:00\ndraft: false\ntags: ["hello"]\n---\n\nHello Hugo!\n`,
      'utf8'
    );
    console.log('   Generated minimal sample Hugo site');
  }
}

console.log(`>> [3/4] Installing Obsidian plugin into ${vaultDir}`);
for (const file of ['main.js', 'manifest.json', 'styles.css']) {
  await fs.copyFile(path.join(repoRoot, 'packages', 'plugin', file), path.join(pluginDest, file));
}

const communityPluginsPath = path.join(obsDir, 'community-plugins.json');
if (!(await exists(communityPluginsPath))) {
  await fs.writeFile(communityPluginsPath, JSON.stringify(['hugo-blog-console'], null, 2), 'utf8');
}

const appJsonPath = path.join(obsDir, 'app.json');
if (!(await exists(appJsonPath))) {
  await fs.writeFile(
    appJsonPath,
    JSON.stringify(
      {
        useMarkdownLinks: true,
        newLinkFormat: 'relative',
        attachmentFolderPath: './',
        showUnsupportedFiles: true
      },
      null,
      2
    ),
    'utf8'
  );
}

const pluginDataPath = path.join(pluginDest, 'data.json');
await fs.writeFile(
  pluginDataPath,
  JSON.stringify(
    {
      serverUrl: `http://127.0.0.1:${port}`,
      apiToken: token,
      siteBaseUrlOverride: '',
      defaultSection: 'posts',
      frontMatterPreset: 'papermod',
      usePageBundle: true,
      includeDateInSlug: true,
      timeZone: 'Asia/Shanghai',
      autoSyncOnSave: false,
      autoSyncDebounceMs: 5000,
      autoBuildAfterSync: true,
      interceptImagePaste: true,
      registerCodeFileView: true,
      hideNonWritingFiles: false,
      hiddenNonWritingFolders: ['config', 'assets', 'i18n', 'layouts', 'static', 'data', 'archetypes'],
      hideAuxiliaryContentPages: false,
      forbiddenPatterns: [],
      cachedSiteProfile: null
    },
    null,
    2
  ),
  'utf8'
);

console.log('>> [4/4] Local test environment ready!');
console.log(`   Hugo Source   : ${hugoSrc}`);
console.log(`   Hugo Releases : ${hugoSite}`);
console.log(`   Obsidian Vault: ${vaultDir}`);
console.log(`   Server URL    : http://127.0.0.1:${port}`);
console.log(`   Bearer Token  : ${token}`);

async function exists(p) {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}
