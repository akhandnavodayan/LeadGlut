export const LEAD_UNLOCK_PRICE_PAISE: 100;
export const FIRST_RECHARGE_BONUS_PAISE: 1000;
export const MIN_FIRST_RECHARGE_PAISE: 10000;

export class WalletOperationError extends Error {
  constructor(message: string, status: number, code: string);
  status: number;
  code: string;
}

export function getWalletBalancePaise(user: Record<string, unknown>): number;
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
}>;
export function purchaseLead(
  db: FirebaseFirestore.Firestore,
  uid: string,
  leadId: string,
  now?: Date,
): Promise<{ charged: boolean; balancePaise: number; lead: Record<string, unknown> }>;
export function reserveWalletOrder(
  db: FirebaseFirestore.Firestore,
  orderData: Record<string, unknown> & { orderId: string; uid: string },
  couponRef?: FirebaseFirestore.DocumentReference | null,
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
): Promise<{ credited: boolean; balancePaise: number; firstRechargeBonusGranted?: boolean }>;
