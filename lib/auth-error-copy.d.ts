export declare const UNIFORM_LOGIN_ERROR_MESSAGE: string;
export declare const AUTH_TIMING_FLOOR_MS: number;
export declare const SIGN_IN_AUTH_MESSAGES: Record<string, string>;

export declare function mapSignInAuthError(code: unknown, fallback?: string): string;
export declare function isPopupDismissedCode(code: unknown): boolean;
export declare function isPopupBlockedCode(code: unknown): boolean;
export declare function mapSocialAuthError(
  code: unknown,
  providerName?: string,
  fallback?: string,
): string;
export declare function waitForAuthTimingFloor(
  startedAtMs: number,
  floorMs?: number,
): Promise<void>;
