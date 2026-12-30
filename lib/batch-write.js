"use strict";

const { logger } = require("./structured-logger");

const DEFAULT_BULK_BATCH_SIZE = 100;

/**
 * Executes large MongoDB bulkWrite arrays in bounded chunks (`ordered: false`)
 * so single failing rows are surfaced cleanly without blocking or corrupting sibling rows.
 */
async function executeMongoBulkWrites(
  collection,
  operations,
  options = {},
) {
  const ops = Array.isArray(operations) ? operations.filter(Boolean) : [];
  if (!collection || typeof collection.bulkWrite !== "function" || ops.length === 0) {
    return {
      batches: 0,
      totalOps: ops.length,
      succeededCount: 0,
      failedCount: 0,
      errors: [],
    };
  }

  const batchSize = Math.max(1, Math.min(250, Number(options.batchSize || DEFAULT_BULK_BATCH_SIZE)));
  let batches = 0;
  let succeededCount = 0;
  const errors = [];

  for (let start = 0; start < ops.length; start += batchSize) {
    const chunk = ops.slice(start, start + batchSize);
    batches += 1;
    try {
      const res = await collection.bulkWrite(chunk, { ordered: false });
      const written =
        Number(res?.upsertedCount || 0) +
        Number(res?.modifiedCount || 0) +
        Number(res?.insertedCount || 0) +
        Number(res?.matchedCount || 0);
      succeededCount += Math.max(chunk.length, written > 0 ? Math.min(chunk.length, written) : chunk.length);
    } catch (error) {
      const writeErrors = Array.isArray(error?.writeErrors)
        ? error.writeErrors
        : Array.isArray(error?.result?.writeErrors)
          ? error.result.writeErrors
          : null;
      if (writeErrors && writeErrors.length > 0) {
        const failedInChunk = writeErrors.length;
        succeededCount += Math.max(0, chunk.length - failedInChunk);
        for (const item of writeErrors.slice(0, 20)) {
          errors.push({
            batchIndex: batches - 1,
            opIndex: start + Number(item?.index ?? 0),
            code: item?.code ?? null,
            message: String(item?.errmsg || item?.message || "Bulk row write failed").slice(0, 200),
          });
        }
      } else {
        errors.push({
          batchIndex: batches - 1,
          opIndex: start,
          code: error?.code ?? null,
          message: String(error?.message || "Batch bulkWrite failed").slice(0, 200),
        });
        if (options.throwOnBatchFailure) {
          throw error;
        }
      }
      logger.warn("db.bulk_write_partial_failure", {
        collection: collection.collectionName || "unknown",
        batchIndex: batches - 1,
        chunkSize: chunk.length,
        errorCount: errors.length,
      });
    }
  }

  return {
    batches,
    totalOps: ops.length,
    succeededCount,
    failedCount: Math.max(0, ops.length - succeededCount),
    errors,
  };
}

module.exports = {
  DEFAULT_BULK_BATCH_SIZE,
  executeMongoBulkWrites,
};
