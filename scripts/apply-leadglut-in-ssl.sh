#!/usr/bin/env bash
# Zero-downtime Nginx + Certbot SSL installer for leadglut.in & www.leadglut.in.
# Keeps webglut.me working cleanly during transition and creates an isolated
# Let's Encrypt certificate (`--cert-name leadglut.in`) so renewals stay
# independent of webglut.me.
set -euo pipefail

if [ "${EUID:-$(id -u)}" -ne 0 ]; then
  echo "Run with sudo: sudo bash $0 [--redirect-legacy]" >&2
  exit 1
fi

REDIRECT_LEGACY=0
CHECK_DNS=1
TARGET_DOMAIN="${TARGET_DOMAIN:-leadglut.in}"
WWW_DOMAIN="www.${TARGET_DOMAIN}"
CANONICAL_ORIGIN="${CANONICAL_ORIGIN:-https://${TARGET_DOMAIN}}"
VM_IP="${VM_IP:-98.70.48.223}"
NGINX_SITE="${NGINX_SITE:-/etc/nginx/sites-available/leadglut}"
WEBROOT="${WEBROOT:-/var/www/html}"
LE_LIVE_DIR="${LE_LIVE_DIR:-/etc/letsencrypt/live}"
CERTBOT_BIN="${CERTBOT_BIN:-certbot}"
NGINX_BIN="${NGINX_BIN:-nginx}"
RELOAD_NGINX_CMD="${RELOAD_NGINX_CMD:-systemctl reload nginx}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DNS_CHECK_SCRIPT="${DNS_CHECK_SCRIPT:-${SCRIPT_DIR}/verify-domain-cutover.mjs}"

for arg in "$@"; do
  case "$arg" in
    --redirect-legacy) REDIRECT_LEGACY=1 ;;
    --skip-dns-check) CHECK_DNS=0 ;;
    *)
      echo "Unknown option: $arg (supported: --redirect-legacy, --skip-dns-check)" >&2
      exit 2
      ;;
  esac
done

if [ ! -f "$NGINX_SITE" ]; then
  echo "ERROR: Missing Nginx site config: $NGINX_SITE" >&2
  exit 1
fi

if [ "$CHECK_DNS" -eq 1 ] && [ -f "$DNS_CHECK_SCRIPT" ]; then
  echo "=== 1. Verifying DNS A records for $TARGET_DOMAIN & $WWW_DOMAIN -> $VM_IP ==="
  node -e "
    import('node:dns/promises').then(async ({ default: dns }) => {
      for (const host of ['${TARGET_DOMAIN}', '${WWW_DOMAIN}']) {
        const addrs = await dns.resolve4(host).catch(() => []);
        if (!addrs.includes('${VM_IP}')) {
          console.error('DNS_NOT_READY:', host, '->', addrs, 'expected', '${VM_IP}');
          process.exit(1);
        }
        console.log('DNS_OK:', host, '->', addrs.join(', '));
      }
    });
  "
fi

TS="$(date +%Y%m%d%H%M%S)"
BACKUP_FILE="${NGINX_SITE}.bak.domain.${TS}"
cp -a "$NGINX_SITE" "$BACKUP_FILE"
echo "Backup saved: $BACKUP_FILE"

restore_backup() {
  echo "Restoring Nginx backup from $BACKUP_FILE..." >&2
  cp -a "$BACKUP_FILE" "$NGINX_SITE"
  "$NGINX_BIN" -t && eval "$RELOAD_NGINX_CMD" || true
}

mkdir -p "$WEBROOT"

echo "=== 2. Preparing ACME HTTP-01 challenge for $TARGET_DOMAIN & $WWW_DOMAIN ==="
if [ ! -d "${LE_LIVE_DIR}/${TARGET_DOMAIN}" ]; then
  # Temporarily allow port-80 challenge traffic for leadglut.in without disturbing webglut.me
  python3 - <<PY
import re
from pathlib import Path
p = Path("${NGINX_SITE}")
src = p.read_text()
pat = r'(listen\s+\[::\]:80;\s*\n\s*server_name\s+)([^;]+)(;)'
def repl(m):
    names = m.group(2).split()
    for d in ["${TARGET_DOMAIN}", "${WWW_DOMAIN}"]:
        if d not in names:
            names.append(d)
    return m.group(1) + " ".join(names) + m.group(3)
updated, n = re.subn(pat, repl, src, count=1)
if n == 0:
    raise SystemExit("Could not locate port 80 server_name block in " + str(p))
p.write_text(updated)
PY
  if ! "$NGINX_BIN" -t; then
    restore_backup
    exit 1
  fi
  eval "$RELOAD_NGINX_CMD"

  echo "=== 3. Issuing isolated Let's Encrypt certificate for $TARGET_DOMAIN & $WWW_DOMAIN ==="
  if ! "$CERTBOT_BIN" certonly \
    --webroot -w "$WEBROOT" \
    --cert-name "$TARGET_DOMAIN" \
    -d "$TARGET_DOMAIN" \
    -d "$WWW_DOMAIN" \
    --non-interactive \
    --agree-tos \
    --keep-until-expiring; then
    restore_backup
    exit 1
  fi
fi

SSL_OPT_INCLUDE=""
if [ -f /etc/letsencrypt/options-ssl-nginx.conf ]; then
  SSL_OPT_INCLUDE="    include /etc/letsencrypt/options-ssl-nginx.conf;"
