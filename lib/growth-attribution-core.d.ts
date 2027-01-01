export interface GrowthAttributionPayload {
  source: string;
  medium: string;
  campaign: string;
  content: string;
  landingPath: string;
  referrerHost: string;
}

export const GROWTH_ATTRIBUTION_STORAGE_KEY: string;
export const PENDING_REFERRAL_STORAGE_KEY: string;

export function sanitizeAttributionToken(raw: unknown, maxLen?: number): string;
export function sanitizeReferralCode(raw: unknown): string;
export function sanitizeLandingPath(raw: unknown): string;
export function extractReferrerHost(referrer: unknown): string;
export function inferDefaultSourceForPath(landingPath: string, referrerHost: string): string;
export function sanitizeAttributionPayload(raw: unknown): GrowthAttributionPayload | null;
export function parseGrowthAttributionFromUrl(
  href: string,
  referrer?: string,
): {
  attribution: (GrowthAttributionPayload & { hasExplicitSignal?: boolean }) | null;
  referralCode: string;
};
export function readStoredGrowthAttribution(): GrowthAttributionPayload | null;
export function readPendingReferralCode(): string;
export function clearPendingReferralCode(): void;
export function captureBrowserGrowthAttribution(
  hrefOverride?: string,
  referrerOverride?: string,
): {
  attribution: (GrowthAttributionPayload & { hasExplicitSignal?: boolean }) | null;
  referralCode: string;
};
export function buildGrowthShareUrl(origin: string, code: string, source?: string): string;
