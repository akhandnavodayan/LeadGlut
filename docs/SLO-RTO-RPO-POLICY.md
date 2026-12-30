# Service Level Objective (SLO), Error Budget & RTO/RPO Policy

## 1. Service Level Objective (30-Day Rolling Target)
- **Availability SLO:** **99.9%** of HTTP responses succeed (`status < 500`, excluding expected `4xx` validation/rate-limit/auth denials) over a rolling **30-day window**.
- **Failure / Error Budget:** `0.1%` maximum (`43.2 minutes` equivalent downtime per 30 days, or `1,000` failed responses per `1,000,000` requests).
- **Live Measurement:** Recorded on every HTTP route via [lib/api-route.ts](../lib/api-route.ts) → [lib/slo-monitor.js](../lib/slo-monitor.js), exposed read-only at `/api/health` (`slo`) and `/api/admin`.

## 2. Error Budget Freeze Policy (What Stops When Exhausted)
When `slo.budgetExhausted === true` (`recommendedAction === "freeze_non_essential_deploys"`):
1. **Freeze non-urgent deploys** and promotional UI/experiment flag flips in `/admin`.
2. **Pause bulk automated outreach / background discovery retries** so live checkout, login, and saved-lead access remain responsive.
3. **Prioritize reliability work** exclusively (diagnosing root `error_events` / dead-letter jobs / upstream timeouts) until rolling availability recovers above `99.9%`.

## 3. Recovery Objectives (`RTO` & `RPO`)

| Objective | Target | Verified Mechanism |
| --- | --- | --- |
| **RTO (Max Down Time)** | **≤ 1 hour (`60 min`)** | Immediate `.next-prev` rollback via [vm-release.sh](../scripts/vm-release.sh) takes `< 1 min`; restoring latest compressed NDJSON database dump to a new database takes `< 5 min` at current dataset sizes. |
| **RPO (Max Data Loss)** | **≤ 24 hours** | Automated daily compressed NDJSON snapshots via `daily-backup.sh` (`02:00 UTC`), verified by SHA-256 checksum & optional Azure Blob / Cloudflare R2 off-site copy. *(Zero-cost cron can be tightened to `0 */6 * * *` for `RPO <= 6h` without paid tiers.)* |
