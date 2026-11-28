import { requestUrl, type RequestUrlParam } from 'obsidian';
import type {
  BuildJob,
  BuildJobSummary,
  BuildTriggerRequest,
  GitLogResponse,
  GitRestoreRequest,
  GitRestoreResponse,
  HealthResponse,
  HugoSiteProfile,
  ManifestResponse,
  MoveFileRequest,
  MoveFileResponse,
  ReleasesResponse,
  RollbackResponse
} from '@hugo-console/shared';

export class HugoApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code?: string,
    public readonly details?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'HugoApiError';
  }
}

export interface ApiClientConfigProvider {
  getServerUrl(): string;
  getApiToken(): string;
}

export class HugoApiClient {
  constructor(private readonly provider: ApiClientConfigProvider) {}

  private buildUrl(endpoint: string): string {
    const base = this.provider.getServerUrl().trim().replace(/\/+$/, '');
    if (!base) {
      throw new HugoApiError('请先在插件设置中配置服务端地址 (Server URL)', 0, 'NO_SERVER_URL');
    }
    return `${base}${endpoint}`;
  }

  private authHeaders(extra: Record<string, string> = {}): Record<string, string> {
    const token = this.provider.getApiToken().trim();
    const headers: Record<string, string> = { ...extra };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    return headers;
  }

  private async requestJson<T>(
    method: string,
    endpoint: string,
    body?: unknown,
    extraHeaders?: Record<string, string>
  ): Promise<T> {
    const params: RequestUrlParam = {
      url: this.buildUrl(endpoint),
      method,
      headers: this.authHeaders({
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...extraHeaders
      }),
      body: body !== undefined ? JSON.stringify(body) : undefined,
      throw: false
    };

    const resp = await requestUrl(params);
    if (resp.status >= 200 && resp.status < 300) {
      return resp.json as T;
    }

    let errMsg = `HTTP ${resp.status}`;
    let code: string | undefined;
    let details: Record<string, unknown> | undefined;
    try {
      const parsed = resp.json as { error?: string; code?: string; details?: Record<string, unknown> };
      if (parsed?.error) errMsg = parsed.error;
      code = parsed?.code;
      details = parsed?.details;
    } catch {
      if (resp.text) errMsg = resp.text.slice(0, 300);
    }
    throw new HugoApiError(errMsg, resp.status, code, details);
  }

  getHealth(): Promise<HealthResponse> {
    return this.requestJson<HealthResponse>('GET', '/api/v1/health');
  }

  getSiteProfile(): Promise<HugoSiteProfile> {
    return this.requestJson<HugoSiteProfile>('GET', '/api/v1/site/profile');
  }

  getManifest(): Promise<ManifestResponse> {
    return this.requestJson<ManifestResponse>('GET', '/api/v1/manifest');
  }

  async downloadFile(vaultPath: string): Promise<{ arrayBuffer: ArrayBuffer; etag: string | null }> {
    const resp = await requestUrl({
      url: this.buildUrl(`/api/v1/files?path=${encodeURIComponent(vaultPath)}`),
      method: 'GET',
      headers: this.authHeaders(),
      throw: false
    });

    if (resp.status < 200 || resp.status >= 300) {
      throw new HugoApiError(`下载失败 (${resp.status}): ${vaultPath}`, resp.status);
    }

    const etagRaw = resp.headers['etag'] || resp.headers['ETag'] || null;
    const etag = etagRaw ? etagRaw.replace(/^"|"$/g, '') : null;
    return { arrayBuffer: resp.arrayBuffer, etag };
  }

  async uploadFile(
    vaultPath: string,
    data: ArrayBuffer,
    ifMatch?: string
  ): Promise<{ vaultPath: string; sha256: string; size: number; mtimeMs: number }> {
    const headers = this.authHeaders({
      'Content-Type': 'application/octet-stream',
      ...(ifMatch ? { 'If-Match': `"${ifMatch}"` } : {})
    });

    const resp = await requestUrl({
      url: this.buildUrl(`/api/v1/files?path=${encodeURIComponent(vaultPath)}`),
      method: 'PUT',
      headers,
      body: data,
      throw: false
    });

    if (resp.status >= 200 && resp.status < 300) {
      return resp.json as { vaultPath: string; sha256: string; size: number; mtimeMs: number };
    }

    let errMsg = `上传失败 (${resp.status}): ${vaultPath}`;
    let code: string | undefined;
    let details: Record<string, unknown> | undefined;
    try {
      const parsed = resp.json as { error?: string; code?: string; details?: Record<string, unknown> };
      if (parsed?.error) errMsg = parsed.error;
      code = parsed?.code;
      details = parsed?.details;
    } catch {
      // ignore
    }
    throw new HugoApiError(errMsg, resp.status, code, details);
  }

  deleteFile(vaultPath: string, ifMatch?: string): Promise<{ deleted: boolean }> {
    return this.requestJson<{ deleted: boolean }>(
      'DELETE',
      `/api/v1/files?path=${encodeURIComponent(vaultPath)}`,
      undefined,
      ifMatch ? { 'If-Match': `"${ifMatch}"` } : undefined
    );
  }

  movePath(req: MoveFileRequest): Promise<MoveFileResponse> {
    return this.requestJson<MoveFileResponse>('POST', '/api/v1/files/move', req);
  }

  async triggerBuild(req: BuildTriggerRequest = {}): Promise<BuildJob> {
    const resp = await requestUrl({
      url: this.buildUrl('/api/v1/build'),
      method: 'POST',
      headers: this.authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(req),
      throw: false
    });

    if (resp.status === 200 || resp.status === 500) {
      try {
        const job = resp.json as BuildJob;
        if (job && job.id && job.status) return job;
      } catch {
        // fall through
      }
    }
    throw new HugoApiError(`构建请求失败 (${resp.status})`, resp.status);
  }

  async listBuilds(): Promise<BuildJobSummary[]> {
    const res = await this.requestJson<{ builds: BuildJobSummary[] }>('GET', '/api/v1/builds');
    return res.builds;
  }

  getBuild(id: string): Promise<BuildJob> {
    return this.requestJson<BuildJob>('GET', `/api/v1/builds/${encodeURIComponent(id)}`);
  }

  listReleases(): Promise<ReleasesResponse> {
    return this.requestJson<ReleasesResponse>('GET', '/api/v1/releases');
  }

  rollbackRelease(releaseId?: string): Promise<RollbackResponse> {
    return this.requestJson<RollbackResponse>('POST', '/api/v1/releases/rollback', {
      ...(releaseId ? { releaseId } : {})
    });
  }

  getGitLog(limit = 20, path?: string): Promise<GitLogResponse> {
    const qs = new URLSearchParams({ limit: String(limit) });
    if (path) qs.set('path', path);
    return this.requestJson<GitLogResponse>('GET', `/api/v1/git/log?${qs.toString()}`);
  }

  restoreGit(req: GitRestoreRequest): Promise<GitRestoreResponse> {
    return this.requestJson<GitRestoreResponse>('POST', '/api/v1/git/restore', req);
  }
}
