import path from 'node:path';
import type { ServerOutputMode } from '@hugo-console/shared';

export interface CustomBuildContext {
  srcDir: string;
  destination: string;
  baseURL?: string;
  hugoArgs: string[];
  dryRun: boolean;
}

export interface CustomBuildOutcome {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface ServerConfig {
  host: string;
  port: number;
  token: string;
  srcDir: string;
  outputMode: ServerOutputMode;
  destDir: string;
  siteDir: string;
  keepReleases: number;
  hugoBin: string;
  hugoArgs: string[];
  baseURL?: string;
  reloadCmd?: string;
  healthCheckUrl?: string;
  buildCmd?: string;
  gitEnabled: boolean;
  gitAuthorName: string;
  gitAuthorEmail: string;
  corsOrigin: string;
  maxBodyBytes: number;
  mockBuild: boolean;
  /** Optional injection hooks for automated tests */
  customBuildRunner?: (ctx: CustomBuildContext) => Promise<CustomBuildOutcome>;
  customReloadRunner?: (cmd: string) => Promise<{ ok: boolean; output: string }>;
  customHealthChecker?: (url: string) => Promise<{ ok: boolean; status: number; detail: string }>;
}

function parseBool(val: string | undefined, fallback: boolean): boolean {
  if (val === undefined || val === '') return fallback;
  return val === '1' || val.toLowerCase() === 'true' || val.toLowerCase() === 'yes';
}

function parseOutputMode(val: string | undefined): ServerOutputMode {
  if (val === 'releases' || val === 'command' || val === 'directory') {
    return val;
  }
  return 'directory';
}

export function loadConfigFromEnv(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const srcDir = path.resolve(env.HUGO_SRC_DIR || process.cwd());
  const outputMode = parseOutputMode(env.HUGO_OUTPUT_MODE);
  const destDir = path.resolve(env.HUGO_DEST_DIR || path.join(srcDir, 'public'));
  const siteDir = path.resolve(env.HUGO_SITE_DIR || path.join(srcDir, '.hugo-site'));
  const token = env.HUGO_CONSOLE_TOKEN || '';

  if (!token) {
    throw new Error(
      'HUGO_CONSOLE_TOKEN is required. Set a strong random token in environment or .env file.'
    );
  }

  const rawArgs = env.HUGO_ARGS?.trim();
  const hugoArgs = rawArgs
    ? rawArgs.split(/\s+/).filter(Boolean)
    : ['--minify', '--gc', '--cleanDestinationDir'];

  return {
    host: env.HUGO_CONSOLE_HOST || '127.0.0.1',
    port: Number(env.HUGO_CONSOLE_PORT || 8082),
    token,
    srcDir,
    outputMode,
    destDir,
    siteDir,
    keepReleases: Math.max(1, Number(env.HUGO_KEEP_RELEASES || 5)),
    hugoBin: env.HUGO_BIN || 'hugo',
    hugoArgs,
    baseURL: env.HUGO_BASE_URL || undefined,
    reloadCmd: env.HUGO_RELOAD_CMD || undefined,
    healthCheckUrl: env.HUGO_HEALTHCHECK_URL || undefined,
    buildCmd: env.HUGO_BUILD_CMD || undefined,
    gitEnabled: parseBool(env.HUGO_GIT_ENABLED, true),
    gitAuthorName: env.HUGO_GIT_AUTHOR_NAME || 'Hugo Console',
    gitAuthorEmail: env.HUGO_GIT_AUTHOR_EMAIL || 'hugo-console@localhost',
    corsOrigin: env.HUGO_CORS_ORIGIN || '*',
    maxBodyBytes: Math.max(1024 * 1024, Number(env.HUGO_MAX_BODY_BYTES || 32 * 1024 * 1024)),
    mockBuild: parseBool(env.HUGO_MOCK_BUILD, false)
  };
}
