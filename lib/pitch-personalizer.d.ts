import type { LeadProspectScore } from "./prospect-score";

export type PitchTone = "hinglish" | "english" | "hindi";
export type PitchChannel = "whatsapp" | "sms" | "email";

export type PersonalizedPitchResult = {
  channel: PitchChannel;
  tone: PitchTone;
  spintaxTemplate: string;
  renderedBody: string;
  subject?: string;
  openingHook: string;
  prospectScore: LeadProspectScore;
  usedAi: boolean;
};

export declare function resolveSpintax(
  input: string,
  options?: { seed?: string; variantOffset?: number },
): string;

export declare function substituteTemplateVariables(
  template: string,
  lead?: Record<string, unknown>,
  extra?: Record<string, unknown>,
): string;

export declare function buildPersonalizedPitch(params?: {
  lead?: Record<string, unknown>;
  channel?: PitchChannel | string;
  tone?: PitchTone | string;
  audit?: { issues?: string[] } | null;
  seed?: string;
}): PersonalizedPitchResult;

export declare function generateAiPitchWithFallback(params?: {
  lead?: Record<string, unknown>;
  channel?: PitchChannel | string;
  tone?: PitchTone | string;
  audit?: { issues?: string[] } | null;
  seed?: string;
  apiKey?: string;
}): Promise<PersonalizedPitchResult>;
