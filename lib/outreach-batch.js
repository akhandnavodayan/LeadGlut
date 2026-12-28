"use strict";

const crypto = require("node:crypto");
const { isLikelyMobilePhone, selectPriorityWhatsAppLeads } = require("./lead-priority");

const MAX_WHATSAPP_BATCH_SIZE = 20;
const MAX_SMS_BATCH_SIZE = 50;
const MAX_EMAIL_BATCH_SIZE = 50;
const MAX_DELETE_BATCH_SIZE = 200;
const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{8,128}$/;

/**
 * Checks whether a lead identifier is safe and structurally valid for Firestore/MongoDB paths.
 */
function isValidLeadId(value) {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    value.trim().length <= 1500 &&
    !value.includes("/")
  );
}

/**
 * Validates or synthesizes a worker-safe idempotency key matching /^[A-Za-z0-9._:-]{8,128}$/.
 */
function resolveBatchIdempotencyKey(value, prefix, leadId) {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (IDEMPOTENCY_KEY_PATTERN.test(trimmed)) {
      return trimmed;
    }
  }
  const safePrefix = String(prefix || "batch").replace(/[^A-Za-z0-9._:-]/g, "").slice(0, 16) || "batch";
  const safeLead = String(leadId || "lead").replace(/[^A-Za-z0-9._:-]/g, "_").slice(0, 64) || "lead";
  const suffix = crypto.randomUUID().replace(/-/g, "").slice(0, 12);
  return `${safePrefix}_${safeLead}_${suffix}`.slice(0, 128);
}

/**
 * Validates an array of batch outreach items, preserving index ordering and filtering duplicate lead IDs.
 */
function parseBatchRequestItems({ rawItems, maxItems, channelLabel, normalizeItem }) {
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    return {
      ok: false,
      status: 400,
      error: `Select at least 1 lead before sending a ${channelLabel} batch.`,
    };
  }
  if (rawItems.length > maxItems) {
    return {
      ok: false,
      status: 400,
      error: `You can queue up to ${maxItems} ${channelLabel} messages in a single batch.`,
    };
  }

  const seenLeadIds = new Set();
  const validItems = [];
  const invalidResults = [];

  for (let index = 0; index < rawItems.length; index += 1) {
    const rawEntry = rawItems[index];
    if (!rawEntry || typeof rawEntry !== "object" || Array.isArray(rawEntry)) {
      invalidResults.push({
        index,
        result: {
          leadId: `item-${index + 1}`,
          ok: false,
          status: 400,
          code: "INVALID_ITEM",
          error: "Invalid batch item payload.",
        },
      });
      continue;
    }

    const normalized = normalizeItem(rawEntry, index);
    if (!normalized.ok) {
      invalidResults.push({
        index,
        result: {
          leadId: normalized.leadId || `item-${index + 1}`,
          ok: false,
          status: normalized.status ?? 400,
          code: normalized.code ?? "INVALID_ITEM",
          error: normalized.error,
        },
      });
      continue;
    }

    if (seenLeadIds.has(normalized.leadId)) {
      invalidResults.push({
        index,
        result: {
          leadId: normalized.leadId,
          ok: false,
          status: 409,
          code: "DUPLICATE_IN_BATCH",
          error: "Duplicate lead skipped from batch.",
          skipped: true,
        },
      });
      continue;
    }

    seenLeadIds.add(normalized.leadId);
    validItems.push({
      index,
      leadId: normalized.leadId,
      value: normalized.value,
    });
  }

  return {
    ok: true,
    data: {
      validItems,
      invalidResults,
      totalRequested: rawItems.length,
    },
  };
}

/**
 * Executes batch outreach items with bounded concurrency and stops remaining work when an account-wide blocker occurs.
 */
async function executeBatchItems({
  parsed,
  concurrency = 1,
  isFatalStop,
  execute,
  createSkippedResult,
  createFallbackResult,
}) {
  const orderedResults = new Array(parsed.totalRequested);
  for (const invalid of parsed.invalidResults) {
    orderedResults[invalid.index] = invalid.result;
  }

  const safeConcurrency = Math.max(1, Math.min(concurrency, parsed.validItems.length || 1));
  let cursor = 0;
  let fatalBlocker = null;

  const runWorker = async () => {
    while (true) {
      const nextPos = cursor;
      cursor += 1;
      if (nextPos >= parsed.validItems.length) return;
      const entry = parsed.validItems[nextPos];
      if (fatalBlocker) {
        orderedResults[entry.index] = createSkippedResult(entry, fatalBlocker);
        continue;
      }
      const outcome = await execute(entry);
      orderedResults[entry.index] = outcome;
      if (!outcome.ok && isFatalStop?.(outcome) && !fatalBlocker) {
        fatalBlocker = outcome;
      }
    }
  };

  await Promise.all(Array.from({ length: safeConcurrency }, () => runWorker()));

  for (const entry of parsed.validItems) {
    if (!orderedResults[entry.index]) {
      orderedResults[entry.index] = createFallbackResult(entry);
    }
  }
  return orderedResults;
}

module.exports = {
  IDEMPOTENCY_KEY_PATTERN,
  MAX_DELETE_BATCH_SIZE,
  MAX_EMAIL_BATCH_SIZE,
  MAX_SMS_BATCH_SIZE,
  MAX_WHATSAPP_BATCH_SIZE,
  executeBatchItems,
  isLikelyMobilePhone,
  isValidLeadId,
  parseBatchRequestItems,
  resolveBatchIdempotencyKey,
  selectPriorityWhatsAppLeads,
};
