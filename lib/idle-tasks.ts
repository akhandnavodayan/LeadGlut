export type CancelIdleHandle = () => void;

type IdleDeadlineLike = {
  didTimeout: boolean;
  timeRemaining: () => number;
};

type WindowWithIdle = Window & {
  requestIdleCallback?: (
    cb: (deadline: IdleDeadlineLike) => void,
    options?: { timeout: number },
  ) => number;
  cancelIdleCallback?: (handle: number) => void;
};

/**
 * Schedules non-urgent background work (metrics warmups, secondary fetches)
 * using browser requestIdleCallback with a clean 16ms setTimeout fallback.
 */
export function scheduleIdleTask(
  task: () => void,
  options?: { timeoutMs?: number },
): CancelIdleHandle {
  if (typeof window === "undefined") {
    const timer = setTimeout(task, 0);
    if (typeof timer?.unref === "function") timer.unref();
    return () => clearTimeout(timer);
  }

  const win = window as WindowWithIdle;
  if (typeof win.requestIdleCallback === "function") {
    const id = win.requestIdleCallback(
      () => {
        task();
      },
      { timeout: Math.max(100, Number(options?.timeoutMs ?? 1500)) },
    );
    return () => {
      win.cancelIdleCallback?.(id);
    };
  }

  const timer = window.setTimeout(task, 16);
  return () => {
    window.clearTimeout(timer);
  };
}

/**
 * Processes a list in small time-sliced chunks (< 12ms per slice) inside idle slots
 * so UI scrolling and typing stay responsive well under the 50ms long-task budget.
 */
export function runIdleChunked<T>(
  items: T[],
  step: (item: T, index: number) => void,
  options?: { sliceBudgetMs?: number; onDone?: () => void },
): CancelIdleHandle {
  const list = Array.isArray(items) ? items : [];
  if (list.length === 0) {
    options?.onDone?.();
    return () => undefined;
  }

  const sliceBudgetMs = Math.max(4, Math.min(20, Number(options?.sliceBudgetMs ?? 12)));
  let index = 0;
  let cancelled = false;
  let cancelPending: CancelIdleHandle = () => undefined;

  const scheduleNext = () => {
    if (cancelled) return;
    cancelPending = scheduleIdleTask(() => {
      if (cancelled) return;
      const start = typeof performance !== "undefined" ? performance.now() : Date.now();
      while (index < list.length) {
        step(list[index], index);
        index += 1;
        const now = typeof performance !== "undefined" ? performance.now() : Date.now();
        if (now - start >= sliceBudgetMs) break;
      }
      if (index < list.length) {
        scheduleNext();
      } else {
        options?.onDone?.();
      }
    });
  };

  scheduleNext();
  return () => {
    cancelled = true;
    cancelPending();
  };
}
