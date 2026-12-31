#!/usr/bin/env bash
# Non-destructively updates URL origins in ~/LeadGlut/.env (without printing secrets),
# rebuilds webglut-site, and selectively reloads ONLY leadglut-web.
# Never restarts or touches leadglut-whatsapp or live sessions.
set -euo pipefail

ROOT_DIR="${ROOT_DIR:-$HOME/LeadGlut}"
ENV_FILE="${ENV_FILE:-$ROOT_DIR/.env}"
TARGET_ORIGIN="${1:-https://leadglut.in}"
TARGET_ORIGIN="${TARGET_ORIGIN%/}"
TARGET_PM2_APP="${TARGET_PM2_APP:-leadglut-web}"
RELEASE_SCRIPT="${RELEASE_SCRIPT:-$ROOT_DIR/webglut-site/scripts/vm-release.sh}"
SKIP_HTTPS_CHECK="${SKIP_HTTPS_CHECK:-0}"

case "$TARGET_ORIGIN" in
  https://leadglut.in|https://www.leadglut.in|https://webglut.me|https://www.webglut.me) ;;
  *)
    echo "ERROR: Unsupported TARGET_ORIGIN: $TARGET_ORIGIN" >&2
    exit 2
    ;;
esac

if [ ! -f "$ENV_FILE" ]; then
  echo "ERROR: Env file not found: $ENV_FILE" >&2
  exit 1
fi

if [ "$SKIP_HTTPS_CHECK" != "1" ]; then
  code="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 6 "${TARGET_ORIGIN}/api/health/live" || echo "000")"
  if [ "$code" != "200" ]; then
    echo "ERROR: ${TARGET_ORIGIN}/api/health/live returned HTTP ${code}. Configure BigRock DNS + run apply-leadglut-in-ssl.sh first." >&2
    exit 1
  fi
fi

TS="$(date +%Y%m%d%H%M%S)"
cp -a "$ENV_FILE" "${ENV_FILE}.bak.${TS}"
chmod 600 "${ENV_FILE}.bak.${TS}"

python3 - <<PY
from pathlib import Path

env_path = Path("${ENV_FILE}")
target = "${TARGET_ORIGIN}"
raw = env_path.read_text()
lines = raw.splitlines()
origins = "https://leadglut.in,https://www.leadglut.in,https://www.webglut.me,https://webglut.me"
updates = {
    "APP_URL": target,
    "NEXT_PUBLIC_WHATSAPP_SERVER_URL": target,
    "FRONTEND_ORIGINS": origins,
}
seen = set()
out = []
for line in lines:
    if not line or line.lstrip().startswith("#") or "=" not in line:
        out.append(line)
        continue
    key, _val = line.split("=", 1)
    clean_key = key.strip()
    if clean_key in updates:
        out.append(f"{clean_key}={updates[clean_key]}")
        seen.add(clean_key)
    else:
        out.append(line)

for k, v in updates.items():
    if k not in seen:
        out.append(f"{k}={v}")

env_path.write_text("\n".join(out) + "\n")
print("Updated env URL keys (secrets untouched):", ", ".join(updates.keys()), "->", target)
PY

if [ "$TARGET_PM2_APP" != "none" ] && [ -f "$RELEASE_SCRIPT" ]; then
  export ROOT_DIR
  export TARGET_PM2_APP="leadglut-web"
  set -a
  . "$ENV_FILE"
  set +a
  bash "$RELEASE_SCRIPT"
fi
