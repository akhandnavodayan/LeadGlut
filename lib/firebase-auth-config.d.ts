export declare const DEFAULT_FIREBASE_AUTH_DOMAIN: string;
export declare const SAME_ORIGIN_AUTH_HOSTS: readonly string[];
export declare function sanitizeAuthDomainValue(raw: unknown): string;
export declare function resolveFirebaseAuthDomain(options?: {
  hostname?: string;
  envAuthDomain?: string;
  sameOriginFlag?: string;
}): string;
