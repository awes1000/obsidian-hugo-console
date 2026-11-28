#!/usr/bin/env sh
# Generic Linux installer for Hugo Console Agent
# Usage: sudo ./install.sh /path/to/server.mjs
set -eu

BUNDLE="${1:-./dist/server.mjs}"
INSTALL_DIR="/opt/hugo-console-agent"
ENV_FILE="/etc/hugo-console-agent.env"
UNIT_FILE="/etc/systemd/system/hugo-console-agent.service"

[ -f "$BUNDLE" ] || { echo "ERROR: server bundle not found: $BUNDLE" >&2; exit 1; }
command -v node >/dev/null || { echo "ERROR: Node.js 20+ is required" >&2; exit 1; }

NODE_MAJOR=$(node -p "process.versions.node.split('.')[0]")
if [ "$NODE_MAJOR" -lt 20 ]; then
  echo "ERROR: Node.js 20+ required, found $(node -v)" >&2
  exit 1
fi

mkdir -p "$INSTALL_DIR"
cp "$BUNDLE" "$INSTALL_DIR/server.mjs"
chmod 755 "$INSTALL_DIR/server.mjs"

if [ ! -f "$ENV_FILE" ]; then
  SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
  cp "$SCRIPT_DIR/env.example" "$ENV_FILE"
  TOKEN=$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")
  sed -i "s|replace-with-strong-random-token|$TOKEN|" "$ENV_FILE"
  chmod 600 "$ENV_FILE"
  echo "Created $ENV_FILE with generated Bearer token. Please edit HUGO_SRC_DIR and paths."
fi

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
cp "$SCRIPT_DIR/hugo-console-agent.service" "$UNIT_FILE"
systemctl daemon-reload
systemctl enable hugo-console-agent.service
systemctl restart hugo-console-agent.service

echo "Installed and started hugo-console-agent.service"
echo "Check status: systemctl status hugo-console-agent.service"
