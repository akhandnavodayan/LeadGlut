export function loadMongoWalletAccount(uid: string): Promise<Record<string, unknown> | null>;
export function loadMongoWalletAccountForPhoneVerification(uid: string): Promise<Record<string, unknown> | null>;
export function findMongoWalletAccountByPhone(phoneE164: string, excludeUid?: string): Promise<Record<string, unknown> | null>;
export function recordFirstTouchAttributionToMongo(
  uid: string,
  attribution: {
    source?: string;
    medium?: string;
    campaign?: string;
    content?: string;
    landingPath?: string;
    referrerHost?: string;
  } | null,
  now?: Date,
): Promise<boolean>;
export function syncWalletAccountToMongo(uid: string, fields: Record<string, unknown>, now?: Date): Promise<boolean>;
export function recordWalletTransactionToMongo(
  uid: string,
  docId: string,
  entry: Record<string, unknown>,
  now?: Date,
): Promise<boolean>;
export function listMongoWalletTransactions(uid: string, limitCount?: number): Promise<Array<Record<string, unknown>> | null>;
export function syncLeadPurchaseToMongo(
  uid: string,
  leadId: string,
  purchasedLead: Record<string, unknown>,
  updatedBalancePaise: number,
  ledgerEntry: Record<string, unknown>,
  now?: Date,
): Promise<void>;
