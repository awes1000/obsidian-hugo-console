import type { App } from 'obsidian';
import {
  EDITABLE_ROOT_DIRS,
  buildSiteProfile,
  classifyVaultPath,
  detectConfigFormat,
  extractContentMeta,
  isEditableVaultPath,
  lintHugoMarkdown,
  normalizeRelativePath,
  parseMarkdownDocument,
  resolvePermalink,
  type HugoFrontMatter,
  type HugoSiteProfile,
  type LintResult,
  type SiteConfigFileInput,
  type VaultCategory
} from '@hugo-console/shared';

export interface IndexedPost {
  path: string;
  section: string;
  isBundle: boolean;
  bundleDir?: string;
  slugBase: string;
  title: string;
  date: string;
  draft: boolean;
  tags: string[];
  categories: string[];
  summary: string;
  permalink: string;
  absoluteUrl: string | null;
  assets: string[];
  lint: LintResult;
  frontMatter: HugoFrontMatter;
}

export interface IndexedPage {
  path: string;
  title: string;
  kind: 'standalone-page' | 'section-index';
  permalink: string;
  absoluteUrl: string | null;
}

export interface VaultIndex {
  siteProfile: HugoSiteProfile;
  posts: IndexedPost[];
  pages: IndexedPage[];
  siteFiles: Record<VaultCategory, string[]>;
  tags: Map<string, number>;
  categories: Map<string, number>;
  orphanAssets: string[];
  allEditablePaths: Set<string>;
}

const IMAGE_EXT_RE = /\.(?:png|jpe?g|gif|webp|avif|svg)$/i;

export class VaultIndexer {
  constructor(private readonly app: App) {}

