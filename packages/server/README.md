# Hugo Console Agent（独立服务端部署项目）

通用、轻量、零外部 `node_modules` 依赖的 Hugo 博客管理与 Obsidian 联动服务端。支持**裸机 systemd**、**Agent+Hugo 一体化 Docker** 以及 **Hugo 独立 Docker 容器**等全部常见部署形态。

---

## 一、部署形态选择

| 场景 | 适用情况 | 推荐配置 |
|---|---|---|
| **1. Docker 一体化（推荐）** | 全新 Docker 部署，不暴露宿主机 `docker.sock` | `docker-compose.yml`（镜像内含 Node 22 + Hugo Extended + Git，通过共享卷相对软链给 Nginx/OpenResty/Caddy 提供静态文件） |
| **2. Agent in Docker + Hugo 独立 Docker 容器** | Hugo 已在独立容器（如 `hugomods/hugo`）运行 | `docker-compose.external-hugo.yml`（`HUGO_BUILD_MODE=docker-exec` + 容器内外路径映射 `HUGO_DOCKER_SRC_DIR` / `HUGO_DOCKER_OUTPUT_DIR`） |
| **3. 宿主机 Agent + Hugo 独立容器 / 按需容器** | 宿主机直接跑 systemd，Hugo 用容器构建 | `HUGO_BUILD_MODE=docker-exec` 或 `HUGO_BUILD_MODE=docker-run` |
| **4. 传统裸机（systemd + 宿主机 Hugo）** | 服务器已安装 Node 20+ 与 `hugo` 二进制 | `sudo ./deploy/install.sh` |

---

## 二、Docker 快速部署（自动生成随机密钥与插件配置样板）

```bash
# 1. 指定你的 Hugo 站点目录与公网同步域名
export HOST_HUGO_SRC_DIR=/opt/blog/src
export HUGO_PUBLIC_URL=https://sync.example.com
export HUGO_VERSION=0.146.0

# 2. 构建并启动（HUGO_CONSOLE_TOKEN 默认 AUTO，将自动生成 64 位随机密钥并持久化在 /data/auth-token）
docker compose up -d --build

# 3. 查看自动生成的随机密钥与 Obsidian 插件 data.json 填写样板
docker compose logs hugo-agent

# 后续随时重新打印插件配置样板（例如配置手机/平板 Obsidian 时）
docker compose exec hugo-agent node /app/server.mjs --print-plugin-config
```

> **关于跨容器软链**：`HUGO_OUTPUT_MODE=releases` 模式下，Agent 始终创建**相对软链** `current -> releases/<UTC>`，因此无论静态 Web 容器（Nginx / OpenResty / Caddy）把该卷挂载到什么路径（例如 `/www/blog-site`），均直接生效且无需绝对路径对齐。

---

## 三、裸机 systemd 部署

```bash
sudo ./deploy/install.sh ./server.mjs
```

安装脚本会自动：
1. 生成 64 位随机 Bearer Token 并写入权限为 `0600` 的 `/etc/hugo-console-agent.env`；
2. 安装并启动 `hugo-console-agent.service`；
3. 自动输出完整的 Obsidian 插件 **`data.json` 配置样板**（同时写入 `/var/lib/hugo-console-agent/obsidian-plugin-data.json`）。

---

## 四、反向代理（TLS）

请将 Agent 绑定在 `127.0.0.1:8082`，使用独立子域名（如 `https://sync.example.com`）挂接反向代理：
- Nginx / OpenResty 参考：`deploy/nginx.conf.example`
- Caddy 参考：`deploy/caddy.conf.example`
