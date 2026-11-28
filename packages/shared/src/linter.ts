import type { FixResult, LintIssue, LintOptions, LintResult } from './types.js';
import {
  formatHugoDate,
  parseMarkdownDocument,
  serializeMarkdownDocument
} from './frontmatter.js';
import { extractContentMeta } from './paths.js';
import { isValidSlug } from './slug.js';

const RFC3339_WITH_TZ_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const SIMPLE_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const WIKILINK_RE = /(?<!!)\[\[([^\]|#]+)(?:#([^\]|]+))?(?:\|([^\]]+))?\]\]/g;
const EMBED_RE = /!\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|([^\]]+))?\]\]/g;
const CALLOUT_RE = /^(\s*>\s*)\[!([a-zA-Z0-9_-]+)\][+-]?(?:\s+(.*))?$/;
const COMMENT_INLINE_RE = /%%[\s\S]*?%%/g;
const MD_IMAGE_RE = /!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
const RAW_HTML_TAG_RE = /<(?:\/)?([a-zA-Z][a-zA-Z0-9-]*)(?:\s[^>]*)?\/?>/;

interface LineSpan {
  lineNumber: number;
  text: string;
  inCodeFence: boolean;
}

function splitLinesWithFenceState(body: string, startLine: number): LineSpan[] {
  const lines = body.split(/\r?\n/);
  const spans: LineSpan[] = [];
  let fenceMarker: string | null = null;

  for (let i = 0; i < lines.length; i++) {
    const text = lines[i];
    const trimmed = text.trimStart();
    const fenceMatch = trimmed.match(/^(`{3,}|~{3,})/);

    if (fenceMatch) {
      const marker = fenceMatch[1][0];
      if (!fenceMarker) {
        fenceMarker = marker;
        spans.push({ lineNumber: startLine + i, text, inCodeFence: true });
        continue;
      } else if (fenceMarker === marker && trimmed.replace(new RegExp(`^${marker}+`), '').trim() === '') {
        spans.push({ lineNumber: startLine + i, text, inCodeFence: true });
        fenceMarker = null;
        continue;
      }
    }

    spans.push({
      lineNumber: startLine + i,
      text,
      inCodeFence: fenceMarker !== null
    });
  }
  return spans;
}

/**
 * Strips inline backtick code spans on a single line for non-code pattern matching.
 */
function stripInlineCode(line: string): string {
  return line.replace(/`+[^`]*`+/g, (m) => ' '.repeat(m.length));
}

function isExternalUrl(target: string): boolean {
  return /^(?:https?:|mailto:|tel:|data:|#)/i.test(target);
}

function isUnsafeAssetFilename(name: string): boolean {
  return /[\s\u0080-\uffff]/.test(name);
}

function countFrontMatterLines(raw: string, hasFrontMatter: boolean, rawFrontMatter: string): number {
  if (!hasFrontMatter) return 0;
  // Opening delimiter + content lines + closing delimiter
  const contentLines = rawFrontMatter ? rawFrontMatter.split(/\r?\n/).length : 0;
  const match = raw.match(/^(?:---|\+\+\+)[ \t]*\r?\n(?:[\s\S]*?\r?\n)?(?:---|\+\+\+)[ \t]*(?:\r?\n)?/);
  if (!match) return contentLines + 2;
  return match[0].split(/\r?\n/).length - 1;
}

export function lintHugoMarkdown(raw: string, options: LintOptions = {}): LintResult {
  const issues: LintIssue[] = [];
  const doc = parseMarkdownDocument(raw);
  const meta = options.vaultPath ? extractContentMeta(options.vaultPath) : null;
  const isPost =
    options.isPost ?? (meta ? meta.kind === 'bundle-post' || meta.kind === 'flat-post' : true);

  // 1. Front Matter checks
  if (!doc.hasFrontMatter) {
    issues.push({
      ruleId: 'fm-missing',
      severity: 'error',
      message: '缺少 Hugo Front Matter（YAML --- 或 TOML +++）',
      line: 1,
      fixable: true
    });
  } else if (doc.parseError) {
    issues.push({
      ruleId: 'fm-invalid-syntax',
      severity: 'error',
      message: `Front Matter 语法解析失败：${doc.parseError}`,
      line: 1,
      fixable: false
    });
  } else {
    if (!doc.frontMatter.title || !String(doc.frontMatter.title).trim()) {
      issues.push({
        ruleId: 'fm-missing-title',
        severity: 'error',
        message: 'Front Matter 缺少必填字段 title',
        line: 1,
        fixable: true
      });
    }

    if (isPost) {
      const dateVal = doc.frontMatter.date;
      if (!dateVal || !String(dateVal).trim()) {
        issues.push({
          ruleId: 'fm-missing-date',
          severity: 'error',
          message: '文章 Front Matter 缺少必填字段 date',
          line: 1,
          fixable: true
        });
      } else {
        const s = String(dateVal).trim();
        if (!RFC3339_WITH_TZ_RE.test(s) && !SIMPLE_DATE_RE.test(s)) {
          issues.push({
            ruleId: 'fm-invalid-date',
            severity: 'warning',
            message: `date 格式建议使用带时区的 RFC3339（如 2026-11-28T12:00:00+08:00），当前为：${s}`,
            line: 1,
            fixable: true
          });
        } else if (SIMPLE_DATE_RE.test(s)) {
          issues.push({
            ruleId: 'fm-date-no-timezone',
            severity: 'info',
            message: `date 仅包含日期（${s}），建议补充时间与时区以避免跨时区排序偏差`,
            line: 1,
            fixable: true
          });
        }
      }
    }
  }

  // 2. Structure & Slug checks
  if (meta) {
    if (meta.kind === 'flat-post') {
      issues.push({
        ruleId: 'bundle-flat-post',
        severity: 'info',
        message: '当前文章为扁平 .md 文件，建议转为 Page Bundle（<slug>/index.md）以便同目录管理图片',
        fixable: false
      });
    }
    if ((meta.kind === 'bundle-post' || meta.kind === 'flat-post') && meta.slugBase) {
      if (!isValidSlug(meta.slugBase)) {
        issues.push({
          ruleId: 'slug-invalid',
          severity: 'warning',
          message: `文章路径名 "${meta.slugBase}" 建议仅使用小写字母、数字和连字符`,
          fixable: false
        });
      }
    }
  }

  // 3. Body checks (code-fence aware)
  const bodyStartLine = countFrontMatterLines(raw, doc.hasFrontMatter, doc.rawFrontMatter) + 1;
  const spans = splitLinesWithFenceState(doc.body, bodyStartLine);

  // Detect multiline %% comments outside code fences
  const nonFenceBody = spans.map((s) => (s.inCodeFence ? '' : stripInlineCode(s.text))).join('\n');
  const commentMatches = nonFenceBody.match(COMMENT_INLINE_RE);
  if (commentMatches && commentMatches.length > 0) {
    issues.push({
      ruleId: 'obsidian-comment',
      severity: 'error',
      message: `检测到 ${commentMatches.length} 处 Obsidian 注释（%%...%%），Hugo 不会隐藏它们并将直接展示在公开网页上`,
      fixable: true
    });
  }

  const forbiddenRegexes = (options.forbiddenPatterns ?? [])
    .filter((p) => p.trim().length > 0)
    .map((p) => {
      try {
        return new RegExp(p, 'i');
      } catch {
        return new RegExp(p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      }
    });

  for (const span of spans) {
    if (span.inCodeFence) continue;
    const clean = stripInlineCode(span.text);

    // Obsidian ![[embed]]
    EMBED_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = EMBED_RE.exec(clean)) !== null) {
      issues.push({
        ruleId: 'obsidian-embed',
        severity: 'error',
        message: `检测到 Obsidian 嵌入语法 ![[${m[1]}]]，Hugo 不支持该语法`,
        line: span.lineNumber,
        fixable: true,
        detail: m[0]
      });
    }

    // Obsidian [[wikilink]]
    WIKILINK_RE.lastIndex = 0;
    while ((m = WIKILINK_RE.exec(clean)) !== null) {
      issues.push({
        ruleId: 'obsidian-wikilink',
        severity: 'error',
        message: `检测到 Obsidian 双链 ${m[0]}，Hugo 不支持 Wikilink 语法`,
        line: span.lineNumber,
        fixable: true,
        detail: m[0]
      });
    }

    // Obsidian > [!callout]
    if (CALLOUT_RE.test(clean)) {
      issues.push({
        ruleId: 'obsidian-callout',
        severity: 'warning',
        message: '检测到 Obsidian Callout（> [!type]），标准 Hugo/Goldmark 不会按 Callout 样式渲染',
        line: span.lineNumber,
        fixable: true,
        detail: span.text.trim()
      });
    }

    // Standard Markdown images validation
    MD_IMAGE_RE.lastIndex = 0;
    while ((m = MD_IMAGE_RE.exec(clean)) !== null) {
      const target = m[2];
      if (isExternalUrl(target)) continue;

      const decoded = safeDecodeURI(target);
      if (decoded.startsWith('/')) {
        // Hugo static/ absolute path — check if exists when file index provided
        if (options.existingFiles) {
          const staticCandidate = `static${decoded}`;
          if (!options.existingFiles.has(staticCandidate)) {
            issues.push({
              ruleId: 'image-missing',
              severity: 'warning',
              message: `绝对路径图片 ${target} 在 static/ 目录中未找到`,
              line: span.lineNumber,
              fixable: false
            });
          }
        }
        continue;
      }

      if (decoded.includes('../')) {
        issues.push({
          ruleId: 'image-outside-bundle',
          severity: 'warning',
          message: `图片路径 ${target} 指向当前文章目录之外，建议放入同一 Page Bundle 目录`,
          line: span.lineNumber,
          fixable: false
        });
      }

      const fileName = decoded.split('/').pop() ?? decoded;
      if (isUnsafeAssetFilename(fileName)) {
        issues.push({
          ruleId: 'image-unsafe-filename',
          severity: 'warning',
          message: `图片文件名 "${fileName}" 包含空格或非 ASCII 字符，建议使用小写英文与连字符`,
          line: span.lineNumber,
          fixable: false
        });
      }

      if (options.existingFiles && meta?.bundleDir) {
        const resolved = `${meta.bundleDir}/${decoded.replace(/^\.\//, '')}`;
        if (!options.existingFiles.has(resolved)) {
          issues.push({
            ruleId: 'image-missing',
            severity: 'error',
            message: `引用的本地图片不存在：${target}`,
            line: span.lineNumber,
            fixable: false
          });
        }
      }
    }

    // Goldmark raw HTML check when renderer.unsafe === false
    if (options.goldmarkUnsafe === false) {
      const noAutolink = clean.replace(/<https?:\/\/[^>]+>/g, '');
      const htmlMatch = noAutolink.match(RAW_HTML_TAG_RE);
      if (htmlMatch) {
        issues.push({
          ruleId: 'goldmark-raw-html',
          severity: 'warning',
          message: `检测到原生 HTML 标签 <${htmlMatch[1]}>；当前站点 Goldmark unsafe=false 会将其忽略`,
          line: span.lineNumber,
          fixable: false
        });
      }
    }

    // Optional forbidden patterns
    for (const rx of forbiddenRegexes) {
      if (rx.test(clean)) {
        issues.push({
          ruleId: 'forbidden-pattern',
          severity: 'warning',
          message: `正文命中自定义禁用规则：${rx.source}`,
          line: span.lineNumber,
          fixable: false
        });
      }
    }
  }

  return summarizeIssues(issues);
}

/**
 * Auto-fixes all deterministically fixable Hugo compatibility issues.
 * Idempotent: running twice produces identical content.
 */
export function fixHugoMarkdown(raw: string, options: LintOptions = {}): FixResult {
  const doc = parseMarkdownDocument(raw);
  const appliedFixes: string[] = [];
  const meta = options.vaultPath ? extractContentMeta(options.vaultPath) : null;
  const isPost =
    options.isPost ?? (meta ? meta.kind === 'bundle-post' || meta.kind === 'flat-post' : true);

  let fm = { ...doc.frontMatter };
  let fmChanged = false;

  if (!doc.hasFrontMatter) {
    fmChanged = true;
    appliedFixes.push('补充 Hugo YAML Front Matter');
  }

  if (!doc.parseError) {
    if (!fm.title || !String(fm.title).trim()) {
      const headingMatch = doc.body.match(/^#\s+(.+)$/m);
      fm.title = headingMatch?.[1]?.trim() || meta?.slugBase || '未命名文章';
      fmChanged = true;
      appliedFixes.push(`补全标题 title: "${fm.title}"`);
    }

    if (isPost) {
      const dateStr = fm.date ? String(fm.date).trim() : '';
      if (!dateStr) {
        fm.date = formatHugoDate(new Date(), options.timeZone ?? 'Asia/Shanghai');
        fmChanged = true;
        appliedFixes.push('补全带时区 RFC3339 date');
      } else if (SIMPLE_DATE_RE.test(dateStr)) {
        const parsed = new Date(`${dateStr}T00:00:00Z`);
        fm.date = formatHugoDate(parsed, options.timeZone ?? 'Asia/Shanghai');
        fmChanged = true;
        appliedFixes.push('为 date 补充时间与时区');
      } else if (!RFC3339_WITH_TZ_RE.test(dateStr)) {
        const parsed = new Date(dateStr);
        if (!Number.isNaN(parsed.getTime())) {
          fm.date = formatHugoDate(parsed, options.timeZone ?? 'Asia/Shanghai');
          fmChanged = true;
          appliedFixes.push('规范化 date 为 RFC3339 格式');
        }
      }
    }
  }

  // Transform body outside code fences
  const lines = doc.body.split(/\r?\n/);
  let fenceMarker: string | null = null;
  let embedFixes = 0;
  let wikilinkFixes = 0;
  let calloutFixes = 0;
  let commentFixes = 0;

  // Track multiline %% comments outside fences
  let inCommentBlock = false;
  const transformedLines: string[] = [];

  for (const originalLine of lines) {
    const trimmed = originalLine.trimStart();
    const fenceMatch = trimmed.match(/^(`{3,}|~{3,})/);
    if (fenceMatch) {
      const marker = fenceMatch[1][0];
      if (!fenceMarker) {
        fenceMarker = marker;
        transformedLines.push(originalLine);
        continue;
      } else if (fenceMarker === marker && trimmed.replace(new RegExp(`^${marker}+`), '').trim() === '') {
        fenceMarker = null;
        transformedLines.push(originalLine);
        continue;
      }
    }

    if (fenceMarker) {
      transformedLines.push(originalLine);
      continue;
    }

    let line = originalLine;

    // Handle %%...%% comments (inline or multi-line)
    if (inCommentBlock) {
      const endIdx = line.indexOf('%%');
      if (endIdx !== -1) {
        line = line.slice(endIdx + 2);
        inCommentBlock = false;
        commentFixes++;
      } else {
        continue;
      }
    }
    if (line.includes('%%')) {
      line = transformOutsideInlineCode(line, (segment) => {
        let s = segment.replace(/%%.*?%%/g, () => {
          commentFixes++;
          return '';
        });
        const openIdx = s.indexOf('%%');
        if (openIdx !== -1) {
          inCommentBlock = true;
          s = s.slice(0, openIdx);
        }
        return s;
      });
    }

    // Transform ![[embed]] -> ![alt](target)
    line = transformOutsideInlineCode(line, (segment) =>
      segment.replace(EMBED_RE, (_full, target: string, alias?: string) => {
        embedFixes++;
        const cleanTarget = target.trim();
        const isDimensionOnly = alias ? /^\d+(?:x\d+)?$/.test(alias.trim()) : false;
        const alt = alias && !isDimensionOnly ? alias.trim() : '';
        return `![${alt}](${cleanTarget})`;
      })
    );

    // Transform [[wikilink]] -> plain label or markdown relative link
    line = transformOutsideInlineCode(line, (segment) =>
      segment.replace(WIKILINK_RE, (_full, target: string, heading?: string, alias?: string) => {
        wikilinkFixes++;
        const label = (alias ?? target).trim();
        const t = target.trim();
        if (t.endsWith('.md') || t.includes('/')) {
          const anchor = heading ? `#${heading.trim().toLowerCase().replace(/\s+/g, '-')}` : '';
          return `[${label}](${t}${anchor})`;
        }
        return label;
      })
    );

    // Transform > [!callout] Title -> > **Type:** Title
    const calloutMatch = line.match(CALLOUT_RE);
    if (calloutMatch) {
      calloutFixes++;
      const prefix = calloutMatch[1];
      const rawType = calloutMatch[2];
      const title = calloutMatch[3]?.trim();
      const label = rawType.charAt(0).toUpperCase() + rawType.slice(1).toLowerCase();
      line = title ? `${prefix}**${label}:** ${title}` : `${prefix}**${label}**`;
    }

    transformedLines.push(line);
  }

  if (embedFixes > 0) appliedFixes.push(`转换 ${embedFixes} 处 Obsidian 嵌入为标准 Markdown 图片`);
  if (wikilinkFixes > 0) appliedFixes.push(`转换 ${wikilinkFixes} 处 Obsidian 双链`);
  if (calloutFixes > 0) appliedFixes.push(`转换 ${calloutFixes} 处 Callout 为标准引用块`);
  if (commentFixes > 0) appliedFixes.push(`移除 ${commentFixes} 处 Obsidian 注释`);

  const newBody = transformedLines.join(doc.lineEnding);
  let output: string;

  if (fmChanged && !doc.parseError) {
    output = serializeMarkdownDocument(fm, newBody, {
      format: doc.format,
      lineEnding: doc.lineEnding
    });
  } else if (appliedFixes.length > 0 && doc.hasFrontMatter) {
    // Keep original front matter untouched when only body changed
    const fmBlockMatch = raw.match(
      /^(?:---|\+\+\+)[ \t]*\r?\n(?:[\s\S]*?\r?\n)?(?:---|\+\+\+)[ \t]*(?:\r?\n)?/
    );
    const fmBlock = fmBlockMatch ? fmBlockMatch[0] : '';
    output = `${fmBlock}${newBody}`;
  } else {
    output = raw;
  }

  const remaining = lintHugoMarkdown(output, options);
  return {
    content: output,
    appliedFixes,
    remaining
  };
}

function transformOutsideInlineCode(line: string, fn: (segment: string) => string): string {
  const parts = line.split(/(`+[^`]*`+)/g);
  return parts
    .map((part, idx) => (idx % 2 === 1 ? part : fn(part)))
    .join('');
}

function safeDecodeURI(s: string): string {
  try {
    return decodeURI(s);
  } catch {
    return s;
  }
}

function summarizeIssues(issues: LintIssue[]): LintResult {
  let errorCount = 0;
  let warningCount = 0;
  let infoCount = 0;
  for (const issue of issues) {
    if (issue.severity === 'error') errorCount++;
    else if (issue.severity === 'warning') warningCount++;
    else infoCount++;
  }
  return { issues, errorCount, warningCount, infoCount };
}