fi
SSL_DH_LINE=""
if [ -f /etc/letsencrypt/ssl-dhparams.pem ]; then
  SSL_DH_LINE="    ssl_dhparam /etc/letsencrypt/ssl-dhparams.pem;"
fi

write_proxy_routes() {
  cat <<'EOF'
    server_tokens off;
    client_max_body_size 2m;
    limit_conn leadglut_conn 40;
    limit_conn_status 429;

    add_header Strict-Transport-Security "max-age=300; includeSubDomains" always;
    add_header X-Content-Type-Options "nosniff" always;

    location ^~ /.well-known/acme-challenge/ {
        root /var/www/html;
    }

    location ~* /\.(env|git|hg|svn|htaccess)|/(wp-admin|wp-login\.php|xmlrpc\.php|phpMyAdmin) {
        return 404;
    }

    location ^~ /storage/ {
        return 403;
    }

    location = /api/whatsapp/status {
        proxy_pass http://127.0.0.1:3101;
        proxy_http_version 1.1;
        proxy_set_header Accept-Encoding "";
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto https;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;
        proxy_read_timeout 180s;
        proxy_buffering off;
        add_header Strict-Transport-Security "max-age=300; includeSubDomains" always;
        add_header X-Content-Type-Options "nosniff" always;
    }

    location = /api/events/stream {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Accept-Encoding "";
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto https;
        proxy_set_header Connection "";
        proxy_read_timeout 3600s;
        proxy_buffering off;
        proxy_cache off;
        chunked_transfer_encoding on;
        add_header Strict-Transport-Security "max-age=300; includeSubDomains" always;
        add_header X-Content-Type-Options "nosniff" always;
    }

    location ^~ /_next/static/ {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Accept-Encoding "";
        proxy_set_header Host $host;
        add_header Cache-Control "public, max-age=31536000, immutable" always;
        add_header Strict-Transport-Security "max-age=300; includeSubDomains" always;
        add_header X-Content-Type-Options "nosniff" always;
    }

    location ~ ^/api/auth/ {
        limit_req_dry_run on;
        limit_req zone=leadglut_auth burst=20 nodelay;
        limit_req_status 429;
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Accept-Encoding "";
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto https;
    }

    location / {
        limit_req_dry_run on;
        limit_req zone=leadglut_api burst=40 nodelay;
        limit_req_status 429;
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Accept-Encoding "";
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto https;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;
        proxy_read_timeout 180s;
    }
EOF
}

echo "=== 4. Writing dual-cert HTTPS config in $NGINX_SITE (redirect_legacy=$REDIRECT_LEGACY) ==="
{
  cat <<EOF
map \$http_upgrade \$connection_upgrade {
    default upgrade;
    ''      close;
}

limit_req_zone \$binary_remote_addr zone=leadglut_api:10m rate=20r/s;
limit_req_zone \$binary_remote_addr zone=leadglut_auth:10m rate=30r/m;
limit_conn_zone \$binary_remote_addr zone=leadglut_conn:10m;

server {
    listen 80;
    listen [::]:80;
    server_name ${TARGET_DOMAIN} ${WWW_DOMAIN} webglut.me www.webglut.me;
    server_tokens off;

    location ^~ /.well-known/acme-challenge/ {
        root /var/www/html;
    }

    location / {
EOF
  if [ "$REDIRECT_LEGACY" -eq 1 ]; then
    echo "        return 301 ${CANONICAL_ORIGIN}\$request_uri;"
  else
    echo "        return 301 https://\$host\$request_uri;"
  fi
  cat <<EOF
    }
}

server {
    listen [::]:443 ssl http2 ipv6only=on;
    listen 443 ssl http2;
    server_name ${TARGET_DOMAIN} ${WWW_DOMAIN};

    ssl_certificate ${LE_LIVE_DIR}/${TARGET_DOMAIN}/fullchain.pem;
    ssl_certificate_key ${LE_LIVE_DIR}/${TARGET_DOMAIN}/privkey.pem;
${SSL_OPT_INCLUDE}
${SSL_DH_LINE}
EOF
  write_proxy_routes
  echo "}"

  if [ -d "${LE_LIVE_DIR}/webglut.me" ]; then
    cat <<EOF

server {
    listen [::]:443 ssl http2;
    listen 443 ssl http2;
    server_name webglut.me www.webglut.me;

    ssl_certificate ${LE_LIVE_DIR}/webglut.me/fullchain.pem;
    ssl_certificate_key ${LE_LIVE_DIR}/webglut.me/privkey.pem;
${SSL_OPT_INCLUDE}
${SSL_DH_LINE}
EOF
    if [ "$REDIRECT_LEGACY" -eq 1 ]; then
      cat <<EOF
    server_tokens off;
    add_header Strict-Transport-Security "max-age=300; includeSubDomains" always;
    add_header X-Content-Type-Options "nosniff" always;

    # Keep Razorpay webhook reachable directly on webglut.me during transition
    location = /api/razorpay/webhook {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Accept-Encoding "";
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto https;
    }

    location / {
        return 301 ${CANONICAL_ORIGIN}\$request_uri;
    }
EOF
    else
      write_proxy_routes
    fi
    echo "}"
  fi
} > "$NGINX_SITE"

if ! "$NGINX_BIN" -t; then
  restore_backup
  exit 1
fi

eval "$RELOAD_NGINX_CMD"
echo "=== 5. SSL + Nginx applied cleanly for $TARGET_DOMAIN & $WWW_DOMAIN ==="
