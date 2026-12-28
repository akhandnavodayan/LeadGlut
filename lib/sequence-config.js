"use strict";

const DEFAULT_OUTREACH_AUTOMATION_SETTINGS = {
  smartFallbackEnabled: true,
  fallbackChannel: "sms", // "sms" | "email" | "both"
  autoSequenceEnabled: false,
  step2DelayDays: 2,
  step2Channel: "sms", // "sms" | "email"
  step2Template:
    "Namaste <B_Name> ji, humne aapko WhatsApp par website details share ki thi (<Location>). Agar aapko demo dekhna ho to reply karein.",
  step3DelayDays: 5,
  step3Channel: "email",
  step3Subject: "Follow-up: Website & QR Demo for <B_Name>",
  step3Template:
    "Hi <Name> team,\n\nFollowing up on our earlier message for <B_Name> (<Location>). Would love to share a quick mobile website demo whenever convenient.\n\nRegards",
  respectSendWindow: false,
  sendWindowStartHour: 9,
  sendWindowEndHour: 20,
  pauseAllOutreach: false,
  lowBalanceAlertRupees: 50,
  emailAlertsEnabled: true,
};

function clampInt(value, min, max, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.round(num)));
}

function normalizeOutreachAutomationSettings(raw = {}) {
  const src = raw && typeof raw === "object" ? raw : {};
  const fallbackChannel = ["sms", "email", "both"].includes(String(src.fallbackChannel || "").toLowerCase())
    ? String(src.fallbackChannel).toLowerCase()
    : DEFAULT_OUTREACH_AUTOMATION_SETTINGS.fallbackChannel;
  const step2Channel = ["sms", "email"].includes(String(src.step2Channel || "").toLowerCase())
    ? String(src.step2Channel).toLowerCase()
    : DEFAULT_OUTREACH_AUTOMATION_SETTINGS.step2Channel;

  return {
    smartFallbackEnabled:
      src.smartFallbackEnabled !== undefined
        ? Boolean(src.smartFallbackEnabled)
        : DEFAULT_OUTREACH_AUTOMATION_SETTINGS.smartFallbackEnabled,
    fallbackChannel,
    autoSequenceEnabled: Boolean(src.autoSequenceEnabled),
    step2DelayDays: clampInt(src.step2DelayDays, 1, 14, DEFAULT_OUTREACH_AUTOMATION_SETTINGS.step2DelayDays),
    step2Channel,
    step2Template:
      typeof src.step2Template === "string" && src.step2Template.trim()
        ? src.step2Template.trim().slice(0, 2000)
        : DEFAULT_OUTREACH_AUTOMATION_SETTINGS.step2Template,
    step3DelayDays: clampInt(src.step3DelayDays, 2, 30, DEFAULT_OUTREACH_AUTOMATION_SETTINGS.step3DelayDays),
    step3Channel: "email",
    step3Subject:
      typeof src.step3Subject === "string" && src.step3Subject.trim()
        ? src.step3Subject.trim().slice(0, 200)
        : DEFAULT_OUTREACH_AUTOMATION_SETTINGS.step3Subject,
    step3Template:
      typeof src.step3Template === "string" && src.step3Template.trim()
        ? src.step3Template.trim().slice(0, 4000)
        : DEFAULT_OUTREACH_AUTOMATION_SETTINGS.step3Template,
    respectSendWindow: Boolean(src.respectSendWindow),
    sendWindowStartHour: clampInt(
      src.sendWindowStartHour,
      0,
      23,
      DEFAULT_OUTREACH_AUTOMATION_SETTINGS.sendWindowStartHour,
    ),
    sendWindowEndHour: clampInt(
      src.sendWindowEndHour,
      1,
      23,
      DEFAULT_OUTREACH_AUTOMATION_SETTINGS.sendWindowEndHour,
    ),
    pauseAllOutreach: Boolean(src.pauseAllOutreach),
    lowBalanceAlertRupees: clampInt(
      src.lowBalanceAlertRupees,
      0,
      5000,
      DEFAULT_OUTREACH_AUTOMATION_SETTINGS.lowBalanceAlertRupees,
    ),
    emailAlertsEnabled:
      src.emailAlertsEnabled !== undefined
        ? Boolean(src.emailAlertsEnabled)
        : DEFAULT_OUTREACH_AUTOMATION_SETTINGS.emailAlertsEnabled,
  };
}

function getCurrentIstHour(now = new Date()) {
  const utcMinutes = now.getUTCHours() * 60 + now.getUTCMinutes();
  const istMinutes = (utcMinutes + 330) % 1440;
  return Math.floor(istMinutes / 60);
}

function isWithinSendWindow(settings, now = new Date()) {
  const cfg = normalizeOutreachAutomationSettings(settings);
  if (!cfg.respectSendWindow) return true;
  const hour = getCurrentIstHour(now);
  if (cfg.sendWindowStartHour <= cfg.sendWindowEndHour) {
    return hour >= cfg.sendWindowStartHour && hour < cfg.sendWindowEndHour;
  }
  return hour >= cfg.sendWindowStartHour || hour < cfg.sendWindowEndHour;
}

module.exports = {
  DEFAULT_OUTREACH_AUTOMATION_SETTINGS,
  getCurrentIstHour,
  isWithinSendWindow,
  normalizeOutreachAutomationSettings,
};
