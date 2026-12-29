# Cloud Budget Alerts & Spend Protection Guide (50% / 80% / 100%)

This checklist configures alerts across every infrastructure provider used by LeadGlut at **50%**, **80%**, and **100%** budget thresholds, and documents which services enforce a **hard billing stop** versus **email-only warnings**.

## Hard Stop vs. Email-Only Matrix

| Provider / Service | Current Tier | Threshold Alerts (50 / 80 / 100%) | Enforcement Behavior at 100% |
| --- | --- | --- | --- |
| **Azure for Students** | \$100 Free Credit | Azure Cost Management -> Budgets | **Hard stop** when student credit hits \$0 (unless you explicitly upgrade to Pay-As-You-Go) |
| **MongoDB Atlas** | M0 Free Tier (\$0) | Atlas Project Alerts -> Data Size / Connections | **Hard storage cap** at 512 MB (reads work, writes rejected); \$0 spend (no card billed on M0) |
| **Firebase (Spark)** | Spark Free (\$0) | Firebase Usage Dashboard alerts | **Hard daily quota stop** (returns `RESOURCE_EXHAUSTED` — LeadGlut already fails over to MongoDB) |
| **Firebase / GCP (Blaze)** | Pay-As-You-Go (if enabled) | GCP Billing -> Budgets & Alerts | **Email-only alert by default** — does NOT stop billing unless wired to Pub/Sub Cloud Function |
| **Local Redis (Azure VM)** | Self-hosted `127.0.0.1` | `INFO memory` check in health monitor | **Hard RAM cap** at `maxmemory 128mb` (`allkeys-lru`, \$0 extra cost) |
| **Razorpay** | Transaction fee (~2%) | Dashboard Webhook & Settlement emails | Pay-per-captured payment only (no fixed monthly minimum or idle overrun) |

## Setup Steps (Zero Extra Cost)

### 1. Azure for Students (50% = \$50, 80% = \$80, 100% = \$100)
1. Open **Azure Portal -> Cost Management + Billing -> Budgets -> + Add**.
2. Scope: your Azure for Students subscription, Reset period: **Monthly**, Budget amount: **100** (`\$100` credit).
3. Add three Actual Cost alert conditions:
   - `50%` (\$50) -> email alert (`your-ops-email`)
   - `80%` (\$80) -> email alert (`your-ops-email`)
   - `100%` (\$100) -> email alert + Action Group webhook/runbook to deallocate non-prod staging VM if needed.
4. Confirm in **Subscription Overview** that spending limit stays **On** (never disable unless intentionally moving to Pay-As-You-Go).

### 2. MongoDB Atlas M0 Storage Alerts (50% / 80% / 95%)
1. Open **Atlas Project -> Alerts -> Alert Settings -> + Add**.
2. Select target **Cluster** (`M0`):
   - **Data Size** above `256 MB` (50%), `410 MB` (80%), and `485 MB` (95%) -> notify Project Owner email.
   - **Connections % of Configured Limit** above `50%`, `80%`, `95%`.
3. Keep `saved_leads_trash` (TTL) and `error_events` (TTL) pruning active via `lib/mongo-client.js` and rely on `scripts/backup-mongodb.mjs` streaming `.ndjson.gz` backups with 14-day local rotation.

### 3. Firebase & Google Cloud (If on Blaze Plan)
1. Open **Google Cloud Console -> Billing -> Budgets & alerts -> Create Budget** for the Firebase project.
2. Set monthly target equal to your comfortable limit (e.g. `₹500`) with thresholds at **50%**, **80%**, and **100%**.
3. **Important Warning:** Google Cloud billing budgets send **email-only alerts**; they do NOT shut off API traffic automatically. Always set daily Firestore / Identity Toolkit **API Quotas** under **APIs & Services -> Enabled APIs & services -> Quotas** to enforce a true hard ceiling, or keep LeadGlut on the free Spark quota with MongoDB primary store.
