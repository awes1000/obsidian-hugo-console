import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const testRoot = path.join(repoRoot, '.tmp', 'local-test');
const hugoSrc = path.join(testRoot, 'hugo-src');
const hugoSite = path.join(testRoot, 'hugo-site');
const serverEntry = path.join(repoRoot, 'packages', 'server', 'dist', 'server.mjs');

if (!fs.existsSync(hugoSrc)) {
  console.error('Local test environment not found. Run: npm run local:setup');
  process.exit(1);
}
if (!fs.existsSync(serverEntry)) {
  console.error('Server bundle missing. Run: npm run build');
  process.exit(1);
}

const port = process.env.LOCAL_SERVER_PORT || '8082';
const token = process.env.LOCAL_SERVER_TOKEN || 'local-dev-token';
const mockBuild = process.env.HUGO_MOCK_BUILD ?? '1';

const child = spawn(process.execPath, [serverEntry], {
  cwd: repoRoot,
  stdio: 'inherit',
  env: {
    ...process.env,
    HUGO_CONSOLE_HOST: '127.0.0.1',
    HUGO_CONSOLE_PORT: port,
    HUGO_CONSOLE_TOKEN: token,
    HUGO_SRC_DIR: hugoSrc,
    HUGO_OUTPUT_MODE: 'releases',
    HUGO_SITE_DIR: hugoSite,
    HUGO_MOCK_BUILD: mockBuild
  }
});

child.on('exit', (code) => {
  process.exit(code ?? 0);
});
