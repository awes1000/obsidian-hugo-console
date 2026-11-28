#!/usr/bin/env bash
# Hugo Console Agent — One-Click Server Installer (systemd / Docker / External Hugo Docker)
# License: MIT | AI-Generated Project
#
# Usage (from cloned repo or remote curl):
#   curl -fsSL https://raw.githubusercontent.com/awes1000/obsidian-hugo-console/main/install-agent.sh | sudo bash
#   curl -fsSL https://raw.githubusercontent.com/awes1000/obsidian-hugo-console/main/install-agent.sh | sudo bash -s -- --mode docker --src /opt/blog/src --url https://sync.example.com
#   sudo ./install-agent.sh --mode docker-external-hugo --src /opt/blog/src --site /opt/blog/www --url https://sync.example.com
set -euo pipefail

REPO_URL="${HUGO_AGENT_REPO:-https://github.com/awes1000/obsidian-hugo-console.git}"
REPO_BRANCH="${HUGO_AGENT_BRANCH:-main}"
MODE="systemd" # systemd | docker | docker-external-hugo
INSTALL_DIR="/opt/hugo-console-agent"
DATA_DIR="/var/lib/hugo-console-agent"
ENV_FILE="/etc/hugo-console-agent.env"
SRC_DIR=""
SITE_DIR=""
PUBLIC_URL="https://sync.example.com"
PORT="8082"
HUGO_VERSION="0.146.0"

usage() {
  cat <<'EOF'
Hugo Console Agent 安装脚本

用法:
  install-agent.sh [选项]

选项:
  --mode <systemd|docker|docker-external-hugo>  部署模式（默认: systemd）
  --src <path>            宿主机 Hugo 站点源码目录（如 /opt/blog/src）
  --site <path>           宿主机 Hugo 站点发布目录（releases 模式，如 /opt/blog/www）
  --url <https://...>     公网同步入口地址（用于生成 Obsidian data.json 样板）
  --port <port>           监听端口（默认: 8082，仅绑定 127.0.0.1）
  --hugo-version <ver>    Docker 镜像内置 Hugo Extended 版本（默认: 0.146.0）
  --install-dir <path>    安装目录（默认: /opt/hugo-console-agent）
  --repo <git-url>        自定义源码仓库地址
  --branch <branch>       分支名（默认: main）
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
    --install-dir) INSTALL_DIR="$2"; shift 2 ;;
    --repo) REPO_URL="$2"; shift 2 ;;
    --branch) REPO_BRANCH="$2"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "ERROR: 未知参数 $1" >&2; usage; exit 2 ;;
  esac
done

case "$MODE" in
  systemd|docker|docker-external-hugo) ;;
  *) echo "ERROR: 不支持的 --mode: $MODE（可选: systemd | docker | docker-external-hugo）" >&2; exit 2 ;;
esac

TMP_WORK=""
cleanup() {
  if [ -n "$TMP_WORK" ] && [ -d "$TMP_WORK" ]; then
    rm -rf "$TMP_WORK"
  fi
}
trap cleanup EXIT

# Locate source repository (use local directory if already inside a checkout, else shallow clone)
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
  echo ">> 拉取源码 ($REPO_URL @ $REPO_BRANCH)..."
  git clone --depth 1 --branch "$REPO_BRANCH" "$REPO_URL" "$WORK_REPO"
fi

# Build standalone server.mjs bundle (prefer host Node 20+, fallback to Docker Node 22 container in docker modes)
build_server_bundle() {
  if [ -f "$WORK_REPO/packages/server/dist/server.mjs" ]; then
    echo ">> 复用已构建的 packages/server/dist/server.mjs"
    return 0
  fi

  if command -v node >/dev/null 2>&1; then
    local major
    major="$(node -p "process.versions.node.split('.')[0]")"
    if [ "$major" -ge 20 ]; then
      echo ">> 使用宿主机 Node $(node -v) 构建单文件 server.mjs..."
      (cd "$WORK_REPO" && npm ci --no-audit --no-fund && npm run build:shared && npm run build:server)
      return 0
    fi
  fi

  if command -v docker >/dev/null 2>&1; then
    echo ">> 宿主机未安装 Node 20+，使用临时 node:22-bookworm-slim 容器构建 server.mjs..."
    docker run --rm -v "$WORK_REPO:/work" -w /work node:22-bookworm-slim \
      sh -c "npm ci --no-audit --no-fund && npm run build:shared && npm run build:server"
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

  mkdir -p "$INSTALL_DIR" "$DATA_DIR"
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
    if [ -n "$SRC_DIR" ]; then
      sed -i "s|^HUGO_SRC_DIR=.*|HUGO_SRC_DIR=$SRC_DIR|" "$ENV_FILE"
    fi
    if [ -n "$SITE_DIR" ]; then
      sed -i "s|^HUGO_SITE_DIR=.*|HUGO_SITE_DIR=$SITE_DIR|" "$ENV_FILE"
    fi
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
  echo ">> 请检查 $ENV_FILE 中的 HUGO_SRC_DIR / HUGO_SITE_DIR / HUGO_PUBLIC_URL 是否符合你的环境。"

  set -a
  # shellcheck disable=SC1090
  . "$ENV_FILE"
  set +a
  node "$INSTALL_DIR/server.mjs" --print-plugin-config
  exit 0
fi

# ---------- Docker / External Hugo Docker Mode ----------
command -v docker >/dev/null 2>&1 || { echo "ERROR: Docker 模式需要安装 docker 与 docker compose" >&2; exit 1; }

mkdir -p "$INSTALL_DIR"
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
HUGO_PUBLIC_URL=$PUBLIC_URL
HUGO_CONSOLE_TOKEN=$TOKEN
HOST_HUGO_SRC_DIR=${SRC_DIR:-$INSTALL_DIR/blog-src}
HOST_HUGO_SITE_DIR=${SITE_DIR:-$INSTALL_DIR/blog-site}
EOF
  chmod 600 "$DOCKER_ENV"
  mkdir -p "${SRC_DIR:-$INSTALL_DIR/blog-src}" "${SITE_DIR:-$INSTALL_DIR/blog-site}"
  echo ">> 已生成 $DOCKER_ENV（64 位随机 Bearer Token 已写入，权限 0600）"
else
  echo ">> 保留已有 $DOCKER_ENV"
fi

echo ">> 启动 Docker Compose ($MODE)..."
(cd "$INSTALL_DIR" && docker compose up -d --build)

echo ""
echo ">> 容器已启动！正在输出 Obsidian 插件配置样板："
(cd "$INSTALL_DIR" && docker compose exec -T hugo-agent node /app/server.mjs --print-plugin-config)
