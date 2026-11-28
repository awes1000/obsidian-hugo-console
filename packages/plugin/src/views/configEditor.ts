import { Notice, Setting } from 'obsidian';
import {
  detectConfigFormat,
  parseHugoConfig,
  parseRawHugoData,
  patchHugoConfig,
  serializeHugoConfig,
  type ConfigFormat
} from '@hugo-console/shared';

export interface VisualConfigEditorOptions {
  filePath: string;
  rawContent: string;
  onSave: (nextContent: string) => Promise<void>;
  onOpenSource?: () => void;
}

const COMMON_TIMEZONES = [
  'Asia/Shanghai',
  'UTC',
  'Asia/Tokyo',
  'Asia/Hong_Kong',
  'Asia/Singapore',
  'America/New_York',
  'America/Los_Angeles',
  'Europe/London',
  'Europe/Berlin'
];

const COMMON_BOOL_PARAMS: Array<{ key: string; label: string; desc?: string }> = [
  { key: 'ShowToc', label: '显示文章目录 (ShowToc)' },
  { key: 'TocOpen', label: '默认展开目录 (TocOpen)' },
  { key: 'ShowReadingTime', label: '显示阅读时间 (ShowReadingTime)' },
  { key: 'ShowWordCount', label: '显示字数统计 (ShowWordCount)' },
  { key: 'ShowCodeCopyButtons', label: '代码块复制按钮 (ShowCodeCopyButtons)' },
  { key: 'ShowBreadCrumbs', label: '显示面包屑导航 (ShowBreadCrumbs)' },
  { key: 'ShowPostNavLinks', label: '显示上下篇导航 (ShowPostNavLinks)' },
  { key: 'ShowShareButtons', label: '显示分享按钮 (ShowShareButtons)' },
  { key: 'ShowFullTextinRSS', label: 'RSS 输出全文 (ShowFullTextinRSS)' },
  { key: 'ShowRssButtonInSectionTermList', label: '列表页显示 RSS 按钮' },
  { key: 'ShowAllPagesInArchive', label: '归档页显示全部页面' },
  { key: 'ShowPageNums', label: '分页显示页码 (ShowPageNums)' },
  { key: 'hideAuthor', label: '隐藏作者名 (hideAuthor)' },
  { key: 'disableThemeToggle', label: '禁用明暗切换 (disableThemeToggle)' },
  { key: 'disableScrollToTop', label: '禁用返回顶部按钮' },
  { key: 'disableSpecial1stPost', label: '禁用首篇文章特殊样式' }
];

const HANDLED_MAIN_KEYS = new Set([
  'baseURL',
  'title',
  'theme',
  'locale',
  'languageCode',
  'defaultContentLanguage',
  'hasCJKLanguage',
  'timeZone',
  'enableRobotsTXT',
  'enableEmoji',
  'summaryLength',
  'pagination',
  'outputs',
  'taxonomies',
  'permalinks',
  'markup',
  'params',
  'menu',
  'menus'
]);

const HANDLED_PARAM_KEYS = new Set([
  'env',
  'description',
  'keywords',
  'author',
  'defaultTheme',
  'DateFormat',
  'mainSections',
  'homeInfoParams',
  'socialIcons',
  ...COMMON_BOOL_PARAMS.map((p) => p.key)
]);

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function isMainHugoConfigPath(filePath: string): boolean {
  const norm = filePath.replace(/\\/g, '/').toLowerCase();
  return (
    /^config\/(?:hugo|config)\.(?:yaml|yml|toml|json)$/.test(norm) ||
    /^config\/_default\/(?:hugo|config)\.(?:yaml|yml|toml|json)$/.test(norm)
  );
}

function isI18nPath(filePath: string): boolean {
  return filePath.replace(/\\/g, '/').toLowerCase().startsWith('i18n/');
}

/**
 * Renders a comprehensive visual configuration editor for:
 * 1. Main Hugo site config (hugo/config.{yaml,yml,toml,json}) — 6 structured collapsible sections
 * 2. i18n translation files (i18n/*.yaml|yml|toml|json) — translation key/value + plural table
 * 3. Any other YAML/TOML/JSON config or data file — universal recursive tree editor
 */
export function renderVisualConfigEditor(
  container: HTMLElement,
  options: VisualConfigEditorOptions
): void {
  container.empty();
  const format = detectConfigFormat(options.filePath);
  if (!format) {
    container.createDiv({
      text: `文件 ${options.filePath} 不是 YAML/TOML/JSON 配置，请使用源码编辑器。`,
      cls: 'hugo-muted'
    });
    return;
  }

  // Handle i18n YAML array format specially (YAML root can be an array!)
  if (isI18nPath(options.filePath)) {
    renderI18nEditor(container, format, options);
    return;
  }

  let parsed: Record<string, unknown>;
  try {
    parsed = parseHugoConfig(options.rawContent, format);
  } catch (err) {
    container.createDiv({
      text: `配置语法错误，无法加载可视化编辑：${err instanceof Error ? err.message : String(err)}`,
      cls: 'hugo-error-banner'
    });
    if (options.onOpenSource) {
      const btn = container.createEl('button', { text: '切换到源码修复', cls: 'mod-cta' });
      btn.addEventListener('click', options.onOpenSource);
    }
    return;
  }

  if (isMainHugoConfigPath(options.filePath)) {
    renderMainHugoConfigEditor(container, parsed, format, options);
  } else {
    renderGenericConfigTreeEditor(container, parsed, format, options);
  }
}

