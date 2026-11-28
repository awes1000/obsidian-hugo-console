import { Notice, TextFileView, WorkspaceLeaf } from 'obsidian';
import { detectConfigFormat, validateHugoConfig } from '@hugo-console/shared';
import { renderVisualConfigEditor } from '../views/configEditor.js';

export const HUGO_CODE_VIEW_TYPE = 'hugo-code-file-view';
export const HUGO_CODE_EXTENSIONS = ['yaml', 'yml', 'toml', 'json', 'css', 'html'];

/**
 * Dual-mode editor for non-Markdown Hugo site files:
 * - Visual Form/Tree mode for YAML, TOML, JSON configs (hugo.yaml, i18n/*.yaml, data/*.json, etc.)
 * - Clean monospace Source mode with live syntax validation for all extensions (.yaml/.toml/.json/.css/.html)
 */
export class HugoCodeFileView extends TextFileView {
  private mode: 'visual' | 'source' = 'source';
  private toolbarEl!: HTMLElement;
  private statusEl!: HTMLElement;
  private visualBtn!: HTMLButtonElement;
  private sourceBtn!: HTMLButtonElement;
  private visualContainerEl!: HTMLElement;
  private textareaEl!: HTMLTextAreaElement;

  constructor(leaf: WorkspaceLeaf) {
    super(leaf);
  }

  getViewType(): string {
    return HUGO_CODE_VIEW_TYPE;
  }

  getDisplayText(): string {
    return this.file ? this.file.name : 'Hugo 配置编辑';
  }

  async onOpen(): Promise<void> {
    this.contentEl.empty();
    this.contentEl.addClass('hugo-code-view');

    this.toolbarEl = this.contentEl.createDiv({ cls: 'hugo-code-toolbar' });
    this.statusEl = this.toolbarEl.createSpan({ cls: 'hugo-code-status', text: '就绪' });

    const btnGroup = this.toolbarEl.createDiv({ cls: 'hugo-header-actions' });
    this.visualBtn = btnGroup.createEl('button', { text: '可视化编辑' });
    this.sourceBtn = btnGroup.createEl('button', { text: '源码编辑' });
    const saveBtn = btnGroup.createEl('button', { text: '保存 (Ctrl+S)', cls: 'mod-cta' });

    this.visualBtn.addEventListener('click', () => {
      this.mode = 'visual';
      this.syncModeUi();
    });
    this.sourceBtn.addEventListener('click', () => {
      this.mode = 'source';
      this.syncModeUi();
    });
    saveBtn.addEventListener('click', () => {
      void this.validateAndSave();
    });

    this.visualContainerEl = this.contentEl.createDiv({ cls: 'hugo-visual-cfg-wrap hugo-hidden' });
    this.textareaEl = this.contentEl.createEl('textarea', {
      cls: 'hugo-code-textarea',
      attr: { spellcheck: 'false' }
    });

    this.textareaEl.addEventListener('input', () => {
      this.data = this.textareaEl.value;
      this.updateValidationStatus();
      this.requestSave();
    });

    this.textareaEl.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void this.validateAndSave();
      } else if (e.key === 'Tab') {
        e.preventDefault();
        const start = this.textareaEl.selectionStart;
        const end = this.textareaEl.selectionEnd;
        this.textareaEl.setRangeText('  ', start, end, 'end');
        this.data = this.textareaEl.value;
        this.requestSave();
      }
    });
  }

  getViewData(): string {
    return this.textareaEl ? this.textareaEl.value : this.data;
  }

  setViewData(data: string, clear: boolean): void {
    this.data = data;
    if (this.textareaEl) {
      this.textareaEl.value = data;
      if (clear) this.textareaEl.scrollTop = 0;
    }

    // Default to visual editor for valid YAML/TOML/JSON config files
    if (clear && this.file) {
      const fmt = detectConfigFormat(this.file.path);
      if (fmt && validateHugoConfig(data, fmt).valid) {
        this.mode = 'visual';
      } else {
        this.mode = 'source';
      }
    }

    this.syncModeUi();
    this.updateValidationStatus();
  }

  clear(): void {
    this.data = '';
    if (this.textareaEl) this.textareaEl.value = '';
    if (this.visualContainerEl) this.visualContainerEl.empty();
  }

  private syncModeUi(): void {
    const supportsVisual = Boolean(this.file && detectConfigFormat(this.file.path));
    if (!supportsVisual) {
      this.mode = 'source';
      this.visualBtn.addClass('hugo-hidden');
    } else {
      this.visualBtn.removeClass('hugo-hidden');
    }

    this.visualBtn.toggleClass('is-active', this.mode === 'visual');
    this.sourceBtn.toggleClass('is-active', this.mode === 'source');

    if (this.mode === 'visual' && this.file) {
      this.textareaEl.addClass('hugo-hidden');
      this.visualContainerEl.removeClass('hugo-hidden');
      renderVisualConfigEditor(this.visualContainerEl, {
        filePath: this.file.path,
        rawContent: this.getViewData(),
        onSave: async (nextContent) => {
          this.data = nextContent;
          this.textareaEl.value = nextContent;
          await this.save();
          this.updateValidationStatus();
        },
        onOpenSource: () => {
          this.mode = 'source';
          this.syncModeUi();
        }
      });
    } else {
      this.visualContainerEl.addClass('hugo-hidden');
      this.textareaEl.removeClass('hugo-hidden');
    }
  }

  private updateValidationStatus(): void {
    if (!this.statusEl || !this.file) return;
    const fmt = detectConfigFormat(this.file.path);
    if (!fmt) {
      this.statusEl.setText(this.file.path);
      this.statusEl.removeClass('hugo-status-err');
      return;
    }

    const res = validateHugoConfig(this.getViewData(), fmt);
    if (res.valid) {
      this.statusEl.setText(`${this.file.path} · ${fmt.toUpperCase()} 语法正常`);
      this.statusEl.removeClass('hugo-status-err');
    } else {
      this.statusEl.setText(`${fmt.toUpperCase()} 语法错误：${res.error}`);
      this.statusEl.addClass('hugo-status-err');
    }
  }

  private async validateAndSave(): Promise<void> {
    if (this.file) {
      const fmt = detectConfigFormat(this.file.path);
      if (fmt) {
        const res = validateHugoConfig(this.getViewData(), fmt);
        if (!res.valid) {
          new Notice(`保存已阻止：${fmt.toUpperCase()} 语法错误 — ${res.error}`);
          return;
        }
      }
    }
    await this.save();
    new Notice(`已保存：${this.file?.path ?? ''}`);
  }
}
