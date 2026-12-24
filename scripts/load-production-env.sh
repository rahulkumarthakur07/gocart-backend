#!/usr/bin/env bash
# Load DATABASE_URL for SSH/cron jobs. cPanel keeps vars in the Node selector, not always in app/.env.
set -euo pipefail

DEPLOY_PATH="${DEPLOY_PATH:-/home/yetiwize/yeti-backend}"

if [ -n "${DATABASE_URL:-}" ]; then
  exit 0
fi

for candidate in \
  "${DEPLOY_PATH}/.env" \
  "${HOME}/nodevenv/yeti-backend/24/.env" \
  "${HOME}/.env.yeti-backend" \
  "${HOME}/.env"; do
  if [ -f "${candidate}" ]; then
    set -a
    # shellcheck disable=SC1090
    source "${candidate}"
    set +a
    if [ -n "${DATABASE_URL:-}" ]; then
      exit 0
    fi
  fi
done

if command -v cloudlinux-selector >/dev/null 2>&1; then
  CONFIG="$(cloudlinux-selector get --json --interpreter node --user "${USER}" --app-root yeti-backend 2>/dev/null || true)"
  if [ -n "${CONFIG}" ]; then
    export DATABASE_URL="$(printf '%s' "${CONFIG}" | node --input-type=module -e \
      "import { readFileSync } from 'node:fs'; const j=JSON.parse(readFileSync(0,'utf8')); const env=j?.env ?? j?.environment ?? {}; process.stdout.write(env.DATABASE_URL || '');")"
    export DIRECT_URL="${DIRECT_URL:-${DATABASE_URL}}"
  fi
fi

if [ -z "${DATABASE_URL:-}" ]; then
  echo "DATABASE_URL is not set. Add it in cPanel Node.js env or ${DEPLOY_PATH}/.env" >&2
  exit 1
fi