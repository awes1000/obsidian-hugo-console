import type { HugoFrontMatter, HugoSiteProfile } from './types.js';
import { extractContentMeta } from './paths.js';

export function slugify(input: string): string {
  const normalized = input
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-');
  return normalized || 'untitled';
}

export function isValidSlug(slug: string): boolean {
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug);
}

export function formatDatePrefix(date: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function buildDefaultSlug(
  title: string,
  options?: { date?: Date; includeDatePrefix?: boolean }
): string {
  const base = slugify(title);
  if (options?.includeDatePrefix === false) {
    return base;
  }
  const prefix = formatDatePrefix(options?.date ?? new Date());
  if (base === 'untitled') {
    return `${prefix}-post`;
  }
  return `${prefix}-${base}`;
}

export interface PermalinkInput {
  vaultPath: string;
  frontMatter?: HugoFrontMatter;
  siteProfile?: Pick<HugoSiteProfile, 'baseURL' | 'permalinks'>;
}

/**
 * Resolves the relative URL path and optional absolute URL for a Hugo content page
 * based on Hugo's permalink rules (`:year`, `:month`, `:day`, `:section`, `:slug`,
 * `:filename`, `:contentbasename`, `:slugorfilename`, `:slugorcontentbasename`, `:title`).
 */
export function resolvePermalink(input: PermalinkInput): {
  relativePath: string;
  absoluteUrl: string | null;
} {
  const fm = input.frontMatter ?? {};
  const baseURL = (input.siteProfile?.baseURL ?? '').replace(/\/+$/, '');

  // Explicit front matter url overrides everything
  if (typeof fm.url === 'string' && fm.url.trim()) {
    const rel = ensureLeadingAndTrailingSlash(fm.url.trim());
    return {
      relativePath: rel,
      absoluteUrl: baseURL ? `${baseURL}${rel}` : null
    };
  }

  const meta = extractContentMeta(input.vaultPath);

  if (meta.kind === 'section-index') {
    const rel = meta.section ? `/${meta.section}/` : '/';
    return { relativePath: rel, absoluteUrl: baseURL ? `${baseURL}${rel}` : null };
  }

  if (meta.kind === 'standalone-page') {
    const slug = (typeof fm.slug === 'string' && fm.slug.trim()) || meta.slugBase || 'page';
    const rel = `/${slug}/`;
    return { relativePath: rel, absoluteUrl: baseURL ? `${baseURL}${rel}` : null };
  }

  const section = meta.section ?? 'posts';
  const contentBaseName = meta.slugBase ?? 'post';
  const fileName = meta.kind === 'bundle-post' ? 'index' : contentBaseName;
  const slug = typeof fm.slug === 'string' && fm.slug.trim() ? fm.slug.trim() : '';
  const titleSlug = typeof fm.title === 'string' && fm.title.trim() ? slugify(fm.title) : contentBaseName;

  const parsedDate = parseFrontMatterDateParts(fm.date);
  const pattern = input.siteProfile?.permalinks?.[section];

  let relativePath: string;
  if (pattern) {
    relativePath = pattern
      .replace(/:year/g, parsedDate.year)
      .replace(/:month/g, parsedDate.month)
      .replace(/:day/g, parsedDate.day)
      .replace(/:sections/g, section)
      .replace(/:section/g, section)
      .replace(/:slugorcontentbasename/g, slug || contentBaseName)
      .replace(/:slugorfilename/g, slug || fileName)
      .replace(/:contentbasename/g, contentBaseName)
      .replace(/:filename/g, fileName)
      .replace(/:slug/g, slug || titleSlug)
      .replace(/:title/g, titleSlug);
    relativePath = ensureLeadingAndTrailingSlash(relativePath);
  } else {
    relativePath = `/${section}/${slug || contentBaseName}/`;
  }

  return {
    relativePath,
    absoluteUrl: baseURL ? `${baseURL}${relativePath}` : null
  };
}

function ensureLeadingAndTrailingSlash(p: string): string {
  let out = p.trim();
  if (!out.startsWith('/')) out = `/${out}`;
  if (!out.endsWith('/') && !/\.[a-zA-Z0-9]+$/.test(out)) {
    out = `${out}/`;
  }
  return out.replace(/\/{2,}/g, '/');
}

function parseFrontMatterDateParts(dateStr?: string): { year: string; month: string; day: string } {
  if (typeof dateStr === 'string') {
    const m = dateStr.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (m) {
      return { year: m[1], month: m[2], day: m[3] };
    }
  }
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return {
    year: String(now.getFullYear()),
    month: pad(now.getMonth() + 1),
    day: pad(now.getDate())
  };
}
