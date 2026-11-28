# Hugo Console Agent（独立服务端部署项目）

通用、轻量、零外部 `node_modules` 依赖的 Hugo 博客管理与 Obsidian 联动服务端。支持**裸机非特权 systemd**、**Agent+Hugo 一体化 Docker** 以及 **Hugo 独立 Docker 容器**等全部常见部署形态，且对 Hugo 版本保持**向上兼容**。

---

## 一、部署形态选择

| 场景 | 适用情况 | 推荐配置 |
|---|---|---|
| **1. Docker 一体化（推荐）** | 全新 Docker 部署，不暴露宿主机 `docker.sock` | `docker-compose.yml`（默认 `HUGO_VERSION=latest` 自动安装最新稳定版 Hugo Extended，向上兼容现代主题，也可指定具体版本锁定） |
| **2. Agent in Docker + Hugo 独立 Docker 容器** | Hugo 已在独立容器（如 `hugomods/hugo:exts`）运行 | `docker-compose.external-hugo.yml`（`HUGO_BUILD_MODE=docker-exec` + 容器内外路径映射） |
| **3. 宿主机非特权 systemd + 宿主机 Hugo** | 宿主机已安装 Node 20+ 与高版本 `hugo` | `hugo-console-agent.service` 默认以 `hugoconsole:hugoconsole` + `UMask=0022` 运行，无需 `root` 或 `docker.sock` |

---

## 二、生产级安全与迁移预检工具（内置 CLI）

`server.mjs` 内置生产迁移与运维诊断命令：

```bash
# 1. 生产环境预检（检查嵌套 .git / gitlink / .gitignore 完整性 / Hugo 版本 >= 主题 min_version / 目录权限）
node server.mjs --doctor

# 2. 若旧环境存在嵌套 content/.git，一键归档备份并重建统一根 Git 仓库（自动幂等合并 .gitignore）
node server.mjs --migrate-nested-git

# 3. 显式导出纯 JSON 配置样板（默认启动日志绝不打印明文 Token！）
node server.mjs --print-plugin-config --json
```

### 安全拉取凭据到本机剪贴板（不经过聊天/日志）
```powershell
# Windows PowerShell（推荐：直接拉入本机剪贴板，然后粘贴进 Obsidian「一键导入配置样板」）
ssh <你的服务器> "sudo cat /var/lib/hugo-console-agent/obsidian-plugin-data.json" | Set-Clipboard
```

---

## 三、反向代理与既有 WebDAV 迁移注意事项

请将 Agent 绑定在 `127.0.0.1:8082`，通过独立同步子域（如 `https://sync.example.com`）反代，详见 `deploy/nginx.conf.example` 与 `deploy/caddy.conf.example`：

1. **禁止在 `/api/v1/` 开启 `auth_basic`**：会拦截 Agent 所需的 `Authorization: Bearer <token>` 返回 `401`。
2. **禁止在 Nginx/OpenResty 层重复添加 `Access-Control-Allow-*` 响应头**：Agent 已原生输出完整 CORS 头并处理 `OPTIONS` 预检，重复头会导致 Obsidian 移动端 WebView 拒绝请求（如必须由反代托管 CORS，请设 `HUGO_DISABLE_CORS=1`）。
3. **方法白名单必须包含 `POST`**：`limit_except GET HEAD OPTIONS POST PUT DELETE { deny all; }`。
4. **保留 80 端口 `/.well-known/acme-challenge/`**：确保 Let's Encrypt 证书自动续期不受影响。
5. **相对软链通常无需 Reload**：`HUGO_OUTPUT_MODE=releases` 始终创建相对软链 `current -> releases/<UTC>`；静态 Web 服务未开启 `open_file_cache` 时切换即刻生效，**无需配置 `HUGO_RELOAD_CMD`**，也无需赋予 Agent `root` 或 `docker.sock` 权限。

---

## 四、从旧版 Remotely Save / WebDAV 迁移检查清单

1. 在旧 Obsidian Vault 完成最后一次同步，保留旧 Vault 作本地冷备（不要在旧 Vault 就地启用新插件）。
2. 固定源码 commit SHA 或 tag 构建/安装 Agent（`install-agent.sh --ref <sha|tag>`）。
3. 停用旧 WebDAV 与 inotify/watch 服务以及会 `mv` 替换整个 `SRC_DIR` 的旧发布脚本（避免覆盖 Obsidian 中修改的 `hugo.yaml` / `layouts/` 与 `.git`）。
4. 运行 `--doctor`；若检测到嵌套 `content/.git`，运行 `--migrate-nested-git` 自动备份归档并初始化统一根仓库。
5. 统一 `SRC_DIR`（不含只读 `themes/`）与 `SITE_DIR` 属主为 `hugoconsole:hugoconsole`，收紧权限为 `0755/0644`。
6. 新建一个空白 Obsidian Vault 安装插件，将服务端 `0600` 样板拉入剪贴板后一键导入并拉取初始化。
