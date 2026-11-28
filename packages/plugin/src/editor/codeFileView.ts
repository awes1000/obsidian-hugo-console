import { Notice, TextFileView, WorkspaceLeaf } from 'obsidian';
import { detectConfigFormat, validateHugoConfig } from '@hugo-console/shared';

export const HUGO_CODE_VIEW_TYPE = 'hugo-code-file-view';
export const HUGO_CODE_EXTENSIONS = ['yaml', 'yml', 'toml', 'json', 'css', 'html'];

/**
 * Built-in lightweight code/config editor view for non-Markdown Hugo site files
 * (hugo.yaml, hugo.toml, i18n/*.yaml, assets/css/*.css, layouts/*.html, data/*.json).
 */
export class HugoCodeFileView extends TextFileView {
  private textareaEl!: HTMLTextAreaElement;
  private statusEl!: HTMLElement;

  constructor(leaf: WorkspaceLeaf) {
    super(leaf);
  }

  getViewType(): string {
    return HUGO_CODE_VIEW_TYPE;
  }

  getDisplayText(): string {
    return this.file ? this.file.name : 'Hugo 源码编辑';
  }

  async onOpen(): Promise<void> {
    this.contentEl.empty();
    this.contentEl.addClass('hugo-code-view');

    const toolbar = this.contentEl.createDiv({ cls: 'hugo-code-toolbar' });
    this.statusEl = toolbar.createSpan({ cls: 'hugo-code-status', text: '就绪' });

    const saveBtn = toolbar.createEl('button', { text: '保存 (Ctrl+S)', cls: 'mod-cta' });
    saveBtn.addEventListener('click', () => {
      void this.validateAndSave();
    });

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
    this.updateValidationStatus();
  }

  clear(): void {
    this.data = '';
    if (this.textareaEl) this.textareaEl.value = '';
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
