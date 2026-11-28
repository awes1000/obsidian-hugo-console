import { App, Notice, PluginSettingTab, Setting } from 'obsidian';
import type { FrontMatterPreset, HugoSiteProfile } from '@hugo-console/shared';
import { ImportConfigModal } from './editor/importConfigModal.js';
import type HugoBlogConsolePlugin from './main.js';

export const NON_WRITING_SITE_FOLDERS = [
  'config',
  'assets',
  'i18n',
  'layouts',
  'static',
  'data',
  'archetypes'
] as const;

export interface HugoConsoleSettings {
  serverUrl: string;
  apiToken: string;
  siteBaseUrlOverride: string;
  defaultSection: string;
  frontMatterPreset: FrontMatterPreset;
  usePageBundle: boolean;
  includeDateInSlug: boolean;
  timeZone: string;
  autoSyncOnSave: boolean;
  autoSyncDebounceMs: number;
  autoBuildAfterSync: boolean;
  interceptImagePaste: boolean;
  registerCodeFileView: boolean;
  hideNonWritingFiles: boolean;
  hiddenNonWritingFolders: string[];
  hideAuxiliaryContentPages: boolean;
  forbiddenPatterns: string[];
  cachedSiteProfile: HugoSiteProfile | null;
}

export const DEFAULT_SETTINGS: HugoConsoleSettings = {
  serverUrl: 'http://127.0.0.1:8082',
  apiToken: '',
  siteBaseUrlOverride: '',
  defaultSection: 'posts',
  frontMatterPreset: 'generic',
  usePageBundle: true,
  includeDateInSlug: true,
  timeZone: '',
  autoSyncOnSave: false,
  autoSyncDebounceMs: 5000,
  autoBuildAfterSync: true,
  interceptImagePaste: true,
  registerCodeFileView: true,
  hideNonWritingFiles: false,
  hiddenNonWritingFolders: [...NON_WRITING_SITE_FOLDERS],
  hideAuxiliaryContentPages: false,
  forbiddenPatterns: [],
  cachedSiteProfile: null
};

