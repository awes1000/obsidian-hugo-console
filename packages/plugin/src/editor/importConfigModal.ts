import { App, Modal, Notice, Setting } from 'obsidian';
import type HugoBlogConsolePlugin from '../main.js';
import { detectLegacyVault } from '../vault/legacyDetector.js';

export class ImportConfigModal extends Modal {
  private jsonText = '';
  private allowLegacyPull = false;

  constructor(
    app: App,
    private readonly plugin: HugoBlogConsolePlugin,
    private readonly onCompleted?: () => Promise<void> | void
  ) {
    super(app);
  }

  async onOpen(): Promise<void> {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass('hugo-modal');
    contentEl.createEl('h2', { text: '导入服务端配置样板' });
    contentEl.createDiv({
      text: '粘贴服务端生成的 obsidian-plugin-data.json 样板（支持完整 data.json 或仅含 serverUrl / apiToken），即可一键连接并拉取初始化整个站点。',
      cls: 'hugo-muted hugo-mb'
    });

    const legacy = await detectLegacyVault(this.app);
    if (legacy.isLegacy) {
      const warn = contentEl.createDiv({ cls: 'hugo-error-banner hugo-mb' });
      warn.createDiv({ text: '警告：检测到当前 Vault 属于旧版目录结构（例如 Remotely Save 根即 content/）！' });
      for (const r of legacy.reasons) {
        warn.createDiv({ text: `• ${r}` });
      }
      warn.createDiv({
        text: '强烈建议：先在旧 Vault 完成最终同步并保留作本地冷备，再新建一个空白 Vault 安装本插件并拉取初始化。'
      });

      new Setting(contentEl)
        .setName('我已知晓风险，仍要在当前 Vault 中拉取')
        .addToggle((t) =>
          t.setValue(this.allowLegacyPull).onChange((v) => {
            this.allowLegacyPull = v;
          })
        );
    }

    const area = contentEl.createEl('textarea', {
      cls: 'hugo-code-textarea hugo-mb',
      attr: {
        rows: '10',
        spellcheck: 'false',
        placeholder: '{\n  "serverUrl": "https://sync.example.com",\n  "apiToken": "粘贴服务端生成的随机密钥"\n}'
      }
    });
    area.style.minHeight = '180px';
    area.addEventListener('input', () => {
      this.jsonText = area.value;
    });
    setTimeout(() => area.focus(), 20);

    new Setting(contentEl)
      .addButton((b) => b.setButtonText('取消').onClick(() => this.close()))
      .addButton((b) =>
        b.setButtonText('仅导入并测试连接').onClick(async () => {
          b.setDisabled(true);
          try {
            await this.importAndApply(false);
            this.close();
          } finally {
            b.setDisabled(false);
          }
        })
      )
      .addButton((b) =>
        b
          .setButtonText('导入并拉取初始化 Vault')
          .setCta()
          .onClick(async () => {
            b.setDisabled(true);
            b.setButtonText('正在连接并拉取...');
            try {
              await this.importAndApply(true);
              this.close();
            } finally {
              b.setDisabled(false);
              b.setButtonText('导入并拉取初始化 Vault');
            }
          })
      );
  }

  private async importAndApply(pullAfterConnect: boolean): Promise<void> {
    let parsed: Record<string, unknown>;
    try {
      const raw = JSON.parse(this.jsonText.trim());
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw new Error('JSON 根节点必须是对象');
      }
      parsed = raw as Record<string, unknown>;
    } catch (err) {
      new Notice(`JSON 解析失败：${err instanceof Error ? err.message : String(err)}`);
      throw err;
    }

    const serverUrl = typeof parsed.serverUrl === 'string' ? parsed.serverUrl.trim().replace(/\/+$/, '') : '';
    const apiToken = typeof parsed.apiToken === 'string' ? parsed.apiToken.trim() : '';
    if (!serverUrl || !apiToken) {
      new Notice('配置样板中缺少 serverUrl 或 apiToken');
      throw new Error('Missing serverUrl or apiToken');
    }

    // Apply all recognized fields from the server-generated template
    this.plugin.settings.serverUrl = serverUrl;
    this.plugin.settings.apiToken = apiToken;
    if (typeof parsed.defaultSection === 'string' && parsed.defaultSection.trim()) {
      this.plugin.settings.defaultSection = parsed.defaultSection.trim();
    }
    if (parsed.frontMatterPreset === 'generic' || parsed.frontMatterPreset === 'papermod') {
      this.plugin.settings.frontMatterPreset = parsed.frontMatterPreset;
    }
    if (typeof parsed.timeZone === 'string') {
      this.plugin.settings.timeZone = parsed.timeZone.trim();
    }
    if (typeof parsed.usePageBundle === 'boolean') {
      this.plugin.settings.usePageBundle = parsed.usePageBundle;
    }
    if (typeof parsed.includeDateInSlug === 'boolean') {
      this.plugin.settings.includeDateInSlug = parsed.includeDateInSlug;
    }
    if (typeof parsed.autoBuildAfterSync === 'boolean') {
      this.plugin.settings.autoBuildAfterSync = parsed.autoBuildAfterSync;
    }
    if (typeof parsed.hideNonWritingFiles === 'boolean') {
      this.plugin.settings.hideNonWritingFiles = parsed.hideNonWritingFiles;
    }
    if (Array.isArray(parsed.forbiddenPatterns)) {
      this.plugin.settings.forbiddenPatterns = parsed.forbiddenPatterns
        .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
        .map((x) => x.trim());
    }

    await this.plugin.saveSettings();
    this.plugin.applyNonWritingVisibility();

    // Verify connection & auto-detect live site profile
    const health = await this.plugin.apiClient.getHealth();
    this.plugin.settings.cachedSiteProfile = health.siteProfile;
    if (health.siteProfile.mainSections.length > 0) {
      this.plugin.settings.defaultSection = health.siteProfile.mainSections[0];
    }
    const themeStr = Array.isArray(health.siteProfile.theme)
      ? health.siteProfile.theme.join(',')
      : (health.siteProfile.theme ?? '');
    if (themeStr.toLowerCase().includes('papermod')) {
      this.plugin.settings.frontMatterPreset = 'papermod';
    }
    await this.plugin.saveSettings();

    if (pullAfterConnect) {
      const legacy = await detectLegacyVault(this.app);
      if (legacy.isLegacy && !this.allowLegacyPull) {
        new Notice('已阻止在旧版 Vault 中直接拉取：请新建空白 Vault，或勾选“我已知晓风险”后再试。');
        return;
      }
      await this.plugin.applyRecommendedVaultSettings();
      await this.plugin.runSync({
        mode: 'pull-only',
        autoBuild: false
      });
      new Notice(`初始化完成！已连接站点「${health.siteProfile.title}」并拉取全部可编辑文件。`);
    } else {
      new Notice(`配置导入成功！已连接站点「${health.siteProfile.title}」`);
    }

    await this.onCompleted?.();
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
