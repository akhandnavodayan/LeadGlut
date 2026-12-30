# LeadGlut Security Access, Firewall & Edge Hardening Inventory

## 1. Minimum-Access Secret & Service Matrix

| Credential / Env Var | Exact Service | Minimum Required Scope | Never Allowed To Do |
| --- | --- | --- | --- |
| `MONGODB_URI` / `MONGODB_DB` | MongoDB Atlas M0 (`leadglut`) | Single DB user scoped to `readWrite` on database `leadglut` only (never `atlasAdmin` / `root`) | Cross-DB cluster admin or unauthenticated bind |
| `FIREBASE_PRIVATE_KEY` + `FIREBASE_CLIENT_EMAIL` | Firebase Admin SDK | Custom token minting, ID token verification, Auth user updates, Firestore backup/fallback | Billing/IAM project owner mutation |
| `RAZORPAY_KEY_ID` / `RAZORPAY_KEY_SECRET` | Razorpay Checkout & Orders | Order creation (`orders.create`) + server verification fetch (`orders.fetch`, `payments.fetch`) | Payouts / fund transfers / refunds without manual dashboard approval |
| `RAZORPAY_WEBHOOK_SECRET` | Razorpay Webhooks | Raw-body `HMAC-SHA256` verification only | Making API calls |
| `ZOHO_APP_PASSWORD` | Zoho Mail SMTP | Single-mailbox SMTP App Password scoped to transactional mail only (never account login password) | Admin panel / mailbox settings |
| `INTEGRATION_ENCRYPTION_KEYS` | Keyring cipher (`lib/client-email.js`) | AES-256-GCM encryption of user SMTP/SMS/Instagram credentials on server | Client-side bundle exposure |
| `MEDIA_SIGNING_SECRET` | Signed Upload URLs (`lib/object-storage.js`) | Short-lived (`15m`) HMAC URL signing & verification for `/api/media/*` | Session cookie signing |
| `NEXT_PUBLIC_FIREBASE_*` | Firebase Client SDK | Intentionally public web app config; restrict in Google Cloud Console by HTTP referrer (`webglut.me/*`, `www.webglut.me/*`) | Server privilege bypass |

## 2. Origin Isolation & Firewall / Outbound Egress Rules (`leadglut-vm`)

1. **Zero direct exposure of backend processes**:
   - Next.js binds strictly to `127.0.0.1:3000`.
   - WhatsApp / Google Messages / Instagram worker binds strictly to `127.0.0.1:3101`.
   - Only Nginx listens on public ports `80` (HTTP -> HTTPS 301 redirect + ACME challenge) and `443` (HTTPS TLS + security headers + request rate limits).
2. **Azure NSG / VM `ufw` Inbound Allowlist**:
   - Allow TCP `80`, `443` from `Internet` (or Cloudflare proxy IP ranges if Cloudflare orange cloud is turned on later).
   - Restrict TCP `22` (SSH) to your trusted admin IP/bastion (`key-only`, `PasswordAuthentication no`).
   - Block all direct external access to `3000`, `3001`, `3101`, `6379` (local Redis), `27017`.
3. **Outbound Egress Allowlist (`443`, `27017`, `465`/`587`, `53`, `123`)**:
   - MongoDB Atlas (`*.mongodb.net:27017`)
   - Firebase / Google Identity (`identitytoolkit.googleapis.com`, `securetoken.googleapis.com`, `fcm.googleapis.com`, `www.googleapis.com:443`)
   - Razorpay (`api.razorpay.com:443`)
   - Zoho Mail (`smtp.zoho.in:465` / `587`)
   - Overpass / Nominatim discovery (`overpass-api.de`, `nominatim.openstreetmap.org:443`)
   - Cloudflare R2 / S3 backups (`*.r2.cloudflarestorage.com:443` when enabled)
   - Security updates & NTP/DNS (`53`, `123`, Ubuntu apt mirrors)
   - All arbitrary private metadata IPs (`169.254.169.254`) and RFC1918 CIDRs are blocked in application code (`lib/ssrf-guard.js`).

## 3. Container Signing & Deployment Provenance

- **Current deployment (`leadglut-vm`)**: Runs directly via Node.js 22 + PM2 + Nginx (`scripts/vm-release.sh`) verified by CI (`npx tsc --noEmit`, `npm run lint`, `npm run secret:scan`, `npm test`, `npm run build`).
- **If migrating to Docker / OCI registries later**: Enable keyless Sigstore `cosign sign` + `cosign verify` against GitHub OIDC (`id-token: write`) on every pushed image tag before deploying, and never embed `.env` inside images (`docker-compose.yml` passes runtime env files only and runs non-root).
