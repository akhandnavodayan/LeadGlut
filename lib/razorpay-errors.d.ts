export declare class RazorpayGatewayError extends Error {
  status: number;
  code: string;
  constructor(message: string, status?: number, code?: string);
}

export declare function getRazorpayCredentialEpoch(
  keyId: string | undefined,
  keySecret: string | undefined,
): string;
export declare function sanitizeGatewayText(raw: unknown): string;
export declare function mapRazorpayGatewayError(
  err: unknown,
  fallback?: string,
): RazorpayGatewayError;
