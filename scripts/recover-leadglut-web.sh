#!/usr/bin/env bash
# Non-destructive recovery script strictly for leadglut-web.
# Never modifies .env*, live databases, WhatsApp/Instagram/Google Messages sessions,
# and never restarts, stops, or kills leadglut-whatsapp.
set -euo pipefail

ROOT_DIR="${ROOT_DIR:-$HOME/LeadGlut}"
WEB_DIR="${WEB_DIR:-$ROOT_DIR/webglut-site}"
PM2_CMD="${PM2_CMD:-pm2}"
CHECK_NGINX_CMD="${CHECK_NGINX_CMD:-sudo -n nginx -t}"
HEALTH_LIVE_URL="${HEALTH_LIVE_URL:-http://127.0.0.1:3000/api/health/live}"
HEALTH_URL="${HEALTH_URL:-http://127.0.0.1:3000/api/health}"
WA_HEALTH_URL="${WA_HEALTH_URL:-http://127.0.0.1:3101/health}"
HEALTH_ATTEMPTS="${HEALTH_ATTEMPTS:-15}"
HEALTH_SLEEP_SEC="${HEALTH_SLEEP_SEC:-2}"
CHECK_ONLY=0

for arg in "$@"; do
  case "$arg" in
    --check-only) CHECK_ONLY=1 ;;
    *)
      echo "Unknown option: $arg (supported: --check-only)" >&2
      exit 2
      ;;
  esac
done

echo "=== 1. PM2 Process Status (read-only) ==="
"$PM2_CMD" status || true

echo "=== 2. Nginx Configuration Check ==="
if eval "$CHECK_NGINX_CMD" >/tmp/leadglut-nginx-test.log 2>&1; then
  cat /tmp/leadglut-nginx-test.log
else
  echo "INFO: Could not run non-interactive nginx -t (sudo password may be required in interactive shell)."
  cat /tmp/leadglut-nginx-test.log || true
fi
rm -f /tmp/leadglut-nginx-test.log

echo "=== 3. Loopback Service Health ==="
live_code="$(curl -sS -o /tmp/leadglut-live-check.json -w '%{http_code}' --max-time 5 "$HEALTH_LIVE_URL" || echo "000")"
echo "$HEALTH_LIVE_URL -> HTTP $live_code"
cat /tmp/leadglut-live-check.json 2>/dev/null || true
echo ""
rm -f /tmp/leadglut-live-check.json

wa_code="$(curl -sS -o /tmp/leadglut-wa-check.json -w '%{http_code}' --max-time 5 "$WA_HEALTH_URL" || echo "000")"
echo "$WA_HEALTH_URL -> HTTP $wa_code (leadglut-whatsapp left untouched)"
rm -f /tmp/leadglut-wa-check.json

if [ "$CHECK_ONLY" -eq 1 ]; then
  if [ "$live_code" = "200" ]; then
    exit 0
  fi
  exit 1
fi

if [ ! -f "$WEB_DIR/.next/BUILD_ID" ]; then
  echo "ERROR: $WEB_DIR/.next/BUILD_ID is missing. Build cleanly first with memory cap:" >&2
  echo "  cd $WEB_DIR && NODE_OPTIONS='--max-old-space-size=900 --dns-result-order=ipv4first' npm run build" >&2
  exit 1
fi

echo "=== 4. Flush Stale Route/Fetch Cache & Restart ONLY leadglut-web ==="
rm -rf "$WEB_DIR/.next/server/route-cache" "$WEB_DIR/.next/cache/fetch-cache"

if [ -f "$ROOT_DIR/ecosystem.config.js" ]; then
  "$PM2_CMD" startOrRestart "$ROOT_DIR/ecosystem.config.js" --only leadglut-web --update-env
else
  "$PM2_CMD" restart leadglut-web --update-env
fi

rm -rf "$WEB_DIR/.next/server/route-cache"

echo "=== 5. Waiting for $HEALTH_LIVE_URL ==="
attempt=1
recovered=0
while [ "$attempt" -le "$HEALTH_ATTEMPTS" ]; do
  probe_code="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 5 "$HEALTH_LIVE_URL" || echo "000")"
  if [ "$probe_code" = "200" ]; then
    recovered=1
    break
  fi
  sleep "$HEALTH_SLEEP_SEC"
  attempt=$((attempt + 1))
done

if [ "$recovered" -ne 1 ]; then
  echo "ERROR: leadglut-web did not return HTTP 200 at $HEALTH_LIVE_URL after $HEALTH_ATTEMPTS attempts." >&2
  "$PM2_CMD" logs leadglut-web --lines 25 --nostream || true
  exit 1
fi

echo "=== 6. Recovery Verified (leadglut-web healthy; leadglut-whatsapp untouched) ==="
curl -fsS --max-time 5 "$HEALTH_LIVE_URL" && echo ""
curl -sS --max-time 8 "$HEALTH_URL" || true
echo ""
"$PM2_CMD" status
