export declare const SCROLL_STORAGE_PREFIX: string;

export declare function saveScrollPosition(key: string, y?: number): number;

export declare function getSavedScrollPosition(key: string): number | null;

export declare function clearScrollPosition(key: string): void;

export declare function clearAllScrollPositions(): void;

export declare function restoreWindowScroll(
  key: string,
  options?: {
    fallbackY?: number;
    scrollFn?: (top: number) => void;
    raf?: (cb: () => void) => unknown;
  },
): number;
