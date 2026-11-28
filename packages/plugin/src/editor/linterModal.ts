import { App, MarkdownView, Modal, Notice, Setting } from 'obsidian';
import {
  fixHugoMarkdown,
  lintHugoMarkdown,
  type LintOptions,
  type LintResult
} from '@hugo-console/shared';

export class LinterModal extends Modal {
  constructor(
    app: App,
    private readonly vaultPath: string,
    private readonly lintOptions: LintOptions,
    private readonly onFixed?: () => void
  ) {
    super(app);
  }

  async onOpen(): Promise<void> {
    await this.render();
  }

  private async render(): Promise<void> {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass('hugo-modal');
    contentEl.createEl('h2', { text: 'Hugo 格式体检与一键修复' });
    contentEl.createDiv({ text: this.vaultPath, cls: 'hugo-muted hugo-mb' });

    const raw = await this.app.vault.adapter.read(this.vaultPath);
    const result: LintResult = lintHugoMarkdown(raw, this.lintOptions);

    const summary = contentEl.createDiv({ cls: 'hugo-lint-summary' });
    summary.createSpan({ text: `错误: ${result.errorCount}`, cls: 'hugo-badge hugo-badge-err' });
    summary.createSpan({ text: `警告: ${result.warningCount}`, cls: 'hugo-badge hugo-badge-warn' });
    summary.createSpan({ text: `建议: ${result.infoCount}`, cls: 'hugo-badge hugo-badge-info' });

    const fixableCount = result.issues.filter((i) => i.fixable).length;

    if (result.issues.length === 0) {
      contentEl.createDiv({
        text: '当前文章完全符合 Hugo 格式规范，未发现任何问题。',
        cls: 'hugo-ok-banner'
      });
    } else {
      const listEl = contentEl.createDiv({ cls: 'hugo-lint-list' });
      for (const issue of result.issues) {
        const row = listEl.createDiv({ cls: `hugo-lint-item hugo-sev-${issue.severity}` });
        const head = row.createDiv({ cls: 'hugo-lint-item-head' });
        head.createSpan({
          text: issue.severity.toUpperCase(),
          cls: `hugo-badge hugo-badge-${issue.severity === 'error' ? 'err' : issue.severity === 'warning' ? 'warn' : 'info'}`
        });
        head.createSpan({ text: `[${issue.ruleId}]`, cls: 'hugo-code-tag' });
        if (issue.line) {
          const lineBtn = head.createEl('button', {
            text: `第 ${issue.line} 行`,
            cls: 'hugo-link-btn'
          });
          lineBtn.addEventListener('click', () => {
            const view = this.app.workspace.getActiveViewOfType(MarkdownView);
            if (view && view.file?.path === this.vaultPath) {
              view.editor.setCursor({ line: Math.max(0, issue.line! - 1), ch: 0 });
              view.editor.focus();
              this.close();
            }
          });
        }
        if (issue.fixable) {
          head.createSpan({ text: '可自动修复', cls: 'hugo-badge hugo-badge-ok' });
        }
        row.createDiv({ text: issue.message });
      }
    }

    new Setting(contentEl)
      .addButton((b) => b.setButtonText('关闭').onClick(() => this.close()))
      .addButton((b) => {
        b.setButtonText(`一键修复 (${fixableCount} 项)`).setCta();
        b.setDisabled(fixableCount === 0);
        b.onClick(async () => {
          const fixed = fixHugoMarkdown(raw, this.lintOptions);
          if (fixed.appliedFixes.length === 0) {
            new Notice('没有需要自动修复的内容');
            return;
          }
          await this.app.vault.adapter.write(this.vaultPath, fixed.content);
          new Notice(`已自动修复：${fixed.appliedFixes.join('；')}`);
          this.onFixed?.();
          await this.render();
        });
      });
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
