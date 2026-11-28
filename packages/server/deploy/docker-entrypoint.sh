#!/usr/bin/env sh
set -eu

umask "${UMASK:-0022}"

mkdir -p "${HUGO_SRC_DIR:-/blog/src}" \
         "${HUGO_SITE_DIR:-/blog/site}" \
         "${HUGO_DATA_DIR:-/data}"

# Avoid Git dubious ownership errors on host bind mounts inside Docker
git config --global --add safe.directory '*' >/dev/null 2>&1 || true

exec node /app/server.mjs "$@"
