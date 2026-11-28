import type { App } from 'obsidian';
import {
  EDITABLE_ROOT_DIRS,
  isEditableVaultPath,
  normalizeRelativePath,
  type BuildJob,
  type ManifestResponse,
  type SyncBaselineEntry,
  type SyncPlan
} from '@hugo-console/shared';
import type { HugoApiClient } from '../api/client.js';
import { computeSyncPlan } from './planner.js';

export type ConflictChoice = 'local' | 'remote' | 'both' | 'skip';

export interface SyncExecutionOptions {
  mode: 'bidirectional' | 'pull-only' | 'push-only';
  conflictResolutions?: Record<string, ConflictChoice>;
  onlyPaths?: string[];
  autoBuild?: boolean;
  onProgress?: (msg: string) => void;
}

export interface SyncExecutionResult {
  pushed: string[];
  pulled: string[];
  deletedRemote: string[];
  deletedLocal: string[];
  conflictsResolved: string[];
  skipped: string[];
  errors: Array<{ path: string; error: string }>;
  buildJob?: BuildJob;
}

interface SyncStateFile {
  version: 1;
  updatedAt: string;
  files: Record<string, SyncBaselineEntry>;
}

export async function sha256ArrayBuffer(data: ArrayBuffer): Promise<string> {
  const hashBuf = await crypto.subtle.digest('SHA-256', data);
  const bytes = new Uint8Array(hashBuf);
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

export class HugoSyncEngine {
  private readonly statePath: string;
  private baselineCache: Record<string, SyncBaselineEntry> | null = null;

  constructor(
    private readonly app: App,
    private readonly client: HugoApiClient,
    pluginDir: string
  ) {
    this.statePath = `${pluginDir}/sync-state.json`;
  }

  async loadBaseline(): Promise<Record<string, SyncBaselineEntry>> {
    if (this.baselineCache) return { ...this.baselineCache };
    try {
      const exists = await this.app.vault.adapter.exists(this.statePath);
      if (!exists) {
        this.baselineCache = {};
        return {};
      }
      const raw = await this.app.vault.adapter.read(this.statePath);
      const parsed = JSON.parse(raw) as SyncStateFile;
      this.baselineCache = parsed?.files ?? {};
      return { ...this.baselineCache };
    } catch {
      this.baselineCache = {};
      return {};
    }
  }

  async saveBaseline(files: Record<string, SyncBaselineEntry>): Promise<void> {
    this.baselineCache = { ...files };
    const payload: SyncStateFile = {
      version: 1,
      updatedAt: new Date().toISOString(),
      files: this.baselineCache
    };
    await this.app.vault.adapter.write(this.statePath, JSON.stringify(payload, null, 2));
  }

  async updateBaselineEntries(
    updates: Record<string, SyncBaselineEntry | null>
  ): Promise<void> {
    const current = await this.loadBaseline();
    for (const [k, v] of Object.entries(updates)) {
      if (v === null) delete current[k];
      else current[k] = v;
    }
    await this.saveBaseline(current);
  }

  /**
   * Recursively scans all 8 Hugo editable directories via Vault adapter
   * so non-Markdown files (.yaml, .toml, .css, .html, .ico) are ALWAYS synced
   * regardless of Obsidian's "Detect all file extensions" toggle.
   */
  async scanLocalEditableFiles(): Promise<Record<string, SyncBaselineEntry>> {
    const adapter = this.app.vault.adapter;
    const out: Record<string, SyncBaselineEntry> = {};

    const walk = async (dir: string) => {
      if (!(await adapter.exists(dir))) return;
      const listed = await adapter.list(dir);
      for (const file of listed.files) {
        const norm = normalizeRelativePath(file);
        if (!norm || !isEditableVaultPath(norm)) continue;
        try {
          const buf = await adapter.readBinary(norm);
          const stat = await adapter.stat(norm);
          const sha256 = await sha256ArrayBuffer(buf);
          out[norm] = {
            sha256,
            size: buf.byteLength,
            mtimeMs: stat?.mtime ?? Date.now()
          };
        } catch {
          // ignore unreadable transient file
        }
      }
      for (const folder of listed.folders) {
        const normFolder = normalizeRelativePath(folder);
        if (!normFolder) continue;
        await walk(normFolder);
      }
    };

    for (const rootDir of EDITABLE_ROOT_DIRS) {
      await walk(rootDir);
    }

    return out;
  }

  async previewSync(): Promise<{ plan: SyncPlan; manifest: ManifestResponse }> {
    const [local, baseline, manifest] = await Promise.all([
      this.scanLocalEditableFiles(),
      this.loadBaseline(),
      this.client.getManifest()
    ]);

    const remote: Record<string, SyncBaselineEntry> = {};
    for (const entry of manifest.files) {
      remote[entry.path] = {
        sha256: entry.sha256,
        size: entry.size,
        mtimeMs: entry.mtimeMs
      };
    }

    const plan = computeSyncPlan({
      local,
      remote,
      baseline,
      knownSections: manifest.siteProfile.sections
    });

    return { plan, manifest };
  }

  async executeSync(options: SyncExecutionOptions): Promise<SyncExecutionResult> {
    const { plan } = await this.previewSync();
    const baseline = await this.loadBaseline();
    const filterSet = options.onlyPaths ? new Set(options.onlyPaths) : null;

    const result: SyncExecutionResult = {
      pushed: [],
      pulled: [],
      deletedRemote: [],
      deletedLocal: [],
      conflictsResolved: [],
      skipped: [],
      errors: []
    };

    const adapter = this.app.vault.adapter;
    let baselineDirty = false;
    let remoteMutated = false;

    // Refresh baseline for unchanged files that had no baseline yet
    for (const item of plan.items) {
      if (item.action === 'unchanged' && item.remote && !baseline[item.path]) {
        baseline[item.path] = item.remote;
        baselineDirty = true;
      }
    }

    for (const item of plan.items) {
      if (item.action === 'unchanged') continue;
      if (filterSet && !filterSet.has(item.path)) continue;

      try {
        if (item.action === 'push') {
          if (options.mode === 'pull-only') {
            result.skipped.push(item.path);
            continue;
          }
          options.onProgress?.(`上传 ${item.path}`);
          const data = await adapter.readBinary(item.path);
          const uploaded = await this.client.uploadFile(
            item.path,
            data,
            item.base?.sha256
          );
          baseline[item.path] = {
            sha256: uploaded.sha256,
            size: uploaded.size,
            mtimeMs: uploaded.mtimeMs
          };
          baselineDirty = true;
          remoteMutated = true;
          result.pushed.push(item.path);
        } else if (item.action === 'pull') {
          if (options.mode === 'push-only') {
            result.skipped.push(item.path);
            continue;
          }
          options.onProgress?.(`拉取 ${item.path}`);
          const downloaded = await this.client.downloadFile(item.path);
          await this.ensureParentFolders(item.path);
          await adapter.writeBinary(item.path, downloaded.arrayBuffer);
          const sha256 = downloaded.etag ?? (await sha256ArrayBuffer(downloaded.arrayBuffer));
          baseline[item.path] = {
            sha256,
            size: downloaded.arrayBuffer.byteLength,
            mtimeMs: Date.now()
          };
          baselineDirty = true;
          result.pulled.push(item.path);
        } else if (item.action === 'delete-remote') {
          if (options.mode === 'pull-only') {
            result.skipped.push(item.path);
            continue;
          }
          options.onProgress?.(`远端删除 ${item.path}`);
          await this.client.deleteFile(item.path, item.base?.sha256);
          delete baseline[item.path];
          baselineDirty = true;
          remoteMutated = true;
          result.deletedRemote.push(item.path);
        } else if (item.action === 'delete-local') {
          if (options.mode === 'push-only') {
            result.skipped.push(item.path);
            continue;
          }
          options.onProgress?.(`本地移入回收站 ${item.path}`);
          await this.trashLocalPath(item.path);
          delete baseline[item.path];
          baselineDirty = true;
          result.deletedLocal.push(item.path);
        } else if (item.action === 'conflict') {
          const choice = options.conflictResolutions?.[item.path] ?? 'skip';
          if (choice === 'skip') {
            result.skipped.push(item.path);
            continue;
          }
          if (choice === 'local') {
            if (item.local) {
              const data = await adapter.readBinary(item.path);
              const uploaded = await this.client.uploadFile(item.path, data);
              baseline[item.path] = {
                sha256: uploaded.sha256,
                size: uploaded.size,
                mtimeMs: uploaded.mtimeMs
              };
              remoteMutated = true;
            } else {
              await this.client.deleteFile(item.path);
              delete baseline[item.path];
              remoteMutated = true;
            }
            baselineDirty = true;
            result.conflictsResolved.push(item.path);
          } else if (choice === 'remote') {
            if (item.remote) {
              const downloaded = await this.client.downloadFile(item.path);
              await this.ensureParentFolders(item.path);
              await adapter.writeBinary(item.path, downloaded.arrayBuffer);
              const sha256 = downloaded.etag ?? (await sha256ArrayBuffer(downloaded.arrayBuffer));
              baseline[item.path] = {
                sha256,
                size: downloaded.arrayBuffer.byteLength,
                mtimeMs: Date.now()
              };
            } else {
              await this.trashLocalPath(item.path);
              delete baseline[item.path];
            }
            baselineDirty = true;
            result.conflictsResolved.push(item.path);
          } else if (choice === 'both') {
            // Save local copy as conflict copy, then pull remote
            if (item.local && item.remote) {
              const localData = await adapter.readBinary(item.path);
              const conflictCopyPath = buildConflictCopyPath(item.path);
              await this.ensureParentFolders(conflictCopyPath);
              await adapter.writeBinary(conflictCopyPath, localData);

              const downloaded = await this.client.downloadFile(item.path);
              await adapter.writeBinary(item.path, downloaded.arrayBuffer);
              const sha256 = downloaded.etag ?? (await sha256ArrayBuffer(downloaded.arrayBuffer));
              baseline[item.path] = {
                sha256,
                size: downloaded.arrayBuffer.byteLength,
                mtimeMs: Date.now()
              };
              baselineDirty = true;
              result.conflictsResolved.push(item.path);
            }
          }
        }
      } catch (err) {
        result.errors.push({
          path: item.path,
          error: err instanceof Error ? err.message : String(err)
        });
      }
    }

    if (baselineDirty) {
      await this.saveBaseline(baseline);
    }

    if (remoteMutated && options.autoBuild && result.errors.length === 0) {
      options.onProgress?.('正在触发服务端 Hugo 构建...');
      try {
        result.buildJob = await this.client.triggerBuild({
          commitMessage: `obsidian sync (+${result.pushed.length}/-${result.deletedRemote.length})`
        });
      } catch (err) {
        result.errors.push({
          path: '__build__',
          error: err instanceof Error ? err.message : String(err)
        });
      }
    }

    return result;
  }

  private async ensureParentFolders(filePath: string): Promise<void> {
    const parts = filePath.split('/');
    parts.pop();
    let cur = '';
    for (const part of parts) {
      cur = cur ? `${cur}/${part}` : part;
      if (!(await this.app.vault.adapter.exists(cur))) {
        await this.app.vault.adapter.mkdir(cur);
      }
    }
  }

  private async trashLocalPath(filePath: string): Promise<void> {
    const abstract = this.app.vault.getAbstractFileByPath(filePath);
    if (abstract) {
      await this.app.vault.trash(abstract, false);
    } else if (await this.app.vault.adapter.exists(filePath)) {
      await this.app.vault.adapter.remove(filePath);
    }
  }
}

function buildConflictCopyPath(filePath: string): string {
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  const dotIdx = filePath.lastIndexOf('.');
  if (dotIdx === -1) return `${filePath}.conflict-${stamp}`;
  return `${filePath.slice(0, dotIdx)}.conflict-${stamp}${filePath.slice(dotIdx)}`;
}
