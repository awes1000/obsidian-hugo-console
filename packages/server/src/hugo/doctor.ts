import fs from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import path from 'node:path';
import {
  detectConfigFormat,
  parseHugoConfig,
  type HealthWarning,
  type HugoSiteProfile
} from '@hugo-console/shared';
import type { ServerConfig } from '../config.js';
import type { HugoBuilder } from './builder.js';
import type { HugoFileStore } from '../store/fileStore.js';
import type { HugoGitStore } from '../store/gitStore.js';

export type SemverTuple = [number, number, number];

/**
 * Extracts a numeric [major, minor, patch] SemVer tuple from Hugo version outputs
 * (e.g. "hugo v0.169.0+extended-abc linux/amd64", "0.158", "1.2.0").
 */
export function parseHugoSemver(raw: string | number | null | undefined): SemverTuple | null {
  if (raw === null || raw === undefined) return null;
  const str = String(raw).trim();
  const m = str.match(/v?(\d+)\.(\d+)(?:\.(\d+))?/i);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)];
}

/**
 * Strictly numeric SemVer comparison: returns -1 if a < b, 0 if equal, 1 if a > b.
 * Ensures upward compatibility: any newer Hugo version (e.g. 0.169.0, 0.200.0, 1.0.0)
 * satisfies a lower min_version (e.g. 0.158.0).
 */
export function compareSemver(a: SemverTuple, b: SemverTuple): -1 | 0 | 1 {
  for (let i = 0; i < 3; i++) {
    if (a[i] < b[i]) return -1;
    if (a[i] > b[i]) return 1;
  }
  return 0;
}

export function formatSemver(t: SemverTuple): string {
  return `${t[0]}.${t[1]}.${t[2]}`;
}

/**
 * Inspects active theme manifest (`themes/<theme>/{theme,hugo}.{toml,yaml,yml,json}`)
 * and returns the highest required `min_version` if specified.
 */
export async function detectThemeMinHugoVersion(
  srcDir: string,
  theme: string | string[] | null
): Promise<string | null> {
  if (!theme) return null;
  const themes = Array.isArray(theme) ? theme : [theme];
  const manifestNames = [
    'theme.toml',
    'theme.yaml',
    'theme.yml',
    'theme.json',
    'hugo.toml',
    'hugo.yaml',
    'hugo.yml',
    'hugo.json'
  ];

  let highest: SemverTuple | null = null;

  for (const themeName of themes) {
    if (!themeName.trim()) continue;
    const themeDir = path.join(srcDir, 'themes', themeName.trim());
    for (const fileName of manifestNames) {
      const full = path.join(themeDir, fileName);
      try {
        const raw = await fs.readFile(full, 'utf8');
        const fmt = detectConfigFormat(fileName);
        if (!fmt) continue;
        const parsed = parseHugoConfig(raw, fmt);
        // Check top-level min_version or module.hugoVersion.min
        const candidates: unknown[] = [parsed.min_version];
        const mod = parsed.module as Record<string, unknown> | undefined;
        const hugoVer = mod?.hugoVersion as Record<string, unknown> | undefined;
        if (hugoVer?.min !== undefined) candidates.push(hugoVer.min);

        for (const cand of candidates) {
          const tuple = parseHugoSemver(cand as string | number | undefined);
          if (tuple && (!highest || compareSemver(tuple, highest) > 0)) {
            highest = tuple;
          }
        }
        break;
      } catch {
        // file missing or unreadable
      }
    }
  }

  return highest ? formatSemver(highest) : null;
}

export interface SiteDoctorReport {
  ok: boolean;
  warnings: HealthWarning[];
  hugoVersion: string | null;
  themeMinHugoVersion: string | null;
  nestedGitRepos: string[];
  gitlinks: string[];
  missingGitignoreRules: string[];
}

