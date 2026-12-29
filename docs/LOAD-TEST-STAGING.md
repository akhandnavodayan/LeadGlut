# Staging Load Testing & Bottleneck Identification

Never load-test production (`webglut.me`). `scripts/load-test-staging.mjs` enforces `assertSafeLoadTestTarget()` to allow **only** `staging.*`, `localhost`, or `127.0.0.1` URLs.

## Running Against Staging

```bash
cd ~/LeadGlut/webglut-site
STAGING_LOAD_TARGET="https://staging.webglut.me/api/flags" npm run test:load-staging
```

## Expected Single-Node Bottlenecks (Order of Failure)
1. **Per-IP Rate Limits (`HTTP 429`):** Public/auth endpoints (`60–120 req/min/IP`) trip cleanly with `Retry-After` headers first under synthetic single-IP bursts before saturating Node.js.
2. **Headless Chromium Workers (`leadglut-whatsapp` / Discovery):** Each concurrent Puppeteer browser allocates `~180–320 MB` RSS, making RAM (`max_memory_restart: 1500M`) the first heavy constraint during concurrent QR/WhatsApp sessions.
3. **Single Next.js Event Loop / Atlas M0 Free Connections:** Above ~`60` concurrent dynamic DB-backed SSR/API requests, p95 latency climbs cleanly once Atlas M0 shared IOPS and Node single-core CPU saturate.
