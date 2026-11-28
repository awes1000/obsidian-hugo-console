import { MarkdownView, Notice, Plugin, TAbstractFile, TFile } from 'obsidian';
import {
  extractContentMeta,
  isEditableVaultPath,
  lintHugoMarkdown,
  parseMarkdownDocument,
  resolvePermalink
} from '@hugo-console/shared';
import { HugoApiClient } from './api/client.js';
import {
  HUGO_CODE_EXTENSIONS,
  HUGO_CODE_VIEW_TYPE,
  HugoCodeFileView
} from './editor/codeFileView.js';
import { FrontMatterModal } from './editor/frontmatterModal.js';
import { handleHugoEditorDrop, handleHugoEditorPaste } from './editor/imagePasteHandler.js';
import { ImportConfigModal } from './editor/importConfigModal.js';
import { LinterModal } from './editor/linterModal.js';
import { NewPostModal } from './editor/newPostModal.js';
import {
  DEFAULT_SETTINGS,
  HugoConsoleSettingTab,
  type HugoConsoleSettings
} from './settings.js';
import { HugoSyncEngine, type SyncExecutionOptions } from './sync/engine.js';
import { convertFlatPostToBundle, togglePostDraft } from './vault/bundleOps.js';
import { VaultIndexer, type VaultIndex } from './vault/indexer.js';
import { LocalTrashStore } from './vault/trashStore.js';
import { HUGO_CONSOLE_VIEW_TYPE, HugoConsoleView } from './views/consoleView.js';

export default class HugoBlogConsolePlugin extends Plugin {
  settings: HugoConsoleSettings = { ...DEFAULT_SETTINGS };
  apiClient!: HugoApiClient;
  syncEngine!: HugoSyncEngine;
  indexer!: VaultIndexer;
  trashStore!: LocalTrashStore;

  private cachedIndex: VaultIndex | null = null;
  private statusBarEl: HTMLElement | null = null;
  private visibilityStyleEl: HTMLStyleElement | null = null;
  private autoSyncTimer: number | null = null;
  private lintTimer: number | null = null;

  async onload(): Promise<void> {
    await this.loadSettings();

    this.apiClient = new HugoApiClient({
      getServerUrl: () => this.settings.serverUrl,
      getApiToken: () => this.settings.apiToken
    });

    const pluginDir = this.manifest.dir || `${this.app.vault.configDir}/plugins/${this.manifest.id}`;
    this.syncEngine = new HugoSyncEngine(this.app, this.apiClient, pluginDir);
    this.indexer = new VaultIndexer(this.app);
    this.trashStore = new LocalTrashStore(this.app.vault.adapter, pluginDir);

    // Register main Hugo Console view
    this.registerView(HUGO_CONSOLE_VIEW_TYPE, (leaf) => new HugoConsoleView(leaf, this));

    // Register built-in code/config file editor for non-Markdown Hugo files
    if (this.settings.registerCodeFileView) {
      this.registerView(HUGO_CODE_VIEW_TYPE, (leaf) => new HugoCodeFileView(leaf));
      this.registerExtensions(HUGO_CODE_EXTENSIONS, HUGO_CODE_VIEW_TYPE);
    }

    // Ribbon icon to open Hugo Console
    this.addRibbonIcon('globe', '打开 Hugo 博客管理控制台', () => {
      void this.activateConsoleView();
    });

    // Status bar Hugo linter indicator
    this.statusBarEl = this.addStatusBarItem();
    this.statusBarEl.addClass('hugo-status-bar');
    this.statusBarEl.addEventListener('click', () => {
      void this.openLinterForActiveFile();
    });

    // Register commands
    this.registerCommands();

    // Settings tab
    this.addSettingTab(new HugoConsoleSettingTab(this.app, this));

    // Editor image paste & drop interception
    this.registerEvent(
      this.app.workspace.on('editor-paste', (evt, editor, info) => {
        if (!this.settings.interceptImagePaste) return;
        if (info instanceof MarkdownView) {
          void handleHugoEditorPaste(this.app, evt, editor, info);
        }
      })
    );

    this.registerEvent(
      this.app.workspace.on('editor-drop', (evt, editor, info) => {
        if (!this.settings.interceptImagePaste) return;
        if (info instanceof MarkdownView) {
          void handleHugoEditorDrop(this.app, evt, editor, info);
        }
      })
    );

    // Live linter status & optional auto-sync on modify/create/delete
    this.registerEvent(
      this.app.workspace.on('active-leaf-change', () => {
        this.scheduleActiveFileLint();
      })
    );

    const onVaultChange = (file: TAbstractFile) => {
      if (!isEditableVaultPath(file.path)) return;
      this.cachedIndex = null;
      this.scheduleActiveFileLint();
      if (this.settings.autoSyncOnSave) {
        this.scheduleAutoSync();
      }
    };

    this.registerEvent(this.app.vault.on('modify', onVaultChange));
    this.registerEvent(this.app.vault.on('create', onVaultChange));
    this.registerEvent(this.app.vault.on('delete', onVaultChange));

    this.app.workspace.onLayoutReady(() => {
      this.scheduleActiveFileLint();
      this.applyNonWritingVisibility();
    });
  }

