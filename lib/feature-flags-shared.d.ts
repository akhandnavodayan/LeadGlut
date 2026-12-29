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
