import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type {
  BuildTriggerRequest,
  GitRestoreRequest,
  HealthResponse,
  ManifestResponse,
  MoveFileRequest,
  RollbackRequest
} from '@hugo-console/shared';
import { applyCorsHeaders, verifyBearerToken } from './auth.js';
import type { ServerConfig } from './config.js';
import { HugoBuilder } from './hugo/builder.js';
import { runSiteDoctor } from './hugo/doctor.js';
import { HugoFileStore, StoreError } from './store/fileStore.js';
import { HugoGitStore } from './store/gitStore.js';

const SERVER_VERSION = '0.1.0';

export interface HugoConsoleApp {
  server: http.Server;
  fileStore: HugoFileStore;
  gitStore: HugoGitStore;
  builder: HugoBuilder;
  start(): Promise<{ host: string; port: number; url: string }>;
  close(): Promise<void>;
}

function sendJson(res: http.ServerResponse, statusCode: number, data: unknown): void {
  const body = JSON.stringify(data);
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Length', Buffer.byteLength(body));
  res.end(body);
}

async function readBodyBuffer(req: http.IncomingMessage, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw new StoreError(`Payload exceeds limit (${maxBytes} bytes)`, 413, 'PAYLOAD_TOO_LARGE');
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

async function readJsonBody<T>(req: http.IncomingMessage, maxBytes: number): Promise<T> {
  const buf = await readBodyBuffer(req, maxBytes);
  if (buf.length === 0) return {} as T;
  try {
    return JSON.parse(buf.toString('utf8')) as T;
  } catch {
    throw new StoreError('Invalid JSON request body', 400, 'INVALID_JSON');
  }
}

async function getDiskFreeBytes(targetDir: string): Promise<number | null> {
  try {
    const stats = await fs.statfs(targetDir);
    return Number(stats.bavail) * Number(stats.bsize);
  } catch {
    return null;
  }
}

export function createHugoConsoleApp(config: ServerConfig): HugoConsoleApp {
  const fileStore = new HugoFileStore(config.srcDir);
  const gitStore = new HugoGitStore(
    config.srcDir,
    config.gitEnabled,
    config.gitAuthorName,
    config.gitAuthorEmail
  );
  const builder = new HugoBuilder(config, fileStore, gitStore);

  const server = http.createServer(async (req, res) => {
    if (!config.disableCors) {
      applyCorsHeaders(res, config.corsOrigin);
    }

    if (req.method === 'OPTIONS') {
      res.statusCode = 204;
      res.end();
      return;
    }

    const urlObj = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = urlObj.pathname;

    // Require Bearer auth on all /api/v1/* endpoints
    if (!pathname.startsWith('/api/v1/')) {
      sendJson(res, 404, { error: 'Not found', code: 'NOT_FOUND' });
      return;
    }

    if (!verifyBearerToken(req.headers.authorization, config.token)) {
      res.setHeader('WWW-Authenticate', 'Bearer realm="hugo-console"');
      sendJson(res, 401, { error: 'Unauthorized', code: 'UNAUTHORIZED' });
      return;
    }

    try {
      // GET /api/v1/health
      if (req.method === 'GET' && pathname === '/api/v1/health') {
        const [siteProfile, activeRelease, diskFreeBytes] = await Promise.all([
          fileStore.getSiteProfile(),
          builder.getActiveRelease(),
          getDiskFreeBytes(config.srcDir)
        ]);
        const doctor = await runSiteDoctor({
          config,
          fileStore,
          gitStore,
          builder,
          siteProfile
        });
        const hasBuildCapability = Boolean(
          doctor.hugoVersion || config.mockBuild || config.customBuildRunner
        );
        const payload: HealthResponse = {
          status: hasBuildCapability && doctor.ok ? 'ok' : 'degraded',
          version: SERVER_VERSION,
          outputMode: config.outputMode,
          hugoVersion: doctor.hugoVersion,
          themeMinHugoVersion: doctor.themeMinHugoVersion,
          mockBuild: config.mockBuild,
          srcDir: config.srcDir,
          activeRelease,
          lastBuild: builder.getLastBuild(),
          diskFreeBytes,
          warnings: doctor.warnings,
          siteProfile
        };
        sendJson(res, 200, payload);
        return;
      }

      // GET /api/v1/site/profile
      if (req.method === 'GET' && pathname === '/api/v1/site/profile') {
        const siteProfile = await fileStore.getSiteProfile();
        sendJson(res, 200, siteProfile);
        return;
      }

      // GET /api/v1/manifest
      if (req.method === 'GET' && pathname === '/api/v1/manifest') {
        const { siteProfile, files } = await fileStore.listManifest();
        const payload: ManifestResponse = {
          generatedAt: new Date().toISOString(),
          siteProfile,
          files
        };
        sendJson(res, 200, payload);
        return;
      }

      // GET /api/v1/files?path=...
      if (req.method === 'GET' && pathname === '/api/v1/files') {
        const filePath = urlObj.searchParams.get('path') || '';
        const data = await fileStore.readFile(filePath);
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/octet-stream');
        res.setHeader('Content-Length', data.size);
        res.setHeader('ETag', `"${data.sha256}"`);
        res.setHeader('X-Vault-Path', encodeURIComponent(data.vaultPath));
        res.end(data.buffer);
        return;
      }

      // PUT /api/v1/files?path=...
      if (req.method === 'PUT' && pathname === '/api/v1/files') {
        const filePath = urlObj.searchParams.get('path') || '';
        const ifMatch = req.headers['if-match'];
        const body = await readBodyBuffer(req, config.maxBodyBytes);
        const written = await fileStore.writeFile(filePath, body, {
          ifMatch: typeof ifMatch === 'string' ? ifMatch : undefined
        });
        res.setHeader('ETag', `"${written.sha256}"`);
        sendJson(res, 200, written);
        return;
      }

      // DELETE /api/v1/files?path=...
      if (req.method === 'DELETE' && pathname === '/api/v1/files') {
        const filePath = urlObj.searchParams.get('path') || '';
        const ifMatch = req.headers['if-match'];
        const result = await fileStore.deleteFile(filePath, {
          ifMatch: typeof ifMatch === 'string' ? ifMatch : undefined
        });
        sendJson(res, 200, result);
        return;
      }

      // POST /api/v1/files/move
      if (req.method === 'POST' && pathname === '/api/v1/files/move') {
        const body = await readJsonBody<MoveFileRequest>(req, config.maxBodyBytes);
        if (!body.from || !body.to) {
          throw new StoreError('Both "from" and "to" paths are required', 400, 'INVALID_REQUEST');
        }
        const moved = await fileStore.movePath(body.from, body.to, body.isDirectory);
        sendJson(res, 200, { moved });
        return;
      }

      // POST /api/v1/build
      if (req.method === 'POST' && pathname === '/api/v1/build') {
        const body = await readJsonBody<BuildTriggerRequest>(req, config.maxBodyBytes);
        const dryRun = body.dryRun ?? urlObj.searchParams.get('dryRun') === 'true';
        const job = await builder.triggerBuild({
          dryRun,
          force: body.force,
          commitMessage: body.commitMessage
        });
        sendJson(res, job.status === 'success' ? 200 : 500, job);
        return;
      }

      // GET /api/v1/builds
      if (req.method === 'GET' && pathname === '/api/v1/builds') {
        sendJson(res, 200, { builds: builder.getBuildHistory() });
        return;
      }

      // GET /api/v1/builds/:id
      const buildMatch = pathname.match(/^\/api\/v1\/builds\/([^/]+)$/);
      if (req.method === 'GET' && buildMatch) {
        const job = builder.getBuild(decodeURIComponent(buildMatch[1]));
        if (!job) {
          sendJson(res, 404, { error: 'Build job not found', code: 'NOT_FOUND' });
          return;
        }
        sendJson(res, 200, job);
        return;
      }

      // GET /api/v1/releases
      if (req.method === 'GET' && pathname === '/api/v1/releases') {
        const [activeRelease, releases] = await Promise.all([
          builder.getActiveRelease(),
          builder.listReleases()
        ]);
        sendJson(res, 200, {
          outputMode: config.outputMode,
          activeRelease,
          releases
        });
        return;
      }

      // POST /api/v1/releases/rollback
      if (req.method === 'POST' && pathname === '/api/v1/releases/rollback') {
        const body = await readJsonBody<RollbackRequest>(req, config.maxBodyBytes);
        const result = await builder.rollback(body.releaseId);
        sendJson(res, 200, result);
        return;
      }

      // GET /api/v1/git/log
      if (req.method === 'GET' && pathname === '/api/v1/git/log') {
        const limit = Number(urlObj.searchParams.get('limit') || 20);
        const vaultPath = urlObj.searchParams.get('path') || undefined;
        const commits = await gitStore.getLog({ limit, vaultPath });
        sendJson(res, 200, { enabled: gitStore.isEnabled(), commits });
        return;
      }

      // POST /api/v1/git/restore
      if (req.method === 'POST' && pathname === '/api/v1/git/restore') {
        const body = await readJsonBody<GitRestoreRequest>(req, config.maxBodyBytes);
        if (!body.sha) {
          throw new StoreError('Commit "sha" is required', 400, 'INVALID_REQUEST');
        }
        const { snapshotSha } = await gitStore.restore(body.sha, body.path);
        let buildSummary;
        if (body.autoBuild !== false) {
          const job = await builder.triggerBuild({
            commitMessage: `rebuild after git restore ${body.sha.slice(0, 7)}`
          });
          const { logs: _logs, ...summary } = job;
          buildSummary = summary;
        }
        sendJson(res, 200, {
          restoredSha: body.sha,
          path: body.path ?? null,
          snapshotSha,
          build: buildSummary
        });
        return;
      }

      sendJson(res, 404, { error: 'Not found', code: 'NOT_FOUND' });
    } catch (err) {
      if (err instanceof StoreError) {
        sendJson(res, err.statusCode, {
          error: err.message,
          code: err.code,
          details: err.details
        });
        return;
      }
      const message = err instanceof Error ? err.message : String(err);
      sendJson(res, 500, { error: message, code: 'INTERNAL_ERROR' });
    }
  });

  return {
    server,
    fileStore,
    gitStore,
    builder,
    start() {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(config.port, config.host, () => {
          server.off('error', reject);
          const addr = server.address() as AddressInfo;
          resolve({
            host: addr.address,
            port: addr.port,
            url: `http://${addr.address}:${addr.port}`
          });
        });
      });
    },
    close() {
      return new Promise((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    }
  };
}
