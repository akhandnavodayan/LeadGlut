export function loadMongoWalletAccount(uid: string): Promise<Record<string, unknown> | null>;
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
