import type { App } from 'obsidian';

export interface LegacyVaultCheck {
  isLegacy: boolean;
  reasons: string[];
}

const LEGACY_SECTION_FOLDERS = new Set(['posts', 'post', 'blog', 'articles']);
const LEGACY_ROOT_PAGES = new Set(['about.md', 'archives.md', 'search.md', '_index.md']);

/**
 * Pure detector for legacy Obsidian Hugo Vault layouts (e.g. Remotely Save Vault
 * where Vault root maps directly to Hugo `content/` instead of the 8-folder layout).
 */
export function detectLegacyVaultFromRoot(
  rootFiles: string[],
  rootFolders: string[]
): LegacyVaultCheck {
  const reasons: string[] = [];
  const fileNames = rootFiles.map((f) => f.replace(/\\/g, '/').split('/').pop() ?? f);
  const folderNames = rootFolders.map((d) => d.replace(/\\/g, '/').split('/').pop() ?? d);
  const folderSet = new Set(folderNames.map((n) => n.toLowerCase()));

  const remotelySaveFiles = fileNames.filter((n) => /^_remotely-save-metadata/i.test(n));
  if (remotelySaveFiles.length > 0) {
    reasons.push(`检测到旧版 Remotely Save 同步元数据文件：${remotelySaveFiles.join(', ')}`);
  }

  const hasContentDir = folderSet.has('content');
  if (!hasContentDir) {
    const legacyDirs = folderNames.filter((n) => LEGACY_SECTION_FOLDERS.has(n.toLowerCase()));
    const legacyPages = fileNames.filter((n) => LEGACY_ROOT_PAGES.has(n.toLowerCase()));
    if (legacyDirs.length > 0) {
      reasons.push(
        `Vault 根目录直接存在栏目文件夹 (${legacyDirs.join(', ')}) 而无 content/ 目录，属于旧版平铺结构`
      );
    } else if (legacyPages.length >= 2) {
      reasons.push(
        `Vault 根目录直接存在 Hugo 内容页 (${legacyPages.join(', ')}) 而无 content/ 目录`
      );
    }
  }

  return {
    isLegacy: reasons.length > 0,
    reasons
  };
}

export async function detectLegacyVault(app: App): Promise<LegacyVaultCheck> {
  try {
    const listed = await app.vault.adapter.list('');
    return detectLegacyVaultFromRoot(listed.files, listed.folders);
  } catch {
    return { isLegacy: false, reasons: [] };
  }
}
