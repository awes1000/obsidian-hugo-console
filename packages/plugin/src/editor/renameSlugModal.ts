import { App, Modal, Notice, Setting } from 'obsidian';
import { isValidSlug } from '@hugo-console/shared';

export class RenameSlugModal extends Modal {
  private newSlug: string;
  private syncRemote = true;

  constructor(
    app: App,
    private readonly currentSlug: string,
    private readonly onConfirm: (newSlug: string, syncRemote: boolean) => Promise<void>
  ) {
    super(app);
    this.newSlug = currentSlug;
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass('hugo-modal');
    contentEl.createEl('h2', { text: '重命名文章 Slug / 路径' });

    new Setting(contentEl)
      .setName('新的 Slug')
      .setDesc(`当前：${this.currentSlug}（仅允许小写字母、数字与连字符）`)
      .addText((t) => {
        t.setValue(this.newSlug).onChange((v) => {
          this.newSlug = v.trim();
        });
        setTimeout(() => t.inputEl.select(), 20);
      });

    new Setting(contentEl)
      .setName('同步在服务端原子重命名')
      .setDesc('避免重命名后重新上传文章内的所有图片资源')
      .addToggle((t) =>
        t.setValue(this.syncRemote).onChange((v) => {
          this.syncRemote = v;
        })
      );

    new Setting(contentEl)
      .addButton((b) => b.setButtonText('取消').onClick(() => this.close()))
      .addButton((b) =>
        b
          .setButtonText('确认重命名')
          .setCta()
          .onClick(async () => {
            if (!isValidSlug(this.newSlug)) {
              new Notice('Slug 格式不合法：请仅使用小写字母、数字和连字符');
              return;
            }
            if (this.newSlug === this.currentSlug) {
              this.close();
              return;
            }
            try {
              await this.onConfirm(this.newSlug, this.syncRemote);
              this.close();
            } catch (err) {
              new Notice(`重命名失败：${err instanceof Error ? err.message : String(err)}`);
            }
          })
      );
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
