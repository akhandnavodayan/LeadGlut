"use strict";

const { substituteTemplateVariables } = require("./pitch-personalizer");

const TEMPLATE_CHANNELS = ["whatsapp", "sms", "email"];

const DEFAULT_STARTER_TEMPLATES = [
  {
    id: "starter-wa-website",
    name: "Local Business Website Pitch",
    categoryTag: "general",
    channel: "whatsapp",
    subject: "",
    body: "Namaste <B_Name> ji,\n\nAapke <Location> business ke liye ek clean, mobile-friendly website aur Google Maps presence set karne me hum help kar sakte hain — sirf ₹2000 se starting.\n\nDemo dekhne ke liye reply karein.",
    isDefault: false,
  },
  {
    id: "starter-wa-medical",
    name: "Medical Store Compliance Pitch",
    categoryTag: "medical",
    channel: "whatsapp",
    subject: "",
    body: "Namaste <B_Name> ji,\n\nMedical store website + counter QR code + medicine stock showcase ab sirf ₹2000 me ready ho jaati hai. Demo dekhne ke liye reply karein.",
    isDefault: false,
  },
  {
    id: "starter-sms-followup",
    name: "Quick Follow-Up SMS",
    categoryTag: "general",
    channel: "sms",
    subject: "",
    body: "Namaste <B_Name> ji, humne aapko WhatsApp par details bheji thi regarding your website setup in <Location>. Reply YES for a quick demo.",
    isDefault: false,
  },
  {
    id: "starter-email-intro",
    name: "Professional Intro Email",
    categoryTag: "general",
    channel: "email",
    subject: "Quick website proposal for <B_Name> (<Location>)",
    body: "Hi <Name> team,\n\nWe noticed <B_Name> in <Location> and would love to help increase customer inquiries with a fast mobile website & WhatsApp booking flow.\n\nReply to see 2 live demos.",
    isDefault: false,
  },
];

function normalizeTemplateChannel(value) {
  const clean = typeof value === "string" ? value.trim().toLowerCase() : "";
  return TEMPLATE_CHANNELS.includes(clean) ? clean : "whatsapp";
}

function normalizeTemplatePayload(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "Template payload is required." };
  }
  const channel = normalizeTemplateChannel(raw.channel);
  const name = typeof raw.name === "string" ? raw.name.trim() : "";
  if (!name || name.length > 80) {
    return { ok: false, error: "Template name must be between 1 and 80 characters." };
  }
  const categoryTag = typeof raw.categoryTag === "string" && raw.categoryTag.trim()
    ? raw.categoryTag.trim().toLowerCase().slice(0, 48)
    : "general";
  const subject = channel === "email" && typeof raw.subject === "string"
    ? raw.subject.trim().slice(0, 200)
    : "";
  const body = typeof raw.body === "string" ? raw.body.trim() : "";
  if (!body || body.length > 4000) {
    return { ok: false, error: "Template body must be between 1 and 4000 characters." };
  }
  const rawId = typeof raw.id === "string" ? raw.id.trim().replace(/[^a-zA-Z0-9_-]/g, "") : "";
  const id = rawId || `tpl_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

  return {
    ok: true,
    template: {
      id: id.slice(0, 64),
      name,
      categoryTag,
      channel,
      subject,
      body,
      isDefault: Boolean(raw.isDefault),
      updatedAt: new Date().toISOString(),
    },
  };
}

function stripWhatsappBrandingFooter(text) {
  if (typeof text !== "string") return "";
  return text
    .replace(/I found your profile through LeadGlut\.?/gi, "")
    .replace(/\n{0,2}Powered by LeadGlut\.?$/i, "")
    .replace(/Powered by LeadGlut\.?/gi, "")
    .trim();
}

function applyWhatsappBrandingFooter(
  text,
  { removeWhatsappBranding = false, isReply = false, signature = "Powered by LeadGlut" } = {},
) {
  const clean = stripWhatsappBrandingFooter(text);
  if (!clean) return "";
  if (removeWhatsappBranding || isReply || !signature) {
    return clean;
  }
  return `${clean}\n\n${signature}`;
}

function renderOutreachTemplate(templateBody, lead = {}, extra = {}) {
  if (typeof templateBody !== "string") return "";
  const values = {
    Number: String(lead.phone || ""),
    Name: String(lead.name || ""),
    B_Name: String(lead.name || ""),
    Location: String(lead.location || ""),
    Loacatio: String(lead.location || ""),
    Category: String(lead.category || extra.category || ""),
    Website: String(lead.website || ""),
  };
  const tagReplaced = stripWhatsappBrandingFooter(templateBody)
    .replace(
      /<(Number|Name|B_Name|Location|Loacatio|Category|Website)>/g,
      (_, key) => values[key] ?? "",
    );

  const replaced = substituteTemplateVariables(tagReplaced, lead, extra).trim();

  if (extra.signature) {
    return `${replaced}${replaced ? "\n\n" : ""}${extra.signature}`;
  }
  return replaced;
}

function pickBestTemplateForLead(templates, channel, leadCategory) {
  if (!Array.isArray(templates) || templates.length === 0) return null;
  const channelTemplates = templates.filter((item) => item?.channel === channel);
  if (channelTemplates.length === 0) return null;
  const catLower = typeof leadCategory === "string" ? leadCategory.trim().toLowerCase() : "";
  if (catLower) {
    const exactMatch = channelTemplates.find(
      (item) => item.categoryTag && item.categoryTag !== "general" && catLower.includes(item.categoryTag),
    );
    if (exactMatch) return exactMatch;
  }
  return channelTemplates.find((item) => item.isDefault) || channelTemplates[0];
}

module.exports = {
  DEFAULT_STARTER_TEMPLATES,
  TEMPLATE_CHANNELS,
  normalizeTemplateChannel,
  normalizeTemplatePayload,
  pickBestTemplateForLead,
  stripWhatsappBrandingFooter,
  applyWhatsappBrandingFooter,
  renderOutreachTemplate,
};
