# Domain Cutover Runbook: `webglut.me` -> `leadglut.in`

Live Azure VM (`leadglut-vm`): `98.70.48.223`
Target primary domain: `leadglut.in` / `www.leadglut.in`

> Keep `leadglut-whatsapp` uninterrupted during cutover. Because `webglut-site` SSR/API routes talk to `http://127.0.0.1:3101` over loopback, updating web SSL and `.env` does not require resetting WhatsApp sessions. Only add `https://leadglut.in,https://www.leadglut.in` to `FRONTEND_ORIGINS` before a scheduled window if direct browser CORS is needed.

## 1. BigRock DNS Records (`leadglut.in`)

In BigRock -> **Manage DNS** for `leadglut.in` (`dns1..4.bigrock.in`):

| Type | Host / Name | Value / Destination | TTL |
| --- | --- | --- | --- |
| `A` | `@` | `98.70.48.223` | `600` (minimum allowed) |
| `A` | `www` | `98.70.48.223` | `600` |
| `A` *(optional)* | `staging` | `98.70.48.223` | `600` |

Verify propagation before running Certbot:
```bash
node scripts/verify-domain-cutover.mjs --domain leadglut.in --ip 98.70.48.223
```

## 2. Azure VM Nginx & Let's Encrypt SSL (`leadglut-vm`)

1. Expand Nginx `server_name` in `/etc/nginx/sites-available/leadglut` to include `leadglut.in www.leadglut.in webglut.me www.webglut.me`.
2. Obtain & install HTTPS certificate cleanly:
```bash
sudo certbot --nginx -d leadglut.in -d www.leadglut.in -d webglut.me -d www.webglut.me --expand
sudo nginx -t && sudo systemctl reload nginx
```
3. Optional: Once HTTPS on `leadglut.in` is confirmed green, add a `301` redirect block in Nginx from `webglut.me` / `www.webglut.me` (keeping `/api/razorpay/webhook` accessible or updating Razorpay first) -> `https://leadglut.in$request_uri`.

## 3. Environment Variables (`/home/azureuser/LeadGlut/.env`)

Update ONLY after DNS + SSL verify `200`:
- `APP_URL=https://leadglut.in` (or `https://www.leadglut.in` if using `www` canonical)
- `NEXT_PUBLIC_WHATSAPP_SERVER_URL=https://leadglut.in`
- `FRONTEND_ORIGINS=https://leadglut.in,https://www.leadglut.in,https://www.webglut.me,https://webglut.me`
- Keep `AUTH_EMAIL_FROM=contact@webglut.in` until Zoho Mail domain verification (MX/SPF/DKIM) is completed for `leadglut.in`.

Then rebuild & selectively reload `leadglut-web`:
```bash
TARGET_PM2_APP="leadglut-web" bash ~/LeadGlut/webglut-site/scripts/vm-release.sh
```

## 4. External Dashboards Checklist

1. **Firebase Console -> Authentication -> Settings -> Authorized domains**:
   Add `leadglut.in` and `www.leadglut.in` (required before Google / Facebook / Email login works on `leadglut.in`).
2. **Google Cloud Console -> APIs & Services -> Credentials**:
   - Browser API Key HTTP referrers: add `https://leadglut.in/*` and `https://www.leadglut.in/*`.
   - OAuth 2.0 Web Client: add `https://leadglut.in` / `https://www.leadglut.in` to Authorized JavaScript origins if using custom domain sign-in.
3. **Meta / Facebook Developers**:
   Add `leadglut.in` and `www.leadglut.in` to App Domains / Site URL if using Facebook Login directly on custom domain.
4. **Razorpay Live Dashboard (Live Merchant Account)**:
   - **Account & Settings -> Business website details**: add `https://leadglut.in` (keep `https://webglut.in` approved until reviewed).
   - **Developers -> Webhooks**: add/update `https://leadglut.in/api/razorpay/webhook` with `payment.captured`, `payment.failed`, `order.paid`, `subscription.activated`, `subscription.charged`, `subscription.authenticated`, `subscription.pending`, `subscription.halted`, `subscription.cancelled`, `subscription.completed`, `subscription.paused`, `subscription.resumed`.
5. **GitHub Repository Settings (Variables & Secrets)**:
   Update `UPTIME_TARGET_URL` to `https://leadglut.in/api/health/live` after cutover.

## 5. Passkey Note

WebAuthn passkeys are cryptographically bound to the Relying Party ID (`rpId`). Passkeys saved on `webglut.me` will stay scoped to `webglut.me`; users signing in on `leadglut.in` can register fresh passkeys under `rpId: "leadglut.in"` without affecting Google, Password, or Phone OTP login.
