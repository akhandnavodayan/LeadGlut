export const MANUAL_UPI_COLLECTION: "manual_upi_requests";
export const MANUAL_UPI_UTR_RE: RegExp;
export const MAX_MANUAL_UPI_PENDING_PER_USER: number;
export const MAX_MANUAL_UPI_AMOUNT_INR: number;
export const DUPLICATE_UTR_MESSAGE: string;

export interface ManualUpiRequestDto {
  id: string;
  amountInr: number;
  utr: string;
  status: "pending" | "approved" | "rejected" | "approving" | string;
  upiIdSnapshot: string;
  rejectionReason: string | null;
  screenshotUrl: string | null;
  firstRechargeBonusGranted: boolean;
  reviewedAt: string | null;
  createdAt: string | null;
  updatedAt: string | null;
  uid?: string;
  userEmail?: string | null;
  userName?: string | null;
  reviewedBy?: string | null;
  creditedOrderId?: string | null;
}

export function normalizeManualUtr(raw: unknown): string;
export function normalizeManualAmountInr(rawAmount: unknown, minRechargeInr?: number): number;
export function submitManualUpiRequest(params: {
  db: FirebaseFirestore.Firestore;
  user: { uid: string; email?: string | null; email_verified?: boolean; name?: string | null };
  amountInr: number;
  minRechargeInr?: number;
  utr: string;
  screenshotDataUrl?: string;
  upiIdSnapshot?: string;
  now?: Date;
}): Promise<ManualUpiRequestDto>;
export function listUserManualUpiRequests(params: {
  db?: FirebaseFirestore.Firestore;
  uid: string;
  limit?: number;
}): Promise<ManualUpiRequestDto[]>;
export function listAdminManualUpiRequests(params?: {
  db?: FirebaseFirestore.Firestore;
  status?: string;
  q?: string;
  limit?: number;
}): Promise<{
  requests: ManualUpiRequestDto[];
  counts: { all: number; pending: number; approved: number; rejected: number };
}>;
export function decideManualUpiRequest(params: {
  db: FirebaseFirestore.Firestore;
  requestId: string;
  action: "approve" | "reject";
  rejectionReason?: string;
  admin: { uid: string; email?: string | null };
  settleReferral?: ((
    db: FirebaseFirestore.Firestore,
    uid: string,
    topUpAmountPaise: number,
    now?: Date,
  ) => Promise<unknown>) | null;
  now?: Date;
}): Promise<{
  ok: true;
  action: "approve" | "reject";
  credited: boolean;
  balance: number | null;
  firstRechargeBonusGranted: boolean;
  request: ManualUpiRequestDto;
}>;
