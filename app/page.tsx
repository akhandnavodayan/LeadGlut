"use client";

import { FormEvent, useEffect, useRef, useState } from "react";
import Script from "next/script";
import {
  Activity,
  ArrowUpRight,
  Calendar,
  Check,
  Copy,
  Download,
  FileText,
  Globe,
  Headset,
  Mail,
  MessageCircle,
  MessageSquare,
  Phone,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { selectPriorityWhatsAppLeads } from "../lib/lead-priority";
import {
  CRM_STAGES,
  auditLeadWebsite,
  buildTelHref,
  isFollowUpDue,
  stageLabel,
  type CallOutcomeId,
  type CrmStageId,
} from "../lib/lead-crm";
import {
  renderOutreachTemplate,
  type OutreachTemplate,
  type OutreachTemplateChannel,
} from "../lib/outreach-templates";
import {
  DEFAULT_OUTREACH_AUTOMATION_SETTINGS,
  type OutreachAutomationSettings,
} from "../lib/sequence-config";
import type { OutreachAnalyticsResult } from "../lib/analytics";
import { LeadCrmModal } from "../components/dashboard/LeadCrmModal";
import {
  OutreachQueueModal,
  type QueueSummaryState,
} from "../components/dashboard/OutreachQueueModal";
import { OutreachTemplatesPanel } from "../components/dashboard/OutreachTemplatesPanel";
import {
  OverviewAnalyticsSection,
  type WorkspaceAlertItem,
} from "../components/dashboard/OverviewAnalyticsSection";
import {
  BillingGstinCard,
  ReferralWalletCard,
  TeamManagementCard,
  type ReferralSummaryView,
  type TeamMemberView,
} from "../components/dashboard/TeamAndBillingPanels";
import {
  browserLocalPersistence,
  createUserWithEmailAndPassword,
  ConfirmationResult,
  FacebookAuthProvider,
  getAdditionalUserInfo,
  GoogleAuthProvider,
  onAuthStateChanged,
  RecaptchaVerifier,
  reload,
  setPersistence,
  PhoneAuthProvider,
  linkWithPhoneNumber,
  updatePhoneNumber,
  signInWithPhoneNumber,
  signInWithPopup,
  signInWithEmailAndPassword,
  signOut as firebaseSignOut,
  updateProfile,
} from "firebase/auth";
import { auth } from "../lib/firebase";
import { canonicalEmail, isDisposableEmail } from "../lib/email-identity";
import {
  extractFirebaseAuthCode,
  formatPhoneAuthError,
  formatPhoneForDisplay,
  isValidOtpCode,
  normalizeOtpCode,
  normalizePhoneToE164,
} from "../lib/phone-identity";
import { OverviewPage } from "../components/pages/OverviewPage";
import { FindLeadsPage } from "../components/pages/FindLeadsPage";
import { SavedLeadsPage } from "../components/pages/SavedLeadsPage";
import { WalletPage } from "../components/pages/WalletPage";
import { SettingsPage } from "../components/pages/SettingsPage";
import { LandingPage } from "../components/pages/LandingPage";
import { AutoShowcase } from "../components/pages/AutoShowcase";
import { LandingHeroVisual } from "../components/pages/LandingHeroVisual";
import { LiveLeadPreview } from "../components/pages/LiveLeadPreview";
import { ActionFeedback } from "../components/ActionFeedback";
import { PasswordInput } from "../components/PasswordInput";
import { registerPushNotifications } from "../lib/push-notifications";
import { sendCustomAuthEmail } from "../lib/custom-auth-email";
import {
  disconnectGoogleMessagesSession,
  disconnectWhatsAppSession,
  fetchGoogleMessagesStatus,
  fetchWhatsAppStatus,
  submitGoogleMessagesAuth,
} from "../lib/whatsapp-api";
import {
  fetchWithTimeout,
  isQuotaErrorText,
  readApiJson,
  sanitizeUiError,
} from "../lib/safe-fetch";

type View = "landing" | "dashboard";
type Lead = {
  id: string;
  name: string;
  phone?: string | null;
  work?: string;
  location?: string;
  website?: string | null;
  email?: string | null;
  instagram?: string | null;
  category?: string;
  status?: string;
  contactedAt?: unknown;
  contactJobId?: string | null;
  contactStatus?: string | null;
  contactInProgress?: boolean;
  emailedAt?: unknown;
  emailStatus?: string | null;
  emailSender?: string | null;
  smsSentAt?: unknown;
  smsStatus?: string | null;
  smsProvider?: string | null;
  smsJobId?: string | null;
  smsInProgress?: boolean;
  smsError?: string | null;
  instagramFollowedAt?: unknown;
  instagramJobId?: string | null;
  instagramStatus?: string | null;
  instagramInProgress?: boolean;
  instagramTargetHandle?: string | null;
  instagramError?: string | null;
  crmStage?: string | null;
  crmNotes?: string | null;
  followUpAt?: string | null;
  lastCallOutcome?: string | null;
  lastCallAt?: string | null;
  callCount?: number;
  whatsappReplied?: boolean;
  whatsappRepliedAt?: string | null;
  lastReplyText?: string | null;
  lastReplyAt?: string | null;
  unreadReply?: boolean;
  assignedToUid?: string | null;
  assignedToEmail?: string | null;
  assignedToName?: string | null;
  purchasedAt?: string | null;
};
type Popup = {
  id: string;
  type: string;
  title: string;
  header?: string;
  body: string;
  footer?: string;
  imageUrl?: string;
  buttonText?: string;
  buttonUrl?: string;
  duration?: number;
  backgroundColor?: string;
  accentColor?: string;
};
type AutoLeadSettings = {
  enabled: boolean;
  autoContact: boolean;
  random: boolean;
  dailyLimit: number;
  category: string;
  city: string;
};
type MaintenanceSettings = {
  fullWebsite: boolean;
  blockLogin: boolean;
  blockDashboard: boolean;
  blockNewUsers: boolean;
  message: string;
};
type DiscoveryJob = {
  id: string;
  status: "queued" | "running" | "retrying" | "complete" | "failed";
  mode: "manual" | "auto" | "configured";
  category: string;
  city: string;
  target: number;
  found: number;
  saved: number;
  candidateCount?: number;
  skippedNoPhone?: number;
  skippedInvalidName?: number;
  alreadyAvailable?: number;
  autoSave?: boolean;
  refundedAmount?: number;
  error?: string;
  warning?: string;
};

const WHATSAPP_SIGNATURE = "Powered by LeadGlut";
const DEFAULT_WHATSAPP_TEMPLATE =
  "Hi <Name>, I would love to connect and understand how we can help <B_Name> in <Location>.";
const ACTIVE_CONTACT_STATUSES = new Set(["queued", "running", "retrying", "sending"]);
const CONNECTED_CONTACT_STATUSES = new Set(["sent", "complete", "connected"]);
const ACTIVE_FOLLOW_STATUSES = new Set(["queued", "running", "retrying"]);
const FOLLOWED_STATUSES = new Set(["followed", "requested"]);

function isLeadFollowed(lead?: Pick<Lead, "instagramFollowedAt" | "instagramStatus"> | null) {
  return Boolean(lead?.instagramFollowedAt || FOLLOWED_STATUSES.has(lead?.instagramStatus || ""));
}

function isLeadConnected(lead?: Pick<Lead, "contactedAt" | "contactStatus"> | null) {
  return Boolean(lead?.contactedAt || CONNECTED_CONTACT_STATUSES.has(lead?.contactStatus || ""));
}

function isLeadSmsSent(lead?: Pick<Lead, "smsSentAt" | "smsStatus"> | null) {
  return Boolean(lead?.smsSentAt || lead?.smsStatus === "sent");
}

function isLeadEmailSent(lead?: Pick<Lead, "emailedAt" | "emailStatus"> | null) {
  return Boolean(lead?.emailedAt || lead?.emailStatus === "sent");
}

function isLeadWhatsAppBatchEligible(lead?: Lead | null) {
  return Boolean(
    lead?.id &&
    lead.phone &&
    !isLeadConnected(lead) &&
    lead.contactStatus !== "uncertain" &&
    !ACTIVE_CONTACT_STATUSES.has(lead.contactStatus || "") &&
    !Boolean(lead.contactInProgress && lead.contactJobId),
  );
}

function isLeadSmsBatchEligible(lead?: Lead | null) {
  return Boolean(
    lead?.id &&
    lead.phone &&
    !isLeadSmsSent(lead) &&
    !(Boolean(lead.smsInProgress) && ACTIVE_CONTACT_STATUSES.has(lead.smsStatus || "")) &&
    lead.smsStatus !== "uncertain",
  );
}

function isLeadEmailBatchEligible(lead?: Lead | null) {
  return Boolean(lead?.id && lead.email && !isLeadEmailSent(lead));
}

function normalizeLeadCategoryLabel(lead?: Pick<Lead, "category" | "work"> | null): string {
  const workPrefix = lead?.work
    ? String(lead.work).split("·")[0]?.trim() || ""
    : "";
  const raw = String(lead?.category || workPrefix || "").trim();
  if (!raw) return "";
  const lower = raw.toLowerCase();
  if (["direct discovery", "business lead", "available", "purchased", "imported", "scraped"].includes(lower)) {
    return "";
  }
  const aliasMap: Record<string, string> = {
    madical: "Medical",
    medical: "Medical",
    "medical store": "Medical",
    "medical stores": "Medical",
    pharmacy: "Medical",
    pharmacies: "Medical",
    chemist: "Medical",
    hospital: "Hospital",
    hospitals: "Hospital",
    mall: "Mall",
    malls: "Mall",
    "shopping mall": "Mall",
    "shopping malls": "Mall",
    school: "School",
    schools: "School",
    gym: "Gym",
    gyms: "Gym",
    "gyms and fitness studios": "Gym",
  };
  if (aliasMap[lower]) return aliasMap[lower];
  return lower.replace(/\b[a-z]/g, (ch) => ch.toUpperCase());
}

function displayLeadPhone(phone?: string | null) {
  if (!phone) return "Number unavailable";
  const cleaned = phone.trim().replace(/^tel:/i, "").replace(/^phone\s*:/i, "").trim();
  const normalized = normalizePhoneToE164(cleaned);
  if (normalized) return `+91 ${normalized.slice(3)}`;
  const digits = cleaned.replace(/\D/g, "");
  if (digits.startsWith("910") && digits.length === 13 && /^[6-9]\d{9}$/.test(digits.slice(3))) {
    return `+91 ${digits.slice(3)}`;
  }
  if (/^91[6-9]\d{9}$/.test(digits)) return `+91 ${digits.slice(2)}`;
  if (/^0[6-9]\d{9}$/.test(digits)) return `+91 ${digits.slice(1)}`;
  if (/^[6-9]\d{9}$/.test(digits)) return `+91 ${digits}`;
  return phone;
}

function removeLegacyAttribution(template: string) {
  return template
    .replace(/I found your profile through LeadGlut\.?/gi, "")
    .replace(/Powered by LeadGlut\.?/gi, "")
    .trim();
}

function renderWhatsAppTemplate(template: string, lead: Lead) {
  return renderOutreachTemplate(template, lead, {
    signature: WHATSAPP_SIGNATURE,
  });
}

function renderSmsTemplate(template: string, lead: Lead) {
  return renderOutreachTemplate(template, lead);
}

type RazorpayOptions = {
  key: string;
  amount: number;
  currency: string;
  name: string;
  description: string;
  order_id: string;
  handler: (response: {
    razorpay_order_id: string;
    razorpay_payment_id: string;
    razorpay_signature: string;
  }) => void;
  theme: { color: string };
};

declare global {
  interface Window {
    Razorpay?: new (options: RazorpayOptions) => { open: () => void };
  }
}

const navItems = [
  { label: "Overview", icon: HomeGlyph },
  { label: "Find leads", icon: SearchGlyph },
  { label: "Saved leads", icon: HeartGlyph },
  { label: "Wallet", icon: WalletGlyph },
];

type WalletHistoryItem = {
  id?: string;
  type: string;
  amount: number;
  amountPaise?: number;
  balanceAfter?: number | null;
  leadName?: string | null;
  note?: string | null;
  coupon?: string | null;
  createdAtIso?: string | null;
  createdAt?: { seconds?: number; _seconds?: number } | string | null;
};

function historyLabel(type: string) {
  if (type === "welcome_bonus") return "Legacy welcome bonus";
  if (type === "first_recharge_bonus") return "First-recharge bonus";
  if (type === "admin_promo") return "Admin promo credit";
  if (type === "coupon") return "Coupon credit";
  if (type === "referral_bonus") return "Referral bonus credit";
  if (type === "lead_purchase") return "Lead unlocked";
  if (type === "discovery_search") return "Lead discovery search";
  if (type === "discovery_refund") return "Discovery refund";
  return "Wallet top-up";
}

function isDebitTransaction(item: Pick<WalletHistoryItem, "type" | "amount">) {
  return (
    item.type === "lead_purchase" ||
    item.type === "discovery_search" ||
    Number(item.amount) < 0
  );
}

function formatHistoryTimestamp(item: Pick<WalletHistoryItem, "createdAt" | "createdAtIso">) {
  if (item.createdAtIso) {
    const parsed = new Date(item.createdAtIso);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed.toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" });
    }
  }
  if (typeof item.createdAt === "string") {
    const parsed = new Date(item.createdAt);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed.toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" });
    }
  }
  if (item.createdAt && typeof item.createdAt === "object") {
    const seconds =
      typeof item.createdAt.seconds === "number"
        ? item.createdAt.seconds
        : typeof item.createdAt._seconds === "number"
          ? item.createdAt._seconds
          : null;
    if (seconds !== null) {
      return new Date(seconds * 1000).toLocaleString("en-IN", {
        dateStyle: "medium",
        timeStyle: "short",
      });
    }
  }
  return "Recent transaction";
}

function formatHistoryDetail(item: WalletHistoryItem) {
  return item.leadName || item.note || (item.coupon ? `Coupon ${item.coupon}` : "");
}

function formatHistoryRupees(amount: number) {
  const abs = Math.abs(Number(amount || 0));
  return abs.toLocaleString("en-IN", {
    minimumFractionDigits: abs % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  });
}

type CustomIconProps = {
  size?: number;
  className?: string;
};

function InstagramGlyph({ size = 14, className }: CustomIconProps) {
  return (
    <svg
      className={className ? `instagram-glyph ${className}` : "instagram-glyph"}
      width={size}
      height={size}
      viewBox="0 0 50 50"
      fill="currentColor"
      aria-hidden="true"
    >
      <path d="M 16 3 C 8.83 3 3 8.83 3 16 L 3 34 C 3 41.17 8.83 47 16 47 L 34 47 C 41.17 47 47 41.17 47 34 L 47 16 C 47 8.83 41.17 3 34 3 L 16 3 z M 37 11 C 38.1 11 39 11.9 39 13 C 39 14.1 38.1 15 37 15 C 35.9 15 35 14.1 35 13 C 35 11.9 35.9 11 37 11 z M 25 14 C 31.07 14 36 18.93 36 25 C 36 31.07 31.07 36 25 36 C 18.93 36 14 31.07 14 25 C 14 18.93 18.93 14 25 14 z M 25 16 C 20.04 16 16 20.04 16 25 C 16 29.96 20.04 34 25 34 C 29.96 34 34 29.96 34 25 C 34 20.04 29.96 16 25 16 z" />
    </svg>
  );
}

function WhatsAppGlyph({ size = 14, className }: CustomIconProps) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 50 50"
      fill="currentColor"
      aria-hidden="true"
    >
      <path d="M25,2C12.318,2,2,12.318,2,25c0,3.96,1.023,7.854,2.963,11.29L2.037,46.73c-0.096,0.343-0.003,0.711,0.245,0.966 C2.473,47.893,2.733,48,3,48c0.08,0,0.161-0.01,0.24-0.029l10.896-2.699C17.463,47.058,21.21,48,25,48c12.682,0,23-10.318,23-23 S37.682,2,25,2z M36.57,33.116c-0.492,1.362-2.852,2.605-3.986,2.772c-1.018,0.149-2.306,0.213-3.72-0.231 c-0.857-0.27-1.957-0.628-3.366-1.229c-5.923-2.526-9.791-8.415-10.087-8.804C15.116,25.235,13,22.463,13,19.594 s1.525-4.28,2.067-4.864c0.542-0.584,1.181-0.73,1.575-0.73s0.787,0.005,1.132,0.021c0.363,0.018,0.85-0.137,1.329,1.001 c0.492,1.168,1.673,4.037,1.819,4.33c0.148,0.292,0.246,0.633,0.05,1.022c-0.196,0.389-0.294,0.632-0.59,0.973 s-0.62,0.76-0.886,1.022c-0.296,0.291-0.603,0.606-0.259,1.19c0.344,0.584,1.529,2.493,3.285,4.039 c2.255,1.986,4.158,2.602,4.748,2.894c0.59,0.292,0.935,0.243,1.279-0.146c0.344-0.39,1.476-1.703,1.869-2.286 s0.787-0.487,1.329-0.292c0.542,0.194,3.445,1.604,4.035,1.896c0.59,0.292,0.984,0.438,1.132,0.681 C37.062,30.587,37.062,31.755,36.57,33.116z" />
    </svg>
  );
}

function HomeGlyph({ size = 15, className }: CustomIconProps) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 50 50"
      fill="currentColor"
      aria-hidden="true"
    >
      <path d="M 25 1.0507812 C 24.7825 1.0507812 24.565859 1.1197656 24.380859 1.2597656 L 1.3808594 19.210938 C 0.95085938 19.550938 0.8709375 20.179141 1.2109375 20.619141 C 1.5509375 21.049141 2.1791406 21.129062 2.6191406 20.789062 L 4 19.710938 L 4 46 C 4 46.55 4.45 47 5 47 L 19 47 L 19 29 L 31 29 L 31 47 L 45 47 C 45.55 47 46 46.55 46 46 L 46 19.710938 L 47.380859 20.789062 C 47.570859 20.929063 47.78 21 48 21 C 48.3 21 48.589063 20.869141 48.789062 20.619141 C 49.129063 20.179141 49.049141 19.550938 48.619141 19.210938 L 25.619141 1.2597656 C 25.434141 1.1197656 25.2175 1.0507812 25 1.0507812 z M 35 5 L 35 6.0507812 L 41 10.730469 L 41 5 L 35 5 z" />
    </svg>
  );
}

function SearchGlyph({ size = 15, className }: CustomIconProps) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 50 50"
      fill="currentColor"
      aria-hidden="true"
    >
      <path d="M 21 3 C 11.601563 3 4 10.601563 4 20 C 4 29.398438 11.601563 37 21 37 C 24.355469 37 27.460938 36.015625 30.09375 34.34375 L 42.375 46.625 L 46.625 42.375 L 34.5 30.28125 C 36.679688 27.421875 38 23.878906 38 20 C 38 10.601563 30.398438 3 21 3 Z M 21 7 C 28.199219 7 34 12.800781 34 20 C 34 27.199219 28.199219 33 21 33 C 13.800781 33 8 27.199219 8 20 C 8 12.800781 13.800781 7 21 7 Z" />
    </svg>
  );
}

function HeartGlyph({ size = 15, className }: CustomIconProps) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 50 50"
      fill="currentColor"
      aria-hidden="true"
    >
      <path d="M 25 47.300781 L 24.359375 46.769531 C 23.144531 45.753906 21.5 44.652344 19.59375 43.378906 C 12.167969 38.40625 2 31.601563 2 20 C 2 12.832031 7.832031 7 15 7 C 18.894531 7 22.542969 8.734375 25 11.699219 C 27.457031 8.734375 31.105469 7 35 7 C 42.167969 7 48 12.832031 48 20 C 48 31.601563 37.832031 38.40625 30.40625 43.378906 C 28.5 44.652344 26.855469 45.753906 25.640625 46.769531 Z" />
    </svg>
  );
}

function WalletGlyph({ size = 15, className }: CustomIconProps) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 50 50"
      fill="currentColor"
      aria-hidden="true"
    >
      <path d="M 34.71875 3.03125 C 33.976563 3.03125 33.101563 3.183594 31.90625 3.5 C 28.898438 4.292969 11.261719 9.171875 11 9.25 C 8.382813 10.234375 6.726563 11.203125 5.6875 12.34375 C 6.90625 11.519531 8.359375 11 10 11 L 38 11 L 38 7.65625 C 38 6.039063 37.988281 3.03125 34.71875 3.03125 Z M 10 13 C 6.28125 13 4 16.496094 4 19 L 4 40.375 C 4 43.472656 6.527344 46 9.625 46 L 40.375 46 C 43.472656 46 46 43.472656 46 40.375 L 46 18.84375 C 46 15.785156 43.140625 13 40 13 Z M 38.5 27 C 39.878906 27 41 28.117188 41 29.5 C 41 30.882813 39.878906 32 38.5 32 C 37.117188 32 36 30.882813 36 29.5 C 36 28.117188 37.117188 27 38.5 27 Z" />
    </svg>
  );
}

function ProfileGlyph({ size = 18, className }: CustomIconProps) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 50 50"
      fill="currentColor"
      aria-hidden="true"
    >
      <path d="M 25 2.0078125 C 12.309296 2.0078125 2.0000002 12.317108 2 25.007812 C 2 37.112262 11.38131 47.043195 23.259766 47.935547 C 23.283185 47.93745 23.306613 47.939576 23.330078 47.941406 C 23.882405 47.981205 24.437631 48.007812 25 48.007812 C 25.562369 48.007812 26.117595 47.981205 26.669922 47.941406 C 26.693387 47.939576 26.716815 47.93745 26.740234 47.935547 C 38.61869 47.043195 48 37.112262 48 25.007812 C 48 12.317108 37.690704 2.0078125 25 2.0078125 z M 25 4.0078125 C 36.609824 4.0078125 46 13.397988 46 25.007812 C 46 30.739515 43.704813 35.924072 39.990234 39.710938 C 38.401074 38.55372 36.437194 37.863387 34.677734 37.246094 C 32.593734 36.516094 30.622172 35.824094 30.076172 34.621094 C 29.990172 33.594094 29.997859 32.792094 30.005859 31.871094 L 30.007812 31.480469 C 30.895813 30.635469 32.012531 28.852078 32.394531 27.205078 C 33.054531 26.853078 33.861516 26.009281 34.103516 23.988281 C 34.224516 22.985281 33.939062 22.2085 33.539062 21.6875 C 34.079062 19.8325 35.153484 15.136469 33.271484 12.105469 C 32.475484 10.824469 31.274313 10.016266 29.695312 9.6972656 C 28.808312 8.5992656 27.134484 8 24.896484 8 C 21.495484 8.063 19.002234 9.1047031 17.490234 11.095703 C 15.707234 13.445703 15.370328 16.996297 16.486328 21.654297 C 16.073328 22.175297 15.775438 22.963328 15.898438 23.986328 C 16.141438 26.007328 16.945469 26.851125 17.605469 27.203125 C 17.987469 28.852125 19.103188 30.635469 19.992188 31.480469 L 19.994141 31.861328 C 20.002141 32.786328 20.009828 33.590094 19.923828 34.621094 C 19.375828 35.827094 17.394781 36.526625 15.300781 37.265625 C 13.551886 37.88319 11.599631 38.574586 10.013672 39.716797 C 6.2962191 35.929504 4 30.742023 4 25.007812 C 4.0000002 13.397989 13.390176 4.0078125 25 4.0078125 z" />
    </svg>
  );
}

function SettingsGlyph({ size = 15, className }: CustomIconProps) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 50 50"
      fill="currentColor"
      aria-hidden="true"
    >
      <path d="M47.16,21.221l-5.91-0.966c-0.346-1.186-0.819-2.326-1.411-3.405l3.45-4.917c0.279-0.397,0.231-0.938-0.112-1.282 l-3.889-3.887c-0.347-0.346-0.893-0.391-1.291-0.104l-4.843,3.481c-1.089-0.602-2.239-1.08-3.432-1.427l-1.031-5.886 C28.607,2.35,28.192,2,27.706,2h-5.5c-0.49,0-0.908,0.355-0.987,0.839l-0.956,5.854c-1.2,0.345-2.352,0.818-3.437,1.412l-4.83-3.45 c-0.399-0.285-0.942-0.239-1.289,0.106L6.82,10.648c-0.343,0.343-0.391,0.883-0.112,1.28l3.399,4.863 c-0.605,1.095-1.087,2.254-1.438,3.46l-5.831,0.971c-0.482,0.08-0.836,0.498-0.836,0.986v5.5c0,0.485,0.348,0.9,0.825,0.985 l5.831,1.034c0.349,1.203,0.831,2.362,1.438,3.46l-3.441,4.813c-0.284,0.397-0.239,0.942,0.106,1.289l3.888,3.891 c0.343,0.343,0.884,0.391,1.281,0.112l4.87-3.411c1.093,0.601,2.248,1.078,3.445,1.424l0.976,5.861C21.3,47.647,21.717,48,22.206,48 h5.5c0.485,0,0.9-0.348,0.984-0.825l1.045-5.89c1.199-0.353,2.348-0.833,3.43-1.435l4.905,3.441 c0.398,0.281,0.938,0.232,1.282-0.111l3.888-3.891c0.346-0.347,0.391-0.894,0.104-1.292l-3.498-4.857 c0.593-1.08,1.064-2.222,1.407-3.408l5.918-1.039c0.479-0.084,0.827-0.5,0.827-0.985v-5.5C47.999,21.718,47.644,21.3,47.16,21.221z M25,32c-3.866,0-7-3.134-7-7c0-3.866,3.134-7,7-7s7,3.134,7,7C32,28.866,28.866,32,25,32z" />
    </svg>
  );
}

function NotificationGlyph({ size = 15, className }: CustomIconProps) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 50 50"
      fill="currentColor"
      aria-hidden="true"
    >
      <path d="M 25 0 C 22.792969 0 21 1.792969 21 4 C 21 6.207031 22.792969 8 25 8 C 27.207031 8 29 6.207031 29 4 C 29 1.792969 27.207031 0 25 0 Z M 19.375 6.09375 C 14.804688 8.050781 12 12.457031 12 18 C 12 29 8.199219 31.761719 5.9375 33.40625 C 4.933594 34.132813 4 34.808594 4 36 C 4 40.207031 10.28125 42 25 42 C 39.71875 42 46 40.207031 46 36 C 46 34.808594 45.066406 34.132813 44.0625 33.40625 C 41.800781 31.761719 38 29 38 18 C 38 12.441406 35.199219 8.046875 30.625 6.09375 C 29.769531 8.367188 27.566406 10 25 10 C 22.433594 10 20.230469 8.363281 19.375 6.09375 Z M 19 43.875 C 19 43.914063 19 43.960938 19 44 C 19 47.308594 21.691406 50 25 50 C 28.308594 50 31 47.308594 31 44 C 31 43.960938 31 43.914063 31 43.875 C 29.117188 43.953125 27.117188 44 25 44 C 22.882813 44 20.882813 43.953125 19 43.875 Z" />
    </svg>
  );
}

function ContactGlyph({ size = 15, className }: CustomIconProps) {
  return <Headset size={size} strokeWidth={1.85} className={className} aria-hidden="true" />;
}

async function compressProfileImage(file: File): Promise<string> {
  if (!file.type.startsWith("image/")) {
    throw new Error("Please select an image file (PNG, JPEG, or WebP).");
  }
  if (file.size > 10 * 1024 * 1024) {
    throw new Error("Please choose an image smaller than 10 MB.");
  }
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image();
      element.onload = () => resolve(element);
      element.onerror = () => reject(new Error("Could not read this image file."));
      element.src = objectUrl;
    });
    const sourceSize = Math.min(img.naturalWidth || 240, img.naturalHeight || 240);
    const sx = Math.max(0, ((img.naturalWidth || sourceSize) - sourceSize) / 2);
    const sy = Math.max(0, ((img.naturalHeight || sourceSize) - sourceSize) / 2);
    const targetSize = 240;
    const canvas = document.createElement("canvas");
    canvas.width = targetSize;
    canvas.height = targetSize;
    const context = canvas.getContext("2d");
    if (!context) {
      throw new Error("Image processing is unavailable in this browser.");
    }
    context.drawImage(img, sx, sy, sourceSize, sourceSize, 0, 0, targetSize, targetSize);
    const webp = canvas.toDataURL("image/webp", 0.85);
    if (webp.startsWith("data:image/webp")) {
      return webp;
    }
    return canvas.toDataURL("image/jpeg", 0.86);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function getTimeGreeting(hour = new Date().getHours()) {
  if (hour < 5) return "Good night";
  if (hour < 12) return "Good morning";
  if (hour < 17) return "Good afternoon";
  if (hour < 21) return "Good evening";
  return "Good night";
}

function Logo() {
  return (
    <div className="logo" aria-label="LeadGlut home">
      <span className="logo-mark">L</span>
      <span>leadglut</span>
    </div>
  );
}

export default function Home() {
  const [view, setView] = useState<View>("landing");
  const [authReady, setAuthReady] = useState(false);
  const authReadyRef = useRef(false);
  useEffect(() => {
    authReadyRef.current = authReady;
  }, [authReady]);
  const [authOpen, setAuthOpen] = useState(false);
  const [authMode, setAuthMode] = useState<
    "signin" | "signup" | "reset" | "verify"
  >("signup");
  const [activeNav, setActiveNav] = useState("Overview");
  const [leadCount, setLeadCount] = useState(25);
  const [balance, setBalance] = useState(0);
  const [walletReady, setWalletReady] = useState(false);
  const [firstRechargeBonusClaimed, setFirstRechargeBonusClaimed] = useState(false);
  const [insufficientBalanceMessage, setInsufficientBalanceMessage] = useState("");
  const [phoneVerified, setPhoneVerified] = useState(false);
  const [phoneE164, setPhoneE164] = useState("");
  const [phoneInput, setPhoneInput] = useState("");
  const [phoneOtp, setPhoneOtp] = useState("");
  const [phoneOtpSent, setPhoneOtpSent] = useState(false);
  const [phoneOtpSentTo, setPhoneOtpSentTo] = useState("");
  const [phoneVerificationLoading, setPhoneVerificationLoading] = useState(false);
  const [phoneVerificationError, setPhoneVerificationError] = useState("");
  const [phoneVerificationMessage, setPhoneVerificationMessage] = useState("");
  const [phoneResendCooldown, setPhoneResendCooldown] = useState(0);
  const [phonePopupOpen, setPhonePopupOpen] = useState(false);
  const [phonePopupTab, setPhonePopupTab] = useState<"verify" | "login">("verify");
  const [phonePopupLoginMethod, setPhonePopupLoginMethod] = useState<"account" | "phone">("account");
  const [phonePopupEmail, setPhonePopupEmail] = useState("");
  const [phonePopupPassword, setPhonePopupPassword] = useState("");
  const [phonePopupLoginLoading, setPhonePopupLoginLoading] = useState(false);
  const [phonePopupLoginError, setPhonePopupLoginError] = useState("");
  const [phonePopupLoginMessage, setPhonePopupLoginMessage] = useState("");
  const [phonePopupLoginPhone, setPhonePopupLoginPhone] = useState("");
  const [phonePopupLoginOtp, setPhonePopupLoginOtp] = useState("");
  const [phonePopupLoginOtpSent, setPhonePopupLoginOtpSent] = useState(false);
  const [phonePopupLoginOtpSentTo, setPhonePopupLoginOtpSentTo] = useState("");
  const [phonePopupLoginCooldown, setPhonePopupLoginCooldown] = useState(0);
  const phonePopupLoginConfirmRef = useRef<ConfirmationResult | null>(null);
  const phonePopupAutoPromptUidRef = useRef<string | null>(null);
  const [generated, setGenerated] = useState(false);
  const [userName, setUserName] = useState("Akhand");
  const [profileNameInput, setProfileNameInput] = useState("Akhand");
  const [businessName, setBusinessName] = useState("");
  const [businessNameInput, setBusinessNameInput] = useState("");
  const [signOutConfirmOpen, setSignOutConfirmOpen] = useState(false);
  const [profilePhotoUrl, setProfilePhotoUrl] = useState<string | null>(null);
  const [profileSaving, setProfileSaving] = useState(false);
  const [profileError, setProfileError] = useState("");
  const profileFileInputRef = useRef<HTMLInputElement | null>(null);
  const [authError, setAuthError] = useState("");
  const [authMessage, setAuthMessage] = useState("");
  const [blockedAccount, setBlockedAccount] = useState<{ permanent: boolean; until: string | null } | null>(null);
  const [authEmail, setAuthEmail] = useState("");
  const [authPassword, setAuthPassword] = useState("");
  const [fullName, setFullName] = useState("");
  const [authLoading, setAuthLoading] = useState(false);
  const [topUpAmount, setTopUpAmount] = useState(500);
  const [paymentLoading, setPaymentLoading] = useState(false);
  const [paymentError, setPaymentError] = useState("");
  const [couponCode, setCouponCode] = useState("");
  const [couponLoading, setCouponLoading] = useState(false);
  const [couponMessage, setCouponMessage] = useState("");
  const [couponApplied, setCouponApplied] = useState(false);
  const [walletHistory, setWalletHistory] = useState<WalletHistoryItem[]>([]);
  const [whatsappLead, setWhatsappLead] = useState<string | null>(null);
  const [whatsappConnected, setWhatsappConnected] = useState(false);
  const [whatsappLinked, setWhatsappLinked] = useState(false);
  const [whatsappStatusReady, setWhatsappStatusReady] = useState(false);
  const [whatsappConnectOpen, setWhatsappConnectOpen] = useState(false);
  const [whatsappQr, setWhatsappQr] = useState<string | null>(null);
  const [whatsappState, setWhatsappState] = useState("disconnected");
  const [whatsappError, setWhatsappError] = useState("");
  const [whatsappDisconnecting, setWhatsappDisconnecting] = useState(false);
  const [contactingLeadIds, setContactingLeadIds] = useState<string[]>([]);
  const [whatsappConnecting, setWhatsappConnecting] = useState(false);
  const [instagramConnectOpen, setInstagramConnectOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<"general" | "outreach" | "integrations" | "billing">("general");
  const [outreachSubTab, setOutreachSubTab] = useState<"whatsapp" | "sms" | "email" | "library" | "automation">("whatsapp");
  const [activeIntegrationPanel, setActiveIntegrationPanel] = useState<"whatsapp" | "sms" | "email" | "instagram">("whatsapp");
  const [emailIntegration, setEmailIntegration] = useState({
    configured: false,
    fromName: "",
    fromEmail: "",
    replyTo: "",
    host: "",
    port: 465,
    secure: true,
    username: "",
    hasPassword: false,
  });
  const [emailPasswordInput, setEmailPasswordInput] = useState("");
  const [smsIntegration, setSmsIntegration] = useState({
    configured: false,
    provider: "google_messages" as "google_messages" | "twilio" | "fast2sms" | "msg91" | "webhook",
    accountSid: "",
    fromNumber: "",
    senderId: "",
    route: "q",
    templateId: "",
    webhookUrl: "",
    authHeaderName: "Authorization",
    hasSecret: false,
    verified: false,
    enabled: false,
    dailyLimit: 100,
    usedToday: 0,
    remainingToday: 100,
    phoneLabel: "",
  });
  const [googleMessagesConnectOpen, setGoogleMessagesConnectOpen] = useState(false);
  const [googleMessagesState, setGoogleMessagesState] = useState<"disconnected" | "starting" | "qr" | "google_auth" | "ready">("disconnected");
  const [googleMessagesQr, setGoogleMessagesQr] = useState<string | null>(null);
  const [googleMessagesError, setGoogleMessagesError] = useState("");
  const [googleMessagesAuthStep, setGoogleMessagesAuthStep] = useState<"email" | "password" | "challenge" | "emoji" | "blocked" | null>(null);
  const [googleMessagesAuthPrompt, setGoogleMessagesAuthPrompt] = useState("");
  const [googleMessagesHasCodeInput, setGoogleMessagesHasCodeInput] = useState(false);
  const [googleMessagesEmailInput, setGoogleMessagesEmailInput] = useState("");
  const [googleMessagesPasswordInput, setGoogleMessagesPasswordInput] = useState("");
  const [googleMessagesCodeInput, setGoogleMessagesCodeInput] = useState("");
  const [googleMessagesAuthBusy, setGoogleMessagesAuthBusy] = useState(false);
  const [googleMessagesQuota, setGoogleMessagesQuota] = useState({
    linked: false,
    dailyLimit: 100,
    usedToday: 0,
    remainingToday: 100,
    queuedCount: 0,
    phoneLabel: null as string | null,
  });
  const [smsSecretInput, setSmsSecretInput] = useState("");
  const [smsTestPhoneInput, setSmsTestPhoneInput] = useState("");
  const [sendingSmsLeadIds, setSendingSmsLeadIds] = useState<string[]>([]);
  const [selectedSavedLeadIds, setSelectedSavedLeadIds] = useState<string[]>([]);
  const [batchSendingChannel, setBatchSendingChannel] = useState<"whatsapp" | "sms" | "email" | null>(null);
  const [deleteConfirmLeadIds, setDeleteConfirmLeadIds] = useState<string[] | null>(null);
  const [deletingLeads, setDeletingLeads] = useState(false);
  const [smsTemplateBody, setSmsTemplateBody] = useState(
    "Hi <Name>, we noticed <B_Name> in <Location> and would love to help grow your local inquiries.",
  );
  const [instagramIntegration, setInstagramIntegration] = useState({
    connected: false,
    handle: "",
    displayHandle: "",
    profileUrl: "",
    loginVerified: false,
    hasPassword: false,
    authState: "disconnected",
  });
  const [instagramHandleInput, setInstagramHandleInput] = useState("");
  const [instagramPasswordInput, setInstagramPasswordInput] = useState("");
  const [instagramAuthMode, setInstagramAuthMode] = useState<"password" | "cookie">("password");
  const [instagramSessionCookieInput, setInstagramSessionCookieInput] = useState("");
  const [instagramTwoFactorCode, setInstagramTwoFactorCode] = useState("");
  const [instagramRequiresTwoFactor, setInstagramRequiresTwoFactor] = useState(false);
  const [instagramTwoFactorMethod, setInstagramTwoFactorMethod] = useState<"code" | "approval">("code");
  const [instagramFollowQuota, setInstagramFollowQuota] = useState({
    usedToday: 0,
    dailyLimit: 30,
    remainingToday: 30,
    queuedCount: 0,
    nextFollowAt: null as string | null,
  });
  const [followingLeadId, setFollowingLeadId] = useState<string | null>(null);
  const [openLeadMenuId, setOpenLeadMenuId] = useState<string | null>(null);
  const [savedLeadSearch, setSavedLeadSearch] = useState("");
  const [savedLeadFilter, setSavedLeadFilter] = useState<
    "all" | "ready" | "whatsapp_sent" | "ig_active" | "replied" | "followup" | "no_website"
  >("all");
  const [savedLeadCategory, setSavedLeadCategory] = useState("all");
  const [savedLeadStageFilter, setSavedLeadStageFilter] = useState("all");
  const [savedPage, setSavedPage] = useState(1);
  const [savedPageSize, setSavedPageSize] = useState(25);
  const [crmModalLead, setCrmModalLead] = useState<Lead | null>(null);
  const [crmSaving, setCrmSaving] = useState(false);
  const [workspaceContext, setWorkspaceContext] = useState<{
    role: "owner" | "manager" | "telecaller";
    isSubAccount: boolean;
    ownerBusinessName?: string | null;
  }>({ role: "owner", isSubAccount: false, ownerBusinessName: null });
  const [teamMembers, setTeamMembers] = useState<TeamMemberView[]>([]);
  const [teamLoading, setTeamLoading] = useState(false);
  const [assignTargetEmail, setAssignTargetEmail] = useState("");
  const [userTemplates, setUserTemplates] = useState<OutreachTemplate[]>([]);
  const [savingTemplate, setSavingTemplate] = useState(false);
  const [selectedTemplateByChannel, setSelectedTemplateByChannel] = useState<{
    whatsapp: string;
    sms: string;
    email: string;
  }>({ whatsapp: "", sms: "", email: "" });
  const [previewOutreachOpen, setPreviewOutreachOpen] = useState(false);
  const [savedTemplateTab, setSavedTemplateTab] = useState<OutreachTemplateChannel>("whatsapp");
  const [automationSettings, setAutomationSettings] = useState<OutreachAutomationSettings>(
    DEFAULT_OUTREACH_AUTOMATION_SETTINGS,
  );
  const [savingAutomation, setSavingAutomation] = useState(false);
  const [queueModalOpen, setQueueModalOpen] = useState(false);
  const [queueSummary, setQueueSummary] = useState<QueueSummaryState | null>(null);
  const [queueLoading, setQueueLoading] = useState(false);
  const [queueActing, setQueueActing] = useState(false);
  const [overviewAnalytics, setOverviewAnalytics] = useState<OutreachAnalyticsResult | null>(null);
  const [workspaceAlerts, setWorkspaceAlerts] = useState<WorkspaceAlertItem[]>([]);
  const [billingCompany, setBillingCompany] = useState("");
  const [billingGstin, setBillingGstin] = useState("");
  const [billingAddress, setBillingAddress] = useState("");
  const [billingSaving, setBillingSaving] = useState(false);
  const [referralSummary, setReferralSummary] = useState<ReferralSummaryView | null>(null);
  const [referralApplying, setReferralApplying] = useState(false);
  const [integrationSaving, setIntegrationSaving] = useState<string | null>(null);
  const [integrationError, setIntegrationError] = useState("");
  const [emailingLeadIds, setEmailingLeadIds] = useState<string[]>([]);
  const [emailTemplateSubject, setEmailTemplateSubject] = useState(
    "Quick question for <B_Name>",
  );
  const [emailTemplateBody, setEmailTemplateBody] = useState(
    "Hi <Name>,\n\nI came across <B_Name> in <Location> and wanted to reach out regarding how we can help grow your customer inquiries.",
  );
  const [whatsappTemplate, setWhatsappTemplate] = useState(
    DEFAULT_WHATSAPP_TEMPLATE,
  );
  const [settingsMessage, setSettingsMessage] = useState("");
  const [leads, setLeads] = useState<Lead[]>([]);
  const [savedLeads, setSavedLeads] = useState<Lead[]>([]);
  const [unlockingLeadId, setUnlockingLeadId] = useState<string | null>(null);
  const [unlockedLeadIds, setUnlockedLeadIds] = useState<string[]>([]);
  const [leadSearch, setLeadSearch] = useState("");
  const [leadCategory, setLeadCategory] = useState("All industries");
  const [leadLocation, setLeadLocation] = useState("All locations");
  const phoneConfirmationRef = useRef<
    | ConfirmationResult
    | { confirm: (verificationCode: string) => Promise<unknown> }
    | null
  >(null);
  const phoneVerifierRef = useRef<RecaptchaVerifier | null>(null);
  const phoneRecaptchaContainerRef = useRef<HTMLDivElement | null>(null);
  const phoneRecaptchaCounterRef = useRef(0);
  const phoneRecaptchaRejectRef = useRef<((err: Error) => void) | null>(null);

  const clearPhoneRecaptcha = () => {
    phoneRecaptchaRejectRef.current = null;
    if (phoneVerifierRef.current) {
      try {
        phoneVerifierRef.current.clear();
      } catch {
        // Ignore stale widget cleanup when the Wallet card has unmounted.
      }
      phoneVerifierRef.current = null;
    }
    if (phoneRecaptchaContainerRef.current) {
      phoneRecaptchaContainerRef.current.innerHTML = "";
    }
  };
  const [finderMode, setFinderMode] = useState<"manual" | "auto">("manual");
  const [discoveryCategory, setDiscoveryCategory] = useState("");
  const [discoveryCity, setDiscoveryCity] = useState("");
  const [discoveryLimit, setDiscoveryLimit] = useState(20);
  const [discoveryJob, setDiscoveryJob] = useState<DiscoveryJob | null>(null);
  const [discoveryStarting, setDiscoveryStarting] = useState<
    "manual" | "auto" | "configured" | null
  >(null);
  const [discoveryError, setDiscoveryError] = useState("");
  const [toast, setToast] = useState("");
  const [actionFeedback, setActionFeedback] = useState<"idle" | "loading" | "success" | "error">("idle");
  const actionBusy = Boolean(paymentLoading || couponLoading || discoveryStarting || contactingLeadIds.length > 0 || unlockingLeadId || whatsappConnecting || whatsappDisconnecting || emailingLeadIds.length > 0 || sendingSmsLeadIds.length > 0 || batchSendingChannel || deletingLeads || crmSaving || teamLoading || savingTemplate || savingAutomation || queueActing || billingSaving || referralApplying || followingLeadId || integrationSaving);
  const previousActionBusy = useRef(false);
  useEffect(() => {
    setSelectedSavedLeadIds((current) => {
      if (!current.length) return current;
      const validIds = new Set(savedLeads.map((lead) => lead?.id).filter(Boolean));
      const filtered = current.filter((id) => validIds.has(id));
      return filtered.length === current.length ? current : filtered;
    });
  }, [savedLeads]);
  useEffect(() => {
    if (actionBusy && !previousActionBusy.current) setActionFeedback("loading");
    if (!actionBusy && previousActionBusy.current) {
      setActionFeedback("success");
      window.setTimeout(() => setActionFeedback("idle"), 1200);
    }
    previousActionBusy.current = actionBusy;
  }, [actionBusy]);
  const [popup, setPopup] = useState<Popup | null>(null);
  const [pushMessage, setPushMessage] = useState("");
  const [autoLeadSettings, setAutoLeadSettings] = useState<AutoLeadSettings>({
    enabled: false,
    autoContact: false,
    random: false,
    dailyLimit: 10,
    category: "dental clinics",
    city: "Delhi",
  });
  const [autoLeadModalOpen, setAutoLeadModalOpen] = useState(false);
  const [autoLeadSaving, setAutoLeadSaving] = useState(false);
  const [autoLeadError, setAutoLeadError] = useState("");
  const [maintenance, setMaintenance] = useState<MaintenanceSettings>({
    fullWebsite: false,
    blockLogin: false,
    blockDashboard: false,
    blockNewUsers: false,
    message: "We are making a few improvements. Please check back soon.",
  });
  const [maintenanceNoticeOpen, setMaintenanceNoticeOpen] = useState(false);
  const [autoLeadDailyFound, setAutoLeadDailyFound] = useState(0);
  const [autoContactDailyCount, setAutoContactDailyCount] = useState(0);
  const pendingVerificationRef = useRef(false);
  const autoContactScheduledRef = useRef(new Set<string>());
  const autoContactDailyRef = useRef({ day: "", count: 0 });
  const autoDiscoveryRunningRef = useRef(false);
  const discoveryIdempotencyRef = useRef<string | null>(null);
  const discoveryRequestSignatureRef = useRef<string | null>(null);
  const lastDiscoveryProgressRef = useRef<{ id: string; found: number; saved: number } | null>(null);
  const lastLeadsSyncRef = useRef<number>(0);
  const lastWalletSyncRef = useRef<number>(0);
  const lastAutomationSyncRef = useRef<number>(0);
  const lastPopupSyncRef = useRef<number>(0);
  const leadsSyncPromiseRef = useRef<Promise<void> | null>(null);
  const walletSyncPromiseRef = useRef<Promise<void> | null>(null);
  const accountStatusPromiseRef = useRef<Promise<Response> | null>(null);
  const quotaPausedUntilRef = useRef<number>(0);
  const restoredJobUidRef = useRef<string | null>(null);
  const maintenanceCacheRef = useRef<{
    value: MaintenanceSettings;
    checkedAt: number;
  } | null>(null);
  const recentAccountStatusRef = useRef<{
    uid: string;
    checkedAt: number;
    data: {
      blocked?: boolean;
      permanentlyBlocked?: boolean;
      blockedUntil?: string | null;
      isAdmin?: boolean;
      quotaDegraded?: boolean;
    };
  } | null>(null);

  const isQuotaPaused = () => Date.now() < quotaPausedUntilRef.current;
  const noteQuotaBackoff = (durationMs = 60_000) => {
    quotaPausedUntilRef.current = Math.max(
      quotaPausedUntilRef.current,
      Date.now() + durationMs,
    );
  };

  const refreshWorkspaceLeads = async (tokenOverride?: string, fresh = false) => {
    if (leadsSyncPromiseRef.current && !fresh) {
      return leadsSyncPromiseRef.current;
    }
    const user = auth.currentUser;
    if (!user) return;
    const run = (async () => {
      const token = tokenOverride || (await user.getIdToken());
      const leadHeaders = { Authorization: `Bearer ${token}` };
      const freshSuffix = fresh ? "&fresh=1" : "";
      const [leadsOutcome, savedOutcome, analyticsOutcome, alertsOutcome] = await Promise.allSettled([
        fetchWithTimeout(`/api/leads${fresh ? "?fresh=1" : ""}`, { headers: leadHeaders, cache: "no-store" }, 10_000),
        fetchWithTimeout(`/api/leads?saved=1${freshSuffix}`, { headers: leadHeaders, cache: "no-store" }, 10_000),
        fetchWithTimeout("/api/analytics", { headers: leadHeaders, cache: "no-store" }, 10_000),
        fetchWithTimeout("/api/alerts", { headers: leadHeaders, cache: "no-store" }, 10_000),
      ]);

      let availableOk = false;
      let savedOk = false;
      if (leadsOutcome.status === "fulfilled") {
        const parsedLeads = await readApiJson<{
          leads?: Lead[];
          quotaDegraded?: boolean;
        }>(leadsOutcome.value);
        const leadsResult = parsedLeads.data;
        if (leadsResult.quotaDegraded) {
          noteQuotaBackoff(30_000);
        }
        if (parsedLeads.status === 503 || leadsResult.code === "QUOTA_EXCEEDED") {
          noteQuotaBackoff();
        } else if (parsedLeads.ok) {
          availableOk = true;
          setLeads((leadsResult.leads ?? []).filter((lead): lead is Lead => Boolean(lead?.id)));
        }
      }
      if (savedOutcome.status === "fulfilled") {
        const parsedSaved = await readApiJson<{
          leads?: Lead[];
          instagramQuota?: typeof instagramFollowQuota;
          workspace?: typeof workspaceContext;
          quotaDegraded?: boolean;
        }>(savedOutcome.value);
        const savedResult = parsedSaved.data;
        if (savedResult.quotaDegraded) {
          noteQuotaBackoff(30_000);
        }
        if (parsedSaved.status === 503 || savedResult.code === "QUOTA_EXCEEDED") {
          noteQuotaBackoff();
        } else if (parsedSaved.ok) {
          savedOk = true;
          setSavedLeads((savedResult.leads ?? []).filter((lead): lead is Lead => Boolean(lead?.id)));
          if (savedResult.instagramQuota) {
            setInstagramFollowQuota(savedResult.instagramQuota);
          }
          if (savedResult.workspace) {
            setWorkspaceContext(savedResult.workspace);
          }
        }
      }
      if (analyticsOutcome.status === "fulfilled") {
        const parsedAn = await readApiJson<{ analytics?: OutreachAnalyticsResult }>(analyticsOutcome.value);
        if (parsedAn.ok && parsedAn.data.analytics) {
          setOverviewAnalytics(parsedAn.data.analytics);
        }
      }
      if (alertsOutcome.status === "fulfilled") {
        const parsedAlerts = await readApiJson<{ alerts?: WorkspaceAlertItem[] }>(alertsOutcome.value);
        if (parsedAlerts.ok && Array.isArray(parsedAlerts.data.alerts)) {
          setWorkspaceAlerts(parsedAlerts.data.alerts);
        }
      }
      if (availableOk && savedOk) {
        lastLeadsSyncRef.current = Date.now();
      }
    })();
    leadsSyncPromiseRef.current = run;
    try {
      await run;
    } finally {
      leadsSyncPromiseRef.current = null;
    }
  };

  const refreshWallet = async (tokenOverride?: string, allowRetry = true) => {
    if (walletSyncPromiseRef.current) {
      return walletSyncPromiseRef.current;
    }
    const user = auth.currentUser;
    if (!user) return;
    const run = (async () => {
      const token = tokenOverride || (await user.getIdToken());
      const attemptFetch = async () => {
        const response = await fetchWithTimeout(
          "/api/wallet/initialize",
          {
            method: "POST",
            headers: { Authorization: `Bearer ${token}` },
            cache: "no-store",
          },
          10_000,
        );
        return readApiJson<{
          balance?: number;
          phoneVerified?: boolean;
          phoneE164?: string | null;
          firstRechargeBonusClaimed?: boolean;
          history?: WalletHistoryItem[];
          quotaDegraded?: boolean;
        }>(response);
      };

      let parsed = await attemptFetch().catch(() => null);
      if ((!parsed || (!parsed.ok && parsed.status >= 500)) && allowRetry) {
        await new Promise((resolve) => window.setTimeout(resolve, 1200));
        parsed = await attemptFetch().catch(() => null);
      }
      if (!parsed) {
        setWalletReady(true);
        return;
      }
      if (parsed.status === 503 || parsed.data.code === "QUOTA_EXCEEDED") {
        noteQuotaBackoff();
      }
      if (!parsed.ok) {
        setWalletReady(true);
        return;
      }
      lastWalletSyncRef.current = Date.now();
      const wallet = parsed.data;
      if (wallet.quotaDegraded) {
        noteQuotaBackoff(30_000);
      }
      const authPhone = normalizePhoneToE164(auth.currentUser?.phoneNumber);
      const resolvedPhone = normalizePhoneToE164(wallet.phoneE164) || wallet.phoneE164 || authPhone || "";
      const resolvedPhoneVerified = wallet.phoneVerified === true || Boolean(resolvedPhone);
      if (typeof wallet.balance === "number") setBalance(wallet.balance);
      setPhoneVerified((previous) =>
        resolvedPhoneVerified ? true : wallet.quotaDegraded ? previous : false,
      );
      if (resolvedPhone) {
        setPhoneE164(resolvedPhone);
        setPhoneInput(resolvedPhone);
      } else if (!wallet.quotaDegraded && wallet.phoneE164 === null) {
        setPhoneE164("");
      }
      if (typeof wallet.firstRechargeBonusClaimed === "boolean") {
        setFirstRechargeBonusClaimed(wallet.firstRechargeBonusClaimed);
      }
      if (Array.isArray(wallet.history)) {
        setWalletHistory(wallet.history.filter((item): item is WalletHistoryItem => Boolean(item)));
      }
      if (typeof wallet.balance === "number") {
        try {
          window.localStorage.setItem(
            `leadglut-workspace:${user.uid}`,
            JSON.stringify({
              balance: wallet.balance,
              phoneVerified: resolvedPhoneVerified,
              phoneE164: resolvedPhone,
              firstRechargeBonusClaimed: wallet.firstRechargeBonusClaimed === true,
            }),
          );
        } catch {
          // Ignore storage quota issues for workspace cache.
        }
      }
      setWalletReady(true);
    })();
    walletSyncPromiseRef.current = run;
    try {
      await run;
    } finally {
      walletSyncPromiseRef.current = null;
    }
  };
  useEffect(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.get("auth") !== "signin") return;

    setAuthMode("signin");
    setAuthOpen(true);
    url.searchParams.delete("auth");
    window.history.replaceState(
      window.history.state,
      "",
      `${url.pathname}${url.search}${url.hash}`,
    );
  }, []);

  useEffect(() => {
    const savedNav = window.localStorage.getItem("leadglut-active-nav");
    if (
      savedNav &&
      (navItems.some(({ label }) => label === savedNav) ||
        savedNav === "Settings")
    )
      setActiveNav(savedNav);
    let mounted = true;
    let unsubscribe = () => {};
    let hydratedUid = "";
    const triggerWorkspaceHydration = (
      targetUser: NonNullable<typeof auth.currentUser>,
      displayFallback: string,
    ) => {
      if (hydratedUid === targetUser.uid) return;
      hydratedUid = targetUser.uid;
      void hydrateWorkspace(targetUser, displayFallback);
    };
    const startupSafetyTimer = window.setTimeout(() => {
      if (!mounted || authReadyRef.current) return;
      const currentUser = auth.currentUser;
      if (currentUser) {
        const isPasswordUser = currentUser.providerData.some(
          (provider) => provider.providerId === "password",
        );
        if (
          !pendingVerificationRef.current &&
          (!isPasswordUser || currentUser.emailVerified)
        ) {
          const fallbackName =
            currentUser.displayName || currentUser.email?.split("@")[0] || "there";
          setUserName(fallbackName);
          setProfileNameInput(fallbackName);
          setView("dashboard");
          setWalletReady(true);
          triggerWorkspaceHydration(currentUser, fallbackName);
        } else {
          setView("landing");
        }
      } else {
        setView("landing");
      }
      setAuthReady(true);
    }, 3400);
    const fetchMaintenance = async () => {
      const cached = maintenanceCacheRef.current;
      if (cached && Date.now() - cached.checkedAt < 60_000) {
        return cached.value;
      }
      try {
        const response = await fetchWithTimeout(
          "/api/maintenance",
          { cache: "no-store" },
          4000,
        );
        const parsed = await readApiJson<{ maintenance?: MaintenanceSettings }>(response);
        if (!parsed.ok || !parsed.data.maintenance) return maintenance;
        const result = parsed.data.maintenance;
        maintenanceCacheRef.current = { value: result, checkedAt: Date.now() };
        if (mounted) setMaintenance(result);
        return result;
      } catch {
        return maintenance;
      }
    };
    const hydrateWorkspace = async (currentUser: NonNullable<typeof auth.currentUser>, displayFallback: string) => {
      try {
        const token = await currentUser.getIdToken();
        if (!mounted || auth.currentUser?.uid !== currentUser.uid) return;
        const leadHeaders = { Authorization: `Bearer ${token}` };
        const [walletOutcome, leadsOutcome, savedOutcome, integrationsOutcome, profileOutcome] = await Promise.allSettled([
          fetchWithTimeout("/api/wallet/initialize", {
            method: "POST",
            headers: leadHeaders,
            cache: "no-store",
          }, 10_000),
          fetchWithTimeout("/api/leads", { headers: leadHeaders, cache: "no-store" }, 10_000),
          fetchWithTimeout("/api/leads?saved=1", { headers: leadHeaders, cache: "no-store" }, 10_000),
          fetchWithTimeout("/api/integrations", { headers: leadHeaders, cache: "no-store" }, 10_000),
          fetchWithTimeout("/api/profile", { headers: leadHeaders, cache: "no-store" }, 10_000),
        ]);
        if (!mounted || auth.currentUser?.uid !== currentUser.uid) return;

        const errors: string[] = [];
        let snapshotBalance: number | undefined;
        let snapshotPhoneVerified: boolean | undefined;
        let snapshotPhoneE164: string | undefined;
        let snapshotFirstBonus: boolean | undefined;
        let walletOk = false;
        let leadsOk = false;
        let savedOk = false;

        if (walletOutcome.status === "fulfilled") {
          const parsedWallet = await readApiJson<{
            balance?: number;
            phoneVerified?: boolean;
            phoneE164?: string | null;
            firstRechargeBonusClaimed?: boolean;
            history?: WalletHistoryItem[];
          }>(walletOutcome.value);
          const wallet = parsedWallet.data;
          if (!parsedWallet.ok) {
            if (parsedWallet.status === 503 || wallet.code === "QUOTA_EXCEEDED" || isQuotaErrorText(wallet.error)) {
              noteQuotaBackoff();
            }
            errors.push(wallet.error || "Wallet data could not be loaded.");
          } else {
            walletOk = true;
            lastWalletSyncRef.current = Date.now();
            const authPhone = normalizePhoneToE164(currentUser.phoneNumber);
            snapshotBalance = Number(wallet.balance ?? 0);
            snapshotPhoneE164 = normalizePhoneToE164(wallet.phoneE164) || wallet.phoneE164 || authPhone || "";
            snapshotPhoneVerified = wallet.phoneVerified === true || Boolean(snapshotPhoneE164);
            snapshotFirstBonus = wallet.firstRechargeBonusClaimed === true;
            setBalance(snapshotBalance);
            setPhoneVerified(snapshotPhoneVerified);
            if (snapshotPhoneE164) {
              setPhoneE164(snapshotPhoneE164);
              setPhoneInput(snapshotPhoneE164);
            }
            setFirstRechargeBonusClaimed(snapshotFirstBonus);
            setWalletHistory((wallet.history ?? []).filter((item): item is WalletHistoryItem => Boolean(item)));
          }
        } else {
          errors.push("Wallet data could not be loaded.");
        }

        if (!walletOk && mounted && auth.currentUser?.uid === currentUser.uid) {
          window.setTimeout(() => {
            if (mounted && auth.currentUser?.uid === currentUser.uid) {
              void refreshWallet(token, false);
            }
          }, 1500);
        }

        if (leadsOutcome.status === "fulfilled") {
          const parsedLeads = await readApiJson<{ leads?: Lead[] }>(leadsOutcome.value);
          const leadsResult = parsedLeads.data;
          if (!parsedLeads.ok) {
            if (parsedLeads.status === 503 || leadsResult.code === "QUOTA_EXCEEDED" || isQuotaErrorText(leadsResult.error)) {
              noteQuotaBackoff();
            }
            errors.push(leadsResult.error || "Available leads could not be loaded.");
          } else {
            leadsOk = true;
            setLeads((leadsResult.leads ?? []).filter((lead): lead is Lead => Boolean(lead?.id)));
          }
        } else {
          errors.push("Available leads could not be loaded.");
        }

        if (savedOutcome.status === "fulfilled") {
          const parsedSaved = await readApiJson<{
            leads?: Lead[];
            instagramQuota?: typeof instagramFollowQuota;
          }>(savedOutcome.value);
          const savedResult = parsedSaved.data;
          if (!parsedSaved.ok) {
            if (parsedSaved.status === 503 || savedResult.code === "QUOTA_EXCEEDED" || isQuotaErrorText(savedResult.error)) {
              noteQuotaBackoff();
            }
            errors.push(savedResult.error || "Saved leads could not be loaded.");
          } else {
            savedOk = true;
            setSavedLeads((savedResult.leads ?? []).filter((lead): lead is Lead => Boolean(lead?.id)));
            if (savedResult.instagramQuota) {
              setInstagramFollowQuota(savedResult.instagramQuota);
            }
          }
        } else {
          errors.push("Saved leads could not be loaded.");
        }

        if (leadsOk && savedOk) {
          lastLeadsSyncRef.current = Date.now();
        }

        if (integrationsOutcome.status === "fulfilled") {
          const parsedInt = await readApiJson<{
            email?: typeof emailIntegration;
            sms?: typeof smsIntegration;
            instagram?: typeof instagramIntegration;
          }>(integrationsOutcome.value);
          if (parsedInt.ok) {
            if (parsedInt.data.email) {
              setEmailIntegration(parsedInt.data.email);
            }
            if (parsedInt.data.sms) {
              setSmsIntegration((current) => ({ ...current, ...parsedInt.data.sms }));
              if (parsedInt.data.sms.provider === "google_messages") {
                setGoogleMessagesQuota((current) => ({
                  ...current,
                  linked: Boolean(parsedInt.data.sms?.configured),
                  dailyLimit: Number(parsedInt.data.sms?.dailyLimit ?? 100),
                  usedToday: Number(parsedInt.data.sms?.usedToday ?? 0),
                  remainingToday: Number(parsedInt.data.sms?.remainingToday ?? 100),
                  phoneLabel: parsedInt.data.sms?.phoneLabel || null,
                }));
              }
            }
            if (parsedInt.data.instagram) {
              setInstagramIntegration(parsedInt.data.instagram);
              setInstagramHandleInput(parsedInt.data.instagram.displayHandle || "");
              if (parsedInt.data.instagram.authState === "requires_2fa") {
                setInstagramRequiresTwoFactor(true);
              }
            }
          }
        }

        if (profileOutcome.status === "fulfilled") {
          const parsedProfile = await readApiJson<{
            displayName?: string | null;
            businessName?: string | null;
            photoUrl?: string | null;
            billingCompany?: string | null;
            gstin?: string | null;
            billingAddress?: string | null;
          }>(profileOutcome.value);
          if (parsedProfile.ok) {
            const resolvedPhoto = parsedProfile.data.photoUrl ?? currentUser.photoURL ?? null;
            const resolvedName = parsedProfile.data.displayName || displayFallback;
            const resolvedBusinessName = typeof parsedProfile.data.businessName === "string"
              ? parsedProfile.data.businessName.trim()
              : "";
            setUserName(resolvedName);
            setProfileNameInput(resolvedName);
            setBusinessName(resolvedBusinessName);
            setBusinessNameInput(resolvedBusinessName);
            setProfilePhotoUrl(resolvedPhoto);
            setBillingCompany(parsedProfile.data.billingCompany || "");
            setBillingGstin(parsedProfile.data.gstin || "");
            setBillingAddress(parsedProfile.data.billingAddress || "");
            try {
              window.localStorage.setItem(
                `leadglut-profile:${currentUser.uid}`,
                JSON.stringify({
                  displayName: resolvedName,
                  businessName: resolvedBusinessName || null,
                  photoUrl: resolvedPhoto,
                }),
              );
            } catch {
              // Ignore storage quota issues for profile cache.
            }
          }
        }

        // Load templates, sequences, analytics, alerts, team, referral, queue asynchronously
        void Promise.allSettled([
          fetchWithTimeout("/api/templates", { headers: leadHeaders, cache: "no-store" }, 10_000),
          fetchWithTimeout("/api/sequences", { headers: leadHeaders, cache: "no-store" }, 10_000),
          fetchWithTimeout("/api/analytics", { headers: leadHeaders, cache: "no-store" }, 10_000),
          fetchWithTimeout("/api/alerts", { headers: leadHeaders, cache: "no-store" }, 10_000),
          fetchWithTimeout("/api/team", { headers: leadHeaders, cache: "no-store" }, 10_000),
          fetchWithTimeout("/api/wallet/referral", { headers: leadHeaders, cache: "no-store" }, 10_000),
          fetchWithTimeout("/api/outreach/queue", { headers: leadHeaders, cache: "no-store" }, 10_000),
        ]).then(async ([tplRes, seqRes, anRes, alRes, tmRes, refRes, qRes]) => {
          if (!mounted || auth.currentUser?.uid !== currentUser.uid) return;
          if (tplRes.status === "fulfilled") {
            const p = await readApiJson<{ templates?: OutreachTemplate[] }>(tplRes.value);
            if (p.ok && Array.isArray(p.data.templates)) setUserTemplates(p.data.templates);
          }
          if (seqRes.status === "fulfilled") {
            const p = await readApiJson<{ settings?: OutreachAutomationSettings }>(seqRes.value);
            if (p.ok && p.data.settings) setAutomationSettings(p.data.settings);
          }
          if (anRes.status === "fulfilled") {
            const p = await readApiJson<{ analytics?: OutreachAnalyticsResult }>(anRes.value);
            if (p.ok && p.data.analytics) setOverviewAnalytics(p.data.analytics);
          }
          if (alRes.status === "fulfilled") {
            const p = await readApiJson<{ alerts?: WorkspaceAlertItem[] }>(alRes.value);
            if (p.ok && Array.isArray(p.data.alerts)) setWorkspaceAlerts(p.data.alerts);
          }
          if (tmRes.status === "fulfilled") {
            const p = await readApiJson<{
              workspace?: typeof workspaceContext;
              members?: TeamMemberView[];
            }>(tmRes.value);
            if (p.ok) {
              if (p.data.workspace) setWorkspaceContext(p.data.workspace);
              if (Array.isArray(p.data.members)) setTeamMembers(p.data.members);
            }
          }
          if (refRes.status === "fulfilled") {
            const p = await readApiJson<ReferralSummaryView>(refRes.value);
            if (p.ok && p.data.myCode) setReferralSummary(p.data as ReferralSummaryView);
          }
          if (qRes.status === "fulfilled") {
            const p = await readApiJson<QueueSummaryState>(qRes.value);
            if (p.ok && typeof p.data.whatsappQueued === "number") setQueueSummary(p.data as QueueSummaryState);
          }
        });

        if (snapshotBalance !== undefined) {
          try {
            window.localStorage.setItem(
              `leadglut-workspace:${currentUser.uid}`,
              JSON.stringify({
                balance: snapshotBalance,
                phoneVerified: snapshotPhoneVerified,
                phoneE164: snapshotPhoneE164,
                firstRechargeBonusClaimed: snapshotFirstBonus,
              }),
            );
          } catch {
            // Ignore storage quota issues for workspace cache.
          }
        }

        setPaymentError(sanitizeUiError(errors[0] || "", "", true));
      } catch (error) {
        if (mounted) {
          setPaymentError(
            sanitizeUiError(
              error,
              "Dashboard data could not be loaded. Please refresh and try again.",
              true,
            ),
          );
        }
      } finally {
        if (mounted) setWalletReady(true);
      }
    };
    const initialMaintenance = fetchMaintenance();
    let firstAuthState = true;
    void setPersistence(auth, browserLocalPersistence)
      .then(() => {
        if (!mounted) return;
        unsubscribe = onAuthStateChanged(auth, async (user) => {
          if (!mounted) return;
          const isInitialRun = firstAuthState;
          firstAuthState = false;
          if (!user) {
            window.clearTimeout(startupSafetyTimer);
            recentAccountStatusRef.current = null;
            restoredJobUidRef.current = null;
            quotaPausedUntilRef.current = 0;
            phonePopupAutoPromptUidRef.current = null;
            clearPhoneRecaptcha();
            phoneConfirmationRef.current = null;
            phonePopupLoginConfirmRef.current = null;
            setPhonePopupOpen(false);
            setPhonePopupTab("verify");
            setPhonePopupLoginMethod("account");
            setPhonePopupEmail("");
            setPhonePopupPassword("");
            setPhonePopupLoginError("");
            setPhonePopupLoginMessage("");
            setPhonePopupLoginPhone("");
            setPhonePopupLoginOtp("");
            setPhonePopupLoginOtpSent(false);
            setPhonePopupLoginOtpSentTo("");
            setPhonePopupLoginCooldown(0);
            setPhoneVerified(false);
            setPhoneE164("");
            setPhoneInput("");
            setPhoneOtp("");
            setPhoneOtpSent(false);
            setPhoneOtpSentTo("");
            setPhoneVerificationError("");
            setPhoneVerificationMessage("");
            setPhoneResendCooldown(0);
            setLeads([]);
            setSavedLeads([]);
            setSavedLeadCategory("all");
            setSavedLeadStageFilter("all");
            setSavedPage(1);
            setCrmModalLead(null);
            setSelectedSavedLeadIds([]);
            setDeleteConfirmLeadIds(null);
            setDeletingLeads(false);
            setWorkspaceContext({ role: "owner", isSubAccount: false, ownerBusinessName: null });
            setTeamMembers([]);
            setUserTemplates([]);
            setSelectedTemplateByChannel({ whatsapp: "", sms: "", email: "" });
            setPreviewOutreachOpen(false);
            setQueueSummary(null);
            setQueueModalOpen(false);
            setOverviewAnalytics(null);
            setWorkspaceAlerts([]);
            setBillingCompany("");
            setBillingGstin("");
            setBillingAddress("");
            setReferralSummary(null);
            setContactingLeadIds([]);
            setEmailingLeadIds([]);
            setSendingSmsLeadIds([]);
            setBatchSendingChannel(null);
            setUnlockedLeadIds([]);
            setDiscoveryJob(null);
            lastDiscoveryProgressRef.current = null;
            setBalance(0);
            setFirstRechargeBonusClaimed(false);
            setInsufficientBalanceMessage("");
            setWalletHistory([]);
            setWalletReady(false);
            setPaymentError("");
            setDiscoveryError("");
            setEmailIntegration({
              configured: false,
              fromName: "",
              fromEmail: "",
              replyTo: "",
              host: "",
              port: 465,
              secure: true,
              username: "",
              hasPassword: false,
            });
            setEmailPasswordInput("");
            setSmsIntegration({
              configured: false,
              provider: "google_messages",
              accountSid: "",
              fromNumber: "",
              senderId: "",
              route: "q",
              templateId: "",
              webhookUrl: "",
              authHeaderName: "Authorization",
              hasSecret: false,
              verified: false,
              enabled: false,
              dailyLimit: 100,
              usedToday: 0,
              remainingToday: 100,
              phoneLabel: "",
            });
            setGoogleMessagesConnectOpen(false);
            setGoogleMessagesState("disconnected");
            setGoogleMessagesQr(null);
            setGoogleMessagesError("");
            setGoogleMessagesQuota({
              linked: false,
              dailyLimit: 100,
              usedToday: 0,
              remainingToday: 100,
              queuedCount: 0,
              phoneLabel: null,
            });
            setSmsSecretInput("");
            setSmsTestPhoneInput("");
            setSendingSmsLeadIds([]);
            setInstagramIntegration({
              connected: false,
              handle: "",
              displayHandle: "",
              profileUrl: "",
              loginVerified: false,
              hasPassword: false,
              authState: "disconnected",
            });
            setInstagramHandleInput("");
            setInstagramPasswordInput("");
            setInstagramAuthMode("password");
            setInstagramSessionCookieInput("");
            setInstagramTwoFactorCode("");
            setInstagramRequiresTwoFactor(false);
            setInstagramFollowQuota({
              usedToday: 0,
              dailyLimit: 30,
              remainingToday: 30,
              queuedCount: 0,
              nextFollowAt: null,
            });
            setFollowingLeadId(null);
            setOpenLeadMenuId(null);
            setIntegrationError("");
            setProfilePhotoUrl(null);
            setProfileError("");
            setWhatsappConnected(false);
            setWhatsappLinked(false);
            setWhatsappState("disconnected");
            setWhatsappStatusReady(false);
            setWhatsappError("");
            setView("landing");
            setAuthReady(true);
            return;
          }

          setWhatsappStatusReady(false);
          setWhatsappError("");
          const isPasswordUser = user.providerData.some(
            (provider) => provider.providerId === "password",
          );
          if (
            pendingVerificationRef.current ||
            (isPasswordUser && !user.emailVerified)
          ) {
            window.clearTimeout(startupSafetyTimer);
            setView("landing");
            setAuthReady(true);
            setAuthOpen(true);
            setAuthMode("verify");
            if (!authMessage) {
              setAuthMessage("Please verify your email before continuing.");
            }
            return;
          }

          const name =
            user.displayName || user.email?.split("@")[0] || "there";
          setUserName(name);
          setProfileNameInput(name);
          setBusinessName("");
          setBusinessNameInput("");
          try {
            const cachedProfileRaw = window.localStorage.getItem(`leadglut-profile:${user.uid}`);
            if (cachedProfileRaw) {
              const cachedProfile = JSON.parse(cachedProfileRaw) as {
                displayName?: string | null;
                businessName?: string | null;
                photoUrl?: string | null;
              };
              if (cachedProfile.displayName) {
                setUserName(cachedProfile.displayName);
                setProfileNameInput(cachedProfile.displayName);
              }
              if (typeof cachedProfile.businessName === "string") {
                setBusinessName(cachedProfile.businessName.trim());
                setBusinessNameInput(cachedProfile.businessName.trim());
              }
              if (cachedProfile.photoUrl) {
                setProfilePhotoUrl(cachedProfile.photoUrl);
              }
            } else if (user.photoURL) {
              setProfilePhotoUrl(user.photoURL);
            }
          } catch {
            if (user.photoURL) setProfilePhotoUrl(user.photoURL);
          }

          const linkedAuthPhone = normalizePhoneToE164(user.phoneNumber);
          if (linkedAuthPhone) {
            setPhoneVerified(true);
            setPhoneE164(linkedAuthPhone);
            setPhoneInput(linkedAuthPhone);
          }

          try {
            const cachedWorkspaceRaw = window.localStorage.getItem(`leadglut-workspace:${user.uid}`);
            if (cachedWorkspaceRaw) {
              const cachedWorkspace = JSON.parse(cachedWorkspaceRaw) as {
                balance?: number;
                phoneVerified?: boolean;
                phoneE164?: string;
                firstRechargeBonusClaimed?: boolean;
              };
              if (typeof cachedWorkspace.balance === "number") {
                setBalance(cachedWorkspace.balance);
              }
              if (!linkedAuthPhone && typeof cachedWorkspace.phoneVerified === "boolean") {
                setPhoneVerified(cachedWorkspace.phoneVerified);
              }
              if (!linkedAuthPhone && cachedWorkspace.phoneE164) {
                setPhoneE164(cachedWorkspace.phoneE164);
                setPhoneInput(cachedWorkspace.phoneE164);
              }
              if (typeof cachedWorkspace.firstRechargeBonusClaimed === "boolean") {
                setFirstRechargeBonusClaimed(cachedWorkspace.firstRechargeBonusClaimed);
              }
            }
          } catch {
            // Ignore malformed or unavailable localStorage workspace snapshot.
          }

          const cachedStatus = recentAccountStatusRef.current;
          let accountStatusData: {
            blocked?: boolean;
            permanentlyBlocked?: boolean;
            blockedUntil?: string | null;
            isAdmin?: boolean;
            quotaDegraded?: boolean;
          } | null =
            cachedStatus &&
            cachedStatus.uid === user.uid &&
            Date.now() - cachedStatus.checkedAt < 30_000
              ? cachedStatus.data
              : null;

          const startAccountStatusFetch = async () => {
            try {
              const token = await user.getIdToken();
              if (!accountStatusPromiseRef.current) {
                accountStatusPromiseRef.current = fetchWithTimeout(
                  "/api/account/status",
                  {
                    headers: { Authorization: `Bearer ${token}` },
                    cache: "no-store",
                  },
                  4500,
                ).finally(() => {
                  accountStatusPromiseRef.current = null;
                });
              }
              return await accountStatusPromiseRef.current.then((res) => res.clone());
            } catch {
              return null;
            }
          };

          const accountStatusInFlight = !accountStatusData
            ? startAccountStatusFetch()
            : Promise.resolve<Response | null>(null);

          const [maintenanceConfig, accountResponse] = await Promise.all([
            Promise.race([
              isInitialRun ? initialMaintenance : fetchMaintenance(),
              new Promise<MaintenanceSettings>((resolve) =>
                window.setTimeout(() => resolve(maintenance), 900),
              ),
            ]),
            Promise.race([
              accountStatusInFlight,
              new Promise<Response | null>((resolve) =>
                window.setTimeout(() => resolve(null), 2400),
              ),
            ]),
          ]);
          if (!mounted) return;
          if (
            maintenanceConfig.fullWebsite ||
            maintenanceConfig.blockDashboard
          ) {
            window.clearTimeout(startupSafetyTimer);
            setView("landing");
            setAuthReady(true);
            setMaintenanceNoticeOpen(true);
            return;
          }

          const applyAccountStatusResponse = async (response: Response | null) => {
            if (!mounted || !response) return "pending" as const;
            const parsedAccount = await readApiJson<{
              blocked?: boolean;
              permanentlyBlocked?: boolean;
              blockedUntil?: string | null;
              isAdmin?: boolean;
              quotaDegraded?: boolean;
            }>(response);
            if (!mounted) return "pending" as const;
            if (parsedAccount.ok) {
              accountStatusData = parsedAccount.data;
              recentAccountStatusRef.current = {
                uid: user.uid,
                checkedAt: Date.now(),
                data: accountStatusData,
              };
              if (accountStatusData.quotaDegraded) {
                noteQuotaBackoff(30_000);
              }
              if (accountStatusData.isAdmin) {
                await firebaseSignOut(auth);
                setAuthError("This admin account can only access the admin panel.");
                setAuthMode("signin");
                setAuthOpen(true);
                setView("landing");
                return "redirected" as const;
              }
              if (accountStatusData.blocked) {
                setBlockedAccount({
                  permanent: Boolean(accountStatusData.permanentlyBlocked),
                  until: accountStatusData.blockedUntil || null,
                });
                setView("landing");
                return "blocked" as const;
              }
              setBlockedAccount(null);
              return "ok" as const;
            }
            if (parsedAccount.status === 401 || parsedAccount.status === 403) {
              await firebaseSignOut(auth);
              setAuthError(
                sanitizeUiError(
                  parsedAccount.data.error,
                  parsedAccount.status === 401
                    ? "Your session has expired. Please sign in again."
                    : "Your account could not be verified. Please try again.",
                ),
              );
              setAuthMode("signin");
              setAuthOpen(true);
              setView("landing");
              return "redirected" as const;
            }
            if (
              parsedAccount.status === 503 ||
              parsedAccount.data.code === "QUOTA_EXCEEDED" ||
              isQuotaErrorText(parsedAccount.data.error)
            ) {
              noteQuotaBackoff();
            }
            setPaymentError(
              sanitizeUiError(
                parsedAccount.data.error,
                "Workspace database is temporarily busy. Some data may take a moment to sync.",
                true,
              ),
            );
            return "error" as const;
          };

          if (!accountStatusData) {
            const outcome = await applyAccountStatusResponse(accountResponse);
            if (!mounted) return;
            if (outcome === "redirected" || outcome === "blocked") {
              window.clearTimeout(startupSafetyTimer);
              setAuthReady(true);
              return;
            }
            if (outcome === "pending") {
              void accountStatusInFlight.then((lateResponse) => applyAccountStatusResponse(lateResponse));
            }
          } else {
            if (accountStatusData.quotaDegraded) {
              noteQuotaBackoff(30_000);
            }
            if (accountStatusData.isAdmin) {
              window.clearTimeout(startupSafetyTimer);
              await firebaseSignOut(auth);
              setAuthError("This admin account can only access the admin panel.");
              setAuthMode("signin");
              setAuthOpen(true);
              setView("landing");
              setAuthReady(true);
              return;
            }
            if (accountStatusData.blocked) {
              window.clearTimeout(startupSafetyTimer);
              setBlockedAccount({
                permanent: Boolean(accountStatusData.permanentlyBlocked),
                until: accountStatusData.blockedUntil || null,
              });
              setView("landing");
              setAuthReady(true);
              return;
            }
            setBlockedAccount(null);
          }

          window.clearTimeout(startupSafetyTimer);
          setView("dashboard");
          setAuthReady(true);
          triggerWorkspaceHydration(user, name);
        });
      })
      .catch(() => {
        window.clearTimeout(startupSafetyTimer);
        setAuthError("Firebase authentication could not be initialized.");
        setAuthReady(true);
      });
    const savedWhatsAppSettings = window.localStorage.getItem(
      "leadglut-whatsapp-settings",
    );
    if (savedWhatsAppSettings) {
      try {
        const settings = JSON.parse(savedWhatsAppSettings) as {
          template?: string;
        };
        if (settings.template)
          setWhatsappTemplate(removeLegacyAttribution(settings.template));
      } catch {
        window.localStorage.removeItem("leadglut-whatsapp-settings");
      }
    }
    const savedEmailSettings = window.localStorage.getItem(
      "leadglut-email-settings",
    );
    if (savedEmailSettings) {
      try {
        const settings = JSON.parse(savedEmailSettings) as {
          subject?: string;
          body?: string;
        };
        if (settings.subject) setEmailTemplateSubject(settings.subject);
        if (settings.body) setEmailTemplateBody(settings.body);
      } catch {
        window.localStorage.removeItem("leadglut-email-settings");
      }
    }
    const savedSmsSettings = window.localStorage.getItem("leadglut-sms-settings");
    if (savedSmsSettings) {
      try {
        const settings = JSON.parse(savedSmsSettings) as { body?: string };
        if (settings.body) setSmsTemplateBody(settings.body);
      } catch {
        window.localStorage.removeItem("leadglut-sms-settings");
      }
    }
    return () => {
      mounted = false;
      window.clearTimeout(startupSafetyTimer);
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (view === "dashboard" && (maintenance.fullWebsite || maintenance.blockDashboard)) {
      setView("landing");
      setMaintenanceNoticeOpen(true);
    }
  }, [view, maintenance.fullWebsite, maintenance.blockDashboard]);

  useEffect(() => {
    if (view !== "dashboard" || !auth.currentUser) return;
    const checkAccount = async () => {
      if (isQuotaPaused()) return;
      try {
        const user = auth.currentUser;
        if (!user) return;
        const response = await fetchWithTimeout("/api/account/status", {
          headers: { Authorization: `Bearer ${await user.getIdToken()}` },
          cache: "no-store",
        }, 6000);
        if (response.status === 503) {
          noteQuotaBackoff();
          return;
        }
        const parsed = await readApiJson<{
          blocked?: boolean;
          permanentlyBlocked?: boolean;
          blockedUntil?: string | null;
          quotaDegraded?: boolean;
        }>(response);
        if (!parsed.ok) return;
        const status = parsed.data;
        if (status.quotaDegraded) {
          noteQuotaBackoff(30_000);
        }
        if (status.blocked) {
          setBlockedAccount({
            permanent: Boolean(status.permanentlyBlocked),
            until: status.blockedUntil || null,
          });
          setView("landing");
        } else {
          setBlockedAccount(null);
        }
      } catch {
        // A temporary status check failure should not interrupt the dashboard.
      }
    };
    const timer = window.setInterval(() => {
      if (!document.hidden && !isQuotaPaused()) void checkAccount();
    }, 180_000);
    return () => window.clearInterval(timer);
  }, [view]);

  const changeSection = (section: string) => {
    setActiveNav(section);
    window.localStorage.setItem("leadglut-active-nav", section);
    const now = Date.now();
    if (view === "dashboard") {
      if (
        ["Overview", "Find leads", "Saved leads"].includes(section) &&
        (lastLeadsSyncRef.current === 0 || (!isQuotaPaused() && now - lastLeadsSyncRef.current >= 45_000))
      ) {
        void refreshWorkspaceLeads();
      }
      if (
        ["Overview", "Wallet", "Find leads"].includes(section) &&
        (lastWalletSyncRef.current === 0 || section === "Wallet" || (!isQuotaPaused() && now - lastWalletSyncRef.current >= 30_000))
      ) {
        if (lastWalletSyncRef.current === 0 || now - lastWalletSyncRef.current >= 15_000) {
          void refreshWallet();
        }
      }
    }
  };

  const openRechargeWithNotice = (notice: string) => {
    setInsufficientBalanceMessage(notice);
    setPaymentError("");
    changeSection("Wallet");
    setToast(notice);
  };

  const openSettingsIntegrations = (channel?: "whatsapp" | "sms" | "email" | "instagram") => {
    if (channel) setActiveIntegrationPanel(channel);
    setSettingsTab("integrations");
    changeSection("Settings");
  };

  const openSettingsOutreach = (
    subTab: "whatsapp" | "sms" | "email" | "library" | "automation" = "whatsapp",
  ) => {
    setOutreachSubTab(subTab);
    setSettingsTab("outreach");
    changeSection("Settings");
  };

  const openHelp = () => {
    window.location.href = "/contact";
  };

  const focusLeadSearch = () => {
    changeSection("Find leads");
    window.setTimeout(() => {
      document.getElementById("lead-search-input")?.focus();
    }, 0);
  };

  const openProfile = () => {
    setSettingsTab("general");
    changeSection("Settings");
  };

  useEffect(() => {
    if (view !== "dashboard") return;
    let active = true;
    let pollTimer = 0;

    const syncWhatsAppStatus = async () => {
      let nextDelay = 30_000;
      try {
        if (!auth.currentUser) return;
        const data = await fetchWhatsAppStatus({ restore: true });
        if (!active) return;
        const ready = data.state === "ready";
        const recovering =
          data.state === "starting" ||
          data.state === "reconnecting" ||
          data.status === "connecting";
        setWhatsappState(data.state || "disconnected");
        setWhatsappError(data.error || "");
        setWhatsappConnected(ready);
        setWhatsappLinked(Boolean(data.linked ?? data.sessionExists));
        setWhatsappStatusReady(true);
        if (ready) {
          window.localStorage.setItem("leadglut-whatsapp-connected", "true");
        } else if (data.state === "qr" || (!data.linked && !data.sessionExists)) {
          window.localStorage.removeItem("leadglut-whatsapp-connected");
        }
        if (recovering && !ready) {
          nextDelay = 3_500;
        }
      } catch (error) {
        if (active) {
          setWhatsappStatusReady(true);
          setWhatsappError(
            error instanceof Error
              ? error.message
              : "WhatsApp status could not be loaded.",
          );
          nextDelay = 12_000;
        }
      } finally {
        if (active) {
          pollTimer = window.setTimeout(() => {
            if (!document.hidden) {
              void syncWhatsAppStatus();
            } else {
              pollTimer = window.setTimeout(() => void syncWhatsAppStatus(), 5_000);
            }
          }, nextDelay);
        }
      }
    };
    void syncWhatsAppStatus();
    return () => {
      active = false;
      window.clearTimeout(pollTimer);
    };
  }, [view]);

  useEffect(() => {
    if (!popup?.duration) return;
    const timer = window.setTimeout(() => void dismissPopup(), popup.duration * 1000);
    return () => window.clearTimeout(timer);
  }, [popup]);

  useEffect(() => {
    if (view !== "dashboard") return;
    const loadAutomation = async () => {
      const user = auth.currentUser;
      if (!user || isQuotaPaused()) return;
      if (Date.now() - lastAutomationSyncRef.current < 45_000) return;
      lastAutomationSyncRef.current = Date.now();
      try {
        const token = await user.getIdToken();
        const response = await fetchWithTimeout("/api/leads/automation", {
          headers: { Authorization: `Bearer ${token}` },
          cache: "no-store",
        }, 8000);
        if (response.status === 503) {
          noteQuotaBackoff();
          return;
        }
        const parsed = await readApiJson<{
          settings?: AutoLeadSettings;
          dailyFound?: number;
          dailyContacted?: number;
          quotaDegraded?: boolean;
        }>(response);
        if (parsed.ok && parsed.data.settings) {
          const result = parsed.data;
          if (result.quotaDegraded) {
            noteQuotaBackoff(30_000);
          }
          setAutoLeadSettings(result.settings!);
          setAutoLeadDailyFound(Number(result.dailyFound ?? 0));
          const dailyContacted = Number(result.dailyContacted ?? 0);
          setAutoContactDailyCount(dailyContacted);
          autoContactDailyRef.current = {
            day: new Date().toISOString().slice(0, 10),
            count: dailyContacted,
          };
        }
      } catch (error) {
        setAutoLeadError(
          sanitizeUiError(error, "Auto leads settings could not be loaded.", true),
        );
      }
    };
    void loadAutomation();
    const timer = window.setInterval(() => {
      if (!document.hidden && !isQuotaPaused()) void loadAutomation();
    }, 300_000);
    return () => window.clearInterval(timer);
  }, [view]);

  const saveAutoLeadSettings = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setAutoLeadSaving(true);
    setAutoLeadError("");
    try {
      const user = auth.currentUser;
      if (!user) throw new Error("Please sign in again.");
      const token = await user.getIdToken();
      const response = await fetchWithTimeout("/api/leads/automation", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(autoLeadSettings),
      }, 10_000);
      const parsed = await readApiJson<{ settings?: AutoLeadSettings }>(response);
      const result = parsed.data;
      if (!parsed.ok)
        throw new Error(
          result.error || "Auto leads settings could not be saved.",
        );
      if (result.settings) {
        setAutoLeadSettings(result.settings);
        if (!result.settings.enabled) setAutoLeadDailyFound(0);
      }
      setAutoLeadModalOpen(false);
    } catch (error) {
      setAutoLeadError(
        sanitizeUiError(error, "Auto leads settings could not be saved."),
      );
    } finally {
      setAutoLeadSaving(false);
    }
  };

  useEffect(() => {
    if (view !== "dashboard") return;
    let active = true;
    const loadPopup = async () => {
      const user = auth.currentUser;
      if (!user || isQuotaPaused()) return;
      if (Date.now() - lastPopupSyncRef.current < 60_000) return;
      lastPopupSyncRef.current = Date.now();
      try {
        const token = await user.getIdToken();
        const response = await fetchWithTimeout("/api/popup", {
          cache: "no-store",
          headers: { Authorization: `Bearer ${token}` },
        }, 6000);
        const parsed = await readApiJson<{ popup?: Popup | null }>(response);
        if (!parsed.ok) return;
        if (active && parsed.data.popup) setPopup(parsed.data.popup);
      } catch {
        // Popup delivery should not block the dashboard.
      }
    };
    void loadPopup();
    return () => {
      active = false;
    };
  }, [view]);

  const dismissPopup = async () => {
    if (!popup?.id) {
      setPopup(null);
      return;
    }
    const current = popup;
    setPopup(null);
    try {
      const user = auth.currentUser;
      if (user) {
        const token = await user.getIdToken();
        await fetch("/api/popup", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ popupId: current.id }),
        });
      }
    } catch {
      // The popup is already closed locally; it may appear again on a later visit.
    }
  };

  const enablePushNotifications = async () => {
    try {
      await registerPushNotifications();
      setPushMessage("Notifications enabled on this device.");
    } catch (error) {
      setPushMessage(sanitizeUiError(error, "Could not enable notifications."));
    }
    window.setTimeout(() => setPushMessage(""), 3500);
  };

  const openAuth = (mode: "signin" | "signup") => {
    if (
      maintenance.fullWebsite ||
      maintenance.blockLogin ||
      (mode === "signup" && maintenance.blockNewUsers)
    ) {
      setAuthError(maintenance.message);
      setAuthOpen(false);
      setMaintenanceNoticeOpen(true);
      return;
    }
    phonePopupAutoPromptUidRef.current = null;
    pendingVerificationRef.current = false;
    setAuthMode(mode);
    setAuthError("");
    setAuthMessage("");
    setAuthOpen(true);
  };

  const enterApp = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setAuthLoading(true);
    setAuthError("");
    setAuthMessage("");

    try {
      if (
        maintenance.fullWebsite ||
        maintenance.blockLogin ||
        (authMode === "signup" && maintenance.blockNewUsers)
      ) {
        throw new Error(maintenance.message);
      }
      if (authMode === "reset") {
        const result = await sendCustomAuthEmail(authEmail, "reset");
        setAuthMessage(result.message || "If an account exists for that email, a password reset link is on its way. Check your inbox and spam folder.");
        return;
      }

      if (authMode === "verify") {
        const user = auth.currentUser;
        if (!user) {
          setAuthError("Please sign in again to verify your email.");
          setAuthMode("signin");
          return;
        }
        await reload(user);
        if (!user.emailVerified) {
          setAuthError(
            "Your email is not verified yet. Open the link from your inbox, then try again.",
          );
          return;
        }
        pendingVerificationRef.current = false;
        window.location.reload();
        return;
      }

      if (authMode === "signup") {
        if (!canonicalEmail(authEmail)) {
          throw new Error("Enter a valid email address.");
        }
        if (isDisposableEmail(authEmail)) {
          throw new Error("Disposable email addresses are not supported.");
        }
      }
      const credential =
        authMode === "signup"
          ? await createUserWithEmailAndPassword(auth, authEmail.trim().toLowerCase(), authPassword)
          : await signInWithEmailAndPassword(auth, authEmail.trim().toLowerCase(), authPassword);
      const idToken = await credential.user.getIdToken();
      if (!accountStatusPromiseRef.current) {
        accountStatusPromiseRef.current = fetchWithTimeout(
          "/api/account/status",
          {
            headers: { Authorization: `Bearer ${idToken}` },
            cache: "no-store",
          },
          4500,
        ).finally(() => {
          accountStatusPromiseRef.current = null;
        });
      }
      const roleResponse = await accountStatusPromiseRef.current
        .then((res) => res.clone())
        .catch(() => null);
      if (roleResponse) {
        const parsedRole = await readApiJson<{
          blocked?: boolean;
          permanentlyBlocked?: boolean;
          blockedUntil?: string | null;
          isAdmin?: boolean;
          quotaDegraded?: boolean;
        }>(roleResponse);
        if (parsedRole.ok) {
          const roleData = parsedRole.data;
          recentAccountStatusRef.current = {
            uid: credential.user.uid,
            checkedAt: Date.now(),
            data: roleData,
          };
          if (roleData.isAdmin) {
            await firebaseSignOut(auth);
            throw new Error("This admin account can only access the admin panel.");
          }
        } else if (parsedRole.status === 401 || parsedRole.status === 403) {
          await firebaseSignOut(auth);
          throw new Error(
            sanitizeUiError(parsedRole.data.error, "Your account could not be verified. Please try again."),
          );
        } else if (parsedRole.status === 503) {
          noteQuotaBackoff(30_000);
        }
      }
      if (authMode === "signup" && fullName.trim()) {
        await updateProfile(credential.user, { displayName: fullName.trim() });
      }

      if (
        credential.user.providerData.some(
          (provider) => provider.providerId === "password",
        ) &&
        !credential.user.emailVerified
      ) {
        pendingVerificationRef.current = true;
        await sendCustomAuthEmail(credential.user.email ?? authEmail, "verify");
        setAuthMode("verify");
        setAuthMessage(
          `We sent a verification link to ${credential.user.email ?? authEmail}.`,
        );
        setAuthReady(true);
        setView("landing");
        return;
      }

      pendingVerificationRef.current = false;
      phonePopupAutoPromptUidRef.current = null;
      try {
        window.sessionStorage.removeItem(
          `leadglut-phone-popup-skipped:${credential.user.uid}`,
        );
      } catch {
        // Ignore sessionStorage restrictions.
      }
      setUserName(
        credential.user.displayName ||
          credential.user.email?.split("@")[0] ||
          "Akhand",
      );
      setAuthOpen(false);
      setAuthReady(true);
    } catch (error) {
      const code =
        error instanceof Error && "code" in error ? String(error.code) : "";
      const messages: Record<string, string> = {
        "auth/email-already-in-use":
          "This email is already registered. Try signing in.",
        "auth/invalid-credential": "Email or password is incorrect.",
        "auth/invalid-email": "Enter a valid email address.",
        "auth/weak-password": "Use a password with at least 6 characters.",
        "auth/too-many-requests": "Too many attempts. Please try again later.",
        "auth/user-not-found": "No account exists for this email.",
        "auth/operation-not-allowed":
          "This sign-in method is disabled in Firebase Authentication.",
        "auth/popup-closed-by-user": "Google sign-in was cancelled.",
        "auth/popup-blocked": "Your browser blocked the Google sign-in popup.",
        "auth/account-exists-with-different-credential":
          "An account already exists with another sign-in method.",
        "auth/quota-exceeded":
          "Authentication service is temporarily busy. Please try again in a moment.",
      };
      setAuthError(
        code
          ? messages[code] || sanitizeUiError(error, "Authentication failed. Please check your details.")
          : sanitizeUiError(error, "Authentication failed. Please check your details."),
      );
      setAuthReady(true);
      setView("landing");
    } finally {
      setAuthLoading(false);
    }
  };

  const signInWithSocialProvider = async (
    provider: GoogleAuthProvider | FacebookAuthProvider,
    providerName: "Google" | "Facebook",
  ) => {
    if (
      maintenance.fullWebsite ||
      maintenance.blockLogin ||
      (authMode === "signup" && maintenance.blockNewUsers)
    ) {
      setMaintenanceNoticeOpen(true);
      setAuthOpen(false);
      setAuthError(maintenance.message);
      return;
    }
    setAuthLoading(true);
    setAuthError("");
    setAuthMessage("");
    try {
      const credential = await signInWithPopup(auth, provider);
      if (isDisposableEmail(credential.user.email)) {
        await firebaseSignOut(auth);
        throw new Error("Disposable email addresses are not supported.");
      }
      pendingVerificationRef.current = false;
      phonePopupAutoPromptUidRef.current = null;
      try {
        window.sessionStorage.removeItem(
          `leadglut-phone-popup-skipped:${credential.user.uid}`,
        );
      } catch {
        // Ignore sessionStorage restrictions.
      }
      setUserName(
        credential.user.displayName ||
          credential.user.email?.split("@")[0] ||
          "Akhand",
      );
      setAuthOpen(false);
      setAuthReady(true);
    } catch (error) {
      const code =
        error instanceof Error && "code" in error ? String(error.code) : "";
      const messages: Record<string, string> = {
        "auth/popup-closed-by-user": `${providerName} sign-in was cancelled.`,
        "auth/popup-blocked": `Your browser blocked the ${providerName} sign-in popup.`,
        "auth/account-exists-with-different-credential":
          "An account already exists with another sign-in method.",
        "auth/operation-not-allowed": `Enable ${providerName} as a sign-in provider in Firebase Authentication.`,
        "auth/unauthorized-domain":
          "This domain is not enabled for sign-in in Firebase Authentication.",
        "auth/quota-exceeded":
          "Authentication service is temporarily busy. Please try again in a moment.",
      };
      setAuthError(
        code
          ? messages[code] || sanitizeUiError(error, `${providerName} sign-in failed. Please try again.`)
          : sanitizeUiError(error, `${providerName} sign-in failed. Please try again.`),
      );
      setAuthReady(true);
      setView("landing");
    } finally {
      setAuthLoading(false);
    }
  };

  const signInWithGoogle = () =>
    signInWithSocialProvider(new GoogleAuthProvider(), "Google");

  const signInWithFacebook = () => {
    const provider = new FacebookAuthProvider();
    provider.addScope("email");
    return signInWithSocialProvider(provider, "Facebook");
  };

  const resendVerificationEmail = async () => {
    const user = auth.currentUser;
    if (!user) {
      setAuthError("Please sign in again to resend the verification email.");
      setAuthMode("signin");
      return;
    }
    setAuthLoading(true);
    setAuthError("");
    setAuthMessage("");
    try {
      await sendCustomAuthEmail(user.email ?? authEmail, "verify");
      setAuthMessage(
        `A new verification link was sent to ${user.email ?? authEmail}.`,
      );
    } catch (error) {
      const code =
        error instanceof Error && "code" in error ? String(error.code) : "";
      setAuthError(
        code === "auth/too-many-requests"
          ? "Too many emails requested. Please try again later."
          : sanitizeUiError(error, "Could not send the verification email."),
      );
    } finally {
      setAuthLoading(false);
    }
  };

  const requestSignOut = () => {
    setSignOutConfirmOpen(true);
  };

  const signOut = async () => {
    setSignOutConfirmOpen(false);
    pendingVerificationRef.current = false;
    phonePopupAutoPromptUidRef.current = null;
    const currentUid = auth.currentUser?.uid;
    if (currentUid) {
      try {
        window.sessionStorage.removeItem(
          `leadglut-phone-popup-skipped:${currentUid}`,
        );
      } catch {
        // Ignore sessionStorage restrictions.
      }
    }
    setPhonePopupOpen(false);
    await firebaseSignOut(auth);
    setBlockedAccount(null);
    setBusinessName("");
    setBusinessNameInput("");
    window.localStorage.removeItem("leadglut-active-nav");
    setView("landing");
  };

  const connectWhatsApp = () => {
    setWhatsappError("");
    setWhatsappConnecting(true);
    setWhatsappConnectOpen(true);
  };

  const connectInstagram = () => {
    setIntegrationError("");
    setInstagramConnectOpen(true);
  };

  const saveEmailIntegration = async (sendTestEmail = false) => {
    const user = auth.currentUser;
    if (!user || integrationSaving) return;
    setIntegrationSaving(sendTestEmail ? "email_test" : "email");
    setIntegrationError("");
    setSettingsMessage("");
    try {
      const token = await user.getIdToken();
      const response = await fetchWithTimeout("/api/integrations", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          provider: sendTestEmail ? "email_test" : "email",
          fromName: emailIntegration.fromName,
          fromEmail: emailIntegration.fromEmail,
          replyTo: emailIntegration.replyTo || emailIntegration.fromEmail,
          host: emailIntegration.host,
          port: Number(emailIntegration.port),
          secure: Boolean(emailIntegration.secure),
          username: emailIntegration.username || emailIntegration.fromEmail,
          ...(emailPasswordInput ? { password: emailPasswordInput } : {}),
        }),
      }, 15_000);
      const parsed = await readApiJson<{
        message?: string;
        email?: typeof emailIntegration;
      }>(response);
      const result = parsed.data;
      if (!parsed.ok) {
        throw new Error(result.error || "Email integration could not be saved.");
      }
      if (result.email) setEmailIntegration(result.email);
      setEmailPasswordInput("");
      const messageText = result.message || "Email integration saved.";
      setSettingsMessage(messageText);
      showToast(messageText);
    } catch (error) {
      setIntegrationError(
        sanitizeUiError(error, "Email integration could not be saved."),
      );
    } finally {
      setIntegrationSaving(null);
    }
  };

  const disconnectEmailIntegration = async () => {
    const user = auth.currentUser;
    if (!user || integrationSaving) return;
    setIntegrationSaving("email_disconnect");
    setIntegrationError("");
    try {
      const token = await user.getIdToken();
      const response = await fetchWithTimeout("/api/integrations", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ provider: "email_disconnect" }),
      }, 10_000);
      const parsed = await readApiJson<{
        message?: string;
        email?: typeof emailIntegration;
      }>(response);
      const result = parsed.data;
      if (!parsed.ok) {
        throw new Error(result.error || "Email integration could not be removed.");
      }
      if (result.email) setEmailIntegration(result.email);
      setEmailPasswordInput("");
      const messageText = result.message || "Email integration disconnected.";
      setSettingsMessage(messageText);
      showToast(messageText);
    } catch (error) {
      setIntegrationError(
        sanitizeUiError(error, "Email integration could not be removed."),
      );
    } finally {
      setIntegrationSaving(null);
    }
  };

  const disconnectWhatsApp = async () => {
    if (whatsappDisconnecting) return;
    setWhatsappDisconnecting(true);
    setIntegrationError("");
    setSettingsMessage("");
    try {
      await disconnectWhatsAppSession();
      window.localStorage.removeItem("leadglut-whatsapp-connected");
      setWhatsappConnected(false);
      setWhatsappLinked(false);
      setWhatsappState("disconnected");
      setWhatsappError("");
      setWhatsappQr(null);
      setSettingsMessage("WhatsApp session unlinked cleanly.");
      showToast("WhatsApp unlinked.");
    } catch (error) {
      setIntegrationError(
        sanitizeUiError(error, "WhatsApp could not be unlinked."),
      );
    } finally {
      setWhatsappDisconnecting(false);
    }
  };

  const saveInstagramIntegration = async (handleValue?: string) => {
    const user = auth.currentUser;
    if (!user || integrationSaving) return;
    setIntegrationSaving("instagram");
    setIntegrationError("");
    setSettingsMessage("");
    try {
      const token = await user.getIdToken();
      const useCookieAuth = instagramAuthMode === "cookie" && !instagramRequiresTwoFactor;
      const response = await fetchWithTimeout("/api/integrations", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(
          useCookieAuth
            ? {
                provider: "instagram_cookie",
                username: handleValue ?? instagramHandleInput,
                sessionCookie: instagramSessionCookieInput,
              }
            : {
                provider: "instagram_login",
                username: handleValue ?? instagramHandleInput,
                ...(instagramPasswordInput ? { password: instagramPasswordInput } : {}),
                ...(instagramRequiresTwoFactor && instagramTwoFactorCode.trim()
                  ? { twoFactorCode: instagramTwoFactorCode.trim() }
                  : instagramRequiresTwoFactor
                    ? { checkTwoFactorApproval: true }
                    : {}),
              },
        ),
      }, 105_000);
      const parsed = await readApiJson<{
        message?: string;
        requiresTwoFactor?: boolean;
        twoFactorMethod?: "code" | "approval" | string;
        instagram?: typeof instagramIntegration;
      }>(response);
      const result = parsed.data;
      if (parsed.status === 202 && result.requiresTwoFactor) {
        if (result.instagram) setInstagramIntegration(result.instagram);
        setInstagramRequiresTwoFactor(true);
        setInstagramTwoFactorMethod(result.twoFactorMethod === "approval" ? "approval" : "code");
        setIntegrationError("");
        setSettingsMessage(
          result.message || "Enter your 6-digit Instagram 2FA code to complete login.",
        );
        return;
      }
      if (!parsed.ok) {
        if (result.requiresTwoFactor) {
          setInstagramRequiresTwoFactor(true);
          if (result.twoFactorMethod) {
            setInstagramTwoFactorMethod(result.twoFactorMethod === "approval" ? "approval" : "code");
          }
        }
        throw new Error(result.error || "Instagram login could not be completed.");
      }
      if (result.instagram) {
        setInstagramIntegration(result.instagram);
        setInstagramHandleInput(result.instagram.displayHandle || "");
      }
      setInstagramPasswordInput("");
      setInstagramSessionCookieInput("");
      setInstagramTwoFactorCode("");
      setInstagramRequiresTwoFactor(false);
      setInstagramTwoFactorMethod("code");
      setInstagramConnectOpen(false);
      const messageText = result.message || "Instagram logged in and connected.";
      setSettingsMessage(messageText);
      showToast(messageText);
    } catch (error) {
      setIntegrationError(
        sanitizeUiError(error, "Instagram account could not be linked."),
      );
    } finally {
      setIntegrationSaving(null);
    }
  };

  const disconnectInstagramIntegration = async (mode: "unlink" | "reset" = "unlink") => {
    const user = auth.currentUser;
    if (!user || integrationSaving) return;
    setIntegrationSaving(mode === "reset" ? "instagram_reset" : "instagram_disconnect");
    setIntegrationError("");
    setSettingsMessage("");
    try {
      const token = await user.getIdToken();
      const response = await fetchWithTimeout("/api/integrations", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ provider: "instagram_disconnect" }),
      }, 10_000);
      const parsed = await readApiJson<{
        message?: string;
        instagram?: typeof instagramIntegration;
      }>(response);
      const result = parsed.data;
      if (!parsed.ok) {
        throw new Error(result.error || "Instagram session could not be cleared.");
      }
      if (result.instagram) setInstagramIntegration(result.instagram);
      if (mode === "unlink") {
        setInstagramHandleInput("");
      }
      setInstagramPasswordInput("");
      setInstagramSessionCookieInput("");
      setInstagramTwoFactorCode("");
      setInstagramRequiresTwoFactor(false);
      setInstagramTwoFactorMethod("code");
      const messageText =
        mode === "reset"
          ? "Cleared saved Instagram session and 2FA challenge. Enter your credentials and log in again."
          : result.message || "Instagram unlinked.";
      setSettingsMessage(messageText);
      showToast(messageText);
    } catch (error) {
      setIntegrationError(
        sanitizeUiError(error, "Instagram session could not be cleared."),
      );
    } finally {
      setIntegrationSaving(null);
    }
  };

  const resetInstagramSession = () => disconnectInstagramIntegration("reset");

  const saveSmsIntegration = async (sendTestSms = false) => {
    const user = auth.currentUser;
    if (!user || integrationSaving) return;
    setIntegrationSaving(sendTestSms ? "sms_test" : "sms");
    setIntegrationError("");
    setSettingsMessage("");
    try {
      const token = await user.getIdToken();
      const response = await fetchWithTimeout("/api/integrations", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          provider: sendTestSms ? "sms_test" : "sms",
          smsProvider: smsIntegration.provider,
          accountSid: smsIntegration.accountSid,
          fromNumber: smsIntegration.fromNumber,
          senderId: smsIntegration.senderId,
          route: smsIntegration.route,
          templateId: smsIntegration.templateId,
          webhookUrl: smsIntegration.webhookUrl,
          authHeaderName: smsIntegration.authHeaderName,
          apiSecret: smsSecretInput,
          testPhone: smsTestPhoneInput,
        }),
      }, 15_000);
      const parsed = await readApiJson<{
        message?: string;
        sms?: typeof smsIntegration;
      }>(response);
      const result = parsed.data;
      if (!parsed.ok) {
        throw new Error(result.error || "SMS integration could not be saved.");
      }
      if (result.sms) setSmsIntegration(result.sms);
      setSmsSecretInput("");
      const messageText = result.message || "SMS integration saved.";
      setSettingsMessage(messageText);
      showToast(messageText);
    } catch (error) {
      setIntegrationError(
        sanitizeUiError(error, "SMS integration could not be saved."),
      );
    } finally {
      setIntegrationSaving(null);
    }
  };

  const disconnectSmsIntegration = async () => {
    const user = auth.currentUser;
    if (!user || integrationSaving) return;
    setIntegrationSaving("sms_disconnect");
    setIntegrationError("");
    setSettingsMessage("");
    try {
      if (smsIntegration.provider === "google_messages") {
        const result = await disconnectGoogleMessagesSession();
        if (result.sms) {
          setSmsIntegration((current) => ({ ...current, ...result.sms, provider: "google_messages" }));
        } else {
          setSmsIntegration((current) => ({ ...current, configured: false, verified: false, enabled: false }));
        }
        setGoogleMessagesState("disconnected");
        setGoogleMessagesQr(null);
        setGoogleMessagesError("");
        setGoogleMessagesQuota((current) => ({ ...current, linked: false, phoneLabel: null }));
        setSettingsMessage("Google Messages SMS session unlinked.");
        showToast("Google Messages unlinked.");
        return;
      }
      const token = await user.getIdToken();
      const response = await fetchWithTimeout("/api/integrations", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ provider: "sms_disconnect" }),
      }, 10_000);
      const parsed = await readApiJson<{
        message?: string;
        sms?: typeof smsIntegration;
      }>(response);
      const result = parsed.data;
      if (!parsed.ok) {
        throw new Error(result.error || "SMS integration could not be disconnected.");
      }
      if (result.sms) setSmsIntegration((current) => ({ ...current, ...result.sms }));
      setSmsSecretInput("");
      const messageText = result.message || "SMS integration disconnected.";
      setSettingsMessage(messageText);
      showToast(messageText);
    } catch (error) {
      setIntegrationError(
        sanitizeUiError(error, "SMS integration could not be disconnected."),
      );
    } finally {
      setIntegrationSaving(null);
    }
  };

  const persistProfileLocally = (
    uid: string,
    nextName: string,
    nextPhoto: string | null,
    nextBusinessName: string = businessName,
  ) => {
    try {
      window.localStorage.setItem(
        `leadglut-profile:${uid}`,
        JSON.stringify({
          displayName: nextName,
          businessName: nextBusinessName || null,
          photoUrl: nextPhoto,
        }),
      );
    } catch {
      // Ignore storage quota issues cleanly.
    }
  };

  const updateProfilePhoto = async (photoUrl: string | null) => {
    const user = auth.currentUser;
    if (!user || profileSaving) return;
    setProfileSaving(true);
    setProfileError("");
    setSettingsMessage("");
    const previousPhoto = profilePhotoUrl;
    setProfilePhotoUrl(photoUrl);
    persistProfileLocally(user.uid, userName, photoUrl, businessName);
    try {
      const token = await user.getIdToken();
      const response = await fetchWithTimeout("/api/profile", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ photoUrl }),
      }, 10_000);
      const parsed = await readApiJson<{ photoUrl?: string | null }>(response);
      const result = parsed.data;
      if (parsed.status === 503 || result.code === "QUOTA_EXCEEDED") {
        noteQuotaBackoff();
        const messageText = photoUrl
          ? "Profile picture saved on this device."
          : "Profile picture reset to default icon.";
        setSettingsMessage(messageText);
        showToast(messageText);
        return;
      }
      if (!parsed.ok) {
        throw new Error(result.error || "Profile picture could not be saved.");
      }
      const savedPhoto = result.photoUrl ?? photoUrl;
      setProfilePhotoUrl(savedPhoto);
      persistProfileLocally(user.uid, userName, savedPhoto, businessName);
      const messageText = savedPhoto
        ? "Profile picture updated."
        : "Profile picture reset to default icon.";
      setSettingsMessage(messageText);
      showToast(messageText);
    } catch (error) {
      setProfilePhotoUrl(previousPhoto);
      persistProfileLocally(user.uid, userName, previousPhoto, businessName);
      setProfileError(
        sanitizeUiError(error, "Profile picture could not be saved."),
      );
    } finally {
      setProfileSaving(false);
    }
  };

  const handleProfilePhotoUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    try {
      const compressed = await compressProfileImage(file);
      await updateProfilePhoto(compressed);
    } catch (error) {
      setProfileError(
        sanitizeUiError(error, "Could not process selected profile picture."),
      );
    }
  };

  const saveProfileDetails = async (nextBusinessNameOverride?: string | null) => {
    const user = auth.currentUser;
    if (!user || profileSaving) return;
    const trimmedName = profileNameInput.trim();
    if (!trimmedName || trimmedName.length > 80) {
      setProfileError("Enter a valid full name between 1 and 80 characters.");
      return;
    }
    const rawBusiness =
      nextBusinessNameOverride !== undefined ? nextBusinessNameOverride : businessNameInput;
    const trimmedBusiness = typeof rawBusiness === "string" ? rawBusiness.trim() : "";
    if (trimmedBusiness.length > 80) {
      setProfileError("Business name must be 80 characters or fewer.");
      return;
    }
    setProfileSaving(true);
    setProfileError("");
    setSettingsMessage("");
    try {
      await updateProfile(user, { displayName: trimmedName }).catch(() => undefined);
      const token = await user.getIdToken();
      const response = await fetchWithTimeout("/api/profile", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          displayName: trimmedName,
          businessName: trimmedBusiness || null,
        }),
      }, 10_000);
      const parsed = await readApiJson<{ businessName?: string | null }>(response);
      const result = parsed.data;
      if (parsed.status === 503 || result.code === "QUOTA_EXCEEDED") {
        noteQuotaBackoff();
      } else if (!parsed.ok) {
        throw new Error(result.error || "Profile changes could not be saved.");
      }
      setUserName(trimmedName);
      setProfileNameInput(trimmedName);
      setBusinessName(trimmedBusiness);
      setBusinessNameInput(trimmedBusiness);
      persistProfileLocally(user.uid, trimmedName, profilePhotoUrl, trimmedBusiness);
      const successText =
        nextBusinessNameOverride === null
          ? "Business name removed."
          : "Profile details saved.";
      setSettingsMessage(successText);
      showToast(successText);
    } catch (error) {
      setProfileError(
        sanitizeUiError(error, "Profile changes could not be saved."),
      );
    } finally {
      setProfileSaving(false);
    }
  };

  const renderProfileAvatar = (size: number) =>
    profilePhotoUrl ? (
      <img
        className="profile-avatar-image"
        src={profilePhotoUrl}
        alt={`${userName} profile`}
      />
    ) : (
      <ProfileGlyph size={size} />
    );

  const getSelectedChannelTemplate = (channel: OutreachTemplateChannel) => {
    const pickedId = selectedTemplateByChannel[channel];
    if (pickedId) {
      const found = userTemplates.find((tpl) => tpl.id === pickedId && tpl.channel === channel);
      if (found) return found;
    }
    return userTemplates.find((tpl) => tpl.channel === channel && tpl.isDefault) || null;
  };

  const insertPlaceholder = (channel: "whatsapp" | "sms" | "email", tag: string) => {
    if (channel === "whatsapp") {
      setWhatsappTemplate((prev) => `${prev}${prev.endsWith(" ") || !prev ? "" : " "}${tag}`);
    } else if (channel === "sms") {
      setSmsTemplateBody((prev) => `${prev}${prev.endsWith(" ") || !prev ? "" : " "}${tag}`);
    } else {
      setEmailTemplateBody((prev) => `${prev}${prev.endsWith(" ") || !prev ? "" : " "}${tag}`);
    }
  };

  const saveDefaultChannelPitch = (channel: "whatsapp" | "sms" | "email") => {
    if (channel === "whatsapp") {
      const template = removeLegacyAttribution(whatsappTemplate);
      setWhatsappTemplate(template);
      window.localStorage.setItem(
        "leadglut-whatsapp-settings",
        JSON.stringify({ template }),
      );
      setSettingsMessage("WhatsApp template saved.");
      showToast("WhatsApp template saved.");
    } else if (channel === "sms") {
      window.localStorage.setItem(
        "leadglut-sms-settings",
        JSON.stringify({ body: smsTemplateBody }),
      );
      setSettingsMessage("SMS template saved.");
      showToast("SMS template saved.");
    } else {
      window.localStorage.setItem(
        "leadglut-email-settings",
        JSON.stringify({
          subject: emailTemplateSubject,
          body: emailTemplateBody,
        }),
      );
      setSettingsMessage("Email template saved.");
      showToast("Email template saved.");
    }
  };

  const renderEmailForLead = (lead: Lead) => {
    const customTpl = getSelectedChannelTemplate("email");
    const rawSubject = customTpl?.subject?.trim() ? customTpl.subject : emailTemplateSubject;
    const rawBody = customTpl?.body?.trim() ? customTpl.body : emailTemplateBody;
    return {
      subject: renderOutreachTemplate(rawSubject, lead),
      text: renderOutreachTemplate(rawBody, lead),
    };
  };

  const sendEmailToLead = async (lead: Lead) => {
    const user = auth.currentUser;
    if (!user || !lead?.id || emailingLeadIds.includes(lead.id)) return;
    if (!lead.email) {
      showToast("This lead does not have an email address.");
      return;
    }
    if (!emailIntegration.configured) {
      setIntegrationError("Configure your client sender email before sending outreach emails.");
      openSettingsIntegrations("email");
      showToast("Configure your email sender in Settings -> Integrations first.");
      return;
    }
    setEmailingLeadIds((current) => (current.includes(lead.id) ? current : [...current, lead.id]));
    setPaymentError("");
    try {
      const { subject, text } = renderEmailForLead(lead);
      const token = await user.getIdToken();
      const response = await fetchWithTimeout("/api/email/send", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          leadId: lead.id,
          to: lead.email,
          subject,
          text,
        }),
      }, 15_000);
      const parsed = await readApiJson<{
        from?: string;
        emailedAt?: string;
      }>(response);
      const result = parsed.data;
      if (result.code === "EMAIL_INTEGRATION_NOT_CONFIGURED") {
        setIntegrationError(result.error || "Configure your client sender email first.");
        openSettingsIntegrations("email");
        showToast(result.error || "Configure your email sender in Settings -> Integrations.");
        return;
      }
      if (!parsed.ok) {
        throw new Error(result.error || "Outreach email could not be sent.");
      }
      setSavedLeads((current) =>
        current.map((item) =>
          item?.id === lead.id
            ? {
              ...item,
              emailStatus: "sent",
              emailedAt: result.emailedAt || new Date().toISOString(),
              emailSender: result.from || emailIntegration.fromEmail,
            }
            : item,
        ),
      );
      showToast(`Email sent to ${lead.email} from ${result.from || emailIntegration.fromEmail}.`);
    } catch (error) {
      setPaymentError(
        sanitizeUiError(error, "Outreach email could not be sent."),
      );
    } finally {
      setEmailingLeadIds((current) => current.filter((id) => id !== lead.id));
    }
  };

  const sendBatchEmailToSelected = async () => {
    const user = auth.currentUser;
    if (!user || batchSendingChannel) return;
    if (!emailIntegration.configured) {
      setIntegrationError("Configure your client sender email before sending outreach emails.");
      openSettingsIntegrations("email");
      showToast("Configure your email sender in Settings -> Integrations first.");
      return;
    }

    const selectedSet = new Set(selectedSavedLeadIds);
    const eligibleLeads = savedLeads.filter(
      (lead) =>
        Boolean(lead?.id) &&
        selectedSet.has(lead.id) &&
        isLeadEmailBatchEligible(lead) &&
        !emailingLeadIds.includes(lead.id),
    );
    if (!eligibleLeads.length) {
      showToast("Select at least 1 un-emailed lead with an email address.");
      return;
    }

    const batchLeads = eligibleLeads.slice(0, 50);
    const truncated = eligibleLeads.length > batchLeads.length;
    const items = batchLeads.map((lead) => {
      const { subject, text } = renderEmailForLead(lead);
      return {
        leadId: lead.id,
        to: lead.email || "",
        subject,
        text,
      };
    });

    const batchLeadIds = items.map((item) => item.leadId);
    setBatchSendingChannel("email");
    setEmailingLeadIds((current) => Array.from(new Set([...current, ...batchLeadIds])));
    setPaymentError("");
    try {
      const token = await user.getIdToken();
      const response = await fetchWithTimeout(
        "/api/email/send",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ items }),
        },
        60_000,
      );
      const parsed = await readApiJson<{
        sentCount?: number;
        skippedCount?: number;
        failedCount?: number;
        results?: Array<{
          leadId: string;
          ok: boolean;
          from?: string;
          emailedAt?: string;
          error?: string;
          code?: string;
          skipped?: boolean;
        }>;
      }>(response);
      const result = parsed.data;
      const resultsList = Array.isArray(result.results) ? result.results : [];
      const firstCode = result.code || resultsList.find((item) => item.code)?.code;

      if (firstCode === "EMAIL_INTEGRATION_NOT_CONFIGURED" && !(result.sentCount)) {
        setIntegrationError(result.error || "Configure your client sender email first.");
        openSettingsIntegrations("email");
        showToast(result.error || "Configure your email sender in Settings -> Integrations.");
        return;
      }
      if (!parsed.ok && !(result.sentCount)) {
        throw new Error(result.error || "Batch emails could not be sent.");
      }

      const byLeadId = new Map(resultsList.map((entry) => [entry.leadId, entry]));
      setSavedLeads((current) =>
        current.map((item) => {
          const outcome = item?.id ? byLeadId.get(item.id) : undefined;
          if (!outcome || !outcome.ok) return item;
          return {
            ...item,
            emailStatus: "sent",
            emailedAt: outcome.emailedAt || new Date().toISOString(),
            emailSender: outcome.from || emailIntegration.fromEmail,
          };
        }),
      );

      const sentCount = result.sentCount ?? 0;
      const unqueuedCount = (result.skippedCount ?? 0) + (result.failedCount ?? 0);
      const firstIssue = resultsList.find((item) => !item.ok && item.error)?.error;
      if (unqueuedCount > 0 && firstIssue) {
        setPaymentError(firstIssue);
      }
      showToast(
        `${sentCount} email${sentCount === 1 ? "" : "s"} sent${unqueuedCount > 0 ? ` (${unqueuedCount} skipped/failed)` : ""}${truncated ? " · first 50 sent" : ""}.`,
      );
    } catch (error) {
      setPaymentError(sanitizeUiError(error, "Batch emails could not be sent."));
    } finally {
      setEmailingLeadIds((current) => current.filter((id) => !batchLeadIds.includes(id)));
      setBatchSendingChannel(null);
    }
  };

  const sendSmsToLead = async (lead: Lead) => {
    const user = auth.currentUser;
    if (!user || !lead?.id || !lead.phone || sendingSmsLeadIds.includes(lead.id)) return;
    if (!smsIntegration.configured && !googleMessagesQuota.linked) {
      if (smsIntegration.provider === "google_messages") {
        setGoogleMessagesConnectOpen(true);
        showToast("Scan Google Messages QR code to link your phone.");
        return;
      }
      setIntegrationError("Link Google Messages (QR) or configure an SMS gateway in Settings → Integrations before sending SMS.");
      openSettingsIntegrations("sms");
      showToast("Connect SMS integration in Settings -> Integrations first.");
      return;
    }

    const customSmsTpl = getSelectedChannelTemplate("sms");
    const text = renderSmsTemplate(customSmsTpl?.body || smsTemplateBody, lead);
    if (text.length < 2) {
      setPaymentError("SMS message content cannot be empty. Update your SMS template in Settings -> Outreach.");
      setSettingsTab("outreach");
      setOutreachSubTab("sms");
      changeSection("Settings");
      return;
    }

    setSendingSmsLeadIds((current) => (current.includes(lead.id) ? current : [...current, lead.id]));
    setPaymentError("");
    try {
      const token = await user.getIdToken();
      const idempotencyKey = `sms_${lead.id}_${crypto.randomUUID().slice(0, 8)}`.slice(0, 120);
      const response = await fetchWithTimeout("/api/sms/send", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          leadId: lead.id,
          to: lead.phone,
          text,
          idempotencyKey,
        }),
      }, 15_000);
      const parsed = await readApiJson<{
        message?: string;
        queued?: boolean;
        jobId?: string;
        status?: string;
        smsStatus?: string;
        smsSentAt?: string;
        smsProvider?: string;
        usedToday?: number;
        dailyLimit?: number;
        remainingToday?: number;
        to?: string;
      }>(response);
      const result = parsed.data;
      if (result.code === "GOOGLE_MESSAGES_NOT_CONNECTED") {
        setGoogleMessagesConnectOpen(true);
        showToast(result.error || "Link Google Messages QR code to send SMS.");
        return;
      }
      if (result.code === "SMS_NOT_CONFIGURED") {
        setIntegrationError(result.error || "Configure your SMS provider first.");
        openSettingsIntegrations("sms");
        showToast(result.error || "Configure SMS integration in Settings -> Integrations.");
        return;
      }
      if (!parsed.ok) {
        throw new Error(result.error || "SMS could not be sent.");
      }
      if (result.queued && result.jobId) {
        setGoogleMessagesQuota((current) => ({
          ...current,
          linked: true,
          usedToday: result.usedToday ?? current.usedToday,
          dailyLimit: result.dailyLimit ?? 100,
          remainingToday: result.remainingToday ?? current.remainingToday,
          queuedCount: current.queuedCount + 1,
        }));
        setSavedLeads((current) =>
          current.map((item) =>
            item?.id === lead.id
              ? {
                  ...item,
                  smsStatus: result.status || "queued",
                  smsJobId: result.jobId || null,
                  smsInProgress: true,
                  smsProvider: "google_messages",
                  smsError: null,
                }
              : item,
          ),
        );
        showToast(
          result.message ||
            `SMS queued (${result.remainingToday ?? googleMessagesQuota.remainingToday} remaining today).`,
        );
        return;
      }
      setSavedLeads((current) =>
        current.map((item) =>
          item?.id === lead.id
            ? {
              ...item,
              smsStatus: "sent",
              smsSentAt: result.smsSentAt || new Date().toISOString(),
              smsProvider: result.smsProvider || smsIntegration.provider,
              smsError: null,
            }
            : item,
        ),
      );
      showToast(result.message || `SMS sent to ${result.to || lead.phone}.`);
    } catch (error) {
      setPaymentError(sanitizeUiError(error, "SMS could not be sent."));
    } finally {
      setSendingSmsLeadIds((current) => current.filter((id) => id !== lead.id));
    }
  };

  const sendBatchSmsToSelected = async () => {
    const user = auth.currentUser;
    if (!user || batchSendingChannel) return;
    if (!smsIntegration.configured && !googleMessagesQuota.linked) {
      if (smsIntegration.provider === "google_messages") {
        setGoogleMessagesConnectOpen(true);
        showToast("Scan Google Messages QR code to link your phone.");
        return;
      }
      setIntegrationError("Link Google Messages (QR) or configure an SMS gateway in Settings → Integrations before sending SMS.");
      openSettingsIntegrations();
      showToast("Connect SMS integration in Settings -> Integrations first.");
      return;
    }

    const selectedSet = new Set(selectedSavedLeadIds);
    const eligibleLeads = savedLeads.filter(
      (lead) => Boolean(lead?.id) && selectedSet.has(lead.id) && isLeadSmsBatchEligible(lead) && !sendingSmsLeadIds.includes(lead.id),
    );
    if (!eligibleLeads.length) {
      showToast("Select at least 1 unsent lead with a phone number for SMS.");
      return;
    }

    const batchLeads = eligibleLeads.slice(0, 50);
    const truncated = eligibleLeads.length > batchLeads.length;
    const customSmsTpl = getSelectedChannelTemplate("sms");
    const items = batchLeads
      .map((lead) => ({
        leadId: lead.id,
        to: lead.phone || "",
        text: renderSmsTemplate(customSmsTpl?.body || smsTemplateBody, lead),
        idempotencyKey: `sms_${lead.id}_${crypto.randomUUID().slice(0, 8)}`.slice(0, 120),
      }))
      .filter((item) => item.text.length >= 2);

    if (!items.length) {
      setPaymentError("SMS message content cannot be empty. Update your SMS template in Settings -> Outreach.");
      setSettingsTab("outreach");
      setOutreachSubTab("sms");
      changeSection("Settings");
      return;
    }

    const batchLeadIds = items.map((item) => item.leadId);
    setBatchSendingChannel("sms");
    setSendingSmsLeadIds((current) => Array.from(new Set([...current, ...batchLeadIds])));
    setPaymentError("");
    try {
      const token = await user.getIdToken();
      const response = await fetchWithTimeout(
        "/api/sms/send",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ items }),
        },
        45_000,
      );
      const parsed = await readApiJson<{
        queuedCount?: number;
        sentCount?: number;
        skippedCount?: number;
        failedCount?: number;
        usedToday?: number;
        dailyLimit?: number;
        remainingToday?: number;
        results?: Array<{
          leadId: string;
          ok: boolean;
          queued?: boolean;
          jobId?: string | null;
          jobStatus?: string;
          smsProvider?: string;
          smsSentAt?: string;
          error?: string;
          code?: string;
          skipped?: boolean;
        }>;
      }>(response);
      const result = parsed.data;
      const resultsList = Array.isArray(result.results) ? result.results : [];
      const firstCode = result.code || resultsList.find((item) => item.code)?.code;

      if (firstCode === "GOOGLE_MESSAGES_NOT_CONNECTED" && !(result.queuedCount || result.sentCount)) {
        setGoogleMessagesConnectOpen(true);
        showToast(result.error || "Link Google Messages QR code to send SMS.");
        return;
      }
      if (firstCode === "SMS_NOT_CONFIGURED" && !(result.queuedCount || result.sentCount)) {
        setIntegrationError(result.error || "Configure your SMS provider first.");
        openSettingsIntegrations("sms");
        showToast(result.error || "Configure SMS integration in Settings -> Integrations.");
        return;
      }
      if (!parsed.ok && !(result.queuedCount || result.sentCount)) {
        throw new Error(result.error || "Batch SMS could not be queued.");
      }

      const byLeadId = new Map(resultsList.map((entry) => [entry.leadId, entry]));
      setSavedLeads((current) =>
        current.map((item) => {
          const outcome = item?.id ? byLeadId.get(item.id) : undefined;
          if (!outcome) return item;
          if (outcome.ok && outcome.queued) {
            return {
              ...item,
              smsStatus: outcome.jobStatus || "queued",
              smsJobId: outcome.jobId || null,
              smsInProgress: true,
              smsProvider: "google_messages",
              smsError: null,
            };
          }
          if (outcome.ok) {
            return {
              ...item,
              smsStatus: "sent",
              smsSentAt: outcome.smsSentAt || new Date().toISOString(),
              smsProvider: outcome.smsProvider || smsIntegration.provider,
              smsInProgress: false,
              smsError: null,
            };
          }
          if (!outcome.skipped && outcome.error) {
            return { ...item, smsError: outcome.error };
          }
          return item;
        }),
      );

      const queuedCount = result.queuedCount ?? 0;
      const sentCount = result.sentCount ?? 0;
      if (queuedCount > 0) {
        setGoogleMessagesQuota((current) => ({
          ...current,
          linked: true,
          usedToday: result.usedToday ?? current.usedToday,
          dailyLimit: result.dailyLimit ?? current.dailyLimit ?? 100,
          remainingToday: result.remainingToday ?? current.remainingToday,
          queuedCount: current.queuedCount + queuedCount,
        }));
      }
      const unqueuedCount = (result.skippedCount ?? 0) + (result.failedCount ?? 0);
      const firstIssue = resultsList.find((item) => !item.ok && item.error)?.error;
      if (unqueuedCount > 0 && firstIssue) {
        setPaymentError(firstIssue);
      }
      const doneCount = queuedCount + sentCount;
      const verb = queuedCount > 0 ? "queued via Google Messages" : "sent";
      showToast(
        `${doneCount} SMS ${verb}${unqueuedCount > 0 ? ` (${unqueuedCount} skipped/failed)` : ""}${truncated ? " · first 50 queued" : ""}.`,
      );
    } catch (error) {
      setPaymentError(sanitizeUiError(error, "Batch SMS could not be sent."));
    } finally {
      setSendingSmsLeadIds((current) => current.filter((id) => !batchLeadIds.includes(id)));
      setBatchSendingChannel(null);
    }
  };

  const openLeadInstagramProfile = (instagram?: string | null) => {
    if (!instagram) return;
    const profileUrl = /^https?:\/\//i.test(instagram)
      ? instagram
      : `https://www.instagram.com/${instagram.replace(/^@/, "").replace(/\/$/, "")}/`;
    window.open(
      profileUrl,
      "leadglut-instagram-profile",
      "popup=yes,width=480,height=720,resizable=yes,scrollbars=yes",
    );
  };

  const followLeadViaQueue = async (lead: Lead) => {
    if (!lead?.id || !lead.instagram) return;
    if (!instagramIntegration.connected || instagramIntegration.loginVerified === false) {
      setIntegrationError(
        "Enter your Instagram ID and password first to follow leads automatically.",
      );
      setInstagramConnectOpen(true);
      return;
    }
    const user = auth.currentUser;
    if (!user || followingLeadId) return;
    setFollowingLeadId(lead.id);
    setPaymentError("");
    try {
      const token = await user.getIdToken();
      const idempotencyKey = `ig-${lead.id}-${Date.now()}`;
      const response = await fetchWithTimeout("/api/instagram/follow", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          leadId: lead.id,
          idempotencyKey,
        }),
      }, 12_000);
      const parsed = await readApiJson<{
        jobId?: string;
        status?: string;
        usedToday?: number;
        dailyLimit?: number;
      }>(response);
      const result = parsed.data;
      if (!parsed.ok) {
        if (result.code === "INSTAGRAM_NOT_CONNECTED") {
          setInstagramConnectOpen(true);
        }
        throw new Error(result.error || "Instagram follow could not be queued.");
      }
      if (!result.jobId) {
        throw new Error("Instagram follow worker did not return a job ID.");
      }

      setSavedLeads((current) =>
        current.map((savedLead) =>
          savedLead?.id === lead.id
            ? {
                ...savedLead,
                instagramJobId: result.jobId,
                instagramStatus: result.status || "queued",
                instagramInProgress: ACTIVE_FOLLOW_STATUSES.has(
                  result.status || "queued",
                ),
                instagramError: null,
              }
            : savedLead,
        ),
      );
      setInstagramFollowQuota((current) => ({
        ...current,
        usedToday:
          typeof result.usedToday === "number"
            ? result.usedToday
            : current.usedToday,
        dailyLimit:
          typeof result.dailyLimit === "number"
            ? result.dailyLimit
            : current.dailyLimit,
        remainingToday:
          typeof result.usedToday === "number"
            ? Math.max(0, (result.dailyLimit || 30) - result.usedToday)
            : current.remainingToday,
        queuedCount: current.queuedCount + 1,
      }));
      showToast(
        `Follow queued (${result.usedToday ?? instagramFollowQuota.usedToday}/${result.dailyLimit ?? 30} today) · leads follow one-by-one with delay.`,
      );
    } catch (error) {
      setPaymentError(
        sanitizeUiError(error, "Instagram follow could not be queued."),
      );
    } finally {
      setFollowingLeadId(null);
    }
  };

  const closeWhatsAppConnect = () => {
    setWhatsappConnectOpen(false);
    if (!whatsappConnected) setWhatsappConnecting(false);
  };

  useEffect(() => {
    if (!whatsappConnectOpen) return;
    let active = true;
    let startRequested = false;
    setWhatsappError("");
    setWhatsappQr(null);
    setWhatsappState("starting");
    const poll = async () => {
      try {
        const data = await fetchWhatsAppStatus({ start: !startRequested });
        startRequested = true;
        if (!active) return;
        setWhatsappState(data.state || "disconnected");
        setWhatsappQr(data.qrDataUrl || null);
        setWhatsappError(data.error || "");
        if (data.state === "ready") {
          window.localStorage.setItem("leadglut-whatsapp-connected", "true");
          setWhatsappConnected(true);
          setWhatsappConnecting(false);
          setWhatsappConnectOpen(false);
        } else {
          setWhatsappConnected(false);
          setWhatsappConnecting(data.state === "starting");
        }
      } catch (error) {
        if (active) {
          setWhatsappConnecting(false);
          setWhatsappError(
            error instanceof Error
              ? error.message
              : "WhatsApp could not start.",
          );
        }
      }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 2500);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [whatsappConnectOpen]);

  useEffect(() => {
    if (!googleMessagesConnectOpen) return;
    let active = true;
    let startRequested = false;
    let syncedReady = false;
    setGoogleMessagesError("");
    setGoogleMessagesQr(null);
    setGoogleMessagesAuthStep(null);
    setGoogleMessagesAuthPrompt("");
    setGoogleMessagesHasCodeInput(false);
    setGoogleMessagesCodeInput("");
    setGoogleMessagesPasswordInput("");
    setGoogleMessagesState("starting");
    const poll = async () => {
      try {
        const data = await fetchGoogleMessagesStatus({ start: !startRequested });
        startRequested = true;
        if (!active) return;
        setGoogleMessagesState(data.state || "disconnected");
        setGoogleMessagesQr(data.qrDataUrl || null);
        setGoogleMessagesAuthStep(data.authStep || null);
        setGoogleMessagesAuthPrompt(data.authPrompt || "");
        setGoogleMessagesHasCodeInput(Boolean(data.hasCodeInput));
        setGoogleMessagesError(data.error || "");
        setGoogleMessagesQuota((current) => ({
          ...current,
          linked: Boolean(data.linked || data.state === "ready"),
          dailyLimit: data.dailyLimit ?? 100,
          usedToday: data.usedToday ?? current.usedToday,
          remainingToday: data.remainingToday ?? current.remainingToday,
          queuedCount: data.queuedCount ?? current.queuedCount,
          phoneLabel: data.phoneLabel || current.phoneLabel,
        }));
        if (data.state === "ready" && !syncedReady) {
          syncedReady = true;
          const user = auth.currentUser;
          if (user) {
            const token = await user.getIdToken();
            const syncRes = await fetchWithTimeout("/api/integrations", {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${token}`,
              },
              body: JSON.stringify({ provider: "google_messages" }),
            }, 10_000).catch(() => null);
            if (syncRes) {
              const parsedSync = await readApiJson<{ sms?: typeof smsIntegration; message?: string }>(syncRes);
              if (parsedSync.ok && parsedSync.data.sms && active) {
                setSmsIntegration((current) => ({ ...current, ...parsedSync.data.sms }));
              }
            }
          }
          if (active) {
            setGoogleMessagesConnectOpen(false);
            showToast(
              `Google Messages linked! (${data.remainingToday ?? 100} remaining today).`,
            );
          }
        }
      } catch (error) {
        if (active) {
          setGoogleMessagesError(
            sanitizeUiError(error, "Google Messages session could not start."),
          );
        }
      }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 2500);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [googleMessagesConnectOpen]);

  const handleGoogleMessagesAuthSubmit = async (
    event?: FormEvent<HTMLFormElement>,
    overrides?: { reset?: boolean },
  ) => {
    event?.preventDefault();
    if (googleMessagesAuthBusy) return;
    setGoogleMessagesAuthBusy(true);
    setGoogleMessagesError("");
    try {
      const payload = overrides?.reset
        ? { reset: true }
        : googleMessagesAuthStep === "email"
          ? { email: googleMessagesEmailInput.trim() }
          : googleMessagesAuthStep === "password"
            ? { password: googleMessagesPasswordInput }
            : googleMessagesHasCodeInput && googleMessagesCodeInput.trim()
              ? { code: googleMessagesCodeInput.trim() }
              : {};
      const data = await submitGoogleMessagesAuth(payload);
      setGoogleMessagesState(data.state || "disconnected");
      setGoogleMessagesQr(data.qrDataUrl || null);
      setGoogleMessagesAuthStep(data.authStep || null);
      setGoogleMessagesAuthPrompt(data.authPrompt || "");
      setGoogleMessagesHasCodeInput(Boolean(data.hasCodeInput));
      setGoogleMessagesError(data.error || "");
      if (googleMessagesAuthStep === "password") {
        setGoogleMessagesPasswordInput("");
      }
      if (googleMessagesAuthStep === "challenge") {
        setGoogleMessagesCodeInput("");
      }
    } catch (error) {
      setGoogleMessagesError(
        sanitizeUiError(error, "Google Messages sign-in step failed."),
      );
    } finally {
      setGoogleMessagesAuthBusy(false);
    }
  };

  useEffect(() => {
    if (view !== "dashboard" || discoveryJob) return;
    const user = auth.currentUser;
    if (!user || restoredJobUidRef.current === user.uid || isQuotaPaused()) return;
    restoredJobUidRef.current = user.uid;
    let active = true;
    const restoreLatestJob = async () => {
      try {
        const response = await fetchWithTimeout("/api/leads/discover", {
          headers: { Authorization: `Bearer ${await user.getIdToken()}` },
          cache: "no-store",
        }, 8000);
        const parsed = await readApiJson<{ job?: DiscoveryJob | null }>(response);
        const result = parsed.data;
        if (parsed.status === 503 || result.code === "QUOTA_EXCEEDED") {
          noteQuotaBackoff();
          return;
        }
        if (!parsed.ok) {
          throw new Error(result.error || "Latest discovery job could not be loaded.");
        }
        if (active && result.job?.id) {
          setDiscoveryJob(result.job);
          lastDiscoveryProgressRef.current = {
            id: result.job.id,
            found: result.job.found ?? 0,
            saved: result.job.saved ?? 0,
          };
          if (result.job.status === "complete") {
            void refreshWorkspaceLeads();
          }
        }
      } catch (error) {
        if (active) {
          setDiscoveryError(
            sanitizeUiError(error, "Latest discovery job could not be loaded.", true),
          );
        }
      }
    };
    void restoreLatestJob();
    return () => { active = false; };
  }, [view]);

  useEffect(() => {
    if (
      !discoveryJob?.id ||
      !["queued", "running", "retrying"].includes(discoveryJob.status)
    ) return;
    let active = true;
    let timerId: number | undefined;
    let errorCount = 0;
    const scheduleNext = (delayMs: number) => {
      if (!active) return;
      timerId = window.setTimeout(() => void poll(), delayMs);
    };
    const poll = async () => {
      if (!active) return;
      try {
        const user = auth.currentUser;
        if (!user) return;
        const response = await fetchWithTimeout(
          `/api/leads/discover?jobId=${encodeURIComponent(discoveryJob.id)}`,
          {
            headers: { Authorization: `Bearer ${await user.getIdToken()}` },
            cache: "no-store",
          },
          8000,
        );
        const parsed = await readApiJson<{ job?: DiscoveryJob }>(response);
        const result = parsed.data;
        if (!active) return;
        if (parsed.status === 503 || result.code === "QUOTA_EXCEEDED") {
          errorCount += 1;
          noteQuotaBackoff();
          scheduleNext(Math.min(30_000, 10_000 * errorCount));
          return;
        }
        if (!parsed.ok)
          throw new Error(
            result.error || "Discovery status could not be loaded.",
          );
        errorCount = 0;
        if (result.job?.id) {
          setDiscoveryJob(result.job);
          const previous = lastDiscoveryProgressRef.current;
          const progressChanged = !previous
            || previous.id !== result.job.id
            || previous.found !== (result.job.found ?? 0)
            || previous.saved !== (result.job.saved ?? 0);
          lastDiscoveryProgressRef.current = {
            id: result.job.id,
            found: result.job.found ?? 0,
            saved: result.job.saved ?? 0,
          };

          if (["queued", "running", "retrying"].includes(result.job.status)) {
            if (progressChanged && (result.job.saved ?? 0) > 0) {
              void refreshWorkspaceLeads(await user.getIdToken(), true);
            }
            scheduleNext(2500);
            return;
          }

          const token = await user.getIdToken();
          const authHeaders = { Authorization: `Bearer ${token}` };
          const [leadsOutcome, savedOutcome, walletOutcome, automationOutcome] =
            await Promise.allSettled([
              fetchWithTimeout("/api/leads?fresh=1", { headers: authHeaders, cache: "no-store" }, 10_000),
              fetchWithTimeout("/api/leads?saved=1&fresh=1", { headers: authHeaders, cache: "no-store" }, 10_000),
              fetchWithTimeout("/api/wallet/initialize", {
                method: "POST",
                headers: authHeaders,
                cache: "no-store",
              }, 10_000),
              fetchWithTimeout("/api/leads/automation", {
                headers: authHeaders,
                cache: "no-store",
              }, 8000),
            ]);
          if (!active) return;

          if (leadsOutcome.status === "fulfilled") {
            const parsedLeads = await readApiJson<{ leads?: Lead[] }>(leadsOutcome.value);
            if (parsedLeads.ok) {
              setLeads((parsedLeads.data.leads ?? []).filter((lead): lead is Lead => Boolean(lead?.id)));
            }
          }
          if (savedOutcome.status === "fulfilled") {
            const parsedSaved = await readApiJson<{ leads?: Lead[] }>(savedOutcome.value);
            if (parsedSaved.ok) {
              setSavedLeads((parsedSaved.data.leads ?? []).filter((lead): lead is Lead => Boolean(lead?.id)));
            }
          }
          if (result.job.autoSave && (result.job.saved ?? 0) > 0) {
            setToast(`${result.job.saved} lead${result.job.saved === 1 ? "" : "s"} saved directly to Saved leads.`);
          }
          if (walletOutcome.status === "fulfilled") {
            const parsedWallet = await readApiJson<{
              balance?: number;
              firstRechargeBonusClaimed?: boolean;
              history?: typeof walletHistory;
            }>(walletOutcome.value);
            if (parsedWallet.ok) {
              const walletResult = parsedWallet.data;
              setBalance(Number(walletResult.balance ?? 0));
              if (typeof walletResult.firstRechargeBonusClaimed === "boolean") {
                setFirstRechargeBonusClaimed(walletResult.firstRechargeBonusClaimed);
              }
              if (Array.isArray(walletResult.history)) {
                setWalletHistory(walletResult.history.filter((item): item is WalletHistoryItem => Boolean(item)));
              }
            }
          }
          if (automationOutcome.status === "fulfilled") {
            const parsedAutomation = await readApiJson<{
              dailyFound?: number;
              dailyContacted?: number;
            }>(automationOutcome.value);
            if (parsedAutomation.ok) {
              setAutoLeadDailyFound(Number(parsedAutomation.data.dailyFound ?? 0));
              setAutoContactDailyCount(Number(parsedAutomation.data.dailyContacted ?? 0));
            }
          }
        }
      } catch (error) {
        errorCount += 1;
        if (isQuotaErrorText(error)) {
          noteQuotaBackoff();
        }
        if (active)
          setDiscoveryError(
            sanitizeUiError(error, "Discovery status could not be loaded.", true),
          );
        scheduleNext(Math.min(30_000, 4000 * errorCount));
      }
    };
    void poll();
    return () => {
      active = false;
      if (timerId !== undefined) window.clearTimeout(timerId);
    };
  }, [discoveryJob?.id, discoveryJob?.status]);

  useEffect(() => {
    const handleButtonClick = (event: MouseEvent) => {
      const button = (event.target as HTMLElement).closest("button");
      if (!button || button.disabled) return;
      button.classList.remove("button-click-feedback");
      void button.offsetWidth;
      button.classList.add("button-click-feedback");
      window.setTimeout(
        () => button.classList.remove("button-click-feedback"),
        520,
      );
    };
    document.addEventListener("click", handleButtonClick);
    return () => document.removeEventListener("click", handleButtonClick);
  }, []);

  const contactLead = async (
    name: string,
    phone?: string | null,
    leadId?: string,
    location?: string,
  ) => {
    const requestedLeadId = leadId?.trim();
    if (!requestedLeadId || contactingLeadIds.includes(requestedLeadId)) return;
    const savedLead = savedLeads.find((lead) => lead?.id === requestedLeadId);
    if (
      isLeadConnected(savedLead) ||
      ACTIVE_CONTACT_STATUSES.has(savedLead?.contactStatus || "") ||
      Boolean(savedLead?.contactInProgress && savedLead?.contactJobId)
    ) return;
    if (savedLead?.contactStatus === "uncertain") {
      setPaymentError("Check WhatsApp for this message before trying again.");
      return;
    }
    setContactingLeadIds((current) =>
      current.includes(requestedLeadId) ? current : [...current, requestedLeadId],
    );
    setPaymentError("");
    try {
      const number = normalizePhoneToE164(phone) || phone;
      if (!number)
        throw new Error("This lead does not have a WhatsApp number yet.");
      const lead = {
        id: requestedLeadId,
        name,
        phone: number,
        location,
      };
      const customWaTpl = getSelectedChannelTemplate("whatsapp");
      const message = renderWhatsAppTemplate(customWaTpl?.body || whatsappTemplate, lead);
      const user = auth.currentUser;
      if (!user)
        throw new Error("Please sign in again before contacting a lead.");
      const token = await user.getIdToken();
      const response = await fetchWithTimeout("/api/whatsapp/send", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          message,
          leadId: requestedLeadId,
          idempotencyKey: crypto.randomUUID(),
        }),
      }, 15_000);
      const parsed = await readApiJson<{
        jobId?: string;
        status?: string;
        reused?: boolean;
      }>(response);
      const result = parsed.data;
      if (parsed.status === 409) {
        await refreshWorkspaceLeads(token);
      }
      if (parsed.status === 503 || result.code === "QUOTA_EXCEEDED") {
        noteQuotaBackoff();
      }
      if (!parsed.ok)
        throw new Error(result.error || "WhatsApp message could not be queued.");
      if (!result.jobId) throw new Error("WhatsApp worker returned no job ID.");
      setSavedLeads((current) => current.map((savedLead) =>
        savedLead?.id === requestedLeadId
          ? {
            ...savedLead,
            contactJobId: ["failed", "complete"].includes(result.status || "")
              ? null
              : result.jobId,
            contactStatus: result.status === "complete"
              ? "sent"
              : result.status || "queued",
            contactInProgress: ACTIVE_CONTACT_STATUSES.has(result.status || "queued"),
            ...(result.status === "complete" ? { contactedAt: new Date() } : {}),
          }
          : savedLead,
      ));
      if (!result.reused) {
        setAutoContactDailyCount((count) => Math.min(20, count + 1));
        autoContactDailyRef.current.count = Math.min(
          20,
          autoContactDailyRef.current.count + 1,
        );
      }
      showToast(
        result.status === "complete"
          ? "WhatsApp message sent."
          : result.status === "failed"
            ? "The previous WhatsApp message failed. You can try again."
          : "WhatsApp message queued. Its status will update here.",
      );
    } catch (error) {
      setPaymentError(
        sanitizeUiError(error, "WhatsApp message could not be sent."),
      );
    } finally {
      setContactingLeadIds((current) => current.filter((id) => id !== requestedLeadId));
    }
  };

  const sendBatchWhatsAppToSelected = async () => {
    const user = auth.currentUser;
    if (!user || batchSendingChannel) return;
    if (!whatsappConnected) {
      setPaymentError("Connect WhatsApp first to send WhatsApp messages to selected leads.");
      void connectWhatsApp();
      return;
    }

    const selectedSet = new Set(selectedSavedLeadIds);
    const orderedLeads: Lead[] = [];
    const seenIds = new Set<string>();
    for (const lead of savedLeads) {
      if (lead?.id && selectedSet.has(lead.id) && !seenIds.has(lead.id)) {
        seenIds.add(lead.id);
        orderedLeads.push(lead);
      }
    }
    const eligibleLeads = orderedLeads.filter(
      (lead) =>
        isLeadWhatsAppBatchEligible(lead) &&
        !contactingLeadIds.includes(lead.id),
    );
    if (!eligibleLeads.length) {
      showToast("Select at least 1 uncontacted lead with a phone number for WhatsApp.");
      return;
    }

    const batchLeads = selectPriorityWhatsAppLeads(eligibleLeads, 20);
    const prioritizedSubset = eligibleLeads.length > batchLeads.length;
    const customWaTpl = getSelectedChannelTemplate("whatsapp");
    const items = batchLeads
      .map((lead) => {
        const number = normalizePhoneToE164(lead.phone) || lead.phone || "";
        const message = number
          ? renderWhatsAppTemplate(customWaTpl?.body || whatsappTemplate, { ...lead, phone: number })
          : "";
        return {
          leadId: lead.id,
          message,
          idempotencyKey: crypto.randomUUID(),
        };
      })
      .filter((item) => item.message.trim().length > 0);

    if (!items.length) {
      setPaymentError("Selected leads do not have valid WhatsApp phone numbers or message text.");
      return;
    }

    const batchLeadIds = items.map((item) => item.leadId);
    setBatchSendingChannel("whatsapp");
    setContactingLeadIds((current) => Array.from(new Set([...current, ...batchLeadIds])));
    setPaymentError("");
    try {
      const token = await user.getIdToken();
      const response = await fetchWithTimeout(
        "/api/whatsapp/send",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ items }),
        },
        30_000,
      );
      const parsed = await readApiJson<{
        queuedCount?: number;
        reusedCount?: number;
        skippedCount?: number;
        failedCount?: number;
        results?: Array<{
          leadId: string;
          ok: boolean;
          jobId?: string | null;
          jobStatus?: string;
          reused?: boolean;
          error?: string;
          code?: string;
          skipped?: boolean;
        }>;
      }>(response);
      const result = parsed.data;
      if (parsed.status === 409) {
        await refreshWorkspaceLeads(token);
      }
      if (parsed.status === 503 || result.code === "QUOTA_EXCEEDED") {
        noteQuotaBackoff();
      }
      if (!parsed.ok && !(result.queuedCount)) {
        throw new Error(result.error || "Batch WhatsApp messages could not be queued.");
      }

      const resultsList = Array.isArray(result.results) ? result.results : [];
      const byLeadId = new Map(resultsList.map((entry) => [entry.leadId, entry]));
      let newlyQueued = 0;

      setSavedLeads((current) =>
        current.map((savedLead) => {
          const outcome = savedLead?.id ? byLeadId.get(savedLead.id) : undefined;
          if (!outcome || !outcome.ok) return savedLead;
          const jobStatus = outcome.jobStatus || "queued";
          return {
            ...savedLead,
            contactJobId: ["failed", "complete"].includes(jobStatus) ? null : (outcome.jobId || null),
            contactStatus: jobStatus === "complete" ? "sent" : jobStatus,
            contactInProgress: ACTIVE_CONTACT_STATUSES.has(jobStatus),
            ...(jobStatus === "complete" ? { contactedAt: new Date() } : {}),
          };
        }),
      );

      for (const item of resultsList) {
        if (item.ok && !item.reused) newlyQueued += 1;
      }
      if (newlyQueued > 0) {
        setAutoContactDailyCount((count) => Math.min(20, count + newlyQueued));
        autoContactDailyRef.current.count = Math.min(20, autoContactDailyRef.current.count + newlyQueued);
      }

      const queuedCount = result.queuedCount ?? 0;
      const unqueuedCount = (result.skippedCount ?? 0) + (result.failedCount ?? 0);
      const firstIssue = resultsList.find((item) => !item.ok && item.error)?.error;
      if (unqueuedCount > 0 && firstIssue) {
        setPaymentError(firstIssue);
      }
      showToast(
        `${queuedCount} WhatsApp message${queuedCount === 1 ? "" : "s"} queued sequentially${unqueuedCount > 0 ? ` (${unqueuedCount} skipped/failed)` : ""}${prioritizedSubset ? ` · top ${batchLeads.length} priority customers out of ${eligibleLeads.length} selected` : ""}.`,
      );
    } catch (error) {
      setPaymentError(sanitizeUiError(error, "Batch WhatsApp messages could not be queued."));
    } finally {
      setContactingLeadIds((current) => current.filter((id) => !batchLeadIds.includes(id)));
      setBatchSendingChannel(null);
    }
  };

  const copyLeadValue = async (value: string, label: string) => {
    const clean = value.trim();
    if (!clean) return;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(clean);
      } else {
        const helper = document.createElement("textarea");
        helper.value = clean;
        helper.style.position = "fixed";
        helper.style.opacity = "0";
        document.body.appendChild(helper);
        helper.select();
        document.execCommand("copy");
        document.body.removeChild(helper);
      }
      showToast(`${label} copied.`);
    } catch {
      showToast(`Could not copy ${label.toLowerCase()}.`);
    }
  };

  const confirmDeleteSavedLeads = async () => {
    const user = auth.currentUser;
    const idsToDelete = [...new Set((deleteConfirmLeadIds || []).filter(Boolean))];
    if (!user || !idsToDelete.length || deletingLeads) return;

    setDeletingLeads(true);
    setPaymentError("");
    try {
      const token = await user.getIdToken();
      const deletedSet = new Set<string>();
      for (let i = 0; i < idsToDelete.length; i += 200) {
        const chunk = idsToDelete.slice(i, i + 200);
        const response = await fetchWithTimeout(
          "/api/leads",
          {
            method: "DELETE",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({ leadIds: chunk }),
          },
          20_000,
        );
        const parsed = await readApiJson<{
          deletedCount?: number;
          deletedIds?: string[];
        }>(response);
        if (!parsed.ok) {
          throw new Error(parsed.data.error || "Selected leads could not be deleted.");
        }
        for (const deletedId of parsed.data.deletedIds || chunk) {
          deletedSet.add(deletedId);
        }
      }

      if (deletedSet.size > 0) {
        setSavedLeads((current) => current.filter((lead) => !deletedSet.has(lead.id)));
        setSelectedSavedLeadIds((current) => current.filter((id) => !deletedSet.has(id)));
      }
      setDeleteConfirmLeadIds(null);
      showToast(
        `${deletedSet.size} saved lead${deletedSet.size === 1 ? "" : "s"} deleted.`,
      );
    } catch (error) {
      setPaymentError(sanitizeUiError(error, "Selected leads could not be deleted."));
    } finally {
      setDeletingLeads(false);
    }
  };

  const refreshAnalyticsAndAlerts = async (tokenOverride?: string) => {
    const user = auth.currentUser;
    if (!user) return;
    try {
      const token = tokenOverride || (await user.getIdToken());
      const headers = { Authorization: `Bearer ${token}` };
      const [anRes, alRes] = await Promise.allSettled([
        fetchWithTimeout("/api/analytics", { headers, cache: "no-store" }, 10_000),
        fetchWithTimeout("/api/alerts", { headers, cache: "no-store" }, 10_000),
      ]);
      if (anRes.status === "fulfilled") {
        const p = await readApiJson<{ analytics?: OutreachAnalyticsResult }>(anRes.value);
        if (p.ok && p.data.analytics) setOverviewAnalytics(p.data.analytics);
      }
      if (alRes.status === "fulfilled") {
        const p = await readApiJson<{ alerts?: WorkspaceAlertItem[] }>(alRes.value);
        if (p.ok && Array.isArray(p.data.alerts)) setWorkspaceAlerts(p.data.alerts);
      }
    } catch {
      // Optional refresh
    }
  };

  const saveLeadCrmUpdate = async (payload: {
    leadId: string;
    crmStage: CrmStageId;
    crmNotes: string;
    followUpAt: string | null;
    lastCallOutcome?: CallOutcomeId | null;
    logCall?: boolean;
    markReplyRead?: boolean;
  }) => {
    const user = auth.currentUser;
    if (!user || crmSaving) return;
    setCrmSaving(true);
    setPaymentError("");
    try {
      const token = await user.getIdToken();
      const response = await fetchWithTimeout("/api/leads", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(payload),
      }, 15_000);
      const parsed = await readApiJson<{ updatedCount?: number }>(response);
      if (!parsed.ok) {
        throw new Error(parsed.data.error || "Lead CRM details could not be updated.");
      }
      setSavedLeads((current) =>
        current.map((item) =>
          item?.id === payload.leadId
            ? {
                ...item,
                crmStage: payload.crmStage,
                crmNotes: payload.crmNotes,
                followUpAt: payload.followUpAt,
                ...(payload.lastCallOutcome ? { lastCallOutcome: payload.lastCallOutcome, lastCallAt: new Date().toISOString() } : {}),
                ...(payload.logCall ? { callCount: (item.callCount || 0) + 1 } : {}),
                ...(payload.markReplyRead ? { unreadReply: false } : {}),
              }
            : item,
        ),
      );
      setCrmModalLead(null);
      showToast("Lead CRM details saved.");
      void refreshAnalyticsAndAlerts(token);
    } catch (error) {
      setPaymentError(sanitizeUiError(error, "Lead CRM details could not be saved."));
    } finally {
      setCrmSaving(false);
    }
  };

  const quickUpdateLeadsCrm = async (
    leadIds: string[],
    fields: { crmStage?: CrmStageId; lastCallOutcome?: CallOutcomeId; logCall?: boolean; markReplyRead?: boolean },
    successText: string,
  ) => {
    const user = auth.currentUser;
    if (!user || !leadIds.length) return;
    setCrmSaving(true);
    try {
      const token = await user.getIdToken();
      const response = await fetchWithTimeout("/api/leads", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ leadIds, ...fields }),
      }, 15_000);
      const parsed = await readApiJson<{ updatedCount?: number }>(response);
      if (!parsed.ok) {
        throw new Error(parsed.data.error || "CRM update failed.");
      }
      const idSet = new Set(leadIds);
      setSavedLeads((current) =>
        current.map((item) =>
          item?.id && idSet.has(item.id)
            ? {
                ...item,
                ...(fields.crmStage ? { crmStage: fields.crmStage } : {}),
                ...(fields.lastCallOutcome ? { lastCallOutcome: fields.lastCallOutcome, lastCallAt: new Date().toISOString() } : {}),
                ...(fields.logCall ? { callCount: (item.callCount || 0) + 1 } : {}),
                ...(fields.markReplyRead ? { unreadReply: false } : {}),
              }
            : item,
        ),
      );
      showToast(successText);
      void refreshAnalyticsAndAlerts(token);
    } catch (error) {
      setPaymentError(sanitizeUiError(error, "CRM update failed."));
    } finally {
      setCrmSaving(false);
    }
  };

  const exportSavedLeadsCsv = async (onlySelected: boolean) => {
    const user = auth.currentUser;
    if (!user) return;
    try {
      const token = await user.getIdToken();
      const ids = onlySelected && selectedSavedLeadIds.length > 0 ? selectedSavedLeadIds : undefined;
      const response = await fetchWithTimeout(
        "/api/leads/export",
        ids
          ? {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${token}`,
              },
              body: JSON.stringify({ leadIds: ids }),
            }
          : {
              method: "GET",
              headers: { Authorization: `Bearer ${token}` },
            },
        20_000,
      );
      if (!response.ok) {
        const errPayload = await response.json().catch(() => ({}));
        throw new Error((errPayload as { error?: string }).error || "Could not export leads.");
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `leadglut-leads-${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
      showToast(ids ? `Exported ${ids.length} selected leads to CSV.` : "Exported saved leads to CSV.");
    } catch (error) {
      setPaymentError(sanitizeUiError(error, "CSV export failed."));
    }
  };

  const assignSelectedLeadsToMember = async () => {
    const user = auth.currentUser;
    if (!user || !selectedSavedLeadIds.length || teamLoading) return;
    setTeamLoading(true);
    try {
      const token = await user.getIdToken();
      const response = await fetchWithTimeout("/api/team", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          action: "assign",
          leadIds: selectedSavedLeadIds,
          assigneeEmail: assignTargetEmail,
        }),
      }, 15_000);
      const parsed = await readApiJson<{ message?: string }>(response);
      if (!parsed.ok) {
        throw new Error(parsed.data.error || "Could not assign leads.");
      }
      const member = teamMembers.find((m) => m.memberEmail === assignTargetEmail);
      const selectedSet = new Set(selectedSavedLeadIds);
      setSavedLeads((current) =>
        current.map((item) =>
          item?.id && selectedSet.has(item.id)
            ? {
                ...item,
                assignedToUid: member?.memberUid || null,
                assignedToEmail: member?.memberEmail || null,
                assignedToName: member?.name || null,
              }
            : item,
        ),
      );
      showToast(parsed.data.message || "Leads updated.");
    } catch (error) {
      setPaymentError(sanitizeUiError(error, "Could not assign leads."));
    } finally {
      setTeamLoading(false);
    }
  };

  const inviteTeamMember = async (payload: { email: string; name: string; role: "telecaller" | "manager" }) => {
    const user = auth.currentUser;
    if (!user) return;
    setTeamLoading(true);
    setSettingsMessage("");
    try {
      const token = await user.getIdToken();
      const response = await fetchWithTimeout("/api/team", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ action: "invite", ...payload }),
      }, 12_000);
      const parsed = await readApiJson<{ members?: TeamMemberView[]; message?: string }>(response);
      if (!parsed.ok) {
        throw new Error(parsed.data.error || "Could not invite team member.");
      }
      if (Array.isArray(parsed.data.members)) setTeamMembers(parsed.data.members);
      showToast(parsed.data.message || "Team member added.");
    } catch (error) {
      setProfileError(sanitizeUiError(error, "Could not invite team member."));
    } finally {
      setTeamLoading(false);
    }
  };

  const revokeTeamMember = async (id: string) => {
    const user = auth.currentUser;
    if (!user) return;
    setTeamLoading(true);
    try {
      const token = await user.getIdToken();
      const response = await fetchWithTimeout(`/api/team?id=${encodeURIComponent(id)}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      }, 12_000);
      const parsed = await readApiJson<{ members?: TeamMemberView[]; message?: string }>(response);
      if (!parsed.ok) {
        throw new Error(parsed.data.error || "Could not revoke seat.");
      }
      if (Array.isArray(parsed.data.members)) setTeamMembers(parsed.data.members);
      showToast(parsed.data.message || "Team seat revoked.");
    } catch (error) {
      setProfileError(sanitizeUiError(error, "Could not revoke seat."));
    } finally {
      setTeamLoading(false);
    }
  };

  const saveOutreachTemplateItem = async (payload: {
    id?: string;
    name: string;
    categoryTag: string;
    channel: OutreachTemplateChannel;
    subject?: string;
    body: string;
    isDefault?: boolean;
  }) => {
    const user = auth.currentUser;
    if (!user) return;
    setSavingTemplate(true);
    try {
      const token = await user.getIdToken();
      const response = await fetchWithTimeout("/api/templates", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(payload),
      }, 12_000);
      const parsed = await readApiJson<{ templates?: OutreachTemplate[]; message?: string }>(response);
      if (!parsed.ok) {
        throw new Error(parsed.data.error || "Could not save template.");
      }
      if (Array.isArray(parsed.data.templates)) setUserTemplates(parsed.data.templates);
      showToast(parsed.data.message || "Template saved.");
    } catch (error) {
      setIntegrationError(sanitizeUiError(error, "Could not save template."));
    } finally {
      setSavingTemplate(false);
    }
  };

  const deleteOutreachTemplateItem = async (id: string) => {
    const user = auth.currentUser;
    if (!user) return;
    setSavingTemplate(true);
    try {
      const token = await user.getIdToken();
      const response = await fetchWithTimeout(`/api/templates?id=${encodeURIComponent(id)}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      }, 12_000);
      const parsed = await readApiJson<{ templates?: OutreachTemplate[]; message?: string }>(response);
      if (!parsed.ok) {
        throw new Error(parsed.data.error || "Could not delete template.");
      }
      if (Array.isArray(parsed.data.templates)) setUserTemplates(parsed.data.templates);
      showToast(parsed.data.message || "Template deleted.");
    } catch (error) {
      setIntegrationError(sanitizeUiError(error, "Could not delete template."));
    } finally {
      setSavingTemplate(false);
    }
  };

  const saveOutreachAutomationRules = async (nextSettings: OutreachAutomationSettings) => {
    const user = auth.currentUser;
    if (!user) return;
    setSavingAutomation(true);
    try {
      const token = await user.getIdToken();
      const response = await fetchWithTimeout("/api/sequences", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(nextSettings),
      }, 12_000);
      const parsed = await readApiJson<{ settings?: OutreachAutomationSettings; message?: string }>(response);
      if (!parsed.ok) {
        throw new Error(parsed.data.error || "Could not save automation rules.");
      }
      if (parsed.data.settings) setAutomationSettings(parsed.data.settings);
      setSettingsMessage(parsed.data.message || "Automation rules saved.");
      showToast(parsed.data.message || "Automation rules saved.");
    } catch (error) {
      setIntegrationError(sanitizeUiError(error, "Could not save automation rules."));
    } finally {
      setSavingAutomation(false);
    }
  };

  const refreshQueueSummary = async () => {
    const user = auth.currentUser;
    if (!user) return;
    setQueueLoading(true);
    try {
      const token = await user.getIdToken();
      const response = await fetchWithTimeout("/api/outreach/queue", {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      }, 10_000);
      const parsed = await readApiJson<QueueSummaryState>(response);
      if (parsed.ok && typeof parsed.data.whatsappQueued === "number") {
        setQueueSummary(parsed.data as QueueSummaryState);
      }
    } finally {
      setQueueLoading(false);
    }
  };

  const runQueueControlAction = async (action: "pause" | "resume" | "cancel_queued") => {
    const user = auth.currentUser;
    if (!user || queueActing) return;
    setQueueActing(true);
    try {
      const token = await user.getIdToken();
      const response = await fetchWithTimeout("/api/outreach/queue", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ action }),
      }, 15_000);
      const parsed = await readApiJson<QueueSummaryState & { message?: string }>(response);
      if (!parsed.ok) {
        throw new Error(parsed.data.error || "Queue control action failed.");
      }
      if (typeof parsed.data.whatsappQueued === "number") {
        setQueueSummary(parsed.data as QueueSummaryState);
      }
      showToast(parsed.data.message || "Queue updated.");
      if (action === "cancel_queued") {
        void refreshWorkspaceLeads(token, true);
      }
    } catch (error) {
      setPaymentError(sanitizeUiError(error, "Queue control action failed."));
    } finally {
      setQueueActing(false);
    }
  };

  const saveBillingGstinDetails = async (payload: {
    billingCompany: string;
    gstin: string;
    billingAddress: string;
  }) => {
    const user = auth.currentUser;
    if (!user || billingSaving) return;
    setBillingSaving(true);
    setProfileError("");
    try {
      const token = await user.getIdToken();
      const response = await fetchWithTimeout("/api/profile", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(payload),
      }, 10_000);
      const parsed = await readApiJson<{
        billingCompany?: string | null;
        gstin?: string | null;
        billingAddress?: string | null;
      }>(response);
      if (!parsed.ok) {
        throw new Error(parsed.data.error || "Billing details could not be saved.");
      }
      setBillingCompany(parsed.data.billingCompany || "");
      setBillingGstin(parsed.data.gstin || "");
      setBillingAddress(parsed.data.billingAddress || "");
      setSettingsMessage("Billing & GSTIN details saved.");
      showToast("Billing & GSTIN details saved.");
    } catch (error) {
      setProfileError(sanitizeUiError(error, "Billing details could not be saved."));
    } finally {
      setBillingSaving(false);
    }
  };

  const applyReferralCodeHandler = async (code: string) => {
    const user = auth.currentUser;
    if (!user || referralApplying) return;
    setReferralApplying(true);
    setCouponMessage("");
    try {
      const token = await user.getIdToken();
      const response = await fetchWithTimeout("/api/wallet/referral", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ code }),
      }, 12_000);
      const parsed = await readApiJson<{
        message?: string;
        summary?: ReferralSummaryView;
      }>(response);
      if (!parsed.ok) {
        throw new Error(parsed.data.error || "Could not apply referral code.");
      }
      if (parsed.data.summary) setReferralSummary(parsed.data.summary);
      showToast(parsed.data.message || "Referral code applied.");
    } catch (error) {
      setPaymentError(sanitizeUiError(error, "Could not apply referral code."));
    } finally {
      setReferralApplying(false);
    }
  };

  const downloadGstInvoice = async (txId: string) => {
    const user = auth.currentUser;
    if (!user || !txId) return;
    try {
      const token = await user.getIdToken();
      const response = await fetchWithTimeout(
        `/api/wallet/invoice?txId=${encodeURIComponent(txId)}`,
        {
          headers: { Authorization: `Bearer ${token}` },
          cache: "no-store",
        },
        15_000,
      );
      if (!response.ok) {
        const err = await response.json().catch(() => ({}));
        throw new Error((err as { error?: string }).error || "Could not open invoice.");
      }
      const html = await response.text();
      const blob = new Blob([html], { type: "text/html;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const win = window.open(url, "_blank", "noopener,noreferrer");
      if (!win) {
        const link = document.createElement("a");
        link.href = url;
        link.download = `leadglut-invoice-${txId.slice(-8)}.html`;
        document.body.appendChild(link);
        link.click();
        link.remove();
      }
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (error) {
      setPaymentError(sanitizeUiError(error, "Could not open GST invoice."));
    }
  };

  useEffect(() => {
    if (view !== "dashboard") return;
    const pending = savedLeads.filter(
      (lead) =>
        !isLeadConnected(lead) &&
        lead.contactJobId &&
        (ACTIVE_CONTACT_STATUSES.has(lead.contactStatus || "") || lead.contactInProgress === true),
    );
    if (!pending.length) return;

    let active = true;
    let polling = false;
    const poll = async () => {
      if (polling) return;
      polling = true;
      try {
        const user = auth.currentUser;
        if (!user) throw new Error("Sign in again to check WhatsApp message status.");
        const token = await user.getIdToken();
        for (const lead of pending) {
          if (!active || !lead.contactJobId) return;
          try {
            const response = await fetchWithTimeout(
              `/api/whatsapp/send?jobId=${encodeURIComponent(lead.contactJobId)}`,
              {
                headers: { Authorization: `Bearer ${token}` },
                cache: "no-store",
              },
              8000,
            );
            const parsed = await readApiJson<{
              status?: string;
              finishedAt?: string | null;
            }>(response);
            const result = parsed.data;
            if (parsed.status === 404) {
              await refreshWorkspaceLeads(token);
              continue;
            }
            if (!parsed.ok) {
              throw new Error(result.error || "WhatsApp message status could not be loaded.");
            }
            if (result.status === "complete") {
              setSavedLeads((current) => current.map((savedLead) =>
                savedLead?.id === lead.id
                  ? {
                    ...savedLead,
                    contactedAt: result.finishedAt ? new Date(result.finishedAt) : new Date(),
                    contactStatus: "sent",
                    contactInProgress: false,
                  }
                  : savedLead,
              ));
            } else if (result.status === "failed" || result.status === "uncertain") {
              setSavedLeads((current) => current.map((savedLead) =>
                savedLead?.id === lead.id
                  ? {
                    ...savedLead,
                    contactJobId: result.status === "failed" ? null : savedLead.contactJobId,
                    contactStatus: result.status,
                    contactInProgress: false,
                  }
                  : savedLead,
              ));
              if (result.status === "failed") {
                setAutoContactDailyCount((count) => Math.max(0, count - 1));
                autoContactDailyRef.current.count = Math.max(
                  0,
                  autoContactDailyRef.current.count - 1,
                );
              }
              setPaymentError(
                result.error ||
                  (result.status === "uncertain"
                    ? "WhatsApp delivery is uncertain. Check the conversation before retrying."
                    : "WhatsApp message could not be sent."),
              );
            } else if (
              result.status &&
              ACTIVE_CONTACT_STATUSES.has(result.status) &&
              result.status !== lead.contactStatus
            ) {
              setSavedLeads((current) => current.map((savedLead) =>
                savedLead?.id === lead.id
                  ? {
                    ...savedLead,
                    contactStatus: result.status,
                    contactInProgress: true,
                  }
                  : savedLead,
              ));
            }
          } catch (error) {
            if (active) {
              setPaymentError(
                sanitizeUiError(error, "WhatsApp message status could not be loaded."),
              );
            }
          }
        }
      } catch (error) {
        if (active) {
          setPaymentError(
            sanitizeUiError(error, "WhatsApp message status could not be loaded."),
          );
        }
      } finally {
        polling = false;
      }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), pending.length > 5 ? 5000 : 3000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [view, savedLeads]);

  useEffect(() => {
    if (view !== "dashboard") return;
    const pendingSms = savedLeads.filter(
      (lead) =>
        lead?.id &&
        lead.smsJobId &&
        (ACTIVE_CONTACT_STATUSES.has(lead.smsStatus || "") || Boolean(lead.smsInProgress)),
    );
    if (!pendingSms.length) return;
    let active = true;
    let polling = false;
    const poll = async () => {
      const user = auth.currentUser;
      if (!user || polling || !active) return;
      polling = true;
      let refreshSummary = false;
      try {
        const token = await user.getIdToken();
        for (const lead of pendingSms) {
          if (!active || !lead?.id || !lead.smsJobId) break;
          try {
            const res = await fetchWithTimeout(`/api/sms/send?jobId=${encodeURIComponent(lead.smsJobId)}`, {
              headers: { Authorization: `Bearer ${token}` },
              cache: "no-store",
            }, 8000);
            if (!res.ok) continue;
            const parsed = await readApiJson<{
              status?: string;
              error?: string | null;
              finishedAt?: string | null;
            }>(res);
            const result = parsed.data;
            if (!active) return;
            if (result.status === "complete") {
              refreshSummary = true;
              setSavedLeads((current) =>
                current.map((savedLead) =>
                  savedLead?.id === lead.id
                    ? {
                        ...savedLead,
                        smsSentAt: result.finishedAt ? new Date(result.finishedAt) : new Date(),
                        smsStatus: "sent",
                        smsProvider: "google_messages",
                        smsInProgress: false,
                        smsError: null,
                      }
                    : savedLead,
                ),
              );
              showToast(`SMS sent via Google Messages to ${lead.name}.`);
            } else if (result.status === "failed" || result.status === "uncertain") {
              refreshSummary = true;
              setSavedLeads((current) =>
                current.map((savedLead) =>
                  savedLead?.id === lead.id
                    ? {
                        ...savedLead,
                        smsStatus: result.status,
                        smsInProgress: false,
                        smsError: result.error || null,
                      }
                    : savedLead,
                ),
              );
              if (result.error) setPaymentError(result.error);
            } else if (
              (result.status && result.status !== lead.smsStatus) ||
              (typeof result.error === "string" && result.error !== lead.smsError)
            ) {
              setSavedLeads((current) =>
                current.map((savedLead) =>
                  savedLead?.id === lead.id
                    ? {
                        ...savedLead,
                        smsStatus: result.status || savedLead.smsStatus,
                        smsInProgress: true,
                        smsError: result.error || null,
                      }
                    : savedLead,
                ),
              );
            }
          } catch {
            // Keep polling until terminal status.
          }
        }
        if (refreshSummary && active) {
          const summaryRes = await fetchWithTimeout("/api/sms/send?summary=1", {
            headers: { Authorization: `Bearer ${token}` },
            cache: "no-store",
          }, 8000).catch(() => null);
          if (summaryRes) {
            const parsedSum = await readApiJson<typeof googleMessagesQuota>(summaryRes);
            if (parsedSum.ok && parsedSum.data.dailyLimit !== undefined && active) {
              setGoogleMessagesQuota(parsedSum.data as typeof googleMessagesQuota);
            }
          }
        }
      } finally {
        polling = false;
      }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), pendingSms.length > 5 ? 5000 : 3500);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [view, savedLeads]);

  useEffect(() => {
    if (view !== "dashboard") return;
    const pendingFollows = savedLeads.filter(
      (lead) =>
        Boolean(lead?.id) &&
        !isLeadFollowed(lead) &&
        lead.instagramJobId &&
        (ACTIVE_FOLLOW_STATUSES.has(lead.instagramStatus || "") ||
          lead.instagramInProgress === true),
    );
    if (!pendingFollows.length) return;

    let active = true;
    let polling = false;
    const poll = async () => {
      if (polling) return;
      polling = true;
      try {
        const user = auth.currentUser;
        if (!user) return;
        const token = await user.getIdToken();
        let refreshSummary = false;
        for (const lead of pendingFollows) {
          if (!active || !lead?.id || !lead.instagramJobId) return;
          try {
            const response = await fetchWithTimeout(
              `/api/instagram/follow?jobId=${encodeURIComponent(lead.instagramJobId)}`,
              {
                headers: { Authorization: `Bearer ${token}` },
                cache: "no-store",
              },
              8000,
            );
            if (response.status === 404) {
              await refreshWorkspaceLeads(token);
              continue;
            }
            const parsed = await readApiJson<{
              status?: string;
              followState?: string | null;
              finishedAt?: string | null;
            }>(response);
            const result = parsed.data;
            if (!parsed.ok) continue;

            if (result.status === "complete") {
              refreshSummary = true;
              const finalStatus =
                result.followState === "requested" ? "requested" : "followed";
              setSavedLeads((current) =>
                current.map((savedLead) =>
                  savedLead?.id === lead.id
                    ? {
                        ...savedLead,
                        instagramFollowedAt: result.finishedAt
                          ? new Date(result.finishedAt)
                          : new Date(),
                        instagramStatus: finalStatus,
                        instagramInProgress: false,
                        instagramError: null,
                      }
                    : savedLead,
                ),
              );
              showToast(
                finalStatus === "requested"
                  ? `Instagram follow requested for ${lead.name}.`
                  : `Followed ${lead.name} on Instagram.`,
              );
            } else if (result.status === "failed") {
              refreshSummary = true;
              setSavedLeads((current) =>
                current.map((savedLead) =>
                  savedLead?.id === lead.id
                    ? {
                        ...savedLead,
                        instagramJobId: null,
                        instagramStatus: "failed",
                        instagramInProgress: false,
                        instagramError: result.error || null,
                      }
                    : savedLead,
                ),
              );
              if (result.error) {
                setPaymentError(result.error);
              }
            } else if (
              result.status &&
              ACTIVE_FOLLOW_STATUSES.has(result.status) &&
              result.status !== lead.instagramStatus
            ) {
              setSavedLeads((current) =>
                current.map((savedLead) =>
                  savedLead?.id === lead.id
                    ? {
                        ...savedLead,
                        instagramStatus: result.status,
                        instagramInProgress: true,
                      }
                    : savedLead,
                ),
              );
            }
          } catch {
            // Keep polling active until terminal status is observed.
          }
        }
        if (refreshSummary && active) {
          const summaryRes = await fetchWithTimeout("/api/instagram/follow?summary=1", {
            headers: { Authorization: `Bearer ${token}` },
            cache: "no-store",
          }, 8000).catch(() => null);
          if (summaryRes) {
            const parsedSummary = await readApiJson<typeof instagramFollowQuota>(summaryRes);
            if (parsedSummary.ok && parsedSummary.data.dailyLimit !== undefined && active) {
              setInstagramFollowQuota(parsedSummary.data as typeof instagramFollowQuota);
            }
          }
        }
      } finally {
        polling = false;
      }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), pendingFollows.length > 5 ? 5000 : 3500);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [view, savedLeads]);

  useEffect(() => {
    if (
      !autoLeadSettings.enabled ||
      !autoLeadSettings.autoContact ||
      !whatsappConnected ||
      !savedLeads.length
    )
      return;
    const today = new Date().toISOString().slice(0, 10);
    if (autoContactDailyRef.current.day !== today) {
      autoContactDailyRef.current = { day: today, count: 0 };
      setAutoContactDailyCount(0);
    }
    const remaining = savedLeads
      .filter(
        (lead) =>
          Boolean(lead?.id) &&
          lead.phone &&
          !isLeadConnected(lead) &&
          lead.contactStatus !== "uncertain" &&
          lead.contactStatus !== "failed" &&
          lead.contactInProgress !== true &&
          !ACTIVE_CONTACT_STATUSES.has(lead.contactStatus || "") &&
          !lead.contactJobId &&
          !autoContactScheduledRef.current.has(lead.id),
      )
      .slice(0, Math.max(0, 20 - autoContactDailyRef.current.count));
    if (!remaining.length) return;
    let cancelled = false;
    const contactRemaining = async () => {
      for (const lead of remaining) {
        if (cancelled || !lead?.id) return;
        autoContactScheduledRef.current.add(lead.id);
        await contactLead(lead.name, lead.phone, lead.id, lead.location);
        await new Promise((resolve) => window.setTimeout(resolve, 1200));
      }
    };
    void contactRemaining();
    return () => {
      cancelled = true;
    };
  }, [
    autoLeadSettings.enabled,
    autoLeadSettings.autoContact,
    whatsappConnected,
    savedLeads,
    autoContactDailyCount,
  ]);

  const purchaseLead = async (leadId: string) => {
    const user = auth.currentUser;
    if (!user || unlockingLeadId) return;
    setUnlockingLeadId(leadId);
    setPaymentError("");
    try {
      const token = await user.getIdToken();
      const response = await fetchWithTimeout("/api/leads/purchase", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ leadId }),
      }, 12_000);
      const parsed = await readApiJson<{
        purchased?: boolean;
        charged?: boolean;
        balance?: number;
        lead?: Lead;
      }>(response);
      const result = parsed.data;
      if (parsed.status === 402 || result.code === "INSUFFICIENT_FUNDS") {
        openRechargeWithNotice(
          result.error || "Insufficient balance. Add at least ₹1 to your wallet before unlocking this lead.",
        );
        return;
      }
      if (parsed.status === 409) {
        await refreshWorkspaceLeads(token);
      }
      if (parsed.status === 503 || result.code === "QUOTA_EXCEEDED") {
        noteQuotaBackoff();
      }
      if (!parsed.ok)
        throw new Error(result.error || "Lead could not be purchased.");
      if (typeof result.balance === "number") setBalance(result.balance);
      else if (result.charged) setBalance((current) => Math.max(0, current - 1));
      setUnlockedLeadIds((current) =>
        current.includes(leadId) ? current : [...current, leadId],
      );
      setLeads((current) => current.filter((lead) => lead?.id !== leadId));
      if (result.lead?.id)
        setSavedLeads((current) => [
          result.lead!,
          ...current.filter((lead) => lead?.id !== leadId),
        ]);
      void refreshWallet(token);
    } catch (error) {
      setPaymentError(
        sanitizeUiError(error, "Lead could not be purchased."),
      );
    } finally {
      setUnlockingLeadId(null);
    }
  };

  const startDiscovery = async (mode: "manual" | "auto" | "configured") => {
    if (
      (discoveryJob && ["queued", "running", "retrying"].includes(discoveryJob.status)) ||
      discoveryStarting
    ) return;
    if (
      mode === "manual" &&
      (!discoveryCategory.trim() || !discoveryCity.trim())
    ) {
      setDiscoveryError("Enter a business category and city.");
      return;
    }
    setDiscoveryStarting(mode);
    setDiscoveryError("");
    try {
      const targetLimit = mode === "configured"
        ? Math.max(1, Math.min(20, autoLeadSettings.dailyLimit - autoLeadDailyFound))
        : Number.isFinite(discoveryLimit) && discoveryLimit > 0
          ? Math.floor(discoveryLimit)
          : 1;
      const requestSignature = JSON.stringify({
        mode,
        category: discoveryCategory.trim(),
        city: discoveryCity.trim(),
        limit: targetLimit,
        autoSave: true,
      });
      if (discoveryRequestSignatureRef.current !== requestSignature) {
        discoveryRequestSignatureRef.current = requestSignature;
        discoveryIdempotencyRef.current = null;
      }
      discoveryIdempotencyRef.current ||= crypto.randomUUID();
      const user = auth.currentUser;
      if (!user) throw new Error("Please sign in again before finding leads.");
      const token = await user.getIdToken();
      const response = await fetchWithTimeout("/api/leads/discover", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          mode,
          category: discoveryCategory,
          city: discoveryCity,
          limit: targetLimit,
          autoSave: true,
          idempotencyKey: discoveryIdempotencyRef.current,
        }),
      }, 12_000);
      const parsed = await readApiJson<{
        job?: DiscoveryJob;
        balance?: number;
        required?: number;
      }>(response);
      const result = parsed.data;
      if (parsed.status === 503 || result.code === "QUOTA_EXCEEDED") {
        noteQuotaBackoff();
      }
      if (parsed.status === 402 && result.code === "INSUFFICIENT_BALANCE") {
        if (typeof result.balance === "number") setBalance(result.balance);
        const notice = result.error || `Insufficient wallet balance for ${targetLimit} leads (₹1 per lead). Please recharge your wallet.`;
        if (mode === "configured") {
          setDiscoveryError(notice);
        } else {
          setDiscoveryError(notice);
          openRechargeWithNotice(notice);
        }
        return;
      }
      if (!parsed.ok || !result.job)
        throw new Error(result.error || "Lead discovery could not start.");
      if (typeof result.balance === "number") {
        setBalance(result.balance);
      }
      setInsufficientBalanceMessage("");
      discoveryIdempotencyRef.current = null;
      discoveryRequestSignatureRef.current = null;
      setDiscoveryJob(result.job);
      void refreshWallet(token);
    } catch (error) {
      setDiscoveryError(
        sanitizeUiError(
          error,
          "Lead discovery could not start.",
        ),
      );
    } finally {
      setDiscoveryStarting(null);
    }
  };

  useEffect(() => {
    if (view !== "dashboard" || !autoLeadSettings.enabled) return;
    let active = true;
    const runConfiguredDiscovery = async () => {
      if (!active || autoDiscoveryRunningRef.current || isQuotaPaused()) return;
      if (autoLeadDailyFound >= autoLeadSettings.dailyLimit) return;
      autoDiscoveryRunningRef.current = true;
      try {
        await startDiscovery("configured");
      } finally {
        autoDiscoveryRunningRef.current = false;
      }
    };
    void runConfiguredDiscovery();
    const timer = window.setInterval(() => void runConfiguredDiscovery(), 5 * 60 * 1000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [
    view,
    autoLeadSettings.enabled,
    autoLeadSettings.dailyLimit,
    autoLeadDailyFound,
  ]);

  useEffect(() => {
    if (phoneResendCooldown <= 0) return;
    const timer = window.setTimeout(() => {
      setPhoneResendCooldown((seconds) => (seconds > 1 ? seconds - 1 : 0));
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [phoneResendCooldown]);

  useEffect(() => {
    if (phonePopupLoginCooldown <= 0) return;
    const timer = window.setTimeout(() => {
      setPhonePopupLoginCooldown((seconds) => (seconds > 1 ? seconds - 1 : 0));
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [phonePopupLoginCooldown]);

  useEffect(() => {
    if (!authReady || view !== "dashboard" || !walletReady || blockedAccount) {
      return;
    }
    const linkedAuthPhone = normalizePhoneToE164(auth.currentUser?.phoneNumber);
    if (linkedAuthPhone && !phoneVerified) {
      setPhoneVerified(true);
      setPhoneE164(linkedAuthPhone);
      setPhoneInput(linkedAuthPhone);
      setPhonePopupOpen(false);
      return;
    }
    if (phoneVerified) {
      setPhonePopupOpen(false);
      return;
    }
    const uid = auth.currentUser?.uid;
    if (!uid) return;
    if (phonePopupAutoPromptUidRef.current === uid) return;
    phonePopupAutoPromptUidRef.current = uid;
    let skipped = false;
    try {
      skipped =
        window.sessionStorage.getItem(`leadglut-phone-popup-skipped:${uid}`) ===
        "1";
    } catch {
      skipped = false;
    }
    if (!skipped) {
      setPhonePopupTab("verify");
      setPhonePopupLoginMethod("account");
      setPhonePopupLoginError("");
      setPhonePopupLoginMessage("");
      setPhonePopupOpen(true);
    }
  }, [authReady, view, walletReady, phoneVerified, blockedAccount]);

  useEffect(() => {
    clearPhoneRecaptcha();
  }, [phonePopupOpen]);

  useEffect(() => {
    if (phonePopupOpen) return;
    if (activeNav !== "Wallet" || phoneVerified) {
      clearPhoneRecaptcha();
    }
  }, [activeNav, phoneVerified, phonePopupOpen]);

  useEffect(() => {
    return () => clearPhoneRecaptcha();
  }, []);

  if (!authReady) {
    return (
      <main className="auth-loading-screen">
        <div className="preloader-orbit">
          <span className="preloader-core">L</span>
          <i></i>
          <i></i>
          <i></i>
        </div>
        <div className="preloader-brand">LeadGlut</div>
        <p>Preparing your dashboard</p>
        <div className="preloader-progress">
          <span></span>
        </div>
        <small>
          Securing your workspace · Loading wallet · Restoring connections
        </small>
      </main>
    );
  }

  const showToast = (message: string) => {
    setToast(message);
    window.setTimeout(() => setToast(""), 4000);
  };

  const resetPhoneOtpFlow = () => {
    setPhoneOtpSent(false);
    setPhoneOtp("");
    setPhoneOtpSentTo("");
    setPhoneVerificationMessage("");
    setPhoneVerificationError("");
    setPhoneResendCooldown(0);
    phoneConfirmationRef.current = null;
    clearPhoneRecaptcha();
  };

  const dismissPhonePopup = () => {
    const uid = auth.currentUser?.uid;
    if (uid) {
      try {
        window.sessionStorage.setItem(
          `leadglut-phone-popup-skipped:${uid}`,
          "1",
        );
      } catch {
        // Ignore sessionStorage restrictions.
      }
    }
    setPhonePopupOpen(false);
    setPhonePopupLoginError("");
    setPhonePopupLoginMessage("");
    setPhonePopupLoginOtp("");
    setPhonePopupLoginOtpSent(false);
    setPhonePopupLoginOtpSentTo("");
    setPhonePopupLoginCooldown(0);
    phonePopupLoginConfirmRef.current = null;
    clearPhoneRecaptcha();
  };

  const runWithPhoneRecaptcha = async <T,>(
    run: (verifier: RecaptchaVerifier) => Promise<T>,
  ): Promise<T> => {
    const recaptchaContainer = phoneRecaptchaContainerRef.current;
    if (!recaptchaContainer) {
      throw new Error(
        "Verification challenge could not initialize. Reload the page and retry.",
      );
    }

    const challengeFailure = new Promise<never>((_, reject) => {
      phoneRecaptchaRejectRef.current = reject;
    });

    let verifier = phoneVerifierRef.current;
    if (!verifier) {
      recaptchaContainer.innerHTML = "";
      const mountNode = document.createElement("div");
      phoneRecaptchaCounterRef.current += 1;
      mountNode.id = `phone-otp-recaptcha-widget-${phoneRecaptchaCounterRef.current}`;
      recaptchaContainer.appendChild(mountNode);

      verifier = new RecaptchaVerifier(auth, mountNode, {
        size: "invisible",
        "expired-callback": () => {
          phoneRecaptchaRejectRef.current?.(
            new Error("Security check expired. Click Send OTP again."),
          );
        },
        "error-callback": () => {
          phoneRecaptchaRejectRef.current?.(
            new Error("Security check could not load. Please retry Send OTP."),
          );
        },
      });
      phoneVerifierRef.current = verifier;
    }

    let timeoutId = 0;
    const timeoutPromise = new Promise<never>((_, reject) => {
      timeoutId = window.setTimeout(() => {
        reject(
          new Error(
            "Security check took too long. Please click Send OTP again.",
          ),
        );
      }, 60_000);
    });

    try {
      await Promise.race([verifier.render(), challengeFailure, timeoutPromise]);
      return await Promise.race([run(verifier), challengeFailure, timeoutPromise]);
    } finally {
      window.clearTimeout(timeoutId);
      phoneRecaptchaRejectRef.current = null;
    }
  };

  const completeServerPhoneVerification = async (
    user: NonNullable<typeof auth.currentUser>,
  ) => {
    const response = await fetchWithTimeout("/api/auth/phone/verify", {
      method: "POST",
      headers: { Authorization: `Bearer ${await user.getIdToken(true)}` },
    }, 10_000);
    const parsed = await readApiJson<{
      phoneE164?: string;
      phoneVerified?: boolean;
    }>(response);
    const result = parsed.data;
    if (!parsed.ok || result.phoneVerified !== true || !result.phoneE164) {
      throw new Error(result.error || "Phone verification could not be saved.");
    }

    setPhoneVerified(true);
    setPhoneE164(result.phoneE164);
    setPhoneInput(result.phoneE164);
    setPhoneOtp("");
    setPhoneOtpSent(false);
    setPhoneOtpSentTo("");
    setPhoneVerificationMessage("");
    setPhoneVerificationError("");
    setPhoneResendCooldown(0);
    setPhonePopupOpen(false);
    phoneConfirmationRef.current = null;
    clearPhoneRecaptcha();
    showToast("Phone verified. Your first ₹100+ recharge can qualify for the ₹10 bonus.");
  };

  const loginFromPhonePopupWithEmail = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (phonePopupLoginLoading) return;
    setPhonePopupLoginLoading(true);
    setPhonePopupLoginError("");
    setPhonePopupLoginMessage("");
    try {
      const email = phonePopupEmail.trim().toLowerCase();
      if (!canonicalEmail(email)) {
        throw new Error("Enter a valid email address.");
      }
      const credential = await signInWithEmailAndPassword(
        auth,
        email,
        phonePopupPassword,
      );
      if (
        credential.user.providerData.some(
          (provider) => provider.providerId === "password",
        ) &&
        !credential.user.emailVerified
      ) {
        pendingVerificationRef.current = true;
        await sendCustomAuthEmail(credential.user.email ?? email, "verify");
        setPhonePopupOpen(false);
        setAuthMode("verify");
        setAuthMessage(
          `We sent a verification link to ${credential.user.email ?? email}.`,
        );
        setAuthOpen(true);
        setView("landing");
        return;
      }
      phonePopupAutoPromptUidRef.current = null;
      try {
        window.sessionStorage.removeItem(
          `leadglut-phone-popup-skipped:${credential.user.uid}`,
        );
      } catch {
        // Ignore sessionStorage restrictions.
      }
      setPhonePopupPassword("");
      setPhonePopupOpen(false);
      showToast("Signed in to your account.");
    } catch (error) {
      const code =
        error instanceof Error && "code" in error ? String(error.code) : "";
      const messages: Record<string, string> = {
        "auth/invalid-credential": "Email or password is incorrect.",
        "auth/invalid-email": "Enter a valid email address.",
        "auth/too-many-requests": "Too many attempts. Please try again later.",
        "auth/user-not-found": "No account exists for this email.",
      };
      setPhonePopupLoginError(
        code
          ? messages[code] || "Sign in failed. Please check your details."
          : sanitizeUiError(error, "Sign in failed. Please check your details."),
      );
    } finally {
      setPhonePopupLoginLoading(false);
    }
  };

  const loginFromPhonePopupWithSocial = async (
    provider: GoogleAuthProvider | FacebookAuthProvider,
    providerName: "Google" | "Facebook",
  ) => {
    if (phonePopupLoginLoading) return;
    setPhonePopupLoginLoading(true);
    setPhonePopupLoginError("");
    setPhonePopupLoginMessage("");
    try {
      const credential = await signInWithPopup(auth, provider);
      if (isDisposableEmail(credential.user.email)) {
        await firebaseSignOut(auth);
        throw new Error("Disposable email addresses are not supported.");
      }
      phonePopupAutoPromptUidRef.current = null;
      try {
        window.sessionStorage.removeItem(
          `leadglut-phone-popup-skipped:${credential.user.uid}`,
        );
      } catch {
        // Ignore sessionStorage restrictions.
      }
      setPhonePopupOpen(false);
      showToast(`Signed in with ${providerName}.`);
    } catch (error) {
      setPhonePopupLoginError(
        sanitizeUiError(error, `${providerName} sign-in failed. Please try again.`),
      );
    } finally {
      setPhonePopupLoginLoading(false);
    }
  };

  const sendPopupLoginPhoneOtp = async (event?: FormEvent<HTMLFormElement>) => {
    event?.preventDefault();
    if (phonePopupLoginLoading) return;
    setPhonePopupLoginLoading(true);
    setPhonePopupLoginError("");
    setPhonePopupLoginMessage("");
    try {
      const targetPhoneE164 = normalizePhoneToE164(phonePopupLoginPhone);
      if (!targetPhoneE164) {
        throw new Error("Enter a valid 10-digit Indian mobile number.");
      }
      setPhonePopupLoginPhone(formatPhoneForDisplay(targetPhoneE164));
      const confirmation = await runWithPhoneRecaptcha((verifier) =>
        signInWithPhoneNumber(auth, targetPhoneE164, verifier),
      );
      phonePopupLoginConfirmRef.current = confirmation;
      setPhonePopupLoginOtp("");
      setPhonePopupLoginOtpSent(true);
      setPhonePopupLoginOtpSentTo(targetPhoneE164);
      setPhonePopupLoginCooldown(30);
      setPhonePopupLoginMessage(
        `6-digit OTP sent via SMS to ${formatPhoneForDisplay(targetPhoneE164)}.`,
      );
    } catch (error) {
      clearPhoneRecaptcha();
      setPhonePopupLoginError(
        formatPhoneAuthError(error, "Could not send login OTP."),
      );
    } finally {
      setPhonePopupLoginLoading(false);
    }
  };

  const verifyPopupLoginPhoneOtp = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (phonePopupLoginLoading) return;
    setPhonePopupLoginLoading(true);
    setPhonePopupLoginError("");
    try {
      const confirmation = phonePopupLoginConfirmRef.current;
      if (!confirmation) throw new Error("Request a login OTP first.");
      const otpCode = normalizeOtpCode(phonePopupLoginOtp);
      if (!isValidOtpCode(otpCode)) {
        throw new Error("Enter the 6-digit verification code.");
      }
      const credential = await confirmation.confirm(otpCode);
      const info = getAdditionalUserInfo(credential);
      if (!canonicalEmail(credential.user.email)) {
        if (info?.isNewUser) {
          await credential.user.delete().catch(() => undefined);
        } else {
          await firebaseSignOut(auth);
        }
        setAuthMode("signin");
        setAuthError(
          "No registered LeadGlut email account is linked to that mobile number yet. Sign in with Email, Google, or Facebook, then verify your phone.",
        );
        setAuthOpen(true);
        setView("landing");
        setPhonePopupOpen(false);
        return;
      }

      phonePopupAutoPromptUidRef.current = null;
      try {
        window.sessionStorage.removeItem(
          `leadglut-phone-popup-skipped:${credential.user.uid}`,
        );
      } catch {
        // Ignore sessionStorage restrictions.
      }
      setPhonePopupLoginOtp("");
      setPhonePopupLoginOtpSent(false);
      setPhonePopupLoginOtpSentTo("");
      phonePopupLoginConfirmRef.current = null;
      clearPhoneRecaptcha();
      setPhonePopupOpen(false);
      showToast("Signed in with your verified mobile number.");
    } catch (error) {
      setPhonePopupLoginError(
        formatPhoneAuthError(error, "Mobile login OTP verification failed."),
      );
    } finally {
      setPhonePopupLoginLoading(false);
    }
  };

  const sendPhoneOtp = async (event?: FormEvent<HTMLFormElement>) => {
    event?.preventDefault();
    if (phoneVerificationLoading) return;
    setPhoneVerificationLoading(true);
    setPhoneVerificationError("");
    setPhoneVerificationMessage("");
    try {
      const user = auth.currentUser;
      if (!user) throw new Error("Please sign in again before verifying your phone.");
      await reload(user).catch(() => undefined);
      const normalizedPhone = normalizePhoneToE164(phoneInput);
      if (!normalizedPhone) throw new Error("Enter a valid 10-digit Indian mobile number.");
      setPhoneInput(formatPhoneForDisplay(normalizedPhone));

      const token = await user.getIdToken();
      const rateResponse = await fetchWithTimeout("/api/auth/phone/otp", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ phoneNumber: normalizedPhone }),
      }, 10_000);
      const parsedRate = await readApiJson<{
        phoneE164?: string;
        linkedPhoneE164?: string;
        alreadyLinked?: boolean;
      }>(rateResponse);
      const rateResult = parsedRate.data;
      if (rateResult.code === "PHONE_ALREADY_BOUND" && rateResult.linkedPhoneE164) {
        setPhoneVerified(true);
        setPhoneE164(rateResult.linkedPhoneE164);
        setPhoneInput(rateResult.linkedPhoneE164);
        setPhonePopupOpen(false);
        showToast(`Linked with ${formatPhoneForDisplay(rateResult.linkedPhoneE164)}.`);
      }
      if (!parsedRate.ok || !rateResult.phoneE164) {
        throw new Error(rateResult.error || "Phone verification could not start.");
      }
      const targetPhoneE164 = rateResult.phoneE164;

      if (
        rateResult.alreadyLinked ||
        normalizePhoneToE164(user.phoneNumber) === targetPhoneE164
      ) {
        await completeServerPhoneVerification(user);
        return;
      }

      const sendViaPhoneProvider = async () => {
        const provider = new PhoneAuthProvider(auth);
        const verificationId = await runWithPhoneRecaptcha((verifier) =>
          provider.verifyPhoneNumber(targetPhoneE164, verifier),
        );
        phoneConfirmationRef.current = {
          confirm: (code: string) =>
            updatePhoneNumber(user, PhoneAuthProvider.credential(verificationId, code)),
        };
      };

      const hasLinkedPhone = user.providerData.some(
        (provider) => provider?.providerId === PhoneAuthProvider.PROVIDER_ID,
      );
      if (hasLinkedPhone) {
        await sendViaPhoneProvider();
      } else {
        try {
          phoneConfirmationRef.current = await runWithPhoneRecaptcha((verifier) =>
            linkWithPhoneNumber(user, targetPhoneE164, verifier),
          );
        } catch (linkError) {
          if (extractFirebaseAuthCode(linkError) === "auth/provider-already-linked") {
            clearPhoneRecaptcha();
            await reload(user).catch(() => undefined);
            await sendViaPhoneProvider();
          } else {
            throw linkError;
          }
        }
      }

      setPhoneOtp("");
      setPhoneOtpSent(true);
      setPhoneOtpSentTo(targetPhoneE164);
      setPhoneResendCooldown(30);
      setPhoneVerificationMessage(
        `6-digit OTP sent via SMS to ${formatPhoneForDisplay(targetPhoneE164)}.`,
      );
    } catch (error) {
      clearPhoneRecaptcha();
      setPhoneVerificationError(
        formatPhoneAuthError(error, "Phone verification could not start."),
      );
    } finally {
      setPhoneVerificationLoading(false);
    }
  };

  const verifyPhoneOtp = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (phoneVerificationLoading) return;
    setPhoneVerificationLoading(true);
    setPhoneVerificationError("");
    try {
      const confirmation = phoneConfirmationRef.current;
      if (!confirmation) throw new Error("Request a verification code first.");
      const otpCode = normalizeOtpCode(phoneOtp);
      if (!isValidOtpCode(otpCode)) {
        throw new Error("Enter the 6-digit verification code.");
      }
      await confirmation.confirm(otpCode);
      const user = auth.currentUser;
      if (!user) throw new Error("Please sign in again before verifying your phone.");
      await completeServerPhoneVerification(user);
    } catch (error) {
      setPhoneVerificationError(
        formatPhoneAuthError(error, "Phone verification could not be completed."),
      );
    } finally {
      setPhoneVerificationLoading(false);
    }
  };

  const startTopUp = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!phoneVerified) {
      setPaymentError("Verify your +91 phone number from the Wallet page before recharging.");
      setActiveNav("Wallet");
      return;
    }
    if (!Number.isInteger(topUpAmount) || topUpAmount < 100 || topUpAmount > 10000) {
      setPaymentError("Recharge must be between ₹100 and ₹10,000.");
      return;
    }
    setPaymentLoading(true);
    setPaymentError("");
    try {
      const user = auth.currentUser;
      if (!user) throw new Error("Please sign in again before adding money.");
      const token = await user.getIdToken();
      const orderResponse = await fetchWithTimeout("/api/razorpay/order", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          amount: topUpAmount,
          couponCode: couponApplied ? couponCode : "",
        }),
      }, 12_000);
      const parsedOrder = await readApiJson<{
        orderId?: string;
        amount?: number;
        currency?: string;
        keyId?: string;
        payableAmount?: number;
      }>(orderResponse);
      const order = parsedOrder.data;
      if (
        !parsedOrder.ok ||
        !order.orderId ||
        !order.keyId ||
        !order.amount ||
        !order.currency
      ) {
        throw new Error(order.error || "Could not start payment.");
      }
      if (!window.Razorpay)
        throw new Error("Payment checkout is still loading. Please try again.");
      const checkout = new window.Razorpay({
        key: order.keyId,
        amount: order.amount,
        currency: order.currency,
        name: "LeadGlut",
        description: `Wallet top-up of ₹${topUpAmount}${couponApplied ? " (coupon applied)" : ""}`,
        order_id: order.orderId,
        theme: { color: "#17211d" },
        handler: async (response) => {
          const verification = await fetchWithTimeout("/api/razorpay/verify", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify(response),
          }, 15_000);
          const parsedVerify = await readApiJson<{
            balance?: number;
            firstRechargeBonusGranted?: boolean;
          }>(verification);
          const result = parsedVerify.data;
          if (!parsedVerify.ok || result.balance === undefined) {
            setPaymentError(
              sanitizeUiError(result.error, "Payment verification failed."),
            );
            return;
          }
          setBalance(result.balance);
          setInsufficientBalanceMessage("");
          if (result.firstRechargeBonusGranted) {
            setFirstRechargeBonusClaimed(true);
            showToast("₹10 first-recharge bonus added to your wallet.");
          }
          void refreshWallet(token);
        },
      });
      checkout.open();
    } catch (error) {
      setPaymentError(
        sanitizeUiError(error, "Payment could not be started."),
      );
    } finally {
      setPaymentLoading(false);
    }
  };

  const redeemCoupon = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setCouponLoading(true);
    setCouponMessage("");
    try {
      const user = auth.currentUser;
      if (!user)
        throw new Error("Please sign in again before applying a coupon.");
      const token = await user.getIdToken();
      const response = await fetchWithTimeout("/api/wallet/coupon", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer " + token,
        },
        body: JSON.stringify({ code: couponCode }),
      }, 10_000);
      const parsedCoupon = await readApiJson<{
        discountPercent?: number;
        creditAmount?: number;
        balance?: number;
        redeemed?: boolean;
        transaction?: {
          type: string;
          amount: number;
          createdAt?: { seconds?: number };
        };
        message?: string;
      }>(response);
      const result = parsedCoupon.data;
      if (!parsedCoupon.ok && parsedCoupon.status !== 409)
        throw new Error(result.error || "Coupon could not be applied.");
      if (result.balance !== undefined) setBalance(result.balance);
      if (result.redeemed) {
        setCouponApplied(false);
        setCouponCode("");
        setWalletHistory((history) =>
          result.transaction
            ? [result.transaction, ...history].slice(0, 50)
            : history,
        );
        void refreshWallet(token);
        setCouponMessage(result.message || "Coupon redeemed.");
        return;
      }
      setCouponApplied(
        (result.discountPercent ?? 0) > 0 || (result.creditAmount ?? 0) > 0,
      );
      setCouponMessage(result.message || "Coupon applied.");
    } catch (error) {
      setCouponMessage(
        sanitizeUiError(error, "Coupon could not be redeemed."),
      );
    } finally {
      setCouponLoading(false);
    }
  };

  const availableLeads = leads.filter(
    (lead) => Boolean(lead?.id) && !unlockedLeadIds.includes(lead.id),
  );
  const categories = [
    ...new Set(availableLeads.map((lead) => normalizeLeadCategoryLabel(lead)).filter(Boolean)),
  ].sort((a, b) => a.localeCompare(b));
  const locations = [
    ...new Set(availableLeads.map((lead) => lead.location).filter(Boolean)),
  ] as string[];
  const normalizedSearch = leadSearch.trim().toLowerCase();
  const filteredLeads = availableLeads.filter((lead) => {
    const searchable = [
      lead.name,
      lead.work,
      lead.location,
      lead.website,
      lead.email,
      lead.instagram,
      lead.category,
      lead.status,
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    return (
      (!normalizedSearch || searchable.includes(normalizedSearch)) &&
      (leadCategory === "All industries" || normalizeLeadCategoryLabel(lead) === leadCategory) &&
      (leadLocation === "All locations" || lead.location === leadLocation)
    );
  });

  const savedCategoryCounts = new Map<string, number>();
  for (const lead of savedLeads) {
    const cat = normalizeLeadCategoryLabel(lead);
    if (!cat) continue;
    savedCategoryCounts.set(cat, (savedCategoryCounts.get(cat) || 0) + 1);
  }
  const savedCategoryOptions = Array.from(savedCategoryCounts.entries())
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  const quickSavedCategoryOptions = savedCategoryOptions.slice(0, 7);
  if (
    savedLeadCategory !== "all" &&
    savedCategoryCounts.has(savedLeadCategory) &&
    !quickSavedCategoryOptions.some((item) => item.label === savedLeadCategory)
  ) {
    quickSavedCategoryOptions.push({
      label: savedLeadCategory,
      count: savedCategoryCounts.get(savedLeadCategory) || 0,
    });
  }

  const filteredSavedLeads = savedLeads.filter((lead) => {
    const query = savedLeadSearch.trim().toLowerCase();
    if (query) {
      const haystack = [
        lead.name,
        lead.work,
        lead.location,
        lead.phone,
        lead.email,
        lead.instagram,
        lead.category,
        lead.crmNotes,
        lead.lastReplyText,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      if (!haystack.includes(query)) return false;
    }
    if (savedLeadCategory !== "all" && normalizeLeadCategoryLabel(lead) !== savedLeadCategory) {
      return false;
    }
    if (savedLeadStageFilter !== "all") {
      const currentStage = lead.crmStage || (lead.whatsappReplied ? "replied" : (isLeadConnected(lead) || isLeadSmsSent(lead) || isLeadEmailSent(lead) ? "contacted" : "new"));
      if (currentStage !== savedLeadStageFilter) return false;
    }
    if (savedLeadFilter === "whatsapp_sent") return isLeadConnected(lead);
    if (savedLeadFilter === "ig_active") {
      return (
        isLeadFollowed(lead) ||
        ACTIVE_FOLLOW_STATUSES.has(lead.instagramStatus || "") ||
        Boolean(lead.instagramInProgress && lead.instagramJobId)
      );
    }
    if (savedLeadFilter === "ready") {
      return !isLeadConnected(lead) || (Boolean(lead.instagram) && !isLeadFollowed(lead));
    }
    if (savedLeadFilter === "replied") {
      return Boolean(lead.whatsappReplied || lead.crmStage === "replied");
    }
    if (savedLeadFilter === "followup") {
      const due = isFollowUpDue(lead.followUpAt);
      return due === "overdue" || due === "today" || lead.crmStage === "followup";
    }
    if (savedLeadFilter === "no_website") {
      const audit = auditLeadWebsite(lead.website, lead.instagram);
      return audit.tag === "no_website" || audit.tag === "social_only";
    }
    return true;
  });

  const savedTotalPages = savedPageSize > 0
    ? Math.max(1, Math.ceil(filteredSavedLeads.length / savedPageSize))
    : 1;
  const safeSavedPage = Math.min(savedPage, savedTotalPages);
  const paginatedSavedLeads = savedPageSize > 0
    ? filteredSavedLeads.slice((safeSavedPage - 1) * savedPageSize, safeSavedPage * savedPageSize)
    : filteredSavedLeads;

  const isTelecallerSeat = workspaceContext.isSubAccount && workspaceContext.role === "telecaller";
  const repliedLeadCount = savedLeads.filter((lead) => Boolean(lead.whatsappReplied || lead.crmStage === "replied")).length;
  const followupDueCount = savedLeads.filter((lead) => {
    const due = isFollowUpDue(lead.followUpAt);
    return due === "overdue" || due === "today" || lead.crmStage === "followup";
  }).length;
  const selectUncontactedSavedLeads = () => {
    const ids = filteredSavedLeads
      .filter((lead) => Boolean(lead?.id) && !isLeadConnected(lead) && !isLeadSmsSent(lead) && !isLeadEmailSent(lead))
      .map((lead) => lead.id);
    setSelectedSavedLeadIds(Array.from(new Set(ids)));
    showToast(ids.length > 0 ? `Selected ${ids.length} uncontacted lead(s).` : "No uncontacted leads match the current filter.");
  };
  const selectAllMatchingSavedLeads = () => {
    const ids = filteredSavedLeads.map((lead) => lead?.id).filter((id): id is string => Boolean(id));
    setSelectedSavedLeadIds(ids);
    showToast(`Selected all ${ids.length} matching lead(s).`);
  };

  const selectedSavedLeadSet = new Set(selectedSavedLeadIds);
  const visibleSelectableIds = filteredSavedLeads
    .map((lead) => lead?.id)
    .filter((id): id is string => Boolean(id));
  const selectedVisibleCount = visibleSelectableIds.filter((id) =>
    selectedSavedLeadSet.has(id),
  ).length;
  const allVisibleSavedSelected =
    visibleSelectableIds.length > 0 &&
    selectedVisibleCount === visibleSelectableIds.length;
  const selectedSavedLeadObjects = savedLeads.filter(
    (lead) => Boolean(lead?.id) && selectedSavedLeadSet.has(lead.id),
  );
  const selectedWhatsAppEligibleCount = selectedSavedLeadObjects.filter(
    (lead) => isLeadWhatsAppBatchEligible(lead) && !contactingLeadIds.includes(lead.id),
  ).length;
  const selectedSmsEligibleCount = selectedSavedLeadObjects.filter(
    (lead) => isLeadSmsBatchEligible(lead) && !sendingSmsLeadIds.includes(lead.id),
  ).length;
  const selectedEmailEligibleCount = selectedSavedLeadObjects.filter(
    (lead) => isLeadEmailBatchEligible(lead) && !emailingLeadIds.includes(lead.id),
  ).length;

  const toggleSavedLeadSelection = (leadId: string) => {
    setSelectedSavedLeadIds((current) =>
      current.includes(leadId)
        ? current.filter((id) => id !== leadId)
        : [...current, leadId],
    );
  };

  const toggleAllVisibleSavedLeads = () => {
    setSelectedSavedLeadIds((current) => {
      if (allVisibleSavedSelected) {
        const visibleSet = new Set(visibleSelectableIds);
        return current.filter((id) => !visibleSet.has(id));
      }
      return Array.from(new Set([...current, ...visibleSelectableIds]));
    });
  };

  if (maintenance.fullWebsite) {
    return (
      <main className="auth-loading-screen">
        <div className="preloader-orbit">
          <span className="preloader-core">L</span>
        </div>
        <div className="preloader-brand">LeadGlut</div>
        <h1>We&apos;ll be back soon.</h1>
        <p>{maintenance.message}</p>
        <small>Thank you for your patience.</small>
      </main>
    );
  }

  if (blockedAccount) {
    const until = blockedAccount.until ? new Date(blockedAccount.until) : null;
    return (
      <main className="account-blocked-screen">
        <div className="account-blocked-card">
          <div className="account-blocked-icon">!</div>
          <span className="panel-kicker">Account access</span>
          <h1>{blockedAccount.permanent ? "Your account is permanently blocked." : "Your account is temporarily blocked."}</h1>
          <p>
            {blockedAccount.permanent
              ? "You cannot access the LeadGlut dashboard because this account has been permanently blocked."
              : until
                ? `Dashboard access is paused until ${until.toLocaleString("en-IN")}.`
                : "Dashboard access is temporarily paused."}
          </p>
          <div className="account-blocked-actions">
            <a className="primary-button" href="mailto:support@leadglut.com?subject=LeadGlut%20account%20access">Contact support <span>→</span></a>
            <button className="text-button" onClick={requestSignOut}>Sign out</button>
          </div>
        </div>
        {signOutConfirmOpen && (
          <div className="modal-backdrop" onClick={() => setSignOutConfirmOpen(false)}>
            <div className="whatsapp-modal" role="dialog" aria-modal="true" onClick={(event) => event.stopPropagation()}>
              <button type="button" className="close-button" onClick={() => setSignOutConfirmOpen(false)}>×</button>
              <span className="modal-kicker">Account session</span>
              <h2>Sign out of LeadGlut?</h2>
              <p>You can sign back in anytime using your verified email or Google account.</p>
              <div className="signout-confirm-actions">
                <button type="button" className="text-button macos-control" onClick={() => setSignOutConfirmOpen(false)}>Cancel</button>
                <button type="button" className="primary-button macos-control" onClick={() => void signOut()}>Yes, sign out</button>
              </div>
            </div>
          </div>
        )}
      </main>
    );
  }

  if (view === "dashboard") {
    const workspaceTitle = businessName || userName || "Personal workspace";
    const workspaceInitials = workspaceTitle
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase() || "")
      .join("") || "LG";
    return (
      <>
        <ActionFeedback state={actionFeedback} />
        <Script
          src="https://checkout.razorpay.com/v1/checkout.js"
          strategy="afterInteractive"
        />
        <main className="dashboard-page macos-window">
          <aside className="sidebar macos-sidebar">
            <Logo />
            <div className="workspace-switcher">
              <span className="avatar">
                {profilePhotoUrl ? (
                  <img
                    className="profile-avatar-image"
                    src={profilePhotoUrl}
                    alt={`${workspaceTitle} picture`}
                  />
                ) : (
                  workspaceInitials
                )}
              </span>
              <span>
                <strong>{workspaceTitle}</strong>
                <small>
                  {isTelecallerSeat
                    ? `Telecaller (${workspaceContext.ownerBusinessName || "Team"})`
                    : businessName
                      ? "Business workspace"
                      : "Personal workspace"}
                </small>
              </span>
              <span className="chevron">⌄</span>
            </div>
            <nav className="side-nav" aria-label="Dashboard navigation">
              {navItems
                .filter(({ label }) => !isTelecallerSeat || ["Overview", "Saved leads"].includes(label))
                .map(({ label, icon: Icon }) => (
                <button
                  className={
                    activeNav === label
                      ? "nav-item macos-nav-item active"
                      : "nav-item macos-nav-item"
                  }
                  key={label}
                  onClick={() => changeSection(label)}
                >
                  <span className="nav-icon">
                    <Icon size={15} />
                  </span>
                  {label}
                </button>
              ))}
            </nav>
            <div className="sidebar-bottom">
              <button
                className={
                  activeNav === "Settings"
                    ? "nav-item macos-nav-item active"
                    : "nav-item macos-nav-item"
                }
                onClick={() => changeSection("Settings")}
              >
                <span className="nav-icon">
                  <SettingsGlyph size={15} />
                </span>
                Settings
              </button>
              <button className="user-row" onClick={requestSignOut}>
                <span className="avatar dark">
                  {renderProfileAvatar(17)}
                </span>
                <span>
                  <strong>{userName}</strong>
                  <small>Sign out</small>
                </span>
                <ArrowUpRight size={14} strokeWidth={1.7} aria-hidden="true" />
              </button>
            </div>
          </aside>
          <section className="dashboard-content macos-content">
            <header className="dashboard-header macos-header">
              <div>
                <p className="eyebrow">
                  {new Date().toLocaleDateString("en-IN", {
                    weekday: "long",
                    day: "numeric",
                    month: "long",
                    year: "numeric",
                  })}
                </p>
                <h1>
                  {activeNav === "Overview" ? getTimeGreeting() : activeNav},{" "}
                  {userName}
                </h1>
              </div>
              <div className="header-actions">
                <button
                  className={
                    whatsappConnected
                      ? "whatsapp-connected macos-control"
                      : "whatsapp-connect macos-control"
                  }
                  disabled={
                    whatsappConnected ||
                    whatsappConnecting ||
                    !whatsappStatusReady ||
                    whatsappState === "starting" ||
                    whatsappState === "reconnecting" ||
                    whatsappState === "authenticated"
                  }
                  onClick={connectWhatsApp}
                >
                  {whatsappConnected && (
                    <span className="whatsapp-status-dot" aria-hidden="true" />
                  )}
                  <WhatsAppGlyph size={16} />
                  <span>
                    {whatsappConnected
                      ? "WhatsApp connected"
                      : whatsappConnecting
                        ? "Connecting…"
                        : whatsappState === "reconnecting"
                          ? "WhatsApp reconnecting…"
                          : !whatsappStatusReady ||
                              whatsappState === "starting" ||
                              whatsappState === "authenticated"
                            ? "WhatsApp loading…"
                            : "Connect WhatsApp"}
                  </span>
                </button>
                <button
                  className={
                    instagramIntegration.connected
                      ? "instagram-connect instagram-connected macos-control"
                      : "instagram-connect macos-control"
                  }
                  onClick={connectInstagram}
                  aria-label="Connect Instagram"
                >
                  <InstagramGlyph size={16} />
                  <span>
                    {instagramIntegration.connected
                      ? instagramIntegration.displayHandle
                      : "Connect Instagram"}
                  </span>
                  <span className="instagram-button-arrow" aria-hidden="true">
                    →
                  </span>
                </button>
                <button
                  type="button"
                  className="macos-control queue-pill-btn"
                  aria-label="Open Outreach Queue Monitor"
                  title="Monitor & pause queued WhatsApp / SMS / Instagram tasks"
                  onClick={() => {
                    setQueueModalOpen(true);
                    void refreshQueueSummary();
                  }}
                >
                  <Activity size={14} />
                  <span>
                    {queueSummary?.paused
                      ? "Queue Paused"
                      : queueSummary?.totalQueued
                        ? `Queue (${queueSummary.totalQueued})`
                        : "Queue"}
                  </span>
                </button>
                <button
                  className="icon-button macos-control"
                  aria-label="Contact and support"
                  title="Contact and support"
                  onClick={openHelp}
                >
                  <ContactGlyph size={15} />
                </button>
                <button
                  className="icon-button macos-control"
                  aria-label="Enable notifications"
                  title="Enable notifications"
                  onClick={enablePushNotifications}
                >
                  <NotificationGlyph size={15} />
                </button>
                <button
                  className="icon-button macos-control"
                  aria-label="Search leads"
                  title="Search leads"
                  onClick={focusLeadSearch}
                >
                  <SearchGlyph size={15} />
                </button>
                <button
                  className="avatar macos-control profile-avatar-button"
                  aria-label="Open profile settings"
                  title="Open profile settings"
                  onClick={openProfile}
                >
                  {renderProfileAvatar(18)}
                </button>
              </div>
            </header>
            <OverviewPage>
              {pushMessage && <div className="toast">{pushMessage}</div>}
              <div
                className={
                  activeNav === "Overview"
                    ? "dashboard-overview"
                    : "dashboard-overview hidden-panel"
                }
              >
                <div className="stats-grid">
                  <article className="stat-card macos-card">
                    <span className="stat-label">Wallet balance</span>
                    <strong>
                      {walletReady
                        ? `₹${balance.toLocaleString("en-IN")}`
                        : "Loading…"}
                    </strong>
                    <span className="stat-meta">
                      {walletHistory.length
                        ? `${walletHistory.length} recent transactions`
                        : "No transactions yet"}
                    </span>
                  </article>
                  <article className="stat-card macos-card">
                    <span className="stat-label">Available leads</span>
                    <strong>{availableLeads.length}</strong>
                    <span className="stat-meta">
                      {availableLeads.length ? "Ready to review" : "No leads available"}
                    </span>
                  </article>
                  <article className="stat-card macos-card">
                    <span className="stat-label">Saved leads</span>
                    <strong>{savedLeads.length}</strong>
                    <span className="stat-meta">
                      {savedLeads.length
                        ? `${repliedLeadCount} replied · ${followupDueCount} follow-ups`
                        : "No leads saved yet"}
                    </span>
                  </article>
                </div>
                <OverviewAnalyticsSection
                  analytics={overviewAnalytics}
                  alerts={workspaceAlerts}
                  isTelecaller={isTelecallerSeat}
                  onAlertAction={(target) => {
                    if (target === "wallet") changeSection("Wallet");
                    else if (target === "integrations") openSettingsIntegrations();
                    else if (target === "saved_replied") {
                      setSavedLeadFilter("replied");
                      changeSection("Saved leads");
                    } else if (target === "saved_followup") {
                      setSavedLeadFilter("followup");
                      changeSection("Saved leads");
                    }
                  }}
                  onOpenLeadCrm={(leadId) => {
                    const found = savedLeads.find((l) => l.id === leadId);
                    if (found) setCrmModalLead(found);
                    else changeSection("Saved leads");
                  }}
                />
                <div
                  className={
                    autoLeadSettings.enabled
                      ? "auto-leads-card panel macos-card is-on"
                      : "auto-leads-card panel macos-card"
                  }
                >
                  <div className="auto-leads-copy">
                    <div className="auto-leads-heading">
                      <span className="panel-kicker">Automation</span>
                      <span
                        className={
                          autoLeadSettings.enabled
                            ? "auto-status-badge on"
                            : "auto-status-badge off"
                        }
                      >
                        <i></i>
                        {autoLeadSettings.enabled ? "AUTO ON" : "AUTO OFF"}
                      </span>
                    </div>
                    <h2>Auto lead messages</h2>
                    <p>
                      {autoLeadSettings.enabled
                        ? `${autoLeadSettings.dailyLimit} leads daily${autoLeadSettings.autoContact ? " · Auto contact ON" : " · Auto contact OFF"}`
                        : "Automatically find leads every day."}
                    </p>
                    <div className="auto-progress">
                      <span>
                        Leads found:{" "}
                        <strong>
                          {autoLeadDailyFound}/{autoLeadSettings.dailyLimit}
                        </strong>
                      </span>
                      <span>
                        Connected: <strong>{autoContactDailyCount}/20</strong>
                      </span>
                    </div>
                  </div>
                  <button
                    className={
                      autoLeadSettings.enabled
                        ? "auto-toggle macos-control enabled"
                        : "auto-toggle macos-control"
                    }
                    onClick={() => setAutoLeadModalOpen(true)}
                  >
                    {autoLeadSettings.enabled
                      ? "Manage settings"
                      : "Turn on auto"}{" "}
                    <span>→</span>
                  </button>
                </div>
                <div className="overview-insights">
                  <section className="panel activity-panel macos-card">
                    <div className="panel-heading compact">
                      <div>
                        <span className="panel-kicker">Recent activity</span>
                        <h2>Your workspace activity</h2>
                      </div>
                      <button
                        type="button"
                        className="text-button"
                        onClick={() => changeSection("Wallet")}
                      >
                        View wallet →
                      </button>
                    </div>
                    <div className="activity-list">
                      {walletHistory.slice(0, 5).map((item, index) => {
                        if (!item) return null;
                        const debit = isDebitTransaction(item);
                        const detail = formatHistoryDetail(item);
                        return (
                          <div key={item?.id || `${item.type}-${index}`}>
                            <span
                              className={`activity-dot ${debit ? "red" : "green"}`}
                            >
                              {debit ? "−" : "✓"}
                            </span>
                            <span>
                              <strong>
                                {historyLabel(item.type)}
                                {detail ? ` · ${detail}` : ""}
                              </strong>
                              <small>
                                {formatHistoryTimestamp(item)}
                                {typeof item.balanceAfter === "number"
                                  ? ` · Balance ₹${formatHistoryRupees(item.balanceAfter)}`
                                  : ""}
                              </small>
                            </span>
                            <b className={debit ? "debit" : "credit"}>
                              {debit ? "−" : "+"} ₹{formatHistoryRupees(item.amount)}
                            </b>
                            {!debit && Number(item.amount) > 0 && item.id && (
                              <button
                                type="button"
                                className="text-button macos-control invoice-row-btn"
                                title="View / Print GST Tax Invoice"
                                onClick={() => void downloadGstInvoice(item.id || "")}
                              >
                                <FileText size={13} /> Invoice
                              </button>
                            )}
                          </div>
                        );
                      })}
                      {walletHistory.length === 0 && (
                        <p className="history-empty">
                          Your workspace activity will appear here.
                        </p>
                      )}
                    </div>
                  </section>
                  <section className="panel insight-panel macos-card">
                    <span className="panel-kicker">Workspace snapshot</span>
                    <h2>
                      {savedLeads.length
                        ? "Your saved leads are ready."
                        : "Start building your lead list."}
                    </h2>
                    <p>
                      {availableLeads.length
                        ? `${availableLeads.length} verified leads are available to review.`
                        : "New matching leads will appear here when available."}
                    </p>
                    <small className="insight-foot">
                      {savedLeads.length} saved · {availableLeads.length} available
                    </small>
                  </section>
                </div>
                <div className="content-grid hidden-panel">
                  <section className="panel generator-panel macos-card">
                    <div className="panel-heading">
                      <div>
                        <span className="panel-kicker">Lead engine</span>
                        <h2>Find your next customer</h2>
                        <p>
                          Tell us what you need. We&apos;ll find the right
                          people.
                        </p>
                      </div>
                      <span className="sparkle">
                        <Sparkles size={16} strokeWidth={1.6} aria-hidden="true" />
                      </span>
                    </div>
                    <div className="form-grid">
                      <label>
                        Industry
                        <select defaultValue="SaaS & technology">
                          <option>SaaS & technology</option>
                          <option>Real estate</option>
                          <option>Education</option>
                          <option>Healthcare</option>
                        </select>
                      </label>
                      <label>
                        Location
                        <select defaultValue="India">
                          <option>India</option>
                          <option>Delhi NCR</option>
                          <option>Mumbai</option>
                          <option>Bengaluru</option>
                        </select>
                      </label>
                      <label>
                        Monthly budget
                        <select defaultValue="₹25,000 – ₹50,000">
                          <option>₹10,000 – ₹25,000</option>
                          <option>₹25,000 – ₹50,000</option>
                          <option>₹50,000+</option>
                        </select>
                      </label>
                      <label>
                        Lead count
                        <div className="stepper">
                          <button
                            onClick={() =>
                              setLeadCount(Math.max(1, leadCount - 1))
                            }
                          >
                            −
                          </button>
                          <span>{leadCount}</span>
                          <button onClick={() => setLeadCount(leadCount + 1)}>
                            +
                          </button>
                        </div>
                      </label>
                    </div>
                    <label className="wide-label">
                      Contact intent
                      <div className="chips">
                        <button className="chip selected">Ready to buy</button>
                        <button className="chip">Exploring options</button>
                        <button className="chip">Need a demo</button>
                      </div>
                    </label>
                    <div className="generator-footer">
                      <span>
                        <strong>Estimated cost</strong>
                        <small>₹1 per qualified lead</small>
                      </span>
                      <button
                        className="primary-button"
                        onClick={() => {
                          setBalance(Math.max(0, balance - leadCount));
                          setGenerated(true);
                        }}
                      >
                        Generate {leadCount} leads <span>→</span>
                      </button>
                    </div>
                    {generated && (
                      <div className="success-note">
                        <span className="success-mark">
                          <Check size={14} strokeWidth={2} aria-hidden="true" />
                        </span>
                        Your lead request is queued. We&apos;ll notify you
                        when they&apos;re ready.
                      </div>
                    )}
                  </section>
                  <section className="panel activity-panel">
                    <div className="panel-heading compact">
                      <div>
                        <span className="panel-kicker">Recent activity</span>
                        <h2>Your pulse</h2>
                      </div>
                      <button className="text-button">View all →</button>
                    </div>
                    <div className="activity-list">
                      <div>
                        <span className="activity-dot green">✓</span>
                        <span>
                          <strong>₹10 first-recharge bonus</strong>
                          <small>For eligible accounts after phone verification and a ₹100+ recharge</small>
                        </span>
                        <b className="credit">+ ₹10</b>
                      </div>
                      <div>
                        <span className="activity-dot blue">↗</span>
                        <span>
                          <strong>Wallet top-ups</strong>
                          <small>Razorpay-secured payments</small>
                        </span>
                        <b className="credit">INR</b>
                      </div>
                      <div>
                        <span className="activity-dot purple">✓</span>
                        <span>
                          <strong>₹1 per qualified lead</strong>
                          <small>Only pay for your campaigns</small>
                        </span>
                        <b>− ₹1</b>
                      </div>
                    </div>
                    <form className="wallet-callout" onSubmit={startTopUp}>
                      <span className="wallet-icon">
                        <WalletGlyph size={16} />
                      </span>
                      <span>
                        <strong>Add money to wallet</strong>
                        <small>
                          Recharge from ₹100 · Secure Razorpay checkout.
                        </small>
                      </span>
                      <input
                        aria-label="Top-up amount"
                        min="100"
                        max="10000"
                        step="1"
                        type="number"
                        value={topUpAmount}
                        onChange={(event) =>
                          setTopUpAmount(Number(event.target.value))
                        }
                      />
                      <button className="text-button" disabled={paymentLoading}>
                        {paymentLoading ? "Loading..." : "Top up"}
                      </button>
                    </form>
                    {paymentError && (
                      <p className="auth-error">{paymentError}</p>
                    )}
                  </section>
                </div>
              </div>
            </OverviewPage>
            {activeNav === "Find leads" && (() => {
              const isDiscoveryActive = Boolean(
                discoveryJob && ["queued", "running", "retrying"].includes(discoveryJob.status),
              );
              const maxTarget = finderMode === "manual" ? 50 : 1000;
              const targetCount =
                Number.isFinite(discoveryLimit) && discoveryLimit > 0
                  ? Math.min(maxTarget, Math.floor(discoveryLimit))
                  : 1;
              const balanceShortfall = Math.max(0, targetCount - balance);
              const targetPresets =
                finderMode === "manual" ? [10, 20, 35, 50] : [25, 100, 250, 500];
              const quickNiches = [
                "Medical Stores",
                "Dental Clinics",
                "Coaching Institutes",
                "Restaurants",
                "Gyms",
                "Real Estate",
                "Salons",
              ];
              const quickCities = [
                "Delhi",
                "Mumbai",
                "Lucknow",
                "Bengaluru",
                "Pune",
                "Jaipur",
              ];
              const hasPoolFilters =
                Boolean(leadSearch.trim()) ||
                leadCategory !== "All industries" ||
                leadLocation !== "All locations";
              return (
              <FindLeadsPage>
                <section className="page-panel finder-workspace">
                  <div className="saved-header-card macos-card">
                    <div className="saved-header-main">
                      <span className="panel-kicker">Lead discovery</span>
                      <div className="saved-header-title-row">
                        <h2>Find leads</h2>
                        <span className="saved-count-badge">
                          Balance: ₹{balance.toLocaleString("en-IN")}
                        </span>
                      </div>
                      <div className="saved-inline-metrics">
                        <span>
                          Rate: <strong>₹1 / new lead</strong>
                        </span>
                        <span>· Auto-saved directly to Saved leads</span>
                        <span>· Invalid numbers &amp; duplicates refunded</span>
                      </div>
                    </div>
                    <div className="saved-header-actions">
                      {balance < 50 && (
                        <button
                          type="button"
                          className="saved-header-btn macos-control"
                          onClick={() => changeSection("Wallet")}
                        >
                          Add Balance →
                        </button>
                      )}
                      <button
                        type="button"
                        className="saved-header-btn macos-control"
                        onClick={() => changeSection("Saved leads")}
                      >
                        Saved leads ({savedLeads.length}) →
                      </button>
                    </div>
                  </div>

                  <div className="finder-studio-card macos-card">
                    <div className="finder-studio-head">
                      <div className="saved-segment-track" role="tablist" aria-label="Discovery mode">
                        <button
                          type="button"
                          role="tab"
                          aria-selected={finderMode === "manual"}
                          className={`saved-segment-btn${finderMode === "manual" ? " active" : ""}`}
                          onClick={() => {
                            setFinderMode("manual");
                            setDiscoveryLimit((prev) =>
                              Number.isFinite(prev) && prev > 0 ? Math.min(50, Math.floor(prev)) : 20,
                            );
                          }}
                        >
                          Targeted Search
                        </button>
                        <button
                          type="button"
                          role="tab"
                          aria-selected={finderMode === "auto"}
                          className={`saved-segment-btn${finderMode === "auto" ? " active" : ""}`}
                          onClick={() => setFinderMode("auto")}
                        >
                          Auto-Find Pan-India
                        </button>
                      </div>
                      <span className="saved-template-caption">
                        {finderMode === "manual"
                          ? "Exact niche + city lookup (1–50 leads per run)"
                          : "Curated multi-city sweep across India (1–1,000 leads per run)"}
                      </span>
                    </div>

                    <div className="finder-studio-split">
                      <div className="finder-inputs-col">
                        {finderMode === "manual" ? (
                          <>
                            <div className="finder-field-group">
                              <label className="saved-template-field">
                                Business category
                                <input
                                  className="macos-input"
                                  value={discoveryCategory}
                                  onChange={(event) =>
                                    setDiscoveryCategory(event.target.value)
                                  }
                                  maxLength={80}
                                  placeholder="e.g. Medical stores, dental clinics, coaching"
                                />
                              </label>
                              <div className="finder-quick-chips">
                                {quickNiches.map((niche) => (
                                  <button
                                    key={niche}
                                    type="button"
                                    className={`finder-chip-btn${discoveryCategory.trim().toLowerCase() === niche.toLowerCase() ? " active" : ""}`}
                                    onClick={() => setDiscoveryCategory(niche)}
                                  >
                                    {niche}
                                  </button>
                                ))}
                              </div>
                            </div>
                            <div className="finder-field-group">
                              <label className="saved-template-field">
                                City or location
                                <input
                                  className="macos-input"
                                  value={discoveryCity}
                                  onChange={(event) =>
                                    setDiscoveryCity(event.target.value)
                                  }
                                  maxLength={80}
                                  placeholder="e.g. Lucknow, Pune, Delhi NCR"
                                />
                              </label>
                              <div className="finder-quick-chips">
                                {quickCities.map((city) => (
                                  <button
                                    key={city}
                                    type="button"
                                    className={`finder-chip-btn${discoveryCity.trim().toLowerCase() === city.toLowerCase() ? " active" : ""}`}
                                    onClick={() => setDiscoveryCity(city)}
                                  >
                                    {city}
                                  </button>
                                ))}
                              </div>
                            </div>
                          </>
                        ) : (
                          <div className="finder-auto-overview">
                            <span className="panel-kicker">Pan-India rotation</span>
                            <strong>12 verified high-intent business categories</strong>
                            <p>
                              Automatically cycles through Dental Clinics, Coaching Institutes, Real Estate, Gyms, Salons, Chartered Accountants, Restaurants, Schools &amp; more across top Indian cities.
                            </p>
                            <div className="finder-auto-tags">
                              <span>Delhi · Dental</span>
                              <span>Mumbai · Coaching</span>
                              <span>Bengaluru · Real Estate</span>
                              <span>Pune · Salons</span>
                              <span>Lucknow · Labs</span>
                              <span>+7 cities</span>
                            </div>
                          </div>
                        )}

                        <div className="finder-target-row">
                          <label className="saved-template-field finder-target-input-wrap">
                            Lead target (1–{maxTarget.toLocaleString("en-IN")})
                            <input
                              className="macos-input"
                              type="number"
                              min={1}
                              max={maxTarget}
                              value={discoveryLimit}
                              onChange={(event) => {
                                const next = Number(event.target.value);
                                setDiscoveryLimit(Number.isFinite(next) ? next : 1);
                              }}
                            />
                          </label>
                          <div className="finder-preset-group">
                            <span>Quick target:</span>
                            <div className="finder-quick-chips">
                              {targetPresets.map((preset) => (
                                <button
                                  key={preset}
                                  type="button"
                                  className={`finder-chip-btn${targetCount === preset ? " active" : ""}`}
                                  onClick={() => setDiscoveryLimit(preset)}
                                >
                                  {preset} leads
                                </button>
                              ))}
                            </div>
                          </div>
                        </div>
                      </div>

                      <div className="outreach-preview-box finder-summary-box">
                        <div className="outreach-preview-head">
                          <strong>Run Summary</strong>
                          <span className="finder-autosave-pill">Auto-save ON</span>
                        </div>
                        <div className="finder-summary-rows">
                          <div>
                            <span>Mode</span>
                            <strong>
                              {finderMode === "manual" ? "Targeted Market" : "Auto-Find India"}
                            </strong>
                          </div>
                          <div>
                            <span>Scope</span>
                            <strong>
                              {finderMode === "manual"
                                ? discoveryCategory.trim() && discoveryCity.trim()
                                  ? `${discoveryCategory.trim()} · ${discoveryCity.trim()}`
                                  : "Enter category & city"
                                : "12 Pan-India niches"}
                            </strong>
                          </div>
                          <div>
                            <span>Target yield</span>
                            <strong>{targetCount} new verified mobiles</strong>
                          </div>
                          <div>
                            <span>Estimated hold</span>
                            <strong>₹{targetCount.toLocaleString("en-IN")}</strong>
                          </div>
                          <div>
                            <span>Balance after hold</span>
                            <strong className={balanceShortfall > 0 ? "finder-warn-val" : ""}>
                              {balanceShortfall > 0
                                ? `Need ₹${balanceShortfall.toLocaleString("en-IN")} more`
                                : `₹${(balance - targetCount).toLocaleString("en-IN")}`}
                            </strong>
                          </div>
                        </div>
                        <button
                          type="button"
                          className="primary-button macos-control finder-launch-btn"
                          disabled={isDiscoveryActive || discoveryStarting !== null}
                          onClick={() => startDiscovery(finderMode)}
                        >
                          {discoveryStarting !== null ? (
                            <>
                              <i className="loading-spinner" /> Starting discovery…
                            </>
                          ) : isDiscoveryActive ? (
                            "Discovery currently running…"
                          ) : finderMode === "manual" ? (
                            `Start Targeted Search (₹${targetCount}) →`
                          ) : (
                            `Launch Pan-India Search (₹${targetCount}) →`
                          )}
                        </button>
                        <small className="finder-summary-foot">
                          Invalid phones &amp; duplicates are skipped and unused ₹ is auto-refunded when finished.
                        </small>
                      </div>
                    </div>
                  </div>

                  {discoveryError && (
                    <p className="auth-error finder-error">{discoveryError}</p>
                  )}

                  {discoveryJob && (
                    <div className="panel job-panel finder-job-card macos-card">
                      <div className="panel-heading">
                        <div>
                          <span className="panel-kicker">
                            Discovery progress
                          </span>
                          <h2>
                            {discoveryJob.status === "queued" || discoveryJob.status === "retrying"
                              ? "Discovery queued…"
                              : discoveryJob.status === "running"
                              ? "Finding verified businesses…"
                              : discoveryJob.status === "complete"
                                ? "Discovery complete"
                                : "Discovery stopped"}
                          </h2>
                          <p>
                            {discoveryJob.category} · {discoveryJob.city}
                          </p>
                        </div>
                        <span className="job-state">{discoveryJob.status}</span>
                      </div>
                      <div className="job-progress">
                        <div className="progress-track">
                          <i
                            style={{
                              width: `${Math.min(100, Math.round((discoveryJob.saved / Math.max(1, discoveryJob.target)) * 100))}%`,
                            }}
                          />
                        </div>
                        <span>
                          {discoveryJob.saved} / {discoveryJob.target} new
                        </span>
                      </div>
                      <div className="finder-job-foot">
                        <p className="job-message">
                          {["queued", "running", "retrying"].includes(discoveryJob.status)
                            ? "Background worker is searching configured providers for verified mobile contacts."
                            : `${discoveryJob.saved} of ${discoveryJob.target} new leads saved directly to Saved leads${discoveryJob.refundedAmount ? ` · ₹${discoveryJob.refundedAmount} unused refunded` : ""}.`}
                          {discoveryJob.error ? ` ${discoveryJob.error}` : ""}
                          {discoveryJob.warning ? ` ${discoveryJob.warning}` : ""}
                        </p>
                        {discoveryJob.saved > 0 && (
                          <button
                            type="button"
                            className="saved-header-btn macos-control"
                            onClick={() => changeSection("Saved leads")}
                          >
                            View Saved leads →
                          </button>
                        )}
                      </div>
                    </div>
                  )}

                  <div className="finder-pool-section">
                    <div className="finder-pool-head">
                      <div>
                        <span className="panel-kicker">Marketplace pool</span>
                        <div className="saved-header-title-row">
                          <h3>Available leads</h3>
                          <span className="saved-count-badge">
                            {filteredLeads.length === availableLeads.length
                              ? availableLeads.length
                              : `${filteredLeads.length} / ${availableLeads.length}`}
                          </span>
                        </div>
                      </div>
                      {hasPoolFilters && (
                        <button
                          type="button"
                          className="saved-reset-link"
                          onClick={() => {
                            setLeadSearch("");
                            setLeadCategory("All industries");
                            setLeadLocation("All locations");
                          }}
                        >
                          Reset filters
                        </button>
                      )}
                    </div>

                    {availableLeads.length > 0 && (
                      <div className="saved-toolbar-card macos-card">
                        <div className="saved-toolbar-top">
                          <label className="lead-search saved-lead-search">
                            <SearchGlyph size={15} />
                            <input
                              className="macos-input"
                              id="lead-search-input"
                              value={leadSearch}
                              onChange={(event) => setLeadSearch(event.target.value)}
                              placeholder="Search available leads by business, city, or email..."
                              aria-label="Search leads"
                            />
                            {leadSearch && (
                              <button
                                type="button"
                                className="saved-search-clear"
                                aria-label="Clear search"
                                onClick={() => setLeadSearch("")}
                              >
                                <X size={13} />
                              </button>
                            )}
                          </label>
                          <select
                            className="macos-input saved-category-select"
                            value={leadCategory}
                            onChange={(event) => setLeadCategory(event.target.value)}
                            aria-label="Filter marketplace leads by industry"
                          >
                            <option>All industries</option>
                            {categories.map((category) => (
                              <option key={category}>{category}</option>
                            ))}
                          </select>
                          <select
                            className="macos-input saved-category-select"
                            value={leadLocation}
                            onChange={(event) => setLeadLocation(event.target.value)}
                            aria-label="Filter marketplace leads by location"
                          >
                            <option>All locations</option>
                            {locations.map((location) => (
                              <option key={location}>{location}</option>
                            ))}
                          </select>
                        </div>
                      </div>
                    )}

                    <div className="saved-leads-list">
                      {availableLeads.length === 0 && (
                        <div className="empty-state macos-card">
                          <strong>No admin marketplace leads right now</strong>
                          <small>
                            Use the Discovery Studio above to generate fresh verified business leads straight into Saved leads.
                          </small>
                        </div>
                      )}
                      {availableLeads.length > 0 && filteredLeads.length === 0 && (
                        <div className="empty-state macos-card">
                          <strong>No matching leads</strong>
                          <small>
                            Try another keyword, industry or location.
                          </small>
                        </div>
                      )}
                      {filteredLeads.filter((lead) => Boolean(lead?.id)).map((lead) => {
                        const igDisplay = lead.instagram
                          ? lead.instagram
                              .replace(/^https?:\/\/(www\.|m\.)?instagram\.com\//i, "@")
                              .split("?")[0]
                              .replace(/\/$/, "")
                          : null;
                        return (
                        <div className="saved-lead saved-lead-row macos-card" key={lead.id}>
                          <div className="saved-lead-left">
                            <span className="mini-avatar lead-avatar saved-lead-avatar">
                              {lead.name.slice(0, 2).toUpperCase()}
                            </span>
                            <div className="saved-lead-details">
                              <div className="saved-lead-headline">
                                <strong>{lead.name}</strong>
                                <span className="crm-stage-pill stage-won">Verified</span>
                              </div>
                              <div className="saved-lead-meta-row">
                                {(lead.work || lead.location) && (
                                  <span className="saved-lead-subline">
                                    {[lead.work, lead.location].filter(Boolean).join(" · ")}
                                  </span>
                                )}
                                {lead.phone && (
                                  <span className="saved-inline-contact">
                                    <Phone size={11.5} strokeWidth={2} aria-hidden="true" />
                                    +91 ••••••{lead.phone.slice(-4)}
                                  </span>
                                )}
                                {lead.email && (
                                  <span className="saved-inline-contact" title={lead.email}>
                                    <Mail size={11.5} strokeWidth={2} aria-hidden="true" />
                                    {lead.email}
                                  </span>
                                )}
                                {igDisplay && (
                                  <span className="saved-inline-contact ig" title={igDisplay}>
                                    <InstagramGlyph size={11.5} />
                                    {igDisplay}
                                  </span>
                                )}
                              </div>
                            </div>
                          </div>
                          <div className="saved-lead-dock">
                            <button
                              type="button"
                              className="primary-button macos-control finder-unlock-btn"
                              disabled={unlockingLeadId !== null}
                              onClick={() => purchaseLead(lead.id)}
                            >
                              {unlockingLeadId === lead.id
                                ? "Unlocking…"
                                : "Unlock ₹1 →"}
                            </button>
                          </div>
                        </div>
                        );
                      })}
                    </div>
                  </div>
                </section>
              </FindLeadsPage>
              );
            })()}
            {activeNav === "Saved leads" && (
              <SavedLeadsPage>
                <section className="page-panel saved-workspace">
                  <div className="saved-header-card macos-card">
                    <div className="saved-header-main">
                      <span className="panel-kicker">Saved pipeline</span>
                      <div className="saved-header-title-row">
                        <h2>Saved leads</h2>
                        <span className="saved-count-badge">
                          {filteredSavedLeads.length === savedLeads.length
                            ? savedLeads.length
                            : `${filteredSavedLeads.length} / ${savedLeads.length}`}
                        </span>
                      </div>
                      <div className="saved-inline-metrics">
                        <span>
                          WhatsApp: <strong>{savedLeads.filter((lead) => isLeadConnected(lead)).length}</strong> sent
                        </span>
                        {repliedLeadCount > 0 && (
                          <span>
                            Replies: <strong>{repliedLeadCount}</strong>
                          </span>
                        )}
                        {followupDueCount > 0 && (
                          <span>
                            Follow-ups: <strong>{followupDueCount}</strong>
                          </span>
                        )}
                        {(instagramIntegration.connected ||
                          instagramFollowQuota.usedToday > 0 ||
                          instagramFollowQuota.queuedCount > 0) && (
                          <span>
                            IG: <strong>{instagramFollowQuota.usedToday}/{instagramFollowQuota.dailyLimit}</strong>
                            {instagramFollowQuota.queuedCount > 0
                              ? ` (${instagramFollowQuota.queuedCount} queued)`
                              : ""}
                          </span>
                        )}
                        {((smsIntegration.configured && smsIntegration.provider === "google_messages") ||
                          googleMessagesQuota.linked ||
                          googleMessagesQuota.usedToday > 0) && (
                          <span>
                            SIM SMS: <strong>{googleMessagesQuota.usedToday}/{googleMessagesQuota.dailyLimit}</strong>
                            {googleMessagesQuota.queuedCount > 0
                              ? ` (${googleMessagesQuota.queuedCount} queued)`
                              : ""}
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="saved-header-actions">
                      {savedLeads.length > 0 && (
                        <button
                          type="button"
                          className={`saved-header-btn macos-control${previewOutreachOpen ? " active" : ""}`}
                          onClick={() => setPreviewOutreachOpen((v) => !v)}
                        >
                          <SlidersHorizontal size={13} strokeWidth={1.9} />
                          {previewOutreachOpen ? "Hide Templates" : "Templates"}
                        </button>
                      )}
                      <button
                        type="button"
                        className="saved-header-btn macos-control"
                        onClick={() => openSettingsOutreach("whatsapp")}
                      >
                        <FileText size={13} strokeWidth={1.9} />
                        Outreach Config →
                      </button>
                      {filteredSavedLeads.length > 0 && (
                        <button
                          type="button"
                          className="saved-header-btn macos-control"
                          onClick={() => void exportSavedLeadsCsv(false)}
                        >
                          <Download size={13} strokeWidth={1.9} />
                          Export CSV
                        </button>
                      )}
                    </div>
                  </div>
                  {paymentError && <p className="auth-error">{paymentError}</p>}
                  {whatsappStatusReady &&
                    !whatsappConnected &&
                    !whatsappLinked &&
                    !["starting", "reconnecting", "authenticated"].includes(whatsappState) && (
                    <div className="saved-connect-strip macos-card">
                      <div className="saved-connect-copy">
                        <WhatsAppGlyph size={15} />
                        <span>
                          <strong>WhatsApp disconnected.</strong> Link once to send one-click WhatsApp outreach.
                        </span>
                      </div>
                      <button
                        type="button"
                        className="saved-header-btn macos-control"
                        onClick={connectWhatsApp}
                      >
                        Connect WhatsApp →
                      </button>
                    </div>
                  )}
                  {previewOutreachOpen && savedLeads.length > 0 && (() => {
                    const sampleLead: Lead = selectedSavedLeadObjects[0] || filteredSavedLeads[0] || savedLeads[0];
                    const channelPresets = userTemplates.filter((tpl) => tpl.channel === savedTemplateTab);
                    const explicitPresetId = selectedTemplateByChannel[savedTemplateTab];
                    const libraryDefaultPreset = channelPresets.find((tpl) => tpl.isDefault) || null;
                    const effectivePreset = getSelectedChannelTemplate(savedTemplateTab);
                    const renderedWa = renderWhatsAppTemplate(effectivePreset?.body || whatsappTemplate, sampleLead);
                    const renderedSms = renderSmsTemplate(effectivePreset?.body || smsTemplateBody, sampleLead);
                    const renderedEmail = renderEmailForLead(sampleLead);
                    const smsLen = smsTemplateBody.trim().length;
                    const hasUnicodeSms = /[^\x20-\x7E\r\n]/.test(smsTemplateBody);
                    const smsPerSeg = hasUnicodeSms ? (smsLen > 70 ? 67 : 70) : (smsLen > 160 ? 153 : 160);
                    const smsSegments = smsLen > 0 ? Math.ceil(smsLen / smsPerSeg) : 0;
                    const channelLabel =
                      savedTemplateTab === "whatsapp"
                        ? "WhatsApp"
                        : savedTemplateTab === "sms"
                          ? "SMS"
                          : "Email";
                    const tagOptions =
                      savedTemplateTab === "email"
                        ? ["<B_Name>", "<Location>", "<Name>"]
                        : ["<B_Name>", "<Location>", "<Number>", "<Name>"];
                    return (
                      <div className="saved-template-card macos-card">
                        <div className="saved-template-header">
                          <div className="saved-template-title-group">
                            <div className="saved-segment-track" role="tablist" aria-label="Template preview channel">
                              {(
                                [
                                  ["whatsapp", "WhatsApp"],
                                  ["sms", "SMS"],
                                  ["email", "Email"],
                                ] as const
                              ).map(([channelKey, label]) => (
                                <button
                                  key={channelKey}
                                  type="button"
                                  role="tab"
                                  aria-selected={savedTemplateTab === channelKey}
                                  className={`saved-segment-btn${savedTemplateTab === channelKey ? " active" : ""}`}
                                  onClick={() => setSavedTemplateTab(channelKey)}
                                >
                                  {label}
                                  {selectedTemplateByChannel[channelKey] ? " •" : ""}
                                </button>
                              ))}
                            </div>
                            <span className="saved-template-caption">
                              Active message used for {channelLabel} outreach
                            </span>
                          </div>
                          <div className="saved-template-head-actions">
                            <button
                              type="button"
                              className="saved-reset-link"
                              onClick={() =>
                                openSettingsOutreach(
                                  effectivePreset ? "library" : savedTemplateTab,
                                )
                              }
                            >
                              {channelPresets.length > 0
                                ? `Preset Library (${channelPresets.length}) →`
                                : "Open Full Settings →"}
                            </button>
                            <button
                              type="button"
                              className="saved-search-clear"
                              aria-label="Close templates panel"
                              onClick={() => setPreviewOutreachOpen(false)}
                            >
                              <X size={14} />
                            </button>
                          </div>
                        </div>

                        <div className="outreach-composer-split saved-template-split">
                          <div className="outreach-composer-left">
                            {channelPresets.length > 0 && (
                              <label className="saved-template-preset-label">
                                Active {channelLabel} Preset
                                <select
                                  className="macos-input"
                                  value={explicitPresetId}
                                  onChange={(event) =>
                                    setSelectedTemplateByChannel((prev) => ({
                                      ...prev,
                                      [savedTemplateTab]: event.target.value,
                                    }))
                                  }
                                  aria-label={`Choose ${channelLabel} template`}
                                >
                                  <option value="">
                                    {libraryDefaultPreset
                                      ? `Library Default: ${libraryDefaultPreset.name}`
                                      : "Default Pitch"}
                                  </option>
                                  {channelPresets.map((tpl) => (
                                    <option key={tpl.id} value={tpl.id}>
                                      {tpl.name} ({tpl.categoryTag})
                                    </option>
                                  ))}
                                </select>
                              </label>
                            )}

                            {effectivePreset ? (
                              <div className="saved-preset-readonly">
                                <div className="saved-preset-readonly-head">
                                  <div>
                                    <strong>{effectivePreset.name}</strong>
                                    <div className="template-badges">
                                      <span className="template-tag-pill">{effectivePreset.categoryTag}</span>
                                      <span className="template-default-pill">
                                        {explicitPresetId ? "Selected Override" : "Library Default"}
                                      </span>
                                    </div>
                                  </div>
                                  {explicitPresetId && (
                                    <button
                                      type="button"
                                      className="saved-batch-clear macos-control"
                                      onClick={() =>
                                        setSelectedTemplateByChannel((prev) => ({
                                          ...prev,
                                          [savedTemplateTab]: "",
                                        }))
                                      }
                                    >
                                      Reset Override
                                    </button>
                                  )}
                                </div>
                                {savedTemplateTab === "email" && effectivePreset.subject && (
                                  <div className="saved-preset-subject">
                                    <strong>Subject:</strong> {effectivePreset.subject}
                                  </div>
                                )}
                                <p className="saved-preset-body">{effectivePreset.body}</p>
                              </div>
                            ) : (
                              <>
                                <div className="variable-chips-row">
                                  <span>Variables:</span>
                                  {tagOptions.map((tag) => (
                                    <button
                                      key={tag}
                                      type="button"
                                      className="variable-chip-btn"
                                      onClick={() => insertPlaceholder(savedTemplateTab, tag)}
                                    >
                                      + {tag}
                                    </button>
                                  ))}
                                </div>
                                {savedTemplateTab === "email" && (
                                  <label className="saved-template-field">
                                    Subject Line
                                    <input
                                      className="macos-input"
                                      value={emailTemplateSubject}
                                      onChange={(event) => setEmailTemplateSubject(event.target.value)}
                                    />
                                  </label>
                                )}
                                <label className="saved-template-field">
                                  {channelLabel} Message
                                  <textarea
                                    className="macos-input"
                                    value={
                                      savedTemplateTab === "whatsapp"
                                        ? whatsappTemplate
                                        : savedTemplateTab === "sms"
                                          ? smsTemplateBody
                                          : emailTemplateBody
                                    }
                                    onChange={(event) => {
                                      const val = event.target.value;
                                      if (savedTemplateTab === "whatsapp") setWhatsappTemplate(val);
                                      else if (savedTemplateTab === "sms") setSmsTemplateBody(val);
                                      else setEmailTemplateBody(val);
                                    }}
                                    rows={savedTemplateTab === "email" ? 4 : 5}
                                  />
                                </label>
                                <div className="saved-template-footer-row">
                                  <span className="saved-template-hint">
                                    {savedTemplateTab === "whatsapp"
                                      ? "Footer: Powered by LeadGlut added automatically."
                                      : savedTemplateTab === "sms"
                                        ? `${smsLen} chars · ~${smsSegments} SMS segment${smsSegments === 1 ? "" : "s"}`
                                        : "Sent via your verified SMTP mailbox."}
                                  </span>
                                  <button
                                    type="button"
                                    className="primary-button macos-control saved-template-save-btn"
                                    onClick={() => saveDefaultChannelPitch(savedTemplateTab)}
                                  >
                                    Save {channelLabel} Pitch →
                                  </button>
                                </div>
                              </>
                            )}
                          </div>

                          <div className="outreach-preview-box">
                            <div className="outreach-preview-head">
                              <strong>Live Customer Output</strong>
                              <small>
                                {selectedSavedLeadObjects[0] ? "Selected: " : "Preview: "}
                                {sampleLead.name}
                              </small>
                            </div>
                            {savedTemplateTab === "email" && (
                              <div className="outreach-preview-subject">
                                <strong>Subject:</strong> {renderedEmail.subject}
                              </div>
                            )}
                            <pre className="outreach-preview-bubble">
                              {savedTemplateTab === "whatsapp"
                                ? renderedWa
                                : savedTemplateTab === "sms"
                                  ? renderedSms
                                  : renderedEmail.text}
                            </pre>
                          </div>
                        </div>
                      </div>
                    );
                  })()}
                  {savedLeads.length > 0 && (
                    <div className="saved-toolbar-card macos-card">
                      <div className="saved-toolbar-top">
                        <label className="lead-search saved-lead-search">
                          <SearchGlyph size={15} />
                          <input
                            className="macos-input"
                            value={savedLeadSearch}
                            onChange={(event) => {
                              setSavedLeadSearch(event.target.value);
                              setSavedPage(1);
                            }}
                            placeholder="Search name, phone, city, email, notes, or reply..."
                            aria-label="Search saved leads"
                          />
                          {savedLeadSearch && (
                            <button
                              type="button"
                              className="saved-search-clear"
                              aria-label="Clear search"
                              onClick={() => {
                                setSavedLeadSearch("");
                                setSavedPage(1);
                              }}
                            >
                              <X size={13} />
                            </button>
                          )}
                        </label>
                        {savedCategoryOptions.length > 0 && (
                          <select
                            className="macos-input saved-category-select"
                            value={savedLeadCategory}
                            onChange={(event) => {
                              setSavedLeadCategory(event.target.value);
                              setSavedPage(1);
                            }}
                            aria-label="Filter saved leads by category"
                          >
                            <option value="all">All categories ({savedLeads.length})</option>
                            {savedCategoryOptions.map((cat) => (
                              <option key={cat.label} value={cat.label}>
                                {cat.label} ({cat.count})
                              </option>
                            ))}
                          </select>
                        )}
                        <select
                          className="macos-input saved-category-select"
                          value={savedLeadStageFilter}
                          onChange={(event) => {
                            setSavedLeadStageFilter(event.target.value);
                            setSavedPage(1);
                          }}
                          aria-label="Filter saved leads by CRM stage"
                        >
                          <option value="all">All CRM stages</option>
                          {CRM_STAGES.map((stage) => (
                            <option key={stage.id} value={stage.id}>
                              {stage.label}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="saved-toolbar-bottom">
                        <div className="saved-segment-track" role="tablist" aria-label="Filter saved leads">
                          {(
                            [
                              ["all", "All"],
                              ["ready", "Ready"],
                              ["replied", `Replied${repliedLeadCount ? ` (${repliedLeadCount})` : ""}`],
                              ["followup", `Follow-ups${followupDueCount ? ` (${followupDueCount})` : ""}`],
                              ["no_website", "No Website"],
                            ] as const
                          ).map(([filterKey, label]) => (
                            <button
                              key={filterKey}
                              type="button"
                              role="tab"
                              aria-selected={savedLeadFilter === filterKey}
                              className={`saved-segment-btn${savedLeadFilter === filterKey ? " active" : ""}`}
                              onClick={() => {
                                setSavedLeadFilter(filterKey);
                                setSavedPage(1);
                              }}
                            >
                              {label}
                            </button>
                          ))}
                        </div>
                        {(Boolean(savedLeadSearch.trim()) ||
                          savedLeadFilter !== "all" ||
                          savedLeadCategory !== "all" ||
                          savedLeadStageFilter !== "all") && (
                          <button
                            type="button"
                            className="saved-reset-link"
                            onClick={() => {
                              setSavedLeadSearch("");
                              setSavedLeadFilter("all");
                              setSavedLeadCategory("all");
                              setSavedLeadStageFilter("all");
                              setSavedPage(1);
                            }}
                          >
                            Reset filters
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                  {(filteredSavedLeads.length > 0 || selectedSavedLeadIds.length > 0) && (
                    <div
                      className={`saved-selection-bar macos-card${selectedSavedLeadIds.length > 0 ? " has-selection" : ""}`}
                    >
                      <div className="saved-batch-left">
                        <label className="saved-batch-select">
                          <input
                            type="checkbox"
                            checked={allVisibleSavedSelected}
                            ref={(el) => {
                              if (el) {
                                el.indeterminate =
                                  selectedVisibleCount > 0 && !allVisibleSavedSelected;
                              }
                            }}
                            disabled={visibleSelectableIds.length === 0}
                            onChange={toggleAllVisibleSavedLeads}
                            aria-label="Select all visible saved leads"
                          />
                          <span>
                            {selectedSavedLeadIds.length > 0
                              ? `${selectedSavedLeadIds.length} selected`
                              : `Select visible (${visibleSelectableIds.length})`}
                          </span>
                        </label>
                        <button
                          type="button"
                          className="saved-batch-clear macos-control"
                          onClick={selectUncontactedSavedLeads}
                        >
                          Select Uncontacted
                        </button>
                        {filteredSavedLeads.length > paginatedSavedLeads.length && (
                          <button
                            type="button"
                            className="saved-batch-clear macos-control"
                            onClick={selectAllMatchingSavedLeads}
                          >
                            All Matching ({filteredSavedLeads.length})
                          </button>
                        )}
                        {selectedSavedLeadIds.length > 0 && (
                          <button
                            type="button"
                            className="saved-batch-clear macos-control"
                            onClick={() => setSelectedSavedLeadIds([])}
                          >
                            Clear
                          </button>
                        )}
                      </div>
                      {selectedSavedLeadIds.length === 0 ? (
                        <span className="saved-selection-hint">
                          Check leads to run bulk WhatsApp, SMS, Email, CSV export, or team assignment
                        </span>
                      ) : (
                        <div className="saved-batch-actions">
                          <button
                            type="button"
                            className="saved-bulk-btn primary macos-control"
                            onClick={() => void sendBatchWhatsAppToSelected()}
                            disabled={
                              batchSendingChannel !== null ||
                              selectedWhatsAppEligibleCount === 0
                            }
                            title={
                              !whatsappConnected
                                ? "Connect WhatsApp first to queue selected leads"
                                : selectedWhatsAppEligibleCount === 0
                                  ? "Select uncontacted leads with a phone number"
                                  : `Queue WhatsApp messages for ${Math.min(20, selectedWhatsAppEligibleCount)} selected lead(s)`
                            }
                          >
                            <WhatsAppGlyph size={14} />{" "}
                            {batchSendingChannel === "whatsapp"
                              ? "Queueing…"
                              : selectedWhatsAppEligibleCount > 20
                                ? `WhatsApp (Top 20/${selectedWhatsAppEligibleCount})`
                                : `WhatsApp (${selectedWhatsAppEligibleCount})`}
                          </button>
                          <button
                            type="button"
                            className="saved-bulk-btn macos-control"
                            onClick={() => void sendBatchSmsToSelected()}
                            disabled={
                              batchSendingChannel !== null ||
                              selectedSmsEligibleCount === 0
                            }
                            title={
                              selectedSmsEligibleCount === 0
                                ? "Select unsent leads with a phone number"
                                : `Send SMS to ${Math.min(50, selectedSmsEligibleCount)} selected lead(s)`
                            }
                          >
                            <MessageSquare size={13} strokeWidth={1.9} aria-hidden="true" />{" "}
                            {batchSendingChannel === "sms"
                              ? "Queueing…"
                              : `SMS (${selectedSmsEligibleCount})`}
                          </button>
                          <button
                            type="button"
                            className="saved-bulk-btn macos-control"
                            onClick={() => void sendBatchEmailToSelected()}
                            disabled={
                              batchSendingChannel !== null ||
                              selectedEmailEligibleCount === 0
                            }
                            title={
                              selectedEmailEligibleCount === 0
                                ? "Select un-emailed leads with an email address"
                                : `Send outreach email to ${Math.min(50, selectedEmailEligibleCount)} selected lead(s)`
                            }
                          >
                            <Mail size={13} strokeWidth={1.9} aria-hidden="true" />{" "}
                            {batchSendingChannel === "email"
                              ? "Sending…"
                              : `Email (${selectedEmailEligibleCount})`}
                          </button>
                          <button
                            type="button"
                            className="saved-bulk-btn macos-control"
                            onClick={() => void exportSavedLeadsCsv(true)}
                            title="Export selected leads to CSV"
                          >
                            <Download size={13} /> CSV
                          </button>
                          {!isTelecallerSeat && teamMembers.some((m) => m.status === "active") && (
                            <div className="assign-batch-group">
                              <select
                                className="macos-input assign-select"
                                value={assignTargetEmail}
                                onChange={(event) => setAssignTargetEmail(event.target.value)}
                                aria-label="Assign selected leads to team member"
                              >
                                <option value="">Assign / Unassign…</option>
                                {teamMembers
                                  .filter((m) => m.status === "active")
                                  .map((m) => (
                                    <option key={m.id} value={m.memberEmail}>
                                      {m.name || m.memberEmail} ({m.role})
                                    </option>
                                  ))}
                              </select>
                              <button
                                type="button"
                                className="saved-bulk-btn macos-control"
                                disabled={teamLoading}
                                onClick={() => void assignSelectedLeadsToMember()}
                              >
                                Assign
                              </button>
                            </div>
                          )}
                          {!isTelecallerSeat && (
                            <button
                              type="button"
                              className="saved-bulk-btn danger macos-control"
                              onClick={() => setDeleteConfirmLeadIds([...selectedSavedLeadIds])}
                              disabled={deletingLeads}
                              title={`Delete ${selectedSavedLeadIds.length} selected lead(s)`}
                            >
                              <Trash2 size={13} strokeWidth={1.9} aria-hidden="true" />{" "}
                              {deletingLeads
                                ? "Deleting…"
                                : `Delete (${selectedSavedLeadIds.length})`}
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                  <div className="saved-leads-list">
                    {paginatedSavedLeads.filter((lead) => Boolean(lead?.id)).map((lead) => {
                      const websiteAudit = auditLeadWebsite(lead.website, lead.instagram);
                      const leadStageId = lead.crmStage || (lead.whatsappReplied ? "replied" : (isLeadConnected(lead) || isLeadSmsSent(lead) || isLeadEmailSent(lead) ? "contacted" : "new"));
                      const followDue = isFollowUpDue(lead.followUpAt);
                      const telHref = buildTelHref(lead.phone);
                      const igDisplay = lead.instagram
                        ? lead.instagram
                            .replace(/^https?:\/\/(www\.|m\.)?instagram\.com\//i, "@")
                            .split("?")[0]
                            .replace(/\/$/, "")
                        : null;
                      const isSelected = selectedSavedLeadSet.has(lead.id);
                      const isRowWhatsAppBusy = contactingLeadIds.includes(lead.id);
                      const isRowSmsBusy = sendingSmsLeadIds.includes(lead.id);
                      const isRowEmailBusy = emailingLeadIds.includes(lead.id);
                      const hasCrmMeta = Boolean(lead.crmNotes || lead.followUpAt || lead.unreadReply);
                      return (
                      <div
                        className={`saved-lead saved-lead-row macos-card${isSelected ? " selected" : ""}${openLeadMenuId === lead.id ? " menu-open" : ""}`}
                        key={lead.id}
                      >
                        <div className="saved-lead-left">
                          <label className="saved-lead-select" aria-label={`Select ${lead.name}`}>
                            <input
                              type="checkbox"
                              className="saved-lead-checkbox"
                              checked={isSelected}
                              onChange={() => toggleSavedLeadSelection(lead.id)}
                            />
                          </label>
                          <span className="mini-avatar lead-avatar saved-lead-avatar">
                            {lead.name.slice(0, 2).toUpperCase()}
                          </span>
                          <div className="saved-lead-details">
                            <div className="saved-lead-headline">
                              <strong>{lead.name}</strong>
                              <span className={`crm-stage-pill stage-${leadStageId}`}>
                                {stageLabel(leadStageId)}
                              </span>
                              {websiteAudit.tag !== "has_website" && (
                                <span className={`audit-pill ${websiteAudit.tag}`}>
                                  {websiteAudit.label}
                                </span>
                              )}
                              {followDue && (
                                <span className={`due-badge ${followDue}`}>
                                  <Calendar size={10} />{" "}
                                  {followDue === "overdue"
                                    ? "Overdue"
                                    : followDue === "today"
                                      ? "Today"
                                      : new Date(lead.followUpAt || "").toLocaleDateString("en-IN", { day: "numeric", month: "short" })}
                                </span>
                              )}
                              {lead.assignedToName && (
                                <span className="assigned-seat-pill">
                                  @{lead.assignedToName}
                                </span>
                              )}
                            </div>
                            <div className="saved-lead-meta-row">
                              {(lead.work || lead.location) && (
                                <span className="saved-lead-subline">
                                  {[lead.work, lead.location].filter(Boolean).join(" · ")}
                                </span>
                              )}
                              {lead.phone && (
                                <span className="saved-inline-contact">
                                  <Phone size={11.5} strokeWidth={2} aria-hidden="true" />
                                  {displayLeadPhone(lead.phone)}
                                </span>
                              )}
                              {lead.email && (
                                <span className="saved-inline-contact" title={lead.email}>
                                  <Mail size={11.5} strokeWidth={2} aria-hidden="true" />
                                  {lead.email}
                                </span>
                              )}
                              {igDisplay && (
                                <span className="saved-inline-contact ig" title={igDisplay}>
                                  <InstagramGlyph size={11.5} />
                                  {igDisplay}
                                </span>
                              )}
                            </div>
                            {lead.whatsappReplied && lead.lastReplyText && (
                              <div className="lead-reply-snippet">
                                <MessageCircle size={12} />{" "}
                                <strong>Reply:</strong> &ldquo;{lead.lastReplyText}&rdquo;
                              </div>
                            )}
                            {lead.crmNotes && (
                              <p className="lead-crm-note-preview" title={lead.crmNotes}>
                                Note: {lead.crmNotes}
                              </p>
                            )}
                            {lead.smsError &&
                              ["failed", "retrying", "uncertain"].includes(lead.smsStatus || "") && (
                                <p className="saved-sms-error-line">
                                  SMS: {lead.smsError}
                                </p>
                              )}
                          </div>
                        </div>
                        <div className="saved-lead-dock">
                          <div className="saved-channel-group">
                            {isLeadConnected(lead) ? (
                              <span className="saved-ch-state done">
                                <Check size={12} strokeWidth={2.4} /> WA Sent
                              </span>
                            ) : lead.contactStatus === "uncertain" ? (
                              <span className="saved-ch-state warn" title="Check WhatsApp before retrying">
                                Check WA
                              </span>
                            ) : ACTIVE_CONTACT_STATUSES.has(lead.contactStatus || "") ||
                              Boolean(lead.contactInProgress && lead.contactJobId) ? (
                              <span className="saved-ch-state pending">WA Sending…</span>
                            ) : (
                              <button
                                type="button"
                                className={`saved-ch-btn macos-control${lead.contactStatus === "failed" ? " retry" : " primary-ch"}`}
                                onClick={() =>
                                  contactLead(
                                    lead.name,
                                    lead.phone,
                                    lead.id,
                                    lead.location,
                                  )
                                }
                                disabled={
                                  !whatsappConnected ||
                                  !lead.phone ||
                                  isRowWhatsAppBusy
                                }
                                title={
                                  !whatsappConnected
                                    ? "Connect WhatsApp first"
                                    : !lead.phone
                                      ? "Phone number unavailable"
                                      : "Queue personalized WhatsApp message"
                                }
                              >
                                <WhatsAppGlyph size={13} />
                                {isRowWhatsAppBusy
                                  ? "Queueing…"
                                  : lead.contactStatus === "failed"
                                    ? "Retry WA"
                                    : "WhatsApp"}
                              </button>
                            )}

                            {isLeadSmsSent(lead) ? (
                              <span className="saved-ch-state done">
                                <Check size={12} strokeWidth={2.4} /> SMS Sent
                              </span>
                            ) : lead.smsStatus === "uncertain" ? (
                              <span className="saved-ch-state warn" title="Check Google Messages on your phone before retrying">
                                Check Phone
                              </span>
                            ) : ACTIVE_CONTACT_STATUSES.has(lead.smsStatus || "") ||
                              Boolean(lead.smsInProgress && lead.smsJobId) ? (
                              <span className="saved-ch-state pending">
                                {lead.smsStatus === "sending" || lead.smsStatus === "running"
                                  ? "SMS Sending…"
                                  : "SMS Queued…"}
                              </span>
                            ) : (
                              <button
                                type="button"
                                className={`saved-ch-btn macos-control${lead.smsStatus === "failed" ? " retry" : ""}`}
                                onClick={() => void sendSmsToLead(lead)}
                                disabled={!lead.phone || isRowSmsBusy}
                                title={
                                  !lead.phone
                                    ? "Phone number unavailable"
                                    : lead.smsError
                                      ? lead.smsError
                                      : smsIntegration.configured || googleMessagesQuota.linked
                                        ? `Send SMS via ${smsIntegration.provider === "google_messages" || googleMessagesQuota.linked ? `Google Messages (${googleMessagesQuota.remainingToday} remaining today)` : smsIntegration.provider.toUpperCase()}`
                                        : "Link Google Messages or SMS gateway in Settings -> Integrations"
                                }
                              >
                                <MessageSquare size={12.5} strokeWidth={1.9} aria-hidden="true" />
                                {isRowSmsBusy
                                  ? "Queueing…"
                                  : lead.smsStatus === "failed"
                                    ? "Retry SMS"
                                    : "SMS"}
                              </button>
                            )}

                            <button
                              type="button"
                              className={`saved-ch-btn macos-control${isLeadEmailSent(lead) ? " emailed" : ""}`}
                              onClick={() => void sendEmailToLead(lead)}
                              disabled={!lead.email || isRowEmailBusy}
                              title={
                                !lead.email
                                  ? "Email address unavailable"
                                  : emailIntegration.configured
                                    ? `Send email via ${emailIntegration.fromEmail}`
                                    : "Configure your sender email in Settings -> Integrations"
                              }
                            >
                              {isLeadEmailSent(lead) ? (
                                <Check size={12} strokeWidth={2.4} aria-hidden="true" />
                              ) : (
                                <Mail size={12.5} strokeWidth={1.9} aria-hidden="true" />
                              )}
                              {isRowEmailBusy
                                ? "Sending…"
                                : isLeadEmailSent(lead)
                                  ? "Emailed"
                                  : "Email"}
                            </button>

                            {isLeadFollowed(lead) ? (
                              <span className="saved-ch-state done">
                                <Check size={12} strokeWidth={2.4} />{" "}
                                {lead.instagramStatus === "requested" ? "Requested" : "Followed"}
                              </span>
                            ) : ACTIVE_FOLLOW_STATUSES.has(lead.instagramStatus || "") ||
                              Boolean(lead.instagramInProgress && lead.instagramJobId) ? (
                              <span
                                className="saved-ch-state pending"
                                title="Queued sequentially with an anti-spam delay between follows"
                              >
                                {lead.instagramStatus === "running" ? "Following…" : "IG Queued…"}
                              </span>
                            ) : (
                              <button
                                type="button"
                                className={`saved-ch-btn macos-control${lead.instagramStatus === "failed" ? " retry" : ""}`}
                                onClick={() => void followLeadViaQueue(lead)}
                                disabled={!lead.instagram || followingLeadId !== null}
                                title={
                                  !lead.instagram
                                    ? "Instagram profile unavailable"
                                    : lead.instagramStatus === "failed" && lead.instagramError
                                      ? lead.instagramError
                                      : instagramIntegration.connected
                                        ? `Follow directly from ${instagramIntegration.displayHandle} (${instagramFollowQuota.usedToday}/${instagramFollowQuota.dailyLimit} today)`
                                        : "Connect your Instagram account to auto-follow"
                                }
                              >
                                <InstagramGlyph size={12.5} />
                                {followingLeadId === lead.id
                                  ? "Queueing…"
                                  : lead.instagramStatus === "failed"
                                    ? "Retry IG"
                                    : "Follow"}
                              </button>
                            )}
                          </div>
                          <span className="saved-dock-divider" aria-hidden="true" />
                          <div className="saved-util-group">
                            <button
                              type="button"
                              className={`saved-ch-btn crm-btn macos-control${hasCrmMeta ? " has-meta" : ""}`}
                              onClick={() => setCrmModalLead(lead)}
                              title="Open CRM stage, notes, call logger & follow-up date"
                            >
                              CRM
                            </button>
                            <div className="lead-more-menu-wrap">
                              <button
                                type="button"
                                className="saved-more-btn macos-control"
                                aria-label="More lead actions"
                                onClick={() =>
                                  setOpenLeadMenuId((current) =>
                                    current === lead.id ? null : lead.id,
                                  )
                                }
                              >
                                ⋯
                              </button>
                              {openLeadMenuId === lead.id && (
                                <div className="lead-more-popover" role="menu">
                                  {lead.instagram && (
                                    <button
                                      type="button"
                                      role="menuitem"
                                      onClick={() => {
                                        setOpenLeadMenuId(null);
                                        openLeadInstagramProfile(lead.instagram);
                                      }}
                                    >
                                      <InstagramGlyph size={13} /> Open Instagram profile
                                    </button>
                                  )}
                                  {lead.website && (
                                    <button
                                      type="button"
                                      role="menuitem"
                                      onClick={() => {
                                        setOpenLeadMenuId(null);
                                        window.open(
                                          /^https?:\/\//i.test(lead.website || "")
                                            ? lead.website || ""
                                            : `https://${lead.website}`,
                                          "_blank",
                                          "noopener,noreferrer",
                                        );
                                      }}
                                    >
                                      <Globe size={13} strokeWidth={1.8} /> Visit website
                                    </button>
                                  )}
                                  {lead.phone && (
                                    <button
                                      type="button"
                                      role="menuitem"
                                      onClick={() => {
                                        setOpenLeadMenuId(null);
                                        void copyLeadValue(lead.phone || "", "Phone number");
                                      }}
                                    >
                                      <Copy size={13} strokeWidth={1.8} /> Copy phone number
                                    </button>
                                  )}
                                  {lead.email && (
                                    <button
                                      type="button"
                                      role="menuitem"
                                      onClick={() => {
                                        setOpenLeadMenuId(null);
                                        void copyLeadValue(lead.email || "", "Email address");
                                      }}
                                    >
                                      <Copy size={13} strokeWidth={1.8} /> Copy email
                                    </button>
                                  )}
                                  {igDisplay && (
                                    <button
                                      type="button"
                                      role="menuitem"
                                      onClick={() => {
                                        setOpenLeadMenuId(null);
                                        void copyLeadValue(igDisplay, "Instagram ID");
                                      }}
                                    >
                                      <Copy size={13} strokeWidth={1.8} /> Copy Instagram
                                    </button>
                                  )}
                                  <div className="lead-menu-divider" role="separator" />
                                  {telHref && (
                                    <button
                                      type="button"
                                      role="menuitem"
                                      onClick={() => {
                                        setOpenLeadMenuId(null);
                                        void quickUpdateLeadsCrm(
                                          [lead.id],
                                          { lastCallOutcome: "connected", logCall: true },
                                          "Opening phone dialer…",
                                        );
                                        window.location.href = telHref;
                                      }}
                                    >
                                      <Phone size={13} strokeWidth={1.8} /> Call now
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    role="menuitem"
                                    onClick={() => {
                                      setOpenLeadMenuId(null);
                                      setCrmModalLead(lead);
                                    }}
                                  >
                                    <Calendar size={13} strokeWidth={1.8} /> Edit CRM & Follow-up
                                  </button>
                                  <button
                                    type="button"
                                    role="menuitem"
                                    onClick={() => {
                                      setOpenLeadMenuId(null);
                                      void quickUpdateLeadsCrm(
                                        [lead.id],
                                        { crmStage: "won", markReplyRead: true },
                                        `${lead.name} marked as Deal Won.`,
                                      );
                                    }}
                                  >
                                    <Check size={13} strokeWidth={1.8} /> Mark Deal Won
                                  </button>
                                  {!isTelecallerSeat && (
                                    <>
                                      <div className="lead-menu-divider" role="separator" />
                                      <button
                                        type="button"
                                        role="menuitem"
                                        className="lead-menu-danger"
                                        onClick={() => {
                                          setOpenLeadMenuId(null);
                                          setDeleteConfirmLeadIds([lead.id]);
                                        }}
                                      >
                                        <Trash2 size={13} strokeWidth={1.8} /> Delete lead
                                      </button>
                                    </>
                                  )}
                                </div>
                              )}
                            </div>
                          </div>
                        </div>
                      </div>
                      );
                    })}
                    {savedLeads.length > 0 && filteredSavedLeads.length === 0 && (
                      <div className="empty-state macos-card">
                        <strong>No matching saved leads</strong>
                        <small>
                          Try clearing your search or switching back to All saved leads.
                        </small>
                        <button
                          className="primary-button macos-control"
                          type="button"
                          onClick={() => {
                            setSavedLeadSearch("");
                            setSavedLeadFilter("all");
                            setSavedLeadCategory("all");
                            setSavedLeadStageFilter("all");
                            setSavedPage(1);
                          }}
                        >
                          Show all saved leads <span>→</span>
                        </button>
                      </div>
                    )}
                    {filteredSavedLeads.length > 25 && (
                      <div className="saved-pagination-bar macos-card">
                        <div className="pagination-info">
                          Page {safeSavedPage} of {savedTotalPages} · Showing {paginatedSavedLeads.length} of{" "}
                          {filteredSavedLeads.length}
                        </div>
                        <div className="pagination-controls">
                          <select
                            className="macos-input pagination-size-select"
                            value={savedPageSize}
                            onChange={(e) => {
                              setSavedPageSize(Number(e.target.value));
                              setSavedPage(1);
                            }}
                            aria-label="Leads per page"
                          >
                            <option value={25}>25 / page</option>
                            <option value={50}>50 / page</option>
                            <option value={100}>100 / page</option>
                            <option value={0}>Show All</option>
                          </select>
                          <button
                            type="button"
                            className="text-button macos-control"
                            disabled={safeSavedPage <= 1 || savedPageSize === 0}
                            onClick={() => setSavedPage((p) => Math.max(1, p - 1))}
                          >
                            ← Prev
                          </button>
                          <button
                            type="button"
                            className="text-button macos-control"
                            disabled={safeSavedPage >= savedTotalPages || savedPageSize === 0}
                            onClick={() => setSavedPage((p) => Math.min(savedTotalPages, p + 1))}
                          >
                            Next →
                          </button>
                        </div>
                      </div>
                    )}
                    {savedLeads.length === 0 && (
                      <div className="empty-state macos-card">
                        <strong>No saved leads yet</strong>
                        <small>
                          {availableLeads.length > 0
                            ? `${availableLeads.length} available lead${availableLeads.length === 1 ? " is" : "s are"} ready in Find leads — unlock any lead for ₹1 to save it here.`
                            : "Run discovery in Find leads and unlock prospects for ₹1 to save them here."}
                        </small>
                        <button
                          className="primary-button macos-control"
                          type="button"
                          onClick={() => changeSection("Find leads")}
                        >
                          {availableLeads.length > 0 ? "Browse available leads" : "Go to Find leads"} <span>→</span>
                        </button>
                      </div>
                    )}
                  </div>
                </section>
              </SavedLeadsPage>
            )}
            {activeNav === "Wallet" && (
              <WalletPage>
                <section className="page-panel wallet-panel">
                  <div className="wallet-hero macos-card">
                    <div>
                      <span className="panel-kicker">Your wallet</span>
                      <h2 className="wallet-balance-amount">
                        ₹{balance.toLocaleString("en-IN")}
                      </h2>
                      <p>Available balance · ₹1 per qualified lead</p>
                    </div>
                    <span className="wallet-orb" aria-hidden="true">
                      <WalletGlyph size={23} />
                    </span>
                  </div>
                  {insufficientBalanceMessage && (
                    <div className="insufficient-balance-banner macos-card" role="alert">
                      <div>
                        <strong>Insufficient wallet balance</strong>
                        <p>{insufficientBalanceMessage}</p>
                      </div>
                      <button
                        type="button"
                        className="text-button macos-control"
                        onClick={() => setInsufficientBalanceMessage("")}
                      >
                        Dismiss
                      </button>
                    </div>
                  )}
                  <div className="wallet-grid">
                    {phoneVerified && (
                      <div className="wallet-card macos-card phone-verification-card verified">
                        <div className="phone-verified-row">
                          <span className="phone-card-icon verified" aria-hidden="true">
                            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                              <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.127.96.361 1.903.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.907.339 1.85.573 2.81.7A2 2 0 0 1 22 16.92z" />
                            </svg>
                          </span>
                          <div className="phone-card-intro">
                            <div className="phone-card-badges">
                              <span className="phone-status-pill verified">Linked ✓</span>
                            </div>
                            <h3 className="phone-card-title">
                              {formatPhoneForDisplay(phoneE164)}
                            </h3>
                            <p className="phone-card-desc">
                              {firstRechargeBonusClaimed
                                ? "Mobile verification complete · ₹10 first-recharge bonus credited."
                                : "Eligible accounts receive a one-time ₹10 bonus after their first captured recharge of at least ₹100."}
                            </p>
                          </div>
                        </div>
                        <span className="phone-verified-seal">
                          {firstRechargeBonusClaimed ? "₹10 bonus credited" : "Recharges unlocked"}
                        </span>
                      </div>
                    )}
                    {!phoneVerified && (
                      <div
                        className="wallet-card macos-card phone-verification-card"
                      >
                        <div className="phone-verified-row">
                          <span className="phone-card-icon" aria-hidden="true">
                            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
                              <rect x="5" y="2" width="14" height="20" rx="2" ry="2" />
                              <line x1="12" y1="18" x2="12.01" y2="18" />
                            </svg>
                          </span>
                          <div className="phone-card-intro">
                            <div className="phone-card-badges">
                              <span
                                className={`phone-status-pill${phoneOtpSent ? " otp-sent" : ""}`}
                              >
                                {phoneOtpSent
                                  ? "Step 2 of 2 · Enter OTP"
                                  : "Step 1 of 2 · ₹10 Bonus"}
                              </span>
                            </div>
                            <h3 className="phone-card-title">
                              {phoneOtpSent
                                ? "Verify 6-digit SMS OTP"
                                : "Verify your phone for the first-recharge bonus"}
                            </h3>
                            <p className="phone-card-desc">
                              {phoneOtpSent ? (
                                <>
                                  Enter the 6-digit verification code sent to{" "}
                                  <strong>
                                    {formatPhoneForDisplay(phoneOtpSentTo || phoneInput)}
                                  </strong>
                                  .
                                </>
                              ) : (
                                "Verify an Indian mobile number (+91) to unlock wallet recharges and qualify for a one-time ₹10 bonus on your first ₹100+ top-up."
                              )}
                            </p>
                          </div>
                        </div>

                        <div className="phone-card-workspace">
                          {!phoneOtpSent ? (
                            <form className="phone-number-form" onSubmit={sendPhoneOtp}>
                              <div className="phone-input-field">
                                <span className="phone-prefix-chip" aria-hidden="true">
                                  {phoneInput.trim().startsWith("+") ? "IN" : "+91"}
                                </span>
                                <input
                                  className="macos-input phone-number-input"
                                  aria-label="Indian mobile number"
                                  autoComplete="tel"
                                  inputMode="tel"
                                  placeholder="98765 43210"
                                  required
                                  type="tel"
                                  value={phoneInput}
                                  onChange={(event) => {
                                    setPhoneInput(event.target.value);
                                    if (phoneVerificationError) setPhoneVerificationError("");
                                  }}
                                />
                              </div>
                              <button
                                className="primary-button macos-control phone-send-button"
                                disabled={phoneVerificationLoading}
                                type="submit"
                              >
                                {phoneVerificationLoading ? (
                                  "Sending OTP..."
                                ) : (
                                  <>
                                    Send OTP <span aria-hidden="true">→</span>
                                  </>
                                )}
                              </button>
                            </form>
                          ) : (
                            <>
                              <form className="phone-otp-form" onSubmit={verifyPhoneOtp}>
                                <input
                                  autoFocus
                                  className="macos-input phone-otp-input"
                                  aria-label="6-digit OTP verification code"
                                  autoComplete="one-time-code"
                                  inputMode="numeric"
                                  maxLength={6}
                                  pattern="[0-9]{6}"
                                  placeholder="Enter 6-digit OTP"
                                  required
                                  type="text"
                                  value={phoneOtp}
                                  onChange={(event) => {
                                    setPhoneOtp(normalizeOtpCode(event.target.value));
                                    if (phoneVerificationError) setPhoneVerificationError("");
                                  }}
                                />
                                <button
                                  className="primary-button macos-control phone-verify-button"
                                  disabled={phoneVerificationLoading || !isValidOtpCode(phoneOtp)}
                                  type="submit"
                                >
                                  {phoneVerificationLoading ? (
                                    "Verifying..."
                                  ) : (
                                    <>
                                      Verify phone <span aria-hidden="true">✓</span>
                                    </>
                                  )}
                                </button>
                              </form>
                              <div className="phone-otp-meta">
                                <button
                                  type="button"
                                  className="phone-link-action"
                                  disabled={phoneVerificationLoading || phoneResendCooldown > 0}
                                  onClick={() => void sendPhoneOtp()}
                                >
                                  {phoneResendCooldown > 0
                                    ? `Resend OTP in ${phoneResendCooldown}s`
                                    : "Resend OTP"}
                                </button>
                                <span className="phone-meta-dot" aria-hidden="true">
                                  ·
                                </span>
                                <button
                                  type="button"
                                  className="phone-link-action"
                                  disabled={phoneVerificationLoading}
                                  onClick={resetPhoneOtpFlow}
                                >
                                  Change number
                                </button>
                              </div>
                            </>
                          )}

                          {!phoneOtpSent && !phoneVerificationError && (
                            <span className="phone-card-hint">
                              Instant SMS OTP via Firebase · One account per mobile number
                            </span>
                          )}
                          {phoneVerificationMessage && !phoneVerificationError && (
                            <p className="phone-otp-success" role="status">
                              {phoneVerificationMessage}
                            </p>
                          )}
                          {phoneVerificationError && (
                            <p className="auth-error phone-card-error" role="alert">
                              {phoneVerificationError}
                            </p>
                          )}
                          {!phonePopupOpen && (
                            <div
                              ref={phoneRecaptchaContainerRef}
                              id="phone-otp-recaptcha"
                              className="phone-recaptcha-slot"
                            />
                          )}
                        </div>
                      </div>
                    )}
                    <div className="wallet-card macos-card bonus-card">
                      <span>First-recharge bonus</span>
                      <strong className="wallet-bonus-amount">
                        {firstRechargeBonusClaimed ? "₹10 ✓" : "₹10"}
                      </strong>
                      <small>
                        {firstRechargeBonusClaimed
                          ? "₹10 bonus credited after mobile verification and first ₹100+ recharge."
                          : phoneVerified
                            ? "Mobile verified ✓ · Complete your first ₹100+ recharge to unlock the ₹10 bonus."
                            : "Requires BOTH mobile verification and your first ₹100+ recharge."}
                      </small>
                    </div>
                    <form
                      className="wallet-card macos-card recharge-card"
                      onSubmit={startTopUp}
                    >
                      <span>Recharge wallet</span>
                      <div>
                        <input
                          className="macos-input"
                          min="100"
                          max="10000"
                          step="1"
                          type="number"
                          value={topUpAmount}
                          onChange={(event) =>
                            setTopUpAmount(Number(event.target.value))
                          }
                        />
                        <button
                          className="primary-button macos-control"
                          disabled={paymentLoading}
                        >
                          {paymentLoading ? "Loading..." : "Add money"}{" "}
                          <span>→</span>
                        </button>
                      </div>
                      <small>
                        {phoneVerified
                          ? "Phone verified ✓ · ₹100 minimum"
                          : "Verify your phone first · ₹100 minimum"}
                      </small>
                    </form>
                    <form
                      className="wallet-card macos-card coupon-card"
                      onSubmit={redeemCoupon}
                    >
                      <span>Have a recharge coupon?</span>
                      <div>
                        <input
                          className="macos-input"
                          required
                          value={couponCode}
                          onChange={(event) => {
                            setCouponCode(event.target.value.toUpperCase());
                            setCouponApplied(false);
                          }}
                          placeholder="LEADLY10"
                        />
                        <button
                          className="text-button macos-control"
                          disabled={couponLoading}
                        >
                          {couponLoading ? "Checking..." : "Apply"}
                        </button>
                      </div>
                      <small>
                        LEAD100 adds ₹100 to your wallet once per verified email.
                        LEADLY10 gives 10% off a recharge.
                      </small>
                      {couponMessage && (
                        <em className="coupon-message">{couponMessage}</em>
                      )}
                    </form>
                    <ReferralWalletCard
                      referral={referralSummary}
                      applying={referralApplying}
                      onApplyCode={applyReferralCodeHandler}
                      onCopyCode={copyLeadValue}
                    />
                  </div>
                  {paymentError && <p className="auth-error">{paymentError}</p>}
                  <div className="history-card panel wallet-activity-card macos-card">
                    <div className="panel-heading compact">
                      <div>
                        <span className="panel-kicker">Wallet activity</span>
                        <h2>Transaction history</h2>
                      </div>
                    </div>{" "}
                    <div className="history-list">
                      {walletHistory.map((item, index) => {
                        if (!item) return null;
                        const debit = isDebitTransaction(item);
                        const detail = formatHistoryDetail(item);
                        return (
                          <div key={item?.id || `${item.type}-${index}`}>
                            <span
                              className={`activity-dot ${debit ? "red" : "green"}`}
                            >
                              {debit ? "−" : "✓"}
                            </span>
                            <span>
                              <strong>
                                {historyLabel(item.type)}
                                {detail ? ` · ${detail}` : ""}
                              </strong>
                              <small>
                                {formatHistoryTimestamp(item)}
                                {typeof item.balanceAfter === "number"
                                  ? ` · Bal ₹${formatHistoryRupees(item.balanceAfter)}`
                                  : ""}
                              </small>
                            </span>
                            <b className={debit ? "debit" : "credit"}>
                              {debit ? "−" : "+"} ₹{formatHistoryRupees(item.amount)}
                            </b>
                            {!debit && Number(item.amount) > 0 && item.id && (
                              <button
                                type="button"
                                className="text-button macos-control invoice-row-btn"
                                title="View / Print GST Tax Invoice"
                                onClick={() => void downloadGstInvoice(item.id || "")}
                              >
                                <FileText size={13} /> Invoice
                              </button>
                            )}
                          </div>
                        );
                      })}
                      {walletHistory.length === 0 && (
                        <p className="history-empty">
                          Your wallet transactions will appear here.
                        </p>
                      )}
                    </div>
                  </div>
                </section>
              </WalletPage>
            )}
            {activeNav === "Settings" && (
              <SettingsPage>
                <section className="page-panel">
                  <div className="page-hero settings-hero macos-card">
                    <span className="panel-kicker">Workspace settings</span>
                    <h2>Make LeadGlut work your way.</h2>
                    <p>
                      Manage your profile, outreach templates and client
                      integrations from one place.
                    </p>
                    <div className="settings-tabs" role="tablist" aria-label="Settings sections">
                      <button
                        type="button"
                        role="tab"
                        aria-selected={settingsTab === "general"}
                        className={settingsTab === "general" ? "settings-tab macos-control active" : "settings-tab macos-control"}
                        onClick={() => setSettingsTab("general")}
                      >
                        General
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={settingsTab === "outreach"}
                        className={settingsTab === "outreach" ? "settings-tab macos-control active" : "settings-tab macos-control"}
                        onClick={() => setSettingsTab("outreach")}
                      >
                        Outreach
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={settingsTab === "integrations"}
                        className={settingsTab === "integrations" ? "settings-tab macos-control active" : "settings-tab macos-control"}
                        onClick={() => setSettingsTab("integrations")}
                      >
                        Integrations
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={settingsTab === "billing"}
                        className={settingsTab === "billing" ? "settings-tab macos-control active" : "settings-tab macos-control"}
                        onClick={() => setSettingsTab("billing")}
                      >
                        Team & Billing
                      </button>
                    </div>
                  </div>
                  {settingsTab === "general" && (
                    <div className="settings-grid">
                      <div className="settings-card macos-card">
                        <span className="panel-kicker">Profile</span>
                        <h3>Personal details</h3>
                        <div className="profile-picker-row">
                          <span className="profile-avatar-preview" aria-hidden="true">
                            {renderProfileAvatar(34)}
                          </span>
                          <div className="profile-picker-copy">
                            <strong>Business / profile picture</strong>
                            <small>PNG, JPEG, or WebP. Shown in your workspace and avatar.</small>
                            <div className="profile-picker-actions">
                              <input
                                ref={profileFileInputRef}
                                type="file"
                                accept="image/png,image/jpeg,image/webp,image/gif"
                                hidden
                                onChange={(event) => void handleProfilePhotoUpload(event)}
                              />
                              <button
                                type="button"
                                className="text-button macos-control"
                                disabled={profileSaving}
                                onClick={() => profileFileInputRef.current?.click()}
                              >
                                {profileSaving
                                  ? "Updating…"
                                  : profilePhotoUrl
                                    ? "Change picture"
                                    : "Upload picture"}
                              </button>
                              {profilePhotoUrl && (
                                <button
                                  type="button"
                                  className="text-button macos-control profile-remove-button"
                                  disabled={profileSaving}
                                  onClick={() => void updateProfilePhoto(null)}
                                >
                                  Remove
                                </button>
                              )}
                            </div>
                          </div>
                        </div>
                        <label>
                          Business name
                          <div className="business-name-field">
                            <input
                              className="macos-input"
                              placeholder="Set your business or studio name"
                              value={businessNameInput}
                              onChange={(event) => setBusinessNameInput(event.target.value)}
                              maxLength={80}
                            />
                            {(businessName || businessNameInput.trim()) && (
                              <button
                                type="button"
                                className="text-button macos-control profile-remove-button"
                                disabled={profileSaving}
                                onClick={() => void saveProfileDetails(null)}
                              >
                                Remove
                              </button>
                            )}
                          </div>
                        </label>
                        <label>
                          Full name
                          <input
                            className="macos-input"
                            value={profileNameInput}
                            onChange={(event) => setProfileNameInput(event.target.value)}
                            maxLength={80}
                          />
                        </label>
                        <label>
                          Email address
                          <input
                            className="macos-input"
                            defaultValue={auth.currentUser?.email ?? ""}
                            readOnly
                          />
                        </label>
                        {profileError && <p className="auth-error">{profileError}</p>}
                        <button
                          type="button"
                          className="primary-button macos-control"
                          disabled={profileSaving}
                          onClick={() => void saveProfileDetails()}
                        >
                          {profileSaving ? "Saving…" : "Save changes"} <span>→</span>
                        </button>
                      </div>
                      <div className="settings-card macos-card">
                        <span className="panel-kicker">Preferences</span>
                        <h3>Stay in the loop</h3>
                        <label className="toggle-row">
                          <span>
                            <strong>Lead alerts</strong>
                            <small>Get notified when a new lead matches.</small>
                          </span>
                          <input type="checkbox" defaultChecked />
                        </label>
                        <label className="toggle-row">
                          <span>
                            <strong>Weekly digest</strong>
                            <small>A simple summary of your progress.</small>
                          </span>
                          <input type="checkbox" defaultChecked />
                        </label>
                        <label className="toggle-row">
                          <span>
                            <strong>Product updates</strong>
                            <small>News and improvements from LeadGlut.</small>
                          </span>
                          <input type="checkbox" />
                        </label>
                      </div>
                    </div>
                  )}
                  {settingsTab === "billing" && (
                    <div className="settings-grid">
                      {!isTelecallerSeat && (
                        <BillingGstinCard
                          key={`${billingCompany}-${billingGstin}`}
                          billingCompany={billingCompany}
                          gstin={billingGstin}
                          billingAddress={billingAddress}
                          saving={billingSaving}
                          onSave={saveBillingGstinDetails}
                        />
                      )}
                      <TeamManagementCard
                        members={teamMembers}
                        loading={teamLoading}
                        isSubAccount={workspaceContext.isSubAccount}
                        workspaceRole={workspaceContext.role}
                        ownerBusinessName={workspaceContext.ownerBusinessName}
                        onInvite={inviteTeamMember}
                        onRemove={revokeTeamMember}
                      />
                    </div>
                  )}
                  {settingsTab === "outreach" && (() => {
                    const sampleLead: Lead = savedLeads[0] || {
                      id: "sample-lead",
                      name: "Sharma Medical Store",
                      phone: "+919876543210",
                      location: "Lucknow",
                      category: "Medical",
                    };
                    return (
                    <div className="outreach-settings-wrap">
                      <div className="outreach-subnav macos-card" role="tablist" aria-label="Outreach configuration sections">
                        {(
                          [
                            ["whatsapp", "WhatsApp Pitch"],
                            ["sms", "SMS Pitch"],
                            ["email", "Email Pitch"],
                            ["library", `Category Presets (${userTemplates.length})`],
                            ["automation", "Automation & Follow-Ups"],
                          ] as const
                        ).map(([key, label]) => (
                          <button
                            key={key}
                            type="button"
                            role="tab"
                            aria-selected={outreachSubTab === key}
                            className={`outreach-subtab macos-control${outreachSubTab === key ? " active" : ""}`}
                            onClick={() => setOutreachSubTab(key)}
                          >
                            {label}
                          </button>
                        ))}
                      </div>

                      {outreachSubTab === "whatsapp" && (
                        <div className="settings-card macos-card outreach-composer-card">
                          <span className="panel-kicker">Channel 1 · WhatsApp</span>
                          <h3>Default WhatsApp Message</h3>
                          <p>Edit the pitch sent when clicking Connect or batch WhatsApp in Saved leads.</p>
                          <div className="outreach-composer-split">
                            <div className="outreach-composer-left">
                              <div className="variable-chips-row">
                                <span>Insert variable:</span>
                                {["<B_Name>", "<Location>", "<Number>", "<Name>"].map((tag) => (
                                  <button
                                    key={tag}
                                    type="button"
                                    className="variable-chip-btn"
                                    onClick={() => insertPlaceholder("whatsapp", tag)}
                                  >
                                    + {tag}
                                  </button>
                                ))}
                              </div>
                              <label>
                                Message Text (*bold* supported)
                                <textarea
                                  className="macos-input"
                                  value={whatsappTemplate}
                                  onChange={(event) => setWhatsappTemplate(event.target.value)}
                                  rows={7}
                                />
                              </label>
                              <div className="required-attribution">
                                <span>Required Footer</span>
                                <strong>Powered by LeadGlut</strong>
                                <small>Appended automatically on delivery.</small>
                              </div>
                              <button
                                className="primary-button macos-control"
                                type="button"
                                onClick={() => saveDefaultChannelPitch("whatsapp")}
                              >
                                Save WhatsApp Pitch <span>→</span>
                              </button>
                            </div>
                            <div className="outreach-preview-box">
                              <div className="outreach-preview-head">
                                <strong>Live Customer Output</strong>
                                <small>Sample: {sampleLead.name}</small>
                              </div>
                              <pre className="outreach-preview-bubble">
                                {renderWhatsAppTemplate(whatsappTemplate, sampleLead)}
                              </pre>
                            </div>
                          </div>
                        </div>
                      )}

                      {outreachSubTab === "sms" && (
                        <div className="settings-card macos-card outreach-composer-card">
                          <span className="panel-kicker">Channel 2 · Direct SMS</span>
                          <h3>Default SMS Message</h3>
                          <p>Sent through your linked Google Messages phone or SMS gateway.</p>
                          <div className="outreach-composer-split">
                            <div className="outreach-composer-left">
                              <div className="variable-chips-row">
                                <span>Insert variable:</span>
                                {["<B_Name>", "<Location>", "<Number>", "<Name>"].map((tag) => (
                                  <button
                                    key={tag}
                                    type="button"
                                    className="variable-chip-btn"
                                    onClick={() => insertPlaceholder("sms", tag)}
                                  >
                                    + {tag}
                                  </button>
                                ))}
                              </div>
                              <label>
                                SMS Body
                                <textarea
                                  className="macos-input"
                                  value={smsTemplateBody}
                                  onChange={(event) => setSmsTemplateBody(event.target.value)}
                                  rows={7}
                                />
                              </label>
                              {(() => {
                                const hasUnicodeSms = /[^\x20-\x7E\r\n]/.test(smsTemplateBody);
                                const len = smsTemplateBody.trim().length;
                                const perSeg = hasUnicodeSms ? (len > 70 ? 67 : 70) : (len > 160 ? 153 : 160);
                                const segments = len > 0 ? Math.ceil(len / perSeg) : 0;
                                return (
                                  <p
                                    className="panel-note"
                                    style={{
                                      margin: "0",
                                      fontSize: "11.5px",
                                      color: len > 450 ? "#9a4c12" : "#64748b",
                                    }}
                                  >
                                    {len} chars · ~{segments} {hasUnicodeSms ? "Unicode" : "standard"} SMS segment{segments === 1 ? "" : "s"}.
                                    {len > 450
                                      ? " Tip: Shorter plain ASCII SMS (<450 chars) delivers most reliably on Indian carriers."
                                      : ""}
                                  </p>
                                );
                              })()}
                              <button
                                className="primary-button macos-control"
                                type="button"
                                onClick={() => saveDefaultChannelPitch("sms")}
                              >
                                Save SMS Pitch <span>→</span>
                              </button>
                            </div>
                            <div className="outreach-preview-box">
                              <div className="outreach-preview-head">
                                <strong>Live Customer Output</strong>
                                <small>Sample: {sampleLead.name}</small>
                              </div>
                              <pre className="outreach-preview-bubble">
                                {renderSmsTemplate(smsTemplateBody, sampleLead)}
                              </pre>
                            </div>
                          </div>
                        </div>
                      )}

                      {outreachSubTab === "email" && (
                        <div className="settings-card macos-card outreach-composer-card">
                          <span className="panel-kicker">Channel 3 · Email Outreach</span>
                          <h3>Default Email Subject & Body</h3>
                          <p>Sent through your verified SMTP mailbox configured in Integrations.</p>
                          <div className="outreach-composer-split">
                            <div className="outreach-composer-left">
                              <div className="variable-chips-row">
                                <span>Insert variable:</span>
                                {["<B_Name>", "<Location>", "<Name>"].map((tag) => (
                                  <button
                                    key={tag}
                                    type="button"
                                    className="variable-chip-btn"
                                    onClick={() => insertPlaceholder("email", tag)}
                                  >
                                    + {tag}
                                  </button>
                                ))}
                              </div>
                              <label>
                                Subject Line
                                <input
                                  className="macos-input"
                                  value={emailTemplateSubject}
                                  onChange={(event) => setEmailTemplateSubject(event.target.value)}
                                />
                              </label>
                              <label>
                                Email Body
                                <textarea
                                  className="macos-input"
                                  value={emailTemplateBody}
                                  onChange={(event) => setEmailTemplateBody(event.target.value)}
                                  rows={7}
                                />
                              </label>
                              <button
                                className="primary-button macos-control"
                                type="button"
                                onClick={() => saveDefaultChannelPitch("email")}
                              >
                                Save Email Pitch <span>→</span>
                              </button>
                            </div>
                            <div className="outreach-preview-box">
                              <div className="outreach-preview-head">
                                <strong>Live Customer Output</strong>
                                <small>Sample: {sampleLead.name}</small>
                              </div>
                              {(() => {
                                const rendered = renderEmailForLead(sampleLead);
                                return (
                                  <>
                                    <div className="outreach-preview-subject">
                                      <strong>Subject:</strong> {rendered.subject}
                                    </div>
                                    <pre className="outreach-preview-bubble">{rendered.text}</pre>
                                  </>
                                );
                              })()}
                            </div>
                          </div>
                        </div>
                      )}

                      {(outreachSubTab === "library" || outreachSubTab === "automation") && (
                        <OutreachTemplatesPanel
                          key={`${outreachSubTab}-${automationSettings.smartFallbackEnabled}-${automationSettings.autoSequenceEnabled}-${automationSettings.respectSendWindow}-${automationSettings.lowBalanceAlertRupees}`}
                          mode={outreachSubTab === "library" ? "library" : "automation"}
                          templates={userTemplates}
                          automation={automationSettings}
                          savingTemplate={savingTemplate}
                          savingAutomation={savingAutomation}
                          isTelecaller={isTelecallerSeat}
                          onSaveTemplate={saveOutreachTemplateItem}
                          onDeleteTemplate={deleteOutreachTemplateItem}
                          onSaveAutomation={saveOutreachAutomationRules}
                        />
                      )}
                    </div>
                    );
                  })()}
                  {settingsTab === "integrations" && (
                    <div className="settings-integrations-grid">
                      <div className="integration-selector-grid" role="tablist" aria-label="Integration channels">
                        <button
                          type="button"
                          role="tab"
                          aria-selected={activeIntegrationPanel === "whatsapp"}
                          className={`integration-selector-tile macos-control${activeIntegrationPanel === "whatsapp" ? " active" : ""}`}
                          onClick={() => setActiveIntegrationPanel("whatsapp")}
                        >
                          <div className="integration-tile-top">
                            <span className="integration-tile-icon"><WhatsAppGlyph size={17} /></span>
                            <span className={`integration-tile-dot${whatsappConnected ? " connected" : ""}`} />
                          </div>
                          <strong>WhatsApp Web</strong>
                          <small>
                            {whatsappConnected
                              ? "Connected & persisted"
                              : whatsappState === "qr"
                                ? "Needs QR scan"
                                : "Click to link device"}
                          </small>
                        </button>

                        <button
                          type="button"
                          role="tab"
                          aria-selected={activeIntegrationPanel === "sms"}
                          className={`integration-selector-tile macos-control${activeIntegrationPanel === "sms" ? " active" : ""}`}
                          onClick={() => setActiveIntegrationPanel("sms")}
                        >
                          <div className="integration-tile-top">
                            <span className="integration-tile-icon"><Smartphone size={16} /></span>
                            <span className={`integration-tile-dot${smsIntegration.configured || googleMessagesQuota.linked ? " connected" : ""}`} />
                          </div>
                          <strong>SMS / Android Phone</strong>
                          <small>
                            {smsIntegration.configured || googleMessagesQuota.linked
                              ? smsIntegration.provider === "google_messages"
                                ? `Google Messages · ${googleMessagesQuota.remainingToday} left`
                                : `${smsIntegration.provider.toUpperCase()} connected`
                              : "QR pairing or API"}
                          </small>
                        </button>

                        <button
                          type="button"
                          role="tab"
                          aria-selected={activeIntegrationPanel === "email"}
                          className={`integration-selector-tile macos-control${activeIntegrationPanel === "email" ? " active" : ""}`}
                          onClick={() => setActiveIntegrationPanel("email")}
                        >
                          <div className="integration-tile-top">
                            <span className="integration-tile-icon"><Mail size={16} /></span>
                            <span className={`integration-tile-dot${emailIntegration.configured ? " connected" : ""}`} />
                          </div>
                          <strong>Email SMTP</strong>
                          <small>
                            {emailIntegration.configured
                              ? emailIntegration.fromEmail
                              : "Gmail / Zoho / Custom SMTP"}
                          </small>
                        </button>

                        <button
                          type="button"
                          role="tab"
                          aria-selected={activeIntegrationPanel === "instagram"}
                          className={`integration-selector-tile macos-control${activeIntegrationPanel === "instagram" ? " active" : ""}`}
                          onClick={() => setActiveIntegrationPanel("instagram")}
                        >
                          <div className="integration-tile-top">
                            <span className="integration-tile-icon"><InstagramGlyph size={16} /></span>
                            <span className={`integration-tile-dot${instagramIntegration.connected ? " connected" : ""}`} />
                          </div>
                          <strong>Instagram Auto-Follow</strong>
                          <small>
                            {instagramIntegration.connected
                              ? `${instagramIntegration.displayHandle} · ${instagramFollowQuota.usedToday}/${instagramFollowQuota.dailyLimit}`
                              : "Password or Cookie login"}
                          </small>
                        </button>
                      </div>

                      {activeIntegrationPanel === "email" && (
                      <div className="settings-card macos-card integration-card">
                        <div className="integration-card-head">
                          <div>
                            <span className="panel-kicker">Email outreach sender</span>
                            <h3>Client email integration</h3>
                          </div>
                          <span
                            className={
                              emailIntegration.configured
                                ? "integration-badge connected"
                                : "integration-badge"
                            }
                          >
                            {emailIntegration.configured
                              ? `Connected · ${emailIntegration.fromEmail}`
                              : "Not configured"}
                          </span>
                        </div>
                        <p>
                          Connect your own SMTP / workspace mailbox so outreach
                          emails go directly from your brand email address.
                        </p>
                        <div className="integration-presets">
                          <button
                            type="button"
                            className="text-button macos-control"
                            onClick={() =>
                              setEmailIntegration((current) => ({
                                ...current,
                                host: "smtp.gmail.com",
                                port: 465,
                                secure: true,
                              }))
                            }
                          >
                            Gmail SMTP preset
                          </button>
                          <button
                            type="button"
                            className="text-button macos-control"
                            onClick={() =>
                              setEmailIntegration((current) => ({
                                ...current,
                                host: "smtp.zoho.in",
                                port: 465,
                                secure: true,
                              }))
                            }
                          >
                            Zoho SMTP preset
                          </button>
                        </div>
                        <div className="integration-form-fields">
                          <label>
                            Sender display name
                            <input
                              className="macos-input"
                              placeholder="e.g. Acme Growth Team"
                              value={emailIntegration.fromName}
                              onChange={(event) =>
                                setEmailIntegration((current) => ({
                                  ...current,
                                  fromName: event.target.value,
                                }))
                              }
                            />
                          </label>
                          <label>
                            Sender email address
                            <input
                              className="macos-input"
                              type="email"
                              placeholder="sales@yourcompany.com"
                              value={emailIntegration.fromEmail}
                              onChange={(event) =>
                                setEmailIntegration((current) => ({
                                  ...current,
                                  fromEmail: event.target.value,
                                  username: current.username || event.target.value,
                                  replyTo: current.replyTo || event.target.value,
                                }))
                              }
                            />
                          </label>
                          <label>
                            Reply-To email
                            <input
                              className="macos-input"
                              type="email"
                              placeholder="reply@yourcompany.com"
                              value={emailIntegration.replyTo}
                              onChange={(event) =>
                                setEmailIntegration((current) => ({
                                  ...current,
                                  replyTo: event.target.value,
                                }))
                              }
                            />
                          </label>
                          <label>
                            SMTP host
                            <input
                              className="macos-input"
                              placeholder="smtp.gmail.com"
                              value={emailIntegration.host}
                              onChange={(event) =>
                                setEmailIntegration((current) => ({
                                  ...current,
                                  host: event.target.value,
                                }))
                              }
                            />
                          </label>
                          <label>
                            SMTP port
                            <input
                              className="macos-input"
                              type="number"
                              min={1}
                              max={65535}
                              value={emailIntegration.port}
                              onChange={(event) =>
                                setEmailIntegration((current) => ({
                                  ...current,
                                  port: Number(event.target.value) || 465,
                                }))
                              }
                            />
                          </label>
                          <label>
                            SMTP username
                            <input
                              className="macos-input"
                              placeholder="sales@yourcompany.com"
                              value={emailIntegration.username}
                              onChange={(event) =>
                                setEmailIntegration((current) => ({
                                  ...current,
                                  username: event.target.value,
                                }))
                              }
                            />
                          </label>
                          <label>
                            SMTP password / App password
                            <PasswordInput
                              className="macos-input"
                              autoComplete="new-password"
                              placeholder={
                                emailIntegration.hasPassword
                                  ? "Saved (enter new password to replace)"
                                  : "Enter app password"
                              }
                              value={emailPasswordInput}
                              onChange={(event) =>
                                setEmailPasswordInput(event.target.value)
                              }
                            />
                          </label>
                        </div>
                        <label className="toggle-row">
                          <span>
                            <strong>Use TLS / SSL</strong>
                            <small>Recommended on port 465 (disable for STARTTLS on 587).</small>
                          </span>
                          <input
                            type="checkbox"
                            checked={emailIntegration.secure}
                            onChange={(event) =>
                              setEmailIntegration((current) => ({
                                ...current,
                                secure: event.target.checked,
                              }))
                            }
                          />
                        </label>
                        <div className="integration-actions">
                          <button
                            type="button"
                            className="primary-button macos-control"
                            disabled={integrationSaving !== null}
                            onClick={() => void saveEmailIntegration(false)}
                          >
                            {integrationSaving === "email"
                              ? "Saving…"
                              : "Save email sender"} <span>→</span>
                          </button>
                          <button
                            type="button"
                            className="text-button macos-control"
                            disabled={integrationSaving !== null}
                            onClick={() => void saveEmailIntegration(true)}
                          >
                            {integrationSaving === "email_test"
                              ? "Sending test…"
                              : "Verify & test"}
                          </button>
                          {emailIntegration.configured && (
                            <button
                              type="button"
                              className="text-button macos-control"
                              disabled={integrationSaving !== null}
                              onClick={() => void disconnectEmailIntegration()}
                            >
                              Disconnect
                            </button>
                          )}
                        </div>
                      </div>
                      )}
                      {activeIntegrationPanel === "sms" && (
                      <div className="settings-card macos-card integration-card">
                        <div className="integration-card-head">
                          <div>
                            <span className="panel-kicker">SMS outreach gateway</span>
                            <h3>Client SMS integration</h3>
                          </div>
                          <span
                            className={
                              smsIntegration.configured
                                ? "integration-badge connected"
                                : "integration-badge"
                            }
                          >
                            {smsIntegration.configured
                              ? smsIntegration.provider === "google_messages"
                                ? `Connected · Google Messages · ${googleMessagesQuota.remainingToday} remaining today`
                                : `Connected · ${smsIntegration.provider.toUpperCase()}`
                              : "Not configured"}
                          </span>
                        </div>
                        <p>
                          Link your Android phone via Google Messages QR to send
                          outreach SMS directly from your mobile device, or
                          connect Twilio, Fast2SMS, MSG91, or a custom HTTPS
                          webhook.
                        </p>
                        <div className="integration-presets">
                          {(
                            [
                              ["google_messages", "Google Messages"],
                              ["twilio", "Twilio"],
                              ["fast2sms", "Fast2SMS"],
                              ["msg91", "MSG91"],
                              ["webhook", "Custom Webhook"],
                            ] as const
                          ).map(([providerId, label]) => (
                            <button
                              key={providerId}
                              type="button"
                              className={`text-button macos-control${smsIntegration.provider === providerId ? " integration-preset-active" : ""}`}
                              onClick={() => {
                                setSmsSecretInput("");
                                setSmsIntegration((current) => ({
                                  ...current,
                                  provider: providerId,
                                  hasSecret:
                                    current.configured && current.provider === providerId
                                      ? current.hasSecret
                                      : false,
                                }));
                              }}
                            >
                              {label}
                            </button>
                          ))}
                        </div>
                        <div className="integration-form-fields">
                          {smsIntegration.provider === "google_messages" && (
                            <div className="integration-field-wide">
                              {((smsIntegration.configured && smsIntegration.provider === "google_messages") ||
                                googleMessagesQuota.linked) && (
                                <div className="modal-meta-strip">
                                  <span>{googleMessagesQuota.remainingToday} remaining today</span>
                                  {googleMessagesQuota.phoneLabel && (
                                    <span>{googleMessagesQuota.phoneLabel}</span>
                                  )}
                                </div>
                              )}
                              <p className="field-hint">
                                Open Google Messages on your Android phone → tap
                                Profile / Menu → <strong>Device pairing</strong> →{" "}
                                <strong>Switch to QR pairing</strong> →{" "}
                                <strong>Pair with QR code</strong>.
                              </p>
                            </div>
                          )}
                          {smsIntegration.provider === "twilio" && (
                            <>
                              <label>
                                Twilio Account SID
                                <input
                                  className="macos-input"
                                  placeholder="ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
                                  value={smsIntegration.accountSid}
                                  onChange={(event) =>
                                    setSmsIntegration((current) => ({
                                      ...current,
                                      accountSid: event.target.value,
                                    }))
                                  }
                                />
                              </label>
                              <label>
                                Twilio From number / Sender ID
                                <input
                                  className="macos-input"
                                  placeholder="+14155550100 or LEADGT"
                                  value={smsIntegration.fromNumber}
                                  onChange={(event) =>
                                    setSmsIntegration((current) => ({
                                      ...current,
                                      fromNumber: event.target.value,
                                    }))
                                  }
                                />
                              </label>
                            </>
                          )}
                          {smsIntegration.provider === "fast2sms" && (
                            <>
                              <label>
                                Route
                                <select
                                  className="macos-input"
                                  value={smsIntegration.route || "q"}
                                  onChange={(event) =>
                                    setSmsIntegration((current) => ({
                                      ...current,
                                      route: event.target.value,
                                    }))
                                  }
                                >
                                  <option value="q">Quick SMS (q)</option>
                                  <option value="dlt">DLT Approved (dlt)</option>
                                </select>
                              </label>
                              <label>
                                Sender ID (required for DLT)
                                <input
                                  className="macos-input"
                                  placeholder="LDGLUT"
                                  value={smsIntegration.senderId}
                                  onChange={(event) =>
                                    setSmsIntegration((current) => ({
                                      ...current,
                                      senderId: event.target.value,
                                    }))
                                  }
                                />
                              </label>
                              {smsIntegration.route === "dlt" && (
                                <label>
                                  DLT Template ID
                                  <input
                                    className="macos-input"
                                    placeholder="120716..."
                                    value={smsIntegration.templateId}
                                    onChange={(event) =>
                                      setSmsIntegration((current) => ({
                                        ...current,
                                        templateId: event.target.value,
                                      }))
                                    }
                                  />
                                </label>
                              )}
                            </>
                          )}
                          {smsIntegration.provider === "msg91" && (
                            <>
                              <label>
                                MSG91 Flow / Template ID
                                <input
                                  className="macos-input"
                                  placeholder="Flow ID"
                                  value={smsIntegration.templateId}
                                  onChange={(event) =>
                                    setSmsIntegration((current) => ({
                                      ...current,
                                      templateId: event.target.value,
                                    }))
                                  }
                                />
                              </label>
                              <label>
                                Sender ID (optional)
                                <input
                                  className="macos-input"
                                  placeholder="LDGLUT"
                                  value={smsIntegration.senderId}
                                  onChange={(event) =>
                                    setSmsIntegration((current) => ({
                                      ...current,
                                      senderId: event.target.value,
                                    }))
                                  }
                                />
                              </label>
                            </>
                          )}
                          {smsIntegration.provider === "webhook" && (
                            <>
                              <label className="integration-field-wide">
                                HTTPS SMS Webhook URL
                                <input
                                  className="macos-input"
                                  placeholder="https://sms-gateway.yourdomain.com/send"
                                  value={smsIntegration.webhookUrl}
                                  onChange={(event) =>
                                    setSmsIntegration((current) => ({
                                      ...current,
                                      webhookUrl: event.target.value,
                                    }))
                                  }
                                />
                              </label>
                              <label>
                                Auth Header Name
                                <input
                                  className="macos-input"
                                  placeholder="Authorization"
                                  value={smsIntegration.authHeaderName}
                                  onChange={(event) =>
                                    setSmsIntegration((current) => ({
                                      ...current,
                                      authHeaderName: event.target.value,
                                    }))
                                  }
                                />
                              </label>
                              <label>
                                Sender Label / From
                                <input
                                  className="macos-input"
                                  placeholder="LDGLUT"
                                  value={smsIntegration.senderId}
                                  onChange={(event) =>
                                    setSmsIntegration((current) => ({
                                      ...current,
                                      senderId: event.target.value,
                                    }))
                                  }
                                />
                              </label>
                            </>
                          )}
                          {smsIntegration.provider !== "google_messages" && (
                            <>
                              <label>
                                {smsIntegration.provider === "twilio"
                                  ? "Twilio Auth Token"
                                  : smsIntegration.provider === "fast2sms"
                                    ? "Fast2SMS API Key"
                                    : smsIntegration.provider === "msg91"
                                      ? "MSG91 Authkey"
                                      : "API Key / Bearer Token"}
                                <PasswordInput
                                  className="macos-input"
                                  placeholder={
                                    smsIntegration.hasSecret
                                      ? "Saved encrypted (enter to update)"
                                      : "Encrypted before saving"
                                  }
                                  value={smsSecretInput}
                                  onChange={(event) =>
                                    setSmsSecretInput(event.target.value)
                                  }
                                />
                              </label>
                              <label>
                                Test SMS number (optional)
                                <input
                                  className="macos-input"
                                  placeholder="+919876543210 (uses verified mobile if blank)"
                                  value={smsTestPhoneInput}
                                  onChange={(event) =>
                                    setSmsTestPhoneInput(event.target.value)
                                  }
                                />
                              </label>
                            </>
                          )}
                        </div>
                        <div className="integration-actions">
                          {smsIntegration.provider === "google_messages" ? (
                            <button
                              type="button"
                              className="primary-button macos-control"
                              disabled={integrationSaving !== null}
                              onClick={() => setGoogleMessagesConnectOpen(true)}
                            >
                              {smsIntegration.configured && smsIntegration.provider === "google_messages"
                                ? "Reconnect Google Messages QR"
                                : "Link Google Messages QR"}{" "}
                              <span>→</span>
                            </button>
                          ) : (
                            <>
                              <button
                                type="button"
                                className="primary-button macos-control"
                                disabled={integrationSaving !== null}
                                onClick={() => void saveSmsIntegration(false)}
                              >
                                {integrationSaving === "sms"
                                  ? "Saving…"
                                  : "Save SMS gateway"}{" "}
                                <span>→</span>
                              </button>
                              <button
                                type="button"
                                className="text-button macos-control"
                                disabled={integrationSaving !== null}
                                onClick={() => void saveSmsIntegration(true)}
                              >
                                {integrationSaving === "sms_test"
                                  ? "Sending test…"
                                  : "Verify & test SMS"}
                              </button>
                            </>
                          )}
                          {smsIntegration.configured && (
                            <button
                              type="button"
                              className="text-button macos-control"
                              disabled={integrationSaving !== null}
                              onClick={() => void disconnectSmsIntegration()}
                            >
                              Disconnect
                            </button>
                          )}
                        </div>
                      </div>
                      )}
                      {activeIntegrationPanel === "instagram" && (
                        <div className="settings-card macos-card integration-card">
                          <div className="integration-card-head">
                            <div>
                              <span className="panel-kicker">Social outreach</span>
                              <h3>Instagram Auto-Follow</h3>
                            </div>
                            <span
                              className={
                                instagramIntegration.connected
                                  ? "integration-badge connected"
                                  : "integration-badge"
                              }
                            >
                              {instagramIntegration.connected
                                ? `Logged in · ${instagramIntegration.displayHandle} (${instagramFollowQuota.usedToday}/${instagramFollowQuota.dailyLimit} today)`
                                : instagramIntegration.authState === "requires_2fa"
                                  ? "2FA code required"
                                  : "Not connected"}
                            </span>
                          </div>
                          <p>
                            Connect with your Instagram ID &amp; password, or use your Chrome <code>sessionid</code> cookie (bypasses Meta cloud login blocks, just like desktop Chrome). Up to 30 follows/day with natural delays.
                          </p>
                          <div className="ig-auth-mode-tabs" role="tablist" aria-label="Instagram connection method">
                            <button
                              type="button"
                              role="tab"
                              aria-selected={instagramAuthMode === "password"}
                              className={instagramAuthMode === "password" ? "ig-auth-mode-tab active" : "ig-auth-mode-tab"}
                              onClick={() => {
                                setInstagramAuthMode("password");
                                setIntegrationError("");
                              }}
                            >
                              Password login
                            </button>
                            <button
                              type="button"
                              role="tab"
                              aria-selected={instagramAuthMode === "cookie"}
                              className={instagramAuthMode === "cookie" ? "ig-auth-mode-tab active" : "ig-auth-mode-tab"}
                              onClick={() => {
                                setInstagramAuthMode("cookie");
                                setInstagramRequiresTwoFactor(false);
                                setIntegrationError("");
                              }}
                            >
                              Session cookie (No password block)
                            </button>
                          </div>
                          {instagramAuthMode === "cookie" && !instagramRequiresTwoFactor ? (
                            <>
                              <p className="ig-cookie-help">
                                Log into <strong>instagram.com</strong> in Chrome → press <code>F12</code> → <strong>Application → Cookies → instagram.com</strong> → copy the <code>sessionid</code> value (or Cookie-Editor JSON).
                              </p>
                              <div className="integration-form-fields">
                                <label>
                                  Instagram username (optional)
                                  <input
                                    className="macos-input"
                                    placeholder="@yourbusiness (auto-detected if blank)"
                                    value={instagramHandleInput}
                                    onChange={(event) => setInstagramHandleInput(event.target.value)}
                                  />
                                </label>
                                <label>
                                  Session ID (`sessionid`) or Cookie JSON
                                  <PasswordInput
                                    className="macos-input"
                                    autoComplete="off"
                                    placeholder="Paste Chrome sessionid cookie or Cookie JSON"
                                    value={instagramSessionCookieInput}
                                    onChange={(event) => setInstagramSessionCookieInput(event.target.value)}
                                  />
                                </label>
                              </div>
                            </>
                          ) : (
                            <div className="integration-form-fields">
                              <label>
                                Instagram username / ID
                                <input
                                  className="macos-input"
                                  placeholder="@yourbusiness"
                                  value={instagramHandleInput}
                                  onChange={(event) => {
                                    setInstagramHandleInput(event.target.value);
                                    if (instagramRequiresTwoFactor) {
                                      setInstagramRequiresTwoFactor(false);
                                      setInstagramTwoFactorCode("");
                                    }
                                  }}
                                />
                              </label>
                              <label>
                                Instagram password
                                <PasswordInput
                                  className="macos-input"
                                  autoComplete="new-password"
                                  placeholder={
                                    instagramIntegration.hasPassword
                                      ? "Saved (leave blank or enter new)"
                                      : "Enter Instagram password"
                                  }
                                  value={instagramPasswordInput}
                                  onChange={(event) => {
                                    setInstagramPasswordInput(event.target.value);
                                    if (instagramRequiresTwoFactor) {
                                      setInstagramRequiresTwoFactor(false);
                                      setInstagramTwoFactorCode("");
                                    }
                                  }}
                                />
                              </label>
                            </div>
                          )}
                          {instagramRequiresTwoFactor && (
                            <label style={{ display: "grid", gap: "6px", marginBottom: "10px" }}>
                              Instagram 2-step verification code
                              <input
                                className="macos-input"
                                inputMode="numeric"
                                placeholder={
                                  instagramTwoFactorMethod === "approval"
                                    ? "Enter 6-digit code (or leave blank if approved on phone)"
                                    : "Enter 6-digit 2FA or backup code"
                                }
                                value={instagramTwoFactorCode}
                                onChange={(event) =>
                                  setInstagramTwoFactorCode(event.target.value)
                                }
                              />
                            </label>
                          )}
                          <div className="integration-actions">
                            <button
                              type="button"
                              className="primary-button macos-control"
                              disabled={integrationSaving !== null}
                              onClick={() => void saveInstagramIntegration()}
                            >
                              {integrationSaving === "instagram"
                                ? instagramAuthMode === "cookie" && !instagramRequiresTwoFactor
                                  ? "Verifying cookie…"
                                  : "Logging in…"
                                : instagramAuthMode === "cookie" && !instagramRequiresTwoFactor
                                  ? "Verify cookie & connect"
                                  : instagramRequiresTwoFactor
                                    ? instagramTwoFactorMethod === "approval" && !instagramTwoFactorCode.trim()
                                      ? "Check app approval & connect"
                                      : "Verify 2FA & connect"
                                    : instagramIntegration.connected
                                      ? "Update Instagram login"
                                      : "Login & connect Instagram"}{" "}
                              <span>→</span>
                            </button>
                            {(instagramRequiresTwoFactor ||
                              instagramIntegration.connected ||
                              instagramIntegration.hasPassword ||
                              instagramIntegration.authState === "requires_2fa" ||
                              instagramIntegration.authState === "checkpoint" ||
                              Boolean(integrationError)) && (
                              <button
                                type="button"
                                className="text-button macos-control"
                                disabled={integrationSaving !== null}
                                onClick={() => void resetInstagramSession()}
                              >
                                {integrationSaving === "instagram_reset"
                                  ? "Resetting…"
                                  : "Reset login / Clear session"}
                              </button>
                            )}
                            {instagramIntegration.connected && (
                              <button
                                type="button"
                                className="text-button macos-control"
                                disabled={integrationSaving !== null}
                                onClick={() => void disconnectInstagramIntegration("unlink")}
                              >
                                {integrationSaving === "instagram_disconnect" ? "Unlinking…" : "Unlink"}
                              </button>
                            )}
                          </div>
                        </div>
                      )}
                      {activeIntegrationPanel === "whatsapp" && (
                        <div className="settings-card macos-card integration-card">
                          <div className="integration-card-head">
                            <div>
                              <span className="panel-kicker">Messaging</span>
                              <h3>WhatsApp Web</h3>
                            </div>
                            <span
                              className={
                                whatsappConnected
                                  ? "integration-badge connected"
                                  : "integration-badge"
                              }
                            >
                              {whatsappConnected
                                ? "Connected"
                                : whatsappState === "reconnecting" ||
                                    whatsappState === "starting" ||
                                    whatsappState === "authenticated"
                                  ? "Reconnecting…"
                                  : whatsappState === "qr"
                                    ? "Needs QR re-scan"
                                    : "Not connected"}
                            </span>
                          </div>
                          <p>
                            Once scanned, your WhatsApp link stays persisted across restarts and reloads until you manually unlink it here.
                          </p>
                          <div className="integration-actions">
                            <button
                              type="button"
                              className="primary-button macos-control"
                              disabled={whatsappConnected || whatsappConnecting}
                              onClick={connectWhatsApp}
                            >
                              {whatsappConnected
                                ? "WhatsApp connected"
                                : whatsappState === "reconnecting" ||
                                    whatsappState === "starting" ||
                                    whatsappState === "authenticated"
                                  ? "Reconnecting…"
                                  : "Connect WhatsApp"}{" "}
                              <span>→</span>
                            </button>
                            {(whatsappConnected ||
                              whatsappLinked ||
                              whatsappState === "starting" ||
                              whatsappState === "reconnecting" ||
                              whatsappState === "qr" ||
                              Boolean(whatsappError)) && (
                              <button
                                type="button"
                                className="text-button macos-control"
                                disabled={whatsappDisconnecting}
                                onClick={() => void disconnectWhatsApp()}
                              >
                                {whatsappDisconnecting
                                  ? "Resetting…"
                                  : whatsappConnected
                                    ? "Unlink WhatsApp"
                                    : "Unlink / Reset session"}
                              </button>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                  {integrationError && (
                    <div className="integration-error-bar">
                      <p className="auth-error">{integrationError}</p>
                      {instagramAuthMode === "password" &&
                        /incorrect|blocked|flagged|checkpoint|limit/i.test(integrationError) && (
                          <button
                            type="button"
                            className="text-button macos-control"
                            onClick={() => {
                              setInstagramAuthMode("cookie");
                              setInstagramRequiresTwoFactor(false);
                              setIntegrationError("");
                            }}
                          >
                            Use Session cookie instead →
                          </button>
                        )}
                    </div>
                  )}
                  {settingsMessage && (
                    <p className="settings-success">{settingsMessage}</p>
                  )}
                </section>
              </SettingsPage>
            )}
            {autoLeadModalOpen && (
              <div
                className="modal-backdrop"
                onClick={() => setAutoLeadModalOpen(false)}
              >
                <form
                  className="auto-leads-modal"
                  onSubmit={saveAutoLeadSettings}
                  onClick={(event) => event.stopPropagation()}
                >
                  <button
                    type="button"
                    className="close-button"
                    onClick={() => setAutoLeadModalOpen(false)}
                  >
                    ×
                  </button>
                  <span className="modal-kicker">Daily automation</span>
                  <h2>How many leads daily?</h2>
                  <p>
                    LeadGlut will automatically find up to 20 leads per day and
                    stop when your wallet balance is used.
                  </p>
                  <label className="toggle-row automation-master-toggle">
                    <span>
                      <strong>Auto lead discovery</strong>
                      <small>
                        Turn automatic lead finding on or off anytime.
                      </small>
                    </span>
                    <input
                      type="checkbox"
                      checked={autoLeadSettings.enabled}
                      onChange={(event) =>
                        setAutoLeadSettings({
                          ...autoLeadSettings,
                          enabled: event.target.checked,
                        })
                      }
                    />
                  </label>
                  <label>
                    Daily lead count
                    <input
                      type="number"
                      min="1"
                      max="20"
                      value={autoLeadSettings.dailyLimit}
                      onChange={(event) =>
                        setAutoLeadSettings({
                          ...autoLeadSettings,
                          dailyLimit: Math.min(20, Number(event.target.value)),
                        })
                      }
                    />
                  </label>{" "}
                  <label className="toggle-row">
                    <span>
                      <strong>Auto contact leads</strong>
                      <small>
                        Automatically send your saved WhatsApp template to a
                        maximum of 20 leads per day.
                      </small>
                    </span>
                    <input
                      type="checkbox"
                      checked={autoLeadSettings.autoContact}
                      onChange={(event) =>
                        setAutoLeadSettings({
                          ...autoLeadSettings,
                          autoContact: event.target.checked,
                        })
                      }
                    />
                  </label>
                  <label className="toggle-row">
                    <span>
                      <strong>Random markets</strong>
                      <small>
                        Search different business categories and cities.
                      </small>
                    </span>
                    <input
                      type="checkbox"
                      checked={autoLeadSettings.random}
                      onChange={(event) =>
                        setAutoLeadSettings({
                          ...autoLeadSettings,
                          random: event.target.checked,
                        })
                      }
                    />
                  </label>
                  {!autoLeadSettings.random && (
                    <div className="settings-form-grid">
                      <label>
                        Category
                        <input
                          required
                          value={autoLeadSettings.category}
                          onChange={(event) =>
                            setAutoLeadSettings({
                              ...autoLeadSettings,
                              category: event.target.value,
                            })
                          }
                        />
                      </label>
                      <label>
                        City
                        <input
                          required
                          value={autoLeadSettings.city}
                          onChange={(event) =>
                            setAutoLeadSettings({
                              ...autoLeadSettings,
                              city: event.target.value,
                            })
                          }
                        />
                      </label>
                    </div>
                  )}
                  <div className="auto-wallet-note">
                    ⚠ Auto leads will only be found while your wallet has enough
                    balance. Keep money in your wallet to continue finding
                    leads.
                  </div>
                  {autoLeadError && (
                    <p className="auth-error">{autoLeadError}</p>
                  )}
                  <button
                    className="primary-button full"
                    disabled={autoLeadSaving}
                  >
                    {autoLeadSaving
                      ? "Saving..."
                      : autoLeadSettings.enabled
                        ? "Save auto settings"
                        : "Save with auto off"}{" "}
                    <span>→</span>
                  </button>
                </form>
              </div>
            )}
            {popup && (
              <div
                className={`popup-backdrop popup-${popup.type}`}
                onClick={dismissPopup}
              >
                <article
                  className="user-popup"
                  style={{ backgroundColor: popup.backgroundColor || "#ffffff", borderColor: popup.accentColor || "#bbef75" }}
                  onClick={(event) => event.stopPropagation()}
                >
                  <button className="popup-close" onClick={dismissPopup}>
                    ×
                  </button>
                  {popup.imageUrl && (
                    <img
                      className="user-popup-image"
                      src={popup.imageUrl}
                      alt=""
                    />
                  )}
                  {popup.header && (
                    <span className="modal-kicker">{popup.header}</span>
                  )}
                  <h2>{popup.title}</h2>
                  <p>{popup.body}</p>
                  {popup.footer && <small>{popup.footer}</small>}
                  {popup.buttonText && (
                    <a
                      className="primary-button popup-button"
                      style={{ backgroundColor: popup.accentColor || "#bbef75" }}
                      href={popup.buttonUrl || "#"}
                      target={popup.buttonUrl ? "_blank" : undefined}
                      rel="noreferrer"
                    >
                      {popup.buttonText} <span>→</span>
                    </a>
                  )}
                </article>
              </div>
            )}
            {(whatsappLead || whatsappConnectOpen) && (
              <div className="modal-backdrop" onClick={closeWhatsAppConnect}>
                <div
                  className="whatsapp-modal"
                  onClick={(event) => event.stopPropagation()}
                >
                  <button
                    className="close-button"
                    onClick={closeWhatsAppConnect}
                  >
                    ×
                  </button>
                  {whatsappLead ? (
                    <>
                      <div className="connected-mark">✓</div>
                      <span className="modal-kicker">WhatsApp connected</span>
                      <h2>Ready to contact {whatsappLead}</h2>
                      <p>
                        Your linked WhatsApp session is ready. LeadGlut will
                        send the message directly.
                      </p>
                      <button
                        className="primary-button full"
                        onClick={() => setWhatsappLead(null)}
                      >
                        Close <span>→</span>
                      </button>
                    </>
                  ) : (
                    <>
                      <div className="modal-brand-badge whatsapp">
                        <WhatsAppGlyph size={22} />
                      </div>
                      <span className="modal-kicker">
                        Real WhatsApp Web connection
                      </span>
                      <h2>
                        {whatsappState === "ready"
                          ? "Connected successfully"
                          : whatsappState === "disconnected" && whatsappError
                            ? "Connection failed"
                            : "Scan WhatsApp QR"}
                      </h2>
                      <p>
                        {whatsappQr || whatsappState === "qr"
                          ? "WhatsApp on your phone → Linked devices → Link a device, then scan this live WhatsApp QR."
                          : whatsappState === "disconnected" && whatsappError
                            ? whatsappError
                            : "Starting WhatsApp Web session. The real QR will appear here in a moment."}
                      </p>
                      {whatsappQr ? (
                        <div className="qr-shell">
                          <img
                            src={whatsappQr}
                            alt="Live WhatsApp Web pairing QR code"
                          />
                        </div>
                      ) : (
                        <div className="qr-loading">
                          {whatsappState === "starting"
                            ? "Starting secure WhatsApp session…"
                            : whatsappError || "Waiting for WhatsApp QR…"}
                        </div>
                      )}
                      {whatsappState === "disconnected" && whatsappError && (
                        <button
                          className="primary-button full"
                          onClick={() => {
                            setWhatsappError("");
                            setWhatsappConnecting(true);
                            void fetchWhatsAppStatus({
                              retry: true,
                              start: true,
                            })
                              .then((data) => {
                                setWhatsappState(data.state || "disconnected");
                                setWhatsappQr(data.qrDataUrl || null);
                                setWhatsappError(data.error || "");
                              })
                              .catch((error: unknown) => {
                                setWhatsappConnecting(false);
                                setWhatsappError(
                                  error instanceof Error
                                    ? error.message
                                    : "WhatsApp could not start.",
                                );
                              });
                          }}
                        >
                          Try again <span>→</span>
                        </button>
                      )}
                      <small className="demo-hint">
                        This QR is generated by WhatsApp Web, not a LeadGlut
                        link. Keep this page open while scanning.
                      </small>
                    </>
                  )}
                </div>
              </div>
            )}
            {googleMessagesConnectOpen && (
              <div
                className="modal-backdrop"
                onClick={() => setGoogleMessagesConnectOpen(false)}
              >
                <div
                  className="whatsapp-modal"
                  onClick={(event) => event.stopPropagation()}
                >
                  <button
                    className="close-button"
                    onClick={() => setGoogleMessagesConnectOpen(false)}
                  >
                    ×
                  </button>
                  <div className="modal-brand-badge whatsapp">
                    <MessageSquare size={22} />
                  </div>
                  <span className="modal-kicker">Google Messages Web</span>
                  <h2>
                    {googleMessagesState === "ready"
                      ? "Phone linked"
                      : googleMessagesState === "disconnected" && googleMessagesError
                        ? "Pairing failed"
                        : googleMessagesState === "google_auth"
                          ? googleMessagesAuthStep === "emoji"
                            ? "Confirm emoji on phone"
                            : googleMessagesAuthStep === "challenge"
                              ? "Verify on your phone"
                              : googleMessagesAuthStep === "blocked"
                                ? "Google sign-in blocked"
                                : "Sign in to Google Messages"
                          : googleMessagesQr || googleMessagesState === "qr"
                            ? "Scan Google Messages QR"
                            : "Connecting Google Messages"}
                  </h2>
                  <p>
                    {googleMessagesState === "google_auth"
                      ? googleMessagesAuthStep === "email"
                        ? "Google Messages Web now pairs with your Google Account. Sign in with the Google account linked to Google Messages on your Android phone."
                        : googleMessagesAuthStep === "password"
                          ? `Enter your Google password for ${googleMessagesEmailInput || "your Google account"} to pair Messages.`
                          : googleMessagesAuthStep === "emoji"
                            ? "Tap the matching emoji below on your Android Google Messages notification to finish linking."
                            : googleMessagesAuthStep === "blocked"
                              ? googleMessagesError || "Google blocked automated browser login on this server IP. Try again or use Fast2SMS / MSG91 / Webhook."
                              : googleMessagesAuthPrompt || "Approve the sign-in notification on your phone or enter the verification code."
                      : googleMessagesQr || googleMessagesState === "qr"
                        ? "Android Google Messages → Profile / Menu → Device pairing → Switch to QR pairing → Pair with QR code."
                        : googleMessagesError || "Opening Google Messages Web session. Pairing screen will appear shortly."}
                  </p>
                  {((smsIntegration.configured && smsIntegration.provider === "google_messages") ||
                    googleMessagesQuota.linked ||
                    googleMessagesState === "ready") && (
                    <div className="modal-meta-strip">
                      <span>{googleMessagesQuota.remainingToday} remaining today</span>
                    </div>
                  )}
                  {googleMessagesQr ? (
                    <div className="qr-shell">
                      <img
                        src={googleMessagesQr}
                        alt={googleMessagesState === "google_auth" ? "Google verification prompt" : "Live Google Messages Web QR pairing code"}
                      />
                    </div>
                  ) : googleMessagesState !== "google_auth" ? (
                    <div className="qr-loading">
                      {googleMessagesState === "starting"
                        ? "Connecting to Google Messages Web…"
                        : googleMessagesError || "Waiting for pairing screen…"}
                    </div>
                  ) : null}
                  {googleMessagesState === "google_auth" &&
                    googleMessagesAuthStep !== "blocked" && (
                      <form
                        className="modal-form"
                        onSubmit={(event) => void handleGoogleMessagesAuthSubmit(event)}
                      >
                        {googleMessagesAuthStep === "email" && (
                          <label>
                            <span>Google Account Email</span>
                            <input
                              autoFocus
                              type="email"
                              className="macos-input"
                              required
                              placeholder="you@gmail.com"
                              value={googleMessagesEmailInput}
                              onChange={(event) => setGoogleMessagesEmailInput(event.target.value)}
                            />
                          </label>
                        )}
                        {googleMessagesAuthStep === "password" && (
                          <label>
                            <span>Google Password</span>
                            <PasswordInput
                              autoFocus
                              className="macos-input"
                              required
                              placeholder="Enter Google password"
                              value={googleMessagesPasswordInput}
                              onChange={(event) => setGoogleMessagesPasswordInput(event.target.value)}
                            />
                          </label>
                        )}
                        {googleMessagesAuthStep === "challenge" && googleMessagesHasCodeInput && (
                          <label>
                            <span>Google Verification Code</span>
                            <input
                              autoFocus
                              className="macos-input"
                              inputMode="numeric"
                              placeholder="Enter verification code"
                              value={googleMessagesCodeInput}
                              onChange={(event) => setGoogleMessagesCodeInput(event.target.value)}
                            />
                          </label>
                        )}
                        {googleMessagesError && (
                          <p className="auth-error">{googleMessagesError}</p>
                        )}
                        <div className="modal-actions-stack">
                          <button
                            type="submit"
                            className="primary-button full"
                            disabled={googleMessagesAuthBusy}
                          >
                            {googleMessagesAuthBusy
                              ? "Checking…"
                              : googleMessagesAuthStep === "email"
                                ? "Continue"
                                : googleMessagesAuthStep === "password"
                                  ? "Sign in & Pair"
                                  : googleMessagesHasCodeInput && googleMessagesCodeInput.trim()
                                    ? "Verify code"
                                    : "I confirmed on my phone"}{" "}
                            <span>→</span>
                          </button>
                          <div className="modal-secondary-row">
                            <button
                              type="button"
                              className="text-button macos-control"
                              disabled={googleMessagesAuthBusy}
                              onClick={() => void handleGoogleMessagesAuthSubmit(undefined, { reset: true })}
                            >
                              Start over
                            </button>
                            <button
                              type="button"
                              className="text-button macos-control"
                              onClick={() => {
                                setGoogleMessagesConnectOpen(false);
                                openSettingsIntegrations();
                              }}
                            >
                              Use Fast2SMS / Gateway
                            </button>
                          </div>
                        </div>
                      </form>
                    )}
                  {((googleMessagesState === "disconnected" && googleMessagesError) ||
                    (googleMessagesState === "google_auth" && googleMessagesAuthStep === "blocked") ||
                    (googleMessagesState === "starting" && googleMessagesError)) && (
                    <div className="modal-actions-stack">
                      <button
                        type="button"
                        className="primary-button full"
                        onClick={() => {
                          setGoogleMessagesError("");
                          setGoogleMessagesState("starting");
                          void fetchGoogleMessagesStatus({ retry: true, start: true })
                            .then((data) => {
                              setGoogleMessagesState(data.state || "disconnected");
                              setGoogleMessagesQr(data.qrDataUrl || null);
                              setGoogleMessagesAuthStep(data.authStep || null);
                              setGoogleMessagesAuthPrompt(data.authPrompt || "");
                              setGoogleMessagesHasCodeInput(Boolean(data.hasCodeInput));
                              setGoogleMessagesError(data.error || "");
                            })
                            .catch((err: unknown) => {
                              setGoogleMessagesError(sanitizeUiError(err, "Google Messages could not start."));
                            });
                        }}
                      >
                        Try again <span>→</span>
                      </button>
                      {googleMessagesAuthStep === "blocked" && (
                        <button
                          type="button"
                          className="text-button macos-control"
                          onClick={() => {
                            setGoogleMessagesConnectOpen(false);
                            openSettingsIntegrations();
                          }}
                        >
                          Switch to Fast2SMS / MSG91 / Webhook
                        </button>
                      )}
                    </div>
                  )}
                  <small className="demo-hint">
                    Keep your phone connected to the internet so Google Messages Web stays paired.
                  </small>
                </div>
              </div>
            )}
            {instagramConnectOpen && (
              <div
                className="modal-backdrop"
                onClick={() => setInstagramConnectOpen(false)}
              >
                <div
                  className="whatsapp-modal instagram-modal"
                  onClick={(event) => event.stopPropagation()}
                >
                  <button
                    className="close-button"
                    onClick={() => setInstagramConnectOpen(false)}
                  >
                    ×
                  </button>
                  <div className="modal-brand-badge instagram instagram-mark">
                    <InstagramGlyph size={22} />
                  </div>
                  <span className="modal-kicker">Instagram auto-follow</span>
                  <h2>
                    {instagramRequiresTwoFactor
                      ? "Complete 2-step verification"
                      : instagramIntegration.connected
                        ? `Connected as ${instagramIntegration.displayHandle}`
                        : "Connect Instagram account"}
                  </h2>
                  <p className="modal-subtitle">
                    {instagramRequiresTwoFactor
                      ? instagramTwoFactorMethod === "approval"
                        ? "Approve the login notification in your Instagram app, or enter your 6-digit authenticator / backup code below."
                        : "Enter the 6-digit verification code from your authenticator app, SMS, or backup codes to finish logging in."
                      : "Sign in once with your Instagram ID and password. Direct follows queue sequentially up to 30/day with a natural delay."}
                  </p>
                  {!instagramRequiresTwoFactor && (
                    <div className="modal-meta-strip">
                      <span>{instagramFollowQuota.usedToday}/{instagramFollowQuota.dailyLimit} follows today</span>
                      <span>Sequential delay queue</span>
                    </div>
                  )}
                  <form
                    className="modal-form"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void saveInstagramIntegration();
                    }}
                  >
                    {!instagramRequiresTwoFactor && (
                      <div className="ig-auth-mode-tabs" role="tablist" aria-label="Instagram connection method">
                        <button
                          type="button"
                          role="tab"
                          aria-selected={instagramAuthMode === "password"}
                          className={instagramAuthMode === "password" ? "ig-auth-mode-tab active" : "ig-auth-mode-tab"}
                          onClick={() => {
                            setInstagramAuthMode("password");
                            setIntegrationError("");
                          }}
                        >
                          Password login
                        </button>
                        <button
                          type="button"
                          role="tab"
                          aria-selected={instagramAuthMode === "cookie"}
                          className={instagramAuthMode === "cookie" ? "ig-auth-mode-tab active" : "ig-auth-mode-tab"}
                          onClick={() => {
                            setInstagramAuthMode("cookie");
                            setIntegrationError("");
                          }}
                        >
                          Session cookie
                        </button>
                      </div>
                    )}
                    {instagramAuthMode === "cookie" && !instagramRequiresTwoFactor ? (
                      <>
                        <p className="ig-cookie-help">
                          Open <strong>instagram.com</strong> in Chrome → press <code>F12</code> → <strong>Application → Cookies → instagram.com</strong> → copy the <code>sessionid</code> value (bypasses Meta password blocks).
                        </p>
                        <label>
                          <span>Instagram username (optional)</span>
                          <input
                            className="macos-input"
                            placeholder="@yourbusiness (auto-detected if blank)"
                            value={instagramHandleInput}
                            onChange={(event) => setInstagramHandleInput(event.target.value)}
                          />
                        </label>
                        <label>
                          <span>Session ID (`sessionid`) or Cookie JSON</span>
                          <PasswordInput
                            className="macos-input"
                            autoComplete="off"
                            required
                            placeholder="Paste Chrome sessionid cookie or Cookie JSON"
                            value={instagramSessionCookieInput}
                            onChange={(event) => setInstagramSessionCookieInput(event.target.value)}
                          />
                        </label>
                      </>
                    ) : (
                      <>
                        <label>
                          <span>Instagram username / ID</span>
                          <input
                            className="macos-input"
                            required
                            placeholder="@yourbusiness"
                            value={instagramHandleInput}
                            onChange={(event) => {
                              setInstagramHandleInput(event.target.value);
                              if (instagramRequiresTwoFactor) {
                                setInstagramRequiresTwoFactor(false);
                                setInstagramTwoFactorCode("");
                              }
                            }}
                          />
                        </label>
                        <label>
                          <span>Instagram password</span>
                          <PasswordInput
                            className="macos-input"
                            autoComplete="new-password"
                            required={!instagramIntegration.hasPassword && !instagramRequiresTwoFactor}
                            placeholder={
                              instagramIntegration.hasPassword
                                ? "Saved (enter new password to update)"
                                : "Enter Instagram password"
                            }
                            value={instagramPasswordInput}
                            onChange={(event) => {
                              setInstagramPasswordInput(event.target.value);
                              if (instagramRequiresTwoFactor) {
                                setInstagramRequiresTwoFactor(false);
                                setInstagramTwoFactorCode("");
                              }
                            }}
                          />
                        </label>
                      </>
                    )}
                    {instagramRequiresTwoFactor && (
                      <label>
                        <span>2-step verification code</span>
                        <input
                          autoFocus
                          className="macos-input"
                          inputMode="numeric"
                          required={instagramTwoFactorMethod !== "approval"}
                          placeholder={
                            instagramTwoFactorMethod === "approval"
                              ? "Enter 6-digit code (optional if approved in app)"
                              : "123456"
                          }
                          value={instagramTwoFactorCode}
                          onChange={(event) => setInstagramTwoFactorCode(event.target.value)}
                        />
                      </label>
                    )}
                    {settingsMessage && !integrationError && (
                      <p className="phone-otp-success">
                        {settingsMessage}
                      </p>
                    )}
                    {integrationError && (
                      <p className="auth-error">{integrationError}</p>
                    )}
                    {integrationError &&
                      instagramAuthMode === "password" &&
                      /incorrect|blocked|flagged|checkpoint|limit/i.test(integrationError) && (
                        <button
                          type="button"
                          className="text-button macos-control"
                          onClick={() => {
                            setInstagramAuthMode("cookie");
                            setInstagramRequiresTwoFactor(false);
                            setIntegrationError("");
                          }}
                        >
                          Use Browser session cookie instead →
                        </button>
                      )}
                    <div className="modal-actions-stack">
                      <button
                        type="submit"
                        className="primary-button full"
                        disabled={integrationSaving !== null}
                      >
                        {integrationSaving === "instagram"
                          ? instagramAuthMode === "cookie" && !instagramRequiresTwoFactor
                            ? "Verifying cookie…"
                            : "Logging into Instagram…"
                          : instagramAuthMode === "cookie" && !instagramRequiresTwoFactor
                            ? "Verify session cookie & connect"
                            : instagramRequiresTwoFactor
                              ? instagramTwoFactorMethod === "approval" && !instagramTwoFactorCode.trim()
                                ? "Check app approval & connect"
                                : "Verify 2FA & connect"
                              : "Login & connect Instagram"}{" "}
                        <span>→</span>
                      </button>
                      <div className="modal-secondary-row">
                        {(instagramRequiresTwoFactor ||
                          instagramIntegration.connected ||
                          instagramIntegration.hasPassword ||
                          instagramIntegration.authState === "requires_2fa" ||
                          instagramIntegration.authState === "checkpoint" ||
                          Boolean(integrationError)) && (
                          <button
                            type="button"
                            className="text-button macos-control"
                            disabled={integrationSaving !== null}
                            onClick={() => void resetInstagramSession()}
                          >
                            {integrationSaving === "instagram_reset"
                              ? "Resetting…"
                              : "Reset login / Clear session"}
                          </button>
                        )}
                        {instagramIntegration.connected && (
                          <button
                            type="button"
                            className="text-button macos-control modal-danger-link"
                            disabled={integrationSaving !== null}
                            onClick={() => void disconnectInstagramIntegration("unlink")}
                          >
                            Unlink {instagramIntegration.displayHandle}
                          </button>
                        )}
                        <button
                          type="button"
                          className="text-button macos-control"
                          onClick={() => {
                            setInstagramConnectOpen(false);
                            openSettingsIntegrations();
                          }}
                        >
                          Settings → Integrations
                        </button>
                      </div>
                    </div>
                  </form>
                </div>
              </div>
            )}
            {phonePopupOpen && !phoneVerified && (
              <div
                className="modal-backdrop"
                onClick={dismissPhonePopup}
              >
                <div
                  className="auth-modal phone-verify-modal"
                  role="dialog"
                  aria-modal="true"
                  aria-labelledby="phone-verify-modal-title"
                  onClick={(event) => event.stopPropagation()}
                >
                  <button
                    type="button"
                    className="close-button"
                    aria-label="Skip phone verification"
                    onClick={dismissPhonePopup}
                  >
                    ×
                  </button>
                  <div className="phone-popup-head">
                    <span className="modal-brand-badge phone" aria-hidden="true">
                      <Smartphone size={20} strokeWidth={2} />
                    </span>
                    <div className="phone-popup-tabs" role="tablist">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={phonePopupTab === "verify"}
                      className={`phone-popup-tab${phonePopupTab === "verify" ? " active" : ""}`}
                      onClick={() => {
                        setPhonePopupTab("verify");
                        setPhonePopupLoginError("");
                        setPhonePopupLoginMessage("");
                      }}
                    >
                      Verify number
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={phonePopupTab === "login"}
                      className={`phone-popup-tab${phonePopupTab === "login" ? " active" : ""}`}
                      onClick={() => {
                        setPhonePopupTab("login");
                        setPhoneVerificationError("");
                        setPhonePopupLoginError("");
                      }}
                    >
                      Log in
                    </button>
                  </div>
                  </div>

                  {phonePopupTab === "verify" ? (
                    <>
                      <span className="modal-kicker">
                        {phoneOtpSent ? "Step 2 of 2 · SMS OTP" : "One-time mobile check · ₹10 Bonus"}
                      </span>
                      <h2 id="phone-verify-modal-title">
                        {phoneOtpSent
                          ? "Enter 6-digit OTP"
                          : "Verify your mobile number"}
                      </h2>
                      <p className="phone-popup-subtitle">
                        {phoneOtpSent
                          ? `Enter the 6-digit SMS code sent to ${formatPhoneForDisplay(phoneOtpSentTo || phoneInput)}.`
                          : "Verify your +91 mobile number now to unlock wallet recharges and qualify for the ₹10 first-recharge bonus, or skip for later."}
                      </p>

                      {!phoneOtpSent ? (
                        <form className="phone-popup-form" onSubmit={sendPhoneOtp}>
                          <div className="phone-input-field">
                            <span className="phone-prefix-chip" aria-hidden="true">
                              {phoneInput.trim().startsWith("+") ? "IN" : "+91"}
                            </span>
                            <input
                              autoFocus
                              className="macos-input phone-number-input"
                              aria-label="Indian mobile number"
                              autoComplete="tel"
                              inputMode="tel"
                              placeholder="98765 43210"
                              required
                              type="tel"
                              value={phoneInput}
                              onChange={(event) => {
                                setPhoneInput(event.target.value);
                                if (phoneVerificationError) setPhoneVerificationError("");
                              }}
                            />
                          </div>
                          {phoneVerificationError && (
                            <p className="auth-error phone-card-error" role="alert">
                              {phoneVerificationError}
                            </p>
                          )}
                          <button
                            type="submit"
                            className="primary-button full"
                            disabled={phoneVerificationLoading}
                          >
                            {phoneVerificationLoading ? "Sending OTP..." : "Send OTP"}{" "}
                            {!phoneVerificationLoading && <span>→</span>}
                          </button>
                        </form>
                      ) : (
                        <form className="phone-popup-form" onSubmit={verifyPhoneOtp}>
                          <input
                            autoFocus
                            className="macos-input phone-otp-input"
                            aria-label="6-digit OTP verification code"
                            autoComplete="one-time-code"
                            inputMode="numeric"
                            maxLength={6}
                            pattern="[0-9]{6}"
                            placeholder="Enter 6-digit OTP"
                            required
                            type="text"
                            value={phoneOtp}
                            onChange={(event) => {
                              setPhoneOtp(normalizeOtpCode(event.target.value));
                              if (phoneVerificationError) setPhoneVerificationError("");
                            }}
                          />
                          {phoneVerificationMessage && !phoneVerificationError && (
                            <p className="phone-otp-success" role="status">
                              {phoneVerificationMessage}
                            </p>
                          )}
                          {phoneVerificationError && (
                            <p className="auth-error phone-card-error" role="alert">
                              {phoneVerificationError}
                            </p>
                          )}
                          <button
                            type="submit"
                            className="primary-button full"
                            disabled={phoneVerificationLoading || !isValidOtpCode(phoneOtp)}
                          >
                            {phoneVerificationLoading ? "Verifying..." : "Verify phone"}{" "}
                            {!phoneVerificationLoading && <span>✓</span>}
                          </button>
                          <div className="phone-otp-meta">
                            <button
                              type="button"
                              className="phone-link-action"
                              disabled={phoneVerificationLoading || phoneResendCooldown > 0}
                              onClick={() => void sendPhoneOtp()}
                            >
                              {phoneResendCooldown > 0
                                ? `Resend OTP in ${phoneResendCooldown}s`
                                : "Resend OTP"}
                            </button>
                            <span className="phone-meta-dot" aria-hidden="true">
                              ·
                            </span>
                            <button
                              type="button"
                              className="phone-link-action"
                              disabled={phoneVerificationLoading}
                              onClick={resetPhoneOtpFlow}
                            >
                              Change number
                            </button>
                          </div>
                        </form>
                      )}

                      <div className="phone-popup-footer">
                        <button
                          type="button"
                          className="phone-popup-skip"
                          disabled={phoneVerificationLoading}
                          onClick={dismissPhonePopup}
                        >
                          Skip for now
                        </button>
                        <button
                          type="button"
                          className="phone-link-action"
                          disabled={phoneVerificationLoading}
                          onClick={() => {
                            setPhonePopupTab("login");
                            setPhoneVerificationError("");
                            setPhonePopupLoginError("");
                          }}
                        >
                          Already verified? Log in →
                        </button>
                      </div>
                    </>
                  ) : (
                    <>
                      <span className="modal-kicker">Switch or sign in</span>
                      <h2 id="phone-verify-modal-title">Log in to LeadGlut</h2>
                      <p className="phone-popup-subtitle">
                        {phonePopupLoginMethod === "phone"
                          ? "Sign in with a +91 number already linked to an existing LeadGlut account."
                          : "Use Email, Google, Facebook, or switch directly to Phone OTP login."}
                      </p>

                      {phonePopupLoginMethod === "account" ? (
                        <form
                          className="phone-popup-form"
                          onSubmit={loginFromPhonePopupWithEmail}
                        >
                          <label>
                            Email address
                            <input
                              required
                              type="email"
                              value={phonePopupEmail}
                              onChange={(event) => setPhonePopupEmail(event.target.value)}
                              placeholder="you@company.com"
                            />
                          </label>
                          <label>
                            Password
                            <PasswordInput
                              required
                              minLength={6}
                              value={phonePopupPassword}
                              onChange={(event) => setPhonePopupPassword(event.target.value)}
                              placeholder="••••••••"
                            />
                          </label>
                          {phonePopupLoginError && (
                            <p className="auth-error phone-card-error" role="alert">
                              {phonePopupLoginError}
                            </p>
                          )}
                          {phonePopupLoginMessage && (
                            <p className="phone-otp-success" role="status">
                              {phonePopupLoginMessage}
                            </p>
                          )}
                          <button
                            type="submit"
                            className="primary-button full"
                            disabled={phonePopupLoginLoading}
                          >
                            {phonePopupLoginLoading ? "Signing in..." : "Log in"}{" "}
                            {!phonePopupLoginLoading && <span>→</span>}
                          </button>
                          <div className="auth-divider">
                            <span>or</span>
                          </div>
                          <button
                            type="button"
                            className="google-button"
                            disabled={phonePopupLoginLoading}
                            onClick={() =>
                              void loginFromPhonePopupWithSocial(
                                new GoogleAuthProvider(),
                                "Google",
                              )
                            }
                          >
                            <span className="google-mark">G</span>Continue with Google
                          </button>
                          <button
                            type="button"
                            className="facebook-button"
                            disabled={phonePopupLoginLoading}
                            onClick={() => {
                              const provider = new FacebookAuthProvider();
                              provider.addScope("email");
                              return void loginFromPhonePopupWithSocial(
                                provider,
                                "Facebook",
                              );
                            }}
                          >
                            <span className="facebook-mark">f</span>Continue with Facebook
                          </button>
                          <button
                            type="button"
                            className="text-button phone-popup-method-toggle"
                            disabled={phonePopupLoginLoading}
                            onClick={() => {
                              setPhonePopupLoginMethod("phone");
                              setPhonePopupLoginError("");
                              setPhonePopupLoginMessage("");
                            }}
                          >
                            Sign in with verified mobile OTP →
                          </button>
                        </form>
                      ) : !phonePopupLoginOtpSent ? (
                        <form
                          className="phone-popup-form"
                          onSubmit={sendPopupLoginPhoneOtp}
                        >
                          <div className="phone-input-field">
                            <span className="phone-prefix-chip" aria-hidden="true">
                              {phonePopupLoginPhone.trim().startsWith("+") ? "IN" : "+91"}
                            </span>
                            <input
                              autoFocus
                              className="macos-input phone-number-input"
                              aria-label="Linked Indian mobile number"
                              autoComplete="tel"
                              inputMode="tel"
                              placeholder="98765 43210"
                              required
                              type="tel"
                              value={phonePopupLoginPhone}
                              onChange={(event) => {
                                setPhonePopupLoginPhone(event.target.value);
                                if (phonePopupLoginError) setPhonePopupLoginError("");
                              }}
                            />
                          </div>
                          {phonePopupLoginError && (
                            <p className="auth-error phone-card-error" role="alert">
                              {phonePopupLoginError}
                            </p>
                          )}
                          <button
                            type="submit"
                            className="primary-button full"
                            disabled={phonePopupLoginLoading}
                          >
                            {phonePopupLoginLoading ? "Sending OTP..." : "Send login OTP"}{" "}
                            {!phonePopupLoginLoading && <span>→</span>}
                          </button>
                          <button
                            type="button"
                            className="text-button phone-popup-method-toggle"
                            disabled={phonePopupLoginLoading}
                            onClick={() => {
                              setPhonePopupLoginMethod("account");
                              setPhonePopupLoginError("");
                            }}
                          >
                            ← Back to Email / Google login
                          </button>
                        </form>
                      ) : (
                        <form
                          className="phone-popup-form"
                          onSubmit={verifyPopupLoginPhoneOtp}
                        >
                          <input
                            autoFocus
                            className="macos-input phone-otp-input"
                            aria-label="6-digit login OTP"
                            autoComplete="one-time-code"
                            inputMode="numeric"
                            maxLength={6}
                            pattern="[0-9]{6}"
                            placeholder="Enter 6-digit OTP"
                            required
                            type="text"
                            value={phonePopupLoginOtp}
                            onChange={(event) => {
                              setPhonePopupLoginOtp(normalizeOtpCode(event.target.value));
                              if (phonePopupLoginError) setPhonePopupLoginError("");
                            }}
                          />
                          {phonePopupLoginMessage && !phonePopupLoginError && (
                            <p className="phone-otp-success" role="status">
                              {phonePopupLoginMessage}
                            </p>
                          )}
                          {phonePopupLoginError && (
                            <p className="auth-error phone-card-error" role="alert">
                              {phonePopupLoginError}
                            </p>
                          )}
                          <button
                            type="submit"
                            className="primary-button full"
                            disabled={
                              phonePopupLoginLoading || !isValidOtpCode(phonePopupLoginOtp)
                            }
                          >
                            {phonePopupLoginLoading ? "Signing in..." : "Verify & Log in"}{" "}
                            {!phonePopupLoginLoading && <span>→</span>}
                          </button>
                          <div className="phone-otp-meta">
                            <button
                              type="button"
                              className="phone-link-action"
                              disabled={phonePopupLoginLoading || phonePopupLoginCooldown > 0}
                              onClick={() => void sendPopupLoginPhoneOtp()}
                            >
                              {phonePopupLoginCooldown > 0
                                ? `Resend OTP in ${phonePopupLoginCooldown}s`
                                : "Resend OTP"}
                            </button>
                            <span className="phone-meta-dot" aria-hidden="true">
                              ·
                            </span>
                            <button
                              type="button"
                              className="phone-link-action"
                              disabled={phonePopupLoginLoading}
                              onClick={() => {
                                setPhonePopupLoginOtpSent(false);
                                setPhonePopupLoginOtp("");
                                setPhonePopupLoginError("");
                                setPhonePopupLoginMessage("");
                                phonePopupLoginConfirmRef.current = null;
                              }}
                            >
                              Change number
                            </button>
                          </div>
                        </form>
                      )}

                      <div className="phone-popup-footer">
                        <button
                          type="button"
                          className="phone-link-action"
                          disabled={phonePopupLoginLoading}
                          onClick={() => {
                            setPhonePopupTab("verify");
                            setPhonePopupLoginError("");
                          }}
                        >
                          ← Back to verify phone
                        </button>
                        <button
                          type="button"
                          className="phone-popup-skip"
                          disabled={phonePopupLoginLoading}
                          onClick={dismissPhonePopup}
                        >
                          Skip for now
                        </button>
                      </div>
                    </>
                  )}
                  <div
                    ref={phoneRecaptchaContainerRef}
                    id="phone-otp-recaptcha"
                    className="phone-recaptcha-slot"
                  />
                </div>
              </div>
            )}
            {signOutConfirmOpen && (
              <div
                className="modal-backdrop"
                onClick={() => setSignOutConfirmOpen(false)}
              >
                <div
                  className="whatsapp-modal"
                  role="dialog"
                  aria-modal="true"
                  aria-labelledby="signout-confirm-title"
                  onClick={(event) => event.stopPropagation()}
                >
                  <button
                    type="button"
                    className="close-button"
                    aria-label="Cancel sign out"
                    onClick={() => setSignOutConfirmOpen(false)}
                  >
                    ×
                  </button>
                  <span className="modal-kicker">Account session</span>
                  <h2 id="signout-confirm-title">Sign out of LeadGlut?</h2>
                  <p>
                    Your linked WhatsApp, Google Messages, and Instagram connections will stay saved for when you sign back in.
                  </p>
                  <div className="signout-confirm-actions">
                    <button
                      type="button"
                      className="text-button macos-control"
                      onClick={() => setSignOutConfirmOpen(false)}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      className="primary-button macos-control"
                      onClick={() => void signOut()}
                    >
                      Yes, sign out
                    </button>
                  </div>
                </div>
              </div>
            )}
            {deleteConfirmLeadIds && deleteConfirmLeadIds.length > 0 && (
              <div
                className="modal-backdrop"
                onClick={() => !deletingLeads && setDeleteConfirmLeadIds(null)}
              >
                <div
                  className="whatsapp-modal"
                  role="dialog"
                  aria-modal="true"
                  aria-labelledby="delete-leads-confirm-title"
                  onClick={(event) => event.stopPropagation()}
                >
                  <button
                    type="button"
                    className="close-button"
                    aria-label="Cancel delete"
                    disabled={deletingLeads}
                    onClick={() => setDeleteConfirmLeadIds(null)}
                  >
                    ×
                  </button>
                  <span className="modal-kicker">Saved leads</span>
                  <h2 id="delete-leads-confirm-title">
                    {deleteConfirmLeadIds.length === 1
                      ? "Delete this saved lead?"
                      : `Delete ${deleteConfirmLeadIds.length} selected leads?`}
                  </h2>
                  <p>
                    {deleteConfirmLeadIds.length === 1
                      ? "This removes the lead from your Saved leads list permanently."
                      : "This removes these selected leads from your Saved leads list permanently."}
                  </p>
                  <div className="signout-confirm-actions">
                    <button
                      type="button"
                      className="text-button macos-control"
                      disabled={deletingLeads}
                      onClick={() => setDeleteConfirmLeadIds(null)}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      className="danger-button macos-control"
                      disabled={deletingLeads}
                      onClick={() => void confirmDeleteSavedLeads()}
                    >
                      {deletingLeads ? "Deleting…" : "Yes, delete"}
                    </button>
                  </div>
                </div>
              </div>
            )}
            <LeadCrmModal
              key={crmModalLead?.id || "closed-crm"}
              lead={crmModalLead}
              saving={crmSaving}
              onClose={() => setCrmModalLead(null)}
              onSave={saveLeadCrmUpdate}
            />
            <OutreachQueueModal
              open={queueModalOpen}
              loading={queueLoading}
              acting={queueActing}
              summary={queueSummary}
              onClose={() => setQueueModalOpen(false)}
              onRefresh={refreshQueueSummary}
              onAction={runQueueControlAction}
            />
          </section>
          {toast && (
            <div className="app-toast" role="status">
              {toast}
            </div>
          )}
        </main>
      </>
    );
  }

  return (
    <>
      <ActionFeedback state={actionFeedback} />
      <Script
        src="https://checkout.razorpay.com/v1/checkout.js"
        strategy="afterInteractive"
      />
      <main className="landing-page">
        <LandingPage>
          <nav className="top-nav">
            <Logo />
            <div className="nav-links">
              <a href="#how">How it works</a>
              <a href="#features">Features</a>
              <a href="#integrations">Integrations</a>
              <a href="#pricing">Pricing</a>
              <a href="#faq">FAQ</a>
            </div>
            <div className="nav-actions">
              <button
                className="login-button"
                onClick={() => openAuth("signin")}
              >
                Sign in
              </button>
              <button className="nav-cta" onClick={() => openAuth("signup")}>
                Get started <span>→</span>
              </button>
            </div>
          </nav>
          <section className="hero">
            <div className="hero-copy">
              <div className="pill">
                <span className="pulse-dot"></span> The smarter way to grow
              </div>
              <h1>
                Meet the people
                <br />
                <i>looking for you.</i>
              </h1>
              <p>
                LeadGlut finds high-intent leads that match your business — so
                you can spend less time searching and more time growing.
              </p>
              <div className="hero-actions">
                <button
                  className="primary-button large"
                  onClick={() => openAuth("signup")}
                >
                  Start finding leads <span>→</span>
                </button>
                <button className="play-button">
                  <span>▶</span> See how it works
                </button>
              </div>
              <div className="trusted">
                <span>Trusted by ambitious teams</span>
                <div className="trust-logos">
                  <b>northstar</b>
                  <b>LOOM</b>
                  <b className="serif">arc.</b>
                  <b>◒ notion</b>
                </div>
              </div>
            </div>
            <LandingHeroVisual />
          </section>
          <LiveLeadPreview />
          <section className="feature-strip">
            <div>
              <span className="feature-number">01</span>
              <span>
                <b>Precision matching</b>
                <small>Leads built around your criteria.</small>
              </span>
            </div>
            <div>
              <span className="feature-number">02</span>
              <span>
                <b>Pay for intent</b>
                <small>Just ₹1 for every qualified lead.</small>
              </span>
            </div>
            <div>
              <span className="feature-number">03</span>
              <span>
                <b>Grow with confidence</b>
                <small>Every lead, a step forward.</small>
              </span>
            </div>
          </section>
          <AutoShowcase />
          <section className="landing-story reveal" id="how" data-reveal>
            <div className="story-copy">
              <span className="panel-kicker">How it works</span>
              <h2>Your next best customer is already looking.</h2>
              <p>
                LeadGlut turns scattered signals into a clear, actionable
                pipeline. Discover, understand and connect with people who fit
                your business.
              </p>
              <button
                className="text-button"
                onClick={() => openAuth("signup")}
              >
                Build your first audience →
              </button>
            </div>
            <div className="story-cards">
              <div className="story-card">
                <span className="story-number">01</span>
                <strong>Define your ideal lead</strong>
                <small>Choose the signal that matters to you.</small>
              </div>
              <div className="story-card raised">
                <span className="story-number">02</span>
                <strong>Get matched instantly</strong>
                <small>High-intent people, not noisy lists.</small>
              </div>
              <div className="story-card">
                <span className="story-number">03</span>
                <strong>Move with confidence</strong>
                <small>Every rupee works harder.</small>
              </div>
            </div>
          </section>
          <section className="feature-section reveal" id="features" data-reveal>
            <div className="section-heading">
              <span className="panel-kicker">Our features</span>
              <h2>Everything you need to find the right people.</h2>
              <p>
                From first signal to first conversation, LeadGlut keeps your
                lead workflow simple and focused.
              </p>
            </div>
            <div className="feature-grid">
              <article>
                <span className="feature-icon">⌕</span>
                <h3>Robust lead discovery</h3>
                <p>
                  Search by industry, location and buying intent instead of
                  noisy lists.
                </p>
              </article>
              <article>
                <span className="feature-icon">✦</span>
                <h3>Smart lead scoring</h3>
                <p>
                  See which prospects deserve your attention first with clear
                  intent signals.
                </p>
              </article>
              <article>
                <span className="feature-icon">↗</span>
                <h3>Action-ready workflow</h3>
                <p>
                  Save, review and contact leads from one calm, collaborative
                  workspace.
                </p>
              </article>
            </div>
          </section>
          <section
            className="integrations-section reveal"
            id="integrations"
            data-reveal
          >
            <div className="integration-copy">
              <span className="panel-kicker">Integrations</span>
              <h2>All your lead sources, working together.</h2>
              <p>
                Connect the tools you already use and keep every conversation,
                signal and follow-up in one clear view.
              </p>
              <div className="integration-chips">
                <span>WhatsApp</span>
                <span>Google</span>
                <span>Instagram</span>
                <span>Webhooks</span>
              </div>
              <button
                className="text-button"
                onClick={() => openAuth("signup")}
              >
                Connect your workspace <span>→</span>
              </button>
            </div>
            <div className="integration-preview">
              <div className="preview-top">
                <span>
                  <i></i>
                  <i></i>
                  <i></i>
                </span>
                <small>leadglut / integrations</small>
                <b>•••</b>
              </div>
              <div className="preview-body">
                <div className="preview-sidebar">
                  <strong>Sources</strong>
                  <span className="active">
                    All leads <b>248</b>
                  </span>
                  <span>
                    WhatsApp <b>86</b>
                  </span>
                  <span>
                    Instagram <b>64</b>
                  </span>
                  <span>
                    Webhooks <b>98</b>
                  </span>
                </div>
                <div className="preview-main">
                  <div className="preview-heading">
                    <span>
                      <small>CONNECTED SOURCES</small>
                      <strong>Lead flow overview</strong>
                    </span>
                    <em>Live</em>
                  </div>
                  <div className="preview-chart">
                    <span></span>
                    <span></span>
                    <span></span>
                    <span></span>
                    <span></span>
                    <span></span>
                    <span></span>
                  </div>
                  <div className="preview-status">
                    <span>
                      <i className="status-dot"></i> 4 sources synced
                    </span>
                    <b>+28 this week</b>
                  </div>
                </div>
              </div>
            </div>
          </section>
          <section
            className="benefits-section reveal"
            id="benefits"
            data-reveal
          >
            <div className="section-heading">
              <span className="panel-kicker">Our benefits</span>
              <h2>Built to make every conversation count.</h2>
            </div>
            <div className="benefit-grid">
              <div>
                <strong>01</strong>
                <h3>Save hours every week</h3>
                <p>
                  Stop searching across disconnected sources and focus on
                  qualified opportunities.
                </p>
              </div>
              <div>
                <strong>02</strong>
                <h3>Spend with confidence</h3>
                <p>
                  At ₹1 per qualified lead, your budget stays predictable and
                  transparent.
                </p>
              </div>
              <div>
                <strong>03</strong>
                <h3>Grow at your pace</h3>
                <p>
                  Start small, learn what works and scale your outreach when you
                  are ready.
                </p>
              </div>
            </div>
          </section>
          <section className="why-section reveal" id="why" data-reveal>
            <div className="why-content">
              <span className="panel-kicker">Why choose us</span>
              <h2>
                Find better leads.
                <br />
                <i>Without the busywork.</i>
              </h2>
              <p>
                LeadGlut gives you a focused, affordable way to reach people who
                are already looking for what you offer.
              </p>
              <button
                className="text-button"
                onClick={() => openAuth("signup")}
              >
                Start finding better leads <span>→</span>
              </button>
            </div>
            <div className="why-points">
              <div>
                <span className="why-point-icon">⌕</span>
                <span>
                  <strong>Relevant from the start</strong>
                  <small>
                    Search by the industry, location and intent that matter to
                    your business.
                  </small>
                </span>
                <b>01</b>
              </div>
              <div>
                <span className="why-point-icon">₹</span>
                <span>
                  <strong>Transparent by design</strong>
                  <small>
                    Every qualified lead costs just ₹1. No monthly lock-in or
                    hidden fees.
                  </small>
                </span>
                <b>02</b>
              </div>
              <div>
                <span className="why-point-icon">↗</span>
                <span>
                  <strong>Made for action</strong>
                  <small>
                    Review, save and start conversations from one simple
                    workspace.
                  </small>
                </span>
                <b>03</b>
              </div>
            </div>
          </section>
          <section className="landing-details" aria-label="How LeadGlut works">
            <div className="detail-intro">
              <span className="panel-kicker">Built for momentum</span>
              <h2>
                Less hunting.
                <br />
                <i>More growing.</i>
              </h2>
              <p>
                LeadGlut keeps your pipeline focused on people who are most
                likely to say yes. Set your criteria once, then spend your time
                having better conversations.
              </p>
            </div>
            <div className="detail-list">
              <div>
                <span>01</span>
                <strong>Tell us who you want to reach</strong>
                <small>
                  Pick an industry, location and intent that fit your business.
                </small>
              </div>
              <div>
                <span>02</span>
                <strong>Review your best matches</strong>
                <small>
                  Get a clear list of relevant, high-intent prospects.
                </small>
              </div>
              <div>
                <span>03</span>
                <strong>Turn insight into action</strong>
                <small>
                  Save the right leads and start conversations from one
                  workspace.
                </small>
              </div>
            </div>
          </section>
          <section className="landing-banner pricing-section" id="pricing">
            <div className="pricing-copy">
              <span className="panel-kicker">Simple, transparent pricing</span>
              <h2>
                Every qualified lead
                <br />
                <i>just ₹1.</i>
              </h2>
              <p>
                No confusing plans or long-term commitments. Add balance when
                you need it and pay only for the leads you unlock.
              </p>
              <div className="pricing-points">
                <span>✓ No monthly fee</span>
                <span>✓ ₹10 after phone verification and a ₹100+ recharge</span>
                <span>✓ Pay only for what you use</span>
              </div>
            </div>
            <div className="price-card">
              <span className="price-label">PAY PER LEAD</span>
              <strong>₹1</strong>
              <span className="price-unit">for every qualified lead</span>
              <button
                className="primary-button large"
                onClick={() => openAuth("signup")}
              >
                Create your workspace <span>→</span>
              </button>
            </div>
          </section>
          <section
            className="testimonials-section reveal"
            id="testimonials"
            data-reveal
          >
            <div className="section-heading">
              <span className="panel-kicker">Our testimonials</span>
              <h2>Good leads make good stories.</h2>
            </div>
            <div className="testimonial-grid">
              <blockquote>
                “LeadGlut helped us stop guessing and start having conversations
                with the right prospects.”
                <footer>
                  <b>Riya Mehta</b>
                  <small>Growth lead, Northstar</small>
                </footer>
              </blockquote>
              <blockquote>
                “The ₹1 pricing is refreshingly simple. We can test new
                audiences without risking our budget.”
                <footer>
                  <b>Arjun Kapoor</b>
                  <small>Founder, Arc Studio</small>
                </footer>
              </blockquote>
              <blockquote>
                “Everything feels focused, from discovery to follow-up. Our team
                finally works from the same list.”
                <footer>
                  <b>Neha Sharma</b>
                  <small>Sales manager, Loom</small>
                </footer>
              </blockquote>
            </div>
          </section>
          <section className="faq-section reveal" id="faq" data-reveal>
            <div className="section-heading">
              <span className="panel-kicker">Frequently asked questions</span>
              <h2>Questions, answered clearly.</h2>
            </div>
            <div className="faq-list">
              <details open>
                <summary>How much does one lead cost?</summary>
                <p>
                  Every qualified lead costs just ₹1. There are no monthly plans
                  or hidden platform fees.
                </p>
              </details>
              <details>
                <summary>Can I start before adding payment details?</summary>
                <p>
                  A one-time ₹10 bonus is credited after phone verification and
                  your first captured recharge of at least ₹100.
                </p>
              </details>
              <details>
                <summary>What makes a lead qualified?</summary>
                <p>
                  We match leads to the industry, location and intent criteria
                  you choose in your workspace.
                </p>
              </details>
              <details>
                <summary>Can my team use the same workspace?</summary>
                <p>
                  Yes. LeadGlut is designed to keep your team aligned around one
                  shared lead list.
                </p>
              </details>
            </div>
          </section>
          <footer className="landing-footer" id="about">
            <div className="footer-brand">
              <Logo />
              <p>
                High-intent leads for teams that care about the next right
                customer.
              </p>
            </div>
            <div className="footer-links">
              <div>
                <strong>Product</strong>
                <a href="#how">How it works</a>
                <a href="#pricing">Pricing</a>
                <a href="#about">About LeadGlut</a>
              </div>
              <div>
                <strong>Company</strong>
                <a href="/our-story">Our story</a>
                <a href="/contact">Contact</a>
                <a href="/privacy">Privacy</a>
              </div>
              <div>
                <strong>Get started</strong>
                <button onClick={() => openAuth("signup")}>
                  Create account
                </button>
                <button onClick={() => openAuth("signin")}>Sign in</button>
              </div>
            </div>
            <div className="footer-bottom">
              <span>© 2026 LeadGlut. Built for better growth.</span>
              <span>Made with intention ✦</span>
            </div>
          </footer>
          {authOpen && (
            <div className="modal-backdrop" onClick={() => setAuthOpen(false)}>
              <form
                className="auth-modal"
                onSubmit={enterApp}
                onClick={(event) => event.stopPropagation()}
              >
                <button
                  type="button"
                  className="close-button"
                  onClick={() => setAuthOpen(false)}
                >
                  ×
                </button>
                <Logo />
                <span className="modal-kicker">
                  {authMode === "signup"
                    ? "Start your growth story"
                    : authMode === "reset"
                      ? "Account recovery"
                      : authMode === "verify"
                        ? "One quick step"
                        : "Welcome back"}
                </span>
                <h2>
                  {authMode === "signup"
                    ? "Create your account"
                    : authMode === "reset"
                      ? "Reset your password"
                      : authMode === "verify"
                        ? "Verify your email"
                        : "Sign in to LeadGlut"}
                </h2>
                <p>
                  {authMode === "signup"
                    ? "Your next customer is closer than you think."
                    : authMode === "reset"
                      ? "Enter your email and we'll send you a secure reset link."
                      : authMode === "verify"
                        ? "Check your inbox, click the verification link, then come back here."
                        : "Pick up where you left off."}
                </p>
                {authMode === "signup" && (
                  <label>
                    Full name
                    <input
                      value={fullName}
                      onChange={(event) => setFullName(event.target.value)}
                      placeholder="Akhand Pratap Singh"
                    />
                  </label>
                )}
                {authMode !== "verify" && (
                  <label>
                    Email address
                    <input
                      required
                      type="email"
                      value={authEmail}
                      onChange={(event) => setAuthEmail(event.target.value)}
                      placeholder="you@company.com"
                    />
                  </label>
                )}
                {(authMode === "signup" || authMode === "signin") && (
                  <label>
                    Password
                    <PasswordInput
                      required
                      minLength={6}
                      value={authPassword}
                      onChange={(event) => setAuthPassword(event.target.value)}
                      placeholder="••••••••"
                    />
                  </label>
                )}
                {authMode === "signin" && (
                  <button
                    type="button"
                    className="forgot-password"
                    onClick={() => {
                      setAuthError("");
                      setAuthMessage("");
                      setAuthMode("reset");
                    }}
                  >
                    Forgot password?
                  </button>
                )}
                {authMode === "verify" && (
                  <div className="verification-note">
                    <strong>{authEmail || auth.currentUser?.email}</strong>
                    {authMessage && <span>{authMessage}</span>}
                  </div>
                )}
                {authError && <p className="auth-error">{authError}</p>}
                {authMessage && authMode !== "verify" && (
                  <p className="auth-message">{authMessage}</p>
                )}
                {authMode === "verify" ? (
                  <>
                    <button
                      type="submit"
                      disabled={authLoading}
                      className="primary-button full"
                    >
                      {authLoading
                        ? "Checking..."
                        : "I've verified my email"}{" "}
                      {!authLoading && <span>→</span>}
                    </button>
                    <button
                      type="button"
                      disabled={authLoading}
                      className="text-button verification-resend"
                      onClick={resendVerificationEmail}
                    >
                      {authLoading ? "Sending..." : "Resend verification email"}
                    </button>
                    <div className="auth-switch">
                      Want to use another account?{" "}
                      <button
                        type="button"
                        onClick={() => {
                          pendingVerificationRef.current = false;
                          setAuthError("");
                          setAuthMessage("");
                          setAuthMode("signin");
                        }}
                      >
                        Sign in
                      </button>
                    </div>
                  </>
                ) : (
                  <>
                    <button
                      type="submit"
                      disabled={authLoading}
                      className="primary-button full"
                    >
                      {authLoading
                        ? "Please wait..."
                        : authMode === "signup"
                          ? "Create free account"
                          : authMode === "reset"
                            ? "Send reset link"
                            : "Sign in"}{" "}
                      {!authLoading && <span>→</span>}
                    </button>
                    {(authMode === "signin" || authMode === "signup") && (
                      <>
                        <div className="auth-divider">
                          <span>or</span>
                        </div>
                        <button
                          type="button"
                          disabled={authLoading}
                          className="google-button"
                          onClick={signInWithGoogle}
                        >
                          <span className="google-mark">G</span>Continue with
                          Google
                        </button>
                        <button
                          type="button"
                          disabled={authLoading}
                          className="facebook-button"
                          onClick={signInWithFacebook}
                        >
                          <span className="facebook-mark">f</span>Continue with
                          Facebook
                        </button>
                      </>
                    )}
                    <div className="auth-switch">
                      {authMode === "signup"
                        ? "Already have an account?"
                        : authMode === "reset"
                          ? "Remember your password?"
                          : "New to LeadGlut?"}{" "}
                      <button
                        type="button"
                        onClick={() => {
                          setAuthError("");
                          setAuthMessage("");
                          setAuthMode(
                            authMode === "signup" ? "signin" : "signup",
                          );
                        }}
                      >
                        {authMode === "signup"
                          ? "Sign in"
                          : authMode === "reset"
                            ? "Sign in"
                            : "Create account"}
                      </button>
                    </div>
                  </>
                )}
                <small className="demo-hint">
                  Secured by Firebase Authentication.
                </small>
              </form>
            </div>
          )}
          {maintenanceNoticeOpen && (
            <div
              className="maintenance-notice-backdrop"
              role="dialog"
              aria-modal="true"
              onClick={() => setMaintenanceNoticeOpen(false)}
            >
              <div
                className="maintenance-notice"
                onClick={(event) => event.stopPropagation()}
              >
                <button
                  type="button"
                  className="close-button"
                  onClick={() => setMaintenanceNoticeOpen(false)}
                >
                  ×
                </button>
                <div className="maintenance-icon">✦</div>
                <span className="modal-kicker">Temporarily unavailable</span>
                <h2>Sign in is taking a short break</h2>
                <p>{maintenance.message}</p>
                <small>Our team is working on it. Please try again soon.</small>
                <button
                  type="button"
                  className="primary-button full"
                  onClick={() => setMaintenanceNoticeOpen(false)}
                >
                  Okay, got it <span>→</span>
                </button>
              </div>
            </div>
          )}
        </LandingPage>
      </main>
    </>
  );
}
