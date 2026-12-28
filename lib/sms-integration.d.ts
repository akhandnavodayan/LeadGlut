export type SmsProviderId = "twilio" | "fast2sms" | "msg91" | "webhook" | "google_messages";

export interface SmsIntegrationConfig {
  provider: SmsProviderId;
  accountSid: string;
  fromNumber: string;
  senderId: string;
  route: string;
  templateId: string;
  webhookUrl: string;
  authHeaderName: string;
  hasSecret: boolean;
  verified?: boolean;
  enabled: boolean;
  dailyLimit?: number;
  usedToday?: number;
  remainingToday?: number;
  phoneLabel?: string;
  updatedAt?: string | null;
  lastVerifiedAt?: string | null;
  lastError?: string;
}

export interface RedactedSmsIntegration extends SmsIntegrationConfig {
  configured: boolean;
  verified: boolean;
}

export function normalizeSmsPhone(value: unknown): string;

export function cleanSmsBody(value: unknown, maxLength?: number): string;

export function assertPublicWebhookUrl(
  rawUrl: string,
  lookup?: (hostname: string, options?: { all?: boolean }) => Promise<Array<{ address: string }> | { address: string }>,
): Promise<string>;

export function validateSmsIntegrationInput(
  input: Record<string, unknown>,
  existingEncryptedSecret?: string,
  existingProvider?: string,
  options?: { lookup?: (hostname: string, options?: { all?: boolean }) => Promise<Array<{ address: string }> | { address: string }> },
): Promise<{ config: SmsIntegrationConfig; encryptedSecret: string }>;

export function redactSmsIntegration(data: Partial<SmsIntegrationConfig> | null | undefined): RedactedSmsIntegration;

export function sendSmsWithClientIntegration(options: {
  config: Partial<SmsIntegrationConfig> | null | undefined;
  encryptedSecret?: string;
  to: string;
  text: string;
  fetchImpl?: typeof fetch;
  lookup?: (hostname: string, options?: { all?: boolean }) => Promise<Array<{ address: string }> | { address: string }>;
}): Promise<{ provider: SmsProviderId; messageId: string | null; to: string }>;
