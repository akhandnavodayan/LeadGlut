export declare const REFERRAL_REWARD_PAISE: number;
export declare const REFERRAL_MIN_TOPUP_PAISE: number;
export declare function generateReferralCode(uid: string): string;
export declare function isReferralTopupEligible(amountPaise: number): boolean;
export declare function normalizeReferralCode(input: unknown): string;