export async function runSiteDoctor(deps: {
  config: ServerConfig;
  fileStore: HugoFileStore;
  gitStore: HugoGitStore;
  builder: HugoBuilder;
  siteProfile?: HugoSiteProfile;
}): Promise<SiteDoctorReport> {
  const warnings: HealthWarning[] = [];
  const siteProfile = deps.siteProfile ?? (await deps.fileStore.getSiteProfile());

  const [hugoVersion, themeMinHugoVersion, nestedGitRepos, gitlinks, missingGitignoreRules] =
    await Promise.all([
      deps.builder.getHugoVersion(),
      detectThemeMinHugoVersion(deps.config.srcDir, siteProfile.theme),
      deps.gitStore.isEnabled() ? deps.gitStore.detectNestedGitRepos() : Promise.resolve([]),
      deps.gitStore.isEnabled() ? deps.gitStore.detectGitlinks() : Promise.resolve([]),
      deps.gitStore.isEnabled() ? deps.gitStore.checkMissingGitignoreRules() : Promise.resolve([])
    ]);

  // 1. Nested .git repos inside editable subdirs (blocks clean root git snapshots)
  if (nestedGitRepos.length > 0) {
    warnings.push({
      code: 'NESTED_GIT_REPO',
      severity: 'error',
      message: `检测到嵌套 Git 仓库：${nestedGitRepos.join(', ')}。若不移除，根仓库会把子目录记录为 gitlink 导致 Git 快照与回滚失效。`,
      hint: '运行 `node server.mjs --migrate-nested-git` 自动备份归档嵌套 .git 并初始化统一根仓库。'
    });
  }

  // 2. Broken gitlink (160000) entries already in root index
  if (gitlinks.length > 0) {
    warnings.push({
      code: 'GITLINK_DETECTED',
      severity: 'error',
      message: `根 Git 索引包含损坏的 gitlink 条目：${gitlinks.join(', ')}。`,
      hint: '运行 `node server.mjs --migrate-nested-git` 清理 gitlink 并重新提交基线。'
    });
  }

  // 3. Incomplete .gitignore
  if (missingGitignoreRules.length > 0) {
    warnings.push({
      code: 'GITIGNORE_INCOMPLETE',
      severity: 'warning',
      message: `${deps.config.srcDir}/.gitignore 缺少 ${missingGitignoreRules.length} 条推荐忽略规则（如 ${missingGitignoreRules.slice(0, 3).join(', ')}）。`,
      hint: '将在下次 Git 初始化或运行 `--migrate-nested-git` 时自动幂等合并，不覆盖原有规则。'
    });
  }

  // 4. Hugo presence & upward-compatible lower-bound version check
  if (!hugoVersion && !deps.config.mockBuild && !deps.config.customBuildRunner) {
    warnings.push({
      code: 'HUGO_NOT_FOUND',
      severity: 'warning',
      message: `未检测到 Hugo 可执行程序（buildMode=${deps.config.buildMode}, bin=${deps.config.hugoBin}）。`,
      hint: '请安装 Hugo Extended（建议使用最新稳定版）或检查 HUGO_BIN / Docker 配置。'
    });
  } else if (hugoVersion && themeMinHugoVersion && !deps.config.mockBuild) {
    const installed = parseHugoSemver(hugoVersion);
    const minReq = parseHugoSemver(themeMinHugoVersion);
    if (installed && minReq && compareSemver(installed, minReq) < 0) {
      warnings.push({
        code: 'HUGO_VERSION_TOO_OLD',
        severity: 'error',
        message: `当前 Hugo 版本 (${formatSemver(installed)}) 低于主题要求的最低版本 (>= ${formatSemver(minReq)})。`,
        hint: `请升级至 Hugo Extended >= ${formatSemver(minReq)}（推荐最新稳定版，完全向上兼容）。`
      });
    }
  }

  // 5. Directory permissions & writability
  try {
    await fs.access(deps.config.srcDir, fsConstants.R_OK | fsConstants.W_OK);
    if (process.platform !== 'win32') {
      const st = await fs.stat(deps.config.srcDir);
      if ((st.mode & 0o002) !== 0) {
        warnings.push({
          code: 'SRC_DIR_WORLD_WRITABLE',
          severity: 'warning',
          message: `源码目录 ${deps.config.srcDir} 权限过宽（world-writable，如 0777）。`,
          hint: '建议收紧为 0755/0644 并归属至专用非特权服务用户（如 hugoconsole:hugoconsole），保持 themes/ 为 root 只读。'
        });
      }
    }
  } catch {
    warnings.push({
      code: 'SRC_DIR_NOT_WRITABLE',
      severity: 'error',
      message: `当前运行用户对源码目录 ${deps.config.srcDir} 缺少读写权限。`,
      hint: '请检查目录属主与权限设置（如 chown -R hugoconsole:hugoconsole）。'
    });
  }

  const hasError = warnings.some((w) => w.severity === 'error');
  return {
    ok: !hasError,
    warnings,
    hugoVersion,
    themeMinHugoVersion,
    nestedGitRepos,
    gitlinks,
    missingGitignoreRules
  };
}
