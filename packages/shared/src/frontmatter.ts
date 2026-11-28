import YAML from 'yaml';
import * as TOML from 'smol-toml';
import type {
  FrontMatterFormat,
  FrontMatterPreset,
  HugoFrontMatter,
  ParsedMarkdownDocument
} from './types.js';

const YAML_FM_RE = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;
const EMPTY_YAML_FM_RE = /^---[ \t]*\r?\n---[ \t]*(?:\r?\n|$)/;
const TOML_FM_RE = /^\+\+\+[ \t]*\r?\n([\s\S]*?)\r?\n\+\+\+[ \t]*(?:\r?\n|$)/;
const EMPTY_TOML_FM_RE = /^\+\+\+[ \t]*\r?\n\+\+\+[ \t]*(?:\r?\n|$)/;

export function parseMarkdownDocument(raw: string): ParsedMarkdownDocument {
  const lineEnding: '\n' | '\r\n' = raw.includes('\r\n') ? '\r\n' : '\n';

  if (EMPTY_YAML_FM_RE.test(raw)) {
    const match = raw.match(EMPTY_YAML_FM_RE)!;
    return {
      hasFrontMatter: true,
      format: 'yaml',
      frontMatter: {},
      rawFrontMatter: '',
      body: raw.slice(match[0].length),
      lineEnding
    };
  }

  const yamlMatch = raw.match(YAML_FM_RE);
  if (yamlMatch) {
    const rawFrontMatter = yamlMatch[1];
    const body = raw.slice(yamlMatch[0].length);
    try {
      const parsed = YAML.parse(rawFrontMatter);
      const fm =
        parsed && typeof parsed === 'object' && !Array.isArray(parsed)
          ? normalizeFrontMatterDates(parsed as Record<string, unknown>)
          : {};
      return {
        hasFrontMatter: true,
        format: 'yaml',
        frontMatter: fm,
        rawFrontMatter,
        body,
        lineEnding
      };
    } catch (err) {
      return {
        hasFrontMatter: true,
        format: 'yaml',
        frontMatter: {},
        rawFrontMatter,
        body,
        lineEnding,
        parseError: err instanceof Error ? err.message : String(err)
      };
    }
  }

  if (EMPTY_TOML_FM_RE.test(raw)) {
    const match = raw.match(EMPTY_TOML_FM_RE)!;
    return {
      hasFrontMatter: true,
      format: 'toml',
      frontMatter: {},
      rawFrontMatter: '',
      body: raw.slice(match[0].length),
      lineEnding
    };
  }

  const tomlMatch = raw.match(TOML_FM_RE);
  if (tomlMatch) {
    const rawFrontMatter = tomlMatch[1];
    const body = raw.slice(tomlMatch[0].length);
    try {
      const parsed = TOML.parse(rawFrontMatter);
      const fm = normalizeFrontMatterDates(parsed as Record<string, unknown>);
      return {
        hasFrontMatter: true,
        format: 'toml',
        frontMatter: fm,
        rawFrontMatter,
        body,
        lineEnding
      };
    } catch (err) {
      return {
        hasFrontMatter: true,
        format: 'toml',
        frontMatter: {},
        rawFrontMatter,
        body,
        lineEnding,
        parseError: err instanceof Error ? err.message : String(err)
      };
    }
  }

  return {
    hasFrontMatter: false,
    format: 'yaml',
    frontMatter: {},
    rawFrontMatter: '',
    body: raw,
    lineEnding
  };
}

function normalizeFrontMatterDates(obj: Record<string, unknown>): HugoFrontMatter {
  const out: HugoFrontMatter = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v instanceof Date) {
      out[k] = v.toISOString();
    } else if (v && typeof v === 'object' && 'toISOString' in v && typeof (v as Date).toISOString === 'function') {
      out[k] = (v as Date).toISOString();
    } else {
      out[k] = v;
    }
  }
  if (typeof out.tags === 'string') {
    out.tags = [out.tags];
  }
  if (typeof out.categories === 'string') {
    out.categories = [out.categories];
  }
  return out;
}

const PREFERRED_KEY_ORDER = [
  'title',
  'date',
  'lastmod',
  'draft',
  'slug',
  'url',
  'weight',
  'tags',
  'categories',
  'summary',
  'description',
  'keywords',
  'aliases',
  'layout',
  'cover'
];

function orderFrontMatterKeys(fm: HugoFrontMatter): Record<string, unknown> {
  const ordered: Record<string, unknown> = {};
  for (const key of PREFERRED_KEY_ORDER) {
    if (key in fm && fm[key] !== undefined) {
      ordered[key] = fm[key];
    }
  }
  for (const [key, value] of Object.entries(fm)) {
    if (!(key in ordered) && value !== undefined) {
      ordered[key] = value;
    }
  }
  return ordered;
}

