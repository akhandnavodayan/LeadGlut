import { pathToFileURL } from "node:url";

export function compareScanLatency(datasetOrCount = 6000) {
  const dataset = Array.isArray(datasetOrCount)
    ? datasetOrCount
    : buildSyntheticLeadDataset(Number(datasetOrCount) || 6000);
  const startUnindexed = performance.now();
  const unindexedMatches = dataset
    .filter((doc) => doc.userId === "user_target" && doc.crmStage === "qualified")
    .sort((a, b) => b.purchasedAtMs - a.purchasedAtMs);
  const unindexedMs = Math.max(0.01, Number((performance.now() - startUnindexed).toFixed(3)));

  // Simulate compound IXSCAN index map on { userId: 1, crmStage: 1, purchasedAt: -1 }
  const indexMap = new Map();
  for (const doc of dataset) {
    const key = `${doc.userId}:${doc.crmStage}`;
    const bucket = indexMap.get(key) || [];
    bucket.push(doc);
    indexMap.set(key, bucket);
  }
  const startIndexed = performance.now();
  const indexedMatches = [...(indexMap.get("user_target:qualified") || [])].sort(
    (a, b) => b.purchasedAtMs - a.purchasedAtMs,
  );
  const indexedMs = Math.max(0.001, Number((performance.now() - startIndexed).toFixed(3)));

  return {
    totalDocs: dataset.length,
    matchedDocs: indexedMatches.length,
    unindexedCount: unindexedMatches.length,
    collscanDocsExamined: dataset.length,
    ixscanDocsExamined: indexedMatches.length,
    unindexedMs,
    indexedMs,
    speedupFactor: Number((unindexedMs / Math.max(0.001, indexedMs)).toFixed(2)),
  };
}

function buildSyntheticLeadDataset(size) {
  const rows = [];
  const stages = ["new", "contacted", "replied", "qualified", "won"];
  for (let i = 0; i < size; i += 1) {
    rows.push({
      id: `lead_${i}`,
      userId: i % 50 === 0 ? "user_target" : `user_${i % 49}`,
      crmStage: stages[Math.floor(i / 50) % stages.length],
      purchasedAtMs: 1_700_000_000_000 + i * 1000,
    });
  }
  return rows;
}

export const AUDITED_QUERY_PLANS = [
  {
    name: "leads_available_pool",
    collection: "leads",
    filter: { status: "available", isSold: false },
    sort: { updatedAt: -1 },
    expectedIndex: "status_1_isSold_1_updatedAt_-1",
  },
  {
    name: "leads_category_city",
    collection: "leads",
    filter: { category: "Dental Clinics", city: "Lucknow", isSold: false },
    expectedIndex: "category_1_city_1_isSold_1",
  },
  {
    name: "saved_leads_recent",
    collection: "saved_leads",
    filter: { userId: "__audit_sample__" },
    sort: { purchasedAt: -1 },
    expectedIndex: "userId_1_purchasedAt_-1",
  },
  {
    name: "saved_leads_by_stage",
    collection: "saved_leads",
    filter: { userId: "__audit_sample__", crmStage: "qualified" },
    expectedIndex: "userId_1_crmStage_1",
  },
  {
    name: "wallet_transactions_recent",
    collection: "wallet_transactions",
    filter: { uid: "__audit_sample__" },
    sort: { createdAtMs: -1 },
    expectedIndex: "uid_1_createdAtMs_-1",
  },
  {
    name: "outreach_history_lead",
    collection: "outreach_history",
    filter: { userId: "__audit_sample__", leadId: "__lead_sample__" },
    sort: { createdAt: -1 },
    expectedIndex: "userId_1_leadId_1_createdAt_-1",
  },
];

async function runLiveExplainAudit() {
  if (!process.env.MONGODB_URI) {
    console.error("MONGODB_URI is not set. Run with --benchmark-local or set MONGODB_URI.");
    process.exit(1);
  }
  const { mongoDb, ensureMongoIndexes, closeMongoClient } = await import("../lib/mongo-client.js");
  try {
    await ensureMongoIndexes();
    const db = await mongoDb();
    const results = [];
    for (const plan of AUDITED_QUERY_PLANS) {
      const start = performance.now();
      const explain = await db
        .collection(plan.collection)
        .find(plan.filter)
        .sort(plan.sort || { _id: 1 })
        .limit(50)
        .explain("executionStats");
      const elapsedMs = Number((performance.now() - start).toFixed(2));
      const stats = explain?.executionStats || {};
      const stage = JSON.stringify(explain?.queryPlanner?.winningPlan || {});
      const usesCollscan = stage.includes("COLLSCAN") && !stage.includes("IXSCAN");
      results.push({
        name: plan.name,
        collection: plan.collection,
        expectedIndex: plan.expectedIndex,
        usesIxscan: stage.includes("IXSCAN"),
        usesCollscan,
        totalDocsExamined: Number(stats.totalDocsExamined ?? 0),
        executionTimeMillis: Number(stats.executionTimeMillis ?? elapsedMs),
      });
    }
    console.log(JSON.stringify({ mode: "live-explain", auditedAt: new Date().toISOString(), results }, null, 2));
  } finally {
    await closeMongoClient().catch(() => undefined);
  }
}

async function main() {
  const args = new Set(process.argv.slice(2));
  if (args.has("--benchmark-local") || !process.env.MONGODB_URI) {
    const bench = compareScanLatency(6000);
    console.log(
      JSON.stringify(
        {
          mode: "benchmark-local",
          note: "Read-only local COLLSCAN vs compound IXSCAN benchmark (does not touch live DB).",
          benchmark: bench,
          auditedQueries: AUDITED_QUERY_PLANS.map((q) => ({
            name: q.name,
            collection: q.collection,
            expectedIndex: q.expectedIndex,
          })),
        },
        null,
        2,
      ),
    );
    return;
  }
  await runLiveExplainAudit();
}

const isEntrypoint =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isEntrypoint) {
  main().catch((error) => {
    console.error("DB index audit failed:", error?.message || error);
    process.exit(1);
  });
}
