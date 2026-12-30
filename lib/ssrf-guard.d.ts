export declare class SsrfBlockedError extends Error {
  code: string;
  status: number;
}

export declare function isPrivateOrReservedIp(address: unknown): boolean;
export declare function isPrivateHostname(hostname: unknown): boolean;
export declare function assertSafeOutboundUrl(
  rawUrl: string,
  options?: {
    allowHttp?: boolean;
    lookup?: unknown;
    label?: string;
  },
): Promise<string>;
export declare function safeOutboundFetch(
  rawUrl: string,
  init?: RequestInit,
  options?: {
    allowHttp?: boolean;
    allowRedirects?: boolean;
    maxRedirects?: number;
    lookup?: unknown;
    fetchImpl?: typeof fetch;
    label?: string;
  },
): Promise<Response>;
