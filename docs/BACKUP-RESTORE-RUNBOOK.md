# MongoDB Backup, Atlas M0 PITR Check & Timed Restore Drill Runbook

LeadGlut runs its primary database on MongoDB (`MONGODB_DB=leadglut`). Never point restore commands at the live database—[restore-backup-test.mjs](../scripts/restore-backup-test.mjs) enforces `assertSafeRestoreTarget()` and refuses to overwrite `leadglut` or the source archive DB unless `--force` is explicitly supplied.

---

## 1. Point-in-Time Recovery (PITR) Check on MongoDB Atlas M0 Free Tier

- **Atlas M0 Free Tier (`\$0/mo`):** Built-in continuous 7-day oplog Point-in-Time Recovery (Cloud Backup snapshots + oplog replay to the second) is **not available on Atlas M0**—Atlas enables continuous PITR only on paid dedicated tiers (`M10+`, paid monthly billing).
- **Manual Atlas Console Check:** Open **MongoDB Atlas → Database → Browse / Backup** to confirm whether your cluster is still on `M0 Sandbox` (free) or upgraded via student/paid credits. Do **not** upgrade blindly if staying strictly at `\$0` extra cost.
- **Zero-Cost Compensating Recovery Strategy (`RPO <= 24h`, `RTO <= 1h`):**
  1. Daily compressed NDJSON streaming backups (`leadglut-backup-*.ndjson.gz` + `.sha256`) at `02:00 UTC` via `daily-backup.sh --install-cron` (or set cron to `0 */6 * * *` if you want `RPO <= 6 hours` at zero extra cost using Student Pack Azure Blob / free Cloudflare R2).
  2. 14-day local rolling retention (`0600` file permissions) plus optional off-site upload (`BACKUP_AZURE_BLOB_SAS_URL` or Cloudflare R2 `BACKUP_S3_*`).

---

## 2. Install Automated Daily Backups on Azure VM

Run once on the Azure VM (`~/LeadGlut`):

```bash
bash ~/LeadGlut/scripts/daily-backup.sh --install-cron
crontab -l
```

This schedules `0 2 * * * /home/azureuser/LeadGlut/scripts/daily-backup.sh` (`02:00 UTC` / `07:30 IST` daily).

### Optional Free / Student Off-Site Storage Env Vars (`~/LeadGlut/.env`)
- **Azure Blob Storage (GitHub Student Pack Credits):** `BACKUP_AZURE_BLOB_SAS_URL="https://<account>.blob.core.windows.net/leadglut-backups?<SAS>"`
- **S3 / Cloudflare R2 (Free Tier):** `BACKUP_S3_BUCKET`, `BACKUP_S3_REGION`, `BACKUP_S3_ENDPOINT`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`

---

## 3. Run a Manual Backup Now (Dry-Run First, Then Real Snapshot)

```bash
cd ~/LeadGlut/webglut-site
node --env-file=../.env scripts/backup-mongodb.mjs --dry-run
node --env-file=../.env scripts/backup-mongodb.mjs
ls -lh ~/LeadGlut/backups
```

---

## 4. Timed Restore Drill into a Brand-New Isolated Test Database

Pick the latest backup archive and restore into an isolated test database (`leadglut_restore_test` or a timestamped `leadglut_restore_drill_YYYYMMDD`)—never over `leadglut`:

```bash
cd ~/LeadGlut/webglut-site
LATEST=$(ls -1t ~/LeadGlut/backups/leadglut-backup-*.{ndjson,ejson}.gz 2>/dev/null | head -n 1)
DRILL_DB="leadglut_restore_test" # or "leadglut_restore_drill_$(date +%Y%m%d_%H%M)"
time MONGODB_RESTORE_TEST_DB="$DRILL_DB" node --env-file=../.env scripts/restore-backup-test.mjs "$LATEST"
```

Verify output shows:
- `"event": "backup.restore_verified"`
- `"targetDb": "leadglut_restore_drill_..."`
- `"expectedTotalDocs"` === `"verifiedTotalDocs"`
- `"durationMs"` & `"durationSec"` (confirm well below the 1-hour `RTO` budget)

Drop the temporary drill database cleanly when finished:
```bash
node --env-file=../.env -e 'const { MongoClient } = require("mongodb"); (async () => { const c = new MongoClient(process.env.MONGODB_URI); await c.connect(); for (const name of (await c.db().admin().listDatabases()).databases.map((d) => d.name).filter((n) => n.startsWith("leadglut_restore_"))) { await c.db(name).dropDatabase(); console.log("Dropped", name); } await c.close(); })();'
```

---

## 5. Emergency Full Disaster Recovery (Manual Only, `RTO <= 1h`)

1. Enable maintenance mode from `/admin` or pause writers (`pm2 stop leadglut-web leadglut-whatsapp leadglut-discovery-worker`).
2. Restore the latest off-site/local snapshot into a clean database name (`MONGODB_RESTORE_TEST_DB=leadglut_recovery_v1`), verify checksum & collection counts, and switch `MONGODB_DB=leadglut_recovery_v1` in `~/LeadGlut/.env`.
3. Restart services (`pm2 restart all --update-env`) and verify `GET /api/health` returns `200`.
