import { ItemView, Notice, TFile, WorkspaceLeaf } from 'obsidian';
import {
  type BuildJob,
  type BuildJobSummary,
  type GitCommitEntry,
  type HealthResponse,
  type ReleaseInfo,
  type SyncPlan,
  type VaultCategory
} from '@hugo-console/shared';
import type HugoBlogConsolePlugin from '../main.js';
import type { ConflictChoice } from '../sync/engine.js';
import type { IndexedPost, VaultIndex } from '../vault/indexer.js';
import {
  convertFlatPostToBundle,
  ensureAllEditableFolders,
  renamePostSlug,
  togglePostDraft
} from '../vault/bundleOps.js';
import type { TrashedPostEntry } from '../vault/trashStore.js';
import { detectLegacyVault, type LegacyVaultCheck } from '../vault/legacyDetector.js';
import { ConfirmModal, TrashPreviewModal } from '../editor/confirmModal.js';
import { FrontMatterModal } from '../editor/frontmatterModal.js';
import { ImportConfigModal } from '../editor/importConfigModal.js';
import { LinterModal } from '../editor/linterModal.js';
import { RenameSlugModal } from '../editor/renameSlugModal.js';
import { renderVisualConfigEditor } from './configEditor.js';

export const HUGO_CONSOLE_VIEW_TYPE = 'hugo-blog-console-view';

type ConsoleTab = 'posts' | 'pages' | 'site' | 'sync' | 'deploy';
type PostStatusFilter = 'all' | 'published' | 'draft' | 'issues' | 'trash';

const CATEGORY_LABELS: Record<VaultCategory, string> = {
  posts: '文章 (content/<section>)',
  pages: '独立页面 (content/*.md)',
  taxonomies: '分类与标签索引',
  config: '站点配置 (config/)',
  assets: '构建资源与样式 (assets/)',
  i18n: '多语言文案 (i18n/)',
  layouts: '自定义模板 (layouts/)',
  static: '静态文件 (static/)',
  data: '数据文件 (data/)',
  archetypes: '原型模板 (archetypes/)'
};

export class HugoConsoleView extends ItemView {
  private activeTab: ConsoleTab = 'posts';
  private index: VaultIndex | null = null;
  private trashedPosts: TrashedPostEntry[] = [];
  private legacyCheck: LegacyVaultCheck = { isLegacy: false, reasons: [] };

  // Posts tab filter state
  private postSearch = '';
  private postStatusFilter: PostStatusFilter = 'all';
  private postSectionFilter = 'all';
  private postTagFilter = '';

  // Sync tab state
  private syncPlan: SyncPlan | null = null;
  private syncLoading = false;
  private conflictChoices: Record<string, ConflictChoice> = {};

  // Deploy tab state
  private health: HealthResponse | null = null;
  private builds: BuildJobSummary[] = [];
  private selectedBuildLog: BuildJob | null = null;
  private releases: ReleaseInfo[] = [];
  private gitCommits: GitCommitEntry[] = [];
  private deployLoading = false;

  constructor(
    leaf: WorkspaceLeaf,
    private readonly plugin: HugoBlogConsolePlugin
  ) {
    super(leaf);
  }

  getViewType(): string {
    return HUGO_CONSOLE_VIEW_TYPE;
  }

  getDisplayText(): string {
    return 'Hugo 控制台';
  }

  getIcon(): string {
    return 'globe';
  }

  async onOpen(): Promise<void> {
    await this.refreshLocalIndex();
    this.render();
  }

  async refreshLocalIndex(): Promise<void> {
    const [idx, trashed, legacy] = await Promise.all([
      this.plugin.getVaultIndex(true),
      this.plugin.trashStore.list(),
      detectLegacyVault(this.app)
    ]);
    this.index = idx;
    this.trashedPosts = trashed;
    this.legacyCheck = legacy;
  }

  async refreshAndRender(): Promise<void> {
    await this.refreshLocalIndex();
    this.render();
  }

