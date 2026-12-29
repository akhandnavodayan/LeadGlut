"use strict";

const { isMongoConfigured, tryMongoCollection } = require("./mongo-client");
const { getOrLoadCached, invalidateCachePrefix } = require("./ttl-cache");
const {
  DEFAULT_FEATURE_FLAGS,
  FEATURE_FLAG_LABELS,
  sanitizeFlagsMap,
} = require("./feature-flags-shared");

async function getFeatureFlags(options = {}) {
  if (options.fresh) {
    invalidateCachePrefix("flags:");
  }
  return getOrLoadCached("flags:global", 10_000, async () => {
    if (!isMongoConfigured()) return { ...DEFAULT_FEATURE_FLAGS };
    const col = await tryMongoCollection("feature_flags").catch(() => null);
    if (!col) return { ...DEFAULT_FEATURE_FLAGS };
    const doc = await col.findOne({ _id: "global" }).catch(() => null);
    return sanitizeFlagsMap(doc?.flags || doc);
  });
}

async function isFeatureEnabled(flagKey) {
  if (!Object.prototype.hasOwnProperty.call(DEFAULT_FEATURE_FLAGS, flagKey)) {
    return true;
  }
  const flags = await getFeatureFlags();
  return flags[flagKey] !== false;
}

async function assertFeatureEnabled(flagKey, message) {
  const enabled = await isFeatureEnabled(flagKey);
  if (!enabled) {
    const meta = FEATURE_FLAG_LABELS[flagKey];
    const err = new Error(
      message || `${meta?.label || "This feature"} is temporarily turned off for maintenance.`,
    );
    err.status = 503;
    err.code = "FEATURE_DISABLED";
    throw err;
  }
}

async function updateFeatureFlags(patch = {}, updatedBy = "admin") {
  const current = await getFeatureFlags({ fresh: true });
  const merged = { ...current };
  for (const key of Object.keys(DEFAULT_FEATURE_FLAGS)) {
    if (typeof patch[key] === "boolean") {
      merged[key] = patch[key];
    }
  }
  if (isMongoConfigured()) {
    const col = await tryMongoCollection("feature_flags").catch(() => null);
    if (col) {
      await col.updateOne(
        { _id: "global" },
        {
          $set: {
            flags: merged,
            updatedAt: new Date(),
            updatedBy: String(updatedBy || "admin"),
          },
          $setOnInsert: { createdAt: new Date() },
        },
        { upsert: true },
      );
    }
  }
  invalidateCachePrefix("flags:");
  return merged;
}

module.exports = {
  DEFAULT_FEATURE_FLAGS,
  FEATURE_FLAG_LABELS,
  assertFeatureEnabled,
  getFeatureFlags,
  isFeatureEnabled,
  sanitizeFlagsMap,
  updateFeatureFlags,
};
