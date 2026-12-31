export type WebhookEventName =
  | "lead.purchased"
  | "lead.stage_changed"
  | "lead.replied"
  | "quote.paid"
  | "contact.opted_out"
  | "webhook.test";

export type RedactedWebhook = {
  id: string;
  name: string;
  url: string;
  events: string[];
  active: boolean;
  secretPreview: string;
  lastStatus: number | null;
  lastError: string | null;
  lastDeliveredAt: string | null;
  createdAt: string | null;
};

export declare const ALLOWED_WEBHOOK_EVENTS: WebhookEventName[];
export declare function listWorkspaceWebhooks(params: {
  db?: unknown;
  mongoDb?: unknown;
  userId: string;
}): Promise<RedactedWebhook[]>;
export declare function createWorkspaceWebhook(params: {
  db?: unknown;
  mongoDb?: unknown;
  userId: string;
  name: string;
  url: string;
  events?: string[];
  maxWebhooks?: number;
  lookup?: unknown;
  now?: Date;
}): Promise<{ webhook: RedactedWebhook; secret: string }>;
export declare function deleteWorkspaceWebhook(params: {
  db?: unknown;
  mongoDb?: unknown;
  userId: string;
  webhookId: string;
}): Promise<boolean>;
export declare function dispatchWorkspaceWebhookEvent(params: {
  db?: unknown;
  mongoDb?: unknown;
  userId: string;
  event: WebhookEventName | string;
  payload?: Record<string, unknown>;
  webhookId?: string | null;
  fetchImpl?: typeof fetch;
  lookup?: unknown;
  now?: Date;
}): Promise<Array<{ webhookId: string; ok: boolean; status: number | null; error: string | null; attempts: number }>>;
export declare function signWebhookPayload(secret: string, rawBody: string, timestampSec?: number): string;
