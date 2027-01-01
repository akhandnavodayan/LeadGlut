export const APP_CONFIG_COLLECTION: string;
export const SMS_OTP_SENDER_DOC_ID: string;

export interface OtpSenderConfigResult {
  otpSenderUid: string;
  source: "db" | "env" | "none";
  updatedBy: string | null;
  updatedAt: string | null;
}

export function invalidateOtpSenderConfigCache(): void;
export function maskOtpSenderId(uid: string | null | undefined): string | null;
export function buildOpaqueSenderKey(uid: string | null | undefined): string;
export function isValidSenderUid(uid: unknown): uid is string;
export function getOtpSenderConfig(params?: {
  db?: FirebaseFirestore.Firestore | null;
  env?: NodeJS.ProcessEnv;
  skipCache?: boolean;
}): Promise<OtpSenderConfigResult>;
export function setOtpSenderConfig(params: {
  db?: FirebaseFirestore.Firestore | null;
  otpSenderUid: string;
  updatedBy?: string | null;
  now?: Date;
}): Promise<OtpSenderConfigResult & { maskedSender: string | null; senderKey: string; docId: string }>;
