"use strict";

const SEARCH_DEBOUNCE_MS = 300;

function isAbortError(error) {
  return Boolean(
    error &&
      typeof error === "object" &&
      (error.name === "AbortError" || error.code === "ABORT_ERR"),
  );
}

/**
 * Debounces search input (default 300 ms) and aborts any earlier in-flight request cleanly.
 */
function createDebouncedAbortSearch({
  delayMs = SEARCH_DEBOUNCE_MS,
  fetcher,
  onResult,
  onError,
} = {}) {
  const effectiveDelayMs = Math.max(0, Number(delayMs) || SEARCH_DEBOUNCE_MS);
  let timer = null;
  let activeController = null;
  let sequence = 0;

  function abortActive() {
    if (activeController) {
      try {
        activeController.abort();
      } catch {
        // Ignore abort cleanup errors
      }
      activeController = null;
    }
  }

  function cancel() {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    abortActive();
    sequence += 1;
  }

  function trigger(rawQuery) {
    const query = typeof rawQuery === "string" ? rawQuery.trim() : "";
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    abortActive();
    sequence += 1;
    const mySeq = sequence;

    timer = setTimeout(async () => {
      timer = null;
      if (mySeq !== sequence) return;
      const controller = new AbortController();
      activeController = controller;
      try {
        const result = await fetcher(query, controller.signal);
        if (controller.signal.aborted || mySeq !== sequence) {
          return;
        }
        onResult?.(result, query);
      } catch (error) {
        if (controller.signal.aborted || isAbortError(error) || mySeq !== sequence) {
          return;
        }
        onError?.(error, query);
      } finally {
        if (activeController === controller) {
          activeController = null;
        }
      }
    }, effectiveDelayMs);

    if (typeof timer?.unref === "function") {
      timer.unref();
    }
  }

  return {
    cancel,
    trigger,
    isPending: () => Boolean(timer),
    hasInFlight: () => Boolean(activeController),
  };
}

/**
 * Coordinates overlapping async UI refreshes so calling begin() aborts any older
 * in-flight AbortController and provides isCurrent(seq) to ignore stale responses.
 */
function createLatestRequestGuard() {
  let seq = 0;
  let activeController = null;

  function begin() {
    if (activeController) {
      try {
        activeController.abort();
      } catch {
        // Ignore abort cleanup
      }
    }
    seq += 1;
    const controller = new AbortController();
    activeController = controller;
    return {
      seq,
      signal: controller.signal,
      isCurrent: () => seq === currentSeq() && !controller.signal.aborted,
      done: () => {
        if (activeController === controller) activeController = null;
      },
    };
  }

  function currentSeq() {
    return seq;
  }

  function abort() {
    seq += 1;
    if (activeController) {
      try {
        activeController.abort();
      } catch {
        // Ignore abort cleanup
      }
      activeController = null;
    }
  }

  return { begin, abort, currentSeq };
}

module.exports = {
  SEARCH_DEBOUNCE_MS,
  createDebouncedAbortSearch,
  createLatestRequestGuard,
  isAbortError,
};
