#!/usr/bin/env bash
# Hugo Console Agent — Interactive One-Click Server Installer
# Supports: Docker All-in-One / External Hugo Docker / Bare-Metal systemd
# Automatically falls back to https://ghfast.top/ mirror when direct GitHub connectivity is poor.
# License: MIT | AI-Generated Project
#
# Quick Start (one command):
#   curl -fsSL https://raw.githubusercontent.com/awes1000/obsidian-hugo-console/main/install-agent.sh | sudo bash
# Mainland China mirror (thanks to ghfast.top):
#   curl -fsSL https://ghfast.top/https://raw.githubusercontent.com/awes1000/obsidian-hugo-console/main/install-agent.sh | sudo bash
set -euo pipefail

REPO_URL="${HUGO_AGENT_REPO:-https://github.com/awes1000/obsidian-hugo-console.git}"
REPO_BRANCH="${HUGO_AGENT_BRANCH:-main}"
GH_MIRROR_DEFAULT="${HUGO_GH_MIRROR:-https://ghfast.top/}"
MIRROR_PREF="auto" # auto | force | off
GH_PROXY=""
NPM_REGISTRY=""

MODE=""
INSTALL_DIR="/opt/hugo-console-agent"
DATA_DIR="/var/lib/hugo-console-agent"
ENV_FILE="/etc/hugo-console-agent.env"
SRC_DIR=""
SITE_DIR=""
PUBLIC_URL=""
PORT="8082"
HUGO_VERSION="0.146.0"
DOCKER_CONTAINER="hugo-builder"
NON_INTERACTIVE=0

usage() {
  cat <<'EOF'
Hugo Console Agent 交互式一键安装脚本

快速启动（推荐，脚本内交互选择部署模式）：
  curl -fsSL https://raw.githubusercontent.com/awes1000/obsidian-hugo-console/main/install-agent.sh | sudo bash

可选参数（非交互/自动化使用）：
  --mode <docker|docker-external-hugo|systemd>  直接指定部署模式
  --src <path>            宿主机 Hugo 站点源码目录（如 /opt/blog/src）
  --site <path>           宿主机 Hugo 站点发布目录（如 /opt/blog/www）
  --url <https://...>     公网同步入口地址（用于生成 Obsidian data.json 样板）
  --port <port>           监听端口（默认: 8082，仅绑定 127.0.0.1）
  --hugo-version <ver>    Docker 镜像内置 Hugo Extended 版本（默认: 0.146.0）
  --container <name>      外部 Hugo 容器名（docker-external-hugo 模式，默认: hugo-builder）
  --install-dir <path>    安装目录（默认: /opt/hugo-console-agent）
  --mirror                强制启用 ghfast.top GitHub 加速镜像
  --no-mirror             禁用镜像，强制直连 GitHub
  --yes                   跳过交互提示，使用默认值
  -h, --help              显示帮助
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --mode) MODE="$2"; shift 2 ;;
    --src) SRC_DIR="$2"; shift 2 ;;
    --site) SITE_DIR="$2"; shift 2 ;;
    --url) PUBLIC_URL="$2"; shift 2 ;;
    --port) PORT="$2"; shift 2 ;;
    --hugo-version) HUGO_VERSION="$2"; shift 2 ;;
    --container) DOCKER_CONTAINER="$2"; shift 2 ;;
    --install-dir) INSTALL_DIR="$2"; shift 2 ;;
    --mirror) MIRROR_PREF="force"; shift ;;
    --no-mirror) MIRROR_PREF="off"; shift ;;
    --yes|-y) NON_INTERACTIVE=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "ERROR: 未知参数 $1" >&2; usage; exit 2 ;;
  esac
done

# Read interactive user input safely from /dev/tty even when piped via `curl ... | sudo bash`
has_tty() {
  [ "$NON_INTERACTIVE" -eq 0 ] && [ -r /dev/tty ]
}

prompt_read() {
  local prompt="$1"
  local default_val="$2"
  local reply=""
  if has_tty; then
    printf "%s [%s]: " "$prompt" "$default_val" > /dev/tty
    IFS= read -r reply < /dev/tty || reply=""
  fi
  if [ -z "$reply" ]; then
    printf "%s" "$default_val"
  else
    printf "%s" "$reply"
  fi
}

