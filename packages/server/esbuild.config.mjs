import esbuild from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

await esbuild.build({
  entryPoints: [path.resolve(__dirname, 'src/index.ts')],
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'esm',
  outfile: path.resolve(__dirname, 'dist/server.mjs'),
  sourcemap: true,
  banner: {
    js: '#!/usr/bin/env node\nimport { createRequire as __hugoCreateRequire } from "node:module";\nconst require = __hugoCreateRequire(import.meta.url);\n'
  },
  external: []
});

console.log('Built packages/server/dist/server.mjs');
