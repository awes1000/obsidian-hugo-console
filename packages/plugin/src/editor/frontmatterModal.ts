import { App, Modal, Notice, Setting } from 'obsidian';
import {
  formatHugoDate,
  parseMarkdownDocument,
  serializeMarkdownDocument,
  type FrontMatterPreset,
  type HugoFrontMatter
} from '@hugo-console/shared';
import { renderTaxonomyPicker } from './taxonomyPicker.js';

const KNOWN_STANDARD_KEYS = new Set([
  'title',
  'date',
  'lastmod',
  'draft',
  'slug',
  'url',
  'weight',
  'tags',
  'categories',
  'summary',
  'description',
  'keywords',
  'aliases',
  'layout',
  'ShowToc',
  'TocOpen',
  'ShowReadingTime',
  'ShowWordCount',
  'ShowBreadCrumbs',
  'ShowPostNavLinks',
  'comments',
  'cover'
]);

export interface FrontMatterModalOptions {
  vaultPath: string;
  preset: FrontMatterPreset;
  timeZone: string;
  existingTags?: string[];
  existingCategories?: string[];
  onSaved?: () => void;
}

export class FrontMatterModal extends Modal {
  private fm: HugoFrontMatter = {};
  private body = '';
  private format: 'yaml' | 'toml' = 'yaml';
  private lineEnding: '\n' | '\r\n' = '\n';
  private customFields: Array<{ key: string; value: string }> = [];
  private loaded = false;

  constructor(
    app: App,
    private readonly options: FrontMatterModalOptions
  ) {
    super(app);
  }

  async onOpen(): Promise<void> {
    if (!this.loaded) {
      const raw = await this.app.vault.adapter.read(this.options.vaultPath);
      const parsed = parseMarkdownDocument(raw);
      if (parsed.parseError) {
        this.contentEl.empty();
        this.contentEl.createDiv({
          text: `无法解析当前 Front Matter：${parsed.parseError}`,
          cls: 'hugo-error-banner'
        });
        return;
      }

      this.fm = { ...parsed.frontMatter };
      this.body = parsed.body;
      this.format = parsed.format;
      this.lineEnding = parsed.lineEnding;
      this.customFields = Object.entries(this.fm)
        .filter(([k]) => !KNOWN_STANDARD_KEYS.has(k))
        .map(([key, val]) => ({
          key,
          value: typeof val === 'string' ? val : JSON.stringify(val)
        }));
      this.loaded = true;
    }

    this.render();
  }