export function serializeMarkdownDocument(
  frontMatter: HugoFrontMatter,
  body: string,
  options?: { format?: FrontMatterFormat; lineEnding?: '\n' | '\r\n' }
): string {
  const format = options?.format ?? 'yaml';
  const eol = options?.lineEnding ?? '\n';
  const ordered = orderFrontMatterKeys(frontMatter);

  let serializedFm = '';
  if (format === 'toml') {
    serializedFm = TOML.stringify(ordered).trimEnd();
    const header = `+++${eol}${serializedFm}${serializedFm ? eol : ''}+++`;
    return body ? `${header}${eol}${eol}${body.replace(/^\r?\n+/, '')}` : `${header}${eol}`;
  }

  serializedFm = YAML.stringify(ordered, {
    lineWidth: 120,
    defaultStringType: 'PLAIN',
    defaultKeyType: 'PLAIN'
  }).trimEnd();

  const header = `---${eol}${serializedFm}${serializedFm ? eol : ''}---`;
  const cleanBody = body.replace(/^\r?\n+/, '');
  return cleanBody ? `${header}${eol}${eol}${cleanBody}` : `${header}${eol}`;
}

/**
 * Formats a Date as RFC3339 with timezone offset (e.g. `2026-11-28T13:45:00+08:00`).
 * Supports either an explicit offset (`+08:00`, `-05:00`, `Z`) or an IANA timezone (`Asia/Shanghai`, `UTC`, `America/New_York`).
 */
export function formatHugoDate(date: Date = new Date(), timeZone: string = 'Asia/Shanghai'): string {
  const pad = (n: number) => String(n).padStart(2, '0');

  if (timeZone === 'Z' || timeZone.toUpperCase() === 'UTC') {
    return (
      `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}` +
      `T${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}Z`
    );
  }

  const fixedOffsetMatch = timeZone.match(/^([+-])(\d{2}):?(\d{2})$/);
  if (fixedOffsetMatch) {
    const sign = fixedOffsetMatch[1] === '+' ? 1 : -1;
    const hours = Number(fixedOffsetMatch[2]);
    const minutes = Number(fixedOffsetMatch[3]);
    const totalMinutes = sign * (hours * 60 + minutes);
    const shifted = new Date(date.getTime() + totalMinutes * 60_000);
    return (
      `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())}` +
      `T${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())}:${pad(shifted.getUTCSeconds())}` +
      `${fixedOffsetMatch[1]}${pad(hours)}:${pad(minutes)}`
    );
  }

  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
      timeZoneName: 'longOffset'
    }).formatToParts(date);

    const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
    const year = get('year');
    const month = get('month');
    const day = get('day');
    const hourRaw = get('hour');
    const hour = hourRaw === '24' ? '00' : hourRaw;
    const minute = get('minute');
    const second = get('second');
    const tzName = get('timeZoneName'); // e.g. "GMT+08:00" or "GMT"
    const offset = tzName === 'GMT' || tzName === 'UTC' ? 'Z' : tzName.replace(/^GMT/, '') || 'Z';
    return `${year}-${month}-${day}T${hour}:${minute}:${second}${offset}`;
  } catch {
    return date.toISOString().replace(/\.\d{3}Z$/, 'Z');
  }
}

export interface NewPostTemplateOptions {
  title: string;
  date?: Date;
  timeZone?: string;
  draft?: boolean;
  tags?: string[];
  categories?: string[];
  summary?: string;
  slug?: string;
  preset?: FrontMatterPreset;
  format?: FrontMatterFormat;
  body?: string;
}

export function createPostTemplate(options: NewPostTemplateOptions): string {
  const fm: HugoFrontMatter = {
    title: options.title,
    date: formatHugoDate(options.date ?? new Date(), options.timeZone ?? 'Asia/Shanghai'),
    draft: options.draft ?? true
  };

  if (options.slug && options.slug.trim()) {
    fm.slug = options.slug.trim();
  }
  if (options.tags && options.tags.length > 0) {
    fm.tags = options.tags;
  } else {
    fm.tags = [];
  }
  if (options.categories && options.categories.length > 0) {
    fm.categories = options.categories;
  } else {
    fm.categories = [];
  }
  if (options.summary && options.summary.trim()) {
    fm.summary = options.summary.trim();
  }

  if (options.preset === 'papermod') {
    fm.ShowToc = true;
    fm.TocOpen = false;
  }

  return serializeMarkdownDocument(fm, options.body ?? '', {
    format: options.format ?? 'yaml'
  });
}