  onunload(): void {
    if (this.autoSyncTimer !== null) window.clearTimeout(this.autoSyncTimer);
    if (this.lintTimer !== null) window.clearTimeout(this.lintTimer);
    this.visibilityStyleEl?.remove();
    this.visibilityStyleEl = null;
  }

  applyNonWritingVisibility(): void {
    const styleId = 'hugo-console-visibility-style';
    if (!this.visibilityStyleEl) {
      const existing = document.getElementById(styleId);
      if (existing instanceof HTMLStyleElement) {
        this.visibilityStyleEl = existing;
      } else {
        this.visibilityStyleEl = document.createElement('style');
        this.visibilityStyleEl.id = styleId;
        document.head.appendChild(this.visibilityStyleEl);
      }
    }

    if (!this.settings.hideNonWritingFiles) {
      this.visibilityStyleEl.textContent = '';
      return;
    }

    const selectors: string[] = [];
    for (const folder of this.settings.hiddenNonWritingFolders) {
      const safe = folder.replace(/["\\]/g, '');
      if (!safe) continue;
      selectors.push(`.nav-folder:has(> .nav-folder-title[data-path="${safe}"])`);
    }

    if (this.settings.hideAuxiliaryContentPages) {
      selectors.push(
        '.nav-folder:has(> .nav-folder-title[data-path="content/tags"])',
        '.nav-folder:has(> .nav-folder-title[data-path="content/categories"])',
        '.nav-file:has(> .nav-file-title[data-path="content/archives.md"])',
        '.nav-file:has(> .nav-file-title[data-path="content/search.md"])',
        '.nav-file:has(> .nav-file-title[data-path$="/_index.md"])',
        '.nav-file:has(> .nav-file-title[data-path="content/_index.md"])'
      );
    }

    this.visibilityStyleEl.textContent =
      selectors.length > 0 ? `${selectors.join(',\n')} {\n  display: none !important;\n}\n` : '';
  }

  async toggleHideNonWritingFiles(): Promise<void> {
    this.settings.hideNonWritingFiles = !this.settings.hideNonWritingFiles;
    await this.saveSettings();
    this.applyNonWritingVisibility();
    new Notice(
      this.settings.hideNonWritingFiles
        ? '已隐藏与日常写作无关的站点目录（仍可在 Hugo 控制台“站点与配置”中管理）'
        : '已恢复显示全部站点目录'
    );
  }

  async loadSettings(): Promise<void> {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }

  async getVaultIndex(forceRefresh = false): Promise<VaultIndex> {
    if (!forceRefresh && this.cachedIndex) return this.cachedIndex;
    this.cachedIndex = await this.indexer.buildIndex({
      fallbackProfile: this.settings.cachedSiteProfile,
      baseUrlOverride: this.settings.siteBaseUrlOverride || undefined,
      forbiddenPatterns: this.settings.forbiddenPatterns
    });
    return this.cachedIndex;
  }

  async activateConsoleView(): Promise<void> {
    const { workspace } = this.app;
    let leaf = workspace.getLeavesOfType(HUGO_CONSOLE_VIEW_TYPE)[0];
    if (!leaf) {
      const rightLeaf = workspace.getRightLeaf(false);
      if (rightLeaf) {
        await rightLeaf.setViewState({ type: HUGO_CONSOLE_VIEW_TYPE, active: true });
        leaf = rightLeaf;
      }
    }
    if (leaf) {
      workspace.revealLeaf(leaf);
      const view = leaf.view;
      if (view instanceof HugoConsoleView) {
        await view.refreshAndRender();
      }
    }
  }

  async openNewPostModal(): Promise<void> {
    const index = await this.getVaultIndex(true);
    new NewPostModal(this.app, {
      siteProfile: index.siteProfile,
      defaultSection: this.settings.defaultSection || index.siteProfile.mainSections[0] || 'posts',
      defaultPreset: this.settings.frontMatterPreset,
      defaultUseBundle: this.settings.usePageBundle,
      includeDateInSlug: this.settings.includeDateInSlug,
      timeZone: this.settings.timeZone || index.siteProfile.timeZone || 'UTC',
      existingTags: Array.from(index.tags.keys()),
      existingCategories: Array.from(index.categories.keys()),
      onCreated: () => {
        this.cachedIndex = null;
        void this.refreshOpenConsoleViews();
      }
    }).open();
  }

  async openLinterForActiveFile(): Promise<void> {
    const file = this.app.workspace.getActiveFile();
    if (!file || !file.path.startsWith('content/') || !file.path.endsWith('.md')) {
      new Notice('当前打开的不是 Hugo content/ 下的 Markdown 文件');
      return;
    }
    const index = await this.getVaultIndex();
    const meta = extractContentMeta(file.path);
    new LinterModal(
      this.app,
      file.path,
      {
        vaultPath: file.path,
        goldmarkUnsafe: index.siteProfile.goldmarkUnsafe,
        existingFiles: index.allEditablePaths,
        timeZone: this.settings.timeZone || index.siteProfile.timeZone,
        forbiddenPatterns: this.settings.forbiddenPatterns,
        isPost: meta.kind === 'bundle-post' || meta.kind === 'flat-post'
      },
      () => {
        this.cachedIndex = null;
        this.scheduleActiveFileLint();
        void this.refreshOpenConsoleViews();
      }
    ).open();
  }

  async runSync(options: SyncExecutionOptions): Promise<void> {
    try {
      const res = await this.syncEngine.executeSync({
        ...options,
        onProgress: (msg) => {
          this.statusBarEl?.setText(`Hugo: ${msg}`);
        }
      });

      this.cachedIndex = null;
      await this.refreshOpenConsoleViews();
      this.scheduleActiveFileLint();

      if (res.errors.length > 0) {
        new Notice(`同步完成但有 ${res.errors.length} 项错误：${res.errors[0].error}`);
      } else {
        const parts: string[] = [];
        if (res.pushed.length) parts.push(`上传 ${res.pushed.length}`);
        if (res.pulled.length) parts.push(`拉取 ${res.pulled.length}`);
        if (res.deletedRemote.length) parts.push(`远端删除 ${res.deletedRemote.length}`);
        if (res.deletedLocal.length) parts.push(`本地删除 ${res.deletedLocal.length}`);
        if (res.conflictsResolved.length) parts.push(`解决冲突 ${res.conflictsResolved.length}`);
        const summary = parts.length > 0 ? parts.join('，') : '无变更';
        const buildText = res.buildJob
          ? res.buildJob.status === 'success'
            ? `；构建发布成功 (${res.buildJob.durationMs ?? 0}ms)`
            : `；构建失败：${res.buildJob.error}`
          : '';
        new Notice(`Hugo 同步完成：${summary}${buildText}`);
      }
    } catch (err) {
      new Notice(`Hugo 同步失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async applyRecommendedVaultSettings(): Promise<void> {
    // Obsidian internal vault config helper (safe best-effort with fallback notice)
    const vaultAny = this.app.vault as unknown as {
      setConfig?: (key: string, value: unknown) => void;
    };
    if (typeof vaultAny.setConfig === 'function') {
      vaultAny.setConfig('useMarkdownLinks', true);
      vaultAny.setConfig('newLinkFormat', 'relative');
      vaultAny.setConfig('attachmentFolderPath', './');
      vaultAny.setConfig('showUnsupportedFiles', true);
      new Notice(
        '已应用推荐 Hugo 写作设置：关闭 Wikilinks、相对路径链接、附件存放当前目录、显示所有文件扩展名'
      );
    } else {
      new Notice(
        '请在 Obsidian 设置 -> Files and links 中关闭 Wikilinks、设置附件为 Same folder as current file 并开启 Detect all file extensions'
      );
    }
  }

  private registerCommands(): void {
    this.addCommand({
      id: 'open-hugo-console',
      name: 'Hugo: 打开管理控制台',
      callback: () => void this.activateConsoleView()
    });

    this.addCommand({
      id: 'new-hugo-post',
      name: 'Hugo: 新建文章 (Page Bundle)',
      callback: () => void this.openNewPostModal()
    });

    this.addCommand({
      id: 'import-server-config-template',
      name: 'Hugo: 导入服务端配置样板并拉取初始化',
      callback: () => {
        new ImportConfigModal(this.app, this, () => this.refreshOpenConsoleViews()).open();
      }
    });

    this.addCommand({
      id: 'toggle-hide-non-writing-files',
      name: 'Hugo: 切换隐藏/显示非写作目录',
      callback: () => void this.toggleHideNonWritingFiles()
    });

    this.addCommand({
      id: 'edit-front-matter',
      name: 'Hugo: 编辑当前文章 Front Matter',
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        const valid = Boolean(file && file.path.startsWith('content/') && file.path.endsWith('.md'));
        if (!valid) return false;
        if (!checking && file) {
          void this.getVaultIndex().then((idx) => {
            new FrontMatterModal(this.app, {
              vaultPath: file.path,
              preset: this.settings.frontMatterPreset,
              timeZone: this.settings.timeZone || idx.siteProfile.timeZone || 'UTC',
              existingTags: Array.from(idx.tags.keys()),
              existingCategories: Array.from(idx.categories.keys()),
              onSaved: () => void this.refreshOpenConsoleViews()
            }).open();
          });
        }
        return true;
      }
    });

    this.addCommand({
      id: 'lint-active-post',
      name: 'Hugo: 检查并一键修复当前文章格式',
      callback: () => void this.openLinterForActiveFile()
    });

    this.addCommand({
      id: 'sync-all-and-publish',
      name: 'Hugo: 同步全部变更并发布',
      callback: () =>
        void this.runSync({
          mode: 'bidirectional',
          autoBuild: this.settings.autoBuildAfterSync
        })
    });

    this.addCommand({
      id: 'push-current-post',
      name: 'Hugo: 仅推送当前文章并发布',
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        const valid = Boolean(file && isEditableVaultPath(file.path));
        if (!valid) return false;
        if (!checking && file) {
          void this.pushCurrentPost(file);
        }
        return true;
      }
    });

    this.addCommand({
      id: 'toggle-current-draft',
      name: 'Hugo: 切换当前文章草稿状态',
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        const valid = Boolean(file && file.path.startsWith('content/') && file.path.endsWith('.md'));
        if (!valid) return false;
        if (!checking && file) {
          void togglePostDraft(this.app, file.path)
            .then((nextDraft) => {
              new Notice(nextDraft ? '当前文章已设为草稿 (draft: true)' : '当前文章已设为发布 (draft: false)');
              return this.refreshOpenConsoleViews();
            })
            .catch((err) => new Notice(`切换失败：${err instanceof Error ? err.message : String(err)}`));
        }
        return true;
      }
    });

    this.addCommand({
      id: 'open-live-url',
      name: 'Hugo: 在浏览器打开当前文章线上页面',
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        const valid = Boolean(file && file.path.startsWith('content/') && file.path.endsWith('.md'));
        if (!valid) return false;
        if (!checking && file) {
          void this.openLiveUrlForFile(file);
        }
        return true;
      }
    });

    this.addCommand({
      id: 'convert-to-bundle',
      name: 'Hugo: 将当前扁平文章转为 Page Bundle',
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (!file) return false;
        const meta = extractContentMeta(file.path);
        if (meta.kind !== 'flat-post') return false;
        if (!checking) {
          void this.getVaultIndex(true).then(async (idx) => {
            const post = idx.posts.find((p) => p.path === file.path);
            if (!post) return;
            const newPath = await convertFlatPostToBundle(this.app, post);
            new Notice(`已转为 Page Bundle：${newPath}`);
            const newFile = this.app.vault.getAbstractFileByPath(newPath);
            if (newFile instanceof TFile) {
              await this.app.workspace.getLeaf(false).openFile(newFile);
            }
            await this.refreshOpenConsoleViews();
          });
        }
        return true;
      }
    });
  }

  private async pushCurrentPost(file: TFile): Promise<void> {
    const idx = await this.getVaultIndex(true);
    const post = idx.posts.find((p) => p.path === file.path);
    const paths = post ? [post.path, ...post.assets] : [file.path];
    await this.runSync({
      mode: 'push-only',
      onlyPaths: paths,
      autoBuild: this.settings.autoBuildAfterSync
    });
  }

  private async openLiveUrlForFile(file: TFile): Promise<void> {
    const idx = await this.getVaultIndex();
    const raw = await this.app.vault.adapter.read(file.path);
    const parsed = parseMarkdownDocument(raw);
    const perm = resolvePermalink({
      vaultPath: file.path,
      frontMatter: parsed.frontMatter,
      siteProfile: idx.siteProfile
    });
    if (!perm.absoluteUrl) {
      new Notice(`未能确定站点 BaseURL（相对路径：${perm.relativePath}），请在设置或站点配置中填写 baseURL`);
      return;
    }
    window.open(perm.absoluteUrl, '_blank');
  }

  private scheduleActiveFileLint(): void {
    if (this.lintTimer !== null) window.clearTimeout(this.lintTimer);
    this.lintTimer = window.setTimeout(() => {
      void this.updateStatusBarLint();
    }, 350);
  }

  private async updateStatusBarLint(): Promise<void> {
    if (!this.statusBarEl) return;
    const file = this.app.workspace.getActiveFile();
    if (!file || !file.path.startsWith('content/') || !file.path.endsWith('.md')) {
      this.statusBarEl.setText('Hugo');
      this.statusBarEl.removeClass('hugo-status-err', 'hugo-status-warn');
      return;
    }

    try {
      const [raw, idx] = await Promise.all([
        this.app.vault.adapter.read(file.path),
        this.getVaultIndex()
      ]);
      const meta = extractContentMeta(file.path);
      const res = lintHugoMarkdown(raw, {
        vaultPath: file.path,
        goldmarkUnsafe: idx.siteProfile.goldmarkUnsafe,
        existingFiles: idx.allEditablePaths,
        timeZone: this.settings.timeZone || idx.siteProfile.timeZone,
        forbiddenPatterns: this.settings.forbiddenPatterns,
        isPost: meta.kind === 'bundle-post' || meta.kind === 'flat-post'
      });

      this.statusBarEl.removeClass('hugo-status-err', 'hugo-status-warn');
      if (res.errorCount > 0) {
        this.statusBarEl.setText(`Hugo: ${res.errorCount} 错误 ${res.warningCount} 警告`);
        this.statusBarEl.addClass('hugo-status-err');
      } else if (res.warningCount > 0) {
        this.statusBarEl.setText(`Hugo: ${res.warningCount} 警告`);
        this.statusBarEl.addClass('hugo-status-warn');
      } else {
        this.statusBarEl.setText('Hugo: OK');
      }
    } catch {
      this.statusBarEl.setText('Hugo');
    }
  }

  private scheduleAutoSync(): void {
    if (this.autoSyncTimer !== null) window.clearTimeout(this.autoSyncTimer);
    this.autoSyncTimer = window.setTimeout(() => {
      void this.runSync({
        mode: 'push-only',
        autoBuild: this.settings.autoBuildAfterSync
      });
    }, Math.max(1000, this.settings.autoSyncDebounceMs));
  }

  private async refreshOpenConsoleViews(): Promise<void> {
    for (const leaf of this.app.workspace.getLeavesOfType(HUGO_CONSOLE_VIEW_TYPE)) {
      if (leaf.view instanceof HugoConsoleView) {
        await leaf.view.refreshAndRender();
      }
    }
  }
}