  private render(): void {
    const root = this.contentEl;
    root.empty();
    root.addClass('hugo-console');

    // Header
    const header = root.createDiv({ cls: 'hugo-header' });
    const titleGroup = header.createDiv({ cls: 'hugo-header-title' });
    titleGroup.createEl('h3', {
      text: this.index?.siteProfile.title || 'Hugo 管理控制台'
    });
    if (this.index?.siteProfile.baseURL) {
      const link = titleGroup.createEl('a', {
        text: this.index.siteProfile.baseURL,
        href: this.index.siteProfile.baseURL,
        cls: 'hugo-site-link'
      });
      link.setAttr('target', '_blank');
    }

    const actions = header.createDiv({ cls: 'hugo-header-actions' });
    const newPostBtn = actions.createEl('button', { text: '+ 新建文章', cls: 'mod-cta' });
    newPostBtn.addEventListener('click', () => this.plugin.openNewPostModal());

    const hideBtn = actions.createEl('button', {
      text: this.plugin.settings.hideNonWritingFiles ? '显示非写作文件' : '隐藏非写作文件',
      cls: this.plugin.settings.hideNonWritingFiles ? 'hugo-chip-active' : ''
    });
    hideBtn.addEventListener('click', async () => {
      await this.plugin.toggleHideNonWritingFiles();
      this.render();
    });

    const refreshBtn = actions.createEl('button', { text: '刷新' });
    refreshBtn.addEventListener('click', () => void this.refreshAndRender());

    // Tabs bar
    const tabsBar = root.createDiv({ cls: 'hugo-tabs' });
    const tabs: Array<{ id: ConsoleTab; label: string }> = [
      { id: 'posts', label: `文章 (${this.index?.posts.length ?? 0})` },
      { id: 'pages', label: '页面与标签' },
      { id: 'site', label: '站点与配置' },
      { id: 'sync', label: this.syncTabLabel() },
      { id: 'deploy', label: '构建与版本' }
    ];

    for (const tab of tabs) {
      const btn = tabsBar.createEl('button', {
        text: tab.label,
        cls: `hugo-tab-btn ${this.activeTab === tab.id ? 'is-active' : ''}`
      });
      btn.addEventListener('click', () => {
        this.activeTab = tab.id;
        this.render();
        if (tab.id === 'sync' && !this.syncPlan && !this.syncLoading) {
          void this.loadSyncDiff();
        }
        if (tab.id === 'deploy' && !this.health && !this.deployLoading) {
          void this.loadDeployState();
        }
      });
    }

    const body = root.createDiv({ cls: 'hugo-body' });

    if (this.legacyCheck.isLegacy) {
      const legacyCard = body.createDiv({ cls: 'hugo-error-banner hugo-mb' });
      legacyCard.createDiv({
        text: '检测到旧版 Vault 结构（不可直接就地升级）：'
      });
      for (const r of this.legacyCheck.reasons) {
        legacyCard.createDiv({ text: `• ${r}` });
      }
      legacyCard.createDiv({
        text: '建议先在旧 Vault 完成同步并保留作本地冷备，再新建一个空白 Vault 启用本插件并拉取初始化。'
      });
    }

    // Quick onboarding banner when token is unset or vault has not been initialized yet
    const needsSetup = !this.plugin.settings.apiToken.trim();
    const emptyVault = (this.index?.allEditablePaths.size ?? 0) === 0;
    if (needsSetup || emptyVault) {
      const setupCard = body.createDiv({ cls: 'hugo-card hugo-mb' });
      setupCard.createEl('h4', {
        text: needsSetup ? '首次使用：导入服务端配置样板' : '已连接服务端：点击一键拉取初始化 Vault'
      });
      setupCard.createDiv({
        text: needsSetup
          ? '粘贴服务端部署完成后给出的随机密钥配置样板（JSON），或直接将样板写入 .obsidian/plugins/hugo-blog-console/data.json 后重载即可开始使用。'
          : '当前 Vault 尚未拉取站点内容，点击下方按钮即可从服务端拉取全部可编辑目录（content/config/assets/i18n/layouts/static 等）。',
        cls: 'hugo-muted hugo-mb'
      });
      const setupActions = setupCard.createDiv({ cls: 'hugo-header-actions' });
      const importBtn = setupActions.createEl('button', {
        text: '粘贴配置样板一键导入',
        cls: needsSetup ? 'mod-cta' : ''
      });
      importBtn.addEventListener('click', () => {
        new ImportConfigModal(this.app, this.plugin, () => this.refreshAndRender()).open();
      });
      if (!needsSetup && emptyVault) {
        const initPullBtn = setupActions.createEl('button', {
          text: '一键拉取初始化 Vault',
          cls: 'mod-cta'
        });
        initPullBtn.addEventListener('click', async () => {
          await this.plugin.applyRecommendedVaultSettings();
          await this.plugin.runSync({ mode: 'pull-only', autoBuild: false });
          await this.refreshAndRender();
        });
      }
    }

    if (this.activeTab === 'posts') this.renderPostsTab(body);
    else if (this.activeTab === 'pages') this.renderPagesTab(body);
    else if (this.activeTab === 'site') this.renderSiteFilesTab(body);
    else if (this.activeTab === 'sync') this.renderSyncTab(body);
    else if (this.activeTab === 'deploy') this.renderDeployTab(body);
  }

  private syncTabLabel(): string {
    if (!this.syncPlan) return '同步';
    const pending =
      this.syncPlan.pushCount +
      this.syncPlan.pullCount +
      this.syncPlan.deleteLocalCount +
      this.syncPlan.deleteRemoteCount +
      this.syncPlan.conflictCount;
    return pending > 0 ? `同步 (${pending})` : '同步 ✓';
  }

