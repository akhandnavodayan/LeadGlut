# Staging Load Testing, Pass/Fail Budgets & Bottleneck Runbook

> **Strict Safety Guardrail:** Never run concurrency load tests (`50–1000` VUs) against live production (`webglut.me`, `www.webglut.me`, `webglut.in`, `www.webglut.in`), live MongoDB `leadglut`, live Razorpay keys, or any messaging route (`/api/whatsapp/*`, `/api/sms/*`, `/api/instagram/*`, `/api/email/*`).
> [`assertSafeLoadTestTarget()`](../scripts/load-test-staging.mjs) rejects production hostnames and messaging endpoints automatically before a single socket opens.

---

## 1. Execution Modes (Zero Live Side Effects)

### A. Offline Self-Contained Mock Ramp (50 → 200 → 500 → 1000 VUs)
Exercises the full concurrency ramp cleanly against an in-process mock server simulating all 5 endpoints (`ETag` `304`, paginated leads, idempotent discovery enqueue, optimistic CRM `version` CAS `200`/`409`, and mocked HMAC-SHA256 payment verification) with zero database, session, or wallet writes:

```bash
cd ~/LeadGlut/webglut-site
npm run test:load-staging -- --mock-server
```

### B. Isolated Staging VM Ramp (`staging.webglut.me` / `127.0.0.1:3010`)
Targets the isolated staging PM2 stack (`leadglut-staging-web` on port `3010` backed by `MONGODB_DB=leadglut_staging`), leaving production `leadglut` DB and live session folders untouched.

```bash
cd ~/LeadGlut/webglut-site

# Fast circuit-breaker-protected 50 -> 200 -> 500 -> 1000 VU ramp through Nginx staging host
STAGING_BASE_URL="http://127.0.0.1:80" \
  node scripts/load-test-staging.mjs --ramp --duration-sec=5 \
    --host=staging.webglut.me \
    --circuit-breaker=http://127.0.0.1:3000/api/health/live

# Full 15-minute sustained test window (3m @ 50 -> 4m @ 200 -> 4m @ 500 -> 4m @ 1000) with live safety breaker
STAGING_BASE_URL="http://127.0.0.1:80" \
  node scripts/load-test-staging.mjs --ramp --plan-15m \
    --host=staging.webglut.me \
    --circuit-breaker=http://127.0.0.1:3000/api/health/live
```

---

## 2. Workloads Simulated in the `50 → 200 → 500 → 1000` Ramp

| Weight | Endpoint | Behavior & Safety Guarantee |
| --- | --- | --- |
| **30%** | `GET /api/health/live` | Pure process liveness baseline (zero DB calls). |
| **30%** | `GET /api/flags` (+ `If-None-Match`) | Tests Edge compression + strong/weak `ETag` `304 Not Modified` preservation. |
| **10%** | `GET /api/leads?page=1&limit=25&q=dental` | Paginated server search/filter query. |
| **10%** | `POST /api/leads/discover` | Sends shared batch `Idempotency-Key` (`limit: 5`, `mode: "manual"`, `autoSave: false`). Without `STAGING_ALLOW_WRITES=1`, rejected cleanly at auth/permission check before Chromium runs. |
| **10%** | `PATCH /api/leads` (`expectedVersion: 1`) | Validates optimistic `version` CAS — `200` on first writer, `409 VERSION_CONFLICT` on concurrent stale writers (0 silent overwrites). |
| **10%** | `POST /api/razorpay/verify` (mocked signature) | Uses invalid deterministic HMAC hex (on staging) or `mockHmacSecret` (in `--mock-server`) — terminates at `crypto.timingSafeEqual` (`400`) before touching Razorpay or wallet balances. |

---

## 3. Pass / Fail Thresholds (`pm2 monit`, Memory & Nginx)

Watch VM telemetry live during each stage in a second SSH terminal:

```bash
pm2 monit
# Wait / watch Nginx edge errors in another shell:
sudo tail -f /var/log/nginx/error.log | grep -E "limiting|upstream|timed out|connect\(\) failed"
```

