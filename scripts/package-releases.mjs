import { execSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const releaseRoot = path.join(repoRoot, 'release');

const mode = process.argv[2] || 'all'; // plugin | server | all
const skipBuild = process.argv.includes('--skip-build');

if (!skipBuild) {
  if (mode === 'plugin') {
    execSync('npm run build:shared && npm run build:plugin', { cwd: repoRoot, stdio: 'inherit' });
  } else if (mode === 'server') {
    execSync('npm run build:shared && npm run build:server', { cwd: repoRoot, stdio: 'inherit' });
  } else {
    execSync('npm run build', { cwd: repoRoot, stdio: 'inherit' });
  }
}

async function packagePlugin() {
  const outDir = path.join(releaseRoot, 'obsidian-hugo-blog-console');
  await fs.rm(outDir, { recursive: true, force: true });
  await fs.mkdir(outDir, { recursive: true });

  const pluginSrc = path.join(repoRoot, 'packages', 'plugin');
  for (const file of ['main.js', 'manifest.json', 'styles.css', 'README.md']) {
    await fs.copyFile(path.join(pluginSrc, file), path.join(outDir, file));
  }

  const dataExample = {
    serverUrl: 'https://sync.example.com',
    apiToken: 'replace-with-server-generated-token',
    siteBaseUrlOverride: '',
    defaultSection: 'posts',
    frontMatterPreset: 'generic',
    usePageBundle: true,
    includeDateInSlug: true,
    timeZone: 'Asia/Shanghai',
    autoSyncOnSave: false,
    autoSyncDebounceMs: 5000,
    autoBuildAfterSync: true,
    interceptImagePaste: true,
    registerCodeFileView: true,
    hideNonWritingFiles: false,
    hiddenNonWritingFolders: [
      'config',
      'assets',
      'i18n',
      'layouts',
      'static',
      'data',
      'archetypes'
    ],
    hideAuxiliaryContentPages: false,
    forbiddenPatterns: []
  };
  await fs.writeFile(
    path.join(outDir, 'data.example.json'),
    `${JSON.stringify(dataExample, null, 2)}\n`,
    'utf8'
  );

  console.log(`>> Packaged standalone Obsidian plugin -> ${outDir}`);
}

async function packageServer() {
  const outDir = path.join(releaseRoot, 'hugo-console-agent');
  const deployOut = path.join(outDir, 'deploy');
  await fs.rm(outDir, { recursive: true, force: true });
  await fs.mkdir(deployOut, { recursive: true });

  const serverSrc = path.join(repoRoot, 'packages', 'server');
  await fs.copyFile(path.join(serverSrc, 'dist', 'server.mjs'), path.join(outDir, 'server.mjs'));
  await fs.copyFile(path.join(serverSrc, 'README.md'), path.join(outDir, 'README.md'));

  // Docker files at release root for immediate `docker compose up -d --build`
  for (const dockerFile of [
    'Dockerfile',
    'docker-entrypoint.sh',
    'docker-compose.yml',
    'docker-compose.external-hugo.yml'
  ]) {
    await fs.copyFile(path.join(serverSrc, 'deploy', dockerFile), path.join(outDir, dockerFile));
  }

  // Bare-metal systemd & reverse proxy configs under deploy/
  for (const deployFile of [
    'install.sh',
    'env.example',
    'hugo-console-agent.service',
    'nginx.conf.example',
    'caddy.conf.example'
  ]) {
    await fs.copyFile(
      path.join(serverSrc, 'deploy', deployFile),
      path.join(deployOut, deployFile)
    );
  }

  console.log(`>> Packaged standalone Hugo Console Agent -> ${outDir}`);
}

if (mode === 'plugin' || mode === 'all') await packagePlugin();
if (mode === 'server' || mode === 'all') await packageServer();
