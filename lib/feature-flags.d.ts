export type FeatureFlagsMap = {
  discoveryManual: boolean;
  discoveryAutoIndia: boolean;
  whatsappOutreach: boolean;
  googleMessagesSms: boolean;
  emailOutreach: boolean;
  instagramAutoFollow: boolean;
  autoFollowupSequences: boolean;
  teamSeats: boolean;
  referralRewards: boolean;
};

export type FeatureFlagKey = keyof FeatureFlagsMap;

export const DEFAULT_FEATURE_FLAGS: FeatureFlagsMap;
export const FEATURE_FLAG_LABELS: Record<FeatureFlagKey, { label: string; description: string }>;

export function sanitizeFlagsMap(raw: unknown): FeatureFlagsMap;
export function getFeatureFlags(options?: { fresh?: boolean }): Promise<FeatureFlagsMap>;
export function isFeatureEnabled(flagKey: FeatureFlagKey): Promise<boolean>;
export function assertFeatureEnabled(flagKey: FeatureFlagKey, message?: string): Promise<void>;
export function updateFeatureFlags(
  patch: Partial<FeatureFlagsMap>,
  updatedBy?: string,
): Promise<FeatureFlagsMap>;
