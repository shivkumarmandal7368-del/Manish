#!/bin/bash
# Run on VPS as root: bash vps-setup-msave-domain.sh
set -euo pipefail

DOMAIN="msave.store"
APP_DIR="/opt/gmail-pay"
DEPLOY_TAR="/tmp/gmail-pay-deploy.tar.gz"

echo "=== Gmail Pay domain setup: $DOMAIN ==="

# 1. Nginx config
cat > /etc/nginx/sites-available/gmail-pay <<'NGINX'
server {
    listen 80;
    server_name msave.store www.msave.store 151.247.197.242;

    root /opt/gmail-pay/artifacts/gmail-checker/dist/public;
    index index.html;

    location /api/ {
        proxy_pass http://127.0.0.1:8080;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 300s;
    }

    location / {
        try_files $uri $uri/ /index.html;
    }
}
NGINX

ln -sf /etc/nginx/sites-available/gmail-pay /etc/nginx/sites-enabled/gmail-pay
rm -f /etc/nginx/sites-enabled/default 2>/dev/null || true
nginx -t
systemctl reload nginx

# 2. Extract deploy tarball if present
if [ -f "$DEPLOY_TAR" ]; then
  echo "Extracting $DEPLOY_TAR ..."
  mkdir -p "$APP_DIR"
  tar -xzf "$DEPLOY_TAR" -C "$APP_DIR"
fi

# 3. PM2 restart with HTTPS cookie support
cd "$APP_DIR/artifacts/api-server"
export COOKIE_SECURE=true
export GMAIL_PAY_ADMIN_USERNAME=admin
export GMAIL_PAY_ADMIN_PASSWORD='GmailPay@2026Secure'
export PORT=8080

if pm2 describe gmail-pay-api >/dev/null 2>&1; then
  pm2 delete gmail-pay-api || true
fi

pm2 start dist/index.mjs --name gmail-pay-api \
  --cwd "$APP_DIR/artifacts/api-server" \
  --update-env \
  --env COOKIE_SECURE=true \
  --env GMAIL_PAY_ADMIN_USERNAME=admin \
  --env GMAIL_PAY_ADMIN_PASSWORD='GmailPay@2026Secure' \
  --env PORT=8080
pm2 save

# 4. SSL with certbot
if ! command -v certbot >/dev/null 2>&1; then
  apt-get update -qq
  DEBIAN_FRONTEND=noninteractive apt-get install -y -qq certbot python3-certbot-nginx
fi

certbot --nginx -d msave.store -d www.msave.store \
  --non-interactive --agree-tos --register-unsafely-without-email --redirect || {
  echo "Certbot failed — DNS shayad abhi propagate ho raha hai. 10 min baad dubara chalao:"
  echo "  certbot --nginx -d msave.store -d www.msave.store"
}

echo ""
echo "=== DONE ==="
echo "Signup:  https://msave.store/signup"
echo "Login:   https://msave.store/login"
echo "Admin:   https://msave.store/admin"
echo "Admin:   admin / GmailPay@2026Secure"
