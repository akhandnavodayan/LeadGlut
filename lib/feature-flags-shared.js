"use strict";

const DEFAULT_FEATURE_FLAGS = Object.freeze({
  discoveryManual: true,
  discoveryAutoIndia: true,
  whatsappOutreach: true,
  googleMessagesSms: true,
  emailOutreach: true,
  instagramAutoFollow: true,
  autoFollowupSequences: true,
  teamSeats: true,
  referralRewards: true,
});

const FEATURE_FLAG_LABELS = Object.freeze({
  discoveryManual: {
    label: "Targeted Lead Discovery",
    description: "Allow users to run niche + city lead discovery searches.",
  },
  discoveryAutoIndia: {
    label: "Pan-India Auto Discovery",
    description: "Allow automated multi-city discovery sweeps across India.",
  },
  whatsappOutreach: {
    label: "WhatsApp Web Messaging",
    description: "Allow single and bulk WhatsApp message queueing.",
  },
  googleMessagesSms: {
    label: "SMS / Google Messages",
    description: "Allow SIM-based Google Messages & SMS gateway delivery.",
  },
  emailOutreach: {
    label: "Email SMTP Outreach",
    description: "Allow outbound SMTP campaign emails to leads.",
  },
  instagramAutoFollow: {
    label: "Instagram Auto-Follow",
    description: "Allow queued Instagram profile follow automation.",
  },
  autoFollowupSequences: {
    label: "Follow-up Sequences",
    description: "Allow automated multi-day drip follow-ups & channel fallback.",
  },
  teamSeats: {
    label: "Team & Telecaller Seats",
    description: "Allow workspace team invitations and seat assignments.",
  },
  referralRewards: {
    label: "Referral Rewards",
    description: "Allow referral code redemption & top-up rewards.",
  },
});

function sanitizeFlagsMap(raw) {
  const next = { ...DEFAULT_FEATURE_FLAGS };
  if (raw && typeof raw === "object") {
    for (const key of Object.keys(DEFAULT_FEATURE_FLAGS)) {
      if (typeof raw[key] === "boolean") {
        next[key] = raw[key];
      }
    }
  }
  return next;
}

module.exports = {
  DEFAULT_FEATURE_FLAGS,
  FEATURE_FLAG_LABELS,
  sanitizeFlagsMap,
};
