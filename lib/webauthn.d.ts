export const WEBAUTHN_CHALLENGE_TTL_MS: number;

export function toBase64Url(input: Buffer | Uint8Array | string): string;
export function fromBase64Url(str: string): Buffer;
export function generateChallengeString(): string;

export function resolveRpContext(headers: unknown): {
  rpId: string;
  allowedOrigins: string[];
};

export function createPasskeyChallengeRecord(params: {
  challengesCol: { insertOne: (doc: Record<string, unknown>) => Promise<unknown> } | null;
  purpose: "register" | "login";
  uid?: string | null;
  rpId: string;
  now?: Date;
}): Promise<{ challenge: string; expiresAt: Date }>;

export function consumePasskeyChallengeRecord(params: {
  challengesCol: Record<string, unknown> | null;
  challenge: string;
  purpose: "register" | "login";
  uid?: string | null;
  now?: Date;
}): Promise<Record<string, unknown> | null>;

export function verifyPasskeyRegistration(params: {
  expectedChallenge: string;
  expectedRpId: string;
  allowedOrigins: string[];
  clientDataJSON: string;
  attestationObject: string;
}): {
  credentialId: string;
  publicKeyPem: string;
  alg: number;
  signCount: number;
  clientDataHash: string;
};

export function verifyPasskeyAssertion(params: {
  expectedChallenge: string;
  expectedRpId: string;
  allowedOrigins: string[];
  clientDataJSON: string;
  authenticatorData: string;
  signature: string;
  publicKeyPem: string;
  prevSignCount?: number;
}): {
  verified: true;
  newSignCount: number;
  userVerified: boolean;
};
