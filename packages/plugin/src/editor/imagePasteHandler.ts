import { Editor, MarkdownView, Notice, type App } from 'obsidian';
import { extractContentMeta } from '@hugo-console/shared';
import { ensureDir } from '../vault/bundleOps.js';

const MIME_TO_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/avif': 'avif',
  'image/svg+xml': 'svg'
};

function sanitizeImageFilename(originalName: string, mimeType: string): string {
  const extFromMime = MIME_TO_EXT[mimeType] || '';
  const extMatch = originalName.match(/\.([a-zA-Z0-9]+)$/);
  const ext = (extMatch?.[1] || extFromMime || 'png').toLowerCase();

  const stem = originalName
    .replace(/\.[^.]+$/, '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp =
    `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-` +
    `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;

  // Use clean timestamped ASCII name if original name was generic (image.png) or non-ASCII
  if (!stem || stem === 'image' || stem === 'pasted-image' || stem === 'screenshot') {
    return `img-${stamp}.${ext}`;
  }
  return `${stem}-${stamp.slice(-6)}.${ext}`;
}

async function saveImagesIntoHugoDir(
  app: App,
  editor: Editor,
  view: MarkdownView,
  files: File[]
): Promise<boolean> {
  const activeFile = view.file;
  if (!activeFile) return false;

  const meta = extractContentMeta(activeFile.path);
  if (meta.kind !== 'bundle-post' && meta.kind !== 'standalone-page' && meta.kind !== 'section-index') {
    // Only auto-organize images inside Hugo content bundles/pages
    if (!activeFile.path.startsWith('content/')) return false;
  }

  const imageFiles = files.filter((f) => f.type.startsWith('image/'));
  if (imageFiles.length === 0) return false;

  const targetDir = activeFile.parent?.path || 'content';
  await ensureDir(app, targetDir);

  const inserted: string[] = [];
  for (const img of imageFiles) {
    let fileName = sanitizeImageFilename(img.name || 'image.png', img.type);
    let destPath = `${targetDir}/${fileName}`;
    let counter = 1;
    while (await app.vault.adapter.exists(destPath)) {
      const dot = fileName.lastIndexOf('.');
      fileName = `${fileName.slice(0, dot)}-${counter}${fileName.slice(dot)}`;
      destPath = `${targetDir}/${fileName}`;
      counter++;
    }

    const buf = await img.arrayBuffer();
    await app.vault.adapter.writeBinary(destPath, buf);
    inserted.push(`![](${fileName})`);
  }

  editor.replaceSelection(inserted.join('\n'));
  new Notice(`已保存 ${inserted.length} 张图片到 ${targetDir}/（标准 Hugo Markdown 链接）`);
  return true;
}

export async function handleHugoEditorPaste(
  app: App,
  evt: ClipboardEvent,
  editor: Editor,
  view: MarkdownView
): Promise<void> {
  const files = Array.from(evt.clipboardData?.files ?? []).filter((f) =>
    f.type.startsWith('image/')
  );
  if (files.length === 0) return;

  evt.preventDefault();
  try {
    await saveImagesIntoHugoDir(app, editor, view, files);
  } catch (err) {
    new Notice(`保存粘贴图片失败：${err instanceof Error ? err.message : String(err)}`);
  }
}

export async function handleHugoEditorDrop(
  app: App,
  evt: DragEvent,
  editor: Editor,
  view: MarkdownView
): Promise<void> {
  const files = Array.from(evt.dataTransfer?.files ?? []).filter((f) =>
    f.type.startsWith('image/')
  );
  if (files.length === 0) return;

  evt.preventDefault();
  try {
    await saveImagesIntoHugoDir(app, editor, view, files);
  } catch (err) {
    new Notice(`保存拖入图片失败：${err instanceof Error ? err.message : String(err)}`);
  }
}