export class HugoConsoleSettingTab extends PluginSettingTab {
  constructor(
    app: App,
    private readonly plugin: HugoBlogConsolePlugin
  ) {
    super(app, plugin);
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    containerEl.createEl('h2', { text: 'Hugo Blog Console 设置' });

    // 1. Server Connection
    containerEl.createEl('h3', { text: '服务端联动连接' });

    new Setting(containerEl)
      .setName('粘贴服务端配置样板（推荐）')
      .setDesc('直接粘贴服务端部署完成后生成的 JSON 样板，自动填入地址与密钥并可一键拉取初始化整个 Vault')
      .addButton((btn) =>
        btn
          .setButtonText('一键导入配置样板')
          .setCta()
          .onClick(() => {
            new ImportConfigModal(this.app, this.plugin, () => this.display()).open();
          })
      );

    new Setting(containerEl)
      .setName('服务端地址 (Server URL)')
      .setDesc('Hugo Console Agent 地址，例如 http://127.0.0.1:8082 或 https://sync.example.com')
      .addText((text) =>
        text
          .setPlaceholder('http://127.0.0.1:8082')
          .setValue(this.plugin.settings.serverUrl)
          .onChange(async (value) => {
            this.plugin.settings.serverUrl = value.trim().replace(/\/+$/, '');
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName('API Token (Bearer)')
      .setDesc('服务端 HUGO_CONSOLE_TOKEN 鉴权令牌')
      .addText((text) => {
        text.inputEl.type = 'password';
        text
          .setPlaceholder('粘贴 Bearer Token')
          .setValue(this.plugin.settings.apiToken)
          .onChange(async (value) => {
            this.plugin.settings.apiToken = value.trim();
            await this.plugin.saveSettings();
          });
      });

    const statusSetting = new Setting(containerEl)
      .setName('测试连接并自动探测站点配置')
      .setDesc(this.formatProfileSummary(this.plugin.settings.cachedSiteProfile))
      .addButton((btn) =>
        btn
          .setButtonText('测试连接')
          .setCta()
          .onClick(async () => {
            btn.setDisabled(true);
            btn.setButtonText('连接中...');
            try {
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
              statusSetting.setDesc(this.formatProfileSummary(health.siteProfile));
              new Notice(
                `连接成功！站点：${health.siteProfile.title}（${health.hugoVersion ?? 'Hugo 未安装'}）`
              );
              this.display();
            } catch (err) {
              new Notice(`连接失败：${err instanceof Error ? err.message : String(err)}`);
            } finally {
              btn.setDisabled(false);
              btn.setButtonText('测试连接');
            }
          })
      );

    // 2. Writing & Workspace Focus (Hide non-writing files)
    containerEl.createEl('h3', { text: '写作专注视图（隐藏非写作文件）' });

    new Setting(containerEl)
      .setName('在文件列表中隐藏与日常写作无关的目录')
      .setDesc(
        '开启后在 Obsidian 左侧文件树中隐藏选中的站点工程目录（如 config/assets/i18n/layouts/static），不影响同步且仍可在 Hugo 控制台“站点与配置”中随时编辑'
      )
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.hideNonWritingFiles).onChange(async (val) => {
          this.plugin.settings.hideNonWritingFiles = val;
          await this.plugin.saveSettings();
          this.plugin.applyNonWritingVisibility();
          this.display();
        })
      );

    if (this.plugin.settings.hideNonWritingFiles) {
      const folderBox = containerEl.createDiv({ cls: 'hugo-toggle-grid hugo-mb' });
      const selectedSet = new Set(this.plugin.settings.hiddenNonWritingFolders);
      for (const folder of NON_WRITING_SITE_FOLDERS) {
        const lbl = folderBox.createEl('label', { cls: 'hugo-check-item' });
        const cb = lbl.createEl('input', { type: 'checkbox' });
        cb.checked = selectedSet.has(folder);
        lbl.createSpan({ text: `隐藏 ${folder}/` });
        cb.addEventListener('change', async () => {
          if (cb.checked) selectedSet.add(folder);
          else selectedSet.delete(folder);
          this.plugin.settings.hiddenNonWritingFolders = Array.from(selectedSet);
          await this.plugin.saveSettings();
          this.plugin.applyNonWritingVisibility();
        });
      }

      new Setting(containerEl)
        .setName('同时隐藏 content/ 下的辅助索引页')
        .setDesc('隐藏 tags/、categories/、archives.md、search.md 及 _index.md，仅保留文章与核心页面')
        .addToggle((toggle) =>
          toggle.setValue(this.plugin.settings.hideAuxiliaryContentPages).onChange(async (val) => {
            this.plugin.settings.hideAuxiliaryContentPages = val;
            await this.plugin.saveSettings();
            this.plugin.applyNonWritingVisibility();
          })
        );
    }

    // 3. Writing & Hugo Format Defaults
    containerEl.createEl('h3', { text: 'Hugo 写作与格式偏好' });

    new Setting(containerEl)
      .setName('默认文章栏目 (Default Section)')
      .setDesc('新建文章默认存放于 content/<section>/ 下，支持任意标准 Hugo 栏目（如 posts、blog、notes）')
      .addText((text) =>
        text
          .setPlaceholder('posts')
          .setValue(this.plugin.settings.defaultSection)
          .onChange(async (value) => {
            this.plugin.settings.defaultSection = value.trim() || 'posts';
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName('Front Matter 主题预设')
      .setDesc('核心字段适用于所有 Hugo 主题；选择主题预设可额外提供该主题常用字段的可视化控件')
      .addDropdown((dd) =>
        dd
          .addOption('generic', '通用 Hugo (Generic)')
          .addOption('papermod', 'PaperMod 扩展字段')
          .setValue(this.plugin.settings.frontMatterPreset)
          .onChange(async (val) => {
            this.plugin.settings.frontMatterPreset = val as FrontMatterPreset;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName('新建文章使用 Page Bundle 结构')
      .setDesc('推荐开启：每篇文章创建为 <slug>/index.md 文件夹，图片与文章同目录管理')
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.usePageBundle).onChange(async (val) => {
          this.plugin.settings.usePageBundle = val;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName('默认 Slug 带日期前缀')
      .setDesc('例如 2026-11-28-my-post；关闭则仅使用英文短名')
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.includeDateInSlug).onChange(async (val) => {
          this.plugin.settings.includeDateInSlug = val;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName('默认时区 (可选)')
      .setDesc('留空则自动读取站点配置的 timeZone（如 Asia/Shanghai、UTC 或 +08:00）')
      .addText((text) =>
        text
          .setPlaceholder(this.plugin.settings.cachedSiteProfile?.timeZone || 'Asia/Shanghai')
          .setValue(this.plugin.settings.timeZone)
          .onChange(async (val) => {
            this.plugin.settings.timeZone = val.trim();
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName('站点 BaseURL 覆盖 (可选)')
      .setDesc('离线时用于拼接线上预览链接；在线时默认采用站点配置中的 baseURL')
      .addText((text) =>
        text
          .setPlaceholder(this.plugin.settings.cachedSiteProfile?.baseURL || 'https://example.com/')
          .setValue(this.plugin.settings.siteBaseUrlOverride)
          .onChange(async (val) => {
            this.plugin.settings.siteBaseUrlOverride = val.trim();
            await this.plugin.saveSettings();
          })
      );

    // 4. Sync & Build
    containerEl.createEl('h3', { text: '同步与构建策略' });

    new Setting(containerEl)
      .setName('保存后自动同步')
      .setDesc('开启后在修改可编辑目录内文件时按防抖间隔自动推送到服务端')
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.autoSyncOnSave).onChange(async (val) => {
          this.plugin.settings.autoSyncOnSave = val;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName('自动同步防抖间隔 (ms)')
      .setDesc('默认 5000 毫秒')
      .addText((text) =>
        text
          .setPlaceholder('5000')
          .setValue(String(this.plugin.settings.autoSyncDebounceMs))
          .onChange(async (val) => {
            const num = Number(val);
            if (!Number.isNaN(num) && num >= 1000) {
              this.plugin.settings.autoSyncDebounceMs = num;
              await this.plugin.saveSettings();
            }
          })
      );

    new Setting(containerEl)
      .setName('同步推送完成后自动触发 Hugo 构建')
      .setDesc('关闭后可仅同步文件，手动在“构建与版本”面板触发发布')
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.autoBuildAfterSync).onChange(async (val) => {
          this.plugin.settings.autoBuildAfterSync = val;
          await this.plugin.saveSettings();
        })
      );

    // 5. Editor Enhancements
    containerEl.createEl('h3', { text: '编辑器增强与格式体检' });

    new Setting(containerEl)
      .setName('粘贴/拖入图片自动归入文章 Bundle 目录')
      .setDesc('自动规范化图片文件名为英文时间戳，并插入标准 Markdown ![](img.png)')
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.interceptImagePaste).onChange(async (val) => {
          this.plugin.settings.interceptImagePaste = val;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName('启用非 Markdown 站点文件内置编辑器 (.yaml/.toml/.css/.html)')
      .setDesc('支持 YAML/TOML/JSON 可视化编辑与源码编辑双模式（重载插件生效）')
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.registerCodeFileView).onChange(async (val) => {
          this.plugin.settings.registerCodeFileView = val;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName('自定义禁用词/外链检查规则（每行一条）')
      .setDesc('可选：命中时在 Linter 中发出警告')
      .addTextArea((area) => {
        area.inputEl.rows = 3;
        area
          .setPlaceholder('每行输入一个关键字或正则，留空则不启用')
          .setValue(this.plugin.settings.forbiddenPatterns.join('\n'))
          .onChange(async (val) => {
            this.plugin.settings.forbiddenPatterns = val
              .split(/\r?\n/)
              .map((s) => s.trim())
              .filter(Boolean);
            await this.plugin.saveSettings();
          });
      });

    new Setting(containerEl)
      .setName('应用推荐的 Obsidian Hugo 写作配置')
      .setDesc('将当前 Vault 设为标准 Markdown 链接（关闭 Wikilinks）、相对路径、附件存放当前目录、显示所有文件扩展名')
      .addButton((btn) =>
        btn.setButtonText('一键应用 Vault 写作设置').onClick(async () => {
          await this.plugin.applyRecommendedVaultSettings();
        })
      );
  }

  private formatProfileSummary(profile: HugoSiteProfile | null): string {
    if (!profile) {
      return '尚未连接服务端。配置地址与 Token 后点击“测试连接”。';
    }
    const theme = Array.isArray(profile.theme) ? profile.theme.join(', ') : (profile.theme ?? '无/自定义');
    return `已探测：${profile.title} | 配置：${profile.configPath ?? '未检测到'} | 主题：${theme} | 栏目：${profile.sections.join(', ')}`;
  }
}
