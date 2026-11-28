import { describe, it, expect } from 'vitest';
import {
  parseMarkdownDocument,
  serializeMarkdownDocument,
  formatHugoDate,
  createPostTemplate
} from '../src/frontmatter.js';
import { lintHugoMarkdown, fixHugoMarkdown } from '../src/linter.js';

describe('frontmatter: YAML and TOML support', () => {
  it('parses and preserves unknown theme fields in YAML front matter', () => {
    const raw = `---
title: "测试文章"
date: 2026-11-05T21:00:00+08:00
draft: false
tags: ["随笔"]
customThemeFlag: 42
---

正文第一段。
`;
    const parsed = parseMarkdownDocument(raw);
    expect(parsed.hasFrontMatter).toBe(true);
    expect(parsed.format).toBe('yaml');
    expect(parsed.frontMatter.title).toBe('测试文章');
    expect(parsed.frontMatter.customThemeFlag).toBe(42);
    expect(parsed.body.trim()).toBe('正文第一段。');

    const rebuilt = serializeMarkdownDocument(parsed.frontMatter, parsed.body);
    const reparsed = parseMarkdownDocument(rebuilt);
    expect(reparsed.frontMatter.customThemeFlag).toBe(42);
    expect(reparsed.frontMatter.tags).toEqual(['随笔']);
  });

  it('parses TOML (+++) front matter cleanly', () => {
    const raw = `+++
title = "TOML Post"
date = "2026-11-05T10:00:00Z"
draft = true
tags = ["hugo", "toml"]
+++

Hello from TOML.
`;
    const parsed = parseMarkdownDocument(raw);
    expect(parsed.format).toBe('toml');
    expect(parsed.frontMatter.title).toBe('TOML Post');
    expect(parsed.frontMatter.draft).toBe(true);
    expect(parsed.frontMatter.tags).toEqual(['hugo', 'toml']);
  });

  it('formats RFC3339 dates with offset and generates templates for presets', () => {
    const d = new Date('2026-11-28T05:30:00Z');
    expect(formatHugoDate(d, '+08:00')).toBe('2026-11-28T13:30:00+08:00');
    expect(formatHugoDate(d, 'Asia/Shanghai')).toBe('2026-11-28T13:30:00+08:00');
    expect(formatHugoDate(d, 'UTC')).toBe('2026-11-28T05:30:00Z');

    const tpl = createPostTemplate({
      title: '新笔记',
      date: d,
      timeZone: '+08:00',
      preset: 'papermod',
      tags: ['技术'],
      categories: ['笔记']
    });
    const parsed = parseMarkdownDocument(tpl);
    expect(parsed.frontMatter.title).toBe('新笔记');
    expect(parsed.frontMatter.ShowToc).toBe(true);
    expect(parsed.frontMatter.date).toBe('2026-11-28T13:30:00+08:00');
  });
});

describe('linter & auto-fixer', () => {
  it('detects Obsidian-only syntax, ignores fenced code blocks, and fixes idempotently', () => {
    const raw = `---
title: "混合语法测试"
date: 2026-11-28T10:00:00+08:00
draft: false
---

这里有一个 ![[cover.png|600]] 嵌入和 [[另一篇笔记|别名]] 双链。

%%这是一段隐藏注释%%

> [!note] 提示标题
> 引用内容

\`\`\`markdown
这里在代码块里：![[not-flagged.png]] 和 [[ignored]] 和 <div>ok</div>
\`\`\`

行内原生 HTML：<div class="box">hi</div>
`;

    const lint1 = lintHugoMarkdown(raw, {
      vaultPath: 'content/posts/2026-11-28-test/index.md',
      goldmarkUnsafe: false,
      existingFiles: new Set(['content/posts/2026-11-28-test/cover.png'])
    });

    const ruleIds = lint1.issues.map((i) => i.ruleId);
    expect(ruleIds).toContain('obsidian-embed');
    expect(ruleIds).toContain('obsidian-wikilink');
    expect(ruleIds).toContain('obsidian-comment');
    expect(ruleIds).toContain('obsidian-callout');
    expect(ruleIds).toContain('goldmark-raw-html');
    // Code block contents must NOT be flagged
    expect(lint1.issues.filter((i) => i.detail?.includes('not-flagged'))).toHaveLength(0);

    const fixed1 = fixHugoMarkdown(raw, {
      vaultPath: 'content/posts/2026-11-28-test/index.md',
      goldmarkUnsafe: false,
      existingFiles: new Set(['content/posts/2026-11-28-test/cover.png'])
    });

    expect(fixed1.content).toContain('![](cover.png)');
    expect(fixed1.content).toContain('别名');
    expect(fixed1.content).not.toContain('%%这是一段隐藏注释%%');
    expect(fixed1.content).toContain('> **Note:** 提示标题');
    // Code block preserved intact!
    expect(fixed1.content).toContain('![[not-flagged.png]]');

    // Idempotency check
    const fixed2 = fixHugoMarkdown(fixed1.content, {
      vaultPath: 'content/posts/2026-11-28-test/index.md',
      goldmarkUnsafe: false,
      existingFiles: new Set(['content/posts/2026-11-28-test/cover.png'])
    });
    expect(fixed2.content).toBe(fixed1.content);
    expect(fixed2.appliedFixes).toHaveLength(0);
  });

  it('respects goldmarkUnsafe=true and does not warn on raw HTML', () => {
    const raw = `---\ntitle: "HTML"\ndate: 2026-11-28T10:00:00+08:00\n---\n\n<div>Allowed</div>\n`;
    const res = lintHugoMarkdown(raw, { goldmarkUnsafe: true });
    expect(res.issues.filter((i) => i.ruleId === 'goldmark-raw-html')).toHaveLength(0);
  });
});
