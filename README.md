# Obsidian Hugo Blog Console & Companion Server Agent

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![AI Generated](https://img.shields.io/badge/Code-AI%20Generated-purple.svg)](#ai-生成声明)

> **AI 生成声明**：本项目（包括 Obsidian 插件、服务端联动 Agent、自动化测试与部署脚本）由 AI 辅助生成并经本地自动化测试与端到端联调验证。使用前请根据自身服务器与博客环境审阅配置并做好备份。本仓库基于 **[MIT License](./LICENSE)** 开源。

一套**通用、主题无关**的 **Obsidian Hugo 管理控制台插件 + 服务器端联动部署项目**。将任意现有 Obsidian 变成 Hugo 博客管理控制台与标准化写作编辑器，支持任意 Hugo 配置格式（YAML / TOML / JSON / `config/_default/`）以及裸机、Agent in Docker、Hugo in Docker 等多种部署形态。

---

## 核心特性

- **通用 Hugo 兼容性**：
  - 自动探测 `hugo.{yaml,yml,toml,json}`、`config.{yaml,yml,toml,json}` 及 `config/_default/*` 多文件配置目录。
  - 动态识别站点栏目（`mainSections` / `content/*`）、`taxonomies`、`permalinks`、`timeZone` 与 `markup.goldmark.renderer.unsafe`。
  - 兼容读写 YAML（`---`）与 TOML（`+++`）Front Matter，内置 `Generic Hugo` 与 `PaperMod` 预设并保留任意第三方主题扩展字段。
- **Vault 分类归纳（覆盖站点全部可编辑内容）**：
  - 按 `content/`、`config/`、`assets/`、`i18n/`、`layouts/`、`static/`、`data/`、`archetypes/` 文件夹清晰归纳，严格屏蔽 `themes/`、`public/`、`resources/`、`.git/`、`.obsidian/`、`.trash/`。
  - 支持在设置或控制台一键**隐藏与日常写作无关的目录与辅助页面**（不影响同步，随时可在控制台管理）。
- **Obsidian 控制台与编辑器增强**：
  - **5 分栏主控台**：文章管理（含仅本地可见、不同步到服务端的「回收站」分类与二次确认永久删除）/ 页面与标签 / 站点与配置 / 同步中心 / 构建与版本。
  - **写作体验**：Page Bundle 新建向导、Tags / Categories 下拉选择器（末项支持直接新建）、可视化 Front Matter 编辑、粘贴/拖入图片自动归入 Bundle 目录并规范化命名、实时 Hugo 语法体检与一键修复。
  - **全面可视化配置编辑器**：支持主站 `hugo.yaml/toml/json` 6 大分区可视化编辑（含菜单排序、Permalinks、Goldmark、Params 开关）、`i18n/` 翻译表及任意 YAML/TOML/JSON 结构化树，并可一键切换源码编辑。
  - **跨平台零污染**：纯 Web API 实现（`isDesktopOnly: false`），同步基准存放在 `.obsidian/plugins/hugo-blog-console/sync-state.json`，绝不污染 Vault 目录。
- **独立服务端 Agent（支持裸机 & Docker）**：
  - 单文件 `server.mjs`（零外部 `node_modules` 依赖），支持 `local`、`docker-exec`、`docker-run`、`command` 四种 Hugo 构建模式。
  - 支持 `directory` / `releases`（相对软链原子切换 + 健康检查 + 失败自动回滚）输出模式与 Git 自动快照回溯。
  - 部署完成后**自动生成 64 位随机 Bearer Token** 并输出可直接填入 Obsidian 插件 `data.json`（或一键粘贴导入）的配置样板。

---

## 快速部署

### 1. 服务端 Agent 部署（根目录一键安装脚本）

项目根目录提供独立安装脚本 [install-agent.sh](./install-agent.sh)，支持 **裸机 systemd**、**Docker 一体化（Agent + Hugo）** 与 **Hugo 独立 Docker 容器** 三种模式：

```bash
# 模式 A：Docker 一体化部署（推荐，镜像内含 Node 22 + Hugo Extended + Git）
curl -fsSL https://raw.githubusercontent.com/awes1000/obsidian-hugo-console/main/install-agent.sh \
  | sudo bash -s -- --mode docker --src /opt/blog/src --url https://sync.example.com

# 模式 B：Hugo 已运行在独立 Docker 容器中（Agent 通过 docker-exec 联动）
curl -fsSL https://raw.githubusercontent.com/awes1000/obsidian-hugo-console/main/install-agent.sh \
  | sudo bash -s -- --mode docker-external-hugo --src /opt/blog/src --site /opt/blog/www --url https://sync.example.com

# 模式 C：传统裸机 systemd 部署（需宿主机已装 Node 20+ 与 hugo）
curl -fsSL https://raw.githubusercontent.com/awes1000/obsidian-hugo-console/main/install-agent.sh \
  | sudo bash -s -- --mode systemd --src /opt/blog/src --site /opt/blog/www --url https://sync.example.com
```

安装完成后，脚本会自动打印生成的 **64 位随机密钥** 与 **Obsidian 插件 `data.json` 配置样板**。更多服务端部署与反向代理说明见 [packages/server/README.md](./packages/server/README.md)。

---

### 2. Obsidian 插件安装与初始化（来自 GitHub Releases）

1. 前往本仓库 **[Releases](https://github.com/awes1000/obsidian-hugo-console/releases)** 下载最新发行版（含 `main.js`、`manifest.json`、`styles.css` 或完整 zip 包）。
2. 将 `main.js`、`manifest.json`、`styles.css` 放入任意现有 Obsidian Vault 的 `.obsidian/plugins/hugo-blog-console/` 目录。
3. 在 Obsidian 设置 → 第三方插件中启用 **Hugo Blog Console**。
4. 二选一完成连接配置：
   - 将服务端输出的 JSON 样板直接写入 `.obsidian/plugins/hugo-blog-console/data.json` 后重载插件；
   - 或打开 **Hugo 控制台**（左侧地球图标），点击 **「粘贴配置样板一键导入」** → **「导入并拉取初始化 Vault」**，即可自动拉取全部可编辑目录开始写作。

更多插件使用说明见 [packages/plugin/README.md](./packages/plugin/README.md)。

---

## 本地开发、测试与独立打包

```powershell
# 安装依赖
npm install

# 全量构建与严格类型检查
npm run build
npm run typecheck

# 运行全部单元测试与服务端端到端集成测试
npm test

# 分离打包两个独立交付物
npm run package:plugin   # -> release/obsidian-hugo-blog-console/
npm run package:server   # -> release/hugo-console-agent/
npm run package:all      # 同时打包两端

# 本地隔离测试环境（支持 HUGO_MOCK_BUILD=1 无需本机安装 hugo）
npm run local:setup
npm run local:server
npm run local:verify
```

---

## AI 生成声明

本项目代码、测试套件、Docker 编排模板及文档均由 AI 辅助生成，遵循透明开源原则。

## 开源协议

本项目基于 [MIT License](./LICENSE) 开源。
