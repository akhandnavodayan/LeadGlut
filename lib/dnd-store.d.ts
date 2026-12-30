export type DndContactRecord = {
  contactKey: string;
  channel: string;
  value: string;
  reason: string;
  source: string;
  leadId: string | null;
  optedOutAt: string | null;
};

export declare function normalizeDndPhoneKey(raw?: unknown): string | null;
export declare function normalizeDndEmailKey(raw?: unknown): string | null;
export declare function normalizeDndInstagramKey(raw?: unknown): string | null;
export declare function buildDndContactKeys(params?: {
  phone?: unknown;
  email?: unknown;
  instagram?: unknown;
}): Array<{ contactKey: string; channel: string; value: string }>;
export declare function isOptOutMessageText(text?: unknown): boolean;
export declare function createUnsubscribeToken(
  params: { userId: string; email: string; leadId?: string },
  env?: NodeJS.ProcessEnv,
): string | null;
export declare function verifyUnsubscribeToken(
  token: string,
  env?: NodeJS.ProcessEnv,
): { userId: string; email: string; leadId: string } | null;
export declare function recordWorkspaceDnd(params: {
  db?: unknown;
  mongoDb?: unknown;
  userId: string;
  phone?: unknown;
  email?: unknown;
  instagram?: unknown;
  leadId?: string | null;
  reason?: string;
  source?: string;
  now?: Date;
}): Promise<{ recorded: number; contactKeys: string[] }>;
export declare function isContactDndBlocked(params: {
  db?: unknown;
  mongoDb?: unknown;
  userId: string;
  savedData?: Record<string, unknown> | null;
  leadData?: Record<string, unknown> | null;
  phone?: unknown;
  email?: unknown;
  instagram?: unknown;
}): Promise<{ blocked: boolean; reason: string | null; contactKey: string | null }>;
export declare function listWorkspaceDnd(params: {
  db?: unknown;
  mongoDb?: unknown;
  userId: string;
  limit?: number;
}): Promise<DndContactRecord[]>;
export declare function removeWorkspaceDnd(params: {
  db?: unknown;
  mongoDb?: unknown;
  userId: string;
  contactKey: string;
  leadId?: string | null;
}): Promise<boolean>;
