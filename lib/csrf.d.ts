export declare const COOKIE_MUTATING_PATHS: Set<string>;
export declare const WEBHOOK_EXEMPT_PATHS: Set<string>;

export function verifySameOriginCsrf(input?: {
  method?: string;
  pathname?: string;
  headers?: Headers | Record<string, string | undefined>;
  allowedOrigins?: string[];
}): {
  allowed: boolean;
  reason?: string;
  origin?: string;
  status?: number;
  code?: string;
  error?: string;
};