  private render(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass('hugo-modal');
    contentEl.createEl('h2', { text: '编辑 Hugo Front Matter' });
    contentEl.createDiv({ text: this.options.vaultPath, cls: 'hugo-muted hugo-mb' });

    new Setting(contentEl).setName('标题 (title)').addText((t) =>
      t.setValue(String(this.fm.title ?? '')).onChange((v) => {
        this.fm.title = v;
      })
    );

    new Setting(contentEl)
      .setName('发布日期 (date)')
      .setDesc('RFC3339 格式，点击右侧可填入当前时间')
      .addText((t) =>
        t.setValue(String(this.fm.date ?? '')).onChange((v) => {
          this.fm.date = v.trim();
        })
      )
      .addButton((b) =>
        b.setButtonText('现在').onClick(() => {
          this.fm.date = formatHugoDate(new Date(), this.options.timeZone || 'UTC');
          this.render();
        })
      );

    new Setting(contentEl)
      .setName('最后修改时间 (lastmod)')
      .addText((t) =>
        t.setValue(String(this.fm.lastmod ?? '')).onChange((v) => {
          this.fm.lastmod = v.trim() || undefined;
        })
      )
      .addButton((b) =>
        b.setButtonText('设为现在').onClick(() => {
          this.fm.lastmod = formatHugoDate(new Date(), this.options.timeZone || 'UTC');
          this.render();
        })
      );

    new Setting(contentEl).setName('草稿 (draft)').addToggle((t) =>
      t.setValue(Boolean(this.fm.draft === true)).onChange((v) => {
        this.fm.draft = v;
      })
    );

    new Setting(contentEl).setName('自定义 Slug (可选)').addText((t) =>
      t.setValue(String(this.fm.slug ?? '')).onChange((v) => {
        this.fm.slug = v.trim() || undefined;
      })
    );

    renderTaxonomyPicker(contentEl, {
      label: '标签 (tags)',
      placeholder: '输入新标签名（回车添加）',
      existingOptions: this.options.existingTags ?? [],
      selected: Array.isArray(this.fm.tags) ? this.fm.tags.map(String) : [],
      onChange: (next) => {
        this.fm.tags = next;
      }
    });

    renderTaxonomyPicker(contentEl, {
      label: '分类 (categories)',
      placeholder: '输入新分类名（回车添加）',
      existingOptions: this.options.existingCategories ?? [],
      selected: Array.isArray(this.fm.categories) ? this.fm.categories.map(String) : [],
      onChange: (next) => {
        this.fm.categories = next;
      }
    });

    new Setting(contentEl).setName('摘要 (summary)').addTextArea((a) => {
      a.inputEl.rows = 2;
      a.setValue(String(this.fm.summary ?? '')).onChange((v) => {
        this.fm.summary = v.trim() || undefined;
      });
    });

    new Setting(contentEl)
      .setName('排序权重 (weight，可选数字)')
      .addText((t) =>
        t
          .setValue(this.fm.weight !== undefined ? String(this.fm.weight) : '')
          .onChange((v) => {
            const trimmed = v.trim();
            if (!trimmed) this.fm.weight = undefined;
            else if (!Number.isNaN(Number(trimmed))) this.fm.weight = Number(trimmed);
          })
      );

    if (this.options.preset === 'papermod') {
      contentEl.createEl('h3', { text: 'PaperMod 扩展字段' });

      new Setting(contentEl).setName('显示目录 (ShowToc)').addToggle((t) =>
        t.setValue(this.fm.ShowToc !== false).onChange((v) => {
          this.fm.ShowToc = v;
        })
      );

      new Setting(contentEl).setName('默认展开目录 (TocOpen)').addToggle((t) =>
        t.setValue(Boolean(this.fm.TocOpen === true)).onChange((v) => {
          this.fm.TocOpen = v;
        })
      );

      new Setting(contentEl)
        .setName('封面图片 (cover.image)')
        .setDesc('相对 Bundle 图片名，如 cover.png')
        .addText((t) =>
          t.setValue(String(this.fm.cover?.image ?? '')).onChange((v) => {
            const trimmed = v.trim();
            if (!trimmed) {
              delete this.fm.cover;
            } else {
              this.fm.cover = {
                ...(this.fm.cover ?? {}),
                image: trimmed,
                relative: true
              };
            }
          })
        );
    }

    contentEl.createEl('h3', { text: '自定义扩展字段（适配任意 Hugo 主题）' });
    const customContainer = contentEl.createDiv();
    const renderCustom = () => {
      customContainer.empty();
      for (let i = 0; i < this.customFields.length; i++) {
        const entry = this.customFields[i];
        const row = customContainer.createDiv({ cls: 'hugo-kv-row' });
        const keyInput = row.createEl('input', {
          type: 'text',
          value: entry.key,
          placeholder: 'key'
        });
        const valInput = row.createEl('input', {
          type: 'text',
          value: entry.value,
          placeholder: 'value (支持 JSON 布尔/数组/数字)'
        });
        const delBtn = row.createEl('button', { text: '删除' });
        keyInput.addEventListener('input', () => (entry.key = keyInput.value.trim()));
        valInput.addEventListener('input', () => (entry.value = valInput.value));
        delBtn.addEventListener('click', () => {
          this.customFields.splice(i, 1);
          renderCustom();
        });
      }
    };
    renderCustom();

    new Setting(contentEl).addButton((b) =>
      b.setButtonText('+ 添加自定义字段').onClick(() => {
        this.customFields.push({ key: '', value: '' });
        renderCustom();
      })
    );

    new Setting(contentEl)
      .addButton((b) => b.setButtonText('取消').onClick(() => this.close()))
      .addButton((b) =>
        b
          .setButtonText('保存 Front Matter')
          .setCta()
          .onClick(async () => {
            const nextFm: HugoFrontMatter = {};
            for (const [k, v] of Object.entries(this.fm)) {
              if (KNOWN_STANDARD_KEYS.has(k) && v !== undefined) {
                nextFm[k] = v;
              }
            }
            for (const cf of this.customFields) {
              if (!cf.key) continue;
              nextFm[cf.key] = parseScalarOrJson(cf.value);
            }

            const updated = serializeMarkdownDocument(nextFm, this.body, {
              format: this.format,
              lineEnding: this.lineEnding
            });
            await this.app.vault.adapter.write(this.options.vaultPath, updated);
            new Notice('Front Matter 已更新');
            this.options.onSaved?.();
            this.close();
          })
      );
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

function parseScalarOrJson(raw: string): unknown {
  const s = raw.trim();
  if (s === 'true') return true;
  if (s === 'false') return false;
  if (s !== '' && !Number.isNaN(Number(s)) && /^-?\d+(\.\d+)?$/.test(s)) return Number(s);
  if ((s.startsWith('[') && s.endsWith(']')) || (s.startsWith('{') && s.endsWith('}'))) {
    try {
      return JSON.parse(s);
    } catch {
      return raw;
    }
  }
  return raw;
}
