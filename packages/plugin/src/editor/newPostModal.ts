import { App, Modal, Notice, Setting } from 'obsidian';
import {
  buildDefaultSlug,
  isValidSlug,
  resolvePermalink,
  type FrontMatterPreset,
  type HugoSiteProfile
} from '@hugo-console/shared';
import { createHugoPost } from '../vault/bundleOps.js';

export interface NewPostModalContext {
  siteProfile: HugoSiteProfile;
  defaultSection: string;
  defaultPreset: FrontMatterPreset;
  defaultUseBundle: boolean;
  includeDateInSlug: boolean;
  timeZone: string;
  existingTags: string[];
  existingCategories: string[];
  onCreated?: (vaultPath: string) => void;
}

export class NewPostModal extends Modal {
  private title = '';
  private section: string;
  private slug = '';
  private slugManuallyEdited = false;
  private usePageBundle: boolean;
  private draft = true;
  private tagsInput = '';
  private categoriesInput = '';
  private summary = '';
  private preset: FrontMatterPreset;

  constructor(
    app: App,
    private readonly ctx: NewPostModalContext
  ) {
    super(app);
    this.section = ctx.defaultSection || ctx.siteProfile.mainSections[0] || 'posts';
    this.usePageBundle = ctx.defaultUseBundle;
    this.preset = ctx.defaultPreset;
    this.slug = buildDefaultSlug('', { includeDatePrefix: ctx.includeDateInSlug });
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass('hugo-modal');
    contentEl.createEl('h2', { text: '新建 Hugo 文章' });

    const previewEl = contentEl.createDiv({ cls: 'hugo-url-preview' });
    let slugInputEl: HTMLInputElement | null = null;

    const refreshPreview = () => {
      const cleanSlug = this.slug.trim() || 'untitled';
      const vaultPath = this.usePageBundle
        ? `content/${this.section}/${cleanSlug}/index.md`
        : `content/${this.section}/${cleanSlug}.md`;
      const perm = resolvePermalink({
        vaultPath,
        frontMatter: { title: this.title || cleanSlug },
        siteProfile: this.ctx.siteProfile
      });
      previewEl.empty();
      previewEl.createDiv({ text: `路径：${vaultPath}` });
      previewEl.createDiv({
        text: `线上 URL：${perm.absoluteUrl ?? perm.relativePath}`,
        cls: 'hugo-muted'
      });
    };

    new Setting(contentEl)
      .setName('文章标题 (Title)')
      .addText((text) => {
        text.setPlaceholder('输入文章标题').onChange((val) => {
          this.title = val;
          if (!this.slugManuallyEdited) {
            this.slug = buildDefaultSlug(val, {
              includeDatePrefix: this.ctx.includeDateInSlug
            });
            if (slugInputEl) slugInputEl.value = this.slug;
          }
          refreshPreview();
        });
        setTimeout(() => text.inputEl.focus(), 20);
      });

    const sections = Array.from(
      new Set([this.section, ...this.ctx.siteProfile.sections, 'posts'])
    ).filter(Boolean);

    new Setting(contentEl)
      .setName('文章栏目 (Section)')
      .setDesc('对应 content/<section>/ 目录')
      .addDropdown((dd) => {
        for (const sec of sections) dd.addOption(sec, sec);
        dd.setValue(this.section).onChange((val) => {
          this.section = val;
          refreshPreview();
        });
      });

    new Setting(contentEl)
      .setName('路径短名 (Slug / 目录名)')
      .setDesc('仅使用小写字母、数字和连字符')
      .addText((text) => {
        slugInputEl = text.inputEl;
        text
          .setValue(this.slug)
          .setPlaceholder('2026-11-28-my-post')
          .onChange((val) => {
            this.slugManuallyEdited = true;
            this.slug = val.trim();
            refreshPreview();
          });
      });

    new Setting(contentEl)
      .setName('使用 Page Bundle 文件夹')
      .setDesc('推荐：创建 <slug>/index.md，图片自动放同目录')
      .addToggle((toggle) =>
        toggle.setValue(this.usePageBundle).onChange((val) => {
          this.usePageBundle = val;
          refreshPreview();
        })
      );

    new Setting(contentEl)
      .setName('保存为草稿 (draft: true)')
      .setDesc('草稿同步后不会公开出现在站点首页')
      .addToggle((toggle) =>
        toggle.setValue(this.draft).onChange((val) => {
          this.draft = val;
        })
      );

    new Setting(contentEl)
      .setName('标签 (Tags)')
      .setDesc(
        this.ctx.existingTags.length > 0
          ? `逗号分隔。已有标签：${this.ctx.existingTags.slice(0, 10).join(', ')}`
          : '多个标签用英文或中文逗号分隔'
      )
      .addText((text) =>
        text.setPlaceholder('随笔, 技术').onChange((val) => {
          this.tagsInput = val;
        })
      );

    new Setting(contentEl)
      .setName('分类 (Categories)')
      .setDesc(
        this.ctx.existingCategories.length > 0
          ? `逗号分隔。已有分类：${this.ctx.existingCategories.slice(0, 10).join(', ')}`
          : '多个分类用逗号分隔'
      )
      .addText((text) =>
        text.setPlaceholder('笔记').onChange((val) => {
          this.categoriesInput = val;
        })
      );

    new Setting(contentEl)
      .setName('摘要 (Summary，可选)')
      .addTextArea((area) => {
        area.inputEl.rows = 2;
        area.setPlaceholder('一句话简介').onChange((val) => {
          this.summary = val;
        });
      });

    new Setting(contentEl)
      .setName('Front Matter 预设')
      .addDropdown((dd) =>
        dd
          .addOption('generic', '通用 Hugo')
          .addOption('papermod', 'PaperMod')
          .setValue(this.preset)
          .onChange((val) => {
            this.preset = val as FrontMatterPreset;
          })
      );

    refreshPreview();

    new Setting(contentEl)
      .addButton((btn) =>
        btn.setButtonText('取消').onClick(() => {
          this.close();
        })
      )
      .addButton((btn) =>
        btn
          .setButtonText('创建并打开')
          .setCta()
          .onClick(async () => {
            const cleanSlug = this.slug.trim();
            if (!isValidSlug(cleanSlug)) {
              new Notice('Slug 格式不规范：请仅使用小写字母、数字和连字符');
              return;
            }
            try {
              const splitList = (s: string) =>
                s
                  .split(/[,，]/)
                  .map((x) => x.trim())
                  .filter(Boolean);

              const file = await createHugoPost(this.app, {
                title: this.title.trim() || cleanSlug,
                section: this.section,
                slug: cleanSlug,
                usePageBundle: this.usePageBundle,
                draft: this.draft,
                tags: splitList(this.tagsInput),
                categories: splitList(this.categoriesInput),
                summary: this.summary.trim() || undefined,
                timeZone: this.ctx.timeZone || this.ctx.siteProfile.timeZone || 'UTC',
                preset: this.preset
              });

              this.close();
              const leaf = this.app.workspace.getLeaf(false);
              await leaf.openFile(file);
              this.ctx.onCreated?.(file.path);
              new Notice(`已创建文章：${file.path}`);
            } catch (err) {
              new Notice(`创建失败：${err instanceof Error ? err.message : String(err)}`);
            }
          })
      );
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
