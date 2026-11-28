import { describe, expect, it } from 'vitest';
import { isEditableVaultPath } from '@hugo-console/shared';
import type { IndexedPost } from '../src/vault/indexer.js';
import { LocalTrashStore, type TrashStorageAdapter } from '../src/vault/trashStore.js';

class MemoryAdapter implements TrashStorageAdapter {
  files = new Map<string, Uint8Array>();
  dirs = new Set<string>();

  async exists(p: string): Promise<boolean> {
    return this.files.has(p) || this.dirs.has(p);
  }

  async mkdir(p: string): Promise<void> {
    this.dirs.add(p);
  }

  async read(p: string): Promise<string> {
    const data = this.files.get(p);
    if (!data) throw new Error(`ENOENT ${p}`);
    return new TextDecoder().decode(data);
  }

  async readBinary(p: string): Promise<ArrayBuffer> {
    const data = this.files.get(p);
    if (!data) throw new Error(`ENOENT ${p}`);
    return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
  }

  async write(p: string, data: string): Promise<void> {
    this.files.set(p, new TextEncoder().encode(data));
  }

  async writeBinary(p: string, data: ArrayBuffer): Promise<void> {
    this.files.set(p, new Uint8Array(data));
  }

  async remove(p: string): Promise<void> {
    this.files.delete(p);
  }

  async rmdir(p: string, recursive: boolean): Promise<void> {
    this.dirs.delete(p);
    if (recursive) {
      for (const k of Array.from(this.files.keys())) {
        if (k === p || k.startsWith(`${p}/`)) this.files.delete(k);
      }
      for (const d of Array.from(this.dirs.values())) {
        if (d === p || d.startsWith(`${p}/`)) this.dirs.delete(d);
      }
    }
  }
}

function makeBundlePost(): IndexedPost {
  return {
    path: 'content/posts/2026-11-28-demo/index.md',
    section: 'posts',
    isBundle: true,
    bundleDir: 'content/posts/2026-11-28-demo',
    slugBase: '2026-11-28-demo',
    title: '演示文章',
    date: '2026-11-28T10:00:00+08:00',
    draft: false,
    tags: ['随笔'],
    categories: ['笔记'],
    summary: '',
    permalink: '/posts/2026-11-28-demo/',
    absoluteUrl: 'https://example.com/posts/2026-11-28-demo/',
    assets: ['content/posts/2026-11-28-demo/cover.png'],
    lint: { issues: [], errorCount: 0, warningCount: 0, infoCount: 0 },
    frontMatter: { title: '演示文章' }
  };
}

describe('LocalTrashStore (local-only, never synced)', () => {
  it('moves bundle post to local trash outside syncable paths, restores cleanly, and permanently deletes', async () => {
    const adapter = new MemoryAdapter();
    const post = makeBundlePost();
    await adapter.mkdir('content/posts/2026-11-28-demo');
    await adapter.write(post.path, '---\ntitle: 演示文章\n---\n正文内容');
    await adapter.writeBinary(post.assets[0], new Uint8Array([1, 2, 3, 4]).buffer);

    const store = new LocalTrashStore(adapter, '.obsidian/plugins/hugo-blog-console');

    // 1. Move to trash
    const entry = await store.movePostToTrash(post);
    expect(entry.title).toBe('演示文章');
    expect(entry.files).toHaveLength(2);
    expect(await adapter.exists(post.path)).toBe(false);
    expect(await adapter.exists(post.assets[0])).toBe(false);

    // Verify all trashed files live outside editable/syncable Hugo roots!
    for (const key of adapter.files.keys()) {
      expect(isEditableVaultPath(key)).toBe(false);
    }

    // Preview trashed markdown
    expect(await store.readTrashedMarkdown(entry)).toContain('正文内容');

    // 2. Restore back to content/posts/...
    const restoredPath = await store.restore(entry.id);
    expect(restoredPath).toBe(post.path);
    expect(await adapter.exists(post.path)).toBe(true);
    expect(await adapter.exists(post.assets[0])).toBe(true);
    expect(await store.list()).toHaveLength(0);

    // 3. Move to trash again & permanently delete
    const entry2 = await store.movePostToTrash(post);
    expect(await store.list()).toHaveLength(1);
    await store.permanentlyDelete(entry2.id);
    expect(await store.list()).toHaveLength(0);
    expect(
      await adapter.exists(`.obsidian/plugins/hugo-blog-console/trash/${entry2.id}/index.md`)
    ).toBe(false);
  });

  it('empties all trashed items completely', async () => {
    const adapter = new MemoryAdapter();
    const post = makeBundlePost();
    await adapter.mkdir(post.bundleDir!);
    await adapter.write(post.path, 'hello');

    const store = new LocalTrashStore(adapter, '.obsidian/plugins/hugo-blog-console');
    await store.movePostToTrash(post);
    expect(await store.list()).toHaveLength(1);

    const count = await store.emptyTrash();
    expect(count).toBe(1);
    expect(await store.list()).toHaveLength(0);
  });
});
