"use strict";

function clampTimeoutMs(rawValue, fallback, min = 1000, max = 60000) {
  const parsed = Number(rawValue);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.max(min, Math.min(max, Math.round(parsed)));
}

const DEFAULT_MONGO_MAX_TIME_MS = clampTimeoutMs(
  process.env.MONGODB_OPERATION_TIMEOUT_MS,
  8000,
  2000,
  30000,
);

const MONGO_TIMEOUT_METHODS = new Map([
  ["findOne", 1],
  ["countDocuments", 1],
  ["distinct", 2],
  ["estimatedDocumentCount", 0],
  ["updateOne", 2],
  ["updateMany", 2],
  ["deleteOne", 1],
  ["deleteMany", 1],
  ["findOneAndUpdate", 2],
  ["findOneAndDelete", 1],
]);

/**
 * Error thrown when a database or external service call exceeds its time budget.
 */
class TimeoutError extends Error {
  constructor(
    message = "The request took too long. Please try again.",
    status = 504,
    code = "GATEWAY_TIMEOUT",
  ) {
    super(message);
    this.name = "TimeoutError";
    this.status = status;
    this.code = code;
  }
}

/**
 * Returns true if an error was caused by a request, database, or socket timeout.
 */
function isTimeoutError(error) {
  if (!error || typeof error !== "object") return false;
  if (error instanceof TimeoutError) return true;
  const name = "name" in error ? String(error.name) : "";
  const code = "code" in error ? error.code : "";
  const message = "message" in error ? String(error.message) : "";
  return (
    name === "TimeoutError" ||
    name === "AbortError" ||
    name === "MongoExecutionTimeoutError" ||
    code === "GATEWAY_TIMEOUT" ||
    code === "DEADLINE_EXCEEDED" ||
    code === "SMTP_TIMEOUT" ||
    code === "ETIMEDOUT" ||
    code === "ESOCKETTIMEDOUT" ||
    code === 50 ||
    /timed out|timeout exceeded|maxtimems|operation was aborted due to timeout/i.test(message)
  );
}

/**
 * Bounds any promise-returning operation with an explicit timer and cleans up the timer.
 */
async function runWithTimeout(
  operation,
  timeoutMs = 8000,
  message = "The request took too long. Please try again.",
) {
  const effectiveMs = Math.max(10, Math.round(Number(timeoutMs) || 8000));
  let timer;
  const deadlinePromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(new TimeoutError(message, 504, "GATEWAY_TIMEOUT"));
    }, effectiveMs);
    if (typeof timer?.unref === "function") {
      timer.unref();
    }
  });

  try {
    const taskPromise = typeof operation === "function" ? Promise.resolve().then(operation) : Promise.resolve(operation);
    return await Promise.race([taskPromise, deadlinePromise]);
  } finally {
    clearTimeout(timer);
  }
}

function isRealMongoCollection(collection) {
  return Boolean(
    collection &&
      typeof collection === "object" &&
      (typeof collection.dbName === "string" || collection.s?.db),
  );
}

let _telemetryMod = null;
function telemetry() {
  if (!_telemetryMod) {
    _telemetryMod = require("./telemetry");
  }
  return _telemetryMod;
}

/**
 * Wraps a MongoDB collection so queries/writes enforce default server maxTimeMS, promise deadlines, and OpenTelemetry spans.
 */
function wrapCollectionWithTimeout(collection, maxTimeMs = DEFAULT_MONGO_MAX_TIME_MS) {
  if (!collection || typeof collection !== "object") return collection;
  const budgetMs = Math.max(50, Math.round(Number(maxTimeMs) || DEFAULT_MONGO_MAX_TIME_MS));
  const promiseBudgetMs = budgetMs + 1500;
  const realCollection = isRealMongoCollection(collection);
  const collectionName = String(collection.collectionName || "collection");

  return new Proxy(collection, {
    get(target, prop, receiver) {
      const original = Reflect.get(target, prop, receiver);
      if (typeof original !== "function") {
        return original;
      }

      if (prop === "find" || prop === "aggregate") {
        return (...args) => {
          let cursor = original.apply(target, args);
          if (cursor && typeof cursor.maxTimeMS === "function") {
            const explicitOpt = args[1];
            if (!explicitOpt || explicitOpt.maxTimeMS === undefined) {
              cursor = cursor.maxTimeMS(budgetMs);
            }
          }
          if (cursor && typeof cursor.toArray === "function") {
            return new Proxy(cursor, {
              get(cTarget, cProp, cReceiver) {
                const cOrig = Reflect.get(cTarget, cProp, cReceiver);
                if (typeof cOrig !== "function") return cOrig;
                if (cProp === "toArray") {
                  return (...toArrArgs) =>
                    telemetry().withSpan(
                      `db.mongodb.${collectionName}.${String(prop)}`,
                      {
                        kind: "CLIENT",
                        attributes: {
                          "db.system": "mongodb",
                          "db.collection": collectionName,
                          "db.operation": String(prop),
                        },
                      },
                      () =>
                        runWithTimeout(
                          () => cOrig.apply(cTarget, toArrArgs),
                          promiseBudgetMs,
                          "Database query timed out. Please try again in a moment.",
                        ),
                    );
                }
                return (...mArgs) => {
                  const next = cOrig.apply(cTarget, mArgs);
                  return next === cTarget ? cursor : next;
                };
              },
            });
          }
          return cursor;
        };
      }

      if (MONGO_TIMEOUT_METHODS.has(String(prop))) {
        const optIndex = MONGO_TIMEOUT_METHODS.get(String(prop));
        return (...args) => {
          const forwarded = [...args];
          if (realCollection && optIndex !== undefined) {
            const existing = forwarded[optIndex];
            if (!existing || (typeof existing === "object" && existing.maxTimeMS === undefined)) {
              forwarded[optIndex] = { ...(existing || {}), maxTimeMS: budgetMs };
            }
          }
          return telemetry().withSpan(
            `db.mongodb.${collectionName}.${String(prop)}`,
            {
              kind: "CLIENT",
              attributes: {
                "db.system": "mongodb",
                "db.collection": collectionName,
                "db.operation": String(prop),
              },
            },
            () =>
              runWithTimeout(
                () => original.apply(target, forwarded),
                promiseBudgetMs,
                "Database query timed out. Please try again in a moment.",
              ),
          );
        };
      }

      return original.bind(target);
    },
  });
}

module.exports = {
  DEFAULT_MONGO_MAX_TIME_MS,
  TimeoutError,
  clampTimeoutMs,
  isTimeoutError,
  runWithTimeout,
  wrapCollectionWithTimeout,
};
