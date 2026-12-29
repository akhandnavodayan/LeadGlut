# Database Index Audit & Slow-Query Verification

LeadGlut's MongoDB indexes are declared centrally in `webglut-site/lib/mongo-client.js` (`ensureMongoIndexes()`). Every collection already defines targeted indexes aligned with multi-tenant queries rather than speculative indexes on low-cardinality fields.

## Audited Collections & Query Shapes

| Query Shape | Collection | Index in `lib/mongo-client.js` | Why Needed |
| --- | --- | --- | --- |
| Available lead marketplace | `leads` | `{ status: 1, isSold: 1, updatedAt: -1 }` | Filters unsold leads ordered newest first without full collection sort |
| Industry + city discovery filter | `leads` | `{ category: 1, city: 1, isSold: 1 }` | Serves Find Leads filter bar cleanly per market |
| Saved leads list | `saved_leads` | `{ userId: 1, purchasedAt: -1 }` | Tenant-isolated recent saved leads |
| Saved leads CRM filter | `saved_leads` | `{ userId: 1, crmStage: 1 }` | Stage filtering per workspace owner |
| Telecaller assignment | `saved_leads` | `{ userId: 1, assignedToUid: 1 }` | Telecaller seat row isolation |
| Trash undo TTL expiry | `saved_leads_trash` | `{ expiresAt: 1 }` (`expireAfterSeconds: 0`) | Auto-purges soft-deleted leads after retention window |
| Wallet ledger history | `wallet_transactions` | `{ uid: 1, createdAtMs: -1 }` | Paginated ledger & audit timeline |
| Payment idempotency | `wallet_payment_claims` | `{ paymentId: 1 }` (`unique: true`) | Guarantees single-credit processing under retries |
| Outreach delivery log | `outreach_history` | `{ userId: 1, leadId: 1, createdAt: -1 }` | Channel delivery timeline per lead |
| Discovery & send queues | `*_jobs` | `{ status: 1, nextAttemptAt: 1 }`, `{ userId: 1, createdAt: -1 }` | Worker claim poll + user status lookup |

## Safe Read-Only Verification

1. **Offline scan-cost benchmark (no live DB touched):**
   ```bash
   cd ~/LeadGlut/webglut-site && npm run db:audit-indexes -- --benchmark-local
   ```
   Compares scanning `6,000` unindexed lead records (`COLLSCAN`, `6,000` docs examined) vs compound indexed lookup (`IXSCAN`, `~24` docs examined).

2. **Live read-only `explain("executionStats")` check on VM:**
   ```bash
   cd ~/LeadGlut/webglut-site && set -a && source ../.env && set +a && npm run db:audit-indexes
   ```
   Runs `explain("executionStats")` across the 6 hottest query shapes and confirms `IXSCAN` usage without writing or modifying any live data.
