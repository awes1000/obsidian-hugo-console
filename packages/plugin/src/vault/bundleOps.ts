import { TFile, type App } from 'obsidian';
import {
  EDITABLE_ROOT_DIRS,
  createPostTemplate,
  isValidSlug,
  parseMarkdownDocument,
  serializeMarkdownDocument,
  type FrontMatterPreset
} from '@hugo-console/shared';
import type { HugoApiClient } from '../api/client.js';
import type { HugoSyncEngine } from '../sync/engine.js';
import type { IndexedPost } from './indexer.js';

export interface CreatePostParams {
  title: string;
  section: string;
  slug: string;
  usePageBundle: boolean;
  draft: boolean;
  tags: string[];
  categories: string[];
  summary?: string;
  timeZone: string;
  preset: FrontMatterPreset;
}

export async function ensureDir(app: App, dirPath: string): Promise<void> {
  const parts = dirPath.split('/').filter(Boolean);
  let cur = '';
  for (const part of parts) {
    cur = cur ? `${cur}/${part}` : part;
    if (!(await app.vault.adapter.exists(cur))) {
      await app.vault.adapter.mkdir(cur);
    }
  }
}

export async function ensureAllEditableFolders(app: App): Promise<void> {
  for (const dir of EDITABLE_ROOT_DIRS) {
    await ensureDir(app, dir);
  }
}

export async function createHugoPost(app: App, params: CreatePostParams): Promise<TFile> {
  const cleanSection = params.section.trim() || 'posts';
  const cleanSlug = params.slug.trim();
  if (!cleanSlug) throw new Error('Slug 不能为空');

  const targetPath = params.usePageBundle
    ? `content/${cleanSection}/${cleanSlug}/index.md`
    : `content/${cleanSection}/${cleanSlug}.md`;

  if (await app.vault.adapter.exists(targetPath)) {
    throw new Error(`文章已存在：${targetPath}`);
  }

  const parentDir = targetPath.split('/').slice(0, -1).join('/');
  await ensureDir(app, parentDir);

  const content = createPostTemplate({
    title: params.title.trim() || cleanSlug,
    draft: params.draft,
    tags: params.tags,
    categories: params.categories,
    summary: params.summary,
    timeZone: params.timeZone,
    preset: params.preset
  });

  const file = await app.vault.create(targetPath, content);
  return file;
}

export async function togglePostDraft(app: App, vaultPath: string): Promise<boolean> {
  const raw = await app.vault.adapter.read(vaultPath);
  const parsed = parseMarkdownDocument(raw);
  if (parsed.parseError) {
    throw new Error(`Front Matter 解析失败，无法切换草稿：${parsed.parseError}`);
  }
  const nextDraft = !(parsed.frontMatter.draft === true);
  const updated = serializeMarkdownDocument(
    { ...parsed.frontMatter, draft: nextDraft },
    parsed.body,
    { format: parsed.format, lineEnding: parsed.lineEnding }
  );
  await app.vault.adapter.write(vaultPath, updated);
  return nextDraft;
}

export async function convertFlatPostToBundle(app: App, post: IndexedPost): Promise<string> {
  if (post.isBundle) {
    throw new Error('该文章已经是 Page Bundle 结构');
  }
  const raw = await app.vault.adapter.read(post.path);
  const newDir = `content/${post.section}/${post.slugBase}`;
  const newPath = `${newDir}/index.md`;

  if (await app.vault.adapter.exists(newPath)) {
    throw new Error(`目标 Bundle 已存在：${newPath}`);
  }

  await ensureDir(app, newDir);
  await app.vault.adapter.write(newPath, raw);

  const oldAbstract = app.vault.getAbstractFileByPath(post.path);
  if (oldAbstract) {
    await app.vault.trash(oldAbstract, false);
  } else {
    await app.vault.adapter.remove(post.path);
  }
  return newPath;
}

export async function renamePostSlug(
  app: App,
  post: IndexedPost,
  newSlug: string,
  options?: { client?: HugoApiClient; syncEngine?: HugoSyncEngine; syncRemote?: boolean }
): Promise<string> {
  const clean = newSlug.trim();
  if (!isValidSlug(clean)) {
    throw new Error('Slug 仅允许小写字母、数字与连字符（如 2026-11-28-my-post）');
  }

  if (post.isBundle && post.bundleDir) {
    const newDir = `content/${post.section}/${clean}`;
    if (await app.vault.adapter.exists(newDir)) {
      throw new Error(`目标目录已存在：${newDir}`);
    }

    const folderObj = app.vault.getAbstractFileByPath(post.bundleDir);
    if (folderObj) {
      await app.fileManager.renameFile(folderObj, newDir);
    } else {
      await app.vault.adapter.rename(post.bundleDir, newDir);
    }

    if (options?.syncRemote && options.client) {
      try {
        const res = await options.client.movePath({
          from: post.bundleDir,
          to: newDir,
          isDirectory: true
        });
        if (options.syncEngine) {
          const baseline = await options.syncEngine.loadBaseline();
          const updates: Record<string, null | (typeof baseline)[string]> = {};
          for (const item of res.moved) {
            if (baseline[item.from]) {
              updates[item.to] = baseline[item.from];
              updates[item.from] = null;
            }
          }
          await options.syncEngine.updateBaselineEntries(updates);
        }
      } catch {
        // Remote folder might not exist yet if post was never pushed; sync engine will push it later
      }
    }

    return `${newDir}/index.md`;
  }

  // Flat post rename
  const newPath = `content/${post.section}/${clean}.md`;
  if (await app.vault.adapter.exists(newPath)) {
    throw new Error(`目标文件已存在：${newPath}`);
  }
  const fileObj = app.vault.getAbstractFileByPath(post.path);
  if (fileObj) {
    await app.fileManager.renameFile(fileObj, newPath);
  } else {
    await app.vault.adapter.rename(post.path, newPath);
  }

  if (options?.syncRemote && options.client) {
    try {
      await options.client.movePath({ from: post.path, to: newPath, isDirectory: false });
      if (options.syncEngine) {
        const baseline = await options.syncEngine.loadBaseline();
        if (baseline[post.path]) {
          await options.syncEngine.updateBaselineEntries({
            [newPath]: baseline[post.path],
            [post.path]: null
          });
        }
      }
    } catch {
      // ignore if not yet on server
    }
  }

  return newPath;
}

export async function deletePostSafely(app: App, post: IndexedPost): Promise<void> {
  if (post.isBundle && post.bundleDir) {
    const dirObj = app.vault.getAbstractFileByPath(post.bundleDir);
    if (dirObj) {
      await app.vault.trash(dirObj, false);
      return;
    }
  }
  const fileObj = app.vault.getAbstractFileByPath(post.path);
  if (fileObj) {
    await app.vault.trash(fileObj, false);
  } else if (await app.vault.adapter.exists(post.path)) {
    await app.vault.adapter.remove(post.path);
  }
}