| Metric | Pass | Investigate / Soft Ceiling | Hard Fail (Breaking Point) |
| --- | --- | --- | --- |
| **`/api/health/live` p95** | `<= 150 ms` | `151–300 ms` | `> 300 ms` |
| **`/api/flags` (`ETag`) p95** | `<= 200 ms` | `201–400 ms` | `> 400 ms` |
| **Dynamic DB routes (`leads`, `PATCH` CAS) p95** | `<= 1500 ms` | `1501–2000 ms` (`SLO slowOver2s` warning) | `> 2000 ms` or timeout |
| **Nginx `502` / `504` responses** | **`0`** | — | **Any `>= 1` `502`/`504`** |
| **Unexpected HTTP `5xx` / socket errors** | `<= 0.5%` | `0.5%–1.0%` | `> 1.0%` |
| **Nginx / App `HTTP 429` (rate limits)** | Logged cleanly in dry-run (`error.log`) or returns `Retry-After` on app routes | Expected protective trip from 1 synthetic IP above burst limits (`leadglut_api`: `20r/s` + `burst=40`; `leadglut_auth`: `30r/m` + `burst=20`) | `429` returned on `/api/health/live` or static assets |
| **`leadglut-staging-web` / `leadglut-web` PM2 RAM** | `< 850 MB` RSS | `850–1050 MB` RSS | `>= 1050 MB` (near `max_memory_restart: 1200M`) or unexpected PM2 restart (`↺` increments) |
| **`leadglut-whatsapp` PM2 RAM** | `< 1100 MB` RSS, `0` restarts | `1100–1300 MB` | `>= 1300 MB` (`max_memory_restart: 1500M`) or session drop |
| **VM free RAM (`free -m`)** | `>= 250 MB` available | `180–249 MB` | `< 180 MB` (`queue-scaler.js` throttles discovery concurrency down) |

---

## 4. Expected First Breaking Points (Before Any Paid Upgrade)

In priority order as concurrency climbs from **50 → 200 → 500 → 1000 VUs** on this single Azure VM + MongoDB Atlas M0 free tier:

1. **Tier 1 (Expected at 200 VUs from a single runner IP) — Protective Per-IP / Route Rate Limits (`429`)**:
   - App per-user / per-IP limiters (`lead-crm`: `120/min`, `discover-jobs`: `30/hr`, `payment-verify`: `30/hr`) and Nginx edge zones (`leadglut_api` `20r/s burst 40` once `limit_req_dry_run` is switched off) intentionally trigger first to protect downstream CPU & DB.
2. **Tier 2 (200 → 500 VUs on uncached dynamic routes) — Single Next.js Event Loop & Socket Backlog (`p95 > 1.5s`, then Nginx `502`/`504`)**:
   - `leadglut-web` runs as a single Node.js process (`fork` mode, `127.0.0.1:3000`). Crypto/Firebase JWT verify (`requireUser`), JSON parsing, and React SSR share 1 vCPU thread. Around `200–500` simultaneous uncached dynamic requests, event-loop queueing pushes `p95` past `1500 ms` and long bursts hit `proxy_read_timeout` / socket ECONNRESET (`502`/`504`).
   - *Zero-cost mitigation first*: verify local Redis (`REDIS_URL` with `client.connect()` fix in `ttl-cache.js`) caches repeated hot reads (`/api/flags`, `/api/leads` un-mutated reads) and keep `keepalive` enabled between Nginx and upstream `:3000`.
3. **Tier 3 (Concurrent Mongo-heavy routes) — Atlas M0 Free Tier Pool & IOPS Saturation**:
   - Configured pool size is `maxPoolSize: 20` (`waitQueueTimeoutMS: 5000` in [mongo-client.js](file:///Users/akhandpratapsingh/LeadGlut/webglut-site/lib/mongo-client.js#L82-L87)) against Atlas M0's shared CPU/IOPS and `500`-connection cap. Under heavy parallel uncached writes (`PATCH /api/leads`, `POST /api/leads/discover`), `waitQueueTimeoutMS` (`5s`) expires -> `503`/`504` before crashing the Node process.
4. **Tier 4 (Parallel Discovery / WhatsApp Chrome Sessions) — VM RAM (`~180–320 MB` per Chromium)**:
   - Controlled safely by `DISCOVERY_MAX_WORKERS=4` and the `180 MB` free-RAM floor in [queue-scaler.js](file:///Users/akhandpratapsingh/LeadGlut/webglut-site/workers/queue-scaler.js). Never raise `DISCOVERY_MAX_WORKERS` on a small VM without adding RAM first.
