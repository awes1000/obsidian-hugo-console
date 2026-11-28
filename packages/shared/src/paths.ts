import type { VaultCategory } from './types.js';

export const EDITABLE_ROOT_DIRS = [
  'content',
  'config',
  'assets',
  'i18n',
  'layouts',
  'static',
  'data',
  'archetypes'
] as const;

export const ROOT_CONFIG_FILENAMES = [
  'hugo.yaml',
  'hugo.yml',
  'hugo.toml',
  'hugo.json',
  'config.yaml',
  'config.yml',
  'config.toml',
  'config.json'
] as const;

const EDITABLE_ROOT_SET = new Set<string>(EDITABLE_ROOT_DIRS);
const ROOT_CONFIG_SET = new Set<string>(ROOT_CONFIG_FILENAMES);

const PROTECTED_SEGMENTS = new Set<string>([
  '.git',
  '.obsidian',
  '.trash',
  'themes',
  'public',
  'resources',
  'node_modules'
]);

const IGNORED_BASENAME_PATTERNS: RegExp[] = [
  /^_remotely-save-metadata/i,
  /^\.DS_Store$/i,
  /^Thumbs\.db$/i,
  /\.swp$/i,
  /\.swo$/i,
  /\.tmp$/i,
  /^~$/
];

export interface ContentPathMeta {
  kind: 'bundle-post' | 'flat-post' | 'section-index' | 'standalone-page' | 'bundle-asset' | 'other';
  section?: string;
  bundleDir?: string;
  slugBase?: string;
  isMarkdown: boolean;
}

/**
 * Normalizes a relative POSIX path and rejects traversal or invalid segments.
 * Returns null if the path is unsafe or empty.
 */
export function normalizeRelativePath(input: string): string | null {
  if (typeof input !== 'string') return null;
  if (input.includes('\0')) return null;

  const replaced = input.replace(/\\/g, '/').trim();
  if (!replaced) return null;
  if (replaced.startsWith('/') || /^[a-zA-Z]:/.test(replaced)) return null;

  const rawSegments = replaced.split('/');
  const segments: string[] = [];

  for (const seg of rawSegments) {
    if (!seg || seg === '.') continue;
    if (seg === '..') return null;
    if (/[\x00-\x1f]/.test(seg)) return null;
    segments.push(seg);
  }

  if (segments.length === 0) return null;
  return segments.join('/');
}

export function isIgnoredOrProtectedPath(normalizedPath: string): boolean {
  const segments = normalizedPath.split('/');
  for (const seg of segments) {
    if (PROTECTED_SEGMENTS.has(seg)) return true;
  }
  const base = segments[segments.length - 1];
  for (const pattern of IGNORED_BASENAME_PATTERNS) {
    if (pattern.test(base)) return true;
  }
  return false;
}

/**
 * Checks whether a Vault-relative path belongs to one of the Hugo editable categories.
 */
export function isEditableVaultPath(rawVaultPath: string): boolean {
  const norm = normalizeRelativePath(rawVaultPath);
  if (!norm) return false;
  if (isIgnoredOrProtectedPath(norm)) return false;

  const segments = norm.split('/');
  const top = segments[0];
  if (!EDITABLE_ROOT_SET.has(top)) return false;
  // Must point to a file inside a category directory (at least 2 segments)
  if (segments.length < 2) return false;
  return true;
}

/**
 * Checks whether a Hugo server-root-relative path is editable & allowed.
 */
export function isEditableServerPath(rawServerPath: string): boolean {
  const norm = normalizeRelativePath(rawServerPath);
  if (!norm) return false;
  if (isIgnoredOrProtectedPath(norm)) return false;

  const segments = norm.split('/');
  if (segments.length === 1) {
    return ROOT_CONFIG_SET.has(segments[0]);
  }
  return EDITABLE_ROOT_SET.has(segments[0]);
}

/**
 * Maps a Vault path (categorized into top-level folders) to a Hugo source root path.
 * - `config/hugo.yaml` (2 segments & root config filename) -> `hugo.yaml`
 * - `config/_default/hugo.toml` (3+ segments) -> `config/_default/hugo.toml`
 * - All other editable directories (`content/`, `assets/`, `i18n/`, `layouts/`, `static/`, `data/`, `archetypes/`) -> 1:1
 */
export function vaultPathToServerPath(
  rawVaultPath: string,
  options?: { rootConfigInConfigDir?: boolean }
): string | null {
  const norm = normalizeRelativePath(rawVaultPath);
  if (!norm || !isEditableVaultPath(norm)) return null;

  const segments = norm.split('/');
  if (
    !options?.rootConfigInConfigDir &&
    segments.length === 2 &&
    segments[0] === 'config' &&
    ROOT_CONFIG_SET.has(segments[1])
  ) {
    return segments[1];
  }
  return norm;
}

