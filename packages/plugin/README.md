# Hugo Blog Console（独立 Obsidian 插件）

将任意现有 Obsidian 变成通用 Hugo 博客管理控制台与标准化写作编辑器（兼容桌面端与移动端，`isDesktopOnly: false`）。

## 3 步安装到现有 Obsidian 并初始化

1. **安装插件文件**：
   将以下 3 个文件复制到你的 Obsidian Vault 插件目录 `<Vault>/.obsidian/plugins/hugo-blog-console/`：
   - `main.js`
   - `manifest.json`
   - `styles.css`
2. **写入连接配置（二选一）**：
   - **方式 A（直接写入配置文件）**：将服务端部署完成后给出的 JSON 配置样板直接保存为 `<Vault>/.obsidian/plugins/hugo-blog-console/data.json`，然后在 Obsidian 设置 → 第三方插件中启用 **Hugo Blog Console**。
   - **方式 B（Obsidian 内一键导入）**：先启用 **Hugo Blog Console**，打开左侧地球图标（Hugo 控制台）或进入插件设置，点击 **「粘贴配置样板一键导入」**，粘贴服务端输出的 JSON。
3. **拉取初始化**：
   点击 **「导入并拉取初始化 Vault」**（或进入同步分栏点击 **仅拉取远端**），插件将自动应用推荐写作设置并将站点全部可编辑内容按 `content/`、`config/`、`assets/`、`i18n/`、`layouts/`、`static/`、`data/`、`archetypes/` 分类拉取到本地。

## 配置文件样板 (`data.json`)

```json
{
  "serverUrl": "https://sync.example.com",
  "apiToken": "粘贴服务端部署完成后生成的 64 位随机密钥",
  "defaultSection": "posts",
  "frontMatterPreset": "generic",
  "usePageBundle": true,
  "includeDateInSlug": true,
  "timeZone": "Asia/Shanghai",
  "autoSyncOnSave": false,
  "autoSyncDebounceMs": 5000,
  "autoBuildAfterSync": true,
  "interceptImagePaste": true,
  "registerCodeFileView": true,
  "hideNonWritingFiles": false,
  "hiddenNonWritingFolders": ["config", "assets", "i18n", "layouts", "static", "data", "archetypes"],
  "hideAuxiliaryContentPages": false
}
```
