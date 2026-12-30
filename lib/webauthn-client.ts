"use client";

import { fetchWithTimeout, readApiJson } from "./safe-fetch";

export function isPasskeySupported(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.PublicKeyCredential !== "undefined" &&
    typeof navigator !== "undefined" &&
    Boolean(navigator.credentials?.create) &&
    Boolean(navigator.credentials?.get)
  );
}

function bufferToBase64Url(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlToBuffer(value: string): ArrayBuffer {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((value.length + 3) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out.buffer;
}

export interface ServerRegistrationOptions {
  challenge: string;
  rp: { name: string; id: string };
  user: { id: string; name: string; displayName: string };
  pubKeyCredParams: Array<{ type: "public-key"; alg: number }>;
  excludeCredentials?: Array<{ type: "public-key"; id: string }>;
  timeout?: number;
  authenticatorSelection?: AuthenticatorSelectionCriteria;
  attestation?: AttestationConveyancePreference;
}

export interface ServerLoginOptions {
  challenge: string;
  rpId: string;
  allowCredentials?: Array<{ type: "public-key"; id: string }>;
  timeout?: number;
  userVerification?: UserVerificationRequirement;
}

export async function createBrowserPasskeyCredential(options: ServerRegistrationOptions) {
  if (!isPasskeySupported()) {
    throw new Error("Passkeys are not supported on this browser or device.");
  }

  const cred = (await navigator.credentials.create({
    publicKey: {
      challenge: base64UrlToBuffer(options.challenge),
      rp: options.rp,
      user: {
        id: base64UrlToBuffer(options.user.id),
        name: options.user.name,
        displayName: options.user.displayName,
      },
      pubKeyCredParams: options.pubKeyCredParams,
      excludeCredentials: (options.excludeCredentials || []).map((item) => ({
        type: "public-key",
        id: base64UrlToBuffer(item.id),
      })),
      timeout: options.timeout || 60_000,
      authenticatorSelection: options.authenticatorSelection || {
        residentKey: "preferred",
        userVerification: "preferred",
      },
      attestation: options.attestation || "none",
    },
  })) as PublicKeyCredential | null;

  if (!cred) {
    throw new Error("Passkey setup was cancelled.");
  }
  const response = cred.response as AuthenticatorAttestationResponse;
  return {
    credentialId: bufferToBase64Url(cred.rawId),
    clientDataJSON: bufferToBase64Url(response.clientDataJSON),
    attestationObject: bufferToBase64Url(response.attestationObject),
    transports:
      typeof response.getTransports === "function"
        ? response.getTransports()
        : [],
  };
}

export async function assertBrowserPasskeyCredential(options: ServerLoginOptions) {
  if (!isPasskeySupported()) {
    throw new Error("Passkeys are not supported on this browser or device.");
  }

  const cred = (await navigator.credentials.get({
    publicKey: {
      challenge: base64UrlToBuffer(options.challenge),
      rpId: options.rpId,
      allowCredentials: (options.allowCredentials || []).map((item) => ({
        type: "public-key",
        id: base64UrlToBuffer(item.id),
      })),
      timeout: options.timeout || 60_000,
      userVerification: options.userVerification || "preferred",
    },
  })) as PublicKeyCredential | null;

  if (!cred) {
    throw new Error("Passkey sign-in was cancelled.");
  }
  const response = cred.response as AuthenticatorAssertionResponse;
  return {
    credentialId: bufferToBase64Url(cred.rawId),
    clientDataJSON: bufferToBase64Url(response.clientDataJSON),
    authenticatorData: bufferToBase64Url(response.authenticatorData),
    signature: bufferToBase64Url(response.signature),
  };
}

export async function performPasskeySignIn(emailHint?: string): Promise<string> {
  if (!isPasskeySupported()) {
    throw new Error(
      "Passkeys are not supported on this browser. Sign in with your email, Google account, or password reset link.",
    );
  }
  const cleanEmail = (emailHint || "").trim();
  const optRes = await fetchWithTimeout(
    "/api/auth/passkey",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "login_options",
        ...(cleanEmail ? { email: cleanEmail } : {}),
      }),
    },
    12_000,
  );
  const optJson = await readApiJson<{ options?: ServerLoginOptions; error?: string }>(optRes);
  if (!optJson.ok || !optJson.data.options) {
    throw new Error(optJson.data.error || "Could not start passkey sign-in.");
  }
  const assertion = await assertBrowserPasskeyCredential(optJson.data.options);
  const verifyRes = await fetchWithTimeout(
    "/api/auth/passkey",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "login_verify",
        challenge: optJson.data.options.challenge,
        ...assertion,
      }),
    },
    12_000,
  );
  const verifyJson = await readApiJson<{ verified?: boolean; customToken?: string; error?: string }>(
    verifyRes,
  );
  if (!verifyJson.ok || !verifyJson.data.customToken) {
    throw new Error(verifyJson.data.error || "Passkey sign-in could not be verified.");
  }
  return verifyJson.data.customToken;
}
