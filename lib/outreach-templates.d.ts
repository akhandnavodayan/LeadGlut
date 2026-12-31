export type OutreachTemplateChannel = "whatsapp" | "sms" | "email";

export type OutreachTemplate = {
  id: string;
  name: string;
  categoryTag: string;
  channel: OutreachTemplateChannel;
  subject?: string;
  body: string;
  isDefault?: boolean;
  updatedAt?: string;
};

export declare const TEMPLATE_CHANNELS: OutreachTemplateChannel[];
export declare const DEFAULT_STARTER_TEMPLATES: OutreachTemplate[];
export declare function normalizeTemplateChannel(value: unknown): OutreachTemplateChannel;
export declare function normalizeTemplatePayload(
  raw: unknown,
): { ok: true; template: OutreachTemplate } | { ok: false; error: string };
export declare function stripWhatsappBrandingFooter(text: string): string;
export declare function applyWhatsappBrandingFooter(
  text: string,
  options?: { removeWhatsappBranding?: boolean; isReply?: boolean; signature?: string },
): string;
export declare function renderOutreachTemplate(
  templateBody: string,
  lead?: {
    name?: string | null;
    phone?: string | null;
    location?: string | null;
    category?: string | null;
    website?: string | null;
  },
  extra?: { signature?: string; category?: string },
): string;
export declare function pickBestTemplateForLead(
  templates: OutreachTemplate[],
  channel: OutreachTemplateChannel,
  leadCategory?: string | null,
): OutreachTemplate | null;
