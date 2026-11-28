import { App, Modal, Setting } from 'obsidian';

export interface ConfirmModalOptions {
  title: string;
  message: string;
  confirmText?: string;
  danger?: boolean;
  onConfirm: () => Promise<void> | void;
}

export class ConfirmModal extends Modal {
  constructor(
    app: App,
    private readonly options: ConfirmModalOptions
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass('hugo-modal');
    contentEl.createEl('h3', { text: this.options.title });
    contentEl.createDiv({ text: this.options.message, cls: 'hugo-mb' });

    new Setting(contentEl)
      .addButton((b) => b.setButtonText('取消').onClick(() => this.close()))
      .addButton((b) => {
        b.setButtonText(this.options.confirmText ?? '确认');
        if (this.options.danger) b.setWarning();
        else b.setCta();
        b.onClick(async () => {
          b.setDisabled(true);
          try {
            await this.options.onConfirm();
            this.close();
          } finally {
            b.setDisabled(false);
          }
        });
      });
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

export class TrashPreviewModal extends Modal {
  constructor(
    app: App,
    private readonly title: string,
    private readonly originalPath: string,
    private readonly markdownContent: string,
    private readonly onRestore?: () => Promise<void>
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass('hugo-modal');
    contentEl.createEl('h3', { text: `回收站预览：${this.title}` });
    contentEl.createDiv({ text: `原路径：${this.originalPath}`, cls: 'hugo-muted hugo-mb' });
    contentEl.createEl('pre', {
      text: this.markdownContent || '(空文件)',
      cls: 'hugo-log-pre hugo-mb'
    });

    const setting = new Setting(contentEl).addButton((b) =>
      b.setButtonText('关闭').onClick(() => this.close())
    );
    if (this.onRestore) {
      setting.addButton((b) =>
        b
          .setButtonText('恢复到文章目录')
          .setCta()
          .onClick(async () => {
            await this.onRestore!();
            this.close();
          })
      );
    }
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
