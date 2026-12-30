"use strict";

const { getRequestContext } = require("./structured-logger");

function clampTimeoutMs(rawValue, fallback, min = 1000, max = 60000) {
  const parsed = Number(rawValue);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.max(min, Math.min(max, Math.round(parsed)));
}

const DEFAULT_REQUEST_DEADLINE_MS = clampTimeoutMs(
  process.env.REQUEST_DEADLINE_MS,
  10_000,
  1000,
  60_000,
);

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
 * Error thrown when a database, request deadline, or external service call exceeds its time budget.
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

function getRequestDeadlineSignal() {
  return getRequestContext()?.abortSignal || null;
}

function getRemainingRequestBudgetMs(requestedMs = DEFAULT_REQUEST_DEADLINE_MS, nowMs = Date.now()) {
  const safeRequested = Math.max(1, Math.round(Number(requestedMs) || DEFAULT_REQUEST_DEADLINE_MS));
  const ctx = getRequestContext();
  if (typeof ctx?.deadlineAtMs !== "number" || !Number.isFinite(ctx.deadlineAtMs)) {
    return safeRequested;
  }
  const remaining = Math.max(0, Math.floor(ctx.deadlineAtMs - nowMs));
  return Math.min(safeRequested, remaining);
}

function throwIfRequestAborted(message = "The request exceeded its deadline or was cancelled.") {
  const ctx = getRequestContext();
  const signal = ctx?.abortSignal;
  if (signal?.aborted) {
    const clientCancelled = signal.reason === "CLIENT_ABORT";
    throw new TimeoutError(
      clientCancelled ? "Request was cancelled by the client." : message,
      clientCancelled ? 499 : 504,
      clientCancelled ? "CLIENT_ABORTED" : "GATEWAY_TIMEOUT",
    );
  }
  if (typeof ctx?.deadlineAtMs === "number" && Date.now() >= ctx.deadlineAtMs) {
    throw new TimeoutError(message, 504, "GATEWAY_TIMEOUT");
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
    code === "CLIENT_ABORTED" ||
    code === "DEADLINE_EXCEEDED" ||
    code === "SMTP_TIMEOUT" ||
    code === "ETIMEDOUT" ||
    code === "ESOCKETTIMEDOUT" ||
    code === 50 ||
    /timed out|timeout exceeded|maxtimems|operation was aborted due to timeout/i.test(message)
  );
}

/**
 * Bounds any promise-returning operation with remaining request deadline & cancellation signal.
 */
async function runWithTimeout(
  operation,
  timeoutMs = 8000,
  message = "The request took too long. Please try again.",
) {
  throwIfRequestAborted(message);
  const requestedMs = Math.max(10, Math.round(Number(timeoutMs) || 8000));
  const effectiveMs = getRemainingRequestBudgetMs(requestedMs);
  if (effectiveMs <= 0) {
    throw new TimeoutError(message, 504, "GATEWAY_TIMEOUT");
  }

  const reqSignal = getRequestDeadlineSignal();
  let timer;
  let onAbort;
  const deadlinePromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(new TimeoutError(message, 504, "GATEWAY_TIMEOUT"));
    }, effectiveMs);
    if (typeof timer?.unref === "function") {
      timer.unref();
    }
    if (reqSignal && typeof reqSignal.addEventListener === "function") {
      onAbort = () => {
        const clientCancelled = reqSignal.reason === "CLIENT_ABORT";
        reject(
          new TimeoutError(
            clientCancelled ? "Request was cancelled by the client." : message,
            clientCancelled ? 499 : 504,
            clientCancelled ? "CLIENT_ABORTED" : "GATEWAY_TIMEOUT",
          ),
        );
      };
      reqSignal.addEventListener("abort", onAbort, { once: true });
    }
  });

  try {
    const taskPromise =
      typeof operation === "function"
        ? Promise.resolve().then(() => operation(reqSignal))
        : Promise.resolve(operation);
    return await Promise.race([taskPromise, deadlinePromise]);
  } finally {
    if (timer) clearTimeout(timer);
    if (reqSignal && onAbort && typeof reqSignal.removeEventListener === "function") {
      reqSignal.removeEventListener("abort", onAbort);
    }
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
 * Wraps a MongoDB collection so queries/writes enforce remaining request maxTimeMS, promise deadlines, and spans.
 */
function wrapCollectionWithTimeout(collection, maxTimeMs = DEFAULT_MONGO_MAX_TIME_MS) {
  if (!collection || typeof collection !== "object") return collection;
  const budgetMs = Math.max(50, Math.round(Number(maxTimeMs) || DEFAULT_MONGO_MAX_TIME_MS));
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
          throwIfRequestAborted("Database query skipped because the request deadline already expired.");
          const liveBudgetMs = Math.max(10, getRemainingRequestBudgetMs(budgetMs));
          const livePromiseMs = Math.min(liveBudgetMs + 1500, getRemainingRequestBudgetMs(budgetMs + 1500));
          let cursor = original.apply(target, args);
          if (cursor && typeof cursor.maxTimeMS === "function") {
            const explicitOpt = args[1];
            if (!explicitOpt || explicitOpt.maxTimeMS === undefined) {
              cursor = cursor.maxTimeMS(liveBudgetMs);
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
                          livePromiseMs,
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
          try {
            throwIfRequestAborted("Database operation skipped because the request deadline already expired.");
          } catch (err) {
            return Promise.reject(err);
          }
          const liveBudgetMs = Math.max(10, getRemainingRequestBudgetMs(budgetMs));
          const livePromiseMs = Math.min(liveBudgetMs + 1500, getRemainingRequestBudgetMs(budgetMs + 1500));
          const forwarded = [...args];
          if (realCollection && optIndex !== undefined) {
            const existing = forwarded[optIndex];
            if (!existing || (typeof existing === "object" && existing.maxTimeMS === undefined)) {
              forwarded[optIndex] = { ...(existing || {}), maxTimeMS: liveBudgetMs };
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
                livePromiseMs,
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
  DEFAULT_REQUEST_DEADLINE_MS,
  TimeoutError,
  clampTimeoutMs,
  getRemainingRequestBudgetMs,
  getRequestDeadlineSignal,
  isTimeoutError,
  runWithTimeout,
  throwIfRequestAborted,
  wrapCollectionWithTimeout,
};
