export class MailerError extends Error {
  status: number;
  code: string;
  constructor(message: string, status?: number, code?: string);
}

export interface SmtpResolvedConfig {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
  from: string;
  configured: boolean;
}

export function resolveSmtpConfig(env?: Record<string, string | undefined>): SmtpResolvedConfig;
export function assertSmtpConfigured(env?: Record<string, string | undefined>): SmtpResolvedConfig;
export function buildBrandedEmailOtpTemplate(params: {
  otp: string;
  expiresMinutes?: number;
}): { subject: string; text: string; html: string };
export function sendSmtpMail(params: {
  to: string;
  subject: string;
  text: string;
  html: string;
  env?: Record<string, string | undefined>;
  transportFactory?: unknown;
}): Promise<unknown>;
