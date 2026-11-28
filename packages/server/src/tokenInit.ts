import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { HugoSiteProfile } from '@hugo-console/shared';
import type { ServerConfig } from './config.js';

export interface ObsidianPluginDataTemplate {
  serverUrl: string;
  apiToken: string;
  siteBaseUrlOverride: string;
  defaultSection: string;
  frontMatterPreset: 'generic' | 'papermod';
  usePageBundle: boolean;
  includeDateInSlug: boolean;
  timeZone: string;
  autoSyncOnSave: boolean;
  autoSyncDebounceMs: number;
  autoBuildAfterSync: boolean;
  interceptImagePaste: boolean;
  registerCodeFileView: boolean;
  hideNonWritingFiles: boolean;
  hiddenNonWritingFolders: string[];
  hideAuxiliaryContentPages: boolean;
  forbiddenPatterns: string[];
}

export interface AuthBootstrapResult {
  token: string;
  generatedNow: boolean;
  tokenFilePath: string | null;
  templateFilePath: string;
  pluginDataTemplate: ObsidianPluginDataTemplate;
}

export function generateRandomToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString('hex');
}

export function buildObsidianPluginTemplate(
  config: Pick<ServerConfig, 'host' | 'port' | 'publicUrl' | 'pluginForbiddenPatterns'>,
  token: string,
  siteProfile?: HugoSiteProfile | null
): ObsidianPluginDataTemplate {
  const defaultUrl =
    config.publicUrl ||
    `http://${config.host === '0.0.0.0' ? '127.0.0.1' : config.host}:${config.port}`;

  const themeRaw = siteProfile?.theme;
  const themeStr = Array.isArray(themeRaw) ? themeRaw.join(',') : (themeRaw ?? '');
  const preset: 'generic' | 'papermod' = themeStr.toLowerCase().includes('papermod')
    ? 'papermod'
    : 'generic';

  return {
    serverUrl: defaultUrl.replace(/\/+$/, ''),
    apiToken: token,
    siteBaseUrlOverride: '',
    defaultSection: siteProfile?.mainSections?.[0] || 'posts',
    frontMatterPreset: preset,
    usePageBundle: true,
    includeDateInSlug: true,
    timeZone: siteProfile?.timeZone || 'Asia/Shanghai',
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
    forbiddenPatterns: [...(config.pluginForbiddenPatterns ?? [])]
  };
}

/**
 * Resolves the API Bearer token:
 * 1. Uses explicit HUGO_CONSOLE_TOKEN if set (and not a placeholder).
 * 2. Otherwise loads persisted token from `${dataDir}/auth-token`.
 * 3. If absent, generates a cryptographically strong 64-hex token and persists it (mode 0600).
 * Always writes a ready-to-copy Obsidian `data.json` template to `${dataDir}/obsidian-plugin-data.json`.
 */
export async function ensureAuthAndTemplate(
  config: ServerConfig,
  siteProfile?: HugoSiteProfile | null
): Promise<AuthBootstrapResult> {
  await fs.mkdir(config.dataDir, { recursive: true });
  const tokenFilePath = path.join(config.dataDir, 'auth-token');
  const templateFilePath = path.join(config.dataDir, 'obsidian-plugin-data.json');

  let token = config.token;
  let generatedNow = false;
  let persistedTokenPath: string | null = null;

  const isPlaceholder =
    !token || token === 'replace-with-strong-random-token' || token === 'AUTO';

  if (isPlaceholder) {
    try {
      const existing = (await fs.readFile(tokenFilePath, 'utf8')).trim();
      if (existing.length >= 16) {
        token = existing;
        persistedTokenPath = tokenFilePath;
      }
    } catch {
      // not persisted yet
    }

    if (!token || token === 'replace-with-strong-random-token' || token === 'AUTO') {
      token = generateRandomToken(32);
      await fs.writeFile(tokenFilePath, `${token}\n`, { encoding: 'utf8', mode: 0o600 });
      generatedNow = true;
      persistedTokenPath = tokenFilePath;
    }
  }

  const pluginDataTemplate = buildObsidianPluginTemplate(config, token, siteProfile);
  await fs.writeFile(templateFilePath, `${JSON.stringify(pluginDataTemplate, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600
  });

  return {
    token,
    generatedNow,
    tokenFilePath: persistedTokenPath,
    templateFilePath,
    pluginDataTemplate
  };
}

export function formatOnboardingBanner(
  result: AuthBootstrapResult,
  options?: { jsonOnly?: boolean }
): string {
  if (options?.jsonOnly) {
    return `${JSON.stringify(result.pluginDataTemplate, null, 2)}\n`;
  }
  const lines = [
    '',
    '====================================================================',
    result.generatedNow
      ? '  Hugo Console Agent — 已自动生成随机鉴权密钥与 Obsidian 配置样板'
      : '  Hugo Console Agent — Obsidian 插件连接配置样板',
    '====================================================================',
    `  Server URL : ${result.pluginDataTemplate.serverUrl}`,
    `  API Token  : ${result.token}`,
    `  样板文件   : ${result.templateFilePath}`,
    '',
    '  使用方式（任选其一）：',
    '  1) 在 Obsidian 插件设置或控制台点击「粘贴配置样板一键导入」，粘贴下方 JSON；',
    '  2) 或将下方 JSON 直接写入 <Vault>/.obsidian/plugins/hugo-blog-console/data.json',
    '--------------------------------------------------------------------',
    JSON.stringify(result.pluginDataTemplate, null, 2),
    '====================================================================',
    ''
  ];
  return lines.join('\n');
}
