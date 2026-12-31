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

Run the prepared idempotent SSL installer (uses webroot HTTP-01 + creates an isolated `--cert-name leadglut.in` cert so renewals never break if `webglut.me` expires later):
```bash
ssh -t leadglut-vm "sudo bash ~/LeadGlut/webglut-site/scripts/apply-leadglut-in-ssl.sh"
```
(Add `--redirect-legacy` once verified to `301`-redirect `webglut.me` -> `https://leadglut.in`.)

## 3. Environment Variables (`/home/azureuser/LeadGlut/.env`) & Selective Rebuild

After `https://leadglut.in/api/health/live` returns HTTP `200`, switch `.env` URLs safely (backing up `.env`, leaving secrets & `AUTH_EMAIL_FROM=contact@webglut.in` intact, and rebuilding/reloading ONLY `leadglut-web` without touching `leadglut-whatsapp`):
```bash
ssh leadglut-vm "bash ~/LeadGlut/webglut-site/scripts/switch-primary-domain.sh https://leadglut.in"
```
- Note: Keep `AUTH_EMAIL_FROM=contact@webglut.in` until Zoho Mail domain verification (MX/SPF/DKIM) is completed for `leadglut.in`.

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
