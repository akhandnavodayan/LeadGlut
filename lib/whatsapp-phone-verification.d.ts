import type { Auth } from "firebase-admin/auth";
import type { Firestore } from "firebase-admin/firestore";

export type PhoneVerificationStatus =
  | "none"
  | "pending"
  | "mismatch"
  | "expired"
  | "already_used"
  | "duplicate_phone"
  | "verified";

export const VERIFICATION_TTL_MS: number;
export function buildWhatsAppVerificationUrl(businessNumber: string, code: string): string;
export function completePhoneVerification(input: {
  db: Firestore;
  auth?: Auth;
  code: string;
  senderPhone: string;
  messageId?: string | null;
  existingPhone?: string | null;
  existingPhoneOwnerId?: string | null;
  now?: Date;
}): Promise<{ status: PhoneVerificationStatus; verified: boolean; userId?: string; phone?: string }>;
export function createPendingPhoneVerification(input: {
  db: Firestore;
  userId: string;
  phone: string;
  now?: Date;
}): Promise<{ code: string; codeHash: string; expiresAt: Date }>;
export function findVerifiedPhoneOwner(input: {
  db: Firestore;
  auth?: Auth;
  userId: string;
  phone: string;
}): Promise<string | null>;
export function getBusinessWhatsAppNumber(value?: string): string;
export function getPhoneVerificationStatus(input: {
  db: Firestore;
  userId: string;
  now?: Date;
}): Promise<{ status: PhoneVerificationStatus; expiresAt?: string; phoneE164?: string; code?: string }>;
export function hashValue(value: string): string;
export function isValidInternalSecret(supplied: string | null, expected: string): boolean;
