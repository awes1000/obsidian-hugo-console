import { describe, it, expect } from 'vitest';
import {
  buildSiteProfile,
  patchHugoConfig,
  patchYamlConfig,
  validateHugoConfig
} from '../src/siteConfig.js';
import { resolvePermalink, buildDefaultSlug, isValidSlug } from '../src/slug.js';

describe('siteConfig: universal Hugo config parsing', () => {
  it('parses YAML site config (PaperMod / dklol style)', () => {
    const yaml = `
baseURL: "https://example.com/"
title: "My Blog"
theme: "PaperMod"
defaultContentLanguage: "zh-cn"
timeZone: "Asia/Shanghai"
permalinks:
  posts: "/posts/:slugorcontentbasename/"
markup:
  goldmark:
    renderer:
      unsafe: false
params:
  mainSections: ["posts"]
  ShowToc: true
menu:
  main:
    - identifier: "posts"
      name: "文章"
      url: "/posts/"
      weight: 10
`;
    const profile = buildSiteProfile([{ path: 'config/hugo.yaml', content: yaml }], ['posts', 'notes']);
    expect(profile.baseURL).toBe('https://example.com/');
    expect(profile.title).toBe('My Blog');
    expect(profile.theme).toBe('PaperMod');
    expect(profile.timeZone).toBe('Asia/Shanghai');
    expect(profile.configPath).toBe('config/hugo.yaml');
    expect(profile.configFormat).toBe('yaml');
    expect(profile.mainSections).toEqual(['posts']);
    expect(profile.sections).toEqual(['posts', 'notes']);
    expect(profile.permalinks.posts).toBe('/posts/:slugorcontentbasename/');
    expect(profile.goldmarkUnsafe).toBe(false);
    expect(profile.menu.main).toHaveLength(1);
  });

  it('parses multi-file TOML config/_default/* directory (LoveIt/Blowfish/Stack style)', () => {
    const hugoToml = `
baseURL = "https://tech.example.org/"
title = "Tech Notes"
theme = ["Blowfish"]
languageCode = "en-us"
timeZone = "UTC"

[permalinks]
  blog = "/:year/:month/:slug/"
`;
    const paramsToml = `
mainSections = ["blog", "til"]
colorScheme = "ocean"
`;
    const markupToml = `
[goldmark.renderer]
  unsafe = true
`;
    const profile = buildSiteProfile([
      { path: 'config/_default/hugo.toml', content: hugoToml },
      { path: 'config/_default/params.toml', content: paramsToml },
      { path: 'config/_default/markup.toml', content: markupToml }
    ]);

    expect(profile.baseURL).toBe('https://tech.example.org/');
    expect(profile.configPath).toBe('config/_default/hugo.toml');
    expect(profile.configFormat).toBe('toml');
    expect(profile.mainSections).toEqual(['blog', 'til']);
    expect(profile.goldmarkUnsafe).toBe(true);
    expect(profile.permalinks.blog).toBe('/:year/:month/:slug/');
  });

  it('validates invalid config syntax and losslessly patches YAML preserving comments', () => {
    expect(validateHugoConfig('title: [unclosed', 'yaml').valid).toBe(false);
    expect(validateHugoConfig('title = "ok"', 'toml').valid).toBe(true);

    const original = `# Site comment\ntitle: "Old"\nparams:\n  description: "old desc"\n`;
    const patched = patchYamlConfig(original, [
      { path: ['title'], value: 'New Title' },
      { path: ['params', 'description'], value: 'new desc' }
    ]);
    expect(patched).toContain('# Site comment');
    expect(patched).toContain('New Title');
    expect(patched).toContain('new desc');

    // TOML and JSON patching
    const tomlPatched = patchHugoConfig('title = "Old"\n[params]\ndescription = "a"\n', 'toml', [
      { path: ['title'], value: 'Updated TOML' },
      { path: ['params', 'ShowToc'], value: true }
    ]);
    expect(tomlPatched).toContain('Updated TOML');
    expect(tomlPatched).toContain('ShowToc = true');

    const jsonPatched = patchHugoConfig('{"title":"Old"}', 'json', [
      { path: ['title'], value: 'Updated JSON' },
      { path: ['markup', 'goldmark', 'renderer', 'unsafe'], value: true }
    ]);
    expect(JSON.parse(jsonPatched)).toEqual({
      title: 'Updated JSON',
      markup: { goldmark: { renderer: { unsafe: true } } }
    });
  });
});

describe('slug and permalinks', () => {
  it('resolves Hugo permalink tokens accurately for bundles and flat posts', () => {
    const siteProfile = {
      baseURL: 'https://example.com/',
      permalinks: {
        posts: '/posts/:slugorcontentbasename/',
        blog: '/:year/:month/:slug/'
      }
    };

    expect(
      resolvePermalink({
        vaultPath: 'content/posts/2026-10-24-keyboard/index.md',
        frontMatter: { title: '换了个键盘', date: '2026-10-24T22:40:00+08:00' },
        siteProfile
      })
    ).toEqual({
      relativePath: '/posts/2026-10-24-keyboard/',
      absoluteUrl: 'https://example.com/posts/2026-10-24-keyboard/'
    });

    expect(
      resolvePermalink({
        vaultPath: 'content/blog/hello.md',
        frontMatter: { title: 'Hello World', slug: 'custom-hello', date: '2026-05-03T10:00:00Z' },
        siteProfile
      })
    ).toEqual({
      relativePath: '/2026/05/custom-hello/',
      absoluteUrl: 'https://example.com/2026/05/custom-hello/'
    });

    expect(
      resolvePermalink({
        vaultPath: 'content/about.md',
        frontMatter: { title: '关于' },
        siteProfile
      })
    ).toEqual({
      relativePath: '/about/',
      absoluteUrl: 'https://example.com/about/'
    });
  });

  it('generates valid slugs', () => {
    const s = buildDefaultSlug('Hello Hugo World!', { date: new Date(2026, 10, 5) });
    expect(s).toBe('2026-11-05-hello-hugo-world');
    expect(isValidSlug(s)).toBe(true);
    expect(isValidSlug('Invalid Slug')).toBe(false);
  });
});
