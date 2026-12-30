export declare const MIN_VERIFIER_LENGTH: number;
export declare const MAX_VERIFIER_LENGTH: number;

export declare function generateCodeVerifier(byteLength?: number): string;
export declare function isValidCodeVerifier(verifier: unknown): verifier is string;
export declare function deriveCodeChallengeS256(verifier: string): string;
export declare function createPkcePair(): {
  codeVerifier: string;
  codeChallenge: string;
  codeChallengeMethod: "S256";
};
export declare function verifyPkceChallenge(params: {
  codeVerifier?: unknown;
  expectedChallenge?: unknown;
  method?: string;
}): { ok: boolean; method?: "S256"; reason?: string };
