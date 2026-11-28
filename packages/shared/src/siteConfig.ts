import YAML from 'yaml';
import * as TOML from 'smol-toml';
import type { ConfigFormat, HugoMenuEntry, HugoSiteProfile } from './types.js';
import { normalizeRelativePath } from './paths.js';

export function detectConfigFormat(filePath: string): ConfigFormat | null {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.yaml') || lower.endsWith('.yml')) return 'yaml';
  if (lower.endsWith('.toml')) return 'toml';
  if (lower.endsWith('.json')) return 'json';
  return null;
}

export function parseRawHugoData(content: string, format: ConfigFormat): unknown {
  if (!content.trim()) return {};
  if (format === 'yaml') return YAML.parse(content);
  if (format === 'toml') return TOML.parse(content);
  return JSON.parse(content);
}

export function parseHugoConfig(content: string, format: ConfigFormat): Record<string, unknown> {
  const parsed = parseRawHugoData(content, format);
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    return parsed as Record<string, unknown>;
  }
  return {};
}

export function validateHugoConfig(
  content: string,
  format: ConfigFormat
): { valid: boolean; error?: string; data?: Record<string, unknown> } {
  try {
    const data = parseHugoConfig(content, format);
    return { valid: true, data };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err)
    };
  }
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function deepMerge(
  target: Record<string, unknown>,
  source: Record<string, unknown>
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...target };
  for (const [k, v] of Object.entries(source)) {
    if (isPlainObject(v) && isPlainObject(out[k])) {
      out[k] = deepMerge(out[k] as Record<string, unknown>, v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

export interface SiteConfigFileInput {
  /** Vault-relative path, e.g. config/hugo.yaml or config/_default/params.toml */
  path: string;
  content: string;
}

/**
 * Builds a normalized HugoSiteProfile from one or more site config files
 * (supporting single root hugo/config.{yaml,toml,json} and config/_default/* directories).
 */
export function buildSiteProfile(
  configFiles: SiteConfigFileInput[],
  discoveredSections: string[] = []
): HugoSiteProfile {
  let merged: Record<string, unknown> = {};
  let primaryConfigPath: string | null = null;
  let primaryConfigFormat: ConfigFormat | null = null;

  // Sort deterministically: root hugo/config first, then config/_default/hugo|config, then other _default/* files
  const sorted = [...configFiles].sort((a, b) => {
    const score = (p: string): number => {
      const norm = normalizeRelativePath(p) ?? p;
      const segs = norm.split('/');
      if (segs.length === 2 && segs[0] === 'config') return 0;
      if (norm.startsWith('config/_default/hugo.') || norm.startsWith('config/_default/config.')) {
        return 1;
      }
      if (norm.startsWith('config/_default/')) return 2;
      return 3;
    };
    return score(a.path) - score(b.path) || a.path.localeCompare(b.path);
  });

  for (const file of sorted) {
    const norm = normalizeRelativePath(file.path) ?? file.path;
    const format = detectConfigFormat(norm);
    if (!format) continue;

    // Ignore non-_default environment overrides for base profile unless no primary exists
    const isSubEnv =
      norm.startsWith('config/') &&
      norm.split('/').length >= 3 &&
      !norm.startsWith('config/_default/');
    if (isSubEnv && primaryConfigPath) continue;

    let parsed: Record<string, unknown>;
    try {
      parsed = parseHugoConfig(file.content, format);
    } catch {
      continue;
    }

    const baseName = norm.split('/').pop() ?? '';
    const stem = baseName.replace(/\.(yaml|yml|toml|json)$/i, '').toLowerCase();

    if (norm.startsWith('config/_default/') && stem !== 'hugo' && stem !== 'config') {
      // Hugo config directory convention: params.toml -> { params: ... }, menus.yaml -> { menu: ... }
      if (stem === 'menus' || stem === 'menu') {
        merged = deepMerge(merged, { menu: parsed });
      } else if (stem === 'params') {
        merged = deepMerge(merged, { params: parsed });
      } else if (stem === 'languages') {
        merged = deepMerge(merged, { languages: parsed });
      } else if (stem === 'markup') {
        merged = deepMerge(merged, { markup: parsed });
      } else if (stem === 'taxonomies') {
        merged = deepMerge(merged, { taxonomies: parsed });
      } else if (stem === 'permalinks') {
        merged = deepMerge(merged, { permalinks: parsed });
      } else {
        merged = deepMerge(merged, parsed);
      }
    } else {
      merged = deepMerge(merged, parsed);
      if (!primaryConfigPath) {
        primaryConfigPath = norm;
        primaryConfigFormat = format;
      }
    }
  }

  const params = isPlainObject(merged.params) ? merged.params : {};
  const markup = isPlainObject(merged.markup) ? merged.markup : {};
  const goldmark = isPlainObject(markup.goldmark) ? markup.goldmark : {};
  const renderer = isPlainObject(goldmark.renderer) ? goldmark.renderer : {};

  const rawMainSections = params.mainSections;
  const configuredMainSections = Array.isArray(rawMainSections)
    ? rawMainSections.filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
    : [];

  const filteredDiscovered = discoveredSections.filter(
    (s) => s && s !== 'tags' && s !== 'categories'
  );
  const allSections = Array.from(new Set([...configuredMainSections, ...filteredDiscovered]));
  const mainSections =
    configuredMainSections.length > 0
      ? configuredMainSections
      : filteredDiscovered.length > 0
        ? [filteredDiscovered[0]]
        : ['posts'];

  const rawTaxonomies = isPlainObject(merged.taxonomies) ? merged.taxonomies : {};
  const taxonomies: Record<string, string> = {};
  for (const [k, v] of Object.entries(rawTaxonomies)) {
    if (typeof v === 'string') taxonomies[k] = v;
  }
  if (Object.keys(taxonomies).length === 0) {
    taxonomies.tag = 'tags';
    taxonomies.category = 'categories';
  }

  const rawPermalinks = isPlainObject(merged.permalinks) ? merged.permalinks : {};
  const permalinks: Record<string, string> = {};
  for (const [k, v] of Object.entries(rawPermalinks)) {
    if (typeof v === 'string') {
      permalinks[k] = v;
    } else if (isPlainObject(v) && typeof v.page === 'string') {
      // Hugo v0.114+ permalinks.page.<section>
      permalinks[k] = v.page;
    }
  }
  if (isPlainObject(rawPermalinks.page)) {
    for (const [k, v] of Object.entries(rawPermalinks.page)) {
      if (typeof v === 'string') permalinks[k] = v;
    }
  }

  const rawMenus = isPlainObject(merged.menu)
    ? merged.menu
    : isPlainObject(merged.menus)
      ? merged.menus
      : {};
  const menu: Record<string, HugoMenuEntry[]> = {};
  for (const [menuName, entries] of Object.entries(rawMenus)) {
    if (Array.isArray(entries)) {
      menu[menuName] = entries
        .filter(isPlainObject)
        .map((e) => ({
          ...e,
          name: typeof e.name === 'string' ? e.name : String(e.identifier ?? '')
        }));
    }
  }

  let theme: string | string[] | null = null;
  if (typeof merged.theme === 'string' && merged.theme.trim()) {
    theme = merged.theme.trim();
  } else if (Array.isArray(merged.theme)) {
    theme = merged.theme.filter((t): t is string => typeof t === 'string');
  }

  const baseURL = typeof merged.baseURL === 'string' ? merged.baseURL : '';
  const title = typeof merged.title === 'string' ? merged.title : 'Hugo Blog';
  const defaultContentLanguage =
    typeof merged.defaultContentLanguage === 'string'
      ? merged.defaultContentLanguage
      : typeof merged.languageCode === 'string'
        ? merged.languageCode
        : typeof merged.locale === 'string'
          ? merged.locale
          : 'en';
  const timeZone =
    typeof merged.timeZone === 'string' && merged.timeZone.trim()
      ? merged.timeZone.trim()
      : 'UTC';

  return {
    baseURL,
    title,
    theme,
    defaultContentLanguage,
    timeZone,
    configPath: primaryConfigPath,
    configFormat: primaryConfigFormat,
    mainSections,
    sections: allSections.length > 0 ? allSections : ['posts'],
    taxonomies,
    permalinks,
    goldmarkUnsafe: Boolean(renderer.unsafe === true),
    params,
    menu
  };
}

/**
 * Losslessly patches top-level or nested keys in a YAML config file while preserving comments.
 */
export function patchYamlConfig(
  rawYaml: string,
  updates: Array<{ path: string[]; value: unknown }>
): string {
  const doc = YAML.parseDocument(rawYaml || '{}');
  for (const { path, value } of updates) {
    if (value === undefined) {
      doc.deleteIn(path);
    } else {
      doc.setIn(path, value);
    }
  }
  return doc.toString({ lineWidth: 120 });
}

export function serializeHugoConfig(data: unknown, format: ConfigFormat): string {
  if (format === 'yaml') {
    return YAML.stringify(data, { lineWidth: 120 });
  }
  if (format === 'toml') {
    if (data && typeof data === 'object' && !Array.isArray(data)) {
      return TOML.stringify(data as Record<string, unknown>);
    }
    throw new Error('TOML root must be an object/table');
  }
  return `${JSON.stringify(data, null, 2)}\n`;
}

/**
 * Patches a YAML, TOML, or JSON config file.
 * YAML updates preserve existing comments via YAML AST; TOML/JSON parse, apply nested updates, and re-serialize.
 */
export function patchHugoConfig(
  raw: string,
  format: ConfigFormat,
  updates: Array<{ path: string[]; value: unknown }>
): string {
  if (format === 'yaml') {
    return patchYamlConfig(raw, updates);
  }
  const obj = parseHugoConfig(raw, format);
  for (const { path, value } of updates) {
    applyNestedUpdate(obj, path, value);
  }
  return serializeHugoConfig(obj, format);
}

function applyNestedUpdate(
  root: Record<string, unknown>,
  path: string[],
  value: unknown
): void {
  if (path.length === 0) return;
  let cur: Record<string, unknown> = root;
  for (let i = 0; i < path.length - 1; i++) {
    const key = path[i];
    if (!isPlainObject(cur[key])) {
      if (value === undefined) return;
      cur[key] = {};
    }
    cur = cur[key] as Record<string, unknown>;
  }
  const last = path[path.length - 1];
  if (value === undefined) {
    delete cur[last];
  } else {
    cur[last] = value;
  }
}

