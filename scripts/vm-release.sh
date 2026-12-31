#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="${ROOT_DIR:-$HOME/LeadGlut}"
WEB_DIR="${WEB_DIR:-$ROOT_DIR/webglut-site}"
PREV_NEXT_DIR="${PREV_NEXT_DIR:-$ROOT_DIR/.next-prev}"
FAILED_NEXT_DIR="${FAILED_NEXT_DIR:-$ROOT_DIR/.next-failed}"
HEALTH_WEB_URL="${HEALTH_WEB_URL:-http://127.0.0.1:3000/api/health}"
WEB_BASE_URL="${WEB_BASE_URL:-$(printf '%s' "$HEALTH_WEB_URL" | sed -E 's#(https?://[^/]+).*#\1#')}"
HEALTH_WA_URL="${HEALTH_WA_URL:-http://127.0.0.1:3101/health}"
SKIP_WA_HEALTH="${SKIP_WA_HEALTH:-0}"
CANARY_SMOKE_ROUTES="${CANARY_SMOKE_ROUTES:-/ /api/health/live /api/flags /api/health}"
HEALTH_ATTEMPTS="${HEALTH_ATTEMPTS:-15}"
HEALTH_SLEEP_SEC="${HEALTH_SLEEP_SEC:-2}"
SKIP_BUILD="${SKIP_BUILD:-0}"
TARGET_PM2_APP="${TARGET_PM2_APP:-leadglut-web}"
NODE_OPTIONS="${NODE_OPTIONS:---max-old-space-size=900 --dns-result-order=ipv4first}"
export NODE_OPTIONS
BUILD_CMD="${BUILD_CMD:-npm run build}"
if [ -n "${RESTART_CMD:-}" ]; then
  :
elif [ "$TARGET_PM2_APP" = "all" ] || [ -z "$TARGET_PM2_APP" ]; then
  RESTART_CMD="pm2 startOrRestart $ROOT_DIR/ecosystem.config.js --update-env && pm2 save"
else
  # Default strictly to leadglut-web so live leadglut-whatsapp Chromium sessions remain uninterrupted
  RESTART_CMD="pm2 startOrRestart $ROOT_DIR/ecosystem.config.js --only $TARGET_PM2_APP --update-env && pm2 save"
fi

check_health_once() {
  curl -fsS --max-time 4 "$HEALTH_WEB_URL" | grep -q '"ok":true' || return 1
  if [ "$SKIP_WA_HEALTH" != "1" ] && [ -n "$HEALTH_WA_URL" ]; then
    curl -fsS --max-time 4 "$HEALTH_WA_URL" | grep -q '"ok":true' || return 1
  fi
  for route in $CANARY_SMOKE_ROUTES; do
    code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "${WEB_BASE_URL}${route}" || echo "000")"
    if [ "$code" != "200" ]; then
      echo "[CANARY] Smoke route $route returned HTTP $code" >&2
      return 1
    fi
  done
  return 0
}

wait_for_health() {
  local i=1
  while [ "$i" -le "$HEALTH_ATTEMPTS" ]; do
    if check_health_once >/dev/null 2>&1; then
      return 0
    fi
    sleep "$HEALTH_SLEEP_SEC"
    i=$((i + 1))
  done
  return 1
}

rollback_release() {
  echo "[ROLLBACK] New release failed health verification ($HEALTH_WEB_URL / $HEALTH_WA_URL)." >&2
  if [ -d "$PREV_NEXT_DIR" ]; then
    rm -rf "$FAILED_NEXT_DIR"
    if [ -d "$WEB_DIR/.next" ]; then
      mv "$WEB_DIR/.next" "$FAILED_NEXT_DIR"
    fi
    cp -a "$PREV_NEXT_DIR" "$WEB_DIR/.next"
    echo "[ROLLBACK] Restored previous .next build from $PREV_NEXT_DIR." >&2
    bash -c "$RESTART_CMD" >&2 || true
    if wait_for_health; then
      echo "[ROLLBACK] Previous build recovered and passed health checks." >&2
    else
      echo "[ROLLBACK] WARNING: Rolled-back build also failed health checks." >&2
    fi
  else
    echo "[ROLLBACK] No previous .next snapshot found at $PREV_NEXT_DIR." >&2
  fi
}

cd "$WEB_DIR"

if [ -d "$WEB_DIR/.next" ]; then
  rm -rf "$PREV_NEXT_DIR"
  cp -a "$WEB_DIR/.next" "$PREV_NEXT_DIR"
  echo "[RELEASE] Saved previous build snapshot to $PREV_NEXT_DIR."
fi

if [ "$SKIP_BUILD" != "1" ]; then
  if [ "$BUILD_CMD" = "npm run build" ]; then
    LOCK_HASH="$(sha256sum package-lock.json 2>/dev/null | awk '{print $1}' || true)"
    PREV_LOCK_HASH="$(cat "$ROOT_DIR/.web-lock.sha256" 2>/dev/null || true)"
    if [ ! -d node_modules/eslint ] || ! node_modules/.bin/tsc --version >/dev/null 2>&1 || [ "$LOCK_HASH" != "$PREV_LOCK_HASH" ]; then
      npm install --no-audit --no-fund
      if [ -n "$LOCK_HASH" ]; then
        printf '%s\n' "$LOCK_HASH" > "$ROOT_DIR/.web-lock.sha256"
      fi
    fi
    if [ ! -d whatsapp-server/node_modules ]; then
      npm --prefix whatsapp-server install --no-audit --no-fund
    fi
  fi
  if ! bash -c "$BUILD_CMD"; then
    rollback_release
    exit 1
  fi
fi

# Purge any stale ISR/route-cache HTML written by the previous server process during `next build`
# so clients never receive HTML pointing to deleted JS chunk hashes.
rm -rf "$WEB_DIR/.next/server/route-cache" "$WEB_DIR/.next/cache/fetch-cache"

bash -c "$RESTART_CMD"

if ! wait_for_health; then
  rollback_release
  exit 1
fi

echo "[RELEASE] Health check passed cleanly on new deploy."
