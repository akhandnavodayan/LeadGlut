export const SEARCH_DEBOUNCE_MS: number;

export function isAbortError(error: unknown): boolean;

export function createDebouncedAbortSearch<TResult = unknown>(options: {
  delayMs?: number;
  fetcher: (query: string, signal: AbortSignal) => Promise<TResult>;
  onResult?: (result: TResult, query: string) => void;
  onError?: (error: unknown, query: string) => void;
}): {
  cancel: () => void;
  trigger: (rawQuery: string) => void;
  isPending: () => boolean;
  hasInFlight: () => boolean;
};

export function createLatestRequestGuard(): {
  begin: () => {
    seq: number;
    signal: AbortSignal;
    isCurrent: () => boolean;
    done: () => void;
  };
  abort: () => void;
  currentSeq: () => number;
};
