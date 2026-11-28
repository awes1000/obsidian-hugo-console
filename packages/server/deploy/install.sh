#!/usr/bin/env sh
# Generic Linux bare-metal installer for Hugo Console Agent
# Usage: sudo ./install.sh [path/to/server.mjs]
#
# Automatically generates a strong random Bearer Token (if not already set),
# starts hugo-console-agent.service, and prints the ready-to-paste Obsidian plugin `data.json` template.
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
BUNDLE="${1:-$SCRIPT_DIR/../server.mjs}"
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

mkdir -p "$INSTALL_DIR" "$DATA_DIR"
chmod 700 "$DATA_DIR"
cp "$BUNDLE" "$INSTALL_DIR/server.mjs"
chmod 755 "$INSTALL_DIR/server.mjs"

if [ ! -f "$ENV_FILE" ]; then
  cp "$SCRIPT_DIR/env.example" "$ENV_FILE"
  TOKEN=$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")
  sed -i "s|^HUGO_CONSOLE_TOKEN=.*|HUGO_CONSOLE_TOKEN=$TOKEN|" "$ENV_FILE"
  sed -i "s|^HUGO_DATA_DIR=.*|HUGO_DATA_DIR=$DATA_DIR|" "$ENV_FILE"
  chmod 600 "$ENV_FILE"
  echo ">> Created $ENV_FILE with generated random Bearer token."
  echo ">> Please review HUGO_SRC_DIR, HUGO_SITE_DIR, and HUGO_PUBLIC_URL in $ENV_FILE."
fi

cp "$SCRIPT_DIR/hugo-console-agent.service" "$UNIT_FILE"
systemctl daemon-reload
systemctl enable hugo-console-agent.service
systemctl restart hugo-console-agent.service

echo ""
echo ">> hugo-console-agent.service is installed and running."
echo ">> Generating Obsidian plugin connection template..."

# Load env and print ready-to-use Obsidian plugin data.json template
set -a
# shellcheck disable=SC1090
. "$ENV_FILE"
set +a
node "$INSTALL_DIR/server.mjs" --print-plugin-config
