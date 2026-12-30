"use strict";

const MIN_RETENTION_DAYS = 7;
const DEFAULT_ARCHIVE_DAYS = 90;
const DEFAULT_BATCH_SIZE = 200;

function computeCutoffDate(cutoffDays = DEFAULT_ARCHIVE_DAYS, now = new Date()) {
  const days = Math.max(MIN_RETENTION_DAYS, Math.floor(Number(cutoffDays) || DEFAULT_ARCHIVE_DAYS));
  return new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
}

/**
 * Moves cold `outreach_history` documents older than `cutoffDays` (default 90 days) into
 * `outreach_history_archive` in bounded batches, deleting only IDs confirmed archived.
 */
async function archiveColdOutreachHistory({
  liveCol,
  archiveCol,
  cutoffDays = DEFAULT_ARCHIVE_DAYS,
  batchSize = DEFAULT_BATCH_SIZE,
  maxBatches = 25,
  dryRun = false,
  now = new Date(),
} = {}) {
  if (!liveCol || !archiveCol) {
    throw new Error("liveCol and archiveCol are required for cold outreach archival.");
  }

  const boundedBatchSize = Math.max(10, Math.min(500, Math.floor(Number(batchSize) || DEFAULT_BATCH_SIZE)));
  const boundedMaxBatches = Math.max(1, Math.min(100, Math.floor(Number(maxBatches) || 25)));
  const cutoffDate = computeCutoffDate(cutoffDays, now);
  const query = { createdAt: { $lt: cutoffDate } };

  if (dryRun) {
    let candidateCount = 0;
    if (typeof liveCol.countDocuments === "function") {
      candidateCount = await liveCol.countDocuments(query);
    } else {
      const rows = await liveCol.find(query).limit(boundedBatchSize * boundedMaxBatches).toArray();
      candidateCount = rows.length;
    }
    return {
      dryRun: true,
      cutoffIso: cutoffDate.toISOString(),
      candidateCount: Math.max(0, Number(candidateCount) || 0),
      archivedCount: 0,
      batchesProcessed: 0,
    };
  }

  let archivedCount = 0;
  let batchesProcessed = 0;

  while (batchesProcessed < boundedMaxBatches) {
    const docs = await liveCol
      .find(query)
      .sort({ createdAt: 1 })
      .limit(boundedBatchSize)
      .toArray();

    if (!docs.length) break;

    const ops = docs.map((doc) => ({
      updateOne: {
        filter: { _id: doc._id },
        update: {
          $set: {
            ...doc,
            archivedAt: now,
          },
        },
        upsert: true,
      },
    }));

    await archiveCol.bulkWrite(ops, { ordered: false });

    const confirmedIds = docs.map((doc) => doc._id).filter((id) => id !== undefined && id !== null);
    if (confirmedIds.length > 0) {
      await liveCol.deleteMany({ _id: { $in: confirmedIds } });
      archivedCount += confirmedIds.length;
    }
    batchesProcessed += 1;

    if (docs.length < boundedBatchSize) break;
  }

  return {
    dryRun: false,
    cutoffIso: cutoffDate.toISOString(),
    candidateCount: archivedCount,
    archivedCount,
    batchesProcessed,
  };
}

/**
 * Restores archived outreach rows back to the live `outreach_history` collection,
 * strictly scoped to the owning tenant (`userId`).
 */
async function restoreArchivedOutreach({
  archiveCol,
  liveCol,
  userId,
  leadId = null,
  limit = 200,
  dryRun = false,
  now = new Date(),
} = {}) {
  const cleanUid = typeof userId === "string" ? userId.trim() : "";
  if (!cleanUid) {
    throw new Error("userId is required to restore archived outreach safely.");
  }
  if (!archiveCol || !liveCol) {
    throw new Error("archiveCol and liveCol are required.");
  }

  const boundedLimit = Math.max(1, Math.min(500, Math.floor(Number(limit) || 200)));
  const filter = {
    userId: cleanUid,
    ...(leadId ? { leadId: String(leadId).trim() } : {}),
  };

  const docs = await archiveCol.find(filter).sort({ createdAt: -1 }).limit(boundedLimit).toArray();
  if (!docs.length || dryRun) {
    return {
      dryRun: Boolean(dryRun),
      userId: cleanUid,
      matchedCount: docs.length,
      restoredCount: 0,
    };
  }

  const ops = docs.map((doc) => {
    const cleanDoc = { ...doc };
    delete cleanDoc.archivedAt;
    return {
      updateOne: {
        filter: { _id: doc._id },
        update: {
          $set: {
            ...cleanDoc,
            userId: cleanUid,
            restoredAt: now,
          },
        },
        upsert: true,
      },
    };
  });

  await liveCol.bulkWrite(ops, { ordered: false });
  const ids = docs.map((doc) => doc._id).filter((id) => id !== undefined && id !== null);
  if (ids.length > 0) {
    await archiveCol.deleteMany({ _id: { $in: ids }, userId: cleanUid });
  }

  return {
    dryRun: false,
    userId: cleanUid,
    matchedCount: docs.length,
    restoredCount: ids.length,
  };
}

module.exports = {
  DEFAULT_ARCHIVE_DAYS,
  DEFAULT_BATCH_SIZE,
  MIN_RETENTION_DAYS,
  archiveColdOutreachHistory,
  computeCutoffDate,
  restoreArchivedOutreach,
};
