import { describe, it, expect } from 'vitest';
import {
  normalizeRelativePath,
  isEditableVaultPath,
  isEditableServerPath,
  vaultPathToServerPath,
  serverPathToVaultPath,
  classifyVaultPath,
  extractContentMeta
} from '../src/paths.js';

describe('paths: normalization and security', () => {
  it('normalizes valid relative paths and rejects traversal / absolute paths', () => {
    expect(normalizeRelativePath('content\\posts\\demo\\index.md')).toBe(
      'content/posts/demo/index.md'
    );
    expect(normalizeRelativePath('./content/about.md')).toBe('content/about.md');
    expect(normalizeRelativePath('../secret.txt')).toBeNull();
    expect(normalizeRelativePath('content/../../etc/passwd')).toBeNull();
    expect(normalizeRelativePath('/etc/passwd')).toBeNull();
    expect(normalizeRelativePath('C:\\Windows\\system32')).toBeNull();
    expect(normalizeRelativePath('content/a\0b.md')).toBeNull();
  });

  it('blocks protected directories and temporary files', () => {
    expect(isEditableVaultPath('themes/PaperMod/theme.toml')).toBe(false);
    expect(isEditableVaultPath('public/index.html')).toBe(false);
    expect(isEditableVaultPath('resources/_gen/a.css')).toBe(false);
    expect(isEditableVaultPath('.obsidian/app.json')).toBe(false);
    expect(isEditableVaultPath('content/.git/HEAD')).toBe(false);
    expect(isEditableVaultPath('content/_remotely-save-metadata-on-remote.json')).toBe(false);
    expect(isEditableServerPath('hugo.yaml')).toBe(true);
    expect(isEditableServerPath('hugo.toml')).toBe(true);
    expect(isEditableServerPath('config.json')).toBe(true);
    expect(isEditableServerPath('README.md')).toBe(false);
  });

  it('maps root Hugo config files cleanly into config/ folder in vault', () => {
    expect(serverPathToVaultPath('hugo.yaml')).toBe('config/hugo.yaml');
    expect(serverPathToVaultPath('hugo.toml')).toBe('config/hugo.toml');
    expect(serverPathToVaultPath('config.yaml')).toBe('config/config.yaml');
    expect(serverPathToVaultPath('config/_default/hugo.toml')).toBe('config/_default/hugo.toml');
    expect(serverPathToVaultPath('data/authors.yaml')).toBe('data/authors.yaml');
    expect(serverPathToVaultPath('archetypes/default.md')).toBe('archetypes/default.md');

    expect(vaultPathToServerPath('config/hugo.yaml')).toBe('hugo.yaml');
    expect(vaultPathToServerPath('config/hugo.toml')).toBe('hugo.toml');
    expect(vaultPathToServerPath('config/_default/params.toml')).toBe('config/_default/params.toml');
    expect(vaultPathToServerPath('content/posts/hello/index.md')).toBe('content/posts/hello/index.md');
    expect(vaultPathToServerPath('assets/css/extended/custom.css')).toBe('assets/css/extended/custom.css');
  });

  it('classifies all 8 Hugo editable categories and extracts content metadata', () => {
    expect(classifyVaultPath('config/hugo.yaml')).toBe('config');
    expect(classifyVaultPath('assets/css/custom.css')).toBe('assets');
    expect(classifyVaultPath('i18n/zh-cn.yaml')).toBe('i18n');
    expect(classifyVaultPath('layouts/404.html')).toBe('layouts');
    expect(classifyVaultPath('static/favicon.ico')).toBe('static');
    expect(classifyVaultPath('data/links.json')).toBe('data');
    expect(classifyVaultPath('archetypes/posts.md')).toBe('archetypes');
    expect(classifyVaultPath('content/about.md')).toBe('pages');
    expect(classifyVaultPath('content/tags/_index.md')).toBe('taxonomies');
    expect(classifyVaultPath('content/posts/2026-11-01-hi/index.md')).toBe('posts');
    expect(classifyVaultPath('content/blog/my-post.md', ['blog'])).toBe('posts');

    expect(extractContentMeta('content/posts/2026-11-01-hi/index.md')).toEqual({
      kind: 'bundle-post',
      section: 'posts',
      bundleDir: 'content/posts/2026-11-01-hi',
      slugBase: '2026-11-01-hi',
      isMarkdown: true
    });
    expect(extractContentMeta('content/posts/2026-11-01-hi/cover.png')).toEqual({
      kind: 'bundle-asset',
      section: 'posts',
      bundleDir: 'content/posts/2026-11-01-hi',
      slugBase: '2026-11-01-hi',
      isMarkdown: false
    });
    expect(extractContentMeta('content/blog/flat-note.md')).toEqual({
      kind: 'flat-post',
      section: 'blog',
      slugBase: 'flat-note',
      isMarkdown: true
    });
    expect(extractContentMeta('content/about.md')).toEqual({
      kind: 'standalone-page',
      slugBase: 'about',
      isMarkdown: true
    });
  });
});