  async buildIndex(options?: {
    fallbackProfile?: HugoSiteProfile | null;
    baseUrlOverride?: string;
    forbiddenPatterns?: string[];
  }): Promise<VaultIndex> {
    const adapter = this.app.vault.adapter;
    const allPaths: string[] = [];

    const walk = async (dir: string) => {
      if (!(await adapter.exists(dir))) return;
      const listed = await adapter.list(dir);
      for (const f of listed.files) {
        const norm = normalizeRelativePath(f);
        if (norm && isEditableVaultPath(norm)) allPaths.push(norm);
      }
      for (const sub of listed.folders) {
        const normSub = normalizeRelativePath(sub);
        if (normSub) await walk(normSub);
      }
    };

    for (const root of EDITABLE_ROOT_DIRS) {
      await walk(root);
    }

    allPaths.sort();
    const allEditablePaths = new Set(allPaths);

    // Discover sections under content/
    const discoveredSections = new Set<string>();
    for (const p of allPaths) {
      if (p.startsWith('content/')) {
        const segs = p.split('/');
        if (segs.length >= 3 && segs[1] !== 'tags' && segs[1] !== 'categories') {
          discoveredSections.add(segs[1]);
        }
      }
    }

    // Parse local config files if present
    const configInputs: SiteConfigFileInput[] = [];
    for (const p of allPaths) {
      if (p.startsWith('config/') && detectConfigFormat(p)) {
        try {
          const content = await adapter.read(p);
          configInputs.push({ path: p, content });
        } catch {
          // ignore
        }
      }
    }

    let siteProfile: HugoSiteProfile;
    if (configInputs.length > 0) {
      siteProfile = buildSiteProfile(configInputs, Array.from(discoveredSections));
    } else if (options?.fallbackProfile) {
      siteProfile = {
        ...options.fallbackProfile,
        sections: Array.from(
          new Set([...options.fallbackProfile.sections, ...Array.from(discoveredSections)])
        )
      };
    } else {
      siteProfile = buildSiteProfile([], Array.from(discoveredSections));
    }

    if (options?.baseUrlOverride) {
      siteProfile = { ...siteProfile, baseURL: options.baseUrlOverride };
    }

    const siteFiles: Record<VaultCategory, string[]> = {
      posts: [],
      pages: [],
      taxonomies: [],
      config: [],
      assets: [],
      i18n: [],
      layouts: [],
      static: [],
      data: [],
      archetypes: []
    };

    const bundleAssetsMap = new Map<string, string[]>();
    for (const p of allPaths) {
      const cat = classifyVaultPath(p, siteProfile.sections);
      siteFiles[cat].push(p);

      const meta = extractContentMeta(p);
      if (meta.kind === 'bundle-asset' && meta.bundleDir) {
        const arr = bundleAssetsMap.get(meta.bundleDir) ?? [];
        arr.push(p);
        bundleAssetsMap.set(meta.bundleDir, arr);
      }
    }

    const posts: IndexedPost[] = [];
    const pages: IndexedPage[] = [];
    const tags = new Map<string, number>();
    const categories = new Map<string, number>();
    const orphanAssets: string[] = [];

    for (const p of allPaths) {
      if (!p.startsWith('content/')) continue;
      const meta = extractContentMeta(p);
      if (!meta.isMarkdown) continue;

      let raw = '';
      try {
        raw = await adapter.read(p);
      } catch {
        continue;
      }

      const parsed = parseMarkdownDocument(raw);
      const fm = parsed.frontMatter;
      const perm = resolvePermalink({
        vaultPath: p,
        frontMatter: fm,
        siteProfile
      });

      if (meta.kind === 'standalone-page' || meta.kind === 'section-index') {
        pages.push({
          path: p,
          title: String(fm.title ?? meta.slugBase ?? p),
          kind: meta.kind,
          permalink: perm.relativePath,
          absoluteUrl: perm.absoluteUrl
        });
        continue;
      }

      if (meta.kind === 'bundle-post' || meta.kind === 'flat-post') {
        const postTags = Array.isArray(fm.tags) ? fm.tags.map(String) : [];
        const postCats = Array.isArray(fm.categories) ? fm.categories.map(String) : [];
        for (const t of postTags) tags.set(t, (tags.get(t) ?? 0) + 1);
        for (const c of postCats) categories.set(c, (categories.get(c) ?? 0) + 1);

        const assets = meta.bundleDir ? (bundleAssetsMap.get(meta.bundleDir) ?? []) : [];
        const lint = lintHugoMarkdown(raw, {
          vaultPath: p,
          goldmarkUnsafe: siteProfile.goldmarkUnsafe,
          existingFiles: allEditablePaths,
          timeZone: siteProfile.timeZone,
          forbiddenPatterns: options?.forbiddenPatterns,
          isPost: true
        });

        // Detect orphan image assets inside this bundle
        for (const assetPath of assets) {
          if (!IMAGE_EXT_RE.test(assetPath)) continue;
          const fileName = assetPath.split('/').pop() ?? '';
          const encoded = encodeURI(fileName);
          const referenced =
            raw.includes(fileName) ||
            raw.includes(encoded) ||
            String(fm.cover?.image ?? '').includes(fileName);
          if (!referenced) {
            orphanAssets.push(assetPath);
          }
        }

        posts.push({
          path: p,
          section: meta.section ?? 'posts',
          isBundle: meta.kind === 'bundle-post',
          bundleDir: meta.bundleDir,
          slugBase: meta.slugBase ?? 'untitled',
          title: String(fm.title ?? meta.slugBase ?? '未命名文章'),
          date: String(fm.date ?? ''),
          draft: Boolean(fm.draft === true),
          tags: postTags,
          categories: postCats,
          summary: String(fm.summary ?? fm.description ?? ''),
          permalink: perm.relativePath,
          absoluteUrl: perm.absoluteUrl,
          assets,
          lint,
          frontMatter: fm
        });
      }
    }

    // Sort posts newest-first
    posts.sort((a, b) => (b.date || '').localeCompare(a.date || '') || b.path.localeCompare(a.path));

    return {
      siteProfile,
      posts,
      pages,
      siteFiles,
      tags,
      categories,
      orphanAssets,
      allEditablePaths
    };
  }
}