# Interactive mode & configuration wizard
if [ -z "$MODE" ]; then
  if has_tty; then
    cat > /dev/tty <<'EOF'

====================================================================
  Hugo Console Agent 服务端一键安装向导
====================================================================
  请选择部署模式：
    1) Docker 一体化部署（推荐：镜像内置 Node 22 + Hugo Extended + Git）
    2) Docker + 外部独立 Hugo 容器（Agent 通过 docker-exec 调度已有 Hugo 容器）
    3) 宿主机裸机 systemd 部署（需宿主机已安装 Node 20+ 与 hugo）
====================================================================
EOF
    choice="$(prompt_read "请输入模式编号 (1/2/3)" "1")"
    case "$choice" in
      1|docker) MODE="docker" ;;
      2|docker-external-hugo) MODE="docker-external-hugo" ;;
      3|systemd) MODE="systemd" ;;
      *) echo "ERROR: 无效选项: $choice" >&2; exit 2 ;;
    esac
  else
    MODE="docker"
  fi
fi

case "$MODE" in
  systemd|docker|docker-external-hugo) ;;
  *) echo "ERROR: 不支持的 --mode: $MODE" >&2; exit 2 ;;
esac

if has_tty; then
  [ -n "$SRC_DIR" ] || SRC_DIR="$(prompt_read "宿主机 Hugo 站点源码目录" "/opt/blog/src")"
  if [ "$MODE" = "systemd" ] || [ "$MODE" = "docker-external-hugo" ]; then
    [ -n "$SITE_DIR" ] || SITE_DIR="$(prompt_read "宿主机 Hugo 站点发布目录 (releases 模式)" "/opt/blog/www")"
  fi
  [ -n "$PUBLIC_URL" ] || PUBLIC_URL="$(prompt_read "公网同步入口地址（用于生成 Obsidian 配置样板）" "https://sync.example.com")"
  if [ "$MODE" = "docker" ]; then
    HUGO_VERSION="$(prompt_read "Docker 内置 Hugo Extended 版本" "$HUGO_VERSION")"
  elif [ "$MODE" = "docker-external-hugo" ]; then
    DOCKER_CONTAINER="$(prompt_read "外部 Hugo 容器名称" "$DOCKER_CONTAINER")"
  fi
else
  [ -n "$SRC_DIR" ] || SRC_DIR="/opt/blog/src"
  [ -n "$SITE_DIR" ] || SITE_DIR="/opt/blog/www"
  [ -n "$PUBLIC_URL" ] || PUBLIC_URL="https://sync.example.com"
fi

# Detect GitHub connectivity and enable ghfast.top mirror when direct connection is poor
detect_github_mirror() {
  if [ "$MIRROR_PREF" = "off" ]; then
    GH_PROXY=""
    return 0
  fi

  local use_mirror=0
  if [ "$MIRROR_PREF" = "force" ]; then
    use_mirror=1
  else
    echo ">> 检测 GitHub 连通性..."
    if command -v curl >/dev/null 2>&1; then
      if curl -fsSI --connect-timeout 4 --max-time 6 "https://github.com" >/dev/null 2>&1 \
        && curl -fsSI --connect-timeout 4 --max-time 6 "https://raw.githubusercontent.com/awes1000/obsidian-hugo-console/main/README.md" >/dev/null 2>&1; then
        echo ">> GitHub 直连正常。"
      else
        use_mirror=1
      fi
    fi
  fi

  if [ "$use_mirror" -eq 1 ]; then
    GH_PROXY="${GH_MIRROR_DEFAULT%/}/"
    NPM_REGISTRY="https://registry.npmmirror.com"
    echo ""
    echo ">> 检测到 GitHub 直连较慢或不可达，已自动切换至加速镜像: ${GH_PROXY}"
    echo ">> 特别致谢 ghfast.top 镜像站提供者，感谢为开源社区提供稳定的 GitHub 加速服务！"
    echo ""
  fi
}

