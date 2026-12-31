export type PublicQuote = {
  token: string;
  businessName: string;
  title: string;
  amountInr: number;
  deliverables: string[];
  notes: string;
  upiId: string;
  upiPayUri: string;
  paymentLinkUrl: string;
  agencyName: string;
  status: string;
  expiresAt: string | null;
  paidAt: string | null;
  createdAt: string | null;
};

export declare function validateUpiId(raw?: unknown): string;
export declare function buildUpiPaymentUri(params: {
  upiId?: string;
  payeeName?: string;
  amountInr: number;
  note?: string;
}): string;
export declare function createWorkspaceQuote(params: {
  db?: unknown;
  mongoDb?: unknown;
  userId: string;
  leadId: string;
  businessName?: string;
  title: string;
  amountInr: number;
  deliverables?: string[];
  upiId?: string;
  paymentLinkUrl?: string;
  agencyName?: string;
  notes?: string;
  validDays?: number;
  now?: Date;
}): Promise<PublicQuote & { userId: string; leadId: string }>;
export declare function transitionQuoteStatus(params: {
  db?: unknown;
  mongoDb?: unknown;
  userId: string;
  token: string;
  status: "paid" | "declined";
  now?: Date;
}): Promise<PublicQuote | null>;
export declare function getQuoteByToken(params: {
  db?: unknown;
  mongoDb?: unknown;
  token: string;
}): Promise<PublicQuote | null>;
export declare function sanitizePublicQuote(quote: unknown): PublicQuote | null;
