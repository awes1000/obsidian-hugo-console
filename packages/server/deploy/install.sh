#!/usr/bin/env sh
# Generic Linux bare-metal installer for standalone Hugo Console Agent release
# Usage: sudo ./install.sh [path/to/server.mjs] [--print-token]
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
BUNDLE=""
PRINT_TOKEN=0
SERVICE_USER="${HUGO_SERVICE_USER:-hugoconsole}"

for arg in "$@"; do
  case "$arg" in
    --print-token) PRINT_TOKEN=1 ;;
    *) [ -z "$BUNDLE" ] && BUNDLE="$arg" ;;
  esac
done

[ -n "$BUNDLE" ] || BUNDLE="$SCRIPT_DIR/../server.mjs"
[ -f "$BUNDLE" ] || BUNDLE="$SCRIPT_DIR/../dist/server.mjs"

INSTALL_DIR="/opt/hugo-console-agent"
DATA_DIR="/var/lib/hugo-console-agent"
ENV_FILE="/etc/hugo-console-agent.env"
UNIT_FILE="/etc/systemd/system/hugo-console-agent.service"

[ -f "$BUNDLE" ] || { echo "ERROR: server bundle not found: $BUNDLE" >&2; exit 1; }
command -v node >/dev/null || { echo "ERROR: Node.js 20+ is required" >&2; exit 1; }

NODE_MAJOR=$(node -p "process.versions.node.split('.')[0]")
if [ "$NODE_MAJOR" -lt 20 ]; then
  echo "ERROR: Node.js 20+ required, found $(node -v)" >&2
  exit 1
fi

if ! id -u "$SERVICE_USER" >/dev/null 2>&1; then
  useradd --system --no-create-home --shell /usr/sbin/nologin "$SERVICE_USER"
fi

mkdir -p "$INSTALL_DIR" "$DATA_DIR"
chown -R "$SERVICE_USER:$SERVICE_USER" "$DATA_DIR"
chmod 700 "$DATA_DIR"
cp "$BUNDLE" "$INSTALL_DIR/server.mjs"
chmod 755 "$INSTALL_DIR/server.mjs"

if [ ! -f "$ENV_FILE" ]; then
  cp "$SCRIPT_DIR/env.example" "$ENV_FILE"
  TOKEN=$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")
  sed -i "s|^HUGO_CONSOLE_TOKEN=.*|HUGO_CONSOLE_TOKEN=$TOKEN|" "$ENV_FILE"
  sed -i "s|^HUGO_DATA_DIR=.*|HUGO_DATA_DIR=$DATA_DIR|" "$ENV_FILE"
  chown "$SERVICE_USER:$SERVICE_USER" "$ENV_FILE"
  chmod 600 "$ENV_FILE"
  echo ">> Created $ENV_FILE with generated random Bearer token (0600)."
fi

sed "s|^User=.*|User=$SERVICE_USER|; s|^Group=.*|Group=$SERVICE_USER|" \
  "$SCRIPT_DIR/hugo-console-agent.service" > "$UNIT_FILE"
systemctl daemon-reload
systemctl enable hugo-console-agent.service
systemctl restart hugo-console-agent.service

set -a
# shellcheck disable=SC1090
. "$ENV_FILE"
set +a

echo ">> Running preflight doctor check..."
su -s /bin/sh "$SERVICE_USER" -c "node '$INSTALL_DIR/server.mjs' --doctor" || true

echo ">> Installed and started hugo-console-agent.service (user=$SERVICE_USER)."
echo ">> Plugin config template (0600): $DATA_DIR/obsidian-plugin-data.json"
echo ">> Pull safely to local clipboard: ssh <host> 'sudo cat $DATA_DIR/obsidian-plugin-data.json' | Set-Clipboard"

if [ "$PRINT_TOKEN" -eq 1 ]; then
  su -s /bin/sh "$SERVICE_USER" -c "node '$INSTALL_DIR/server.mjs' --print-plugin-config"
fi