/**
 * Maps a Hugo source root path to a Vault categorized path.
 * - `hugo.yaml` -> `config/hugo.yaml`
 * - `config/_default/hugo.toml` -> `config/_default/hugo.toml`
 * - `content/...` -> `content/...`
 */
export function serverPathToVaultPath(rawServerPath: string): string | null {
  const norm = normalizeRelativePath(rawServerPath);
  if (!norm || !isEditableServerPath(norm)) return null;

  const segments = norm.split('/');
  if (segments.length === 1 && ROOT_CONFIG_SET.has(segments[0])) {
    return `config/${segments[0]}`;
  }
  return norm;
}

/**
 * Checks whether a directory path (for folder move/rename) is safely inside an editable root.
 */
export function isEditableVaultDir(rawVaultDir: string): boolean {
  const norm = normalizeRelativePath(rawVaultDir);
  if (!norm || isIgnoredOrProtectedPath(norm)) return false;
  const segments = norm.split('/');
  // Do not allow moving/deleting the top-level category root itself
  return segments.length >= 2 && EDITABLE_ROOT_SET.has(segments[0]);
}

export function classifyVaultPath(
  rawVaultPath: string,
  knownPostSections?: ReadonlySet<string> | string[]
): VaultCategory {
  const norm = normalizeRelativePath(rawVaultPath) ?? rawVaultPath;
  const segments = norm.split('/');
  const top = segments[0];

  switch (top) {
    case 'config':
      return 'config';
    case 'assets':
      return 'assets';
    case 'i18n':
      return 'i18n';
    case 'layouts':
      return 'layouts';
    case 'static':
      return 'static';
    case 'data':
      return 'data';
    case 'archetypes':
      return 'archetypes';
    case 'content': {
      if (segments.length === 2) {
        return 'pages';
      }
      const second = segments[1];
      if (second === 'tags' || second === 'categories') {
        return 'taxonomies';
      }
      const file = segments[segments.length - 1].toLowerCase();
      if (file === '_index.md' && segments.length === 3) {
        return 'pages';
      }
      if (knownPostSections) {
        const set =
          knownPostSections instanceof Set ? knownPostSections : new Set(knownPostSections);
        if (set.has(second)) return 'posts';
      }
      return 'posts';
    }
    default:
      return 'pages';
  }
}

export function extractContentMeta(rawVaultPath: string): ContentPathMeta {
  const norm = normalizeRelativePath(rawVaultPath);
  if (!norm || !norm.startsWith('content/')) {
    return { kind: 'other', isMarkdown: rawVaultPath.toLowerCase().endsWith('.md') };
  }

  const segments = norm.split('/');
  const file = segments[segments.length - 1];
  const lower = file.toLowerCase();
  const isMarkdown = lower.endsWith('.md') || lower.endsWith('.markdown');

  // content/about.md or content/_index.md
  if (segments.length === 2) {
    if (lower === '_index.md') {
      return { kind: 'section-index', section: '', isMarkdown: true };
    }
    return {
      kind: 'standalone-page',
      slugBase: isMarkdown ? file.replace(/\.(md|markdown)$/i, '') : undefined,
      isMarkdown
    };
  }

  const section = segments[1];

  // content/<section>/_index.md or content/<section>/post.md
  if (segments.length === 3) {
    if (lower === '_index.md') {
      return { kind: 'section-index', section, isMarkdown: true };
    }
    if (isMarkdown) {
      return {
        kind: 'flat-post',
        section,
        slugBase: file.replace(/\.(md|markdown)$/i, ''),
        isMarkdown: true
      };
    }
    return { kind: 'other', section, isMarkdown: false };
  }

  // content/<section>/<bundle>/index.md or content/<section>/<bundle>/image.png
  const bundleDir = segments.slice(0, -1).join('/');
  const bundleFolderName = segments[segments.length - 2];

  if (lower === 'index.md') {
    return {
      kind: 'bundle-post',
      section,
      bundleDir,
      slugBase: bundleFolderName,
      isMarkdown: true
    };
  }

  if (lower === '_index.md') {
    return {
      kind: 'section-index',
      section,
      bundleDir,
      slugBase: bundleFolderName,
      isMarkdown: true
    };
  }

  if (isMarkdown) {
    return {
      kind: 'flat-post',
      section,
      bundleDir,
      slugBase: file.replace(/\.(md|markdown)$/i, ''),
      isMarkdown: true
    };
  }

  return {
    kind: 'bundle-asset',
    section,
    bundleDir,
    slugBase: bundleFolderName,
    isMarkdown: false
  };
}

export function isRootConfigFilename(filename: string): boolean {
  return ROOT_CONFIG_SET.has(filename);
}
