# Obsidian Hugo Blog Console & Companion Server Agent

一套**通用、主题无关**的 **Obsidian Hugo 管理控制台插件 + 服务器端联动部署服务** Monorepo 项目。

## 特性亮点

- **通用 Hugo 兼容性**：
  - 自动探测 `hugo.{yaml,yml,toml,json}`、`config.{yaml,yml,toml,json}` 及 `config/_default/*` 多文件配置目录。
  - 自动识别站点栏目（`mainSections` / `content/*`）、`taxonomies`、`permalinks`、`timeZone` 与 `markup.goldmark.renderer.unsafe`。
  - 兼容读取 YAML（`---`）与 TOML（`+++`）Front Matter，内置 `Generic Hugo` 与 `PaperMod` 预设并保留任意第三方主题扩展字段。
- **分类归纳 Vault（覆盖站点全部可编辑内容）**：
  - `content/`：文章（支持 Page Bundle `YYYY-MM-DD-slug/index.md` 及历史扁平 `.md`）、独立页面与栏目 `_index.md`
  - `config/`：站点主配置与多环境配置目录（根级 `hugo.yaml`/`hugo.toml` 自动映射到服务端根目录）
  - `assets/`：自定义样式与 Pipes 资源
  - `i18n/`：多语言界面文案
  - `layouts/`：自定义模板与 Partial
  - `static/`：静态文件
  - `data/`：Hugo 数据文件
  - `archetypes/`：Hugo 原型模板
  - 严格隔离黑名单：`themes/`、`public/`、`resources/`、`.git/`、`.obsidian/`、`.trash/`、`node_modules/`。
- **Obsidian 控制台与编辑器增强**：
  - 5 分栏控制台：文章管理 / 页面与标签 / 站点与配置 / 同步中心 / 构建与版本。
  - 新建 Page Bundle 向导、可视化 Front Matter 编辑器、粘贴/拖入图片自动归入 Bundle 并规范化英文名、实时 Hugo 格式体检与一键修复、`.yaml/.toml/.json/.css/.html` 内置源码编辑器。
  - 同步基准保存在 `.obsidian/plugins/hugo-blog-console/sync-state.json`，绝不污染 Vault 目录；全纯 Web API 实现（`isDesktopOnly: false`），兼容桌面与移动端。
- **服务器端联动部署项目（Hugo Console Agent）**：
  - 打包为单个 `dist/server.mjs`（零外部运行时 `node_modules` 依赖，仅需 Node.js 20+）。
  - 支持 `directory` / `releases`（相对软链原子切换 + 重载 + 健康检查 + 失败自动回滚） / `command` 三种输出模式。
  - 内置 Git 自动快照与历史恢复。

## 目录结构

```text
obs/
├── packages/
│   ├── shared/     # 共享契约、路径安全映射、多格式配置解析、Front Matter、Permalink、Linter
│   ├── server/     # 服务器端联动服务（dist/server.mjs）与通用部署模板（deploy/）
│   └── plugin/     # Obsidian 插件源码与打包产物（main.js, manifest.json, styles.css）
├── package.json
└── vitest.config.ts
```

## 本地构建与测试

```powershell
# 安装依赖
npm install

# 全量构建（shared + server 单文件 + plugin main.js）
npm run build

# 全仓严格 TypeScript 类型检查
npm run typecheck

# 运行全部单元测试与端到端集成测试
npm test
```

## 本地联调验证指南（不触碰线上服务器）

### 1. 本地启动联动服务（支持无 Hugo 环境的 `HUGO_MOCK_BUILD=1` 模式）

```powershell
# 建议先复制一份 Hugo 站点目录到临时目录测试，避免改动原目录
$env:HUGO_SRC_DIR = "C:\path\to\your-local-hugo-copy"
$env:HUGO_CONSOLE_TOKEN = "local-dev-token"
$env:HUGO_OUTPUT_MODE = "releases"
$env:HUGO_SITE_DIR = "C:\path\to\temp-site-output"
$env:HUGO_MOCK_BUILD = "1"   # 本机已安装 hugo 时可改为 0

node packages\server\dist\server.mjs
```

### 2. 在本地测试 Obsidian Vault 中加载插件

1. 新建一个空文件夹作为测试 Vault，在 Obsidian 中打开。
2. 将以下 3 个文件复制到 `<你的测试 Vault>\.obsidian\plugins\hugo-blog-console\`：
   - `packages\plugin\main.js`
   - `packages\plugin\manifest.json`
   - `packages\plugin\styles.css`
3. 在 Obsidian 设置 → 第三方插件中启用 **Hugo Blog Console**。
4. 进入插件设置：
   - Server URL 填 `http://127.0.0.1:8082`
   - API Token 填 `local-dev-token`
   - 点击 **测试连接**（自动识别站点标题、配置格式、栏目与主题预设）
   - 点击 **一键应用 Vault 写作设置**
5. 点击左侧地球图标打开 **Hugo 控制台** → 切换到 **同步** 分栏 → 点击 **仅拉取远端 (初始化 Vault)**，即可把站点全部可编辑目录按文件夹分类同步到本地 Vault。

## 生产服务器部署模板

通用 Linux 服务器部署参考位于 `packages/server/deploy/`：
- `env.example`：完整环境变量说明
- `hugo-console-agent.service`：systemd 守护单元模板
- `nginx.conf.example` / `caddy.conf.example`：TLS 反代配置示例
- `install.sh`：通用安装脚本
