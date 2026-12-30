# LeadGlut Reliability Operations Guide (Single Azure VM + Free Tier)

## 1. External Status Page (Hosted Outside Azure VM)
Never host your status page on the same VM it monitors. Use a free external status service:
- **BetterStack Free** (or **UptimeRobot Free Public Status Page**):
  - Monitor `https://www.webglut.me/api/health/live` (Web App, `1 min` check, alert after `2` consecutive failures) and `https://www.webglut.me/api/health` (DB + Redis + Worker readiness).
  - Publish at your external subdomain (`https://leadglut.betteruptime.com` or CNAME `status.webglut.me`) so customers see honest outage updates even if Nginx or Azure VM reboots.

---

## 2. Gradual / Canary Release Gate (`vm-release.sh`)
[scripts/vm-release.sh](../scripts/vm-release.sh) runs a staged smoke gate on every release:
1. Snapshots the previous working `.next` bundle to `.next-prev`.
2. Reloads PM2 (`pm2 startOrRestart ecosystem.config.js --update-env`).
3. Probes `CANARY_SMOKE_ROUTES` (`/`, `/api/health/live`, `/api/flags`, `/api/health`) and worker health (`127.0.0.1:3101/health`).
4. Automatically restores `.next-prev` and reloads PM2 if any route returns non-`200`.

*Note on percentage-based traffic splitting:* On a single-VM single-Next-instance setup, gradual 5% routing requires running 2 Node ports; this is intentionally skipped until CPU/RAM load metrics warrant multi-instance horizontal scaling, while [scripts/vm-release.sh](../scripts/vm-release.sh) guarantees instant automatic rollback.

---

## 3. Worker Process Separation (Pool Isolation)
Slow headless browser & outreach workloads already execute outside Next.js HTTP threads via separate PM2 processes (`ecosystem.config.js`):
- `leadglut-web` (`127.0.0.1:3000`): Auth, Wallet, Razorpay checkout, CRM APIs, UI SSR.
- `leadglut-whatsapp` (`127.0.0.1:3101`): Heavy Puppeteer/Chromium sessions (`WhatsApp`, `Google Messages`, `Instagram`).
- `leadglut-discovery-worker`: Background Overpass/Nominatim lead scraping and follow-up sequence execution.

Split further into priority queues only when queue depth exceeds single-worker throughput (>500 active background jobs/hour or Chromium RSS consistently >75% VM RAM).

---

## 4. Staging Chaos & Failure Drill (`test:chaos-staging`)
Run chaos verification **against staging or local loopback only** (live production domains are blocked in [scripts/chaos-test-staging.mjs](../scripts/chaos-test-staging.mjs)):

```bash
cd ~/LeadGlut/webglut-site
STAGING_BASE_URL="https://staging.webglut.me" npm run test:chaos-staging
```

Simulated dependency failure behavior verified in [test/chaos-resilience.test.cjs](../test/chaos-resilience.test.cjs):
- **Redis down:** Falls back transparently to in-process TTL cache without errors.
- **Firestore quota exhausted:** Reads/writes fall back to MongoDB `leadglut` cleanly (`quotaDegraded: true`, zero raw `RESOURCE_EXHAUSTED` leakage).
- **WhatsApp worker unreachable:** `/api/health` stays `200` when primary MongoDB DB is healthy and reports `whatsapp.ok = false`.
- **Payment gateway timeout:** `/api/razorpay/verify` fails safely (`504 PAYMENT_VERIFY_TIMEOUT`) without double-crediting.
