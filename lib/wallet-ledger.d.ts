export const LEAD_UNLOCK_PRICE_PAISE: 100;
export const FIRST_RECHARGE_BONUS_PAISE: 1000;
export const MIN_FIRST_RECHARGE_PAISE: 10000;
export const LEAD100_CREDIT_PAISE: 10000;
export function normalizePhoneToE164(value: unknown): string | null;

export class WalletOperationError extends Error {
  constructor(
    message: string,
    status: number,
    code: string,
    details?: Record<string, number> | null,
  );
  status: number;
  code: string;
  details: Record<string, number> | null;
}

export function getWalletBalancePaise(user: Record<string, unknown>): number;
export function getWalletTransactionHistory(
  db: FirebaseFirestore.Firestore,
  uid: string,
  limitCount?: number,
): Promise<Array<{
  id: string;
  type: string;
  amount: number;
  amountPaise: number;
  balanceAfter: number | null;
  leadName: string | null;
  note: string | null;
  coupon: string | null;
  orderId: string | null;
  paymentId: string | null;
  createdAtIso: string | null;
  createdAt: { seconds: number; _seconds: number } | null;
}>>;
export function walletBalanceFields(balancePaise: number, updatedAt?: Date): Record<string, unknown>;
export function rupeesToPaise(amount: number): number;
export function isAvailableLead(lead: Record<string, unknown>): boolean;
export function initializeWallet(
  db: FirebaseFirestore.Firestore,
  user: { uid: string; email?: string | null; email_verified?: boolean; name?: string | null },
  now?: Date,
): Promise<{
  balancePaise: number;
  phoneVerified: boolean;
  phoneE164: string | null;
  firstRechargeBonusClaimed: boolean;
  quotaDegraded?: boolean;
}>;
export function redeemLead100Coupon(
  db: FirebaseFirestore.Firestore,
  user: { uid: string; email: string },
  now?: Date,
): Promise<{
  balancePaise: number;
  creditAmount: number;
  historyEntry: {
    type: "coupon";
    amountPaise: number;
    amount: number;
    balanceAfterPaise: number;
    couponCode: "LEAD100";
    createdAt: { seconds: number };
  };
}>;
export function purchaseLead(
  db: FirebaseFirestore.Firestore,
  uid: string,
  leadId: string,
  now?: Date,
): Promise<{ charged: boolean; balancePaise: number; lead: Record<string, unknown>; quotaDegraded?: boolean }>;
export function reserveWalletOrder(
  db: FirebaseFirestore.Firestore,
  orderData: Record<string, unknown> & { orderId: string; uid: string },
  couponRef?: FirebaseFirestore.DocumentReference | Record<string, unknown> | null,
  now?: Date,
): Promise<Record<string, unknown>>;
export function creditVerifiedWalletOrder(
  db: FirebaseFirestore.Firestore,
  payment: {
    uid: string;
    orderId: string;
    paymentId: string;
    gatewayAmountPaise: number;
    gatewayCurrency: string;
  },
  now?: Date,
): Promise<{
  credited: boolean;
  balancePaise: number;
  firstRechargeBonusGranted?: boolean;
  topUpAmountPaise: number;
}>;
export function creditVerifiedSubscriptionPayment(
  db: FirebaseFirestore.Firestore,
  payment: {
    uid: string;
    subscriptionId: string;
    paymentId: string;
    planId?: string | null;
    gatewayAmountPaise: number;
    gatewayCurrency: string;
    note?: string | null;
  },
  now?: Date,
): Promise<{ credited: boolean; balancePaise: number }>;
export function reserveDiscoverySearch(
  db: FirebaseFirestore.Firestore,
  input: {
    uid: string;
    jobId: string;
    requestedLeads: number;
    payloadHash: string;
    idempotencyKey: string;
    jobPayload: Record<string, unknown>;
    leadPricePaise?: number;
  },
  now?: Date,
): Promise<{
  conflict: boolean;
  reused: boolean;
  job: Record<string, unknown> | null;
  balancePaise: number;
}>;
export function settleDiscoveryJobBilling(
  db: FirebaseFirestore.Firestore,
  jobId: string,
  deliveredCount: number,
  now?: Date,
): Promise<{ settled: boolean; finalChargedPaise?: number; refundedPaise: number }>;
export function settleMongoDiscoveryJobBilling(
  jobDocOrId: string | Record<string, unknown>,
  deliveredCount: number,
  now?: Date,
): Promise<{ settled: boolean; billingSettled?: boolean; billingSettledAt?: Date; finalChargedPaise?: number; refundedPaise: number }>;
