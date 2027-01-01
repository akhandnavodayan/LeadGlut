export type PlanTierId = "starter" | "pro" | "agency";

export interface PlanTierPricingConfig {
  priceInr: number;
  creditsInr: number;
}

export interface AppPricingSettings {
  welcomeBonus: number;
  leadPrice: number;
  minRechargeInr: number;
  planPricing: Record<PlanTierId, PlanTierPricingConfig>;
}

export declare const DEFAULT_WELCOME_BONUS_INR: number;
export declare const DEFAULT_LEAD_PRICE_INR: number;
export declare const DEFAULT_MIN_RECHARGE_INR: number;
export declare const MIN_ALLOWED_RECHARGE_INR: number;
export declare const MAX_ALLOWED_RECHARGE_INR: number;
export declare const DEFAULT_PLAN_PRICING: AppPricingSettings["planPricing"];
export declare const DEFAULT_APP_PRICING: AppPricingSettings;

export declare function normalizeAppPricingSettings(raw: unknown): AppPricingSettings;
export declare function validatePricingSettingsUpdate(input: unknown): AppPricingSettings;
export declare function buildQuickRechargePresets(minRechargeInr?: number): number[];
export declare function loadAppPricingSettings(options?: {
  db?: unknown;
  mongoDb?: unknown;
}): Promise<AppPricingSettings>;
