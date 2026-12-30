export type ChannelWarmupState = {
  active: boolean;
  channel: "whatsapp" | "sms" | string;
  dayAge: number | null;
  effectiveLimit: number;
  fullLimit: number;
  stageLabel: string;
};

export declare const DEFAULT_WHATSAPP_LIMIT: number;
export declare const DEFAULT_SMS_LIMIT: number;
export declare function computeChannelWarmupLimit(params?: {
  channel?: "whatsapp" | "sms" | string;
  linkedAt?: Date | string | number | null;
  warmupEnabled?: boolean;
  fullLimit?: number | null;
  now?: Date;
}): ChannelWarmupState;