TMP_WORK=""
cleanup() {
  if [ -n "$TMP_WORK" ] && [ -d "$TMP_WORK" ]; then
    rm -rf "$TMP_WORK"
  fi
}
trap cleanup EXIT

detect_github_mirror

# Locate source repository (reuse local checkout if invoked locally, otherwise shallow clone via direct or mirror)
SCRIPT_DIR=""
if [ -n "${BASH_SOURCE[0]:-}" ] && [ -f "${BASH_SOURCE[0]}" ]; then
  SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
fi

if [ -n "$SCRIPT_DIR" ] && [ -f "$SCRIPT_DIR/packages/server/package.json" ]; then
  WORK_REPO="$SCRIPT_DIR"
  echo ">> 检测到本地仓库目录: $WORK_REPO"
else
  command -v git >/dev/null 2>&1 || { echo "ERROR: 需要 git 以拉取服务端源码" >&2; exit 1; }
  TMP_WORK="$(mktemp -d)"
  WORK_REPO="$TMP_WORK/repo"
  CLONE_URL="${GH_PROXY}${REPO_URL}"
  echo ">> 拉取源码 ($CLONE_URL @ $REPO_BRANCH)..."
  git clone --depth 1 --branch "$REPO_BRANCH" "$CLONE_URL" "$WORK_REPO"
fi

# Build standalone server.mjs bundle (prefer host Node 20+, fallback to Docker Node 22 container)
build_server_bundle() {
  if [ -f "$WORK_REPO/packages/server/dist/server.mjs" ]; then
    echo ">> 复用已构建的 packages/server/dist/server.mjs"
    return 0
  fi

  local npm_flags="--no-audit --no-fund"
  if [ -n "$NPM_REGISTRY" ]; then
    npm_flags="$npm_flags --registry=$NPM_REGISTRY"
  fi

  if command -v node >/dev/null 2>&1; then
    local major
    major="$(node -p "process.versions.node.split('.')[0]")"
    if [ "$major" -ge 20 ]; then
      echo ">> 使用宿主机 Node $(node -v) 构建单文件 server.mjs..."
      (cd "$WORK_REPO" && npm ci $npm_flags && npm run build:shared && npm run build:server)
      return 0
    fi
  fi

  if command -v docker >/dev/null 2>&1; then
    echo ">> 使用临时 node:22-bookworm-slim 容器构建 server.mjs..."
    docker run --rm -v "$WORK_REPO:/work" -w /work node:22-bookworm-slim \
      sh -c "npm ci $npm_flags && npm run build:shared && npm run build:server"
    return 0
  fi

  echo "ERROR: 需要 Node.js 20+（systemd 模式）或 Docker（docker 模式）来构建 server.mjs" >&2
  exit 1
}

generate_token() {
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex 32
  elif command -v node >/dev/null 2>&1; then
    node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
  else
    od -An -tx1 -N32 /dev/urandom | tr -d ' \n'
  fi
}

build_server_bundle
BUNDLE="$WORK_REPO/packages/server/dist/server.mjs"
DEPLOY_DIR="$WORK_REPO/packages/server/deploy"
[ -f "$BUNDLE" ] || { echo "ERROR: 构建失败，未找到 $BUNDLE" >&2; exit 1; }