// ==================== 1. MAIN HUGO SITE CONFIG EDITOR ====================
function renderMainHugoConfigEditor(
  container: HTMLElement,
  initialData: Record<string, unknown>,
  format: ConfigFormat,
  options: VisualConfigEditorOptions
): void {
  // Deep clone working state
  const data: Record<string, unknown> = structuredClone(initialData);
  const dirtyPaths: Array<{ path: string[]; value: unknown }> = [];

  const markUpdate = (path: string[], value: unknown) => {
    const key = path.join('\x1f');
    const existingIdx = dirtyPaths.findIndex((u) => u.path.join('\x1f') === key);
    if (existingIdx !== -1) dirtyPaths.splice(existingIdx, 1);
    dirtyPaths.push({ path, value });
  };

  const ensureObj = (parent: Record<string, unknown>, key: string): Record<string, unknown> => {
    if (!isPlainObject(parent[key])) parent[key] = {};
    return parent[key] as Record<string, unknown>;
  };

  // Top action bar
  const topBar = container.createDiv({ cls: 'hugo-cfg-topbar' });
  topBar.createSpan({
    text: `可视化配置：${options.filePath} (${format.toUpperCase()})`,
    cls: 'hugo-cfg-title'
  });
  const topActions = topBar.createDiv({ cls: 'hugo-header-actions' });
  if (options.onOpenSource) {
    const srcBtn = topActions.createEl('button', { text: '查看/编辑源码' });
    srcBtn.addEventListener('click', options.onOpenSource);
  }
  const saveTopBtn = topActions.createEl('button', { text: '保存配置', cls: 'mod-cta' });

  const doSave = async () => {
    try {
      const nextContent =
        dirtyPaths.length > 0
          ? patchHugoConfig(options.rawContent, format, dirtyPaths)
          : options.rawContent;
      await options.onSave(nextContent);
      dirtyPaths.length = 0;
      new Notice(`已保存配置：${options.filePath}`);
    } catch (err) {
      new Notice(`保存配置失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };
  saveTopBtn.addEventListener('click', () => void doSave());

  // --- Section 1: Basic & Locale & Pagination ---
  const secBasic = createCollapsibleSection(container, '基础信息、语言与分页', true);

  new Setting(secBasic).setName('站点标题 (title)').addText((t) =>
    t.setValue(String(data.title ?? '')).onChange((v) => {
      data.title = v;
      markUpdate(['title'], v);
    })
  );

  new Setting(secBasic)
    .setName('站点地址 (baseURL)')
    .setDesc('完整域名，建议以 / 结尾（如 https://example.com/）')
    .addText((t) =>
      t.setValue(String(data.baseURL ?? '')).onChange((v) => {
        data.baseURL = v.trim();
        markUpdate(['baseURL'], v.trim());
      })
    );

  const themeVal = Array.isArray(data.theme)
    ? data.theme.join(', ')
    : String(data.theme ?? '');
  new Setting(secBasic)
    .setName('主题 (theme)')
    .setDesc('单主题直接填名称，多主题可用逗号分隔')
    .addText((t) =>
      t.setValue(themeVal).onChange((v) => {
        const parts = v
          .split(/[,，]/)
          .map((s) => s.trim())
          .filter(Boolean);
        const nextVal = parts.length <= 1 ? (parts[0] ?? '') : parts;
        data.theme = nextVal;
        markUpdate(['theme'], nextVal);
      })
    );

  const langKey =
    'defaultContentLanguage' in data
      ? 'defaultContentLanguage'
      : 'languageCode' in data
        ? 'languageCode'
        : 'defaultContentLanguage';
  new Setting(secBasic)
    .setName(`默认语言 (${langKey})`)
    .addText((t) =>
      t.setValue(String(data[langKey] ?? '')).onChange((v) => {
        data[langKey] = v.trim();
        markUpdate([langKey], v.trim());
      })
    );

  // TimeZone with quick presets + custom input
  const tzSetting = new Setting(secBasic)
    .setName('时区 (timeZone)')
    .setDesc('IANA 时区名称，如 Asia/Shanghai、UTC');
  let tzInputEl: HTMLInputElement | null = null;
  tzSetting.addDropdown((dd) => {
    dd.addOption('', '常用时区...');
    for (const tz of COMMON_TIMEZONES) dd.addOption(tz, tz);
    dd.onChange((v) => {
      if (!v) return;
      data.timeZone = v;
      if (tzInputEl) tzInputEl.value = v;
      markUpdate(['timeZone'], v);
    });
  });
  tzSetting.addText((t) => {
    tzInputEl = t.inputEl;
    t.setValue(String(data.timeZone ?? '')).onChange((v) => {
      data.timeZone = v.trim();
      markUpdate(['timeZone'], v.trim());
    });
  });

  new Setting(secBasic).setName('启用中日韩字数统计 (hasCJKLanguage)').addToggle((t) =>
    t.setValue(Boolean(data.hasCJKLanguage)).onChange((v) => {
      data.hasCJKLanguage = v;
      markUpdate(['hasCJKLanguage'], v);
    })
  );

  new Setting(secBasic).setName('生成 robots.txt (enableRobotsTXT)').addToggle((t) =>
    t.setValue(Boolean(data.enableRobotsTXT)).onChange((v) => {
      data.enableRobotsTXT = v;
      markUpdate(['enableRobotsTXT'], v);
    })
  );

  new Setting(secBasic).setName('启用 Emoji 短代码 (enableEmoji)').addToggle((t) =>
    t.setValue(Boolean(data.enableEmoji)).onChange((v) => {
      data.enableEmoji = v;
      markUpdate(['enableEmoji'], v);
    })
  );

  new Setting(secBasic).setName('摘要长度 (summaryLength)').addText((t) =>
    t
      .setValue(data.summaryLength !== undefined ? String(data.summaryLength) : '')
      .setPlaceholder('70')
      .onChange((v) => {
        const n = Number(v.trim());
        if (v.trim() === '') {
          delete data.summaryLength;
          markUpdate(['summaryLength'], undefined);
        } else if (!Number.isNaN(n)) {
          data.summaryLength = n;
          markUpdate(['summaryLength'], n);
        }
      })
  );

  const pagination = ensureObj(data, 'pagination');
  const currentPagerSize =
    pagination.pagerSize !== undefined
      ? pagination.pagerSize
      : data.paginate !== undefined
        ? data.paginate
        : '';
  new Setting(secBasic)
    .setName('每页文章数 (pagination.pagerSize)')
    .setDesc('向上兼容 Hugo ≥ 0.128 的 pagination.pagerSize（同时兼容读取旧版 paginate）')
    .addText((t) =>
      t
        .setValue(currentPagerSize !== '' ? String(currentPagerSize) : '')
        .setPlaceholder('10')
        .onChange((v) => {
          const n = Number(v.trim());
          if (v.trim() && !Number.isNaN(n) && n > 0) {
            pagination.pagerSize = n;
            markUpdate(['pagination', 'pagerSize'], n);
            if ('paginate' in data) {
              delete data.paginate;
              markUpdate(['paginate'], undefined);
            }
          }
        })
    );

  // --- Section 2: Navigation Menu Editor ---
  const secMenu = createCollapsibleSection(container, '导航菜单管理 (menu.main)', false);
  const menuObj = isPlainObject(data.menu)
    ? data.menu
    : isPlainObject(data.menus)
      ? data.menus
      : ensureObj(data, 'menu');
  const menuRootKey = isPlainObject(data.menus) && !isPlainObject(data.menu) ? 'menus' : 'menu';
  const mainMenu: Array<Record<string, unknown>> = Array.isArray(menuObj.main)
    ? (menuObj.main as Array<Record<string, unknown>>).map((m) => ({ ...m }))
    : [];

  const menuListEl = secMenu.createDiv({ cls: 'hugo-cfg-list' });
  const syncMenuUpdate = () => {
    menuObj.main = mainMenu;
    markUpdate([menuRootKey, 'main'], mainMenu.map((m) => ({ ...m })));
  };

  const renderMenuRows = () => {
    menuListEl.empty();
    if (mainMenu.length === 0) {
      menuListEl.createDiv({ text: '暂无菜单项', cls: 'hugo-muted' });
    }
    mainMenu.forEach((item, idx) => {
      const row = menuListEl.createDiv({ cls: 'hugo-cfg-menu-row' });
      const nameIn = row.createEl('input', {
        type: 'text',
        value: String(item.name ?? ''),
        placeholder: '显示名称'
      });
      const urlIn = row.createEl('input', {
        type: 'text',
        value: String(item.url ?? item.pageRef ?? ''),
        placeholder: '路径 如 /posts/'
      });
      const idIn = row.createEl('input', {
        type: 'text',
        value: String(item.identifier ?? ''),
        placeholder: 'identifier'
      });
      const weightIn = row.createEl('input', {
        type: 'number',
        value: String(item.weight ?? (idx + 1) * 10),
        cls: 'hugo-input-sm'
      });

      nameIn.addEventListener('input', () => {
        item.name = nameIn.value;
        syncMenuUpdate();
      });
      urlIn.addEventListener('input', () => {
        item.url = urlIn.value.trim();
        syncMenuUpdate();
      });
      idIn.addEventListener('input', () => {
        item.identifier = idIn.value.trim();
        syncMenuUpdate();
      });
      weightIn.addEventListener('input', () => {
        const n = Number(weightIn.value);
        if (!Number.isNaN(n)) {
          item.weight = n;
          syncMenuUpdate();
        }
      });

      const upBtn = row.createEl('button', { text: '↑' });
      upBtn.disabled = idx === 0;
      upBtn.addEventListener('click', () => {
        const prev = mainMenu[idx - 1];
        mainMenu[idx - 1] = item;
        mainMenu[idx] = prev;
        mainMenu.forEach((m, i) => (m.weight = (i + 1) * 10));
        syncMenuUpdate();
        renderMenuRows();
      });

      const downBtn = row.createEl('button', { text: '↓' });
      downBtn.disabled = idx === mainMenu.length - 1;
      downBtn.addEventListener('click', () => {
        const next = mainMenu[idx + 1];
        mainMenu[idx + 1] = item;
        mainMenu[idx] = next;
        mainMenu.forEach((m, i) => (m.weight = (i + 1) * 10));
        syncMenuUpdate();
        renderMenuRows();
      });

      const delBtn = row.createEl('button', { text: '删', cls: 'hugo-btn-danger' });
      delBtn.addEventListener('click', () => {
        mainMenu.splice(idx, 1);
        syncMenuUpdate();
        renderMenuRows();
      });
    });
  };
  renderMenuRows();

  new Setting(secMenu).addButton((b) =>
    b.setButtonText('+ 新增菜单项').onClick(() => {
      mainMenu.push({
        identifier: `item-${mainMenu.length + 1}`,
        name: '新菜单',
        url: '/',
        weight: (mainMenu.length + 1) * 10
      });
      syncMenuUpdate();
      renderMenuRows();
    })
  );

  // --- Section 3: Sections, Permalinks, Taxonomies & Outputs ---
  const secRouting = createCollapsibleSection(container, '栏目、固定链接、分类体系与输出格式', false);
  const paramsObj = ensureObj(data, 'params');

  const currentSections = Array.isArray(paramsObj.mainSections)
    ? paramsObj.mainSections.map(String).join(', ')
    : '';
  new Setting(secRouting)
    .setName('主内容栏目 (params.mainSections)')
    .setDesc('逗号分隔，如 posts, notes')
    .addText((t) =>
      t.setValue(currentSections).onChange((v) => {
        const arr = v
          .split(/[,，]/)
          .map((s) => s.trim())
          .filter(Boolean);
        paramsObj.mainSections = arr;
        markUpdate(['params', 'mainSections'], arr);
      })
    );

  renderStringMapEditor(secRouting, {
    title: '固定链接规则 (permalinks)',
    keyPlaceholder: '栏目名 (如 posts)',
    valPlaceholder: '模板 (如 /posts/:slugorcontentbasename/)',
    mapObj: isPlainObject(data.permalinks) ? { ...data.permalinks } : {},
    onChange: (next) => {
      data.permalinks = next;
      markUpdate(['permalinks'], next);
    }
  });

  renderStringMapEditor(secRouting, {
    title: '分类体系 (taxonomies)',
    keyPlaceholder: '单数 (如 tag)',
    valPlaceholder: '复数 (如 tags)',
    mapObj: isPlainObject(data.taxonomies) ? { ...data.taxonomies } : {},
    onChange: (next) => {
      data.taxonomies = next;
      markUpdate(['taxonomies'], next);
    }
  });

  const outputsObj = ensureObj(data, 'outputs');
  new Setting(secRouting)
    .setName('首页输出格式 (outputs.home)')
    .setDesc('逗号分隔，如 HTML, RSS, JSON')
    .addText((t) =>
      t
        .setValue(Array.isArray(outputsObj.home) ? outputsObj.home.map(String).join(', ') : '')
        .onChange((v) => {
          const arr = v
            .split(/[,，]/)
            .map((s) => s.trim())
            .filter(Boolean);
          outputsObj.home = arr;
          markUpdate(['outputs', 'home'], arr);
        })
    );

  // --- Section 4: Markup / Goldmark / Highlight / TOC ---
  const secMarkup = createCollapsibleSection(container, 'Markdown 渲染、代码高亮与目录 (markup)', false);
  const markupObj = ensureObj(data, 'markup');
  const goldmarkObj = ensureObj(markupObj, 'goldmark');
  const rendererObj = ensureObj(goldmarkObj, 'renderer');
  const highlightObj = ensureObj(markupObj, 'highlight');
  const tocObj = ensureObj(markupObj, 'tableOfContents');

  new Setting(secMarkup)
    .setName('允许原生 HTML (markup.goldmark.renderer.unsafe)')
    .setDesc('关闭时 Goldmark 会过滤正文原生 HTML 标签，且插件 Linter 会自动发出提示')
    .addToggle((t) =>
      t.setValue(Boolean(rendererObj.unsafe === true)).onChange((v) => {
        rendererObj.unsafe = v;
        markUpdate(['markup', 'goldmark', 'renderer', 'unsafe'], v);
      })
    );

  new Setting(secMarkup).setName('代码高亮使用 CSS 类 (highlight.noClasses=false)').addToggle((t) =>
    t.setValue(highlightObj.noClasses === false).onChange((v) => {
      highlightObj.noClasses = !v;
      markUpdate(['markup', 'highlight', 'noClasses'], !v);
    })
  );

  new Setting(secMarkup).setName('代码块显示行号 (highlight.lineNos)').addToggle((t) =>
    t.setValue(Boolean(highlightObj.lineNos === true)).onChange((v) => {
      highlightObj.lineNos = v;
      markUpdate(['markup', 'highlight', 'lineNos'], v);
    })
  );

  new Setting(secMarkup).setName('目录起始标题级别 (tableOfContents.startLevel)').addText((t) =>
    t
      .setValue(tocObj.startLevel !== undefined ? String(tocObj.startLevel) : '2')
      .onChange((v) => {
        const n = Number(v.trim());
        if (!Number.isNaN(n) && n >= 1 && n <= 6) {
          tocObj.startLevel = n;
          markUpdate(['markup', 'tableOfContents', 'startLevel'], n);
        }
      })
  );

  new Setting(secMarkup).setName('目录结束标题级别 (tableOfContents.endLevel)').addText((t) =>
    t
      .setValue(tocObj.endLevel !== undefined ? String(tocObj.endLevel) : '4')
      .onChange((v) => {
        const n = Number(v.trim());
        if (!Number.isNaN(n) && n >= 1 && n <= 6) {
          tocObj.endLevel = n;
          markUpdate(['markup', 'tableOfContents', 'endLevel'], n);
        }
      })
  );

  // --- Section 5: Site Params & Theme Appearance ---
  const secParams = createCollapsibleSection(container, '站点参数、首页卡片与主题展示开关 (params)', false);

  new Setting(secParams).setName('站点简介 (params.description)').addTextArea((a) => {
    a.inputEl.rows = 2;
    a.setValue(String(paramsObj.description ?? '')).onChange((v) => {
      paramsObj.description = v;
      markUpdate(['params', 'description'], v);
    });
  });

  new Setting(secParams).setName('作者 (params.author)').addText((t) =>
    t.setValue(String(paramsObj.author ?? '')).onChange((v) => {
      paramsObj.author = v;
      markUpdate(['params', 'author'], v);
    })
  );

  new Setting(secParams)
    .setName('SEO 关键词 (params.keywords)')
    .setDesc('逗号分隔')
    .addText((t) =>
      t
        .setValue(Array.isArray(paramsObj.keywords) ? paramsObj.keywords.map(String).join(', ') : '')
        .onChange((v) => {
          const arr = v
            .split(/[,，]/)
            .map((s) => s.trim())
            .filter(Boolean);
          paramsObj.keywords = arr;
          markUpdate(['params', 'keywords'], arr);
        })
    );

  new Setting(secParams).setName('默认明暗主题 (params.defaultTheme)').addDropdown((dd) =>
    dd
      .addOption('auto', 'auto (跟随系统)')
      .addOption('light', 'light (浅色)')
      .addOption('dark', 'dark (深色)')
      .setValue(String(paramsObj.defaultTheme ?? 'auto'))
      .onChange((v) => {
        paramsObj.defaultTheme = v;
        markUpdate(['params', 'defaultTheme'], v);
      })
  );

  new Setting(secParams).setName('日期格式 (params.DateFormat)').addText((t) =>
    t.setValue(String(paramsObj.DateFormat ?? '2006-01-02')).onChange((v) => {
      paramsObj.DateFormat = v.trim();
      markUpdate(['params', 'DateFormat'], v.trim());
    })
  );

  // HomeInfoParams (if present or user wants to set it)
  const homeInfo = ensureObj(paramsObj, 'homeInfoParams');
  new Setting(secParams).setName('首页欢迎标题 (homeInfoParams.Title)').addText((t) =>
    t.setValue(String(homeInfo.Title ?? '')).onChange((v) => {
      homeInfo.Title = v;
      markUpdate(['params', 'homeInfoParams', 'Title'], v);
    })
  );
  new Setting(secParams).setName('首页欢迎正文 (homeInfoParams.Content)').addTextArea((a) => {
    a.inputEl.rows = 2;
    a.setValue(String(homeInfo.Content ?? '')).onChange((v) => {
      homeInfo.Content = v;
      markUpdate(['params', 'homeInfoParams', 'Content'], v);
    });
  });

  // Boolean theme switches
  const toggleGrid = secParams.createDiv({ cls: 'hugo-toggle-grid' });
  for (const item of COMMON_BOOL_PARAMS) {
    // Show all toggles that already exist in params, plus core toggles
    const exists = item.key in paramsObj;
    const isCore = [
      'ShowToc',
      'TocOpen',
      'ShowReadingTime',
      'ShowWordCount',
      'ShowCodeCopyButtons',
      'ShowBreadCrumbs',
      'ShowPostNavLinks',
      'ShowShareButtons',
      'hideAuthor'
    ].includes(item.key);
    if (!exists && !isCore) continue;

    const lbl = toggleGrid.createEl('label', { cls: 'hugo-check-item' });
    const cb = lbl.createEl('input', { type: 'checkbox' });
    cb.checked = Boolean(paramsObj[item.key] === true);
    lbl.createSpan({ text: item.label });
    cb.addEventListener('change', () => {
      paramsObj[item.key] = cb.checked;
      markUpdate(['params', item.key], cb.checked);
    });
  }

  // Social icons array editor
  const socialIcons: Array<Record<string, unknown>> = Array.isArray(paramsObj.socialIcons)
    ? (paramsObj.socialIcons as Array<Record<string, unknown>>).map((s) => ({ ...s }))
    : [];
  const socialWrap = secParams.createDiv({ cls: 'hugo-mb' });
  socialWrap.createEl('h5', { text: '社交链接 (params.socialIcons)' });
  const socialList = socialWrap.createDiv({ cls: 'hugo-cfg-list' });
  const syncSocial = () => {
    paramsObj.socialIcons = socialIcons;
    markUpdate(['params', 'socialIcons'], socialIcons.map((s) => ({ ...s })));
  };
  const renderSocial = () => {
    socialList.empty();
    if (socialIcons.length === 0) {
      socialList.createDiv({ text: '无社交链接', cls: 'hugo-muted' });
    }
    socialIcons.forEach((entry, idx) => {
      const row = socialList.createDiv({ cls: 'hugo-kv-row' });
      const nIn = row.createEl('input', {
        type: 'text',
        value: String(entry.name ?? ''),
        placeholder: '平台名 (如 github)'
      });
      const uIn = row.createEl('input', {
        type: 'text',
        value: String(entry.url ?? ''),
        placeholder: '链接 URL'
      });
      const del = row.createEl('button', { text: '删', cls: 'hugo-btn-danger' });
      nIn.addEventListener('input', () => {
        entry.name = nIn.value.trim();
        syncSocial();
      });
      uIn.addEventListener('input', () => {
        entry.url = uIn.value.trim();
        syncSocial();
      });
      del.addEventListener('click', () => {
        socialIcons.splice(idx, 1);
        syncSocial();
        renderSocial();
      });
    });
  };
  renderSocial();
  const addSocialBtn = socialWrap.createEl('button', { text: '+ 添加社交链接' });
  addSocialBtn.addEventListener('click', () => {
    socialIcons.push({ name: '', url: '' });
    syncSocial();
    renderSocial();
  });

  // Extra theme params (universal support for any other Hugo theme's params)
  const extraParams: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(paramsObj)) {
    if (!HANDLED_PARAM_KEYS.has(k)) extraParams[k] = v;
  }
  if (Object.keys(extraParams).length > 0) {
    const extraSec = createCollapsibleSection(container, '其余主题参数 (params 扩展项)', false);
    renderRecursiveObjectEditor(extraSec, extraParams, ['params'], (path, val) => {
      markUpdate(path, val);
    });
  }

  // --- Section 6: Extra top-level config fields ---
  const extraTop: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(data)) {
    if (!HANDLED_MAIN_KEYS.has(k)) extraTop[k] = v;
  }
  const secExtra = createCollapsibleSection(container, '其他自定义顶层配置字段', false);
  renderRecursiveObjectEditor(secExtra, extraTop, [], (path, val) => {
    markUpdate(path, val);
  });

  // Bottom save bar
  new Setting(container)
    .addButton((b) =>
      b
        .setButtonText('保存全部配置修改')
        .setCta()
        .onClick(() => void doSave())
    );
}

// ==================== 2. I18N TRANSLATION TABLE EDITOR ====================
function renderI18nEditor(
  container: HTMLElement,
  format: ConfigFormat,
  options: VisualConfigEditorOptions
): void {
  let rawParsed: unknown;
  try {
    rawParsed = parseRawHugoData(options.rawContent, format);
  } catch (err) {
    container.createDiv({
      text: `i18n 语法错误：${err instanceof Error ? err.message : String(err)}`,
      cls: 'hugo-error-banner'
    });
    return;
  }

  interface I18nRow {
    id: string;
    isPlural: boolean;
    translation: string;
    one: string;
    other: string;
  }

  const rows: I18nRow[] = [];
  let isArrayStyle = Array.isArray(rawParsed);

  if (Array.isArray(rawParsed)) {
    for (const item of rawParsed) {
      if (!isPlainObject(item)) continue;
      const tr = item.translation;
      if (isPlainObject(tr)) {
        rows.push({
          id: String(item.id ?? ''),
          isPlural: true,
          translation: '',
          one: String(tr.one ?? ''),
          other: String(tr.other ?? '')
        });
      } else {
        rows.push({
          id: String(item.id ?? ''),
          isPlural: false,
          translation: String(tr ?? ''),
          one: '',
          other: ''
        });
      }
    }
  } else if (isPlainObject(rawParsed)) {
    for (const [id, tr] of Object.entries(rawParsed)) {
      if (isPlainObject(tr)) {
        rows.push({
          id,
          isPlural: true,
          translation: '',
          one: String(tr.one ?? ''),
          other: String(tr.other ?? '')
        });
      } else {
        rows.push({
          id,
          isPlural: false,
          translation: String(tr ?? ''),
          one: '',
          other: ''
        });
      }
    }
  }

  const topBar = container.createDiv({ cls: 'hugo-cfg-topbar' });
  topBar.createSpan({ text: `多语言文案可视化编辑：${options.filePath}`, cls: 'hugo-cfg-title' });
  const saveBtn = topBar.createEl('button', { text: '保存翻译', cls: 'mod-cta' });

  const listEl = container.createDiv({ cls: 'hugo-cfg-list' });

  const renderRows = () => {
    listEl.empty();
    rows.forEach((row, idx) => {
      const card = listEl.createDiv({ cls: 'hugo-list-row hugo-i18n-row' });
      const idIn = card.createEl('input', {
        type: 'text',
        value: row.id,
        placeholder: 'id (如 prev_page)'
      });
      idIn.addEventListener('input', () => (row.id = idIn.value.trim()));

      if (row.isPlural) {
        const oneIn = card.createEl('input', {
          type: 'text',
          value: row.one,
          placeholder: '单数 (one)'
        });
        const otherIn = card.createEl('input', {
          type: 'text',
          value: row.other,
          placeholder: '复数 (other)'
        });
        oneIn.addEventListener('input', () => (row.one = oneIn.value));
        otherIn.addEventListener('input', () => (row.other = otherIn.value));
      } else {
        const trIn = card.createEl('input', {
          type: 'text',
          value: row.translation,
          placeholder: '翻译文案'
        });
        trIn.addEventListener('input', () => (row.translation = trIn.value));
      }

      const modeBtn = card.createEl('button', {
        text: row.isPlural ? '切单文本' : '切复数'
      });
      modeBtn.addEventListener('click', () => {
        row.isPlural = !row.isPlural;
        renderRows();
      });

      const delBtn = card.createEl('button', { text: '删', cls: 'hugo-btn-danger' });
      delBtn.addEventListener('click', () => {
        rows.splice(idx, 1);
        renderRows();
      });
    });
  };
  renderRows();

  new Setting(container).addButton((b) =>
    b.setButtonText('+ 添加翻译项').onClick(() => {
      rows.push({ id: '', isPlural: false, translation: '', one: '', other: '' });
      renderRows();
    })
  );

  saveBtn.addEventListener('click', async () => {
    try {
      let outData: unknown;
      if (isArrayStyle && format === 'yaml') {
        outData = rows
          .filter((r) => r.id)
          .map((r) => ({
            id: r.id,
            translation: r.isPlural ? { one: r.one, other: r.other } : r.translation
          }));
      } else {
        const map: Record<string, unknown> = {};
        for (const r of rows) {
          if (!r.id) continue;
          map[r.id] = r.isPlural ? { one: r.one, other: r.other } : r.translation;
        }
        outData = map;
      }
      const serialized = serializeHugoConfig(outData, format);
      await options.onSave(serialized);
      new Notice(`已保存多语言文件：${options.filePath}`);
    } catch (err) {
      new Notice(`保存失败：${err instanceof Error ? err.message : String(err)}`);
    }
  });
}

// ==================== 3. GENERIC STRUCTURED YAML/TOML/JSON TREE EDITOR ====================
function renderGenericConfigTreeEditor(
  container: HTMLElement,
  initialData: Record<string, unknown>,
  format: ConfigFormat,
  options: VisualConfigEditorOptions
): void {
  const data = structuredClone(initialData);
  const updates: Array<{ path: string[]; value: unknown }> = [];

  const mark = (path: string[], val: unknown) => {
    const k = path.join('\x1f');
    const idx = updates.findIndex((u) => u.path.join('\x1f') === k);
    if (idx !== -1) updates.splice(idx, 1);
    updates.push({ path, value: val });
  };

  const topBar = container.createDiv({ cls: 'hugo-cfg-topbar' });
  topBar.createSpan({
    text: `通用配置树编辑：${options.filePath} (${format.toUpperCase()})`,
    cls: 'hugo-cfg-title'
  });
  const saveBtn = topBar.createEl('button', { text: '保存配置', cls: 'mod-cta' });

  const treeWrap = container.createDiv();
  renderRecursiveObjectEditor(treeWrap, data, [], mark);

  saveBtn.addEventListener('click', async () => {
    try {
      const next =
        updates.length > 0 ? patchHugoConfig(options.rawContent, format, updates) : options.rawContent;
      await options.onSave(next);
      updates.length = 0;
      new Notice(`已保存：${options.filePath}`);
    } catch (err) {
      new Notice(`保存失败：${err instanceof Error ? err.message : String(err)}`);
    }
  });
}

function renderRecursiveObjectEditor(
  container: HTMLElement,
  obj: Record<string, unknown>,
  basePath: string[],
  onUpdate: (path: string[], value: unknown) => void
): void {
  const render = () => {
    container.empty();
    const entries = Object.entries(obj);
    if (entries.length === 0) {
      container.createDiv({ text: '暂无字段', cls: 'hugo-muted hugo-mb' });
    }

    for (const [key, val] of entries) {
      const fullPath = [...basePath, key];

      if (isPlainObject(val)) {
        const sub = createCollapsibleSection(container, key, false);
        renderRecursiveObjectEditor(sub, val, fullPath, onUpdate);
      } else if (typeof val === 'boolean') {
        new Setting(container)
          .setName(key)
          .addToggle((t) =>
            t.setValue(val).onChange((next) => {
              obj[key] = next;
              onUpdate(fullPath, next);
            })
          )
          .addExtraButton((b) =>
            b
              .setIcon('trash')
              .setTooltip('删除字段')
              .onClick(() => {
                delete obj[key];
                onUpdate(fullPath, undefined);
                render();
              })
          );
      } else if (typeof val === 'number') {
        new Setting(container)
          .setName(key)
          .addText((t) =>
            t.setValue(String(val)).onChange((next) => {
              const n = Number(next.trim());
              if (!Number.isNaN(n) && next.trim() !== '') {
                obj[key] = n;
                onUpdate(fullPath, n);
              }
            })
          )
          .addExtraButton((b) =>
            b
              .setIcon('trash')
              .setTooltip('删除字段')
              .onClick(() => {
                delete obj[key];
                onUpdate(fullPath, undefined);
                render();
              })
          );
      } else if (Array.isArray(val) && val.every((x) => typeof x === 'string' || typeof x === 'number')) {
        new Setting(container)
          .setName(`${key} (列表，逗号分隔)`)
          .addText((t) =>
            t.setValue(val.map(String).join(', ')).onChange((next) => {
              const arr = next
                .split(/[,，]/)
                .map((s) => s.trim())
                .filter(Boolean);
              obj[key] = arr;
              onUpdate(fullPath, arr);
            })
          )
          .addExtraButton((b) =>
            b
              .setIcon('trash')
              .setTooltip('删除字段')
              .onClick(() => {
                delete obj[key];
                onUpdate(fullPath, undefined);
                render();
              })
          );
      } else if (Array.isArray(val)) {
        new Setting(container)
          .setName(`${key} (JSON 数组)`)
          .addTextArea((a) => {
            a.inputEl.rows = 2;
            a.setValue(JSON.stringify(val)).onChange((next) => {
              try {
                const parsed = JSON.parse(next);
                if (Array.isArray(parsed)) {
                  obj[key] = parsed;
                  onUpdate(fullPath, parsed);
                }
              } catch {
                // ignore invalid intermediate JSON
              }
            });
          });
      } else {
        new Setting(container)
          .setName(key)
          .addText((t) =>
            t.setValue(String(val ?? '')).onChange((next) => {
              obj[key] = next;
              onUpdate(fullPath, next);
            })
          )
          .addExtraButton((b) =>
            b
              .setIcon('trash')
              .setTooltip('删除字段')
              .onClick(() => {
                delete obj[key];
                onUpdate(fullPath, undefined);
                render();
              })
          );
      }
    }

    // Add new field row
    const addRow = container.createDiv({ cls: 'hugo-kv-row' });
    const kIn = addRow.createEl('input', { type: 'text', placeholder: '新增字段名 (key)' });
    const vIn = addRow.createEl('input', {
      type: 'text',
      placeholder: '值（支持 true/false/数字/JSON 数组）'
    });
    const addBtn = addRow.createEl('button', { text: '+ 添加字段' });
    addBtn.addEventListener('click', () => {
      const k = kIn.value.trim();
      if (!k) return;
      const parsedVal = parseSmartValue(vIn.value);
      obj[k] = parsedVal;
      onUpdate([...basePath, k], parsedVal);
      render();
    });
  };

  render();
}

function renderStringMapEditor(
  container: HTMLElement,
  opts: {
    title: string;
    keyPlaceholder: string;
    valPlaceholder: string;
    mapObj: Record<string, unknown>;
    onChange: (next: Record<string, string>) => void;
  }
): void {
  const wrap = container.createDiv({ cls: 'hugo-mb' });
  wrap.createEl('h5', { text: opts.title });
  const rows: Array<{ k: string; v: string }> = Object.entries(opts.mapObj).map(([k, v]) => ({
    k,
    v: typeof v === 'string' ? v : JSON.stringify(v)
  }));
  const listEl = wrap.createDiv({ cls: 'hugo-cfg-list' });

  const emit = () => {
    const out: Record<string, string> = {};
    for (const r of rows) {
      if (r.k.trim()) out[r.k.trim()] = r.v.trim();
    }
    opts.onChange(out);
  };

  const render = () => {
    listEl.empty();
    rows.forEach((r, idx) => {
      const row = listEl.createDiv({ cls: 'hugo-kv-row' });
      const kIn = row.createEl('input', { type: 'text', value: r.k, placeholder: opts.keyPlaceholder });
      const vIn = row.createEl('input', { type: 'text', value: r.v, placeholder: opts.valPlaceholder });
      const del = row.createEl('button', { text: '删', cls: 'hugo-btn-danger' });
      kIn.addEventListener('input', () => {
        r.k = kIn.value;
        emit();
      });
      vIn.addEventListener('input', () => {
        r.v = vIn.value;
        emit();
      });
      del.addEventListener('click', () => {
        rows.splice(idx, 1);
        emit();
        render();
      });
    });
  };
  render();

  const addBtn = wrap.createEl('button', { text: `+ 添加${opts.title.split(' ')[0]}` });
  addBtn.addEventListener('click', () => {
    rows.push({ k: '', v: '' });
    render();
  });
}

function createCollapsibleSection(
  parent: HTMLElement,
  title: string,
  openByDefault: boolean
): HTMLElement {
  const details = parent.createEl('details', { cls: 'hugo-cfg-section' });
  if (openByDefault) details.setAttr('open', '');
  details.createEl('summary', { text: title, cls: 'hugo-cfg-summary' });
  return details.createDiv({ cls: 'hugo-cfg-section-body' });
}

function parseSmartValue(raw: string): unknown {
  const s = raw.trim();
  if (s === 'true') return true;
  if (s === 'false') return false;
  if (s !== '' && /^-?\d+(?:\.\d+)?$/.test(s)) return Number(s);
  if ((s.startsWith('[') && s.endsWith(']')) || (s.startsWith('{') && s.endsWith('}'))) {
    try {
      return JSON.parse(s);
    } catch {
      return raw;
    }
  }
  return raw;
}
