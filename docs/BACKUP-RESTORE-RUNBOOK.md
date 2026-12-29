# MongoDB Backup & Timed Restore Drill Runbook

LeadGlut runs its primary database on MongoDB (`MONGODB_DB=leadglut`). Never point restore commands at the live database—[restore-backup-test.mjs](../scripts/restore-backup-test.mjs) refuses to overwrite `leadglut` or the source archive DB unless `--force` is explicitly supplied.

---

## 1. Install Automated Daily Backups on Azure VM

Run once on the Azure VM (`~/LeadGlut`):

```bash
bash ~/LeadGlut/scripts/daily-backup.sh --install-cron
crontab -l
```

This schedules `0 2 * * * /home/azureuser/LeadGlut/scripts/daily-backup.sh` (02:00 UTC / 07:30 IST daily), storing encrypted-permission (`0600`) `.ejson.gz` snapshots + `.sha256` checksums in `~/LeadGlut/backups` with 14-day retention (`BACKUP_RETENTION_DAYS=14`).

### Optional Free / Student Off-Site Storage Env Vars (`~/LeadGlut/.env`)
- **Azure Blob Storage (Student Credits):** `BACKUP_AZURE_BLOB_SAS_URL="https://<account>.blob.core.windows.net/leadglut-backups?<SAS>"`
- **S3 / Cloudflare R2 (Free Tier):** `BACKUP_S3_BUCKET`, `BACKUP_S3_REGION`, `BACKUP_S3_ENDPOINT`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`

---

## 2. Run a Manual Backup Now (Dry-Run First, Then Real Snapshot)

```bash
cd ~/LeadGlut/webglut-site
node --env-file=../.env scripts/backup-mongodb.mjs --dry-run
node --env-file=../.env scripts/backup-mongodb.mjs
ls -lh ~/LeadGlut/backups
```

---

## 3. Timed Restore Drill into Test Database (`leadglut_restore_test`)

Pick the latest backup archive and run a timed restore check into a separate test database:

```bash
cd ~/LeadGlut/webglut-site
LATEST=$(ls -1t ~/LeadGlut/backups/leadglut-backup-*.ejson.gz | head -n 1)
time MONGODB_RESTORE_TEST_DB=leadglut_restore_test node --env-file=../.env scripts/restore-backup-test.mjs "$LATEST"
```

Verify output shows:
- `"event": "backup.restore_verified"`
- `"targetDb": "leadglut_restore_test"`
- `"expectedTotalDocs"` === `"verifiedTotalDocs"`
- `"durationMs"` & `"durationSec"` (record this baseline recovery time)

Clean up the test database after verification (optional):
```bash
node --env-file=../.env -e 'const { MongoClient } = require("mongodb"); (async () => { const c = new MongoClient(process.env.MONGODB_URI); await c.connect(); await c.db("leadglut_restore_test").dropDatabase(); await c.close(); })();'
```

---

## 4. Emergency Full Disaster Recovery (Manual Only)

1. Put the app into maintenance mode from `/admin` or stop PM2 writers: `pm2 stop leadglut-web leadglut-whatsapp leadglut-discovery-worker`.
2. Verify checksum & restore into a clean database name first (`MONGODB_RESTORE_TEST_DB=leadglut_recovery_v1`), inspect collections, then point `MONGODB_DB=leadglut_recovery_v1` in `~/LeadGlut/.env` (or pass `--force` only after taking a safety dump of the broken DB).
3. Restart services: `pm2 restart all --update-env` and verify `/api/health`.
