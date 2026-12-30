export class ClientIntegrationError extends Error {
  constructor(message: string, status?: number, code?: string);
  status: number;
  code: string;
}

export function encryptSecret(plaintext: string, env?: NodeJS.ProcessEnv): string;
export function decryptSecret(payload: string, env?: NodeJS.ProcessEnv): string;
export function decryptSecretWithMeta(
  payload: string,
  env?: NodeJS.ProcessEnv,
): {
  plaintext: string;
  needsReencryption: boolean;
  keyId: string | null;
  format: "v1" | "v2" | null;
};
export function resolveEncryptionKeyring(
  env?: NodeJS.ProcessEnv,
): Array<{ id: string; key: Buffer }>;
export function assertPublicSmtpHost(hostname: string): Promise<void>;
export function normalizeInstagramHandle(value: unknown): {
  handle: string;
  displayHandle: string;
  profileUrl: string;
};
export function normalizeInstagramLoginInput(
  input: Record<string, unknown>,
  existingEncryptedPassword?: string,
): {
  loginId: string;
  normalizedHandle: {
    handle: string;
    displayHandle: string;
    profileUrl: string;
  } | null;
  rawPassword: string;
  twoFactorCode: string;
};
export function normalizeInstagramCookieInput(
  input: Record<string, unknown>,
): {
  sessionCookie: string;
  normalizedHandle: {
    handle: string;
    displayHandle: string;
    profileUrl: string;
  } | null;
};
export function normalizeInstagramCookieInput(input: Record<string, unknown>): {
  sessionCookie: string;
  normalizedHandle: {
    handle: string;
    displayHandle: string;
    profileUrl: string;
  } | null;
};
export function validateEmailIntegrationInput(
  input: Record<string, unknown>,
  existingEncryptedPassword?: string,
): {
  fromEmail: string;
  fromName: string;
  replyTo: string;
  host: string;
  port: number;
  secure: boolean;
  username: string;
  rawPassword: string;
};
export function redactEmailIntegration(data?: Record<string, unknown> | null): {
  configured: boolean;
  fromName: string;
  fromEmail: string;
  replyTo: string;
  host: string;
  port: number;
  secure: boolean;
  username: string;
  hasPassword: boolean;
  updatedAt: string | null;
};
export function redactInstagramIntegration(data?: Record<string, unknown> | null): {
  connected: boolean;
  handle: string;
  displayHandle: string;
  profileUrl: string;
  loginVerified: boolean;
  hasPassword: boolean;
  authState: string;
  error: string | null;
  connectedAt: string | null;
};
export function sendEmailWithClientIntegration(params: {
  config: Record<string, unknown> | null | undefined;
  to: string;
  subject: string;
  text: string;
}): Promise<{ messageId: string | null; from: string; to: string }>;