if [ "$MODE" = "systemd" ]; then
  command -v node >/dev/null 2>&1 || { echo "ERROR: systemd 模式需要宿主机安装 Node.js 20+" >&2; exit 1; }
  NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]")"
  [ "$NODE_MAJOR" -ge 20 ] || { echo "ERROR: 需要 Node.js 20+，当前为 $(node -v)" >&2; exit 1; }

  mkdir -p "$INSTALL_DIR" "$DATA_DIR" "$SRC_DIR" "$SITE_DIR"
  chmod 700 "$DATA_DIR"
  cp "$BUNDLE" "$INSTALL_DIR/server.mjs"
  chmod 755 "$INSTALL_DIR/server.mjs"

  if [ ! -f "$ENV_FILE" ]; then
    cp "$DEPLOY_DIR/env.example" "$ENV_FILE"
    TOKEN="$(generate_token)"
    sed -i "s|^HUGO_CONSOLE_TOKEN=.*|HUGO_CONSOLE_TOKEN=$TOKEN|" "$ENV_FILE"
    sed -i "s|^HUGO_CONSOLE_PORT=.*|HUGO_CONSOLE_PORT=$PORT|" "$ENV_FILE"
    sed -i "s|^HUGO_PUBLIC_URL=.*|HUGO_PUBLIC_URL=$PUBLIC_URL|" "$ENV_FILE"
    sed -i "s|^HUGO_DATA_DIR=.*|HUGO_DATA_DIR=$DATA_DIR|" "$ENV_FILE"
    sed -i "s|^HUGO_SRC_DIR=.*|HUGO_SRC_DIR=$SRC_DIR|" "$ENV_FILE"
    sed -i "s|^HUGO_SITE_DIR=.*|HUGO_SITE_DIR=$SITE_DIR|" "$ENV_FILE"
    chmod 600 "$ENV_FILE"
    echo ">> 已生成 $ENV_FILE（64 位随机 Bearer Token 已写入，权限 0600）"
  else
    echo ">> 保留已有配置文件 $ENV_FILE"
  fi

  cp "$DEPLOY_DIR/hugo-console-agent.service" /etc/systemd/system/hugo-console-agent.service
  systemctl daemon-reload
  systemctl enable hugo-console-agent.service
  systemctl restart hugo-console-agent.service

  echo ""
  echo ">> hugo-console-agent.service 已安装并运行！"
  set -a
  # shellcheck disable=SC1090
  . "$ENV_FILE"
  set +a
  node "$INSTALL_DIR/server.mjs" --print-plugin-config
  exit 0
fi

# ---------- Docker / External Hugo Docker Mode ----------
command -v docker >/dev/null 2>&1 || { echo "ERROR: Docker 模式需要安装 docker 与 docker compose" >&2; exit 1; }

mkdir -p "$INSTALL_DIR" "$SRC_DIR"
if [ -n "$SITE_DIR" ]; then
  mkdir -p "$SITE_DIR"
fi

cp "$BUNDLE" "$INSTALL_DIR/server.mjs"
cp "$DEPLOY_DIR/Dockerfile" "$INSTALL_DIR/Dockerfile"
cp "$DEPLOY_DIR/docker-entrypoint.sh" "$INSTALL_DIR/docker-entrypoint.sh"
chmod +x "$INSTALL_DIR/docker-entrypoint.sh"

if [ "$MODE" = "docker-external-hugo" ]; then
  cp "$DEPLOY_DIR/docker-compose.external-hugo.yml" "$INSTALL_DIR/docker-compose.yml"
else
  cp "$DEPLOY_DIR/docker-compose.yml" "$INSTALL_DIR/docker-compose.yml"
fi

DOCKER_ENV="$INSTALL_DIR/.env"
if [ ! -f "$DOCKER_ENV" ]; then
  TOKEN="$(generate_token)"
  cat > "$DOCKER_ENV" <<EOF
HUGO_VERSION=$HUGO_VERSION
GH_PROXY=$GH_PROXY
HUGO_PUBLIC_URL=$PUBLIC_URL
HUGO_CONSOLE_TOKEN=$TOKEN
HOST_HUGO_SRC_DIR=$SRC_DIR
HOST_HUGO_SITE_DIR=${SITE_DIR:-$INSTALL_DIR/blog-site}
HUGO_DOCKER_CONTAINER=$DOCKER_CONTAINER
EOF
  chmod 600 "$DOCKER_ENV"
  echo ">> 已生成 $DOCKER_ENV（64 位随机 Bearer Token 已写入，权限 0600）"
else
  echo ">> 保留已有 $DOCKER_ENV"
fi

echo ">> 启动 Docker Compose ($MODE)..."
(cd "$INSTALL_DIR" && docker compose up -d --build)

echo ""
echo ">> 容器已启动！正在输出 Obsidian 插件配置样板："
(cd "$INSTALL_DIR" && docker compose exec -T hugo-agent node /app/server.mjs --print-plugin-config)