  // ==================== TAB 1: POSTS ====================
  private renderPostsTab(container: HTMLElement): void {
    if (!this.index) return;

    // Quick category/status pills including dedicated local-only Trash category
    const publishedCount = this.index.posts.filter((p) => !p.draft).length;
    const draftCount = this.index.posts.filter((p) => p.draft).length;
    const issueCount = this.index.posts.filter(
      (p) => p.lint.errorCount + p.lint.warningCount > 0
    ).length;

    const statusPills = container.createDiv({ cls: 'hugo-status-pills hugo-mb' });
    const pillDefs: Array<{ id: PostStatusFilter; label: string }> = [
      { id: 'all', label: `全部 (${this.index.posts.length})` },
      { id: 'published', label: `已发布 (${publishedCount})` },
      { id: 'draft', label: `草稿 (${draftCount})` },
      { id: 'issues', label: `告警 (${issueCount})` },
      { id: 'trash', label: `回收站 (${this.trashedPosts.length})` }
    ];
    for (const pill of pillDefs) {
      const btn = statusPills.createEl('button', {
        text: pill.label,
        cls: `hugo-chip ${this.postStatusFilter === pill.id ? 'hugo-chip-active' : ''}`
      });
      btn.addEventListener('click', () => {
        this.postStatusFilter = pill.id;
        this.render();
      });
    }

    // Filter bar
    const filters = container.createDiv({ cls: 'hugo-filter-bar' });

    const searchInput = filters.createEl('input', {
      type: 'search',
      placeholder:
        this.postStatusFilter === 'trash' ? '搜索回收站标题 / 原路径...' : '搜索标题 / Slug / 标签...',
      value: this.postSearch
    });
    searchInput.addEventListener('input', () => {
      this.postSearch = searchInput.value;
      this.render();
    });

    if (this.postStatusFilter === 'trash') {
      this.renderTrashList(container);
      return;
    }

    const sectionSelect = filters.createEl('select');
    sectionSelect.createEl('option', { value: 'all', text: '全部栏目' });
    for (const sec of this.index.siteProfile.sections) {
      sectionSelect.createEl('option', { value: sec, text: sec });
    }
    sectionSelect.value = this.postSectionFilter;
    sectionSelect.addEventListener('change', () => {
      this.postSectionFilter = sectionSelect.value;
      this.render();
    });

    if (this.postTagFilter) {
      const clearTagBtn = filters.createEl('button', {
        text: `标签: ${this.postTagFilter} ×`,
        cls: 'hugo-chip-active'
      });
      clearTagBtn.addEventListener('click', () => {
        this.postTagFilter = '';
        this.render();
      });
    }

    const q = this.postSearch.trim().toLowerCase();
    const filtered = this.index.posts.filter((p) => {
      if (this.postSectionFilter !== 'all' && p.section !== this.postSectionFilter) return false;
      if (this.postStatusFilter === 'published' && p.draft) return false;
      if (this.postStatusFilter === 'draft' && !p.draft) return false;
      if (this.postStatusFilter === 'issues' && p.lint.errorCount + p.lint.warningCount === 0) {
        return false;
      }
      if (this.postTagFilter && !p.tags.includes(this.postTagFilter) && !p.categories.includes(this.postTagFilter)) {
        return false;
      }
      if (q) {
        const hay = `${p.title} ${p.slugBase} ${p.tags.join(' ')} ${p.categories.join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (filtered.length === 0) {
      const empty = container.createDiv({ cls: 'hugo-empty' });
      empty.createDiv({ text: '暂无匹配文章。你可以新建文章，或到“同步”分栏从服务端拉取整个站点内容。' });
      return;
    }

    const list = container.createDiv({ cls: 'hugo-post-list' });
    for (const post of filtered) {
      this.renderPostCard(list, post);
    }
  }

  private renderTrashList(container: HTMLElement): void {
    const banner = container.createDiv({ cls: 'hugo-trash-banner hugo-mb' });
    banner.createSpan({
      text: '回收站仅本地标记可见，绝不同步到服务端。处于回收站中的文章再次删除即为永久删除。'
    });
    if (this.trashedPosts.length > 0) {
      const emptyBtn = banner.createEl('button', { text: '清空回收站', cls: 'hugo-btn-danger' });
      emptyBtn.addEventListener('click', () => {
        new ConfirmModal(this.app, {
          title: '确认清空本地回收站？',
          message: `将永久删除回收站中的全部 ${this.trashedPosts.length} 篇文章及其附件，此操作不可撤销。`,
          confirmText: '永久清空',
          danger: true,
          onConfirm: async () => {
            const count = await this.plugin.trashStore.emptyTrash();
            new Notice(`已永久清空回收站（共 ${count} 篇）`);
            await this.refreshAndRender();
          }
        }).open();
      });
    }

    const q = this.postSearch.trim().toLowerCase();
    const filtered = this.trashedPosts.filter((t) => {
      if (!q) return true;
      const hay = `${t.title} ${t.originalPath} ${t.tags.join(' ')} ${t.categories.join(' ')}`.toLowerCase();
      return hay.includes(q);
    });

    if (filtered.length === 0) {
      container.createDiv({ text: '本地回收站为空。', cls: 'hugo-empty' });
      return;
    }

    const list = container.createDiv({ cls: 'hugo-post-list' });
    for (const entry of filtered) {
      const card = list.createDiv({ cls: 'hugo-card' });

      const head = card.createDiv({ cls: 'hugo-card-head' });
      const titleEl = head.createEl('a', { text: entry.title, cls: 'hugo-post-title' });
      titleEl.addEventListener('click', async (e) => {
        e.preventDefault();
        const md = await this.plugin.trashStore.readTrashedMarkdown(entry);
        new TrashPreviewModal(this.app, entry.title, entry.originalPath, md, async () => {
          const restoredPath = await this.plugin.trashStore.restore(entry.id);
          new Notice(`已恢复文章：${restoredPath}`);
          await this.refreshAndRender();
        }).open();
      });

      const badges = head.createDiv({ cls: 'hugo-badges' });
      badges.createSpan({ text: '仅本地回收站', cls: 'hugo-badge hugo-badge-err' });
      badges.createSpan({ text: entry.section, cls: 'hugo-badge' });
      if (entry.files.length > 1) {
        badges.createSpan({ text: `${entry.files.length} 个文件`, cls: 'hugo-badge' });
      }

      const meta = card.createDiv({ cls: 'hugo-card-meta' });
      meta.createSpan({ text: `移入时间：${entry.deletedAt.slice(0, 19).replace('T', ' ')}` });
      meta.createSpan({ text: entry.originalPath, cls: 'hugo-code-tag' });
      if (entry.tags.length > 0) {
        meta.createSpan({ text: `#${entry.tags.join(' #')}`, cls: 'hugo-muted' });
      }

      const actions = card.createDiv({ cls: 'hugo-card-actions' });
      const previewBtn = actions.createEl('button', { text: '预览' });
      previewBtn.addEventListener('click', async () => {
        const md = await this.plugin.trashStore.readTrashedMarkdown(entry);
        new TrashPreviewModal(this.app, entry.title, entry.originalPath, md, async () => {
          const restoredPath = await this.plugin.trashStore.restore(entry.id);
          new Notice(`已恢复文章：${restoredPath}`);
          await this.refreshAndRender();
        }).open();
      });

      const restoreBtn = actions.createEl('button', { text: '恢复文章', cls: 'mod-cta' });
      restoreBtn.addEventListener('click', async () => {
        try {
          const restoredPath = await this.plugin.trashStore.restore(entry.id);
          new Notice(`已恢复文章至：${restoredPath}`);
          await this.refreshAndRender();
        } catch (err) {
          new Notice(`恢复失败：${err instanceof Error ? err.message : String(err)}`);
        }
      });

      const permDelBtn = actions.createEl('button', { text: '永久删除', cls: 'hugo-btn-danger' });
      permDelBtn.addEventListener('click', () => {
        new ConfirmModal(this.app, {
          title: '确认永久删除文章？',
          message: `文章「${entry.title}」（含 ${entry.files.length} 个文件）将从本地回收站彻底删除，无法找回。`,
          confirmText: '永久删除',
          danger: true,
          onConfirm: async () => {
            await this.plugin.trashStore.permanentlyDelete(entry.id);
            new Notice(`已永久删除：${entry.title}`);
            await this.refreshAndRender();
          }
        }).open();
      });
    }
  }

  private renderPostCard(parent: HTMLElement, post: IndexedPost): void {
    const card = parent.createDiv({ cls: 'hugo-card' });

    const top = card.createDiv({ cls: 'hugo-card-head' });
    const titleEl = top.createEl('a', { text: post.title, cls: 'hugo-post-title' });
    titleEl.addEventListener('click', (e) => {
      e.preventDefault();
      void this.openVaultFile(post.path);
    });

    const badges = top.createDiv({ cls: 'hugo-badges' });
    badges.createSpan({
      text: post.draft ? '草稿' : '已发布',
      cls: `hugo-badge ${post.draft ? 'hugo-badge-warn' : 'hugo-badge-ok'}`
    });
    badges.createSpan({ text: post.section, cls: 'hugo-badge' });
    if (post.isBundle) {
      badges.createSpan({
        text: post.assets.length > 0 ? `Bundle (${post.assets.length}图)` : 'Bundle',
        cls: 'hugo-badge'
      });
    } else {
      badges.createSpan({ text: '扁平 .md', cls: 'hugo-badge hugo-badge-info' });
    }
    if (post.lint.errorCount > 0) {
      const errBadge = badges.createSpan({
        text: `${post.lint.errorCount} 错误`,
        cls: 'hugo-badge hugo-badge-err hugo-clickable'
      });
      errBadge.addEventListener('click', () => this.openPostLinter(post));
    } else if (post.lint.warningCount > 0) {
      const warnBadge = badges.createSpan({
        text: `${post.lint.warningCount} 警告`,
        cls: 'hugo-badge hugo-badge-warn hugo-clickable'
      });
      warnBadge.addEventListener('click', () => this.openPostLinter(post));
    }

    const metaRow = card.createDiv({ cls: 'hugo-card-meta' });
    metaRow.createSpan({ text: post.date ? post.date.slice(0, 10) : '无日期' });
    metaRow.createSpan({ text: post.permalink, cls: 'hugo-code-tag' });
    if (post.tags.length > 0) {
      metaRow.createSpan({ text: `#${post.tags.join(' #')}`, cls: 'hugo-muted' });
    }

    const btnRow = card.createDiv({ cls: 'hugo-card-actions' });

    const editBtn = btnRow.createEl('button', { text: '编辑' });
    editBtn.addEventListener('click', () => void this.openVaultFile(post.path));

    const fmBtn = btnRow.createEl('button', { text: '属性' });
    fmBtn.addEventListener('click', () => {
      new FrontMatterModal(this.app, {
        vaultPath: post.path,
        preset: this.plugin.settings.frontMatterPreset,
        timeZone: this.plugin.settings.timeZone || this.index?.siteProfile.timeZone || 'UTC',
        existingTags: Array.from(this.index?.tags.keys() ?? []),
        existingCategories: Array.from(this.index?.categories.keys() ?? []),
        onSaved: () => void this.refreshAndRender()
      }).open();
    });

    const draftBtn = btnRow.createEl('button', { text: post.draft ? '转为发布' : '转为草稿' });
    draftBtn.addEventListener('click', async () => {
      try {
        const nextDraft = await togglePostDraft(this.app, post.path);
        new Notice(nextDraft ? '已设为草稿' : '已设为发布状态');
        await this.refreshAndRender();
      } catch (err) {
        new Notice(`操作失败：${err instanceof Error ? err.message : String(err)}`);
      }
    });

    const pushBtn = btnRow.createEl('button', { text: '推送同步' });
    pushBtn.addEventListener('click', async () => {
      const paths = [post.path, ...post.assets];
      await this.plugin.runSync({
        mode: 'push-only',
        onlyPaths: paths,
        autoBuild: this.plugin.settings.autoBuildAfterSync
      });
      await this.refreshAndRender();
    });

    const renameBtn = btnRow.createEl('button', { text: '改 Slug' });
    renameBtn.addEventListener('click', () => {
      new RenameSlugModal(this.app, post.slugBase, async (newSlug, syncRemote) => {
        await renamePostSlug(this.app, post, newSlug, {
          client: this.plugin.apiClient,
          syncEngine: this.plugin.syncEngine,
          syncRemote
        });
        new Notice(`已重命名为 ${newSlug}`);
        await this.refreshAndRender();
      }).open();
    });

    if (!post.isBundle) {
      const convertBtn = btnRow.createEl('button', { text: '转 Bundle' });
      convertBtn.addEventListener('click', async () => {
        try {
          const newPath = await convertFlatPostToBundle(this.app, post);
          new Notice(`已转为 Page Bundle：${newPath}`);
          await this.refreshAndRender();
        } catch (err) {
          new Notice(`转换失败：${err instanceof Error ? err.message : String(err)}`);
        }
      });
    }

    if (post.absoluteUrl) {
      const openLive = btnRow.createEl('a', {
        text: '线上页 ↗',
        href: post.absoluteUrl,
        cls: 'hugo-action-link'
      });
      openLive.setAttr('target', '_blank');
    }

    const delBtn = btnRow.createEl('button', { text: '移入回收站', cls: 'hugo-btn-danger' });
    delBtn.addEventListener('click', async () => {
      try {
        await this.plugin.trashStore.movePostToTrash(post);
        new Notice(`已移入本地回收站：${post.title}（可在「回收站」分类中恢复或永久删除）`);
        await this.refreshAndRender();
      } catch (err) {
        new Notice(`移入回收站失败：${err instanceof Error ? err.message : String(err)}`);
      }
    });
  }

  private openPostLinter(post: IndexedPost): void {
    if (!this.index) return;
    new LinterModal(
      this.app,
      post.path,
      {
        vaultPath: post.path,
        goldmarkUnsafe: this.index.siteProfile.goldmarkUnsafe,
        existingFiles: this.index.allEditablePaths,
        timeZone: this.plugin.settings.timeZone || this.index.siteProfile.timeZone,
        forbiddenPatterns: this.plugin.settings.forbiddenPatterns,
        isPost: true
      },
      () => void this.refreshAndRender()
    ).open();
  }

  // ==================== TAB 2: PAGES & TAXONOMIES ====================
  private renderPagesTab(container: HTMLElement): void {
    if (!this.index) return;

    container.createEl('h4', { text: `独立页面与栏目索引 (${this.index.pages.length})` });
    if (this.index.pages.length === 0) {
      container.createDiv({ text: '暂无独立页面（如 content/about.md）', cls: 'hugo-muted hugo-mb' });
    } else {
      const list = container.createDiv({ cls: 'hugo-simple-list hugo-mb' });
      for (const page of this.index.pages) {
        const row = list.createDiv({ cls: 'hugo-list-row' });
        const left = row.createDiv();
        const a = left.createEl('a', { text: page.title });
        a.addEventListener('click', (e) => {
          e.preventDefault();
          void this.openVaultFile(page.path);
        });
        left.createSpan({ text: ` ${page.path}`, cls: 'hugo-muted' });
        row.createSpan({ text: page.permalink, cls: 'hugo-code-tag' });
      }
    }

    container.createEl('h4', { text: `分类 (${this.index.categories.size})` });
    this.renderTaxonomyChips(container, this.index.categories);

    container.createEl('h4', { text: `标签 (${this.index.tags.size})` });
    this.renderTaxonomyChips(container, this.index.tags);
  }

  private renderTaxonomyChips(container: HTMLElement, map: Map<string, number>): void {
    if (map.size === 0) {
      container.createDiv({ text: '暂无', cls: 'hugo-muted hugo-mb' });
      return;
    }
    const wrap = container.createDiv({ cls: 'hugo-chip-wrap hugo-mb' });
    const sorted = Array.from(map.entries()).sort((a, b) => b[1] - a[1]);
    for (const [name, count] of sorted) {
      const btn = wrap.createEl('button', { text: `${name} (${count})`, cls: 'hugo-chip' });
      btn.addEventListener('click', () => {
        this.postTagFilter = name;
        this.activeTab = 'posts';
        this.render();
      });
    }
  }

  // ==================== TAB 3: SITE FILES & CONFIG ====================
  private selectedVisualConfigPath: string | null = null;

  private renderSiteFilesTab(container: HTMLElement): void {
    if (!this.index) return;
    const profile = this.index.siteProfile;

    // Collect all YAML/TOML/JSON editable config/i18n/data files
    const visualCandidates = [
      ...this.index.siteFiles.config,
      ...this.index.siteFiles.i18n,
      ...this.index.siteFiles.data
    ].filter((p) => /\.(?:yaml|yml|toml|json)$/i.test(p));

    const targetConfigPath =
      (this.selectedVisualConfigPath && visualCandidates.includes(this.selectedVisualConfigPath)
        ? this.selectedVisualConfigPath
        : profile.configPath) ||
      visualCandidates[0] ||
      null;

    if (targetConfigPath) {
      const card = container.createDiv({ cls: 'hugo-card hugo-mb' });

      if (visualCandidates.length > 1) {
        const pickerRow = card.createDiv({ cls: 'hugo-toolbar hugo-mb' });
        pickerRow.createSpan({ text: '当前可视化编辑文件：', cls: 'hugo-muted' });
        const sel = pickerRow.createEl('select');
        for (const p of visualCandidates) {
          sel.createEl('option', { value: p, text: p });
        }
        sel.value = targetConfigPath;
        sel.addEventListener('change', () => {
          this.selectedVisualConfigPath = sel.value;
          this.render();
        });
      }

      const editorMount = card.createDiv();
      editorMount.createDiv({ text: '加载配置中...', cls: 'hugo-muted' });
      void this.app.vault.adapter
        .read(targetConfigPath)
        .then((raw) => {
          renderVisualConfigEditor(editorMount, {
            filePath: targetConfigPath,
            rawContent: raw,
            onSave: async (nextContent) => {
              await this.app.vault.adapter.write(targetConfigPath, nextContent);
              await this.refreshLocalIndex();
            },
            onOpenSource: () => void this.openVaultFile(targetConfigPath)
          });
        })
        .catch((err) => {
          editorMount.empty();
          editorMount.createDiv({
            text: `读取 ${targetConfigPath} 失败：${err instanceof Error ? err.message : String(err)}`,
            cls: 'hugo-error-banner'
          });
        });
    }

    // Folder structure & visibility helpers
    const structBar = container.createDiv({ cls: 'hugo-toolbar hugo-mb' });
    const initDirsBtn = structBar.createEl('button', { text: '补齐标准分类目录结构' });
    initDirsBtn.addEventListener('click', async () => {
      await ensureAllEditableFolders(this.app);
      new Notice('已确保 Vault 具备 content/config/assets/i18n/layouts/static/data/archetypes 分类目录');
      await this.refreshAndRender();
    });

    const toggleHideBtn = structBar.createEl('button', {
      text: this.plugin.settings.hideNonWritingFiles
        ? '左侧文件树：已隐藏非写作目录（点击显示）'
        : '左侧文件树：点击隐藏非写作目录'
    });
    toggleHideBtn.addEventListener('click', async () => {
      await this.plugin.toggleHideNonWritingFiles();
      this.render();
    });

    // Categorized editable site files
    const siteCategories: VaultCategory[] = [
      'config',
      'assets',
      'i18n',
      'layouts',
      'static',
      'data',
      'archetypes'
    ];
    for (const cat of siteCategories) {
      const files = this.index.siteFiles[cat];
      const sec = container.createDiv({ cls: 'hugo-card hugo-mb' });
      sec.createEl('h4', { text: `${CATEGORY_LABELS[cat]} (${files.length})` });
      if (files.length === 0) {
        sec.createDiv({ text: '空目录', cls: 'hugo-muted' });
      } else {
        const list = sec.createDiv({ cls: 'hugo-simple-list' });
        for (const f of files) {
          const row = list.createDiv({ cls: 'hugo-list-row' });
          const link = row.createEl('a', { text: f });
          link.addEventListener('click', (e) => {
            e.preventDefault();
            void this.openVaultFile(f);
          });
          if (/\.(?:yaml|yml|toml|json)$/i.test(f)) {
            const visBtn = row.createEl('button', { text: '可视化编辑' });
            visBtn.addEventListener('click', () => {
              this.selectedVisualConfigPath = f;
              this.render();
            });
          }
        }
      }
    }

    // Orphan image assets cleanup
    if (this.index.orphanAssets.length > 0) {
      const card = container.createDiv({ cls: 'hugo-card' });
      card.createEl('h4', {
        text: `未引用的文章图片 (${this.index.orphanAssets.length})`
      });
      for (const orphan of this.index.orphanAssets) {
        const row = card.createDiv({ cls: 'hugo-list-row' });
        row.createSpan({ text: orphan, cls: 'hugo-code-tag' });
        const rmBtn = row.createEl('button', { text: '移入回收站', cls: 'hugo-btn-danger' });
        rmBtn.addEventListener('click', async () => {
          const f = this.app.vault.getAbstractFileByPath(orphan);
          if (f) await this.app.vault.trash(f, false);
          else await this.app.vault.adapter.remove(orphan);
          new Notice(`已清理孤儿图片：${orphan}`);
          await this.refreshAndRender();
        });
      }
    }
  }

  // ==================== TAB 4: SYNC ====================
  private renderSyncTab(container: HTMLElement): void {
    const toolbar = container.createDiv({ cls: 'hugo-toolbar hugo-mb' });

    const checkBtn = toolbar.createEl('button', {
      text: this.syncLoading ? '扫描中...' : '检查同步差异'
    });
    checkBtn.disabled = this.syncLoading;
    checkBtn.addEventListener('click', () => void this.loadSyncDiff());

    const syncAllBtn = toolbar.createEl('button', { text: '双向同步并发布', cls: 'mod-cta' });
    syncAllBtn.disabled = this.syncLoading;
    syncAllBtn.addEventListener('click', async () => {
      this.syncLoading = true;
      this.render();
      try {
        await this.plugin.runSync({
          mode: 'bidirectional',
          conflictResolutions: this.conflictChoices,
          autoBuild: this.plugin.settings.autoBuildAfterSync
        });
        await this.loadSyncDiff();
      } finally {
        this.syncLoading = false;
        this.render();
      }
    });

    const pullAllBtn = toolbar.createEl('button', { text: '仅拉取远端 (初始化 Vault)' });
    pullAllBtn.disabled = this.syncLoading;
    pullAllBtn.addEventListener('click', async () => {
      this.syncLoading = true;
      this.render();
      try {
        await this.plugin.runSync({
          mode: 'pull-only',
          autoBuild: false
        });
        await this.loadSyncDiff();
      } finally {
        this.syncLoading = false;
        this.render();
      }
    });

    if (!this.syncPlan) {
      container.createDiv({
        text: '点击“检查同步差异”与服务端比对全部可编辑目录（content/config/assets/i18n/layouts/static/data/archetypes）。',
        cls: 'hugo-muted'
      });
      return;
    }

    const summary = container.createDiv({ cls: 'hugo-badges hugo-mb' });
    summary.createSpan({ text: `↑ 待上传 ${this.syncPlan.pushCount}`, cls: 'hugo-badge hugo-badge-info' });
    summary.createSpan({ text: `↓ 待拉取 ${this.syncPlan.pullCount}`, cls: 'hugo-badge hugo-badge-ok' });
    summary.createSpan({
      text: `× 删除 ${this.syncPlan.deleteLocalCount + this.syncPlan.deleteRemoteCount}`,
      cls: 'hugo-badge hugo-badge-warn'
    });
    if (this.syncPlan.conflictCount > 0) {
      summary.createSpan({
        text: `! 冲突 ${this.syncPlan.conflictCount}`,
        cls: 'hugo-badge hugo-badge-err'
      });
    }
    summary.createSpan({ text: `✓ 已同步 ${this.syncPlan.unchangedCount}`, cls: 'hugo-badge' });

    const pending = this.syncPlan.items.filter((i) => i.action !== 'unchanged');
    if (pending.length === 0) {
      container.createDiv({ text: '本地与服务端完全一致，无需同步。', cls: 'hugo-ok-banner' });
      return;
    }

    const list = container.createDiv({ cls: 'hugo-simple-list' });
    for (const item of pending) {
      const row = list.createDiv({ cls: 'hugo-sync-row' });
      const left = row.createDiv();
      left.createSpan({ text: item.action.toUpperCase(), cls: `hugo-badge hugo-act-${item.action}` });
      left.createSpan({ text: ` ${item.path}` });
      left.createDiv({ text: item.reason, cls: 'hugo-muted' });

      if (item.action === 'conflict') {
        const sel = row.createEl('select');
        sel.createEl('option', { value: 'skip', text: '暂不处理' });
        sel.createEl('option', { value: 'local', text: '保留本地覆盖远端' });
        sel.createEl('option', { value: 'remote', text: '采用远端覆盖本地' });
        sel.createEl('option', { value: 'both', text: '保留双方 (生成冲突副本)' });
        sel.value = this.conflictChoices[item.path] ?? 'skip';
        sel.addEventListener('change', () => {
          this.conflictChoices[item.path] = sel.value as ConflictChoice;
        });
      }
    }
  }

  private async loadSyncDiff(): Promise<void> {
    this.syncLoading = true;
    this.render();
    try {
      const { plan, manifest } = await this.plugin.syncEngine.previewSync();
      this.syncPlan = plan;
      this.plugin.settings.cachedSiteProfile = manifest.siteProfile;
      await this.plugin.saveSettings();
      await this.refreshLocalIndex();
    } catch (err) {
      new Notice(`检查同步失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.syncLoading = false;
      this.render();
    }
  }

  // ==================== TAB 5: DEPLOY & VERSIONS ====================
  private renderDeployTab(container: HTMLElement): void {
    const toolbar = container.createDiv({ cls: 'hugo-toolbar hugo-mb' });

    const refreshBtn = toolbar.createEl('button', {
      text: this.deployLoading ? '刷新中...' : '刷新状态'
    });
    refreshBtn.disabled = this.deployLoading;
    refreshBtn.addEventListener('click', () => void this.loadDeployState());

    const buildBtn = toolbar.createEl('button', { text: '立即构建并发布', cls: 'mod-cta' });
    buildBtn.disabled = this.deployLoading;
    buildBtn.addEventListener('click', () => void this.runServerBuild(false));

    const dryBtn = toolbar.createEl('button', { text: 'Dry-Run 预检构建' });
    dryBtn.disabled = this.deployLoading;
    dryBtn.addEventListener('click', () => void this.runServerBuild(true));

    if (this.health) {
      const card = container.createDiv({ cls: 'hugo-card hugo-mb' });
      card.createEl('h4', { text: '服务端健康状态' });
      card.createDiv({
        text: `状态：${this.health.status.toUpperCase()} | 输出模式：${this.health.outputMode} | Hugo：${this.health.hugoVersion ?? '未检测到'}`
      });
      if (this.health.themeMinHugoVersion) {
        card.createDiv({
          text: `主题最低 Hugo 版本要求：>= ${this.health.themeMinHugoVersion}（向上兼容）`,
          cls: 'hugo-muted'
        });
      }
      if (this.health.activeRelease) {
        card.createDiv({ text: `当前线上 Release：${this.health.activeRelease}`, cls: 'hugo-muted' });
      }
      if (this.health.diskFreeBytes !== null) {
        const gb = (this.health.diskFreeBytes / (1024 ** 3)).toFixed(2);
        card.createDiv({ text: `服务端磁盘可用空间：${gb} GB`, cls: 'hugo-muted' });
      }
      if (Array.isArray(this.health.warnings) && this.health.warnings.length > 0) {
        const warnWrap = card.createDiv({ cls: 'hugo-lint-list' });
        warnWrap.style.marginTop = '8px';
        for (const w of this.health.warnings) {
          const item = warnWrap.createDiv({
            cls: `hugo-lint-item ${w.severity === 'error' ? 'hugo-sev-error' : 'hugo-sev-warning'}`
          });
          const head = item.createDiv({ cls: 'hugo-lint-item-head' });
          head.createSpan({
            text: w.severity.toUpperCase(),
            cls: `hugo-badge ${w.severity === 'error' ? 'hugo-badge-err' : 'hugo-badge-warn'}`
          });
          head.createSpan({ text: w.code, cls: 'hugo-code-tag' });
          item.createDiv({ text: w.message });
          if (w.hint) {
            item.createDiv({ text: `建议：${w.hint}`, cls: 'hugo-muted' });
          }
        }
      }
    } else {
      container.createDiv({
        text: '点击“刷新状态”连接服务端并加载构建记录、发布版本与 Git 快照。',
        cls: 'hugo-muted hugo-mb'
      });
    }

    // Selected build full logs
    if (this.selectedBuildLog) {
      const logCard = container.createDiv({ cls: 'hugo-card hugo-mb' });
      logCard.createEl('h4', {
        text: `构建日志：${this.selectedBuildLog.id} (${this.selectedBuildLog.status})`
      });
      if (this.selectedBuildLog.error) {
        logCard.createDiv({ text: this.selectedBuildLog.error, cls: 'hugo-error-banner' });
      }
      logCard.createEl('pre', {
        text: this.selectedBuildLog.logs.join('\n') || '(无日志输出)',
        cls: 'hugo-log-pre'
      });
    }

    // Recent Builds
    if (this.builds.length > 0) {
      const card = container.createDiv({ cls: 'hugo-card hugo-mb' });
      card.createEl('h4', { text: '最近构建记录' });
      for (const b of this.builds.slice(0, 8)) {
        const row = card.createDiv({ cls: 'hugo-list-row' });
        const left = row.createDiv();
        left.createSpan({
          text: b.status.toUpperCase(),
          cls: `hugo-badge ${b.status === 'success' ? 'hugo-badge-ok' : b.status === 'failed' ? 'hugo-badge-err' : 'hugo-badge-info'}`
        });
        left.createSpan({
          text: ` ${b.startedAt.slice(0, 19).replace('T', ' ')}${b.dryRun ? ' [Dry-Run]' : ''}${b.durationMs !== null ? ` (${b.durationMs}ms)` : ''}`
        });
        const viewBtn = row.createEl('button', { text: '查看日志' });
        viewBtn.addEventListener('click', async () => {
          try {
            this.selectedBuildLog = await this.plugin.apiClient.getBuild(b.id);
            this.render();
          } catch (err) {
            new Notice(`加载日志失败：${err instanceof Error ? err.message : String(err)}`);
          }
        });
      }
    }

    // Releases (only in releases mode)
    if (this.releases.length > 0) {
      const card = container.createDiv({ cls: 'hugo-card hugo-mb' });
      card.createEl('h4', { text: '发布版本 (Releases)' });
      for (const rel of this.releases) {
        const row = card.createDiv({ cls: 'hugo-list-row' });
        const left = row.createDiv();
        left.createSpan({ text: rel.id, cls: 'hugo-code-tag' });
        if (rel.active) {
          left.createSpan({ text: ' 当前线上', cls: 'hugo-badge hugo-badge-ok' });
        }
        if (!rel.active) {
          const rbBtn = row.createEl('button', { text: '回滚到此版本' });
          rbBtn.addEventListener('click', async () => {
            try {
              const res = await this.plugin.apiClient.rollbackRelease(rel.id);
              new Notice(`已回滚至 Release：${res.activeRelease}`);
              await this.loadDeployState();
            } catch (err) {
              new Notice(`回滚失败：${err instanceof Error ? err.message : String(err)}`);
            }
          });
        }
      }
    }

    // Git Snapshots
    if (this.gitCommits.length > 0) {
      const card = container.createDiv({ cls: 'hugo-card' });
      card.createEl('h4', { text: '服务端 Git 内容快照' });
      for (const c of this.gitCommits.slice(0, 10)) {
        const row = card.createDiv({ cls: 'hugo-list-row' });
        const left = row.createDiv();
        left.createSpan({ text: c.shortSha, cls: 'hugo-code-tag' });
        left.createSpan({ text: ` ${c.message}` });
        left.createDiv({ text: c.date.slice(0, 19).replace('T', ' '), cls: 'hugo-muted' });
        const restoreBtn = row.createEl('button', { text: '恢复此快照' });
        restoreBtn.addEventListener('click', async () => {
          try {
            await this.plugin.apiClient.restoreGit({ sha: c.sha, autoBuild: true });
            new Notice(`已恢复至快照 ${c.shortSha} 并重新构建，请到“同步”分栏拉取最新内容`);
            await this.loadDeployState();
          } catch (err) {
            new Notice(`恢复失败：${err instanceof Error ? err.message : String(err)}`);
          }
        });
      }
    }
  }

  private async loadDeployState(): Promise<void> {
    this.deployLoading = true;
    this.render();
    try {
      const [health, builds, rels, git] = await Promise.all([
        this.plugin.apiClient.getHealth(),
        this.plugin.apiClient.listBuilds(),
        this.plugin.apiClient.listReleases(),
        this.plugin.apiClient.getGitLog(12)
      ]);
      this.health = health;
      this.builds = builds;
      this.releases = rels.releases;
      this.gitCommits = git.commits;
      this.plugin.settings.cachedSiteProfile = health.siteProfile;
      await this.plugin.saveSettings();
    } catch (err) {
      new Notice(`加载服务端状态失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.deployLoading = false;
      this.render();
    }
  }

  private async runServerBuild(dryRun: boolean): Promise<void> {
    this.deployLoading = true;
    this.render();
    try {
      const job = await this.plugin.apiClient.triggerBuild({ dryRun });
      this.selectedBuildLog = job;
      if (job.status === 'success') {
        new Notice(
          dryRun
            ? `Dry-Run 预检通过（${job.pageCount ?? 0} 页，${job.durationMs ?? 0}ms）`
            : `构建发布成功！（${job.pageCount ?? 0} 页，${job.durationMs ?? 0}ms）`
        );
      } else {
        new Notice(`构建失败：${job.error ?? '请查看构建日志'}`);
      }
      await this.loadDeployState();
    } catch (err) {
      new Notice(`构建请求异常：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.deployLoading = false;
      this.render();
    }
  }

  private async openVaultFile(vaultPath: string): Promise<void> {
    const existing = this.app.vault.getAbstractFileByPath(vaultPath);
    if (existing instanceof TFile) {
      await this.app.workspace.getLeaf(false).openFile(existing);
      return;
    }
    // Non-markdown file might not yet be indexed if Obsidian hides unsupported extensions
    new Notice(`未能直接打开 ${vaultPath}，请确认在设置中开启“显示所有文件扩展名”并启用内置源码编辑器`);
  }
}
