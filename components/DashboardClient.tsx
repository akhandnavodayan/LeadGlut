"use client";

import dynamic from "next/dynamic";
import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import Script from "next/script";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  ArrowUpRight,
  BadgeCheck,
  Bell,
  Bookmark,
  Calendar,
  Check,
  CheckCircle2,
  Copy,
  CreditCard,
  Crown,
  Download,
  FileText,
  Globe,
  HelpCircle,
  Home,
  IndianRupee,
  Lock,
  Mail,
  MapPin,
  MessageCircle,
  MessageSquare,
  MoreHorizontal,
  Phone,
  Search as SearchIcon,
  Settings as SettingsCog,
  ShieldCheck,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  Trash2,
  TrendingUp,
  Users,
  Wallet as WalletIcon,
  X,
} from "lucide-react";
import { selectPriorityWhatsAppLeads } from "../lib/lead-priority";
import { computeLeadProspectScore, matchesPoolIntentFilter, type PoolIntentFilterKey } from "../lib/prospect-score";
import type { PitchTone } from "../lib/pitch-personalizer";
import { SEARCH_DEBOUNCE_MS, createDebouncedAbortSearch } from "../lib/debounced-search";
import { compressImageToWebp } from "../lib/image-compression";
import {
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
import type { QueueSummaryState } from "../components/dashboard/OutreachQueueModal";
import type { WorkspaceAlertItem } from "../components/dashboard/OverviewAnalyticsSection";
import type {
  PendingTeamInviteView,
  ReferralSummaryView,
  TeamMemberView,
} from "../components/dashboard/TeamAndBillingPanels";
import {
  clampSettingsTabForWorkspace,
  clampTabForWorkspace,
  getAllowedSettingsTabsForWorkspace,
  getAllowedTabsForWorkspace,
  getWorkspaceCapabilities,
} from "../lib/workspace-rbac";
import {
  DEFAULT_FEATURE_FLAGS,
  type FeatureFlagsMap,
} from "../lib/feature-flags-shared";
import {
  signInWithCustomToken,
  signInWithEmailAndPassword,
  signOut as firebaseSignOut,
  updateProfile,
  type AuthProvider,
} from "firebase/auth";
import {
  auth,
  createFacebookAuthProvider,
  createGoogleAuthProvider,
  signInWithSocialPopup,
} from "../lib/firebase";
import { performPasskeySignIn } from "../lib/webauthn-client";
import { canonicalEmail, isDisposableEmail } from "../lib/email-identity";
import {
  isPopupDismissedCode,
  mapSignInAuthError,
  mapSocialAuthError,
  SIGN_IN_AUTH_MESSAGES,
  waitForAuthTimingFloor,
} from "../lib/auth-error-copy";
import {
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
import { ActionFeedback } from "../components/ActionFeedback";
import { ButtonToProgress } from "../components/ButtonToProgress";
import { ExpandableSearchDock } from "../components/ExpandableSearchDock";
import { GlassSurface } from "../components/GlassSurface";
import { HoldToConfirmButton } from "../components/HoldToConfirmButton";
import { LiquidGlassPillBar } from "../components/LiquidGlassPillBar";
import { LiquidHeartButton } from "../components/LiquidHeartButton";
import { StackRecedeStage, useDelayedSkeleton } from "../components/MotionFeel";
import { OriginMenuPopover } from "../components/OriginMenuPopover";
import { ProgressiveBlurBackdrop } from "../components/ProgressiveBlurBackdrop";
import { RollingNumber } from "../components/RollingNumber";
import {
  FEEL_EASE_CROSSFADE,
  FEEL_SPRING_SMALL,
  SAVED_FILTER_ORDER,
  SKELETON_CROSSFADE_S,
  SKELETON_HANDOFF_DELAY_MS,
  WORKSPACE_SECTION_ORDER,
  computeDirectionalSlide,
} from "../lib/motion-feel";
import { PasswordInput } from "../components/PasswordInput";
import { ThemeModeSelector } from "../components/ThemeToggle";
import { getLastErrorToastAt, pushAppToast } from "../components/ToastViewport";
import { InlineRetryAlert } from "../components/InlineRetryAlert";
import { SectionErrorBoundary } from "../components/SectionErrorBoundary";
import { useDialogEscapeAndFocus } from "../components/useDialogEscapeAndFocus";
import {
  clearAllScrollPositions,
  restoreWindowScroll,
  saveScrollPosition,
} from "../lib/scroll-memory";
import { buildDashboardUrlSearch, parseDashboardUrlFilters } from "../lib/url-filters";
import { ALERT_INBOX_CHANNEL, loadReadAlertIds, saveReadAlertIds } from "../lib/alert-inbox";
import { markLocalWrite, shouldReadFromPrimary } from "../lib/read-your-writes";
import {
  enqueueOfflineMutation,
  flushOfflineQueue,
  isBrowserOffline,
  loadOfflineQueue,
} from "../lib/offline-queue";
import { type CrmConflictState } from "../components/dashboard/LeadCrmModal";
import { buildQuickRechargePresets } from "../lib/pricing-config-shared";
import { createLatestRequestGuard } from "../lib/debounced-search";
import { scheduleIdleTask } from "../lib/idle-tasks";
import {
  ContactGlyph,
  InstagramGlyph,
  SidebarLogo,
  ProfileGlyph,
  SearchGlyph,
  WhatsAppGlyph,
} from "../components/BrandGlyphs";
import { registerPushNotifications } from "../lib/push-notifications";
import { sendEmailVerificationOtp } from "../lib/custom-auth-email";
import { isChunkLoadError, refreshPoisonedChunkAndReload } from "../lib/chunk-recovery";

const LeadCrmModal = dynamic(
  () => import("../components/dashboard/LeadCrmModal").then((m) => m.LeadCrmModal),
  { ssr: false },
);
const LeadAuditQuoteModal = dynamic(
  () => import("../components/dashboard/LeadAuditQuoteModal").then((m) => m.LeadAuditQuoteModal),
  { ssr: false },
);
const LeadInboxModal = dynamic(
  () => import("../components/dashboard/LeadInboxModal").then((m) => m.LeadInboxModal),
  { ssr: false },
);
const OutreachQueueModal = dynamic(
  () => import("../components/dashboard/OutreachQueueModal").then((m) => m.OutreachQueueModal),
  { ssr: false },
);
const OutreachTemplatesPanel = dynamic(
  () => import("../components/dashboard/OutreachTemplatesPanel").then((m) => m.OutreachTemplatesPanel),
  { ssr: false },
);
const OverviewAnalyticsSection = dynamic(
  () => import("../components/dashboard/OverviewAnalyticsSection").then((m) => m.OverviewAnalyticsSection),
  { ssr: false },
);
const CommandPaletteModal = dynamic(
  () => import("../components/CommandPaletteModal").then((m) => m.CommandPaletteModal),
  { ssr: false },
);
const TwoFactorSettingsCard = dynamic(
  () => import("../components/dashboard/TwoFactorPanels").then((m) => m.TwoFactorSettingsCard),
  { ssr: false },
);
const AccountCredentialsCard = dynamic(
  () => import("../components/dashboard/TwoFactorPanels").then((m) => m.AccountCredentialsCard),
  { ssr: false },
);
const BillingGstinCard = dynamic(
  () => import("../components/dashboard/TeamAndBillingPanels").then((m) => m.BillingGstinCard),
  { ssr: false },
);
const ReferralWalletCard = dynamic(
  () => import("../components/dashboard/TeamAndBillingPanels").then((m) => m.ReferralWalletCard),
  { ssr: false },
);
const WorkspacePlansCard = dynamic(
  () => import("../components/dashboard/TeamAndBillingPanels").then((m) => m.WorkspacePlansCard),
  { ssr: false },
);
const OutboundWebhooksCard = dynamic(
  () => import("../components/dashboard/TeamAndBillingPanels").then((m) => m.OutboundWebhooksCard),
  { ssr: false },
);
const TeamManagementCard = dynamic(
  () => import("../components/dashboard/TeamAndBillingPanels").then((m) => m.TeamManagementCard),
  { ssr: false },
);
const ManualUpiRechargeCard = dynamic(
  () => import("../components/dashboard/ManualUpiPanel").then((m) => m.ManualUpiRechargeCard),
  { ssr: false },
);
import type { ManualUpiConfigView } from "../components/dashboard/ManualUpiPanel";
import type { ManualUpiRequestDto } from "../lib/manual-upi-store";
import { startUploadWithProgress } from "../lib/upload-with-progress";
import { connectWorkspaceSse } from "../lib/sse-events";
import { dedupeRequest, invalidateDedupedRequests } from "../lib/request-dedupe";
import {
  disconnectGoogleMessagesSession,
  disconnectWhatsAppSession,
  fetchGoogleMessagesStatus,
  fetchWhatsAppStatus,
  submitGoogleMessagesAuth,
} from "../lib/whatsapp-api";
import {
  fetchWithTimeout,
  isAbortLikeError,
  isQuotaErrorText,
  readApiJson,
  sanitizeUiError,
} from "../lib/safe-fetch";
import { safeHttpUrl } from "../lib/html-escape";
import {
  clearPendingReferralCode,
  readPendingReferralCode,
  readStoredGrowthAttribution,
} from "../lib/growth-attribution-core";
import { USER_IDLE_TIMEOUT_MS } from "../lib/idle-session-core";
import {
  IdleTimeoutWatcher,
  clearLocalDraft,
  loadLocalDraft,
  saveLocalDraft,
} from "../components/IdleTimeoutWatcher";

export type DashboardMaintenanceSettings = {
  fullWebsite: boolean;
  blockLogin: boolean;
  blockDashboard: boolean;
  blockNewUsers: boolean;
  message: string;
};
type MaintenanceSettings = DashboardMaintenanceSettings;

export type InitialWorkspaceState = {
  actorUid?: string;
  actorEmail?: string | null;
  actorName?: string | null;
  workspaceOwnerUid?: string;
  role: "owner" | "manager" | "telecaller";
  isSubAccount: boolean;
  ownerBusinessName?: string | null;
};

export type DashboardClientProps = {
  initialUserName?: string;
  initialWorkspace?: InitialWorkspaceState | null;
  initialPendingInvites?: PendingTeamInviteView[];
  onSignedOut: (options?: {
    openAuth?: boolean;
    authMode?: "signin" | "signup" | "reset" | "verify";
    authError?: string;
    authMessage?: string;
  }) => void;
  onAccountBlocked: (blocked: { permanent: boolean; until: string | null }) => void;
  onMaintenanceBlocked: (settings: DashboardMaintenanceSettings) => void;
  onRequireTwoFactor: () => void;
};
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
  isFavorite?: boolean;
  dndBlocked?: boolean;
  dndReason?: string | null;
  lastAuditToken?: string | null;
  lastAuditScore?: number | null;
  activeQuoteToken?: string | null;
  activeQuoteAmount?: number | null;
  activeQuoteStatus?: string | null;
  assignedToUid?: string | null;
  assignedToEmail?: string | null;
  assignedToName?: string | null;
  purchasedAt?: string | null;
  version?: number;
  versionHistory?: Array<{
    version: number;
    editedAt: string;
    editedBy?: string | null;
    crmStage?: string | null;
    crmNotes?: string | null;
    followUpAt?: string | null;
  }>;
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

function renderWhatsAppTemplate(
  template: string,
  lead: Lead,
  removeWhatsappBranding = false,
) {
  return renderOutreachTemplate(template, lead, {
    signature: removeWhatsappBranding ? undefined : WHATSAPP_SIGNATURE,
  });
}

function renderSmsTemplate(template: string, lead: Lead) {
  return renderOutreachTemplate(template, lead);
}

type RazorpayOptions = {
  key: string;
  amount?: number;
  currency?: string;
  name: string;
  description: string;
  order_id?: string;
  subscription_id?: string;
  handler: (response: {
    razorpay_order_id?: string;
    razorpay_subscription_id?: string;
    razorpay_payment_id: string;
    razorpay_signature: string;
  }) => void;
  theme: { color: string };
};

type CashfreeSdkInstance = {
  checkout: (options: {
    paymentSessionId: string;
    redirectTarget?: "_self" | "_blank" | "_top" | "_modal" | HTMLElement;
  }) => Promise<{ error?: { message?: string }; redirect?: boolean; paymentDetails?: unknown }>;
  subscriptionsCheckout?: (options: {
    subsSessionId: string;
    redirectTarget?: "_self" | "_blank" | "_top" | "_modal" | HTMLElement;
  }) => Promise<{ error?: { message?: string }; redirect?: boolean; [key: string]: unknown }>;
};

declare global {
  interface Window {
    Razorpay?: new (options: RazorpayOptions) => { open: () => void };
    Cashfree?: (options: { mode: "sandbox" | "production" }) => CashfreeSdkInstance;
  }
}

const navItems: Array<{ label: string; title: string; icon: typeof Home }> = [
  { label: "Overview", title: "Overview", icon: Home },
  { label: "Find leads", title: "Find Leads", icon: SearchIcon },
  { label: "Saved leads", title: "Saved Leads", icon: Bookmark },
  { label: "Wallet", title: "Wallet", icon: WalletIcon },
  { label: "Refer & Earn", title: "Refer & Earn", icon: Users },
  { label: "Subscription", title: "Subscription", icon: CreditCard },
];

function formatRelativeLeadTime(lead: {
  repliedAt?: unknown;
  contactedAt?: unknown;
  smsSentAt?: unknown;
  emailedAt?: unknown;
  instagramFollowedAt?: unknown;
  updatedAt?: unknown;
  createdAt?: unknown;
}) {
  const candidates = [
    lead.repliedAt,
    lead.contactedAt,
    lead.smsSentAt,
    lead.emailedAt,
    lead.instagramFollowedAt,
    lead.updatedAt,
    lead.createdAt,
  ];
  let latestMs: number | null = null;
  for (const raw of candidates) {
    if (!raw) continue;
    let ms: number | null = null;
    if (typeof raw === "number" && Number.isFinite(raw)) {
      ms = raw < 1e12 ? raw * 1000 : raw;
    } else if (typeof raw === "string") {
      const parsed = Date.parse(raw);
      ms = Number.isFinite(parsed) ? parsed : null;
    } else if (typeof raw === "object") {
      const rec = raw as { seconds?: number; _seconds?: number; toDate?: () => Date };
      if (typeof rec.toDate === "function") {
        try {
          ms = rec.toDate().getTime();
        } catch {
          ms = null;
        }
      } else {
        const secs = typeof rec.seconds === "number" ? rec.seconds : rec._seconds;
        if (typeof secs === "number" && Number.isFinite(secs)) ms = secs * 1000;
      }
    }
    if (ms !== null && (latestMs === null || ms > latestMs)) latestMs = ms;
  }
  if (latestMs === null) return "Recently added";
  const diffSec = Math.max(0, Math.floor((Date.now() - latestMs) / 1000));
  if (diffSec < 60) return "Just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return String(diffMin) + "m ago";
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return String(diffHr) + (diffHr === 1 ? " hour ago" : " hours ago");
  const diffDays = Math.floor(diffHr / 24);
  if (diffDays < 30) return String(diffDays) + (diffDays === 1 ? " day ago" : " days ago");
  return new Date(latestMs).toLocaleDateString("en-IN", { day: "numeric", month: "short" });
}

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

async function compressProfileImage(file: File): Promise<string> {
  return compressImageToWebp(file, {
    mode: "square",
    size: 240,
    quality: 0.85,
    maxDataUrlLength: 320_000,
  });
}

export default function DashboardClient({
  initialUserName = "there",
  initialWorkspace = null,
  initialPendingInvites = [],
  onSignedOut,
  onAccountBlocked,
  onMaintenanceBlocked,
  onRequireTwoFactor,
}: DashboardClientProps) {
  const [workspaceResolved, setWorkspaceResolved] = useState<boolean>(() => Boolean(initialWorkspace));
  const [workspaceContext, setWorkspaceContext] = useState<InitialWorkspaceState>(() =>
    initialWorkspace || { role: "owner", isSubAccount: false, ownerBusinessName: null },
  );
  const workspaceContextRef = useRef<InitialWorkspaceState>(workspaceContext);
  workspaceContextRef.current = workspaceContext;
  const [pendingInvites, setPendingInvites] = useState<PendingTeamInviteView[]>(
    () => initialPendingInvites || [],
  );
  const [inviteActionBusy, setInviteActionBusy] = useState<"accept" | "decline" | null>(null);
  const [inviteActionError, setInviteActionError] = useState("");
  const [activeNav, setActiveNav] = useState<string>(() => {
    if (typeof window === "undefined" || !initialWorkspace) return "Overview";
    const urlFilters = parseDashboardUrlFilters(window.location.search);
    const raw =
      urlFilters.tab ||
      window.localStorage.getItem("leadglut-active-nav") ||
      "Overview";
    return clampTabForWorkspace(raw, initialWorkspace, "Saved leads").tab;
  });
  const getStableAuthToken = useCallback(async () => {
    return (await auth.currentUser?.getIdToken()) ?? null;
  }, []);
  const notifyStableToast = useCallback(
    (message: string, options?: { type?: "success" | "error" | "warning" | "info" }) => {
      if (!message) return;
      pushAppToast({ type: options?.type || "info", message });
    },
    [],
  );
  const handleWorkspacePlanChange = useCallback(
    (nextPlan: {
      planId: string;
      removeWhatsappBranding: boolean;
      expiresAt: string | null;
    }) => {
      setActiveWorkspacePlan(nextPlan);
    },
    [],
  );
  const [featureFlags, setFeatureFlags] = useState<FeatureFlagsMap>(DEFAULT_FEATURE_FLAGS);
  const [balance, setBalance] = useState(0);
  const [walletReady, setWalletReady] = useState(false);
  const [firstRechargeBonusClaimed, setFirstRechargeBonusClaimed] = useState(false);
  const [insufficientBalanceMessage, setInsufficientBalanceMessage] = useState("");
  const [phoneVerified, setPhoneVerified] = useState(false);
  const [phoneE164, setPhoneE164] = useState("");
  const [phoneInput, setPhoneInput] = useState("");
  const [phoneOtpSent, setPhoneOtpSent] = useState(false);
  const [phoneOtpInput, setPhoneOtpInput] = useState("");
  const [phoneOtpCooldown, setPhoneOtpCooldown] = useState(0);
  const [phoneVerificationExpiresAt, setPhoneVerificationExpiresAt] = useState("");
  const [phoneVerificationStatus, setPhoneVerificationStatus] = useState<
    "idle" | "pending" | "expired" | "already_used" | "duplicate_phone" | "verified"
  >("idle");
  const [phoneVerificationSecondsRemaining, setPhoneVerificationSecondsRemaining] = useState(0);
  const [phoneVerificationLoading, setPhoneVerificationLoading] = useState(false);
  const [phoneVerificationError, setPhoneVerificationError] = useState("");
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
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [onboardingDismissed, setOnboardingDismissed] = useState(() => {
    if (typeof window === "undefined") return false;
    try {
      return window.localStorage.getItem("leadglut-onboarding-skipped") === "1";
    } catch {
      return false;
    }
  });
  const [milestoneNudgeDismissed, setMilestoneNudgeDismissed] = useState(() => {
    if (typeof window === "undefined") return false;
    try {
      return window.localStorage.getItem("leadglut-milestone-nudge-dismissed") === "1";
    } catch {
      return false;
    }
  });
  const autoReferralAttemptedRef = useRef(false);
  const [phonePopupLoginOtpSent, setPhonePopupLoginOtpSent] = useState(false);
  const [phonePopupLoginOtpSentTo, setPhonePopupLoginOtpSentTo] = useState("");
  const [phonePopupLoginCooldown, setPhonePopupLoginCooldown] = useState(0);
  const [phonePopupLoginChallengePhone, setPhonePopupLoginChallengePhone] = useState("");
  const [userName, setUserName] = useState(initialUserName || "there");
  const [profileNameInput, setProfileNameInput] = useState(initialUserName || "there");
  const [profileEmail, setProfileEmail] = useState(auth.currentUser?.email || "");
  const [businessName, setBusinessName] = useState("");
  const [businessNameInput, setBusinessNameInput] = useState("");
  const [signOutConfirmOpen, setSignOutConfirmOpen] = useState(false);
  const [profilePhotoUrl, setProfilePhotoUrl] = useState<string | null>(null);
  const [profileSaving, setProfileSaving] = useState(false);
  const [profileError, setProfileError] = useState("");
  const [profileFieldErrors, setProfileFieldErrors] = useState<{
    displayName?: string;
    businessName?: string;
  }>({});
  const [profileUploadProgress, setProfileUploadProgress] = useState<number | null>(null);
  const [profileUploadRetryPayload, setProfileUploadRetryPayload] = useState<string | null>(null);
  const profileUploadAbortRef = useRef<(() => void) | null>(null);
  const profileFileInputRef = useRef<HTMLInputElement | null>(null);
  const [topUpAmount, setTopUpAmount] = useState(1);
  const [minRechargeInr, setMinRechargeInr] = useState(1);
  const [paymentConfig, setPaymentConfig] = useState<ManualUpiConfigView>(() => {
    const manualFlagRaw = String(process.env.NEXT_PUBLIC_MANUAL_UPI_ENABLED || "").trim().toLowerCase();
    const enabled = manualFlagRaw === "true";
    const envProvider = String(process.env.NEXT_PUBLIC_PAYMENTS_PROVIDER || "").trim().toLowerCase();
    const provider: ManualUpiConfigView["provider"] =
      manualFlagRaw === "false"
        ? envProvider === "cashfree_prod"
          ? "cashfree_prod"
          : envProvider === "razorpay"
            ? "razorpay"
            : "cashfree_test"
        : enabled
          ? "manual_upi"
          : envProvider === "cashfree_prod"
            ? "cashfree_prod"
            : envProvider === "razorpay"
              ? "razorpay"
              : "cashfree_test";
    const upiId = String(process.env.NEXT_PUBLIC_MANUAL_UPI_ID || "").trim();
    const payeeName = String(process.env.NEXT_PUBLIC_MANUAL_UPI_NAME || "LeadGlut").trim() || "LeadGlut";
    return {
      provider,
      enabled: provider === "manual_upi" && manualFlagRaw !== "false",
      upiId,
      payeeName,
      configured: Boolean(upiId),
    };
  });
  const [manualUpiRequests, setManualUpiRequests] = useState<ManualUpiRequestDto[]>([]);
  const [manualUpiLoading, setManualUpiLoading] = useState(false);
  const [headerNotifOpen, setHeaderNotifOpen] = useState(false);
  const [headerNotifAnchor, setHeaderNotifAnchor] = useState<HTMLElement | null>(null);
  const [headerHelpOpen, setHeaderHelpOpen] = useState(false);
  const [headerHelpAnchor, setHeaderHelpAnchor] = useState<HTMLElement | null>(null);
  const [headerAccountOpen, setHeaderAccountOpen] = useState(false);
  const [headerAccountAnchor, setHeaderAccountAnchor] = useState<HTMLElement | null>(null);
  const [mobileNotifOpen, setMobileNotifOpen] = useState(false);
  const [mobileNotifAnchor, setMobileNotifAnchor] = useState<HTMLElement | null>(null);
  const [mobileAccountOpen, setMobileAccountOpen] = useState(false);
  const [mobileAccountAnchor, setMobileAccountAnchor] = useState<HTMLElement | null>(null);
  const [savedMessageMenuLeadId, setSavedMessageMenuLeadId] = useState<string | null>(null);
  const [savedMessageMenuAnchor, setSavedMessageMenuAnchor] = useState<HTMLElement | null>(null);
  const [settingsShowSecurityPanel, setSettingsShowSecurityPanel] = useState(false);
  const [finderPoolSearchOpen, setFinderPoolSearchOpen] = useState(false);
  const [topUpError, setTopUpError] = useState("");
  const [paymentLoading, setPaymentLoading] = useState(false);
  const [paymentError, setPaymentError] = useState("");
  const [couponCode, setCouponCode] = useState("");
  const [couponError, setCouponError] = useState("");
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
    warmupActive: false,
    warmupLabel: "",
    warmupBypass: false,
  });
  const [waWarmupBypass, setWaWarmupBypass] = useState(false);
  const [activeWorkspacePlan, setActiveWorkspacePlan] = useState<{
    planId: string;
    removeWhatsappBranding: boolean;
    expiresAt: string | null;
  }>({ planId: "payg", removeWhatsappBranding: false, expiresAt: null });
  const [smsSecretInput, setSmsSecretInput] = useState("");
  const [smsTestPhoneInput, setSmsTestPhoneInput] = useState("");
  const [sendingSmsLeadIds, setSendingSmsLeadIds] = useState<string[]>([]);
  const [selectedSavedLeadIds, setSelectedSavedLeadIds] = useState<string[]>([]);
  const [batchSendingChannel, setBatchSendingChannel] = useState<"whatsapp" | "sms" | "email" | null>(null);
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
  const [openLeadMenuAnchor, setOpenLeadMenuAnchor] = useState<HTMLElement | null>(null);
  const [dockQuickQuery, setDockQuickQuery] = useState("");
  const [savedLeadSearch, setSavedLeadSearch] = useState("");
  const [debouncedSavedSearch, setDebouncedSavedSearch] = useState("");
  const [savedLeadFilter, setSavedLeadFilter] = useState<
    "all" | "ready" | "starred" | "whatsapp_sent" | "ig_active" | "replied" | "followup" | "won" | "no_website"
  >("all");
  const [savedLeadCategory, setSavedLeadCategory] = useState("all");
  const [savedLeadStageFilter, setSavedLeadStageFilter] = useState("all");
  const [savedPage, setSavedPage] = useState(1);
  const [savedPageSize, setSavedPageSize] = useState(25);
  const [crmModalLead, setCrmModalLead] = useState<Lead | null>(null);
  const [auditQuoteLead, setAuditQuoteLead] = useState<Lead | null>(null);
  const [inboxModalLead, setInboxModalLead] = useState<Lead | null>(null);
  const [crmSaving, setCrmSaving] = useState(false);
  const [crmConflict, setCrmConflict] = useState<CrmConflictState | null>(null);
  const [isOffline, setIsOffline] = useState(() => isBrowserOffline());
  const [offlinePendingCount, setOfflinePendingCount] = useState(0);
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
  const [readAlertIds, setReadAlertIds] = useState<string[]>([]);
  const urlFiltersHydratedRef = useRef(false);
  const composerBaselineRef = useRef<{
    whatsappTemplate: string;
    smsTemplateBody: string;
    emailTemplateSubject: string;
    emailTemplateBody: string;
  } | null>(null);
  const [hasUnsavedComposerDraft, setHasUnsavedComposerDraft] = useState(false);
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
  const [debouncedLeadSearch, setDebouncedLeadSearch] = useState("");
  const [leadCategory, setLeadCategory] = useState("All industries");
  const [leadLocation, setLeadLocation] = useState("All locations");
  const [leadIntentFilter, setLeadIntentFilter] = useState<PoolIntentFilterKey>("all");
  const [pitchTone, setPitchTone] = useState<PitchTone>("hinglish");
  const [pitchGenerating, setPitchGenerating] = useState(false);
  const [finderMode, setFinderMode] = useState<"manual" | "auto">("manual");
  const [discoveryCategory, setDiscoveryCategory] = useState("");
  const [discoveryCity, setDiscoveryCity] = useState("");
  const pendingFinderPrefillRef = useRef(false);
  useEffect(() => {
    try {
      const searchParams = new URLSearchParams(window.location.search);
      const urlNiche = (searchParams.get("niche") || "").trim();
      const urlCity = (searchParams.get("city") || "").trim();
      const rawStored = window.localStorage.getItem("leadglut-discovery-prefill");
      let storedCategory = "";
      let storedLocation = "";
      if (rawStored) {
        const parsed = JSON.parse(rawStored) as { category?: string; location?: string };
        storedCategory = (parsed?.category || "").trim();
        storedLocation = (parsed?.location || "").trim();
        window.localStorage.removeItem("leadglut-discovery-prefill");
      }
      const nextCategory = urlNiche || storedCategory;
      const nextCity = urlCity || storedLocation;
      if (nextCategory || nextCity) {
        if (nextCategory) setDiscoveryCategory(nextCategory);
        if (nextCity) setDiscoveryCity(nextCity);
        pendingFinderPrefillRef.current = true;
      }
    } catch {
      // Optional onboarding prefill only
    }
  }, []);
  useEffect(() => {
    if (!workspaceResolved || !pendingFinderPrefillRef.current) return;
    pendingFinderPrefillRef.current = false;
    const urlFilters = parseDashboardUrlFilters(window.location.search);
    if (urlFilters.tab) return;
    const candidate = clampTabForWorkspace("Find leads", workspaceContext, "Saved leads");
    if (candidate.tab === "Find leads") {
      setActiveNav("Find leads");
      window.localStorage.setItem("leadglut-active-nav", "Find leads");
    }
  }, [workspaceResolved, workspaceContext]);
  const [discoveryLimit, setDiscoveryLimit] = useState(20);
  const [discoveryJob, setDiscoveryJob] = useState<DiscoveryJob | null>(null);
  const [discoveryStarting, setDiscoveryStarting] = useState<
    "manual" | "auto" | "configured" | null
  >(null);
  const [discoveryError, setDiscoveryError] = useState("");
  const [finderFieldErrors, setFinderFieldErrors] = useState<{
    category?: string;
    city?: string;
  }>({});
  const prefersReducedMotion = useReducedMotion();
  const [sectionDirection, setSectionDirection] = useState<1 | -1>(1);
  const [savedFilterDirection, setSavedFilterDirection] = useState<1 | -1>(1);
  const [favoriteSyncingIds, setFavoriteSyncingIds] = useState<string[]>([]);
  const favoriteSeqRef = useRef<Record<string, number>>({});
  const showWorkspaceSkeleton = useDelayedSkeleton(!workspaceResolved, SKELETON_HANDOFF_DELAY_MS);
  const showSavedLeadsSkeleton = useDelayedSkeleton(
    Boolean(workspaceResolved && !walletReady && savedLeads.length === 0),
    SKELETON_HANDOFF_DELAY_MS,
  );
  const [actionFeedback, setActionFeedback] = useState<"idle" | "loading" | "success" | "error">("idle");
  const actionBusy = Boolean(paymentLoading || couponLoading || discoveryStarting || contactingLeadIds.length > 0 || unlockingLeadId || whatsappConnecting || whatsappDisconnecting || emailingLeadIds.length > 0 || sendingSmsLeadIds.length > 0 || batchSendingChannel || teamLoading || savingAutomation || queueActing || billingSaving || referralApplying || followingLeadId || integrationSaving);
  const previousActionBusy = useRef(false);
  const actionBusyStartedAtRef = useRef(0);
  useEffect(() => {
    setSelectedSavedLeadIds((current) => {
      if (!current.length) return current;
      const validIds = new Set(savedLeads.map((lead) => lead?.id).filter(Boolean));
      const filtered = current.filter((id) => validIds.has(id));
      return filtered.length === current.length ? current : filtered;
    });
  }, [savedLeads]);
  useEffect(() => {
    if (actionBusy && !previousActionBusy.current) {
      actionBusyStartedAtRef.current = Date.now();
      setActionFeedback("loading");
    }
    if (!actionBusy && previousActionBusy.current) {
      const hadError = getLastErrorToastAt() >= actionBusyStartedAtRef.current;
      setActionFeedback(hadError ? "error" : "success");
      window.setTimeout(() => setActionFeedback("idle"), hadError ? 1700 : 1200);
    }
    previousActionBusy.current = actionBusy;
  }, [actionBusy]);
  const [popup, setPopup] = useState<Popup | null>(null);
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
  const [autoLeadDailyFound, setAutoLeadDailyFound] = useState(0);
  const [autoContactDailyCount, setAutoContactDailyCount] = useState(0);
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
  const remainingLeadPagesInFlightRef = useRef(new Map<string, Promise<Lead[]>>());
  const leadsGuardRef = useRef(createLatestRequestGuard());
  const walletSyncPromiseRef = useRef<Promise<void> | null>(null);
  const quotaPausedUntilRef = useRef<number>(0);
  const restoredJobUidRef = useRef<string | null>(null);
  const maintenanceCacheRef = useRef<{
    value: MaintenanceSettings;
    checkedAt: number;
  } | null>(null);

  const isQuotaPaused = () => Date.now() < quotaPausedUntilRef.current;
  const noteQuotaBackoff = (durationMs = 60_000) => {
    quotaPausedUntilRef.current = Math.max(
      quotaPausedUntilRef.current,
      Date.now() + durationMs,
    );
  };

  const loadRemainingLeadPages = async (
    basePath: string,
    headers: Record<string, string>,
    firstLeads: Lead[],
    firstPagination?: { page?: number; totalPages?: number; hasMore?: boolean },
  ): Promise<Lead[]> => {
    if (!firstPagination?.hasMore || !firstPagination.totalPages) {
      return firstLeads;
    }
    const cleanBasePath = basePath
      .replace(/([?&])fresh=1(?:&|$)/g, (_, prefix: string) => (prefix === "?" ? "?" : "&"))
      .replace(/[?&]$/, "");
    const existing = remainingLeadPagesInFlightRef.current.get(cleanBasePath);
    if (existing) return existing;

    const run = (async () => {
      const merged = [...firstLeads];
      const maxExtraPages = Math.min(5, firstPagination.totalPages ?? 1);
      for (let page = 2; page <= maxExtraPages; page += 1) {
        const sep = cleanBasePath.includes("?") ? "&" : "?";
        const pageRes = await fetchWithTimeout(
          `${cleanBasePath}${sep}page=${page}&limit=100`,
          { headers, cache: "no-store" },
          10_000,
        ).catch(() => null);
        if (!pageRes) break;
        const parsed = await readApiJson<{ leads?: Lead[]; pagination?: { hasMore?: boolean } }>(pageRes);
        if (!parsed.ok || !parsed.data.leads?.length) break;
        for (const lead of parsed.data.leads) {
          if (lead?.id && !merged.some((item) => item.id === lead.id)) {
            merged.push(lead);
          }
        }
        if (!parsed.data.pagination?.hasMore) break;
      }
      return merged;
    })().finally(() => {
      remainingLeadPagesInFlightRef.current.delete(cleanBasePath);
    });

    remainingLeadPagesInFlightRef.current.set(cleanBasePath, run);
    return run;
  };

  const refreshWorkspaceLeads = async (tokenOverride?: string, fresh = false) => {
    const bypassCache = fresh || shouldReadFromPrimary(auth.currentUser?.uid, "leads");
    if (leadsSyncPromiseRef.current && !bypassCache) {
      return leadsSyncPromiseRef.current;
    }
    const user = auth.currentUser;
    if (!user) return;
    const reqGuard = leadsGuardRef.current.begin();
    const run = (async () => {
      try {
      const token = tokenOverride || (await user.getIdToken());
      if (!reqGuard.isCurrent()) return;
      const leadHeaders = { Authorization: `Bearer ${token}` };
      const freshSuffix = bypassCache ? "&fresh=1" : "";
      if (bypassCache) {
        invalidateDedupedRequests(`ws:${user.uid}:`);
      }
      const wsCaps = getWorkspaceCapabilities(workspaceContextRef.current);
      const [leadsOutcome, savedOutcome, analyticsOutcome, alertsOutcome] = await Promise.allSettled([
        wsCaps.canViewDiscoveryPool
          ? dedupeRequest(
              `ws:${user.uid}:leads`,
              () =>
                fetchWithTimeout(`/api/leads${bypassCache ? "?fresh=1" : ""}`, { headers: leadHeaders, cache: "no-store" }, 10_000).then((res) =>
                  readApiJson<{
                    leads?: Lead[];
                    quotaDegraded?: boolean;
                    pagination?: { hasMore?: boolean; totalPages?: number };
                  }>(res),
                ),
              { ttlMs: 1500, bypass: bypassCache },
            )
          : Promise.resolve({
              ok: true as const,
              status: 200,
              data: { leads: [] as Lead[] } as {
                leads?: Lead[];
                quotaDegraded?: boolean;
                code?: string;
                error?: string;
                pagination?: { hasMore?: boolean; totalPages?: number };
              },
            }),
        dedupeRequest(
          `ws:${user.uid}:leads-saved`,
          () =>
            fetchWithTimeout(`/api/leads?saved=1${freshSuffix}`, { headers: leadHeaders, cache: "no-store" }, 10_000).then((res) =>
              readApiJson<{
                leads?: Lead[];
                instagramQuota?: typeof instagramFollowQuota;
                workspace?: typeof workspaceContext;
                quotaDegraded?: boolean;
                pagination?: { hasMore?: boolean; totalPages?: number };
              }>(res),
            ),
          { ttlMs: 1500, bypass: bypassCache },
        ),
        dedupeRequest(
          `ws:${user.uid}:analytics`,
          () => fetchWithTimeout("/api/analytics", { headers: leadHeaders, cache: "no-store" }, 10_000).then((res) => readApiJson<{ analytics?: OutreachAnalyticsResult }>(res)),
          { ttlMs: 1500, bypass: bypassCache },
        ),
        dedupeRequest(
          `ws:${user.uid}:alerts`,
          () => fetchWithTimeout("/api/alerts", { headers: leadHeaders, cache: "no-store" }, 10_000).then((res) => readApiJson<{ alerts?: WorkspaceAlertItem[] }>(res)),
          { ttlMs: 1500, bypass: bypassCache },
        ),
      ]);
      if (!reqGuard.isCurrent()) return;

      let availableOk = false;
      let savedOk = false;
      if (leadsOutcome.status === "fulfilled") {
        const parsedLeads = leadsOutcome.value;
        const leadsResult = parsedLeads.data;
        if (leadsResult.quotaDegraded) {
          noteQuotaBackoff(30_000);
        }
        if (parsedLeads.status === 503 || leadsResult.code === "QUOTA_EXCEEDED") {
          noteQuotaBackoff();
        } else if (parsedLeads.ok) {
          availableOk = true;
          const initialAvailable = (leadsResult.leads ?? []).filter((lead): lead is Lead => Boolean(lead?.id));
          setLeads(initialAvailable);
          if (leadsResult.pagination?.hasMore) {
            void loadRemainingLeadPages(
              `/api/leads${fresh ? "?fresh=1" : ""}`,
              leadHeaders,
              initialAvailable,
              leadsResult.pagination,
            ).then((full) => {
              if (reqGuard.isCurrent() && full.length > initialAvailable.length) setLeads(full);
            });
          }
        }
      }
      if (savedOutcome.status === "fulfilled") {
        const parsedSaved = savedOutcome.value;
        const savedResult = parsedSaved.data;
        if (savedResult.quotaDegraded) {
          noteQuotaBackoff(30_000);
        }
        if (parsedSaved.status === 503 || savedResult.code === "QUOTA_EXCEEDED") {
          noteQuotaBackoff();
        } else if (parsedSaved.ok) {
          savedOk = true;
          const initialSaved = (savedResult.leads ?? []).filter((lead): lead is Lead => Boolean(lead?.id));
          setSavedLeads(initialSaved);
          if (savedResult.pagination?.hasMore) {
            void loadRemainingLeadPages(
              `/api/leads?saved=1${freshSuffix}`,
              leadHeaders,
              initialSaved,
              savedResult.pagination,
            ).then((full) => {
              if (reqGuard.isCurrent() && full.length > initialSaved.length) setSavedLeads(full);
            });
          }
          if (savedResult.instagramQuota) {
            setInstagramFollowQuota(savedResult.instagramQuota);
          }
          if (savedResult.workspace) {
            setWorkspaceContext(savedResult.workspace);
          }
        }
      }
      if (analyticsOutcome.status === "fulfilled" && analyticsOutcome.value.ok && analyticsOutcome.value.data.analytics) {
        setOverviewAnalytics(analyticsOutcome.value.data.analytics);
      }
      if (alertsOutcome.status === "fulfilled" && alertsOutcome.value.ok && Array.isArray(alertsOutcome.value.data.alerts)) {
        setWorkspaceAlerts(alertsOutcome.value.data.alerts);
      }
      if (availableOk && savedOk) {
        lastLeadsSyncRef.current = Date.now();
      }
      } finally {
        reqGuard.done();
      }
    })();
    leadsSyncPromiseRef.current = run;
    try {
      await run;
    } finally {
      leadsSyncPromiseRef.current = null;
    }
  };

  const refreshWallet = async (tokenOverride?: string, allowRetry = true, fresh = false) => {
    if (!getWorkspaceCapabilities(workspaceContextRef.current).canViewWallet) {
      setWalletReady(true);
      return;
    }
    if (walletSyncPromiseRef.current && !fresh) {
      return walletSyncPromiseRef.current;
    }
    const user = auth.currentUser;
    if (!user) return;
    const run = (async () => {
      const token = tokenOverride || (await user.getIdToken());
      const attribution = readStoredGrowthAttribution();
      const attemptFetch = (bypass: boolean) =>
        dedupeRequest(
          `ws:${user.uid}:wallet-init`,
          () =>
            fetchWithTimeout(
              "/api/wallet/initialize",
              {
                method: "POST",
                headers: attribution
                  ? {
                      Authorization: `Bearer ${token}`,
                      "Content-Type": "application/json",
                    }
                  : { Authorization: `Bearer ${token}` },
                ...(attribution ? { body: JSON.stringify({ attribution }) } : {}),
                cache: "no-store",
              },
              10_000,
            ).then((response) =>
              readApiJson<{
                balance?: number;
                phoneVerified?: boolean;
                phoneE164?: string | null;
                firstRechargeBonusClaimed?: boolean;
                history?: WalletHistoryItem[];
                pricing?: {
                  minRechargeInr?: number;
                  leadPrice?: number;
                  welcomeBonus?: number;
                };
                paymentConfig?: ManualUpiConfigView;
                activePlan?: {
                  planId?: string;
                  removeWhatsappBranding?: boolean;
                  expiresAt?: string | null;
                };
                quotaDegraded?: boolean;
              }>(response),
            ),
          { ttlMs: 1500, bypass },
        );

      let parsed = await attemptFetch(fresh).catch(() => null);
      if ((!parsed || (!parsed.ok && parsed.status >= 500)) && allowRetry) {
        await new Promise((resolve) => window.setTimeout(resolve, 1200));
        parsed = await attemptFetch(true).catch(() => null);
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
      if (wallet.pricing && Number.isInteger(wallet.pricing.minRechargeInr)) {
        const nextMin = Math.max(1, Math.min(5000, Number(wallet.pricing.minRechargeInr)));
        setMinRechargeInr(nextMin);
        setTopUpAmount((prev) => (prev < nextMin ? nextMin : prev));
      }
      if (wallet.paymentConfig && typeof wallet.paymentConfig === "object") {
        setPaymentConfig(wallet.paymentConfig);
      }
      if (wallet.activePlan && typeof wallet.activePlan.planId === "string") {
        setActiveWorkspacePlan({
          planId: wallet.activePlan.planId,
          removeWhatsappBranding: Boolean(
            wallet.activePlan.removeWhatsappBranding ?? (wallet.activePlan.planId !== "payg"),
          ),
          expiresAt: wallet.activePlan.expiresAt || null,
        });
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
    const urlFilters = parseDashboardUrlFilters(window.location.search);
    if (urlFilters.q) {
      setSavedLeadSearch(urlFilters.q);
      setDebouncedSavedSearch(urlFilters.q);
    }
    if (urlFilters.filter) {
      setSavedLeadFilter(urlFilters.filter as typeof savedLeadFilter);
    }
    if (urlFilters.category) {
      setSavedLeadCategory(urlFilters.category);
    }
    if (urlFilters.stage) {
      setSavedLeadStageFilter(urlFilters.stage);
    }
    urlFiltersHydratedRef.current = true;
    let mounted = true;
    let hydratedUid = "";
    const triggerWorkspaceHydration = (
      targetUser: NonNullable<typeof auth.currentUser>,
      displayFallback: string,
    ) => {
      if (hydratedUid === targetUser.uid) return;
      hydratedUid = targetUser.uid;
      void hydrateWorkspace(targetUser, displayFallback);
    };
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
        setProfileEmail(currentUser.email || "");
        const token = await currentUser.getIdToken();
        if (!mounted || auth.currentUser?.uid !== currentUser.uid) return;
        const leadHeaders = { Authorization: `Bearer ${token}` };

        let resolvedWorkspace: InitialWorkspaceState = initialWorkspace || workspaceContextRef.current;
        if (!initialWorkspace) {
          const parsedStatus = await dedupeRequest(
            `ws:${currentUser.uid}:account-status`,
            () =>
              fetchWithTimeout(
                "/api/account/status",
                { headers: leadHeaders, cache: "no-store" },
                12_000,
              ).then((r) =>
                readApiJson<{
                  blocked?: boolean;
                  permanentlyBlocked?: boolean;
                  blockedUntil?: string | null;
                  isAdmin?: boolean;
                  quotaDegraded?: boolean;
                  twoFactorRequired?: boolean;
                  code?: string;
                  workspace?: InitialWorkspaceState;
                  pendingInvites?: PendingTeamInviteView[];
                }>(r),
              ),
            { ttlMs: 4000 },
          ).catch(() => null);
          if (!mounted || auth.currentUser?.uid !== currentUser.uid) return;
          if (parsedStatus?.ok) {
            if (parsedStatus.data.workspace) {
              resolvedWorkspace = parsedStatus.data.workspace;
              setWorkspaceContext(resolvedWorkspace);
              workspaceContextRef.current = resolvedWorkspace;
            }
            if (Array.isArray(parsedStatus.data.pendingInvites)) {
              setPendingInvites(parsedStatus.data.pendingInvites);
            }
          } else if (!parsedStatus) {
            const parsedTeam = await dedupeRequest(
              `ws:${currentUser.uid}:team`,
              () =>
                fetchWithTimeout(
                  "/api/team",
                  { headers: leadHeaders, cache: "no-store" },
                  12_000,
                ).then((r) =>
                  readApiJson<{
                    workspace?: InitialWorkspaceState;
                    members?: TeamMemberView[];
                    pendingInvites?: PendingTeamInviteView[];
                  }>(r),
                ),
              { ttlMs: 4000 },
            ).catch(() => null);
            if (parsedTeam?.ok) {
              if (parsedTeam.data.workspace) {
                resolvedWorkspace = parsedTeam.data.workspace;
                setWorkspaceContext(resolvedWorkspace);
                workspaceContextRef.current = parsedTeam.data.workspace;
              }
              if (Array.isArray(parsedTeam.data.members)) setTeamMembers(parsedTeam.data.members);
              if (Array.isArray(parsedTeam.data.pendingInvites)) {
                setPendingInvites(parsedTeam.data.pendingInvites);
              }
            }
          }
        }
        if (mounted) {
          setWorkspaceResolved(true);
        }

        const wsCaps = getWorkspaceCapabilities(resolvedWorkspace);
        const initAttribution = readStoredGrowthAttribution();
        const [walletOutcome, leadsOutcome, savedOutcome, integrationsOutcome, profileOutcome] = await Promise.allSettled([
          wsCaps.canViewWallet
            ? dedupeRequest(
                `ws:${currentUser.uid}:wallet-init`,
                () =>
                  fetchWithTimeout("/api/wallet/initialize", {
                    method: "POST",
                    headers: initAttribution
                      ? { ...leadHeaders, "Content-Type": "application/json" }
                      : leadHeaders,
                    ...(initAttribution ? { body: JSON.stringify({ attribution: initAttribution }) } : {}),
                    cache: "no-store",
                  }, 15_000).then((r) =>
                    readApiJson<{
                      balance?: number;
                      phoneVerified?: boolean;
                      phoneE164?: string | null;
                      firstRechargeBonusClaimed?: boolean;
                      history?: WalletHistoryItem[];
                      pricing?: { minRechargeInr?: number };
                      paymentConfig?: ManualUpiConfigView;
                    }>(r),
                  ),
                { ttlMs: 3000 },
              )
            : Promise.resolve({ ok: true as const, status: 200, data: { skipped: true } }),
          wsCaps.canViewDiscoveryPool
            ? dedupeRequest(
                `ws:${currentUser.uid}:leads`,
                () =>
                  fetchWithTimeout("/api/leads", { headers: leadHeaders, cache: "no-store" }, 15_000).then((r) =>
                    readApiJson<{
                      leads?: Lead[];
                      pagination?: { hasMore?: boolean; totalPages?: number };
                    }>(r),
                  ),
                { ttlMs: 3000 },
              )
            : Promise.resolve({
                ok: true as const,
                status: 200,
                data: { leads: [] as Lead[] } as {
                  leads?: Lead[];
                  error?: string;
                  code?: string;
                  pagination?: { hasMore?: boolean; totalPages?: number };
                },
              }),
          dedupeRequest(
            `ws:${currentUser.uid}:leads-saved`,
            () =>
              fetchWithTimeout("/api/leads?saved=1", { headers: leadHeaders, cache: "no-store" }, 15_000).then((r) =>
                readApiJson<{
                  leads?: Lead[];
                  instagramQuota?: typeof instagramFollowQuota;
                  pagination?: { hasMore?: boolean; totalPages?: number };
                }>(r),
              ),
            { ttlMs: 3000 },
          ),
          fetchWithTimeout("/api/integrations", { headers: leadHeaders, cache: "no-store" }, 15_000),
          fetchWithTimeout("/api/profile", { headers: leadHeaders, cache: "no-store" }, 15_000),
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
          const parsedWallet = walletOutcome.value;
          const wallet = parsedWallet.data as {
            skipped?: boolean;
            balance?: number;
            phoneVerified?: boolean;
            phoneE164?: string | null;
            firstRechargeBonusClaimed?: boolean;
            history?: WalletHistoryItem[];
            pricing?: { minRechargeInr?: number };
            paymentConfig?: ManualUpiConfigView;
            error?: string;
            code?: string;
          };
          if (wallet.skipped) {
            walletOk = true;
          } else if (!parsedWallet.ok) {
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
            if (wallet.pricing && Number.isInteger(wallet.pricing.minRechargeInr)) {
              const nextMin = Math.max(1, Math.min(5000, Number(wallet.pricing.minRechargeInr)));
              setMinRechargeInr(nextMin);
              setTopUpAmount((prev) => (prev < nextMin ? nextMin : prev));
            }
            if (wallet.paymentConfig && typeof wallet.paymentConfig === "object") {
              setPaymentConfig(wallet.paymentConfig);
            }
          }
        } else if (!isAbortLikeError(walletOutcome.reason)) {
          errors.push("Wallet data could not be loaded.");
        }

        if (!walletOk && wsCaps.canViewWallet && mounted && auth.currentUser?.uid === currentUser.uid) {
          window.setTimeout(() => {
            if (mounted && auth.currentUser?.uid === currentUser.uid) {
              void refreshWallet(token, false);
            }
          }, 1500);
        }

        if (leadsOutcome.status === "fulfilled") {
          const parsedLeads = leadsOutcome.value;
          const leadsResult = parsedLeads.data;
          if (!parsedLeads.ok) {
            if (parsedLeads.status === 503 || leadsResult.code === "QUOTA_EXCEEDED" || isQuotaErrorText(leadsResult.error)) {
              noteQuotaBackoff();
            }
            errors.push(leadsResult.error || "Available leads could not be loaded.");
          } else {
            leadsOk = true;
            const initialAvailable = (leadsResult.leads ?? []).filter((lead): lead is Lead => Boolean(lead?.id));
            setLeads(initialAvailable);
            const pag = leadsResult.pagination;
            if (pag?.hasMore) {
              void loadRemainingLeadPages("/api/leads", leadHeaders, initialAvailable, pag).then((full) => {
                if (mounted && full.length > initialAvailable.length) setLeads(full);
              });
            }
          }
        } else if (!isAbortLikeError(leadsOutcome.reason)) {
          errors.push("Available leads could not be loaded.");
        }

        if (savedOutcome.status === "fulfilled") {
          const parsedSaved = savedOutcome.value;
          const savedResult = parsedSaved.data;
          if (!parsedSaved.ok) {
            if (parsedSaved.status === 503 || savedResult.code === "QUOTA_EXCEEDED" || isQuotaErrorText(savedResult.error)) {
              noteQuotaBackoff();
            }
            errors.push(savedResult.error || "Saved leads could not be loaded.");
          } else {
            savedOk = true;
            const initialSaved = (savedResult.leads ?? []).filter((lead): lead is Lead => Boolean(lead?.id));
            setSavedLeads(initialSaved);
            const pag = savedResult.pagination;
            if (pag?.hasMore) {
              void loadRemainingLeadPages("/api/leads?saved=1", leadHeaders, initialSaved, pag).then((full) => {
                if (mounted && full.length > initialSaved.length) setSavedLeads(full);
              });
            }
            if (savedResult.instagramQuota) {
              setInstagramFollowQuota(savedResult.instagramQuota);
            }
          }
        } else if (!isAbortLikeError(savedOutcome.reason)) {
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
            email?: string | null;
            businessName?: string | null;
            photoUrl?: string | null;
            billingCompany?: string | null;
            gstin?: string | null;
            billingAddress?: string | null;
          }>(profileOutcome.value);
          if (parsedProfile.ok) {
            setProfileEmail(parsedProfile.data.email || currentUser.email || "");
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

        // Schedule secondary analytics, alerts, templates, team & queue during idle time to avoid cold boot bursts
        scheduleIdleTask(() => {
          if (!mounted || auth.currentUser?.uid !== currentUser.uid) return;
          void Promise.allSettled([
            dedupeRequest(
              `ws:${currentUser.uid}:templates`,
              () => fetchWithTimeout("/api/templates", { headers: leadHeaders, cache: "no-store" }, 15_000).then((r) => readApiJson<{ templates?: OutreachTemplate[] }>(r)),
              { ttlMs: 5000 },
            ),
            wsCaps.canManageAutomation
              ? dedupeRequest(
                  `ws:${currentUser.uid}:sequences`,
                  () => fetchWithTimeout("/api/sequences", { headers: leadHeaders, cache: "no-store" }, 15_000).then((r) => readApiJson<{ settings?: OutreachAutomationSettings }>(r)),
                  { ttlMs: 5000 },
                )
              : Promise.resolve({ ok: true as const, status: 200, data: {} as { settings?: OutreachAutomationSettings } }),
            dedupeRequest(
              `ws:${currentUser.uid}:analytics`,
              () => fetchWithTimeout("/api/analytics", { headers: leadHeaders, cache: "no-store" }, 15_000).then((r) => readApiJson<{ analytics?: OutreachAnalyticsResult }>(r)),
              { ttlMs: 5000 },
            ),
            dedupeRequest(
              `ws:${currentUser.uid}:alerts`,
              () => fetchWithTimeout("/api/alerts", { headers: leadHeaders, cache: "no-store" }, 15_000).then((r) => readApiJson<{ alerts?: WorkspaceAlertItem[] }>(r)),
              { ttlMs: 5000 },
            ),
            wsCaps.canManageTeam || wsCaps.isManager
              ? dedupeRequest(
                  `ws:${currentUser.uid}:team`,
                  () => fetchWithTimeout("/api/team", { headers: leadHeaders, cache: "no-store" }, 15_000).then((r) => readApiJson<{ workspace?: InitialWorkspaceState; members?: TeamMemberView[]; pendingInvites?: PendingTeamInviteView[] }>(r)),
                  { ttlMs: 5000 },
                )
              : Promise.resolve({ ok: true as const, status: 200, data: {} as { workspace?: InitialWorkspaceState; members?: TeamMemberView[]; pendingInvites?: PendingTeamInviteView[] } }),
            wsCaps.canViewWallet
              ? dedupeRequest(
                  `ws:${currentUser.uid}:referral`,
                  () => fetchWithTimeout("/api/wallet/referral", { headers: leadHeaders, cache: "no-store" }, 15_000).then((r) => readApiJson<ReferralSummaryView>(r)),
                  { ttlMs: 5000 },
                )
              : Promise.resolve({ ok: true as const, status: 200, data: {} as ReferralSummaryView }),
            dedupeRequest(
              `ws:${currentUser.uid}:queue`,
              () => fetchWithTimeout("/api/outreach/queue", { headers: leadHeaders, cache: "no-store" }, 15_000).then((r) => readApiJson<QueueSummaryState>(r)),
              { ttlMs: 5000 },
            ),
          ]).then(([tplRes, seqRes, anRes, alRes, tmRes, refRes, qRes]) => {
            if (!mounted || auth.currentUser?.uid !== currentUser.uid) return;
            if (tplRes.status === "fulfilled" && tplRes.value.ok && Array.isArray(tplRes.value.data.templates)) {
              setUserTemplates(tplRes.value.data.templates);
            }
            if (seqRes.status === "fulfilled" && seqRes.value.ok && seqRes.value.data.settings) {
              setAutomationSettings(seqRes.value.data.settings);
            }
            if (anRes.status === "fulfilled" && anRes.value.ok && anRes.value.data.analytics) {
              setOverviewAnalytics(anRes.value.data.analytics);
            }
            if (alRes.status === "fulfilled" && alRes.value.ok && Array.isArray(alRes.value.data.alerts)) {
              setWorkspaceAlerts(alRes.value.data.alerts);
            }
            if (tmRes.status === "fulfilled" && tmRes.value.ok) {
              if (tmRes.value.data.workspace) {
                setWorkspaceContext(tmRes.value.data.workspace);
                workspaceContextRef.current = tmRes.value.data.workspace;
              }
              if (Array.isArray(tmRes.value.data.members)) setTeamMembers(tmRes.value.data.members);
              if (Array.isArray(tmRes.value.data.pendingInvites)) setPendingInvites(tmRes.value.data.pendingInvites);
              setWorkspaceResolved(true);
            }
            if (refRes.status === "fulfilled" && refRes.value.ok && refRes.value.data.myCode) {
              const summaryData = refRes.value.data as ReferralSummaryView;
              setReferralSummary(summaryData);
              const pendingRef = readPendingReferralCode();
              if (
                pendingRef &&
                !summaryData.referredByCode &&
                pendingRef !== summaryData.myCode &&
                !autoReferralAttemptedRef.current
              ) {
                autoReferralAttemptedRef.current = true;
                void (async () => {
                  try {
                    const token = await currentUser.getIdToken();
                    const res = await fetchWithTimeout(
                      "/api/wallet/referral",
                      {
                        method: "POST",
                        headers: {
                          "Content-Type": "application/json",
                          Authorization: `Bearer ${token}`,
                        },
                        body: JSON.stringify({ code: pendingRef }),
                      },
                      12_000,
                    );
                    const parsed = await readApiJson<{ summary?: ReferralSummaryView }>(res);
                    if (mounted && parsed.ok && parsed.data.summary) {
                      setReferralSummary(parsed.data.summary);
                      showToast("Invite code linked — ₹10 bonus activates after +91 & ₹100 recharge.");
                    }
                  } catch {
                    // Best-effort referral auto-link; user can always enter manually in Wallet.
                  } finally {
                    clearPendingReferralCode();
                  }
                })();
              } else if (pendingRef) {
                clearPendingReferralCode();
              }
            }
            if (qRes.status === "fulfilled" && qRes.value.ok && typeof qRes.value.data.whatsappQueued === "number") {
              setQueueSummary(qRes.value.data as QueueSummaryState);
            }
          });
        }, { timeoutMs: 250 });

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
    void dedupeRequest(
      "global:flags",
      () => fetchWithTimeout("/api/flags", { cache: "no-store" }, 5000).then((res) => readApiJson<{ flags?: FeatureFlagsMap }>(res)),
      { ttlMs: 10_000 },
    )
      .then((parsed) => {
        if (mounted && parsed.ok && parsed.data.flags) {
          setFeatureFlags(parsed.data.flags);
        }
      })
      .catch(() => undefined);

    const savedWhatsAppSettings = window.localStorage.getItem(
      "leadglut-whatsapp-settings",
    );
    if (savedWhatsAppSettings) {
      try {
        const settings = JSON.parse(savedWhatsAppSettings) as {
          template?: string;
        };
        if (settings.template) {
          const cleanTpl = removeLegacyAttribution(settings.template);
          setWhatsappTemplate(cleanTpl);
          if (composerBaselineRef.current) composerBaselineRef.current.whatsappTemplate = cleanTpl;
        }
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
        if (settings.subject) {
          setEmailTemplateSubject(settings.subject);
          if (composerBaselineRef.current) composerBaselineRef.current.emailTemplateSubject = settings.subject;
        }
        if (settings.body) {
          setEmailTemplateBody(settings.body);
          if (composerBaselineRef.current) composerBaselineRef.current.emailTemplateBody = settings.body;
        }
      } catch {
        window.localStorage.removeItem("leadglut-email-settings");
      }
    }
    const savedSmsSettings = window.localStorage.getItem("leadglut-sms-settings");
    if (savedSmsSettings) {
      try {
        const settings = JSON.parse(savedSmsSettings) as { body?: string };
        if (settings.body) {
          setSmsTemplateBody(settings.body);
          if (composerBaselineRef.current) composerBaselineRef.current.smsTemplateBody = settings.body;
        }
      } catch {
        window.localStorage.removeItem("leadglut-sms-settings");
      }
    }
    if (!composerBaselineRef.current) {
      composerBaselineRef.current = {
        whatsappTemplate,
        smsTemplateBody,
        emailTemplateSubject,
        emailTemplateBody,
      };
    }

    const user = auth.currentUser;
    if (user) {
      const name = user.displayName || user.email?.split("@")[0] || initialUserName || "there";
      setUserName(name);
      setProfileNameInput(name);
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
          if (cachedProfile.photoUrl) setProfilePhotoUrl(cachedProfile.photoUrl);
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
        // Ignore storage errors
      }

      triggerWorkspaceHydration(user, name);
      void (async () => {
        try {
          const [maintenanceConfig, token] = await Promise.all([
            fetchMaintenance(),
            user.getIdToken(),
          ]);
          if (!mounted) return;
          if (maintenanceConfig.fullWebsite || maintenanceConfig.blockDashboard) {
            onMaintenanceBlocked(maintenanceConfig);
            return;
          }
          const parsed = await dedupeRequest(
            `ws:${user.uid}:account-status`,
            () =>
              fetchWithTimeout(
                "/api/account/status",
                {
                  headers: { Authorization: `Bearer ${token}` },
                  cache: "no-store",
                },
                12_000,
              ).then((res) =>
                readApiJson<{
                  blocked?: boolean;
                  permanentlyBlocked?: boolean;
                  blockedUntil?: string | null;
                  isAdmin?: boolean;
                  quotaDegraded?: boolean;
                  twoFactorRequired?: boolean;
                  code?: string;
                  workspace?: InitialWorkspaceState;
                  pendingInvites?: PendingTeamInviteView[];
                }>(res),
              ),
            { ttlMs: 4000 },
          );
          if (!mounted) return;
          if (parsed.ok) {
            if (parsed.data.quotaDegraded) noteQuotaBackoff(30_000);
            if (parsed.data.workspace) {
              setWorkspaceContext(parsed.data.workspace);
              workspaceContextRef.current = parsed.data.workspace;
              setWorkspaceResolved(true);
            }
            if (Array.isArray(parsed.data.pendingInvites)) {
              setPendingInvites(parsed.data.pendingInvites);
            }
            if (parsed.data.isAdmin) {
              await firebaseSignOut(auth);
              onSignedOut({
                openAuth: true,
                authMode: "signin",
                authError: "This admin account can only access the admin panel.",
              });
              return;
            }
            if (parsed.data.blocked) {
              onAccountBlocked({
                permanent: Boolean(parsed.data.permanentlyBlocked),
                until: parsed.data.blockedUntil || null,
              });
            }
          } else if (parsed.status === 403 && (parsed.data.twoFactorRequired || parsed.data.code === "TWO_FACTOR_REQUIRED")) {
            onRequireTwoFactor();
          } else if (parsed.status === 401 || parsed.status === 403) {
            await firebaseSignOut(auth);
            onSignedOut({
              openAuth: true,
              authMode: "signin",
              authError: sanitizeUiError(parsed.data.error, "Your session could not be verified."),
            });
          }
        } catch {
          // Non-fatal background check
        }
      })();
    }

    return () => {
      mounted = false;
    };
  }, []);

  useEffect(() => {
    const onGlobalKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setCommandPaletteOpen((prev) => !prev);
      }
    };
    const onUnhandledRejection = (event: PromiseRejectionEvent) => {
      if (isChunkLoadError(event.reason)) {
        void refreshPoisonedChunkAndReload(event.reason, { throttleMs: 15_000 });
      }
    };
    window.addEventListener("keydown", onGlobalKeyDown);
    window.addEventListener("unhandledrejection", onUnhandledRejection);
    return () => {
      window.removeEventListener("keydown", onGlobalKeyDown);
      window.removeEventListener("unhandledrejection", onUnhandledRejection);
    };
  }, []);

  // Clamp active tab & settings sub-tab immediately once workspace role resolves
  useEffect(() => {
    if (!workspaceResolved) return;
    const urlFilters = parseDashboardUrlFilters(window.location.search);
    const savedNav = urlFilters.tab || window.localStorage.getItem("leadglut-active-nav");
    const candidate = savedNav || activeNav || "Overview";
    const clampedNav = clampTabForWorkspace(candidate, workspaceContext, "Saved leads");
    if (clampedNav.tab !== activeNav) {
      setActiveNav(clampedNav.tab);
      window.localStorage.setItem("leadglut-active-nav", clampedNav.tab);
      restoreWindowScroll(`section:${clampedNav.tab}`, { fallbackY: 0 });
    }
    if (clampedNav.clamped && urlFilters.tab) {
      const nextSearch = buildDashboardUrlSearch(window.location.search, {
        tab: clampedNav.tab,
        q: debouncedSavedSearch,
        filter: savedLeadFilter,
        category: savedLeadCategory,
        stage: savedLeadStageFilter,
      });
      window.history.replaceState(
        null,
        "",
        `${window.location.pathname}${nextSearch}${window.location.hash}`,
      );
    }
    const clampedSettings = clampSettingsTabForWorkspace(settingsTab, workspaceContext);
    if (clampedSettings !== settingsTab) {
      setSettingsTab(clampedSettings);
    }
  }, [workspaceResolved, workspaceContext.role, workspaceContext.isSubAccount]);

  // Sync active tab & saved-lead search/filters to URL query parameters for shareable deep links
  useEffect(() => {
    if (!urlFiltersHydratedRef.current || !workspaceResolved) return;
    const clampedTab = clampTabForWorkspace(activeNav, workspaceContext, "Saved leads").tab;
    const nextSearch = buildDashboardUrlSearch(window.location.search, {
      tab: clampedTab,
      q: debouncedSavedSearch,
      filter: savedLeadFilter,
      category: savedLeadCategory,
      stage: savedLeadStageFilter,
    });
    const nextUrl = `${window.location.pathname}${nextSearch}${window.location.hash}`;
    const currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (nextUrl !== currentUrl) {
      window.history.replaceState(null, "", nextUrl);
    }
  }, [activeNav, debouncedSavedSearch, savedLeadFilter, savedLeadCategory, savedLeadStageFilter]);

  // Continuous crash-safe draft saving & conditional unsaved-changes leave prompt
  useEffect(() => {
    const baseline = composerBaselineRef.current;
    if (!baseline) return;
    const dirty =
      whatsappTemplate !== baseline.whatsappTemplate ||
      smsTemplateBody !== baseline.smsTemplateBody ||
      emailTemplateSubject !== baseline.emailTemplateSubject ||
      emailTemplateBody !== baseline.emailTemplateBody;
    setHasUnsavedComposerDraft(dirty);
    if (!dirty) return;
    const uid = auth.currentUser?.uid;
    const timer = window.setTimeout(() => {
      saveLocalDraft("dashboard", uid, {
        whatsappTemplate,
        smsTemplateBody,
        emailTemplateSubject,
        emailTemplateBody,
        discoveryCategory,
        discoveryCity,
        businessNameInput,
        profileNameInput,
      });
    }, 600);
    return () => window.clearTimeout(timer);
  }, [
    whatsappTemplate,
    smsTemplateBody,
    emailTemplateSubject,
    emailTemplateBody,
    discoveryCategory,
    discoveryCity,
    businessNameInput,
    profileNameInput,
  ]);

  useEffect(() => {
    if (!hasUnsavedComposerDraft) return;
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [hasUnsavedComposerDraft]);

  // Notification inbox read state & cross-tab sync
  useEffect(() => {
    const uid = auth.currentUser?.uid;
    setReadAlertIds([...loadReadAlertIds(uid)]);
    const ch = typeof window.BroadcastChannel === "function" ? new window.BroadcastChannel(ALERT_INBOX_CHANNEL) : null;
    if (ch) {
      ch.onmessage = (event) => {
        if (event.data?.type === "read_sync" && Array.isArray(event.data.readIds)) {
          setReadAlertIds(event.data.readIds);
        }
      };
    }
    const onStorage = (event: StorageEvent) => {
      if (event.key?.startsWith("leadglut-read-alerts:")) {
        setReadAlertIds([...loadReadAlertIds(auth.currentUser?.uid)]);
      }
    };
    window.addEventListener("storage", onStorage);
    return () => {
      ch?.close();
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  // Offline status detection + queued CRM sync on reconnect
  useEffect(() => {
    const syncQueueCount = () => {
      setOfflinePendingCount(loadOfflineQueue(auth.currentUser?.uid).length);
    };
    syncQueueCount();

    const handleOffline = () => {
      setIsOffline(true);
    };

    const handleOnline = async () => {
      setIsOffline(false);
      const user = auth.currentUser;
      if (!user) return;
      const queued = loadOfflineQueue(user.uid);
      if (queued.length === 0) return;
      try {
        const token = await user.getIdToken();
        const res = await flushOfflineQueue({
          uid: user.uid,
          executor: async (item) => {
            const response = await fetchWithTimeout(
              "/api/leads",
              {
                method: "PATCH",
                headers: {
                  "Content-Type": "application/json",
                  Authorization: `Bearer ${token}`,
                },
                body: JSON.stringify(item.payload),
              },
              12_000,
            );
            const parsed = await readApiJson<{ conflict?: CrmConflictState["currentRecord"] }>(response);
            if (response.status === 409) {
              return { ok: false, status: 409, conflict: parsed.data.conflict };
            }
            return { ok: parsed.ok, status: response.status };
          },
        });
        syncQueueCount();
        if (res.syncedCount > 0) {
          markLocalWrite(user.uid, "leads");
          void refreshWorkspaceLeads(token, true);
          pushAppToast({
            type: "success",
            message: `Back online — synced ${res.syncedCount} queued CRM update${res.syncedCount === 1 ? "" : "s"}.`,
          });
        }
        if (res.conflicts.length > 0) {
          const first = res.conflicts[0];
          const conflictLead = savedLeads.find((l) => l.id === first.item.leadId) || null;
          if (conflictLead && first.conflict) {
            setCrmConflict({
              error: "Offline edit conflicted with newer changes saved online.",
              currentRecord: first.conflict as CrmConflictState["currentRecord"],
            });
            setCrmModalLead(conflictLead);
          }
          pushAppToast({
            type: "error",
            message: `${res.conflicts.length} offline edit conflicted with a teammate's save. Review in the editor.`,
          });
        }
      } catch {
        syncQueueCount();
      }
    };

    window.addEventListener("offline", handleOffline);
    window.addEventListener("online", handleOnline);
    return () => {
      window.removeEventListener("offline", handleOffline);
      window.removeEventListener("online", handleOnline);
    };
  }, [savedLeads]);

  useEffect(() => {
    if (maintenance.fullWebsite || maintenance.blockDashboard) {
      onMaintenanceBlocked(maintenance);
    }
  }, [maintenance, onMaintenanceBlocked]);

  useEffect(() => {
    if (!auth.currentUser) return;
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
          twoFactorRequired?: boolean;
          code?: string;
          workspace?: InitialWorkspaceState;
          pendingInvites?: PendingTeamInviteView[];
        }>(response);
        if (!parsed.ok) {
          if (parsed.status === 403 && (parsed.data.twoFactorRequired || parsed.data.code === "TWO_FACTOR_REQUIRED")) {
            onRequireTwoFactor();
          }
          return;
        }
        const status = parsed.data;
        if (status.quotaDegraded) {
          noteQuotaBackoff(30_000);
        }
        if (status.workspace) {
          setWorkspaceContext(status.workspace);
          workspaceContextRef.current = status.workspace;
          setWorkspaceResolved(true);
        }
        if (Array.isArray(status.pendingInvites)) {
          setPendingInvites(status.pendingInvites);
        }
        if (status.blocked) {
          onAccountBlocked({
            permanent: Boolean(status.permanentlyBlocked),
            until: status.blockedUntil || null,
          });
        }
      } catch {
        // A temporary status check failure should not interrupt the dashboard.
      }
    };
    const timer = window.setInterval(() => {
      if (!document.hidden && !isQuotaPaused()) void checkAccount();
    }, 180_000);
    return () => window.clearInterval(timer);
  }, [onAccountBlocked, onRequireTwoFactor]);

  useEffect(() => {
    const handlePageHide = () => {
      saveScrollPosition(`section:${activeNav}`, window.scrollY);
    };
    window.addEventListener("pagehide", handlePageHide);
    return () => window.removeEventListener("pagehide", handlePageHide);
  }, [activeNav]);

  const openCrmModal = (lead: Lead) => {
    if (typeof window !== "undefined") {
      saveScrollPosition("modal:crm", window.scrollY);
    }
    setCrmModalLead(lead);
  };

  const closeCrmModal = (restoreScroll = true) => {
    setCrmModalLead(null);
    if (restoreScroll && typeof window !== "undefined") {
      restoreWindowScroll("modal:crm", { fallbackY: window.scrollY });
    }
  };

  const changeSection = (requestedSection: string) => {
    const ws = workspaceContextRef.current;
    const wsCaps = getWorkspaceCapabilities(ws);
    const clamped = clampTabForWorkspace(requestedSection, ws, "Saved leads");
    const section = clamped.tab;
    if (clamped.clamped) {
      showToast(`Your ${ws.role} seat does not have access to ${requestedSection}.`, { type: "warning" });
    }
    if (typeof window !== "undefined") {
      saveScrollPosition(`section:${activeNav}`, window.scrollY);
    }
    setSectionDirection(
      computeDirectionalSlide(WORKSPACE_SECTION_ORDER, activeNav, section),
    );
    setActiveNav(section);
    window.localStorage.setItem("leadglut-active-nav", section);
    if (typeof window !== "undefined") {
      restoreWindowScroll(`section:${section}`, { fallbackY: 0 });
    }
    const now = Date.now();
    if (
      ["Overview", "Find leads", "Saved leads"].includes(section) &&
      (lastLeadsSyncRef.current === 0 || (!isQuotaPaused() && now - lastLeadsSyncRef.current >= 45_000))
    ) {
      void refreshWorkspaceLeads();
    }
    if (
      wsCaps.canViewWallet &&
      ["Overview", "Wallet", "Refer & Earn", "Subscription", "Find leads"].includes(section) &&
      (lastWalletSyncRef.current === 0 || section === "Wallet" || section === "Subscription" || (!isQuotaPaused() && now - lastWalletSyncRef.current >= 30_000))
    ) {
      if (lastWalletSyncRef.current === 0 || now - lastWalletSyncRef.current >= 15_000) {
        void refreshWallet();
      }
    }
  };

  const openRechargeWithNotice = (notice: string) => {
    setInsufficientBalanceMessage(notice);
    setPaymentError("");
    changeSection("Wallet");
    showToast(notice, { type: "warning" });
  };

  const openSettingsIntegrations = (channel?: "whatsapp" | "sms" | "email" | "instagram") => {
    const allowed = getAllowedSettingsTabsForWorkspace(workspaceContextRef.current);
    if (!allowed.includes("integrations")) {
      showToast("Only workspace owners or managers can view integration settings.", { type: "warning" });
      return;
    }
    if (channel) setActiveIntegrationPanel(channel);
    setSettingsTab("integrations");
    changeSection("Settings");
  };

  const openSettingsOutreach = (
    subTab: "whatsapp" | "sms" | "email" | "library" | "automation" = "whatsapp",
  ) => {
    const allowed = getAllowedSettingsTabsForWorkspace(workspaceContextRef.current);
    if (!allowed.includes("outreach")) {
      showToast("Outreach configuration is managed by your workspace owner.", { type: "warning" });
      return;
    }
    setOutreachSubTab(subTab);
    setSettingsTab("outreach");
    changeSection("Settings");
  };

  const openHelp = () => {
    window.location.href = "/contact";
  };


  const openProfile = () => {
    setSettingsTab("general");
    changeSection("Settings");
  };

  const leadSearchMountedRef = useRef(false);
  const savedSearchMountedRef = useRef(false);
  const leadDebouncerRef = useRef<ReturnType<typeof createDebouncedAbortSearch<Lead[] | null>> | null>(null);
  const savedDebouncerRef = useRef<ReturnType<typeof createDebouncedAbortSearch<Lead[] | null>> | null>(null);

  useEffect(() => {
    const controller = createDebouncedAbortSearch<Lead[] | null>({
      delayMs: SEARCH_DEBOUNCE_MS,
      fetcher: async (query, signal) => {
        setDebouncedLeadSearch(query);
        if (!getWorkspaceCapabilities(workspaceContextRef.current).canViewDiscoveryPool) {
          return null;
        }
        const currentUser = auth.currentUser;
        if (!currentUser) return null;
        const token = await currentUser.getIdToken();
        if (signal.aborted) return null;
        const url = `/api/leads?limit=100${query ? `&q=${encodeURIComponent(query)}` : ""}`;
        const res = await fetchWithTimeout(url, {
          headers: { Authorization: `Bearer ${token}` },
          signal,
          cache: "no-store",
        }, 10_000);
        const parsed = await readApiJson<{ leads?: Lead[] }>(res);
        if (!parsed.ok) return null;
        return (parsed.data.leads ?? []).filter((lead): lead is Lead => Boolean(lead?.id));
      },
      onResult: (nextLeads) => {
        if (nextLeads) setLeads(nextLeads);
      },
    });
    leadDebouncerRef.current = controller;
    return () => controller.cancel();
  }, []);

  useEffect(() => {
    if (!leadSearchMountedRef.current) {
      leadSearchMountedRef.current = true;
      return;
    }
    leadDebouncerRef.current?.trigger(leadSearch);
  }, [leadSearch]);

  useEffect(() => {
    const controller = createDebouncedAbortSearch<Lead[] | null>({
      delayMs: SEARCH_DEBOUNCE_MS,
      fetcher: async (query, signal) => {
        setDebouncedSavedSearch(query);
        const currentUser = auth.currentUser;
        if (!currentUser) return null;
        const token = await currentUser.getIdToken();
        if (signal.aborted) return null;
        const url = `/api/leads?saved=1&limit=100${query ? `&q=${encodeURIComponent(query)}` : ""}`;
        const res = await fetchWithTimeout(url, {
          headers: { Authorization: `Bearer ${token}` },
          signal,
          cache: "no-store",
        }, 10_000);
        const parsed = await readApiJson<{ leads?: Lead[] }>(res);
        if (!parsed.ok) return null;
        return (parsed.data.leads ?? []).filter((lead): lead is Lead => Boolean(lead?.id));
      },
      onResult: (nextSaved) => {
        if (nextSaved) setSavedLeads(nextSaved);
      },
    });
    savedDebouncerRef.current = controller;
    return () => controller.cancel();
  }, []);

  useEffect(() => {
    if (!savedSearchMountedRef.current) {
      savedSearchMountedRef.current = true;
      return;
    }
    savedDebouncerRef.current?.trigger(savedLeadSearch);
  }, [savedLeadSearch]);

  useEffect(() => {
    let active = true;
    let pollTimer = 0;
    let restoreRequested = false;

    const syncWhatsAppStatus = async () => {
      let nextDelay = 30_000;
      try {
        if (!auth.currentUser) return;
        const shouldRestore = !restoreRequested;
        restoreRequested = true;
        const data = await fetchWhatsAppStatus(shouldRestore ? { restore: true } : {});
        if (!active) return;
        const ready = data.state === "ready";
        const recovering =
          data.state === "starting" ||
          data.state === "queued" ||
          data.state === "reconnecting" ||
          data.status === "connecting";
        setWhatsappState(data.state || "disconnected");
        setWhatsappError(data.state === "queued" ? (data.message || data.error || "") : (data.error || ""));
        setWhatsappConnected(ready);
        setWhatsappLinked(Boolean(data.linked ?? data.sessionExists));
        setWhatsappStatusReady(true);
        if (ready) {
          window.localStorage.setItem("leadglut-whatsapp-connected", "true");
        } else if (data.state === "qr" || (!data.linked && !data.sessionExists)) {
          window.localStorage.removeItem("leadglut-whatsapp-connected");
        }
        if (recovering && !ready) {
          nextDelay = 5_000;
        }
      } catch (error) {
        if (active) {
          setWhatsappStatusReady(true);
          setWhatsappError(
            error instanceof Error
              ? error.message
              : "WhatsApp status could not be loaded.",
          );
          const rateWaitSec = (error as { retryAfterSec?: number })?.retryAfterSec;
          const isRateLimit =
            (error as { status?: number })?.status === 429 ||
            Boolean(rateWaitSec);
          nextDelay = isRateLimit
            ? Math.max(30_000, (rateWaitSec || 30) * 1000)
            : 15_000;
        }
      } finally {
        if (active) {
          pollTimer = window.setTimeout(() => {
            if (!document.hidden) {
              void syncWhatsAppStatus();
            } else {
              pollTimer = window.setTimeout(() => void syncWhatsAppStatus(), 10_000);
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
  }, []);

  useEffect(() => {
    if (!popup?.duration) return;
    const timer = window.setTimeout(() => void dismissPopup(), popup.duration * 1000);
    return () => window.clearTimeout(timer);
  }, [popup]);

  useEffect(() => {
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
  }, []);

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
  }, []);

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
      showToast("Notifications enabled on this device.", { type: "success" });
    } catch (error) {
      showToast(sanitizeUiError(error, "Could not enable notifications."), { type: "error" });
    }
  };

  const requestSignOut = () => {
    setSignOutConfirmOpen(true);
  };

  useEffect(() => {
    const uid = auth.currentUser?.uid;
    if (!uid) return;
    const restored = loadLocalDraft<{
      whatsappTemplate?: string;
      smsTemplateBody?: string;
      emailTemplateSubject?: string;
      emailTemplateBody?: string;
      discoveryCategory?: string;
      discoveryCity?: string;
      businessNameInput?: string;
      profileNameInput?: string;
    }>("dashboard", uid);
    if (!restored?.data) return;
    if (restored.data.whatsappTemplate) setWhatsappTemplate(restored.data.whatsappTemplate);
    if (restored.data.smsTemplateBody) setSmsTemplateBody(restored.data.smsTemplateBody);
    if (restored.data.emailTemplateSubject) setEmailTemplateSubject(restored.data.emailTemplateSubject);
    if (restored.data.emailTemplateBody) setEmailTemplateBody(restored.data.emailTemplateBody);
    if (restored.data.discoveryCategory) setDiscoveryCategory(restored.data.discoveryCategory);
    if (restored.data.discoveryCity) setDiscoveryCity(restored.data.discoveryCity);
    if (restored.data.businessNameInput) setBusinessNameInput(restored.data.businessNameInput);
    if (restored.data.profileNameInput) setProfileNameInput(restored.data.profileNameInput);
    clearLocalDraft("dashboard", uid);
    pushAppToast({
      type: "info",
      message: "Restored your unsaved message & search draft from before sign-out.",
    });
  }, []);

  const signOut = async () => {
    setSignOutConfirmOpen(false);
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
    await fetch("/api/auth/logout", { method: "POST", keepalive: true }).catch(() => undefined);
    await firebaseSignOut(auth);
    setBusinessName("");
    setBusinessNameInput("");
    window.localStorage.removeItem("leadglut-active-nav");
    clearAllScrollPositions();
    onSignedOut();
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
    setProfileUploadRetryPayload(null);
    setProfileUploadProgress(photoUrl ? 5 : null);
    const previousPhoto = profilePhotoUrl;
    setProfilePhotoUrl(photoUrl);
    persistProfileLocally(user.uid, userName, photoUrl, businessName);
    try {
      const token = await user.getIdToken();
      const handle = startUploadWithProgress({
        url: "/api/profile",
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ photoUrl }),
        timeoutMs: 15_000,
        onProgress: photoUrl
          ? ({ percent }) => setProfileUploadProgress(percent)
          : undefined,
      });
      profileUploadAbortRef.current = handle.abort;
      const response = await handle.promise;
      profileUploadAbortRef.current = null;
      const result = response.data as {
        photoUrl?: string | null;
        code?: string;
        error?: string;
      };
      if (response.status === 503 || result.code === "QUOTA_EXCEEDED") {
        noteQuotaBackoff();
        const messageText = photoUrl
          ? "Profile picture saved on this device."
          : "Profile picture reset to default icon.";
        setSettingsMessage(messageText);
        showToast(messageText);
        return;
      }
      if (response.status < 200 || response.status >= 300) {
        throw new Error(result.error || "Profile picture could not be saved.");
      }
      const savedPhoto = result.photoUrl ?? photoUrl;
      setProfilePhotoUrl(savedPhoto);
      persistProfileLocally(user.uid, userName, savedPhoto, businessName);
      const messageText = savedPhoto
        ? "Profile picture updated."
        : "Profile picture reset to default icon.";
      setSettingsMessage(messageText);
      showToast(messageText, { type: "success" });
    } catch (error) {
      profileUploadAbortRef.current = null;
      setProfilePhotoUrl(previousPhoto);
      persistProfileLocally(user.uid, userName, previousPhoto, businessName);
      if (error instanceof Error && error.name === "UploadCancelledError") {
        if (photoUrl) setProfileUploadRetryPayload(photoUrl);
        setProfileError("Upload cancelled. Your previous profile picture was kept.");
        showToast("Profile picture upload cancelled.", { type: "info" });
      } else {
        if (photoUrl) setProfileUploadRetryPayload(photoUrl);
        const msg = sanitizeUiError(error, "Profile picture could not be saved.");
        setProfileError(msg);
        showToast(msg, { type: "error" });
      }
    } finally {
      setProfileUploadProgress(null);
      setProfileSaving(false);
    }
  };

  const handleProfilePhotoUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    try {
      setProfileUploadProgress(2);
      const compressed = await compressProfileImage(file);
      await updateProfilePhoto(compressed);
    } catch (error) {
      setProfileUploadProgress(null);
      setProfileError(
        sanitizeUiError(error, "Could not process selected profile picture."),
      );
    }
  };

  const saveProfileDetails = async (nextBusinessNameOverride?: string | null) => {
    const user = auth.currentUser;
    if (!user || profileSaving) return;
    const trimmedName = profileNameInput.trim();
    const rawBusiness =
      nextBusinessNameOverride !== undefined ? nextBusinessNameOverride : businessNameInput;
    const trimmedBusiness = typeof rawBusiness === "string" ? rawBusiness.trim() : "";
    const nextErrors: { displayName?: string; businessName?: string } = {};
    if (!trimmedName || trimmedName.length > 80) {
      nextErrors.displayName = "Enter your full name between 1 and 80 characters.";
    }
    if (trimmedBusiness.length > 80) {
      nextErrors.businessName = "Keep your business name at 80 characters or fewer.";
    }
    setProfileFieldErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) {
      setProfileError("");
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
        width={size}
        height={size}
        loading="lazy"
        decoding="async"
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

  const saveDefaultChannelPitch = async (channel: "whatsapp" | "sms" | "email"): Promise<boolean> => {
    if (channel === "whatsapp") {
      const template = removeLegacyAttribution(whatsappTemplate);
      setWhatsappTemplate(template);
      window.localStorage.setItem(
        "leadglut-whatsapp-settings",
        JSON.stringify({ template }),
      );
      if (composerBaselineRef.current) composerBaselineRef.current.whatsappTemplate = template;
      setSettingsMessage("WhatsApp template saved.");
      showToast("WhatsApp template saved.");
    } else if (channel === "sms") {
      window.localStorage.setItem(
        "leadglut-sms-settings",
        JSON.stringify({ body: smsTemplateBody }),
      );
      if (composerBaselineRef.current) composerBaselineRef.current.smsTemplateBody = smsTemplateBody;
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
      if (composerBaselineRef.current) {
        composerBaselineRef.current.emailTemplateSubject = emailTemplateSubject;
        composerBaselineRef.current.emailTemplateBody = emailTemplateBody;
      }
      setSettingsMessage("Email template saved.");
      showToast("Email template saved.");
    }
    clearLocalDraft("dashboard", auth.currentUser?.uid);
    setHasUnsavedComposerDraft(false);
    return true;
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
    const rawProfileUrl = /^https?:\/\//i.test(instagram)
      ? instagram
      : `https://www.instagram.com/${instagram.replace(/^@/, "").replace(/\/$/, "")}/`;
    const profileUrl = safeHttpUrl(rawProfileUrl, { fallback: "" });
    if (!profileUrl) return;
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

  useDialogEscapeAndFocus(whatsappConnectOpen, closeWhatsAppConnect);
  useDialogEscapeAndFocus(instagramConnectOpen, () => setInstagramConnectOpen(false));
  useDialogEscapeAndFocus(googleMessagesConnectOpen, () => setGoogleMessagesConnectOpen(false));
  useDialogEscapeAndFocus(signOutConfirmOpen, () => setSignOutConfirmOpen(false));
  useDialogEscapeAndFocus(Boolean(crmModalLead), () => closeCrmModal(true));

  useEffect(() => {
    if (!whatsappConnectOpen) return;
    let active = true;
    setWhatsappError("");
    setWhatsappQr(null);
    setWhatsappState("starting");

    const applyWaStatus = (data: {
      state?: "disconnected" | "starting" | "queued" | "reconnecting" | "qr" | "ready";
      qrDataUrl?: string | null;
      error?: string | null;
      queued?: boolean;
      queuePosition?: number;
      estimatedWaitSec?: number;
      message?: string | null;
    }) => {
      if (!active) return;
      const isQueued = data.state === "queued" || Boolean(data.queued);
      const nextState = isQueued ? "queued" : (data.state || "disconnected");
      setWhatsappState(nextState);
      setWhatsappQr(data.qrDataUrl || null);
      if (isQueued) {
        setWhatsappError(
          data.message ||
            (typeof data.queuePosition === "number"
              ? `Queued (#${data.queuePosition} in line${typeof data.estimatedWaitSec === "number" ? `, est. ~${data.estimatedWaitSec}s` : ""}) while an active WhatsApp Web browser slot frees up.`
              : "Queued for WhatsApp QR linking while active browser slots clear."),
        );
      } else {
        setWhatsappError(data.error || "");
      }
      if (nextState === "ready") {
        window.localStorage.setItem("leadglut-whatsapp-connected", "true");
        setWhatsappConnected(true);
        setWhatsappConnecting(false);
        setWhatsappConnectOpen(false);
      } else {
        setWhatsappConnected(false);
        setWhatsappConnecting(nextState === "starting" || nextState === "queued");
      }
    };

    const unsubscribe = connectWorkspaceSse({
      url: "/api/events/stream?channels=whatsapp&start=1",
      getToken: async () => (await auth.currentUser?.getIdToken()) ?? null,
      onEvent: (msg) => {
        if (msg.event === "whatsapp_status" && msg.data && typeof msg.data === "object") {
          applyWaStatus(msg.data as Parameters<typeof applyWaStatus>[0]);
        }
      },
      onError: () => {
        void fetchWhatsAppStatus({ start: true })
          .then((data) => applyWaStatus(data))
          .catch((error) => {
            if (active) {
              setWhatsappConnecting(false);
              setWhatsappError(
                error instanceof Error ? error.message : "WhatsApp could not start.",
              );
            }
          });
      },
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, [whatsappConnectOpen]);

  useEffect(() => {
    if (!googleMessagesConnectOpen) return;
    let active = true;
    let syncedReady = false;
    setGoogleMessagesError("");
    setGoogleMessagesQr(null);
    setGoogleMessagesAuthStep(null);
    setGoogleMessagesAuthPrompt("");
    setGoogleMessagesHasCodeInput(false);
    setGoogleMessagesCodeInput("");
    setGoogleMessagesPasswordInput("");
    setGoogleMessagesState("starting");

    const applyGmStatus = async (data: {
      state?: "disconnected" | "starting" | "qr" | "google_auth" | "ready";
      qrDataUrl?: string | null;
      authStep?: "email" | "password" | "challenge" | "emoji" | "blocked" | null;
      authPrompt?: string | null;
      hasCodeInput?: boolean;
      error?: string | null;
      linked?: boolean;
      dailyLimit?: number;
      usedToday?: number;
      remainingToday?: number;
      queuedCount?: number;
      phoneLabel?: string | null;
    }) => {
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
    };

    const unsubscribe = connectWorkspaceSse({
      url: "/api/events/stream?channels=sms&start=1",
      getToken: async () => (await auth.currentUser?.getIdToken()) ?? null,
      onEvent: (msg) => {
        if (msg.event === "sms_status" && msg.data && typeof msg.data === "object") {
          void applyGmStatus(msg.data as Parameters<typeof applyGmStatus>[0]);
        }
      },
      onError: () => {
        void fetchGoogleMessagesStatus({ start: true })
          .then((data) => applyGmStatus(data))
          .catch((error) => {
            if (active) {
              setGoogleMessagesError(
                sanitizeUiError(error, "Google Messages session could not start."),
              );
            }
          });
      },
    });

    return () => {
      active = false;
      unsubscribe();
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
    if (discoveryJob) return;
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
  }, []);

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
      if (timerId !== undefined) window.clearTimeout(timerId);
      timerId = window.setTimeout(() => void poll(), delayMs);
    };
    const poll = async () => {
      if (!active || (typeof document !== "undefined" && document.hidden)) return;
      if (timerId !== undefined) {
        window.clearTimeout(timerId);
        timerId = undefined;
      }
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
        if (response.status === 429) {
          const retryAfterSec = Math.max(5, Number(response.headers.get("Retry-After") || "15") || 15);
          scheduleNext(retryAfterSec * 1000);
          return;
        }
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
            scheduleNext(3500);
            return;
          }

          const token = await user.getIdToken();
          const authHeaders = { Authorization: `Bearer ${token}` };
          const [, , automationOutcome] = await Promise.allSettled([
            refreshWorkspaceLeads(token, true),
            refreshWallet(token, false, true),
            fetchWithTimeout("/api/leads/automation", {
              headers: authHeaders,
              cache: "no-store",
            }, 8000),
          ]);
          if (!active) return;

          if (result.job.autoSave && (result.job.saved ?? 0) > 0) {
            showToast(
              `${result.job.saved} lead${result.job.saved === 1 ? "" : "s"} saved directly to Saved leads.`,
              { type: "success" },
            );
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
    const onVisibilityChange = () => {
      if (active && !document.hidden) {
        void poll();
      }
    };
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibilityChange);
    }
    void poll();
    return () => {
      active = false;
      if (timerId !== undefined) window.clearTimeout(timerId);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }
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
      const message = renderWhatsAppTemplate(
        customWaTpl?.body || whatsappTemplate,
        lead,
        activeWorkspacePlan.removeWhatsappBranding,
      );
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
          ? renderWhatsAppTemplate(
              customWaTpl?.body || whatsappTemplate,
              { ...lead, phone: number },
              activeWorkspacePlan.removeWhatsappBranding,
            )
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

  const restoreDeletedLeads = async (leadIds: string[]) => {
    const user = auth.currentUser;
    if (!user || !leadIds.length) return;
    try {
      const token = await user.getIdToken();
      const response = await fetchWithTimeout(
        "/api/leads",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ action: "restore", leadIds }),
        },
        15_000,
      );
      const parsed = await readApiJson<{ restoredCount?: number }>(response);
      if (!parsed.ok) {
        throw new Error(parsed.data.error || "Selected leads could not be restored.");
      }
      await refreshWorkspaceLeads(token, true);
      showToast(
        `Restored ${parsed.data.restoredCount ?? leadIds.length} lead(s) to Saved leads.`,
        { type: "success" },
      );
    } catch (error) {
      showToast(sanitizeUiError(error, "Could not undo deletion."), { type: "error" });
    }
  };

  const deleteLeadsWithUndo = async (requestedIds: string[]) => {
    const user = auth.currentUser;
    const idsToDelete = [...new Set(requestedIds.filter(Boolean))];
    if (!user || !idsToDelete.length || deletingLeads) return;

    const idSet = new Set(idsToDelete);
    const previousSavedLeads = savedLeads;
    const previousSelectedIds = selectedSavedLeadIds;
    setDeletingLeads(true);
    setPaymentError("");

    // Optimistically remove immediately; roll back if server refuses.
    setSavedLeads((current) => current.filter((lead) => !idSet.has(lead.id)));
    setSelectedSavedLeadIds((current) => current.filter((id) => !idSet.has(id)));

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

      const restoredIds = deletedSet.size > 0 ? [...deletedSet] : idsToDelete;
      showToast(
        `${restoredIds.length} saved lead${restoredIds.length === 1 ? "" : "s"} deleted.`,
        {
          type: "info",
          actionLabel: "Undo",
          onAction: () => restoreDeletedLeads(restoredIds),
          durationMs: 9000,
        },
      );
    } catch (error) {
      setSavedLeads(previousSavedLeads);
      setSelectedSavedLeadIds(previousSelectedIds);
      const errMsg = sanitizeUiError(error, "Selected leads could not be deleted.");
      setPaymentError(errMsg);
      showToast(`${errMsg} Deletion reverted.`, { type: "error" });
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
        dedupeRequest(
          `ws:${user.uid}:analytics`,
          () => fetchWithTimeout("/api/analytics", { headers, cache: "no-store" }, 10_000).then((res) => readApiJson<{ analytics?: OutreachAnalyticsResult }>(res)),
          { ttlMs: 1500 },
        ),
        dedupeRequest(
          `ws:${user.uid}:alerts`,
          () => fetchWithTimeout("/api/alerts", { headers, cache: "no-store" }, 10_000).then((res) => readApiJson<{ alerts?: WorkspaceAlertItem[] }>(res)),
          { ttlMs: 1500 },
        ),
      ]);
      if (anRes.status === "fulfilled" && anRes.value.ok && anRes.value.data.analytics) {
        setOverviewAnalytics(anRes.value.data.analytics);
      }
      if (alRes.status === "fulfilled" && alRes.value.ok && Array.isArray(alRes.value.data.alerts)) {
        setWorkspaceAlerts(alRes.value.data.alerts);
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
    expectedVersion?: number;
  }): Promise<boolean> => {
    const user = auth.currentUser;
    if (!user || crmSaving) return false;
    const previousSavedLeads = savedLeads;
    const previousModalLead = crmModalLead;
    // Optimistic UI update (non-payment CRM edit), automatically rolled back if server refuses.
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

    if (isBrowserOffline()) {
      const nextQ = enqueueOfflineMutation(user.uid, {
        leadId: payload.leadId,
        payload,
      });
      setOfflinePendingCount(nextQ.length);
      closeCrmModal(true);
      showToast("Saved offline — will sync automatically when reconnected.", { type: "info" });
      return true;
    }

    setCrmSaving(true);
    setCrmConflict(null);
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
      const parsed = await readApiJson<{
        updatedCount?: number;
        version?: number;
        versionHistory?: Lead["versionHistory"];
        code?: string;
        conflict?: CrmConflictState["currentRecord"];
        error?: string;
      }>(response);
      if (response.status === 409 && parsed.data.code === "VERSION_CONFLICT" && parsed.data.conflict) {
        // Restore list view without losing the user's open modal inputs and present both versions
        setSavedLeads(previousSavedLeads);
        setCrmConflict({
          error: parsed.data.error || "Another teammate saved newer changes.",
          currentRecord: parsed.data.conflict,
        });
        return false;
      }
      if (!parsed.ok) {
        throw new Error(parsed.data.error || "Lead CRM details could not be updated.");
      }
      markLocalWrite(user.uid, "leads");
      setSavedLeads((current) =>
        current.map((item) =>
          item?.id === payload.leadId
            ? {
                ...item,
                ...(parsed.data.version !== undefined ? { version: parsed.data.version } : {}),
                ...(parsed.data.versionHistory ? { versionHistory: parsed.data.versionHistory } : {}),
              }
            : item,
        ),
      );
      closeCrmModal(true);
      showToast("Lead CRM details saved.", { type: "success" });
      scheduleIdleTask(() => void refreshAnalyticsAndAlerts(token));
      return true;
    } catch (error) {
      if (isBrowserOffline()) {
        const nextQ = enqueueOfflineMutation(user.uid, {
          leadId: payload.leadId,
          payload,
        });
        setOfflinePendingCount(nextQ.length);
        closeCrmModal(true);
        showToast("Connection lost — saved locally and queued for reconnect sync.", { type: "info" });
        return true;
      }
      setSavedLeads(previousSavedLeads);
      setCrmModalLead(previousModalLead);
      const message = sanitizeUiError(error, "Lead CRM details could not be saved.");
      setPaymentError(message);
      showToast(`${message} Changes reverted.`, { type: "error" });
      return false;
    } finally {
      setCrmSaving(false);
    }
  };

  const quickUpdateLeadsCrm = async (
    leadIds: string[],
    fields: { crmStage?: CrmStageId; lastCallOutcome?: CallOutcomeId; logCall?: boolean; markReplyRead?: boolean },
    successText: string,
    skipUndo = false,
  ) => {
    const user = auth.currentUser;
    if (!user || !leadIds.length) return;
    const previousSavedLeads = savedLeads;
    const prevLeadStages = fields.crmStage
      ? savedLeads
          .filter((item) => item?.id && leadIds.includes(item.id))
          .map((item) => ({
            id: item.id,
            stage: (item.crmStage || "new") as CrmStageId,
          }))
      : [];
    const idSet = new Set(leadIds);
    // Optimistic UI update with automatic rollback on server rejection.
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
      if (!skipUndo && fields.crmStage && prevLeadStages.length === 1) {
        const prev = prevLeadStages[0];
        showToast(successText, {
          type: "success",
          actionLabel: "Undo",
          onAction: () =>
            quickUpdateLeadsCrm(
              [prev.id],
              { crmStage: prev.stage },
              `Stage reverted to ${stageLabel(prev.stage)}.`,
              true,
            ),
        });
      } else {
        showToast(successText, { type: "success" });
      }
      void refreshAnalyticsAndAlerts(token);
    } catch (error) {
      setSavedLeads(previousSavedLeads);
      const message = sanitizeUiError(error, "CRM update failed.");
      setPaymentError(message);
      showToast(`${message} Reverted.`, { type: "error" });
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

  const resendTeamInvite = async (id: string) => {
    const user = auth.currentUser;
    if (!user) return;
    setTeamLoading(true);
    try {
      const token = await user.getIdToken();
      const response = await fetchWithTimeout("/api/team", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ action: "resend", inviteId: id }),
      }, 12_000);
      const parsed = await readApiJson<{ members?: TeamMemberView[]; message?: string }>(response);
      if (!parsed.ok) {
        throw new Error(parsed.data.error || "Could not resend team invite.");
      }
      if (Array.isArray(parsed.data.members)) setTeamMembers(parsed.data.members);
      showToast(parsed.data.message || "Invitation resent.");
    } catch (error) {
      setProfileError(sanitizeUiError(error, "Could not resend team invite."));
    } finally {
      setTeamLoading(false);
    }
  };

  const respondToPendingInvite = async (inviteId: string, decision: "accept" | "decline") => {
    const user = auth.currentUser;
    if (!user || inviteActionBusy) return;
    setInviteActionBusy(decision);
    setInviteActionError("");
    try {
      const token = await user.getIdToken();
      const response = await fetchWithTimeout("/api/team/invite", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ inviteId, decision }),
      }, 12_000);
      const parsed = await readApiJson<{
        workspace?: InitialWorkspaceState;
        pendingInvites?: PendingTeamInviteView[];
        message?: string;
      }>(response);
      if (!parsed.ok) {
        throw new Error(parsed.data.error || "Could not process invitation response.");
      }
      if (parsed.data.workspace) {
        setWorkspaceContext(parsed.data.workspace);
        workspaceContextRef.current = parsed.data.workspace;
        setWorkspaceResolved(true);
      }
      setPendingInvites(Array.isArray(parsed.data.pendingInvites) ? parsed.data.pendingInvites : []);
      invalidateDedupedRequests();
      if (decision === "accept" && parsed.data.workspace) {
        const clamped = clampTabForWorkspace(activeNav, parsed.data.workspace, "Saved leads");
        setActiveNav(clamped.tab);
        window.localStorage.setItem("leadglut-active-nav", clamped.tab);
        const clampedSettings = clampSettingsTabForWorkspace(settingsTab, parsed.data.workspace);
        if (clampedSettings !== settingsTab) setSettingsTab(clampedSettings);
        void refreshWorkspaceLeads(token, true);
      }
      showToast(parsed.data.message || (decision === "accept" ? "Joined team workspace." : "Invitation declined."));
    } catch (error) {
      setInviteActionError(sanitizeUiError(error, "Could not update team invitation."));
    } finally {
      setInviteActionBusy(null);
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
      invalidateDedupedRequests(`ws:${user.uid}:referral`);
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
    const pending = savedLeads.filter(
      (lead) =>
        !isLeadConnected(lead) &&
        lead.contactJobId &&
        (ACTIVE_CONTACT_STATUSES.has(lead.contactStatus || "") || lead.contactInProgress === true),
    );
    if (!pending.length) return;

    let active = true;
    let polling = false;
    let retryBlockedUntilMs = 0;
    const poll = async () => {
      if (polling || (typeof document !== "undefined" && document.hidden)) return;
      if (Date.now() < retryBlockedUntilMs) return;
      polling = true;
      try {
        const user = auth.currentUser;
        if (!user) throw new Error("Sign in again to check WhatsApp message status.");
        const token = await user.getIdToken();
        const jobIds = Array.from(
          new Set(
            pending
              .map((lead) => lead.contactJobId)
              .filter((id): id is string => Boolean(id)),
          ),
        ).slice(0, 40);
        if (!jobIds.length) return;

        const batchResponse = await fetchWithTimeout(
          `/api/whatsapp/send?jobIds=${encodeURIComponent(jobIds.join(","))}`,
          {
            headers: { Authorization: `Bearer ${token}` },
            cache: "no-store",
          },
          10_000,
        );
        if (batchResponse.status === 429) {
          const retryAfterSec = Math.max(5, Number(batchResponse.headers.get("Retry-After") || "15") || 15);
          retryBlockedUntilMs = Date.now() + retryAfterSec * 1000;
          return;
        }
        const batchParsed = await readApiJson<{
          jobs?: Array<{
            jobId?: string;
            leadId?: string;
            status?: string;
            finishedAt?: string | null;
            error?: string | null;
          }>;
        }>(batchResponse);
        if (!batchParsed.ok || !active) return;

        const jobsById = new Map(
          (batchParsed.data.jobs || [])
            .filter((item) => item?.jobId)
            .map((item) => [String(item.jobId), item]),
        );
        if (jobsById.size === 0 && jobIds.length > 0) {
          await refreshWorkspaceLeads(token);
          return;
        }

        const updatesByLeadId = new Map<string, Partial<Lead>>();
        let failedDecrement = 0;
        let firstError = "";

        for (const lead of pending) {
          if (!lead?.id || !lead.contactJobId) continue;
          const result = jobsById.get(lead.contactJobId);
          if (!result) continue;

          if (result.status === "complete") {
            updatesByLeadId.set(lead.id, {
              contactedAt: result.finishedAt ? new Date(result.finishedAt) : new Date(),
              contactStatus: "sent",
              contactInProgress: false,
            });
          } else if (result.status === "failed" || result.status === "uncertain") {
            updatesByLeadId.set(lead.id, {
              contactJobId: result.status === "failed" ? null : lead.contactJobId,
              contactStatus: result.status,
              contactInProgress: false,
            });
            if (result.status === "failed") {
              failedDecrement += 1;
            }
            if (!firstError) {
              firstError =
                result.error ||
                (result.status === "uncertain"
                  ? "WhatsApp delivery is uncertain. Check the conversation before retrying."
                  : "WhatsApp message could not be sent.");
            }
          } else if (
            result.status &&
            ACTIVE_CONTACT_STATUSES.has(result.status) &&
            result.status !== lead.contactStatus
          ) {
            updatesByLeadId.set(lead.id, {
              contactStatus: result.status,
              contactInProgress: true,
            });
          }
        }

        if (updatesByLeadId.size > 0 && active) {
          setSavedLeads((current) =>
            current.map((savedLead) => {
              const patch = savedLead?.id ? updatesByLeadId.get(savedLead.id) : undefined;
              return patch ? { ...savedLead, ...patch } : savedLead;
            }),
          );
        }
        if (failedDecrement > 0) {
          setAutoContactDailyCount((count) => Math.max(0, count - failedDecrement));
          autoContactDailyRef.current.count = Math.max(
            0,
            autoContactDailyRef.current.count - failedDecrement,
          );
        }
        if (firstError && active) {
          setPaymentError(firstError);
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
    const onVisibilityChange = () => {
      if (active && !document.hidden) {
        void poll();
      }
    };
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibilityChange);
    }
    void poll();
    const timer = window.setInterval(() => void poll(), pending.length > 5 ? 6500 : 4000);
    return () => {
      active = false;
      window.clearInterval(timer);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }
    };
  }, [savedLeads]);

  useEffect(() => {
    const pendingSms = savedLeads.filter(
      (lead) =>
        lead?.id &&
        lead.smsJobId &&
        (ACTIVE_CONTACT_STATUSES.has(lead.smsStatus || "") || Boolean(lead.smsInProgress)),
    );
    if (!pendingSms.length) return;
    let active = true;
    let polling = false;
    let retryBlockedUntilMs = 0;
    const poll = async () => {
      const user = auth.currentUser;
      if (!user || polling || !active || (typeof document !== "undefined" && document.hidden)) return;
      if (Date.now() < retryBlockedUntilMs) return;
      polling = true;
      let refreshSummary = false;
      try {
        const token = await user.getIdToken();
        const jobIds = Array.from(
          new Set(
            pendingSms
              .map((lead) => lead.smsJobId)
              .filter((id): id is string => Boolean(id)),
          ),
        ).slice(0, 40);
        if (!jobIds.length) return;

        const batchResponse = await fetchWithTimeout(
          `/api/sms/send?jobIds=${encodeURIComponent(jobIds.join(","))}`,
          {
            headers: { Authorization: `Bearer ${token}` },
            cache: "no-store",
          },
          10_000,
        );
        if (batchResponse.status === 429) {
          const retryAfterSec = Math.max(5, Number(batchResponse.headers.get("Retry-After") || "15") || 15);
          retryBlockedUntilMs = Date.now() + retryAfterSec * 1000;
          return;
        }
        const batchParsed = await readApiJson<{
          jobs?: Array<{
            jobId?: string;
            leadId?: string;
            status?: string;
            error?: string | null;
            finishedAt?: string | null;
          }>;
        }>(batchResponse);
        if (!batchParsed.ok || !active) return;

        const jobsById = new Map(
          (batchParsed.data.jobs || [])
            .filter((item) => item?.jobId)
            .map((item) => [String(item.jobId), item]),
        );
        const updatesByLeadId = new Map<string, Partial<Lead>>();
        const completedToasts: string[] = [];
        let firstError = "";

        for (const lead of pendingSms) {
          if (!lead?.id || !lead.smsJobId) continue;
          const result = jobsById.get(lead.smsJobId);
          if (!result) continue;

          if (result.status === "complete") {
            refreshSummary = true;
            updatesByLeadId.set(lead.id, {
              smsSentAt: result.finishedAt ? new Date(result.finishedAt) : new Date(),
              smsStatus: "sent",
              smsProvider: "google_messages",
              smsInProgress: false,
              smsError: null,
            });
            completedToasts.push(`SMS sent via Google Messages to ${lead.name}.`);
          } else if (result.status === "failed" || result.status === "uncertain") {
            refreshSummary = true;
            updatesByLeadId.set(lead.id, {
              smsStatus: result.status,
              smsInProgress: false,
              smsError: result.error || null,
            });
            if (!firstError && result.error) firstError = result.error;
          } else if (
            (result.status && result.status !== lead.smsStatus) ||
            (typeof result.error === "string" && result.error !== lead.smsError)
          ) {
            updatesByLeadId.set(lead.id, {
              smsStatus: result.status || lead.smsStatus,
              smsInProgress: true,
              smsError: result.error || null,
            });
          }
        }

        if (updatesByLeadId.size > 0 && active) {
          setSavedLeads((current) =>
            current.map((savedLead) => {
              const patch = savedLead?.id ? updatesByLeadId.get(savedLead.id) : undefined;
              return patch ? { ...savedLead, ...patch } : savedLead;
            }),
          );
          for (const msg of completedToasts.slice(0, 3)) {
            showToast(msg);
          }
          if (firstError) {
            setPaymentError(firstError);
          }
        }

        if (refreshSummary && active) {
          const parsedSum = await dedupeRequest(
            `ws:${user.uid}:sms-summary`,
            () =>
              fetchWithTimeout("/api/sms/send?summary=1", {
                headers: { Authorization: `Bearer ${token}` },
                cache: "no-store",
              }, 8000).then((res) => readApiJson<typeof googleMessagesQuota>(res)),
            { ttlMs: 1500, bypass: true },
          ).catch(() => null);
          if (parsedSum?.ok && parsedSum.data.dailyLimit !== undefined && active) {
            setGoogleMessagesQuota(parsedSum.data as typeof googleMessagesQuota);
          }
        }
      } finally {
        polling = false;
      }
    };
    const onVisibilityChange = () => {
      if (active && !document.hidden) {
        void poll();
      }
    };
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibilityChange);
    }
    void poll();
    const timer = window.setInterval(() => void poll(), pendingSms.length > 5 ? 7000 : 4500);
    return () => {
      active = false;
      window.clearInterval(timer);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }
    };
  }, [savedLeads]);

  useEffect(() => {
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
    let retryBlockedUntilMs = 0;
    const poll = async () => {
      if (polling || (typeof document !== "undefined" && document.hidden)) return;
      if (Date.now() < retryBlockedUntilMs) return;
      polling = true;
      try {
        const user = auth.currentUser;
        if (!user) return;
        const token = await user.getIdToken();
        const jobIds = Array.from(
          new Set(
            pendingFollows
              .map((lead) => lead.instagramJobId)
              .filter((id): id is string => Boolean(id)),
          ),
        ).slice(0, 40);
        if (!jobIds.length) return;

        const batchResponse = await fetchWithTimeout(
          `/api/instagram/follow?jobIds=${encodeURIComponent(jobIds.join(","))}`,
          {
            headers: { Authorization: `Bearer ${token}` },
            cache: "no-store",
          },
          10_000,
        );
        if (batchResponse.status === 429) {
          const retryAfterSec = Math.max(5, Number(batchResponse.headers.get("Retry-After") || "15") || 15);
          retryBlockedUntilMs = Date.now() + retryAfterSec * 1000;
          return;
        }
        const batchParsed = await readApiJson<{
          jobs?: Array<{
            jobId?: string;
            leadId?: string;
            status?: string;
            followState?: string | null;
            finishedAt?: string | null;
            error?: string | null;
          }>;
        }>(batchResponse);
        if (!batchParsed.ok || !active) return;

        const jobsById = new Map(
          (batchParsed.data.jobs || [])
            .filter((item) => item?.jobId)
            .map((item) => [String(item.jobId), item]),
        );

        let refreshSummary = false;
        const updatesByLeadId = new Map<string, Partial<Lead>>();
        const completedToasts: string[] = [];
        let firstError = "";

        for (const lead of pendingFollows) {
          if (!lead?.id || !lead.instagramJobId) continue;
          const result = jobsById.get(lead.instagramJobId);
          if (!result) continue;

          if (result.status === "complete") {
            refreshSummary = true;
            const finalStatus =
              result.followState === "requested" ? "requested" : "followed";
            updatesByLeadId.set(lead.id, {
              instagramFollowedAt: result.finishedAt
                ? new Date(result.finishedAt)
                : new Date(),
              instagramStatus: finalStatus,
              instagramInProgress: false,
              instagramError: null,
            });
            completedToasts.push(
              finalStatus === "requested"
                ? `Instagram follow requested for ${lead.name}.`
                : `Followed ${lead.name} on Instagram.`,
            );
          } else if (result.status === "failed") {
            refreshSummary = true;
            updatesByLeadId.set(lead.id, {
              instagramJobId: null,
              instagramStatus: "failed",
              instagramInProgress: false,
              instagramError: result.error || null,
            });
            if (result.error && !firstError) {
              firstError = result.error;
            }
          } else if (
            result.status &&
            ACTIVE_FOLLOW_STATUSES.has(result.status) &&
            result.status !== lead.instagramStatus
          ) {
            updatesByLeadId.set(lead.id, {
              instagramStatus: result.status,
              instagramInProgress: true,
            });
          }
        }

        if (updatesByLeadId.size > 0 && active) {
          setSavedLeads((current) =>
            current.map((savedLead) => {
              const patch = savedLead?.id ? updatesByLeadId.get(savedLead.id) : undefined;
              return patch ? { ...savedLead, ...patch } : savedLead;
            }),
          );
          for (const msg of completedToasts.slice(0, 3)) {
            showToast(msg);
          }
          if (firstError) {
            setPaymentError(firstError);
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
    const onVisibilityChange = () => {
      if (active && !document.hidden) {
        void poll();
      }
    };
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibilityChange);
    }
    void poll();
    const timer = window.setInterval(() => void poll(), pendingFollows.length > 5 ? 10000 : 7000);
    return () => {
      active = false;
      window.clearInterval(timer);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }
    };
  }, [savedLeads]);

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
    if (mode === "manual" && !featureFlags.discoveryManual) {
      const msg = "Manual lead search is temporarily paused by administrators.";
      setDiscoveryError(msg);
      showToast(msg, { type: "warning" });
      return;
    }
    if ((mode === "auto" || mode === "configured") && !featureFlags.discoveryAutoIndia) {
      const msg = "Auto-Find Pan-India discovery is temporarily paused by administrators.";
      setDiscoveryError(msg);
      showToast(msg, { type: "warning" });
      return;
    }
    if (
      mode === "manual" &&
      (!discoveryCategory.trim() || !discoveryCity.trim())
    ) {
      setFinderFieldErrors({
        category: !discoveryCategory.trim()
          ? "Enter a business category (e.g. Medical stores, Dental clinics)."
          : undefined,
        city: !discoveryCity.trim()
          ? "Enter a city or market (e.g. Lucknow, Pune, Delhi NCR)."
          : undefined,
      });
      setDiscoveryError("Please fill in both the business category and target city.");
      return;
    }
    setFinderFieldErrors({});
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
    if (!autoLeadSettings.enabled) return;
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
    autoLeadSettings.enabled,
    autoLeadSettings.dailyLimit,
    autoLeadDailyFound,
  ]);

  useEffect(() => {
    if (phonePopupLoginCooldown <= 0) return;
    const timer = window.setTimeout(() => {
      setPhonePopupLoginCooldown((seconds) => (seconds > 1 ? seconds - 1 : 0));
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [phonePopupLoginCooldown]);

  useEffect(() => {
    if (!walletReady) {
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
  }, [walletReady, phoneVerified]);

  const showToast = (
    message: string,
    options?: {
      type?: "success" | "error" | "warning" | "info";
      actionLabel?: string;
      onAction?: () => void | Promise<void>;
      durationMs?: number;
    },
  ) => {
    if (!message) return;
    pushAppToast({
      type: options?.type || "info",
      message,
      actionLabel: options?.actionLabel,
      onAction: options?.onAction,
      durationMs: options?.durationMs,
    });
  };

  const resetPhoneVerificationFlow = () => {
    setPhoneOtpSent(false);
    setPhoneOtpInput("");
    setPhoneVerificationExpiresAt("");
    setPhoneVerificationStatus("idle");
    setPhoneVerificationSecondsRemaining(0);
    setPhoneVerificationError("");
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
    setPhonePopupLoginChallengePhone("");
  };

  const loginFromPhonePopupWithEmail = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (phonePopupLoginLoading) return;
    setPhonePopupLoginLoading(true);
    setPhonePopupLoginError("");
    setPhonePopupLoginMessage("");
    const loginStartedAt = Date.now();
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
        await sendEmailVerificationOtp(await credential.user.getIdToken());
        setPhonePopupOpen(false);
        onSignedOut({
          openAuth: true,
          authMode: "verify",
          authMessage: `We sent a 6-digit verification code to ${credential.user.email ?? email}.`,
        });
        return;
      }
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
      await waitForAuthTimingFloor(loginStartedAt);
      const code =
        error instanceof Error && "code" in error ? String(error.code) : "";
      setPhonePopupLoginError(
        code && SIGN_IN_AUTH_MESSAGES[code]
          ? mapSignInAuthError(code)
          : sanitizeUiError(error, "Sign in failed. Please check your details."),
      );
    } finally {
      setPhonePopupLoginLoading(false);
    }
  };

  const loginFromPhonePopupWithPasskey = async () => {
    if (phonePopupLoginLoading) return;
    setPhonePopupLoginLoading(true);
    setPhonePopupLoginError("");
    setPhonePopupLoginMessage("");
    try {
      const customToken = await performPasskeySignIn();
      await signInWithCustomToken(auth, customToken);
      setPhonePopupOpen(false);
      showToast("Signed in with Passkey.");
    } catch (error) {
      setPhonePopupLoginError(sanitizeUiError(error, "Passkey sign-in failed."));
    } finally {
      setPhonePopupLoginLoading(false);
    }
  };

  const loginFromPhonePopupWithSocial = async (
    provider: AuthProvider,
    providerName: "Google" | "Facebook",
  ) => {
    if (phonePopupLoginLoading) return;
    setPhonePopupLoginLoading(true);
    setPhonePopupLoginError("");
    setPhonePopupLoginMessage("");
    try {
      // Launch popup synchronously inside click turn to avoid popup blocker traps.
      const credential = await signInWithSocialPopup(provider);
      if (isDisposableEmail(credential.user.email)) {
        await firebaseSignOut(auth);
        throw new Error("Disposable email addresses are not supported.");
      }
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
      const code =
        error instanceof Error && "code" in error ? String(error.code) : "";
      if (isPopupDismissedCode(code)) {
        setPhonePopupLoginError("");
        setPhonePopupLoginMessage(mapSocialAuthError(code, providerName));
      } else {
        setPhonePopupLoginMessage("");
        setPhonePopupLoginError(
          code
            ? mapSocialAuthError(
                code,
                providerName,
                sanitizeUiError(error, `${providerName} sign-in failed. Please try again.`),
              )
            : sanitizeUiError(error, `${providerName} sign-in failed. Please try again.`),
        );
      }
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
      const response = await fetchWithTimeout("/api/auth/phone/login/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phoneNumber: targetPhoneE164 }),
      }, 12_000);
      const parsed = await readApiJson<{ ok?: boolean; error?: string; retryAfterSec?: number }>(response);
      if (!parsed.ok) {
        const retrySec = Number(parsed.data.retryAfterSec || 0);
        if (response.status === 429 && retrySec > 0) {
          setPhonePopupLoginCooldown(retrySec);
        }
        throw new Error(parsed.data.error || "Could not send login OTP.");
      }
      setPhonePopupLoginOtp("");
      setPhonePopupLoginOtpSent(true);
      setPhonePopupLoginOtpSentTo(targetPhoneE164);
      setPhonePopupLoginChallengePhone(targetPhoneE164);
      setPhonePopupLoginCooldown(60);
      setPhonePopupLoginMessage(
        `If a LeadGlut account is linked to this number, a 6-digit OTP will arrive by SMS at ${formatPhoneForDisplay(targetPhoneE164)}.`,
      );
    } catch (error) {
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
      if (!phonePopupLoginChallengePhone) throw new Error("Request a login OTP first.");
      const otpCode = normalizeOtpCode(phonePopupLoginOtp);
      if (!isValidOtpCode(otpCode)) {
        throw new Error("Enter the 6-digit verification code.");
      }
      const response = await fetchWithTimeout("/api/auth/phone/login/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          phoneNumber: phonePopupLoginChallengePhone,
          code: otpCode,
        }),
      }, 12_000);
      const parsed = await readApiJson<{ customToken?: string; error?: string }>(response);
      if (!parsed.ok || !parsed.data.customToken) {
        throw new Error(parsed.data.error || "Mobile login OTP verification failed.");
      }
      const credential = await signInWithCustomToken(auth, parsed.data.customToken);
      if (!canonicalEmail(credential.user.email)) {
        await firebaseSignOut(auth);
        throw new Error("Sign in with Email, Google, or Facebook before using mobile OTP login.");
      }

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
      setPhonePopupLoginChallengePhone("");
      setPhonePopupOpen(false);
      showToast("Signed in with your verified mobile number.");
    } catch (error) {
      setPhonePopupLoginError(
        sanitizeUiError(error, "Mobile login OTP verification failed."),
      );
    } finally {
      setPhonePopupLoginLoading(false);
    }
  };

  const sendPhoneVerificationOtp = async (event?: FormEvent<HTMLFormElement>) => {
    event?.preventDefault();
    if (phoneVerificationLoading || phoneOtpCooldown > 0) return;
    setPhoneVerificationLoading(true);
    setPhoneVerificationError("");
    try {
      const user = auth.currentUser;
      if (!user) throw new Error("Please sign in again before verifying your phone.");
      const normalizedPhone = normalizePhoneToE164(phoneInput);
      if (!normalizedPhone) throw new Error("Enter a valid 10-digit Indian mobile number.");
      setPhoneInput(formatPhoneForDisplay(normalizedPhone));

      const requestStart = (token: string) =>
        fetchWithTimeout("/api/verify/phone/otp/send", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ phoneNumber: normalizedPhone }),
        }, 12_000);
      let response = await requestStart(await user.getIdToken());
      if (response.status === 401) {
        if (auth.currentUser?.uid !== user.uid) {
          throw new Error("Please sign in again before verifying your phone.");
        }
        response = await requestStart(await user.getIdToken(true));
      }
      const parsed = await readApiJson<{
        ok?: boolean;
        cooldownSeconds?: number;
        expiresInSeconds?: number;
        alreadyVerified?: boolean;
        status?: string;
        code?: string;
        retryAfterSec?: number;
        error?: string;
      }>(response);
      const result = parsed.data;
      if (!parsed.ok) {
        if (result.status === "duplicate_phone") {
          setPhoneVerificationStatus("duplicate_phone");
        }
        const retrySec = Number(result.retryAfterSec || 0);
        if (response.status === 429 && retrySec > 0) {
          setPhoneOtpCooldown(retrySec);
        }
        throw new Error(result.error || "Verification OTP could not be sent.");
      }
      if (result.alreadyVerified) {
        setPhoneVerified(true);
        setPhoneE164(normalizedPhone);
        setPhoneInput(normalizedPhone);
        setPhonePopupOpen(false);
        notifyStableToast("This phone number is already verified.");
        return;
      }

      const cooldownSec = Math.max(1, Number(result.cooldownSeconds || 60));
      const expiresSec = Math.max(60, Number(result.expiresInSeconds || 600));
      setPhoneOtpSent(true);
      setPhoneOtpInput("");
      setPhoneOtpCooldown(cooldownSec);
      setPhoneVerificationExpiresAt(new Date(Date.now() + expiresSec * 1000).toISOString());
      setPhoneVerificationSecondsRemaining(expiresSec);
      setPhoneVerificationStatus("pending");
      setPhoneVerificationError("");
      notifyStableToast(`6-digit OTP sent to ${formatPhoneForDisplay(normalizedPhone)}.`, { type: "info" });
    } catch (error) {
      setPhoneVerificationError(sanitizeUiError(error, "Verification OTP could not be sent."));
    } finally {
      setPhoneVerificationLoading(false);
    }
  };

  const verifyPhoneOtpCodeSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (phoneVerificationLoading) return;
    setPhoneVerificationLoading(true);
    setPhoneVerificationError("");
    try {
      const user = auth.currentUser;
      if (!user) throw new Error("Please sign in again before verifying your phone.");
      const normalizedPhone = normalizePhoneToE164(phoneInput);
      if (!normalizedPhone) throw new Error("Enter a valid 10-digit Indian mobile number.");
      const cleanOtp = normalizeOtpCode(phoneOtpInput);
      if (!isValidOtpCode(cleanOtp)) {
        throw new Error("Enter the 6-digit OTP sent to your mobile number.");
      }

      const requestVerify = (token: string) =>
        fetchWithTimeout("/api/verify/phone/otp/verify", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ phoneNumber: normalizedPhone, code: cleanOtp }),
        }, 12_000);
      let response = await requestVerify(await user.getIdToken());
      if (response.status === 401) {
        if (auth.currentUser?.uid !== user.uid) {
          throw new Error("Please sign in again before verifying your phone.");
        }
        response = await requestVerify(await user.getIdToken(true));
      }
      const parsed = await readApiJson<{
        ok?: boolean;
        phoneVerified?: boolean;
        code?: string;
        retryAfterSec?: number;
        error?: string;
      }>(response);
      if (!parsed.ok || !parsed.data.phoneVerified) {
        const retrySec = Number(parsed.data.retryAfterSec || 0);
        if (response.status === 429 && retrySec > 0) {
          setPhoneOtpCooldown(retrySec);
        }
        if (parsed.data.code === "OTP_EXPIRED") setPhoneVerificationStatus("expired");
        if (parsed.data.code === "OTP_ALREADY_USED") setPhoneVerificationStatus("already_used");
        if (parsed.data.code === "DUPLICATE_PHONE") setPhoneVerificationStatus("duplicate_phone");
        throw new Error(parsed.data.error || "Could not verify mobile OTP.");
      }

      setPhoneVerified(true);
      setPhoneE164(normalizedPhone);
      setPhoneInput(normalizedPhone);
      setPhoneOtpSent(false);
      setPhoneOtpInput("");
      setPhoneVerificationStatus("verified");
      setPhoneVerificationError("");
      setPhonePopupOpen(false);
      notifyStableToast("Phone verified. Your first ₹100+ recharge qualifies for the ₹10 bonus.", { type: "success" });
    } catch (error) {
      setPhoneVerificationError(sanitizeUiError(error, "Could not verify mobile OTP."));
    } finally {
      setPhoneVerificationLoading(false);
    }
  };

  useEffect(() => {
    if (phoneOtpCooldown <= 0) return;
    const timer = window.setInterval(() => {
      setPhoneOtpCooldown((prev) => {
        if (prev <= 1) {
          setPhoneVerificationError((err) =>
            /limit|wait/i.test(err) ? "" : err,
          );
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [phoneOtpCooldown]);

  useEffect(() => {
    if (!phoneVerificationExpiresAt || phoneVerificationStatus !== "pending") return;
    const updateCountdown = () => {
      const expiresAt = Date.parse(phoneVerificationExpiresAt);
      const remaining = Number.isFinite(expiresAt)
        ? Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000))
        : 0;
      setPhoneVerificationSecondsRemaining(remaining);
      if (remaining === 0) setPhoneVerificationStatus("expired");
    };
    updateCountdown();
    const timer = window.setInterval(updateCountdown, 1000);
    return () => window.clearInterval(timer);
  }, [phoneVerificationExpiresAt, phoneVerificationStatus]);

  const formatCountdownLabel = (seconds: number) => {
    if (seconds >= 60) {
      const mins = Math.floor(seconds / 60);
      const secs = (seconds % 60).toString().padStart(2, "0");
      return `${mins}:${secs}`;
    }
    return `${seconds}s`;
  };

  const renderPhoneVerificationFlow = (variant: "card" | "modal") => {
    const phoneStatusMessage =
      phoneVerificationStatus === "expired"
        ? "This OTP has expired. Click Resend OTP for a fresh code."
        : phoneVerificationStatus === "already_used"
          ? "This OTP has already been used. Request a new OTP to continue."
          : phoneVerificationStatus === "duplicate_phone"
            ? "This +91 number is already verified on another account or has already been used for a bonus."
            : "";
    const remainingMinutes = Math.floor(phoneVerificationSecondsRemaining / 60).toString().padStart(2, "0");
    const remainingSeconds = (phoneVerificationSecondsRemaining % 60).toString().padStart(2, "0");

    return (
      <div className={variant === "card" ? "phone-card-workspace" : "phone-popup-workspace"}>
        {!phoneOtpSent ? (
          <form
            className={variant === "card" ? "phone-number-form" : "phone-popup-form"}
            onSubmit={sendPhoneVerificationOtp}
          >
            <div className="phone-input-field">
              <span className="phone-prefix-chip" aria-hidden="true">
                {phoneInput.trim().startsWith("+") ? "IN" : "+91"}
              </span>
              <input
                autoFocus={variant === "modal"}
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
                  if (phoneVerificationStatus === "duplicate_phone") setPhoneVerificationStatus("idle");
                }}
              />
            </div>
            <button
              type="submit"
              className={variant === "card" ? "primary-button macos-control phone-send-button" : "primary-button full"}
              disabled={phoneVerificationLoading || phoneOtpCooldown > 0}
            >
              {phoneVerificationLoading
                ? "Sending OTP..."
                : phoneOtpCooldown > 0
                  ? `Wait ${formatCountdownLabel(phoneOtpCooldown)}`
                  : "Send OTP"}
              {!phoneVerificationLoading && phoneOtpCooldown <= 0 && (
                <>
                  {" "}
                  <span aria-hidden="true">→</span>
                </>
              )}
            </button>
          </form>
        ) : (
          <form
            className={variant === "card" ? "phone-otp-form phone-card-workspace" : "phone-popup-form"}
            onSubmit={verifyPhoneOtpCodeSubmit}
          >
            <p className="phone-otp-success" role="status">
              <span>6-digit OTP sent to {formatPhoneForDisplay(phoneInput)}</span>
              {phoneVerificationStatus === "pending" && (
                <span> · Expires in {remainingMinutes}:{remainingSeconds}</span>
              )}
            </p>
            <div className={variant === "card" ? "phone-number-form" : "phone-popup-form"}>
              <input
                autoFocus
                className="macos-input phone-otp-input"
                aria-label="6-digit SMS verification OTP"
                autoComplete="one-time-code"
                inputMode="numeric"
                maxLength={6}
                placeholder="Enter 6-digit OTP"
                required
                type="text"
                value={phoneOtpInput}
                onChange={(event) => {
                  setPhoneOtpInput(normalizeOtpCode(event.target.value));
                  if (phoneVerificationError) setPhoneVerificationError("");
                }}
              />
              <button
                type="submit"
                className={variant === "card" ? "primary-button macos-control phone-verify-button" : "primary-button full"}
                disabled={phoneVerificationLoading || !isValidOtpCode(phoneOtpInput)}
              >
                {phoneVerificationLoading ? "Verifying..." : "Verify OTP →"}
              </button>
            </div>
            {phoneStatusMessage && (
              <p
                className={phoneVerificationStatus === "duplicate_phone" ? "auth-error phone-card-error" : "phone-card-hint"}
                role={phoneVerificationStatus === "duplicate_phone" ? "alert" : "status"}
              >
                {phoneStatusMessage}
              </p>
            )}
            <div className="phone-otp-meta">
              <button
                type="button"
                className="phone-link-action"
                disabled={phoneVerificationLoading || phoneOtpCooldown > 0}
                onClick={() => void sendPhoneVerificationOtp()}
              >
                {phoneOtpCooldown > 0
                  ? `Resend OTP in ${formatCountdownLabel(phoneOtpCooldown)}`
                  : "Resend OTP"}
              </button>
              <span className="phone-meta-dot" aria-hidden="true">·</span>
              <button
                type="button"
                className="phone-link-action"
                disabled={phoneVerificationLoading}
                onClick={resetPhoneVerificationFlow}
              >
                Change number
              </button>
            </div>
          </form>
        )}
        {!phoneOtpSent && phoneStatusMessage && (
          <p className="auth-error phone-card-error" role="alert">
            {phoneStatusMessage}
          </p>
        )}
        {phoneVerificationError && (
          <p className="auth-error phone-card-error" role="alert">
            {phoneVerificationError}
          </p>
        )}
        {phoneOtpCooldown > 0 && (
          <p className="phone-card-hint" role="status">
            Rate limit active · next OTP request available in {formatCountdownLabel(phoneOtpCooldown)}.
          </p>
        )}
        {!phoneOtpSent && !phoneVerificationError && phoneOtpCooldown <= 0 && phoneVerificationStatus !== "duplicate_phone" && (
          <span className="phone-card-hint">
            SMS OTP expires in 10 minutes (max 5 attempts). One account per verified +91 number.
          </span>
        )}
      </div>
    );
  };

  const loadManualUpiRequests = useCallback(async (force = false) => {
    const user = auth.currentUser;
    if (!user) return;
    setManualUpiLoading(true);
    try {
      const token = await user.getIdToken();
      const outcome = await dedupeRequest(
        `ws:${user.uid}:manual-upi-requests`,
        () =>
          fetchWithTimeout(
            "/api/wallet/manual-upi/my-requests",
            { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" },
            10_000,
          ).then((res) =>
            readApiJson<{ requests?: ManualUpiRequestDto[]; paymentConfig?: ManualUpiConfigView }>(res),
          ),
        { ttlMs: 10_000, bypass: force },
      );
      if (outcome.ok) {
        if (Array.isArray(outcome.data.requests)) {
          setManualUpiRequests(outcome.data.requests);
        }
        if (outcome.data.paymentConfig && typeof outcome.data.paymentConfig === "object") {
          setPaymentConfig(outcome.data.paymentConfig);
        }
      }
    } catch {
      // Optional manual UPI list fetch
    } finally {
      setManualUpiLoading(false);
    }
  }, []);

  const canViewManualUpiWallet = getWorkspaceCapabilities(workspaceContext).canViewWallet;
  useEffect(() => {
    if (!workspaceResolved || !canViewManualUpiWallet) return;
    if (activeNav === "Wallet" || paymentConfig.enabled) {
      void loadManualUpiRequests(false);
    }
  }, [activeNav, workspaceResolved, canViewManualUpiWallet, paymentConfig.enabled, loadManualUpiRequests]);

  const startTopUp = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (paymentConfig.enabled) {
      setTopUpError("");
      setPaymentError("");
      setActiveNav("Wallet");
      return;
    }
    if (!Number.isInteger(topUpAmount) || topUpAmount < minRechargeInr || topUpAmount > 10000) {
      setTopUpError(`Enter a whole rupee amount between ₹${minRechargeInr.toLocaleString("en-IN")} and ₹10,000.`);
      setPaymentError(`Recharge must be between ₹${minRechargeInr.toLocaleString("en-IN")} and ₹10,000.`);
      return;
    }
    setTopUpError("");
    setPaymentLoading(true);
    setPaymentError("");
    try {
      const user = auth.currentUser;
      if (!user) throw new Error("Please sign in again before adding money.");
      const token = await user.getIdToken();

      if (paymentConfig.provider === "cashfree_test" || paymentConfig.provider === "cashfree_prod") {
        const orderResponse = await fetchWithTimeout("/api/cashfree/order", {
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
          paymentSessionId?: string;
          environment?: "sandbox" | "production";
          amount?: number;
          currency?: string;
          payableAmount?: number;
          error?: string;
        }>(orderResponse);
        const order = parsedOrder.data;
        if (!parsedOrder.ok || !order.orderId || !order.paymentSessionId) {
          throw new Error(order.error || "Could not start Cashfree checkout.");
        }
        if (!window.Cashfree) {
          throw new Error("Cashfree checkout SDK is still loading. Please try again.");
        }
        const cfMode =
          order.environment === "production" || paymentConfig.provider === "cashfree_prod"
            ? "production"
            : "sandbox";
        const cf = window.Cashfree({ mode: cfMode });
        const checkoutResult = await cf.checkout({
          paymentSessionId: order.paymentSessionId,
          redirectTarget: "_modal",
        });
        if (checkoutResult?.error) {
          throw new Error(checkoutResult.error.message || "Cashfree checkout was cancelled.");
        }
        const verification = await fetchWithTimeout("/api/cashfree/verify", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ orderId: order.orderId }),
        }, 15_000);
        const parsedVerify = await readApiJson<{
          balance?: number;
          firstRechargeBonusGranted?: boolean;
          error?: string;
        }>(verification);
        const result = parsedVerify.data;
        if (!parsedVerify.ok || result.balance === undefined) {
          setPaymentError(
            sanitizeUiError(result.error, "Cashfree payment verification failed."),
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
        return;
      }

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
        theme: { color: "#5b4cf5" },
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
    if (!couponCode.trim()) {
      setCouponError("Enter a coupon code to apply.");
      return;
    }
    setCouponError("");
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
        const redeemedMsg = result.message || "Coupon redeemed.";
        setCouponMessage(redeemedMsg);
        showToast(redeemedMsg, { type: "success" });
        return;
      }
      setCouponApplied(
        (result.discountPercent ?? 0) > 0 || (result.creditAmount ?? 0) > 0,
      );
      const appliedMsg = result.message || "Coupon applied.";
      setCouponMessage(appliedMsg);
      showToast(appliedMsg, { type: "success" });
    } catch (error) {
      const msg = sanitizeUiError(error, "Coupon could not be redeemed.");
      setCouponError(msg);
      setCouponMessage("");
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
  const normalizedSearch = debouncedLeadSearch.trim().toLowerCase();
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
      (leadLocation === "All locations" || lead.location === leadLocation) &&
      matchesPoolIntentFilter(lead, leadIntentFilter)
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
    const query = debouncedSavedSearch.trim().toLowerCase();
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
    if (savedLeadFilter === "whatsapp_sent") return isLeadConnected(lead) || isLeadSmsSent(lead) || isLeadEmailSent(lead);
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
    if (savedLeadFilter === "starred") {
      return Boolean(lead.isFavorite);
    }
    if (savedLeadFilter === "replied") {
      return Boolean(lead.whatsappReplied || lead.crmStage === "replied");
    }
    if (savedLeadFilter === "followup") {
      const due = isFollowUpDue(lead.followUpAt);
      return due === "overdue" || due === "today" || lead.crmStage === "followup";
    }
    if (savedLeadFilter === "won") {
      return lead.crmStage === "won";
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

  const workspaceCaps = getWorkspaceCapabilities(workspaceContext);
  const allowedNavTabs = getAllowedTabsForWorkspace(workspaceContext);
  const allowedSettingsTabs = getAllowedSettingsTabsForWorkspace(workspaceContext);
  const isTelecallerSeat = workspaceCaps.isTelecaller;
  const starredLeadCount = savedLeads.filter((lead) => Boolean(lead.isFavorite)).length;
  const repliedLeadCount = savedLeads.filter((lead) => Boolean(lead.whatsappReplied || lead.crmStage === "replied")).length;

  const toggleLeadFavorite = async (lead: Lead) => {
    const user = auth.currentUser;
    if (!user || !lead?.id) return;
    const nextFavorite = !Boolean(lead.isFavorite);
    const nextSeq = (favoriteSeqRef.current[lead.id] || 0) + 1;
    favoriteSeqRef.current[lead.id] = nextSeq;

    // Optimistic UI update immediately under finger; silently persists in background.
    setSavedLeads((current) =>
      current.map((item) =>
        item?.id === lead.id ? { ...item, isFavorite: nextFavorite } : item,
      ),
    );
    setFavoriteSyncingIds((current) =>
      current.includes(lead.id) ? current : [...current, lead.id],
    );

    try {
      const token = await user.getIdToken();
      const response = await fetchWithTimeout(
        "/api/leads",
        {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ leadId: lead.id, isFavorite: nextFavorite }),
        },
        10_000,
      );
      const parsed = await readApiJson<{ isFavorite?: boolean; error?: string }>(response);
      if (!parsed.ok) {
        throw new Error(parsed.data.error || "Could not update favorite status.");
      }
      markLocalWrite(user.uid, "leads");
    } catch {
      if (favoriteSeqRef.current[lead.id] === nextSeq) {
        setSavedLeads((current) =>
          current.map((item) =>
            item?.id === lead.id ? { ...item, isFavorite: !nextFavorite } : item,
          ),
        );
        showToast("Could not update favorite flag. Reverted.", { type: "error" });
      }
    } finally {
      if (favoriteSeqRef.current[lead.id] === nextSeq) {
        setFavoriteSyncingIds((current) => current.filter((id) => id !== lead.id));
      }
    }
  };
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
    (lead) => !lead.dndBlocked && isLeadWhatsAppBatchEligible(lead) && !contactingLeadIds.includes(lead.id),
  ).length;
  const selectedSmsEligibleCount = selectedSavedLeadObjects.filter(
    (lead) => !lead.dndBlocked && isLeadSmsBatchEligible(lead) && !sendingSmsLeadIds.includes(lead.id),
  ).length;
  const selectedEmailEligibleCount = selectedSavedLeadObjects.filter(
    (lead) => !lead.dndBlocked && isLeadEmailBatchEligible(lead) && !emailingLeadIds.includes(lead.id),
  ).length;

  const toggleLeadDnd = async (lead: Lead, block: boolean) => {
    const user = auth.currentUser;
    if (!user || !lead?.id) return;
    try {
      const token = await user.getIdToken();
      if (block) {
        const res = await fetchWithTimeout("/api/outreach/dnd", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ leadId: lead.id, reason: "manual_dnd" }),
        }, 10_000);
        if (!res.ok) throw new Error("Could not add lead to DND.");
        setSavedLeads((cur) =>
          cur.map((item) =>
            item?.id === lead.id
              ? { ...item, dndBlocked: true, dndReason: "manual_dnd", crmStage: "not_interested" }
              : item,
          ),
        );
        showToast(`${lead.name} added to DND opt-out list.`);
      } else {
        const rawDigits = String(lead.phone || "").replace(/\D/g, "");
        const key = rawDigits.length >= 7
          ? `phone:${rawDigits.length >= 10 ? rawDigits.slice(-10) : rawDigits}`
          : lead.email
            ? `email:${lead.email.trim().toLowerCase()}`
            : "";
        if (key) {
          await fetchWithTimeout("/api/outreach/dnd", {
            method: "DELETE",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({ contactKey: key, leadId: lead.id }),
          }, 10_000);
        }
        setSavedLeads((cur) =>
          cur.map((item) =>
            item?.id === lead.id ? { ...item, dndBlocked: false, dndReason: null } : item,
          ),
        );
        showToast(`${lead.name} removed from DND list.`);
      }
    } catch {
      setPaymentError("Could not update DND opt-out status.");
    }
  };

  const toggleChannelWarmup = async (channel: "whatsapp" | "sms", bypass: boolean) => {
    const user = auth.currentUser;
    if (!user) return;
    try {
      const token = await user.getIdToken();
      const res = await fetchWithTimeout("/api/outreach/queue", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ action: "set_warmup", channel, warmupBypass: bypass }),
      }, 10_000);
      const parsed = await readApiJson<{ message?: string }>(res);
      if (!res.ok) throw new Error(parsed.data.error || "Could not update warm-up pacing.");
      if (channel === "whatsapp") {
        setWaWarmupBypass(bypass);
      } else {
        setGoogleMessagesQuota((prev) => ({ ...prev, warmupBypass: bypass, warmupActive: !bypass && prev.warmupActive }));
      }
      showToast(parsed.data.message || "Warm-up setting updated.");
    } catch (error) {
      setPaymentError(sanitizeUiError(error, "Could not update warm-up setting."));
    }
  };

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

  const hasActiveSheetOverlay = Boolean(
    crmModalLead ||
      auditQuoteLead ||
      inboxModalLead ||
      queueModalOpen ||
      autoLeadModalOpen ||
      popup ||
      whatsappLead ||
      whatsappConnectOpen ||
      googleMessagesConnectOpen ||
      instagramConnectOpen ||
      (phonePopupOpen && !phoneVerified) ||
      signOutConfirmOpen ||
      commandPaletteOpen ||
      (workspaceResolved && pendingInvites.length > 0),
  );

  const workspaceTitle = businessName || userName || "Personal workspace";
  const workspaceInitials =
    workspaceTitle
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase() || "")
      .join("") || "LG";
  return (
    <>
      <ActionFeedback state={actionFeedback} />
      {paymentConfig.provider === "razorpay" && (
        <Script
          src="https://checkout.razorpay.com/v1/checkout.js"
          strategy="afterInteractive"
        />
      )}
      {(paymentConfig.provider === "cashfree_test" || paymentConfig.provider === "cashfree_prod") && (
        <Script
          src="https://sdk.cashfree.com/js/v3/cashfree.js"
          strategy="afterInteractive"
        />
      )}
      <StackRecedeStage active={hasActiveSheetOverlay}>
      <main id="main-content" tabIndex={-1} className="dashboard-page macos-window">
        <aside className="sidebar macos-sidebar">
          <div className="sidebar-brand-wrap">
            <SidebarLogo />
          </div>
          <nav className="side-nav" aria-label="Dashboard navigation">
              {!workspaceResolved ? (
                <>
                  <div className="nav-item macos-nav-item" aria-hidden="true">
                    <span className="skeleton-block skeleton-meta" style={{ width: 96, height: 14 }} />
                  </div>
                  <div className="nav-item macos-nav-item" aria-hidden="true">
                    <span className="skeleton-block skeleton-meta" style={{ width: 108, height: 14 }} />
                  </div>
                </>
              ) : (
                <>
                  {navItems
                    .filter(({ label }) => allowedNavTabs.includes(label))
                    .map(({ label, title, icon: Icon }) => (
                      <button
                        className={
                          activeNav === label
                            ? "nav-item macos-nav-item active"
                            : "nav-item macos-nav-item"
                        }
                        key={label}
                        onClick={() => changeSection(label)}
                      >
                        {activeNav === label && (
                          <motion.span
                            layoutId="workspace-sidebar-pill"
                            className="lg-sidebar-active-pill"
                            transition={prefersReducedMotion ? { duration: 0.12 } : FEEL_SPRING_SMALL}
                            aria-hidden="true"
                          />
                        )}
                        <span className="nav-icon">
                          <Icon size={17} strokeWidth={1.8} />
                        </span>
                        <span className="nav-item-label">{title}</span>
                        {label === "Wallet" && walletReady && (
                          <span className="nav-wallet-hint">₹{Math.round(balance).toLocaleString("en-IN")}</span>
                        )}
                      </button>
                    ))}
                  <button
                    className={
                      activeNav === "Settings"
                        ? "nav-item macos-nav-item active"
                        : "nav-item macos-nav-item"
                    }
                    onClick={() => changeSection("Settings")}
                  >
                    {activeNav === "Settings" && (
                      <motion.span
                        layoutId="workspace-sidebar-pill"
                        className="lg-sidebar-active-pill"
                        transition={prefersReducedMotion ? { duration: 0.12 } : FEEL_SPRING_SMALL}
                        aria-hidden="true"
                      />
                    )}
                    <span className="nav-icon">
                      <SettingsCog size={17} strokeWidth={1.8} />
                    </span>
                    <span className="nav-item-label">Settings</span>
                  </button>
                </>
              )}
            </nav>
            <div className="sidebar-bottom">
              {workspaceResolved && !isTelecallerSeat && (
                <div className="sidebar-upgrade-card">
                  <strong className="sidebar-upgrade-title">
                    <span className="sidebar-upgrade-icon" aria-hidden="true">
                      <Crown size={15} strokeWidth={2} />
                    </span>
                    <span>
                      {activeWorkspacePlan?.planId && activeWorkspacePlan.planId !== "payg"
                        ? activeWorkspacePlan.planId === "starter"
                          ? "Growth Plan"
                          : "Scale Plan"
                        : "Upgrade plan"}
                    </span>
                  </strong>
                  <p className="sidebar-upgrade-copy">
                    {activeNav === "Find leads"
                      ? "Unlock unlimited leads & bulk export."
                      : activeNav === "Saved leads"
                        ? "Unlock all features and take your productivity to the next level."
                        : activeNav === "Refer & Earn"
                          ? "Unlock premium leads & automation."
                          : activeNav === "Subscription"
                            ? "Unlock all features and take your agency to the next level."
                            : "Unlock all features and take your leads to the next level."}
                  </p>
                  <button
                    type="button"
                    className="primary-button sidebar-upgrade-cta macos-control"
                    onClick={() => {
                      changeSection(
                        activeWorkspacePlan?.planId && activeWorkspacePlan.planId !== "payg"
                          ? "Wallet"
                          : "Subscription",
                      );
                    }}
                  >
                    {activeWorkspacePlan?.planId && activeWorkspacePlan.planId !== "payg"
                      ? "Add balance"
                      : "Upgrade now"}
                  </button>
                </div>
              )}
            </div>
          </aside>
          <section className="dashboard-content macos-content">
            {workspaceResolved && (
              <nav className="mobile-dashboard-nav" aria-label="Mobile navigation">
                <div className="mobile-top-sticky-chrome">
                  <div className="mobile-nav-brand mobile-app-topbar">
                    <SidebarLogo />
                    <div className="mobile-app-actions">
                      {workspaceCaps.canViewWallet && walletReady && (
                        <button
                          type="button"
                          className="mobile-wallet-pill macos-control"
                          aria-label="Open Wallet"
                          onClick={() => changeSection("Wallet")}
                        >
                          <WalletIcon size={13} aria-hidden="true" />
                          <span>₹{Math.round(balance).toLocaleString("en-IN")}</span>
                        </button>
                      )}

                      {!workspaceCaps.isTelecaller && (
                        <button
                          type="button"
                          className={`mobile-icon-btn header-wa-icon-btn macos-control${whatsappConnected ? " is-connected" : ""}`}
                          aria-label={whatsappConnected ? "WhatsApp Connected" : "Connect WhatsApp Web"}
                          onClick={() => {
                            setMobileNotifOpen(false);
                            setMobileAccountOpen(false);
                            if (!whatsappConnected) connectWhatsApp();
                            else openSettingsIntegrations("whatsapp");
                          }}
                        >
                          <WhatsAppGlyph size={16} />
                          <span
                            className={`header-wa-dot ${whatsappConnected ? "is-online" : "is-offline"}`}
                            aria-hidden="true"
                          />
                        </button>
                      )}

                      {(() => {
                        const readSet = new Set(readAlertIds);
                        const unreadCount = workspaceAlerts.filter((a) => !readSet.has(a.id)).length;
                        return (
                          <div className="header-popover-wrap">
                            <button
                              type="button"
                              className="mobile-icon-btn macos-control"
                              aria-label="Workspace notifications"
                              aria-expanded={mobileNotifOpen}
                              onClick={(e) => {
                                const trigger = e.currentTarget;
                                setMobileAccountOpen(false);
                                setMobileNotifOpen((prev) => {
                                  setMobileNotifAnchor(!prev ? trigger : null);
                                  return !prev;
                                });
                              }}
                            >
                              <Bell size={16} strokeWidth={1.9} />
                              {unreadCount > 0 && <span className="header-notif-dot" aria-hidden="true" />}
                            </button>
                            <OriginMenuPopover
                              open={mobileNotifOpen}
                              anchorEl={mobileNotifAnchor}
                              ariaLabel="Mobile notifications"
                              onClose={() => {
                                setMobileNotifOpen(false);
                                setMobileNotifAnchor(null);
                              }}
                            >
                              <div className="header-popover-head">
                                <strong>Notifications ({unreadCount} unread)</strong>
                                {unreadCount > 0 && (
                                  <button
                                    type="button"
                                    className="text-button"
                                    onClick={() => {
                                      const next = saveReadAlertIds(
                                        auth.currentUser?.uid,
                                        [...readAlertIds, ...workspaceAlerts.map((a) => a.id)],
                                      );
                                      setReadAlertIds(next);
                                    }}
                                  >
                                    Mark all read
                                  </button>
                                )}
                              </div>
                              <div className="header-popover-list">
                                {workspaceAlerts.length === 0 ? (
                                  <p className="header-popover-empty">All caught up — no active alerts.</p>
                                ) : (
                                  workspaceAlerts.map((alert) => {
                                    const isRead = readSet.has(alert.id);
                                    return (
                                      <button
                                        key={`mob-${alert.id}`}
                                        type="button"
                                        role="menuitem"
                                        className={`header-popover-alert-item${isRead ? " is-read" : ""}`}
                                        onClick={() => {
                                          if (!isRead) {
                                            setReadAlertIds(saveReadAlertIds(auth.currentUser?.uid, [...readAlertIds, alert.id]));
                                          }
                                          setMobileNotifOpen(false);
                                          if (alert.actionTarget === "wallet") changeSection("Wallet");
                                          else if (alert.actionTarget === "integrations") openSettingsIntegrations();
                                          else if (alert.actionTarget === "saved_replied") {
                                            setSavedLeadFilter("replied");
                                            changeSection("Saved leads");
                                          } else if (alert.actionTarget === "saved_followup") {
                                            setSavedLeadFilter("followup");
                                            changeSection("Saved leads");
                                          }
                                        }}
                                      >
                                        <strong>{alert.title}</strong>
                                        <small>{alert.description}</small>
                                      </button>
                                    );
                                  })
                                )}
                              </div>
                            </OriginMenuPopover>
                          </div>
                        );
                      })()}

                      <div className="header-popover-wrap">
                        <button
                          type="button"
                          className="mobile-avatar-btn macos-control"
                          aria-label="Account and workspace options"
                          aria-expanded={mobileAccountOpen}
                          onClick={(e) => {
                            const trigger = e.currentTarget;
                            setMobileNotifOpen(false);
                            setMobileAccountOpen((prev) => {
                              setMobileAccountAnchor(!prev ? trigger : null);
                              return !prev;
                            });
                          }}
                        >
                          <span className="header-avatar-frame">
                            {profilePhotoUrl ? (
                              <img
                                className="profile-avatar-image"
                                src={profilePhotoUrl}
                                alt={`${workspaceTitle} picture`}
                                width={32}
                                height={32}
                                decoding="async"
                              />
                            ) : (
                              <span className="header-avatar-initials">{workspaceInitials}</span>
                            )}
                            <span className="header-online-dot" aria-hidden="true" />
                          </span>
                        </button>
                        <OriginMenuPopover
                          open={mobileAccountOpen}
                          anchorEl={mobileAccountAnchor}
                          ariaLabel="Mobile account menu"
                          onClose={() => {
                            setMobileAccountOpen(false);
                            setMobileAccountAnchor(null);
                          }}
                        >
                          <div className="header-popover-account-head">
                            <strong>{userName}</strong>
                            <small>{businessName || profileEmail || "Personal workspace"}</small>
                          </div>
                          {!phoneVerified && (
                            <button
                              type="button"
                              role="menuitem"
                              onClick={() => {
                                setMobileAccountOpen(false);
                                setPhonePopupTab("verify");
                                setPhonePopupOpen(true);
                              }}
                            >
                              <Smartphone size={14} /> Verify +91 Number (+₹10)
                            </button>
                          )}
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              setMobileAccountOpen(false);
                              openProfile();
                            }}
                          >
                            <SettingsCog size={14} /> Profile &amp; Theme Settings
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              setMobileAccountOpen(false);
                              changeSection("Refer & Earn");
                            }}
                          >
                            <Users size={14} /> Refer &amp; Earn
                          </button>
                          <div className="lead-menu-divider" role="separator" />
                          <button
                            type="button"
                            role="menuitem"
                            className="lead-menu-danger"
                            onClick={() => {
                              setMobileAccountOpen(false);
                              requestSignOut();
                            }}
                          >
                            <ArrowUpRight size={14} /> Sign out
                          </button>
                        </OriginMenuPopover>
                      </div>
                    </div>
                  </div>
                  <ExpandableSearchDock
                    className="is-mobile-dock"
                    query={dockQuickQuery}
                    onOpenStateChange={(open) => {
                      if (open) {
                        setOpenLeadMenuId(null);
                        setOpenLeadMenuAnchor(null);
                      }
                    }}
                    onQueryChange={(nextVal) => {
                      setDockQuickQuery(nextVal);
                      if (activeNav === "Saved leads") {
                        setSavedLeadSearch(nextVal);
                        setSavedPage(1);
                      }
                    }}
                    placeholder="Jump tab or filter saved leads…"
                    searchAriaLabel="Expand search across tabs and leads"
                    collapsedTabsAriaLabel="Restore navigation tabs"
                    quickItems={[
                      ...navItems
                        .filter(({ label }) => allowedNavTabs.includes(label))
                        .map(({ label, title }) => ({
                          id: `mob-q-${label}`,
                          label: `Go to ${title}`,
                          hint: "Tab",
                          onSelect: () => changeSection(label),
                        })),
                      {
                        id: "mob-q-Settings",
                        label: "Go to Settings",
                        hint: "Tab",
                        onSelect: () => changeSection("Settings"),
                      },
                      ...(dockQuickQuery.trim()
                        ? [
                            {
                              id: "mob-q-saved-filter",
                              label: `Filter Saved leads: "${dockQuickQuery.trim()}"`,
                              hint: "Saved leads",
                              onSelect: () => {
                                setSavedLeadSearch(dockQuickQuery.trim());
                                setSavedPage(1);
                                changeSection("Saved leads");
                              },
                            },
                          ]
                        : []),
                    ]}
                  >
                    <div className="mobile-app-subbar">
                      <span className="mobile-app-section-chip">
                        {navItems.find((n) => n.label === activeNav)?.title || activeNav}
                      </span>
                      {!phoneVerified && (
                        <button
                          type="button"
                          className="mobile-app-verify-chip"
                          onClick={() => {
                            setPhonePopupTab("verify");
                            setPhonePopupOpen(true);
                          }}
                        >
                          <Smartphone size={12} aria-hidden="true" />
                          <span>Verify +91</span>
                        </button>
                      )}
                    </div>
                  </ExpandableSearchDock>
                </div>
                <div className="mobile-bottom-dock-wrap">
                  <LiquidGlassPillBar
                    role="navigation"
                    ariaLabel="Workspace sections"
                    className="mobile-nav-scroll"
                    buttonClassName="mobile-nav-pill"
                    activeButtonClassName="active"
                    activeId={activeNav}
                    onSelect={(sectionId) => changeSection(sectionId)}
                    items={[
                      ...navItems
                        .filter(({ label }) => allowedNavTabs.includes(label))
                        .map(({ label, title, icon: Icon }) => ({
                          id: label,
                          label:
                            label === "Overview"
                              ? "Home"
                              : label === "Find leads"
                                ? "Find"
                                : label === "Saved leads"
                                  ? "Saved"
                                  : label === "Refer & Earn"
                                    ? "Refer"
                                    : label === "Subscription"
                                      ? "Plans"
                                      : title,
                          icon: <Icon size={17} strokeWidth={1.9} />,
                        })),
                      {
                        id: "Settings",
                        label: "Settings",
                        icon: <SettingsCog size={17} strokeWidth={1.9} />,
                      },
                    ]}
                  />
                </div>
              </nav>
            )}
            <div className="lg-header-progressive-shell">
              <ProgressiveBlurBackdrop direction="top" maxBlurPx={20} layers={5} />
              <GlassSurface
                as="header"
                blur={6}
                tint={0.96}
                edge={0.4}
                bend={0}
                borderRadius={0}
                className="dashboard-header macos-header lg-header-glass top-saas-bar"
              >
                <div className="dashboard-header-breadcrumb">
                  {!workspaceResolved ? (
                    <span
                      className="skeleton-block skeleton-kpi-value"
                      style={{ width: 140, height: 18, display: "inline-block" }}
                    />
                  ) : activeNav === "Find leads" ? (
                    <span className="saas-breadcrumb">
                      <span className="crumb-muted">Find Leads</span>
                      <span className="crumb-sep">/</span>
                      <strong>Search</strong>
                    </span>
                  ) : activeNav === "Refer & Earn" ? (
                    <span className="saas-breadcrumb">
                      <span className="crumb-muted">Workspace</span>
                      <span className="crumb-sep">/</span>
                      <strong>Refer &amp; Earn</strong>
                    </span>
                  ) : (
                    <span className="sr-only">{activeNav}</span>
                  )}
                </div>
                <div className="header-actions top-saas-actions">
                  <button
                    type="button"
                    className="macos-control header-util-btn header-search-cmd-btn has-tooltip"
                    aria-label="Open command menu (Cmd+K or Ctrl+K)"
                    data-tooltip="Quick actions (⌘K / Ctrl+K)"
                    onClick={() => setCommandPaletteOpen(true)}
                  >
                    <SearchIcon size={14} aria-hidden="true" />
                    <span className="sr-only">Search…</span>
                    <span className="header-search-placeholder">
                      {activeNav === "Overview"
                        ? "Search leads, contacts, campaigns..."
                        : activeNav === "Find leads"
                          ? "Search leads, keywords, or cities..."
                          : activeNav === "Saved leads"
                            ? "Search leads, businesses..."
                            : activeNav === "Refer & Earn"
                              ? "Search leads, links..."
                              : activeNav === "Subscription"
                                ? "Search leads, queries..."
                                : "Search..."}
                    </span>
                    <kbd className="header-search-kbd">⌘K</kbd>
                  </button>

                  {!workspaceCaps.isTelecaller && (
                    <button
                      type="button"
                      className={`icon-button macos-control header-util-btn header-clean-icon-btn header-wa-icon-btn has-tooltip${whatsappConnected ? " is-connected" : ""}`}
                      aria-label={whatsappConnected ? "WhatsApp Connected" : "Connect WhatsApp Web"}
                      data-tooltip={
                        whatsappConnected
                          ? "WhatsApp Connected — Manage"
                          : !whatsappStatusReady
                            ? "Checking WhatsApp…"
                            : "Connect WhatsApp Web"
                      }
                      onClick={() => {
                        setHeaderNotifOpen(false);
                        setHeaderHelpOpen(false);
                        setHeaderAccountOpen(false);
                        if (!whatsappConnected) connectWhatsApp();
                        else openSettingsIntegrations("whatsapp");
                      }}
                    >
                      <WhatsAppGlyph size={17} />
                      <span
                        className={`header-wa-dot ${whatsappConnected ? "is-online" : "is-offline"}`}
                        aria-hidden="true"
                      />
                    </button>
                  )}

                  {(() => {
                    const readSet = new Set(readAlertIds);
                    const unreadCount = workspaceAlerts.filter((a) => !readSet.has(a.id)).length;
                    return (
                      <div className="header-popover-wrap">
                        <button
                          type="button"
                          className="icon-button macos-control header-util-btn header-clean-icon-btn has-tooltip"
                          aria-label="Workspace notifications"
                          aria-expanded={headerNotifOpen}
                          data-tooltip={unreadCount > 0 ? `${unreadCount} unread alert${unreadCount === 1 ? "" : "s"}` : "Notifications"}
                          onClick={(e) => {
                            const trigger = e.currentTarget;
                            setHeaderHelpOpen(false);
                            setHeaderAccountOpen(false);
                            setHeaderNotifOpen((prev) => {
                              setHeaderNotifAnchor(!prev ? trigger : null);
                              return !prev;
                            });
                          }}
                        >
                          <Bell size={17} strokeWidth={1.8} />
                          {unreadCount > 0 && <span className="header-notif-dot" aria-hidden="true" />}
                        </button>
                        <OriginMenuPopover
                          open={headerNotifOpen}
                          anchorEl={headerNotifAnchor}
                          ariaLabel="Workspace notifications"
                          onClose={() => {
                            setHeaderNotifOpen(false);
                            setHeaderNotifAnchor(null);
                          }}
                        >
                          <div className="header-popover-head">
                            <strong>Notifications ({unreadCount} unread)</strong>
                            <div style={{ display: "flex", gap: 6 }}>
                              {unreadCount > 0 && (
                                <button
                                  type="button"
                                  className="text-button"
                                  onClick={() => {
                                    const next = saveReadAlertIds(
                                      auth.currentUser?.uid,
                                      [...readAlertIds, ...workspaceAlerts.map((a) => a.id)],
                                    );
                                    setReadAlertIds(next);
                                  }}
                                >
                                  Mark all read
                                </button>
                              )}
                              <button
                                type="button"
                                className="text-button"
                                onClick={() => {
                                  setHeaderNotifOpen(false);
                                  void enablePushNotifications();
                                }}
                              >
                                Push ON
                              </button>
                            </div>
                          </div>
                          {workspaceAlerts.length === 0 ? (
                            <p className="header-popover-empty">All caught up — no active alerts.</p>
                          ) : (
                            workspaceAlerts.map((alert) => (
                              <button
                                key={alert.id}
                                type="button"
                                role="menuitem"
                                className="header-popover-alert-item"
                                onClick={() => {
                                  const next = saveReadAlertIds(auth.currentUser?.uid, [...readAlertIds, alert.id]);
                                  setReadAlertIds(next);
                                  setHeaderNotifOpen(false);
                                  if (alert.actionTarget === "wallet") changeSection("Wallet");
                                  else if (alert.actionTarget === "integrations") openSettingsIntegrations();
                                  else if (alert.actionTarget === "saved_replied") {
                                    setSavedLeadFilter("replied");
                                    changeSection("Saved leads");
                                  } else if (alert.actionTarget === "saved_followup") {
                                    setSavedLeadFilter("followup");
                                    changeSection("Saved leads");
                                  }
                                }}
                              >
                                <strong>{alert.title}</strong>
                                <small>{alert.description}</small>
                              </button>
                            ))
                          )}
                        </OriginMenuPopover>
                      </div>
                    );
                  })()}

                  <div className="header-popover-wrap">
                    <button
                      type="button"
                      className="icon-button macos-control header-util-btn header-clean-icon-btn has-tooltip"
                      aria-label="Channel status, queue, and help"
                      aria-expanded={headerHelpOpen}
                      data-tooltip="Channels & Support"
                      onClick={(e) => {
                        const trigger = e.currentTarget;
                        setHeaderNotifOpen(false);
                        setHeaderAccountOpen(false);
                        setHeaderHelpOpen((prev) => {
                          setHeaderHelpAnchor(!prev ? trigger : null);
                          return !prev;
                        });
                      }}
                    >
                      <HelpCircle size={17} strokeWidth={1.8} />
                      {whatsappConnected && <span className="header-wa-dot" aria-hidden="true" />}
                    </button>
                    <OriginMenuPopover
                      open={headerHelpOpen}
                      anchorEl={headerHelpAnchor}
                      ariaLabel="Channels and support menu"
                      onClose={() => {
                        setHeaderHelpOpen(false);
                        setHeaderHelpAnchor(null);
                      }}
                    >
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setHeaderHelpOpen(false);
                          if (!whatsappConnected) connectWhatsApp();
                          else openSettingsIntegrations("whatsapp");
                        }}
                      >
                        <WhatsAppGlyph size={14} />{" "}
                        {whatsappConnected ? "WhatsApp Connected" : !whatsappStatusReady ? "Checking WhatsApp…" : "Connect WhatsApp Web"}
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setHeaderHelpOpen(false);
                          if (!instagramIntegration.connected) connectInstagram();
                          else openSettingsIntegrations("instagram");
                        }}
                      >
                        <InstagramGlyph size={14} />{" "}
                        {instagramIntegration.connected ? `Instagram (${instagramIntegration.displayHandle})` : "Connect Instagram"}
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setHeaderHelpOpen(false);
                          setQueueModalOpen(true);
                          void refreshQueueSummary();
                        }}
                      >
                        <Activity size={14} />{" "}
                        {queueSummary?.totalQueued ? `Outreach Queue (${queueSummary.totalQueued})` : "Outreach Queue Monitor"}
                      </button>
                      {workspaceCaps.canManageAutomation && (
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setHeaderHelpOpen(false);
                            setAutoLeadModalOpen(true);
                          }}
                        >
                          <Sparkles size={14} />{" "}
                          {autoLeadSettings.enabled ? "Auto Lead Finder (ON)" : "Auto Lead Finder Settings"}
                        </button>
                      )}
                      <div className="lead-menu-divider" role="separator" />
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setHeaderHelpOpen(false);
                          openHelp();
                        }}
                      >
                        <ContactGlyph size={14} /> Contact Support
                      </button>
                    </OriginMenuPopover>
                  </div>

                  <div className="header-popover-wrap">
                    <button
                      type="button"
                      className="avatar macos-control profile-avatar-button header-avatar-pill has-tooltip"
                      aria-label="Open account menu"
                      aria-expanded={headerAccountOpen}
                      data-tooltip={`${userName} · Account`}
                      onClick={(e) => {
                        const trigger = e.currentTarget;
                        setHeaderNotifOpen(false);
                        setHeaderHelpOpen(false);
                        setHeaderAccountOpen((prev) => {
                          setHeaderAccountAnchor(!prev ? trigger : null);
                          return !prev;
                        });
                      }}
                    >
                      <span className="header-avatar-frame">
                        {profilePhotoUrl ? (
                          <img
                            className="profile-avatar-image"
                            src={profilePhotoUrl}
                            alt={`${workspaceTitle} picture`}
                            width={36}
                            height={36}
                            decoding="async"
                          />
                        ) : (
                          <span className="header-avatar-initials">{workspaceInitials}</span>
                        )}
                        <span className="header-online-dot" aria-hidden="true" />
                      </span>
                      {activeNav === "Find leads" && (
                        <span className="header-avatar-name">{userName.split(" ")[0]}</span>
                      )}
                    </button>
                    <OriginMenuPopover
                      open={headerAccountOpen}
                      anchorEl={headerAccountAnchor}
                      ariaLabel="Account actions"
                      onClose={() => {
                        setHeaderAccountOpen(false);
                        setHeaderAccountAnchor(null);
                      }}
                    >
                      <div className="header-popover-account-head">
                        <strong>{userName}</strong>
                        <small>{businessName || profileEmail || "Personal workspace"}</small>
                      </div>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setHeaderAccountOpen(false);
                          openProfile();
                        }}
                      >
                        <SettingsCog size={14} /> Profile &amp; Settings
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setHeaderAccountOpen(false);
                          setSettingsTab("general");
                          changeSection("Settings");
                        }}
                      >
                        <ShieldCheck size={14} /> 2FA &amp; Security
                      </button>
                      <div className="lead-menu-divider" role="separator" />
                      <button
                        type="button"
                        role="menuitem"
                        className="lead-menu-danger"
                        onClick={() => {
                          setHeaderAccountOpen(false);
                          requestSignOut();
                        }}
                      >
                        <ArrowUpRight size={14} /> Sign out
                      </button>
                    </OriginMenuPopover>
                  </div>
                </div>
              </GlassSurface>
            </div>
            {(isOffline || offlinePendingCount > 0) && (
              <div className="offline-sync-banner" role="status" aria-live="polite">
                <strong>
                  {isOffline ? "You are offline." : "Syncing queued edits…"}
                </strong>{" "}
                <span>
                  {isOffline
                    ? "CRM changes are saved locally on this device and will sync automatically when you reconnect (server version conflicts pause for review)."
                    : `${offlinePendingCount} offline update${offlinePendingCount === 1 ? "" : "s"} waiting to sync.`}
                </span>
              </div>
            )}
            {!workspaceResolved && (
              <section
                className={`page-panel macos-card workspace-resolving-gate${showWorkspaceSkeleton ? " is-visible" : " is-delayed"}`}
                role="status"
                aria-live="polite"
                aria-label="Resolving workspace permissions"
              >
                {showWorkspaceSkeleton && (
                  <motion.div
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    transition={{ duration: SKELETON_CROSSFADE_S, ease: FEEL_EASE_CROSSFADE }}
                  >
                    <span className="panel-kicker">Workspace access</span>
                    <div className="skeleton-block skeleton-kpi-value" style={{ width: "42%", height: 26, marginTop: 8 }} />
                    <div className="skeleton-block skeleton-meta" style={{ width: "68%", height: 14, marginTop: 12 }} />
                    <div className="stats-grid" style={{ marginTop: 18 }}>
                      <div className="stat-card macos-card">
                        <span className="skeleton-block skeleton-meta" style={{ width: "45%", height: 12 }} />
                        <span className="skeleton-block skeleton-kpi-value" style={{ width: "65%", height: 24, marginTop: 10 }} />
                      </div>
                      <div className="stat-card macos-card">
                        <span className="skeleton-block skeleton-meta" style={{ width: "45%", height: 12 }} />
                        <span className="skeleton-block skeleton-kpi-value" style={{ width: "65%", height: 24, marginTop: 10 }} />
                      </div>
                    </div>
                  </motion.div>
                )}
              </section>
            )}
            {workspaceResolved && (
              <div className="lg-tabs-viewport">
                <AnimatePresence mode="wait" initial={false} custom={sectionDirection}>
                  <motion.div
                    key={activeNav}
                    custom={sectionDirection}
                    className="lg-tab-pane"
                    variants={{
                      enter: (dir: number) =>
                        prefersReducedMotion
                          ? { opacity: 0 }
                          : { opacity: 0, x: (dir || 1) * 26 },
                      center: { opacity: 1, x: 0 },
                      exit: (dir: number) =>
                        prefersReducedMotion
                          ? { opacity: 0 }
                          : { opacity: 0, x: -(dir || 1) * 26 },
                    }}
                    initial="enter"
                    animate="center"
                    exit="exit"
                    transition={
                      prefersReducedMotion
                        ? { duration: 0.16, ease: FEEL_EASE_CROSSFADE }
                        : FEEL_SPRING_SMALL
                    }
                  >
            {activeNav === "Overview" && (
            <OverviewPage>
              <div className="dashboard-overview">
                <div className="page-canvas-head">
                  <h1>Overview</h1>
                  <p className="eyebrow dashboard-header-subtitle">
                    Welcome back, {userName.split(" ")[0]}!
                  </p>
                </div>
                {!onboardingDismissed && savedLeads.length === 0 && balance === 0 && (
                  <section className="onboarding-quickcard" aria-label="Getting started guide">
                    <div className="onboarding-quickcard-head">
                      <div>
                        <strong>Quick start — get your first outreach sent</strong>
                        <p style={{ margin: "2px 0 0", fontSize: 12.5, opacity: 0.78 }}>
                          Complete these 3 quick steps or skip anytime.
                        </p>
                      </div>
                      <button
                        type="button"
                        className="text-button macos-control"
                        onClick={() => {
                          setOnboardingDismissed(true);
                          try {
                            window.localStorage.setItem("leadglut-onboarding-skipped", "1");
                          } catch {
                            // Ignore storage failure
                          }
                        }}
                      >
                        Skip onboarding
                      </button>
                    </div>
                  </section>
                )}
                <div className="stats-grid stats-grid-4">
                  <article className="stat-card macos-card kpi-saas-card">
                    <span className="kpi-circle-badge is-indigo" aria-hidden="true">
                      <FileText size={16} strokeWidth={1.9} />
                    </span>
                    <span className="stat-label">Total Leads</span>
                    <strong>
                      {walletReady || savedLeads.length > 0 || availableLeads.length > 0 ? (
                        <RollingNumber value={savedLeads.length + availableLeads.length} />
                      ) : (
                        <span className="skeleton-block skeleton-kpi-value" aria-label="Loading total leads" />
                      )}
                    </strong>
                    <span className="stat-meta kpi-delta-row">
                      {!walletReady && savedLeads.length === 0 ? (
                        <span className="skeleton-block skeleton-meta" />
                      ) : (
                        <>
                          <span className="kpi-delta-pill is-up">↑ {availableLeads.length}</span>
                          <span>pool + saved</span>
                        </>
                      )}
                    </span>
                  </article>
                  <article className="stat-card macos-card kpi-saas-card">
                    <span className="kpi-circle-badge is-indigo" aria-hidden="true">
                      <BadgeCheck size={16} strokeWidth={1.9} />
                    </span>
                    <span className="stat-label">Qualified Leads</span>
                    <strong>
                      {walletReady || savedLeads.length > 0 ? (
                        <RollingNumber value={savedLeads.length} />
                      ) : (
                        <span className="skeleton-block skeleton-kpi-value" aria-label="Loading qualified leads" />
                      )}
                    </strong>
                    <span className="stat-meta kpi-delta-row">
                      {!walletReady && savedLeads.length === 0 ? (
                        <span className="skeleton-block skeleton-meta" />
                      ) : (
                        <>
                          <span className="kpi-delta-pill is-up">↑ {savedLeads.filter((l) => isLeadConnected(l) || isLeadSmsSent(l) || isLeadEmailSent(l)).length}</span>
                          <span>contacted</span>
                        </>
                      )}
                    </span>
                  </article>
                  {workspaceCaps.canViewWallet ? (
                    <article className="stat-card macos-card kpi-saas-card">
                      <span className="kpi-circle-badge is-indigo" aria-hidden="true">
                        <IndianRupee size={16} strokeWidth={1.9} />
                      </span>
                      <span className="stat-label">Wallet Balance</span>
                      <strong>
                        {walletReady ? (
                          <RollingNumber prefix="₹" value={balance} />
                        ) : (
                          <span className="skeleton-block skeleton-kpi-value" aria-label="Loading balance" />
                        )}
                      </strong>
                      <span className="stat-meta kpi-delta-row">
                        {!walletReady ? (
                          <span className="skeleton-block skeleton-meta" />
                        ) : (
                          <>
                            <span className="kpi-delta-pill is-up">↑ {walletHistory.length} txns</span>
                            <span>recent ledger</span>
                          </>
                        )}
                      </span>
                    </article>
                  ) : (
                    <article className="stat-card macos-card kpi-saas-card">
                      <span className="kpi-circle-badge is-indigo" aria-hidden="true">
                        <Calendar size={16} strokeWidth={1.9} />
                      </span>
                      <span className="stat-label">Follow-ups Due</span>
                      <strong>
                        <RollingNumber value={followupDueCount} />
                      </strong>
                      <span className="stat-meta kpi-delta-row">
                        <span>due today &amp; overdue</span>
                      </span>
                    </article>
                  )}
                  <article className="stat-card macos-card kpi-saas-card">
                    <span className="kpi-circle-badge is-indigo" aria-hidden="true">
                      <MessageSquare size={16} strokeWidth={1.9} />
                    </span>
                    <span className="stat-label">Reply Rate</span>
                    <strong>
                      {walletReady || savedLeads.length > 0 ? (
                        `${savedLeads.length > 0 ? Math.round((repliedLeadCount / savedLeads.length) * 1000) / 10 : 0}%`
                      ) : (
                        <span className="skeleton-block skeleton-kpi-value" aria-label="Loading reply rate" />
                      )}
                    </strong>
                    <span className="stat-meta kpi-delta-row">
                      {!walletReady && savedLeads.length === 0 ? (
                        <span className="skeleton-block skeleton-meta" />
                      ) : followupDueCount > 0 ? (
                        <>
                          <span className="kpi-delta-pill is-down">↓ {followupDueCount} due</span>
                          <span>follow-ups active</span>
                        </>
                      ) : (
                        <>
                          <span className="kpi-delta-pill is-up">↑ {repliedLeadCount}</span>
                          <span>replies logged</span>
                        </>
                      )}
                    </span>
                  </article>
                </div>
                <SectionErrorBoundary
                  sectionName="Overview Analytics"
                  onRetry={() => void refreshAnalyticsAndAlerts()}
                >
                  <OverviewAnalyticsSection
                    analytics={overviewAnalytics}
                    alerts={workspaceAlerts}
                    savedLeads={savedLeads}
                    walletHistory={walletHistory}
                    onOpenSavedLeads={() => changeSection("Saved leads")}
                    readAlertIds={readAlertIds}
                    onMarkAlertRead={(alertId) => {
                      const next = saveReadAlertIds(auth.currentUser?.uid, [...readAlertIds, alertId]);
                      setReadAlertIds(next);
                    }}
                    onMarkAllAlertsRead={() => {
                      const next = saveReadAlertIds(
                        auth.currentUser?.uid,
                        [...readAlertIds, ...workspaceAlerts.map((a) => a.id)],
                      );
                      setReadAlertIds(next);
                    }}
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
                      if (found) openCrmModal(found);
                      else changeSection("Saved leads");
                    }}
                  />
                </SectionErrorBoundary>
              </div>
            </OverviewPage>
            )}
            {workspaceResolved && workspaceCaps.canViewDiscoveryPool && activeNav === "Find leads" && (() => {
              const isDiscoveryActive = Boolean(
                discoveryJob && ["queued", "running", "retrying"].includes(discoveryJob.status),
              );
              const maxTarget = finderMode === "manual" ? 50 : 1000;
              const minSlider = finderMode === "manual" ? 1 : 25;
              const targetCount =
                Number.isFinite(discoveryLimit) && discoveryLimit > 0
                  ? Math.min(maxTarget, Math.floor(discoveryLimit))
                  : 1;
              const hasPoolFilters =
                Boolean(leadSearch.trim()) ||
                leadCategory !== "All industries" ||
                leadLocation !== "All locations" ||
                leadIntentFilter !== "all";
              return (
              <FindLeadsPage>
                <section className="page-panel finder-workspace">
                  <div className="page-canvas-head">
                    <h1>Find Leads</h1>
                    <p className="eyebrow dashboard-header-subtitle">
                      Discover verified local business leads with WhatsApp &amp; email.
                    </p>
                  </div>

                  <div className="finder-studio-card finder-bar-card macos-card">
                    <div className="finder-bar-grid">
                      <div className="finder-bar-field">
                        <label htmlFor="finder-category-input">Business Category</label>
                        <input
                          id="finder-category-input"
                          className={finderFieldErrors.category ? "macos-input input-invalid" : "macos-input"}
                          disabled={finderMode === "auto"}
                          value={finderMode === "auto" ? "Auto-Find Pan-India (12 categories)" : discoveryCategory}
                          onChange={(event) => {
                            setDiscoveryCategory(event.target.value);
                            if (finderFieldErrors.category) {
                              setFinderFieldErrors((prev) => ({ ...prev, category: undefined }));
                            }
                            if (discoveryError) setDiscoveryError("");
                          }}
                          maxLength={80}
                          placeholder="Digital Marketing Agencies"
                        />
                        {finderFieldErrors.category && finderMode === "manual" && (
                          <p className="field-error-text">{finderFieldErrors.category}</p>
                        )}
                      </div>

                      <div className="finder-bar-field">
                        <label htmlFor="finder-city-input">City / Location</label>
                        <div className="finder-location-input-wrap">
                          <MapPin size={15} className="finder-location-pin" aria-hidden="true" />
                          <input
                            id="finder-city-input"
                            className={finderFieldErrors.city ? "macos-input input-invalid" : "macos-input"}
                            disabled={finderMode === "auto"}
                            value={finderMode === "auto" ? "Pan-India Top Cities" : discoveryCity}
                            onChange={(event) => {
                              setDiscoveryCity(event.target.value);
                              if (finderFieldErrors.city) {
                                setFinderFieldErrors((prev) => ({ ...prev, city: undefined }));
                              }
                              if (discoveryError) setDiscoveryError("");
                            }}
                            maxLength={80}
                            placeholder="Mumbai, Maharashtra"
                          />
                        </div>
                        {finderFieldErrors.city && finderMode === "manual" && (
                          <p className="field-error-text">{finderFieldErrors.city}</p>
                        )}
                      </div>

                      <div className="finder-bar-field finder-slider-field">
                        <div className="finder-slider-head">
                          <label htmlFor="finder-target-slider">Target Lead Count</label>
                          <strong>{targetCount.toLocaleString("en-IN")} leads</strong>
                        </div>
                        <input
                          id="finder-target-slider"
                          type="range"
                          className="finder-range-slider"
                          min={minSlider}
                          max={maxTarget}
                          value={Math.max(minSlider, targetCount)}
                          style={{
                            "--slider-pct": `${Math.max(0, Math.min(100, ((Math.max(minSlider, targetCount) - minSlider) / Math.max(1, maxTarget - minSlider)) * 100))}%`,
                          } as React.CSSProperties}
                          onChange={(event) => {
                            const next = Number(event.target.value);
                            setDiscoveryLimit(Number.isFinite(next) ? next : minSlider);
                          }}
                        />
                        {(() => {
                          const ticks =
                            finderMode === "manual"
                              ? [1, 25, 50]
                              : [minSlider, 250, 500, 750, maxTarget];
                          return (
                            <div className="finder-slider-ticks is-positioned" aria-hidden="true">
                              {ticks.map((tick, idx) => {
                                const pct = Math.max(
                                  0,
                                  Math.min(
                                    100,
                                    ((tick - minSlider) / Math.max(1, maxTarget - minSlider)) * 100,
                                  ),
                                );
                                const edgeCls =
                                  idx === 0 ? "is-first" : idx === ticks.length - 1 ? "is-last" : "";
                                return (
                                  <span
                                    key={tick}
                                    className={edgeCls}
                                    style={{ left: `${pct}%` }}
                                  >
                                    {tick}
                                  </span>
                                );
                              })}
                            </div>
                          );
                        })()}
                      </div>

                      <div className="finder-bar-cta">
                        <button
                          type="button"
                          className="primary-button macos-control finder-search-submit-btn"
                          disabled={isDiscoveryActive || discoveryStarting !== null}
                          onClick={() => startDiscovery(finderMode)}
                        >
                          <SearchIcon size={15} aria-hidden="true" />
                          <span>
                            {discoveryStarting !== null
                              ? "Searching…"
                              : isDiscoveryActive
                                ? "Running…"
                                : "Start Search"}
                          </span>
                        </button>
                      </div>
                    </div>

                    <div className="finder-bar-foot">
                      <div className="finder-mode-pills">
                        <button
                          type="button"
                          className={`finder-mode-link${finderMode === "manual" ? " active" : ""}`}
                          onClick={() => {
                            setFinderMode("manual");
                            setDiscoveryLimit((prev) =>
                              Number.isFinite(prev) && prev > 0 ? Math.min(50, Math.floor(prev)) : 25,
                            );
                          }}
                        >
                          Targeted Search (1–50)
                        </button>
                        <button
                          type="button"
                          className={`finder-mode-link${finderMode === "auto" ? " active" : ""}`}
                          onClick={() => {
                            setFinderMode("auto");
                            setDiscoveryLimit((prev) => Math.max(25, Math.min(1000, prev || 50)));
                          }}
                        >
                          Auto-Find Pan-India (25–1,000)
                        </button>
                      </div>
                      <span className="finder-rate-note">
                        ₹1 / verified lead · Auto-saved to Saved Leads · Invalid numbers refunded
                      </span>
                    </div>
                    {(isDiscoveryActive || discoveryStarting !== null) && (
                      <small className="disabled-reason-hint" role="note">
                        Search is currently in progress—wait for this batch to complete before launching another.
                      </small>
                    )}
                  </div>

                  {discoveryError && (
                    <InlineRetryAlert
                      className="finder-error"
                      message={discoveryError}
                      retryLabel="Retry search"
                      onRetry={() => {
                        setDiscoveryError("");
                        void startDiscovery(finderMode);
                      }}
                      onDismiss={() => setDiscoveryError("")}
                    />
                  )}

                  {discoveryJob && (
                    <div className="panel job-panel finder-job-card macos-card">
                      <div className="panel-heading">
                        <div>
                          <span className="panel-kicker">Discovery progress</span>
                          <h2>
                            {discoveryJob.status === "queued" || discoveryJob.status === "retrying"
                              ? "Discovery queued…"
                              : discoveryJob.status === "running"
                                ? "Finding verified businesses…"
                                : discoveryJob.status === "complete"
                                  ? "Discovery complete"
                                  : "Discovery stopped"}
                          </h2>
                          <p>{discoveryJob.category} · {discoveryJob.city}</p>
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
                        <span>{discoveryJob.saved} / {discoveryJob.target} new</span>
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
                            View Saved Leads →
                          </button>
                        )}
                      </div>
                    </div>
                  )}

                  <div className="finder-pool-section macos-card saas-table-card">
                    <div className="saas-table-card-head">
                      <div>
                        <h2>Discovered Leads</h2>
                        <p>Showing real-time local business prospects</p>
                      </div>
                      <div className="finder-table-head-right">
                        <span className="finder-leads-count-label">
                          {filteredLeads.length} leads found
                        </span>
                        {(availableLeads.length > 0 || Boolean(leadSearch.trim())) && (
                          <button
                            type="button"
                            className="text-button macos-control"
                            onClick={() => setFinderPoolSearchOpen((v) => !v)}
                          >
                            {finderPoolSearchOpen ? "Hide filters" : "Filter"}
                          </button>
                        )}
                        {hasPoolFilters && (
                          <button
                            type="button"
                            className="saved-reset-link"
                            onClick={() => {
                              setLeadSearch("");
                              setLeadCategory("All industries");
                              setLeadLocation("All locations");
                              setLeadIntentFilter("all");
                            }}
                          >
                            Reset filters
                          </button>
                        )}
                      </div>
                    </div>

                    {finderPoolSearchOpen && (availableLeads.length > 0 || Boolean(leadSearch.trim())) && (
                      <div className="finder-inline-filter-row">
                        <label className="lead-search saved-lead-search">
                          <SearchGlyph size={14} />
                          <input
                            className="macos-input"
                            id="lead-search-input"
                            value={leadSearch}
                            onChange={(event) => setLeadSearch(event.target.value)}
                            placeholder="Filter by business, city, or email..."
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
                    )}

                    {!walletReady && availableLeads.length === 0 && (
                      <div className="saved-leads-list" style={{ padding: "12px 22px 20px" }}>
                        {[0, 1, 2].map((idx) => (
                          <div className="lead-row-skeleton macos-card" key={`avail-skel-${idx}`} aria-hidden="true">
                            <span className="skeleton-block skeleton-avatar" />
                            <div className="skeleton-copy">
                              <span className="skeleton-block skeleton-title" />
                              <span className="skeleton-block skeleton-subtitle" />
                            </div>
                            <span className="skeleton-block skeleton-pill" />
                          </div>
                        ))}
                      </div>
                    )}
                    {walletReady && availableLeads.length === 0 && (
                      <div className="empty-state saas-table-empty">
                        <strong>No admin marketplace leads right now</strong>
                        <small>
                          Use the Search bar above to generate fresh verified business leads straight into Saved Leads.
                        </small>
                        <button
                          className="primary-button macos-control"
                          type="button"
                          onClick={() => {
                            const targetInput = document.querySelector<HTMLInputElement>("#finder-category-input");
                            const prefersReduced =
                              typeof window !== "undefined" &&
                              window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
                            targetInput?.scrollIntoView({
                              behavior: prefersReduced ? "auto" : "smooth",
                              block: "center",
                            });
                            targetInput?.focus();
                          }}
                        >
                          Discover leads <span>→</span>
                        </button>
                      </div>
                    )}
                    {availableLeads.length > 0 && filteredLeads.length === 0 && (
                      <div className="empty-state saas-table-empty">
                        <strong>No matching leads</strong>
                        <small>Try another keyword, industry or location.</small>
                        <button
                          className="primary-button macos-control"
                          type="button"
                          onClick={() => {
                            setLeadSearch("");
                            setLeadCategory("All industries");
                            setLeadLocation("All locations");
                            setLeadIntentFilter("all");
                          }}
                        >
                          Reset search &amp; filters <span>→</span>
                        </button>
                      </div>
                    )}
                    {filteredLeads.length > 0 && (
                      <div className="saas-data-table-wrap">
                        <table className="saas-data-table">
                          <thead>
                            <tr>
                              <th>Business Name</th>
                              <th>Category</th>
                              <th>Location</th>
                              <th>Contact Available</th>
                              <th>Quality</th>
                              <th>Estimated Cost</th>
                              <th className="col-right">Action</th>
                            </tr>
                          </thead>
                          <tbody>
                            {filteredLeads.filter((lead) => Boolean(lead?.id)).map((lead) => {
                              const prospectScore = computeLeadProspectScore(lead);
                              return (
                                <tr key={lead.id}>
                                  <td>
                                    <strong className="table-primary-title">{lead.name}</strong>
                                  </td>
                                  <td>{normalizeLeadCategoryLabel(lead) || lead.work || "Local Business"}</td>
                                  <td>{lead.location || "India"}</td>
                                  <td>
                                    <div className="table-badge-group">
                                      {lead.phone && (
                                        <span className="saas-soft-pill is-emerald">
                                          <Check size={11} aria-hidden="true" /> WhatsApp
                                        </span>
                                      )}
                                      {lead.email && (
                                        <span className="saas-soft-pill is-neutral">
                                          <Check size={11} aria-hidden="true" /> Email
                                        </span>
                                      )}
                                      {!lead.phone && !lead.email && (
                                        <span className="saas-soft-pill is-neutral">Listing</span>
                                      )}
                                    </div>
                                  </td>
                                  <td>
                                    <span
                                      className="saas-soft-pill is-emerald"
                                      title={`Prospect intent score: ${prospectScore.score}/100`}
                                    >
                                      <Check size={11} aria-hidden="true" /> Verified
                                    </span>
                                  </td>
                                  <td className="tabular-nums">₹1 / lead</td>
                                  <td className="col-right">
                                    <button
                                      type="button"
                                      className="primary-button macos-control table-action-pill"
                                      disabled={unlockingLeadId !== null}
                                      onClick={() => purchaseLead(lead.id)}
                                    >
                                      <Lock size={12.5} aria-hidden="true" />
                                      <span>
                                        {unlockingLeadId === lead.id ? "Unlocking…" : "Unlock ₹1"}
                                      </span>
                                    </button>
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                </section>
              </FindLeadsPage>
              );
            })()}
            {workspaceResolved && activeNav === "Saved leads" && (
              <SavedLeadsPage>
                <section className="page-panel saved-workspace">
                  <div className="page-canvas-head">
                    <h1>Saved Leads</h1>
                    <p className="eyebrow dashboard-header-subtitle">
                      Manage, message, and track your unlocked leads.
                    </p>
                  </div>
                  {(() => {
                    const readySavedCount = savedLeads.filter(
                      (lead) => !isLeadConnected(lead) && !isLeadSmsSent(lead) && !isLeadEmailSent(lead),
                    ).length;
                    const contactedSavedCount = savedLeads.filter(
                      (lead) => isLeadConnected(lead) || isLeadSmsSent(lead) || isLeadEmailSent(lead),
                    ).length;
                    const wonSavedCount = savedLeads.filter((lead) => lead.crmStage === "won").length;
                    const completionPct = savedLeads.length > 0
                      ? Math.round((contactedSavedCount / savedLeads.length) * 100)
                      : 0;
                    const conversionPct =
                      savedLeads.length > 0
                        ? (((wonSavedCount || repliedLeadCount) / savedLeads.length) * 100).toFixed(1)
                        : "0.0";
                    return (
                      <div className="stats-grid stats-grid-4 saved-kpi-grid">
                        <article className="stat-card macos-card kpi-saas-card">
                          <span className="kpi-circle-badge is-indigo" aria-hidden="true">
                            <IndianRupee size={16} strokeWidth={1.9} />
                          </span>
                          <span className="stat-label">Total Leads</span>
                          <strong>
                            <RollingNumber value={savedLeads.length} />
                          </strong>
                          <span className="stat-meta kpi-delta-row">
                            <span className="kpi-delta-pill is-up">↑ {starredLeadCount}</span>
                            <span>starred prospects</span>
                          </span>
                        </article>
                        <article className="stat-card macos-card kpi-saas-card">
                          <span className="kpi-circle-badge is-violet" aria-hidden="true">
                            <Users size={16} strokeWidth={1.9} />
                          </span>
                          <span className="stat-label">New Leads</span>
                          <strong>
                            <RollingNumber value={readySavedCount} />
                          </strong>
                          <span className="stat-meta kpi-delta-row">
                            <span>awaiting outreach</span>
                          </span>
                        </article>
                        <article className="stat-card macos-card kpi-saas-card">
                          <span className="kpi-circle-badge is-indigo" aria-hidden="true">
                            <Mail size={16} strokeWidth={1.9} />
                          </span>
                          <span className="stat-label">Contacted</span>
                          <strong>
                            <RollingNumber value={contactedSavedCount} />
                          </strong>
                          <span className="stat-meta kpi-delta-row">
                            <span>{completionPct}% completion</span>
                          </span>
                        </article>
                        <article className="stat-card macos-card kpi-saas-card">
                          <span className="kpi-circle-badge is-indigo" aria-hidden="true">
                            <TrendingUp size={16} strokeWidth={1.9} />
                          </span>
                          <span className="stat-label">Conversion Rate</span>
                          <strong>{conversionPct}%</strong>
                          <span className="stat-meta kpi-delta-row">
                            <span className="kpi-delta-pill is-up">↑ {repliedLeadCount} replied</span>
                            <span>{wonSavedCount} won</span>
                          </span>
                        </article>
                      </div>
                    );
                  })()}
                  {paymentError && (
                    <InlineRetryAlert
                      message={paymentError}
                      retryLabel="Refresh leads"
                      onRetry={() => {
                        setPaymentError("");
                        void refreshWorkspaceLeads(undefined, true);
                      }}
                      onDismiss={() => setPaymentError("")}
                    />
                  )}
                  {previewOutreachOpen && savedLeads.length > 0 && (() => {
                    const sampleLead: Lead = selectedSavedLeadObjects[0] || filteredSavedLeads[0] || savedLeads[0];
                    const channelPresets = userTemplates.filter((tpl) => tpl.channel === savedTemplateTab);
                    const explicitPresetId = selectedTemplateByChannel[savedTemplateTab];
                    const libraryDefaultPreset = channelPresets.find((tpl) => tpl.isDefault) || null;
                    const effectivePreset = getSelectedChannelTemplate(savedTemplateTab);
                    const renderedWa = renderWhatsAppTemplate(
                      effectivePreset?.body || whatsappTemplate,
                      sampleLead,
                      activeWorkspacePlan.removeWhatsappBranding,
                    );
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
                                  <button
                                    type="button"
                                    className="variable-chip-btn"
                                    onClick={() => insertPlaceholder(savedTemplateTab, "{Namaste|Hi|Hello}")}
                                  >
                                    + &#123;Spintax&#125;
                                  </button>
                                  <select
                                    className="macos-input"
                                    value={pitchTone}
                                    onChange={(event) => setPitchTone(event.target.value as PitchTone)}
                                    aria-label="AI pitch tone"
                                  >
                                    <option value="hinglish">Hinglish</option>
                                    <option value="english">English</option>
                                    <option value="hindi">Hindi</option>
                                  </select>
                                  <button
                                    type="button"
                                    className="variable-chip-btn"
                                    disabled={pitchGenerating}
                                    onClick={async () => {
                                      const user = auth.currentUser;
                                      if (!user) return;
                                      setPitchGenerating(true);
                                      try {
                                        const token = await user.getIdToken();
                                        const response = await fetchWithTimeout(
                                          "/api/outreach/pitch",
                                          {
                                            method: "POST",
                                            headers: {
                                              "Content-Type": "application/json",
                                              Authorization: `Bearer ${token}`,
                                            },
                                            body: JSON.stringify({
                                              leadId: sampleLead.id,
                                              channel: savedTemplateTab,
                                              tone: pitchTone,
                                            }),
                                          },
                                          8000,
                                        );
                                        const parsed = await readApiJson<{
                                          pitch?: { spintaxTemplate?: string; subject?: string };
                                        }>(response);
                                        if (parsed.ok && parsed.data.pitch?.spintaxTemplate) {
                                          if (savedTemplateTab === "whatsapp") {
                                            setWhatsappTemplate(parsed.data.pitch.spintaxTemplate);
                                          } else if (savedTemplateTab === "sms") {
                                            setSmsTemplateBody(parsed.data.pitch.spintaxTemplate);
                                          } else {
                                            setEmailTemplateBody(parsed.data.pitch.spintaxTemplate);
                                            if (parsed.data.pitch.subject) {
                                              setEmailTemplateSubject(parsed.data.pitch.subject);
                                            }
                                          }
                                          showToast(`Generated ${pitchTone} Spintax pitch for ${sampleLead.name}.`);
                                        }
                                      } catch {
                                        setPaymentError("Could not generate personalized pitch.");
                                      } finally {
                                        setPitchGenerating(false);
                                      }
                                    }}
                                  >
                                    <Sparkles size={12} /> {pitchGenerating ? "Generating…" : "AI Personalize"}
                                  </button>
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
                                      ? activeWorkspacePlan.removeWhatsappBranding
                                        ? "White-Label Active · 'Powered by LeadGlut' footer removed."
                                        : "Footer: 'Powered by LeadGlut' added (Remove with any Growth Plan)."
                                      : savedTemplateTab === "sms"
                                        ? `${smsLen} chars · ~${smsSegments} SMS segment${smsSegments === 1 ? "" : "s"}`
                                        : "Sent via your verified SMTP mailbox."}
                                  </span>
                                  <ButtonToProgress
                                    type="button"
                                    className="primary-button macos-control saved-template-save-btn"
                                    idleLabel={
                                      <>
                                        Save {channelLabel} Pitch <ArrowRight size={13} aria-hidden="true" />
                                      </>
                                    }
                                    loadingLabel="Saving…"
                                    successLabel="Pitch Saved"
                                    onAction={() => saveDefaultChannelPitch(savedTemplateTab)}
                                  />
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
                  {(savedLeads.length > 0 || Boolean(savedLeadSearch.trim())) && (() => {
                    const readyCount = savedLeads.filter(
                      (lead) => !isLeadConnected(lead) && !isLeadSmsSent(lead) && !isLeadEmailSent(lead),
                    ).length;
                    const contactedCount = savedLeads.filter(
                      (lead) => isLeadConnected(lead) || isLeadSmsSent(lead) || isLeadEmailSent(lead),
                    ).length;
                    const wonCount = savedLeads.filter((lead) => lead.crmStage === "won").length;
                    return (
                    <div className="saved-saas-toolbar">
                      <div className="saved-toolbar-pills">
                        <LiquidGlassPillBar
                          role="tablist"
                          ariaLabel="Filter saved leads"
                          className="saved-segment-track saved-pills-row"
                          buttonClassName="saved-segment-btn saved-filter-pill"
                          activeButtonClassName="active"
                          activeId={savedLeadFilter}
                          onSelect={(filterKey) => {
                            setSavedFilterDirection(
                              computeDirectionalSlide(SAVED_FILTER_ORDER, savedLeadFilter, filterKey),
                            );
                            setSavedLeadFilter(
                              filterKey as
                                | "all"
                                | "ready"
                                | "starred"
                                | "whatsapp_sent"
                                | "ig_active"
                                | "replied"
                                | "followup"
                                | "won"
                                | "no_website",
                            );
                            setSavedPage(1);
                          }}
                          items={[
                            { id: "all", label: `All (${savedLeads.length})` },
                            { id: "ready", label: `New (${readyCount})` },
                            { id: "whatsapp_sent", label: `Contacted (${contactedCount})` },
                            { id: "followup", label: `Follow-up (${followupDueCount})` },
                            { id: "won", label: `Won (${wonCount})` },
                          ]}
                        />
                      </div>
                      <div className="saved-toolbar-top saved-toolbar-right">
                        <label className="lead-search saved-lead-search">
                          <SearchGlyph size={14} />
                          <input
                            className="macos-input"
                            value={savedLeadSearch}
                            onChange={(event) => {
                              setSavedLeadSearch(event.target.value);
                              setSavedPage(1);
                            }}
                            placeholder="Filter by tag..."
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
                        {filteredSavedLeads.length > 0 && (
                          <button
                            type="button"
                            className="saved-export-btn macos-control"
                            onClick={() => void exportSavedLeadsCsv(false)}
                          >
                            <Download size={14} strokeWidth={1.9} />
                            <span>Export CSV</span>
                          </button>
                        )}
                      </div>
                    </div>
                    );
                  })()}
                  {selectedSavedLeadIds.length > 0 && (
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
                            {selectedSavedLeadIds.length > 0 ? (
                              <>
                                <RollingNumber value={selectedSavedLeadIds.length} /> selected
                              </>
                            ) : (
                              <>
                                Select visible (<RollingNumber value={visibleSelectableIds.length} />)
                              </>
                            )}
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
                            <HoldToConfirmButton
                              className="saved-bulk-btn danger macos-control"
                              disabled={deletingLeads}
                              idleLabel={
                                <>
                                  <Trash2 size={13} strokeWidth={1.9} aria-hidden="true" />{" "}
                                  {deletingLeads
                                    ? "Deleting…"
                                    : `Delete (${selectedSavedLeadIds.length})`}
                                </>
                              }
                              holdingLabel="Hold 1s to delete…"
                              armedLabel="Press again to delete"
                              ariaLabel={`Hold to delete ${selectedSavedLeadIds.length} selected saved leads`}
                              title={`Hold 1 second to delete ${selectedSavedLeadIds.length} selected lead(s)`}
                              onConfirm={() => deleteLeadsWithUndo([...selectedSavedLeadIds])}
                            />
                          )}
                        </div>
                      )}
                    </div>
                  )}
                  <AnimatePresence mode="popLayout" initial={false} custom={savedFilterDirection}>
                    <motion.div
                      key={`${savedLeadFilter}:${safeSavedPage}`}
                      custom={savedFilterDirection}
                      className="saved-leads-list"
                      variants={{
                        enter: (dir: number) =>
                          prefersReducedMotion
                            ? { opacity: 0 }
                            : { opacity: 0, x: (dir || 1) * 18 },
                        center: { opacity: 1, x: 0 },
                        exit: (dir: number) =>
                          prefersReducedMotion
                            ? { opacity: 0 }
                            : { opacity: 0, x: -(dir || 1) * 18 },
                      }}
                      initial="enter"
                      animate="center"
                      exit="exit"
                      transition={
                        prefersReducedMotion
                          ? { duration: SKELETON_CROSSFADE_S, ease: FEEL_EASE_CROSSFADE }
                          : FEEL_SPRING_SMALL
                      }
                    >
                    {paginatedSavedLeads.length > 0 && (
                      <div className="macos-card saas-table-card saved-leads-table-card">
                        <div className="saas-data-table-wrap">
                          <table className="saas-data-table saved-saas-table">
                            <thead>
                              <tr>
                                <th className="col-star">
                                  <div className="table-star-select-wrap">
                                    <span className="sr-only">Favorite</span>
                                    <input
                                      type="checkbox"
                                      className="saved-lead-checkbox saved-table-check"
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
                                  </div>
                                </th>
                                <th>Business Name / Contact</th>
                                <th>Status</th>
                                <th>Phone</th>
                                <th>Email</th>
                                <th>Last Active</th>
                                <th className="col-right">Actions</th>
                              </tr>
                            </thead>
                            <tbody>
                              {paginatedSavedLeads.filter((lead) => Boolean(lead?.id)).map((lead) => {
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
                                return (
                                  <tr
                                    key={lead.id}
                                    className={`${lead.isFavorite ? "is-favorite" : ""}${isSelected ? " selected" : ""}`.trim()}
                                  >
                                    <td className="col-star">
                                      <div className="table-star-select-wrap">
                                        <LiquidHeartButton
                                          active={Boolean(lead.isFavorite)}
                                          busy={favoriteSyncingIds.includes(lead.id)}
                                          onToggle={() => void toggleLeadFavorite(lead)}
                                        />
                                        <input
                                          type="checkbox"
                                          className="saved-lead-checkbox saved-table-check"
                                          aria-label={`Select ${lead.name}`}
                                          checked={isSelected}
                                          onChange={() => toggleSavedLeadSelection(lead.id)}
                                        />
                                      </div>
                                    </td>
                                    <td>
                                      <div className="table-lead-name-cell">
                                        <strong>{lead.name}</strong>
                                        <small>
                                          {[lead.work || lead.category, lead.location].filter(Boolean).join(" · ") || "Local Business"}
                                          {followDue ? ` · ${followDue === "overdue" ? "Overdue" : followDue === "today" ? "Today" : "Scheduled"}` : ""}
                                        </small>
                                      </div>
                                    </td>
                                    <td>
                                      <span className={`crm-stage-pill stage-${leadStageId}`}>
                                        {stageLabel(leadStageId)}
                                      </span>
                                    </td>
                                    <td className="tabular-nums saved-phone-cell">{lead.phone ? displayLeadPhone(lead.phone) : "—"}</td>
                                    <td className="table-email-cell">{lead.email || "—"}</td>
                                    <td className="table-time-cell">{formatRelativeLeadTime(lead)}</td>
                                    <td className="col-right">
                                      <div className="table-saved-actions">
                                        <div className="lead-more-menu-wrap">
                                          <button
                                            type="button"
                                            className="primary-button macos-control table-message-pill"
                                            onClick={(event) => {
                                              const trigger = event.currentTarget;
                                              setOpenLeadMenuId(null);
                                              setOpenLeadMenuAnchor(null);
                                              setSavedMessageMenuLeadId((cur) => {
                                                const nextId = cur === lead.id ? null : lead.id;
                                                setSavedMessageMenuAnchor(nextId ? trigger : null);
                                                return nextId;
                                              });
                                            }}
                                          >
                                            Message
                                          </button>
                                          <OriginMenuPopover
                                            open={savedMessageMenuLeadId === lead.id}
                                            anchorEl={savedMessageMenuAnchor}
                                            ariaLabel={`Message ${lead.name}`}
                                            onClose={() => {
                                              setSavedMessageMenuLeadId(null);
                                              setSavedMessageMenuAnchor(null);
                                            }}
                                          >
                                            <button
                                              type="button"
                                              role="menuitem"
                                              disabled={!whatsappConnected || !lead.phone || isRowWhatsAppBusy}
                                              onClick={() => {
                                                setSavedMessageMenuLeadId(null);
                                                contactLead(lead.name, lead.phone, lead.id, lead.location);
                                              }}
                                            >
                                              <WhatsAppGlyph size={13} />{" "}
                                              {isLeadConnected(lead) ? "Send WhatsApp again" : isRowWhatsAppBusy ? "Queueing…" : "Send WhatsApp"}
                                            </button>
                                            <button
                                              type="button"
                                              role="menuitem"
                                              disabled={!lead.phone || isRowSmsBusy}
                                              onClick={() => {
                                                setSavedMessageMenuLeadId(null);
                                                void sendSmsToLead(lead);
                                              }}
                                            >
                                              <MessageSquare size={13} />{" "}
                                              {isLeadSmsSent(lead) ? "Send SMS again" : isRowSmsBusy ? "Queueing…" : "Send SMS"}
                                            </button>
                                            <button
                                              type="button"
                                              role="menuitem"
                                              disabled={!lead.email || isRowEmailBusy}
                                              onClick={() => {
                                                setSavedMessageMenuLeadId(null);
                                                void sendEmailToLead(lead);
                                              }}
                                            >
                                              <Mail size={13} />{" "}
                                              {isLeadEmailSent(lead) ? "Emailed (Send again)" : isRowEmailBusy ? "Sending…" : "Send Email"}
                                            </button>
                                            {lead.instagram && (
                                              <button
                                                type="button"
                                                role="menuitem"
                                                disabled={followingLeadId !== null}
                                                onClick={() => {
                                                  setSavedMessageMenuLeadId(null);
                                                  void followLeadViaQueue(lead);
                                                }}
                                              >
                                                <InstagramGlyph size={13} />{" "}
                                                {isLeadFollowed(lead) ? "Followed" : "Follow on Instagram"}
                                              </button>
                                            )}
                                            <div className="lead-menu-divider" role="separator" />
                                            <button
                                              type="button"
                                              role="menuitem"
                                              onClick={() => {
                                                setSavedMessageMenuLeadId(null);
                                                setInboxModalLead(lead);
                                              }}
                                            >
                                              <MessageCircle size={13} /> Open 2-Way Inbox
                                            </button>
                                            {workspaceCaps.canManageTemplates && (
                                              <button
                                                type="button"
                                                role="menuitem"
                                                onClick={() => {
                                                  setSavedMessageMenuLeadId(null);
                                                  setPreviewOutreachOpen((v) => !v);
                                                }}
                                              >
                                                <SlidersHorizontal size={13} /> Edit Outreach Templates
                                              </button>
                                            )}
                                          </OriginMenuPopover>
                                        </div>

                                        <div className="lead-more-menu-wrap">
                                          <button
                                            type="button"
                                            className="saved-more-btn macos-control"
                                            aria-label="More lead actions"
                                            aria-expanded={openLeadMenuId === lead.id}
                                            aria-haspopup="menu"
                                            onClick={(event) => {
                                              const trigger = event.currentTarget;
                                              setSavedMessageMenuLeadId(null);
                                              setSavedMessageMenuAnchor(null);
                                              setOpenLeadMenuId((current) => {
                                                const nextId = current === lead.id ? null : lead.id;
                                                setOpenLeadMenuAnchor(nextId ? trigger : null);
                                                return nextId;
                                              });
                                            }}
                                          >
                                            <MoreHorizontal size={15} strokeWidth={2} aria-hidden="true" />
                                          </button>
                                          <OriginMenuPopover
                                            open={openLeadMenuId === lead.id}
                                            anchorEl={openLeadMenuAnchor}
                                            ariaLabel={`Actions for ${lead.name}`}
                                            onClose={() => {
                                              setOpenLeadMenuId(null);
                                              setOpenLeadMenuAnchor(null);
                                            }}
                                          >
                                            {lead.instagram && (
                                              <button
                                                type="button"
                                                role="menuitem"
                                                onClick={() => {
                                                  setOpenLeadMenuId(null);
                                                  setOpenLeadMenuAnchor(null);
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
                                                  setOpenLeadMenuAnchor(null);
                                                  const websiteUrl = safeHttpUrl(lead.website, {
                                                    fallback: "",
                                                    allowBareDomain: true,
                                                  });
                                                  if (websiteUrl) {
                                                    window.open(websiteUrl, "_blank", "noopener,noreferrer");
                                                  }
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
                                                  setOpenLeadMenuAnchor(null);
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
                                                  setOpenLeadMenuAnchor(null);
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
                                                  setOpenLeadMenuAnchor(null);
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
                                                  setOpenLeadMenuAnchor(null);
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
                                                setOpenLeadMenuAnchor(null);
                                                openCrmModal(lead);
                                              }}
                                            >
                                              <Calendar size={13} strokeWidth={1.8} /> Edit CRM & Follow-up
                                            </button>
                                            <button
                                              type="button"
                                              role="menuitem"
                                              onClick={() => {
                                                setOpenLeadMenuId(null);
                                                setOpenLeadMenuAnchor(null);
                                                setAuditQuoteLead(lead);
                                              }}
                                            >
                                              <Globe size={13} strokeWidth={1.8} /> Website Audit & UPI Quote
                                            </button>
                                            <button
                                              type="button"
                                              role="menuitem"
                                              onClick={() => {
                                                setOpenLeadMenuId(null);
                                                setOpenLeadMenuAnchor(null);
                                                setInboxModalLead(lead);
                                              }}
                                            >
                                              <MessageSquare size={13} strokeWidth={1.8} /> 2-Way Inbox & Call Log
                                            </button>
                                            <button
                                              type="button"
                                              role="menuitem"
                                              onClick={() => {
                                                setOpenLeadMenuId(null);
                                                setOpenLeadMenuAnchor(null);
                                                void quickUpdateLeadsCrm(
                                                  [lead.id],
                                                  { crmStage: "won", markReplyRead: true },
                                                  `${lead.name} marked as Deal Won.`,
                                                );
                                              }}
                                            >
                                              <Check size={13} strokeWidth={1.8} /> Mark Deal Won
                                            </button>
                                            <button
                                              type="button"
                                              role="menuitem"
                                              onClick={() => {
                                                setOpenLeadMenuId(null);
                                                setOpenLeadMenuAnchor(null);
                                                void toggleLeadDnd(lead, !lead.dndBlocked);
                                              }}
                                            >
                                              <SlidersHorizontal size={13} strokeWidth={1.8} />{" "}
                                              {lead.dndBlocked ? "Remove from DND" : "Mark DND Opt-Out"}
                                            </button>
                                            {!isTelecallerSeat && (
                                              <>
                                                <div className="lead-menu-divider" role="separator" />
                                                <HoldToConfirmButton
                                                  role="menuitem"
                                                  className="lead-menu-danger"
                                                  idleLabel={
                                                    <>
                                                      <Trash2 size={13} strokeWidth={1.8} /> Delete lead
                                                    </>
                                                  }
                                                  holdingLabel="Hold to delete…"
                                                  armedLabel="Press again to delete"
                                                  ariaLabel={`Hold to delete ${lead.name}`}
                                                  onConfirm={() => {
                                                    setOpenLeadMenuId(null);
                                                    setOpenLeadMenuAnchor(null);
                                                    return deleteLeadsWithUndo([lead.id]);
                                                  }}
                                                />
                                              </>
                                            )}
                                          </OriginMenuPopover>
                                        </div>
                                      </div>
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                        <div className="saas-table-footer">
                          <span>
                            Showing{" "}
                            {savedPageSize > 0
                              ? `${(safeSavedPage - 1) * savedPageSize + 1}-${Math.min(filteredSavedLeads.length, safeSavedPage * savedPageSize)}`
                              : `1-${filteredSavedLeads.length}`}{" "}
                            of {filteredSavedLeads.length.toLocaleString("en-IN")} leads
                          </span>
                          <div className="saas-pagination-btns">
                            <button
                              type="button"
                              className="text-button macos-control"
                              disabled={safeSavedPage <= 1 || savedPageSize === 0}
                              onClick={() => setSavedPage((p) => Math.max(1, p - 1))}
                            >
                              Previous
                            </button>
                            <button
                              type="button"
                              className="text-button macos-control"
                              disabled={safeSavedPage >= savedTotalPages || savedPageSize === 0}
                              onClick={() => setSavedPage((p) => Math.min(savedTotalPages, p + 1))}
                            >
                              Next
                            </button>
                          </div>
                        </div>
                      </div>
                    )}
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
                          <span>Show all saved leads</span>
                          <ArrowRight size={14} aria-hidden="true" />
                        </button>
                      </div>
                    )}
                    {showSavedLeadsSkeleton && (
                      <motion.div
                        className="saved-skeleton-stack"
                        aria-hidden="true"
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        transition={{ duration: SKELETON_CROSSFADE_S, ease: FEEL_EASE_CROSSFADE }}
                      >
                        {[0, 1, 2, 3].map((idx) => (
                          <div className="lead-row-skeleton saved-row-skeleton-card" key={`saved-skel-${idx}`}>
                            <div className="saved-skel-left">
                              <span className="skeleton-block saved-skel-check" />
                              <span className="skeleton-block skeleton-avatar" />
                              <div className="skeleton-copy">
                                <div className="saved-skel-headline">
                                  <span className="skeleton-block skeleton-title" />
                                  <span className="skeleton-block saved-skel-chip" />
                                </div>
                                <span className="skeleton-block skeleton-subtitle" />
                              </div>
                            </div>
                            <div className="saved-skel-dock">
                              <span className="skeleton-block skeleton-pill" />
                              <span className="skeleton-block skeleton-pill" />
                              <span className="skeleton-block saved-skel-mini-btn" />
                            </div>
                          </div>
                        ))}
                      </motion.div>
                    )}
                    {walletReady && savedLeads.length === 0 && (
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
                          <span>{availableLeads.length > 0 ? "Browse available leads" : "Go to Find leads"}</span>
                          <ArrowRight size={14} aria-hidden="true" />
                        </button>
                      </div>
                    )}
                    </motion.div>
                  </AnimatePresence>
                </section>
              </SavedLeadsPage>
            )}
            {workspaceResolved && workspaceCaps.canViewWallet && activeNav === "Wallet" && (() => {
              const totalWalletSpent = Math.max(
                0,
                Math.round(
                  walletHistory.reduce((acc, item) => {
                    if (!item) return acc;
                    if (item.type === "lead_purchase" || item.type === "discovery_search" || Number(item.amount) < 0) {
                      return acc + Math.abs(Number(item.amount || 0));
                    }
                    if (item.type === "discovery_refund") {
                      return acc - Math.abs(Number(item.amount || 0));
                    }
                    return acc;
                  }, 0),
                ),
              );
              return (
              <WalletPage>
                <section className="page-panel wallet-panel">
                  <div className="page-canvas-head">
                    <h1>Wallet &amp; Billing</h1>
                    <p className="eyebrow dashboard-header-subtitle">
                      Add funds via UPI and track your credit history.
                    </p>
                  </div>

                  <div className="wallet-hero wallet-hero-compact macos-card">
                    <div className="wallet-hero-copy">
                      <span className="wallet-balance-label">Wallet Balance</span>
                      <div className="wallet-balance-inline">
                        <h2 className="wallet-balance-amount">
                          <RollingNumber prefix="₹" value={balance} />
                        </h2>
                        <span className="wallet-hero-chip">
                          {activeWorkspacePlan.planId === "payg"
                            ? "Pay-As-You-Go · ₹1/lead"
                            : `${activeWorkspacePlan.planId.toUpperCase()} Plan · White-Label ON`}
                        </span>
                      </div>
                      <p className="wallet-balance-meta">
                        <span>Total Spent: ₹{totalWalletSpent.toLocaleString("en-IN")}</span>
                        <span>Status: Active</span>
                      </p>
                    </div>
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

                  <div className="wallet-two-col-grid">
                    {paymentConfig.enabled ? (
                      <ManualUpiRechargeCard
                        minRechargeInr={minRechargeInr}
                        topUpAmount={topUpAmount}
                        onAmountChange={(next) => {
                          setTopUpAmount(next);
                          if (topUpError) setTopUpError("");
                        }}
                        paymentConfig={paymentConfig}
                        userName={userName}
                        userEmail={profileEmail || auth.currentUser?.email || ""}
                        getToken={getStableAuthToken}
                        onNotify={notifyStableToast}
                        onRequestSubmitted={(created) => {
                          invalidateDedupedRequests(
                            `ws:${auth.currentUser?.uid || ""}:manual-upi-requests`,
                          );
                          setManualUpiRequests((prev) => [
                            created,
                            ...prev.filter((item) => item.id !== created.id),
                          ]);
                          void loadManualUpiRequests(true);
                        }}
                      />
                    ) : (
                      <form
                        className="wallet-card macos-card recharge-card recharge-studio-card"
                        onSubmit={startTopUp}
                        noValidate
                      >
                        <div className="recharge-card-head">
                          <div>
                            <h3>Recharge Wallet</h3>
                            <small className="recharge-subtitle">Top up balance instantly</small>
                          </div>
                          <span className="recharge-live-pill">
                            {`Min ₹${minRechargeInr.toLocaleString("en-IN")} · ${
                              paymentConfig.enabled
                                ? "UPI"
                                : paymentConfig.provider === "cashfree_test"
                                  ? "Cashfree Sandbox"
                                  : paymentConfig.provider === "cashfree_prod"
                                    ? "Cashfree"
                                    : "Razorpay"
                            }`}
                          </span>
                        </div>
                        <div className="recharge-presets-row" role="group" aria-label="Quick recharge amounts">
                          {buildQuickRechargePresets(minRechargeInr).map((preset) => (
                            <button
                              key={preset}
                              type="button"
                              className={
                                topUpAmount === preset
                                  ? "recharge-preset-btn macos-control active"
                                  : "recharge-preset-btn macos-control"
                              }
                              onClick={() => {
                                setTopUpAmount(preset);
                                if (topUpError) setTopUpError("");
                              }}
                            >
                              ₹{preset.toLocaleString("en-IN")}
                            </button>
                          ))}
                        </div>
                        <div className="recharge-input-bar">
                          <label className="recharge-currency-field" aria-label="Recharge amount in rupees">
                            <span className="recharge-currency-prefix" aria-hidden="true">₹</span>
                            <input
                              className={topUpError ? "macos-input input-invalid" : "macos-input"}
                              min={minRechargeInr}
                              max="10000"
                              step="1"
                              type="number"
                              value={Number.isFinite(topUpAmount) ? topUpAmount : ""}
                              onChange={(event) => {
                                setTopUpAmount(Number(event.target.value));
                                if (topUpError) setTopUpError("");
                              }}
                            />
                          </label>
                          <button
                            className="primary-button macos-control recharge-submit-btn"
                            disabled={paymentLoading}
                            type="submit"
                          >
                            {paymentLoading ? "Loading…" : "Add Money"} <span>→</span>
                          </button>
                        </div>
                        {topUpError && <p className="field-error-text">{topUpError}</p>}
                      </form>
                    )}

                    <div className="wallet-card macos-card coupon-card">
                      <form onSubmit={redeemCoupon} noValidate>
                        <div className="recharge-card-head">
                          <div>
                            <h3>Have a Coupon?</h3>
                            <small className="recharge-subtitle">Enter promo code to claim offers</small>
                          </div>
                          {couponApplied && (
                            <span className="recharge-live-pill">
                              <Check size={12} aria-hidden="true" /> Applied
                            </span>
                          )}
                        </div>
                        <div className="coupon-input-row">
                          <input
                            className={couponError ? "macos-input input-invalid" : "macos-input"}
                            value={couponCode}
                            onChange={(event) => {
                              setCouponCode(event.target.value.toUpperCase());
                              setCouponApplied(false);
                              if (couponError) setCouponError("");
                            }}
                            placeholder="LEADLY10"
                          />
                          <button
                            type="submit"
                            className="primary-button macos-control coupon-apply-btn"
                            disabled={couponLoading}
                          >
                            {couponLoading ? "Checking…" : "Apply"}
                          </button>
                        </div>
                        {couponError && <p className="field-error-text">{couponError}</p>}
                        <small className="coupon-helper-lines">
                          LEAD100 credits ₹100 free once per verified email.
                          <br />
                          LEADLY10 gives 10% off top-ups.
                        </small>
                        {couponMessage && <em className="coupon-message">{couponMessage}</em>}
                      </form>

                      <div className="wallet-referral-reward-box">
                        <div className="wallet-reward-head">
                          <div>
                            <strong>Referral &amp; Bonus Reward</strong>
                            <small>
                              {phoneVerified
                                ? firstRechargeBonusClaimed
                                  ? `Mobile verified (${formatPhoneForDisplay(phoneE164)}) · ₹10 first-recharge bonus credited`
                                  : `Mobile verified (${formatPhoneForDisplay(phoneE164)}) · +₹10 bonus pending on first ₹100+ recharge`
                                : "Phone verification is optional · +₹10 bonus on first ₹100+ recharge (verify in popup)"}
                            </small>
                          </div>
                          {!phoneVerified ? (
                            <button
                              type="button"
                              className="wallet-verify-pill-btn macos-control"
                              onClick={() => {
                                setPhoneVerificationError("");
                                setPhonePopupTab("verify");
                                setPhonePopupOpen(true);
                              }}
                            >
                              <Smartphone size={13} aria-hidden="true" />
                              <span>Verify +91</span>
                              <ArrowRight size={13} aria-hidden="true" />
                            </button>
                          ) : (
                            <span className="manual-upi-bonus-pill">
                              <CheckCircle2 size={13} aria-hidden="true" />
                              <span>Verified</span>
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>

                  {paymentError && (
                    <InlineRetryAlert
                      message={paymentError}
                      retryLabel="Refresh wallet"
                      onRetry={() => {
                        setPaymentError("");
                        void refreshWallet(undefined, false, true);
                      }}
                      onDismiss={() => setPaymentError("")}
                    />
                  )}

                  <div className="wallet-card macos-card saas-table-card">
                    <div className="saas-table-card-head">
                      <h3>Recent Transactions</h3>
                      <button
                        type="button"
                        className="text-button macos-control"
                        disabled={manualUpiLoading}
                        onClick={() => {
                          void loadManualUpiRequests(true);
                          void refreshWallet(undefined, false, true);
                        }}
                      >
                        Refresh
                      </button>
                    </div>
                    <div className="saas-data-table-wrap">
                      <table className="saas-data-table wallet-tx-table">
                        <thead>
                          <tr>
                            <th>Date</th>
                            <th>Transaction ID / UTR</th>
                            <th>Payment Method</th>
                            <th>Amount</th>
                            <th className="col-right">Status</th>
                          </tr>
                        </thead>
                        <tbody>
                          {manualUpiRequests
                            .filter((req) => req.status !== "approved")
                            .map((req) => (
                              <tr key={`upi-${req.id}`}>
                                <td>
                                  {req.createdAt
                                    ? new Date(req.createdAt).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" })
                                    : "Today"}
                                </td>
                                <td><code>UTR {req.utr}</code></td>
                                <td>UPI (Manual)</td>
                                <td className="tabular-nums">₹{req.amountInr.toLocaleString("en-IN")}</td>
                                <td className="col-right">
                                  <span className={`saas-soft-pill ${req.status === "rejected" ? "is-rose" : "is-amber"}`}>
                                    {req.status === "rejected" ? "Rejected" : "Pending"}
                                  </span>
                                </td>
                              </tr>
                            ))}
                          {walletHistory.map((item, index) => {
                            if (!item) return null;
                            const debit = isDebitTransaction(item);
                            const detail = formatHistoryDetail(item);
                            return (
                              <tr key={item.id || `${item.type}-${index}`}>
                                <td>{formatHistoryTimestamp(item)}</td>
                                <td title={detail || item.id || historyLabel(item.type)}>
                                  {detail || item.id || historyLabel(item.type)}
                                </td>
                                <td>{historyLabel(item.type)}</td>
                                <td className="tabular-nums">
                                  {debit ? "−" : ""}₹{formatHistoryRupees(item.amount)}
                                </td>
                                <td className="col-right">
                                  <div className="wallet-tx-status-cell">
                                    <span className={`saas-soft-pill ${debit ? "is-neutral" : "is-emerald"}`}>
                                      {debit ? "Debited" : "Completed"}
                                    </span>
                                    {!debit && Number(item.amount) > 0 && item.id && (
                                      <button
                                        type="button"
                                        className="text-button macos-control invoice-row-btn"
                                        title="View / Print GST Tax Invoice"
                                        onClick={() => void downloadGstInvoice(item.id || "")}
                                      >
                                        <FileText size={12} /> Invoice
                                      </button>
                                    )}
                                  </div>
                                </td>
                              </tr>
                            );
                          })}
                          {manualUpiRequests.filter((r) => r.status !== "approved").length === 0 && walletHistory.length === 0 && (
                            <tr>
                              <td colSpan={5} className="table-empty-cell">
                                Your wallet transactions will appear here.
                              </td>
                            </tr>
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </section>
              </WalletPage>
              );
            })()}
            {workspaceResolved && workspaceCaps.canViewWallet && activeNav === "Refer & Earn" && (
              <WalletPage>
                <section className="page-panel referral-panel">
                  <div className="page-canvas-head">
                    <h1>Refer &amp; Earn</h1>
                    <p className="eyebrow dashboard-header-subtitle">
                      Invite friends and earn ₹{referralSummary?.rewardRupees ?? 25} when they complete their first ₹100+ recharge.
                    </p>
                  </div>
                  {savedLeads.length >= 3 &&
                    workspaceCaps.canViewWallet &&
                    !milestoneNudgeDismissed &&
                    referralSummary?.myCode && (
                      <div className="saved-connect-strip saved-milestone-strip macos-card" style={{ marginBottom: 14 }}>
                        <div className="saved-connect-copy">
                          <span>
                            <strong>{savedLeads.length} leads unlocked!</strong>{" "}
                            Invite friends and earn ₹{referralSummary.rewardRupees} per qualified ₹100+ recharge.
                          </span>
                        </div>
                        <button
                          type="button"
                          className="saved-header-btn macos-control"
                          aria-label="Dismiss referral milestone notice"
                          onClick={() => {
                            setMilestoneNudgeDismissed(true);
                            try {
                              window.localStorage.setItem("leadglut-milestone-nudge-dismissed", "1");
                            } catch {
                              // Ignore storage restriction.
                            }
                          }}
                        >
                          Dismiss
                        </button>
                      </div>
                    )}
                  <SectionErrorBoundary sectionName="Referral Program">
                    <ReferralWalletCard
                      referral={referralSummary}
                      applying={referralApplying}
                      onApplyCode={applyReferralCodeHandler}
                      onCopyCode={copyLeadValue}
                    />
                  </SectionErrorBoundary>
                </section>
              </WalletPage>
            )}
            {workspaceResolved && workspaceCaps.canViewWallet && activeNav === "Subscription" && (
              <WalletPage>
                <section className="page-panel subscription-panel">
                  <SectionErrorBoundary sectionName="Workspace Plans">
                    <WorkspacePlansCard
                      getToken={getStableAuthToken}
                      manualUpiEnabled={paymentConfig.enabled}
                      onJumpToManualUpi={() => changeSection("Wallet")}
                      onPlanChange={handleWorkspacePlanChange}
                      onNotify={notifyStableToast}
                      onCheckoutOrder={async (order) => {
                        const user = auth.currentUser;
                        if (!user) {
                          throw new Error("Please sign in again before upgrading.");
                        }
                        const token = await user.getIdToken();

                        if (order.provider === "cashfree_test" || order.provider === "cashfree_prod") {
                          if (!window.Cashfree) {
                            throw new Error("Cashfree checkout SDK is still loading. Please try again.");
                          }
                          const sessionId =
                            order.mode === "autopay" ? order.subsSessionId : order.paymentSessionId;
                          if (!sessionId) {
                            throw new Error("Cashfree checkout session was not initialized.");
                          }
                          const cf = window.Cashfree({
                            mode: order.provider === "cashfree_prod" ? "production" : "sandbox",
                          });
                          const cfOutcome =
                            order.mode === "autopay"
                              ? typeof cf.subscriptionsCheckout === "function"
                                ? await cf.subscriptionsCheckout({
                                    subsSessionId: sessionId,
                                    redirectTarget: "_modal",
                                  })
                                : (() => {
                                    throw new Error("Cashfree Subscriptions checkout SDK is unavailable.");
                                  })()
                              : await cf.checkout({
                                  paymentSessionId: sessionId,
                                  redirectTarget: "_modal",
                                });
                          if (cfOutcome?.error) {
                            throw new Error(
                              cfOutcome.error.message || "Cashfree sandbox checkout was cancelled.",
                            );
                          }
                          if (order.mode === "autopay" && order.subscriptionId) {
                            const verification = await fetchWithTimeout("/api/billing/plans", {
                              method: "POST",
                              headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
                              body: JSON.stringify({
                                action: "verify_plan_subscription",
                                planId: order.planId,
                                subscriptionId: order.subscriptionId,
                              }),
                            }, 15_000);
                            const parsedVerify = await readApiJson<{
                              balance?: number;
                              error?: string;
                              code?: string;
                            }>(verification);
                            if (!parsedVerify.ok) {
                              if (
                                verification.status === 400 &&
                                parsedVerify.data.code === "PAYMENT_NOT_CAPTURED"
                              ) {
                                notifyStableToast(
                                  "Complete UPI Autopay authorization in the Cashfree window. Your plan will activate once approved.",
                                  { type: "info" },
                                );
                                return;
                              }
                              const errMsg = sanitizeUiError(
                                parsedVerify.data.error,
                                "Cashfree Autopay mandate verification failed.",
                              );
                              setPaymentError(errMsg);
                              throw new Error(errMsg);
                            }
                            if (typeof parsedVerify.data.balance === "number") {
                              setBalance(parsedVerify.data.balance);
                            }
                            showToast(`${order.planName} Cashfree Autopay enabled.`);
                            void refreshWallet(token, false, true);
                            return;
                          }
                          if (!order.orderId) {
                            throw new Error("Cashfree order ID missing for verification.");
                          }
                          const verification = await fetchWithTimeout("/api/cashfree/verify", {
                            method: "POST",
                            headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
                            body: JSON.stringify({ orderId: order.orderId }),
                          }, 15_000);
                          const parsedVerify = await readApiJson<{ balance?: number; error?: string }>(verification);
                          if (!parsedVerify.ok || parsedVerify.data.balance === undefined) {
                            const errMsg = sanitizeUiError(
                              parsedVerify.data.error,
                              "Cashfree plan payment verification failed.",
                            );
                            setPaymentError(errMsg);
                            throw new Error(errMsg);
                          }
                          setBalance(parsedVerify.data.balance);
                          showToast(`${order.planName} activated and wallet credited.`);
                          void refreshWallet(token, false, true);
                          return;
                        }

                        if (!window.Razorpay || !order.keyId) {
                          throw new Error("Payment checkout is still loading. Please try again.");
                        }
                        await new Promise<void>((resolve, reject) => {
                          if (!window.Razorpay || !order.keyId) {
                            reject(new Error("Payment checkout unavailable."));
                            return;
                          }
                          const isAutopay = order.mode === "autopay" && Boolean(order.subscriptionId);
                          const checkout = new window.Razorpay({
                            key: order.keyId,
                            name: "LeadGlut",
                            description: isAutopay
                              ? `${order.planName} · Monthly Autopay`
                              : `${order.planName} Plan Upgrade`,
                            ...(isAutopay
                              ? { subscription_id: order.subscriptionId }
                              : {
                                  amount: order.amount,
                                  currency: order.currency,
                                  order_id: order.orderId,
                                }),
                            theme: { color: "#5b4cf5" },
                            handler: async (resp) => {
                              if (isAutopay) {
                                const verification = await fetchWithTimeout("/api/billing/plans", {
                                  method: "POST",
                                  headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
                                  body: JSON.stringify({
                                    action: "verify_plan_subscription",
                                    planId: order.planId,
                                    subscriptionId: resp.razorpay_subscription_id || order.subscriptionId,
                                    paymentId: resp.razorpay_payment_id,
                                    signature: resp.razorpay_signature,
                                  }),
                                }, 15_000);
                                const parsedVerify = await readApiJson<{ balance?: number; error?: string }>(verification);
                                if (!parsedVerify.ok) {
                                  const errMsg = sanitizeUiError(
                                    parsedVerify.data.error,
                                    "Autopay mandate verification failed.",
                                  );
                                  setPaymentError(errMsg);
                                  reject(new Error(errMsg));
                                  return;
                                }
                                if (typeof parsedVerify.data.balance === "number") {
                                  setBalance(parsedVerify.data.balance);
                                }
                                showToast(`${order.planName} Autopay enabled and wallet credited.`);
                                void refreshWallet(token, false, true);
                                resolve();
                                return;
                              }

                              const verification = await fetchWithTimeout("/api/razorpay/verify", {
                                method: "POST",
                                headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
                                body: JSON.stringify(resp),
                              }, 15_000);
                              const parsedVerify = await readApiJson<{ balance?: number; error?: string }>(verification);
                              if (!parsedVerify.ok || parsedVerify.data.balance === undefined) {
                                const errMsg = sanitizeUiError(
                                  parsedVerify.data.error,
                                  "Plan payment verification failed.",
                                );
                                setPaymentError(errMsg);
                                reject(new Error(errMsg));
                                return;
                              }
                              setBalance(parsedVerify.data.balance);
                              showToast(`${order.planName} activated and wallet credited.`);
                              void refreshWallet(token, false, true);
                              resolve();
                            },
                          });
                          checkout.open();
                        });
                      }}
                    />
                  </SectionErrorBoundary>
                </section>
              </WalletPage>
            )}
            {workspaceResolved && activeNav === "Settings" && (
              <SettingsPage>
                <section className="page-panel">
                  <div className="page-canvas-head settings-canvas-head">
                    <h1>Settings</h1>
                    <p className="eyebrow dashboard-header-subtitle">
                      Manage your profile, notifications, and workspace security.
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
                      {allowedSettingsTabs.includes("outreach") && (
                        <button
                          type="button"
                          role="tab"
                          aria-selected={settingsTab === "outreach"}
                          className={settingsTab === "outreach" ? "settings-tab macos-control active" : "settings-tab macos-control"}
                          onClick={() => setSettingsTab("outreach")}
                        >
                          Outreach
                        </button>
                      )}
                      {allowedSettingsTabs.includes("integrations") && (
                        <button
                          type="button"
                          role="tab"
                          aria-selected={settingsTab === "integrations"}
                          className={settingsTab === "integrations" ? "settings-tab macos-control active" : "settings-tab macos-control"}
                          onClick={() => setSettingsTab("integrations")}
                        >
                          Integrations
                        </button>
                      )}
                      {allowedSettingsTabs.includes("billing") && (
                        <button
                          type="button"
                          role="tab"
                          aria-selected={settingsTab === "billing"}
                          className={settingsTab === "billing" ? "settings-tab macos-control active" : "settings-tab macos-control"}
                          onClick={() => setSettingsTab("billing")}
                        >
                          {workspaceCaps.isSubAccount ? "Team Seat" : "Team & Security"}
                        </button>
                      )}
                    </div>
                  </div>
                  {settingsTab === "general" && (
                    <>
                    <div className="settings-grid">
                      <div className="settings-card macos-card">
                        <h3>Personal Details</h3>
                        <div className="profile-picker-row settings-avatar-row">
                          <span className="profile-avatar-preview" aria-hidden="true">
                            {renderProfileAvatar(34)}
                          </span>
                          <div className="profile-picker-copy">
                            <strong>Profile avatar</strong>
                            <input
                              ref={profileFileInputRef}
                              type="file"
                              accept="image/png,image/jpeg,image/webp,image/gif"
                              className="sr-only"
                              style={{ display: "none" }}
                              hidden
                              onChange={(event) => void handleProfilePhotoUpload(event)}
                            />
                            <div className="profile-picker-file-line">
                              <button
                                type="button"
                                className="choose-file-btn macos-control"
                                disabled={profileSaving}
                                onClick={() => profileFileInputRef.current?.click()}
                              >
                                Choose file
                              </button>
                              <span className="choose-file-status">
                                {profilePhotoUrl ? "Image uploaded" : "No file chosen"}
                              </span>
                            </div>
                            <div className="profile-picker-actions">
                              <button
                                type="button"
                                className="upload-picture-link"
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
                              {profileUploadProgress !== null && (
                                <button
                                  type="button"
                                  className="text-button macos-control profile-remove-button"
                                  onClick={() => profileUploadAbortRef.current?.()}
                                >
                                  Cancel upload
                                </button>
                              )}
                              {profileUploadProgress === null && profileUploadRetryPayload && (
                                <button
                                  type="button"
                                  className="text-button macos-control"
                                  onClick={() => void updateProfilePhoto(profileUploadRetryPayload)}
                                >
                                  Retry upload
                                </button>
                              )}
                            </div>
                            {profileUploadProgress !== null && (
                              <div className="upload-progress-row" role="status" aria-live="polite">
                                <progress
                                  className="upload-progress-bar"
                                  value={profileUploadProgress}
                                  max={100}
                                />
                                <span>{profileUploadProgress}%</span>
                              </div>
                            )}
                          </div>
                        </div>
                        <label>
                          Business Name
                          <div className="business-name-field">
                            <input
                              className={profileFieldErrors.businessName ? "macos-input input-invalid" : "macos-input"}
                              placeholder="LeadGlut Agency"
                              aria-invalid={Boolean(profileFieldErrors.businessName)}
                              aria-describedby={profileFieldErrors.businessName ? "profile-business-error" : undefined}
                              value={businessNameInput}
                              onChange={(event) => {
                                setBusinessNameInput(event.target.value);
                                if (profileFieldErrors.businessName) {
                                  setProfileFieldErrors((prev) => ({ ...prev, businessName: undefined }));
                                }
                              }}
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
                          {profileFieldErrors.businessName && (
                            <span id="profile-business-error" className="field-inline-error" role="alert">
                              {profileFieldErrors.businessName}
                            </span>
                          )}
                        </label>
                        <label>
                          Full Name
                          <input
                            className={profileFieldErrors.displayName ? "macos-input input-invalid" : "macos-input"}
                            aria-invalid={Boolean(profileFieldErrors.displayName)}
                            aria-describedby={profileFieldErrors.displayName ? "profile-name-error" : undefined}
                            value={profileNameInput}
                            onChange={(event) => {
                              setProfileNameInput(event.target.value);
                              if (profileFieldErrors.displayName) {
                                setProfileFieldErrors((prev) => ({ ...prev, displayName: undefined }));
                              }
                            }}
                            maxLength={80}
                          />
                          {profileFieldErrors.displayName && (
                            <span id="profile-name-error" className="field-inline-error" role="alert">
                              {profileFieldErrors.displayName}
                            </span>
                          )}
                        </label>
                        <label>
                          Email Address
                          <input
                            className="macos-input"
                            value={profileEmail}
                            readOnly
                          />
                        </label>
                        <div className="settings-phone-status-row">
                          <div>
                            <strong>Mobile Verification (+91)</strong>
                            <small>
                              {phoneVerified
                                ? `Verified: ${formatPhoneForDisplay(phoneE164)}`
                                : "Verify once via SMS OTP for +₹10 bonus on first ₹100+ recharge."}
                            </small>
                          </div>
                          {phoneVerified ? (
                            <span className="manual-upi-bonus-pill">
                              <CheckCircle2 size={13} aria-hidden="true" />
                              <span>Verified</span>
                            </span>
                          ) : (
                            <button
                              type="button"
                              className="wallet-verify-pill-btn macos-control"
                              onClick={() => {
                                setPhoneVerificationError("");
                                setPhonePopupTab("verify");
                                setPhonePopupOpen(true);
                              }}
                            >
                              <Smartphone size={13} aria-hidden="true" />
                              <span>Verify +91</span>
                            </button>
                          )}
                        </div>
                        {profileError && <p className="auth-error">{profileError}</p>}
                        <button
                          type="button"
                          className="primary-button macos-control settings-save-btn"
                          disabled={profileSaving}
                          onClick={() => void saveProfileDetails()}
                        >
                          {profileSaving ? "Saving…" : "Save changes"} <span>→</span>
                        </button>
                      </div>
                      <div className="settings-card macos-card">
                        <h3>Appearance &amp; Notifications</h3>
                        <span className="settings-sub-label">Theme Preference</span>
                        <ThemeModeSelector />
                        <span className="settings-sub-label" style={{ marginTop: 18 }}>Notifications</span>
                        <label className="toggle-row">
                          <span>
                            <strong>Lead alerts</strong>
                            <small>Get notified immediately when a new lead matches</small>
                          </span>
                          <input type="checkbox" defaultChecked />
                        </label>
                        <label className="toggle-row">
                          <span>
                            <strong>Weekly digest</strong>
                            <small>A summary of your weekly performance</small>
                          </span>
                          <input type="checkbox" defaultChecked />
                        </label>
                        <label className="toggle-row">
                          <span>
                            <strong>Product updates</strong>
                            <small>News and feature releases</small>
                          </span>
                          <input type="checkbox" />
                        </label>
                        <div className="settings-security-cta-block">
                          <div className="settings-security-head">
                            <strong>Account Security (2FA)</strong>
                            <span className="settings-recommended-pill">Recommended</span>
                          </div>
                          <button
                            type="button"
                            className="settings-2fa-trigger-btn macos-control"
                            onClick={() => setSettingsShowSecurityPanel((prev) => !prev)}
                          >
                            {settingsShowSecurityPanel
                              ? "Hide Security & 2FA Controls"
                              : "Enable Two-Factor Authentication"}
                          </button>
                        </div>
                      </div>
                    </div>
                    {settingsShowSecurityPanel && (
                      <div className="settings-grid" style={{ marginTop: 16 }}>
                        <TwoFactorSettingsCard />
                        <AccountCredentialsCard />
                      </div>
                    )}
                    </>
                  )}
                  {settingsTab === "billing" && (
                    <div className="settings-team-stack">
                      <SectionErrorBoundary sectionName="Team Seats">
                        <TeamManagementCard
                          members={teamMembers}
                          loading={teamLoading}
                          isSubAccount={workspaceContext.isSubAccount}
                          workspaceRole={workspaceContext.role}
                          ownerBusinessName={workspaceContext.ownerBusinessName}
                          onInvite={inviteTeamMember}
                          onResend={resendTeamInvite}
                          onRemove={revokeTeamMember}
                        />
                      </SectionErrorBoundary>
                      {workspaceCaps.canManageBilling && (
                        <SectionErrorBoundary sectionName="GST Billing">
                          <BillingGstinCard
                            key={`${billingCompany}-${billingGstin}`}
                            billingCompany={billingCompany}
                            gstin={billingGstin}
                            billingAddress={billingAddress}
                            saving={billingSaving}
                            onSave={saveBillingGstinDetails}
                          />
                        </SectionErrorBoundary>
                      )}
                    </div>
                  )}
                  {workspaceCaps.canManageTemplates && settingsTab === "outreach" && (() => {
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
                                <span>
                                  {activeWorkspacePlan.removeWhatsappBranding
                                    ? "White-Label WhatsApp Active"
                                    : "Default Footer"}
                                </span>
                                <strong>
                                  {activeWorkspacePlan.removeWhatsappBranding ? (
                                    <span className="inline-icon-text">
                                      <CheckCircle2 size={14} aria-hidden="true" /> {"No 'Powered by LeadGlut' footer"}
                                    </span>
                                  ) : (
                                    "Powered by LeadGlut"
                                  )}
                                </strong>
                                <small>
                                  {activeWorkspacePlan.removeWhatsappBranding
                                    ? `${activeWorkspacePlan.planId.toUpperCase()} Growth Plan removes LeadGlut branding automatically.`
                                    : (
                                      <>
                                        Appended on PayG ·{" "}
                                        <button
                                          type="button"
                                          className="inline-plan-link"
                                          onClick={() => changeSection("Wallet")}
                                        >
                                          Upgrade Growth Plan to remove →
                                        </button>
                                      </>
                                    )}
                                </small>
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
                                {renderWhatsAppTemplate(
                                  whatsappTemplate,
                                  sampleLead,
                                  activeWorkspacePlan.removeWhatsappBranding,
                                )}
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
                                    className={`panel-note sms-char-note${len > 450 ? " warn" : ""}`}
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
                  {(workspaceCaps.canManageIntegrations || workspaceCaps.isManager) && settingsTab === "integrations" && (
                    <div className="settings-integrations-grid">
                      {!workspaceCaps.canManageIntegrations && (
                        <div className="settings-card macos-card" role="note">
                          <span className="panel-kicker">Read-only channel view</span>
                          <p style={{ margin: "6px 0 0" }}>
                            Integration credentials and disconnect controls are restricted to the workspace owner.
                          </p>
                        </div>
                      )}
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
                                : whatsappState === "queued"
                                  ? "Queued for QR slot"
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
                            Once scanned, your WhatsApp link stays persisted across restarts and reloads until you manually unlink it here. New numbers automatically use safe Day 1-5 warm-up pacing (8 → 14 → 20/day).
                          </p>
                          <div className="integration-actions">
                            <button
                              type="button"
                              className="text-button macos-control"
                              onClick={() => void toggleChannelWarmup("whatsapp", !waWarmupBypass)}
                            >
                              {waWarmupBypass
                                ? "Warm-up Bypassed (20/day)"
                                : "Safe Warm-up Active · Tap for Aged SIM"}
                            </button>
                            <button
                              type="button"
                              className="primary-button macos-control"
                              disabled={whatsappConnected || whatsappConnecting}
                              onClick={connectWhatsApp}
                            >
                              {whatsappConnected
                                ? "WhatsApp connected"
                                : whatsappState === "queued"
                                  ? "Queued for QR…"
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
                              whatsappState === "queued" ||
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
                      <OutboundWebhooksCard
                        getToken={getStableAuthToken}
                        isSubAccount={workspaceContext.isSubAccount}
                        onNotify={notifyStableToast}
                      />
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
                  </motion.div>
                </AnimatePresence>
              </div>
            )}
          </section>
      </main>
      </StackRecedeStage>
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
                    <AlertTriangle size={15} className="inline-alert-icon" aria-hidden="true" />
                    <span>
                      Auto leads will only be found while your wallet has enough
                      balance. Keep money in your wallet to continue finding
                      leads.
                    </span>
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
                  style={{ backgroundColor: popup.backgroundColor || "#ffffff", borderColor: popup.accentColor || "#5b4cf5" }}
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
                      width={560}
                      height={220}
                      loading="lazy"
                      decoding="async"
                    />
                  )}
                  {popup.header && (
                    <span className="modal-kicker">{popup.header}</span>
                  )}
                  <h2>{popup.title}</h2>
                  <p>{popup.body}</p>
                  {popup.footer && <small>{popup.footer}</small>}
                  {popup.buttonText && (() => {
                    const safeButtonUrl = safeHttpUrl(popup.buttonUrl, {
                      fallback: "#",
                      allowRelativePath: true,
                    });
                    const opensExternal = safeButtonUrl !== "#" && !safeButtonUrl.startsWith("/");
                    return (
                      <a
                        className="primary-button popup-button"
                        style={{ backgroundColor: popup.accentColor || "#5b4cf5" }}
                        href={safeButtonUrl}
                        target={opensExternal ? "_blank" : undefined}
                        rel={opensExternal ? "noopener noreferrer" : undefined}
                      >
                        {popup.buttonText} <span>→</span>
                      </a>
                    );
                  })()}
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
                      <div className="connected-mark"><Check size={28} strokeWidth={2.5} /></div>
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
                          : whatsappState === "queued"
                            ? "Queued for QR slot"
                            : whatsappState === "disconnected" && whatsappError
                              ? "Connection failed"
                              : "Scan WhatsApp QR"}
                      </h2>
                      <p>
                        {whatsappQr || whatsappState === "qr"
                          ? "WhatsApp on your phone → Linked devices → Link a device, then scan this live WhatsApp QR."
                          : whatsappState === "queued"
                            ? whatsappError || "You are queued for a WhatsApp Web browser slot. Your QR will appear automatically."
                            : whatsappState === "disconnected" && whatsappError
                              ? whatsappError
                              : "Starting WhatsApp Web session. The real QR will appear here in a moment."}
                      </p>
                      {whatsappQr ? (
                        <div className="qr-shell">
                          <img
                            src={whatsappQr}
                            alt="Live WhatsApp Web pairing QR code"
                            width={220}
                            height={220}
                            loading="lazy"
                            decoding="async"
                          />
                        </div>
                      ) : (
                        <div className="qr-loading">
                          {whatsappState === "queued"
                            ? whatsappError || "Queued for WhatsApp Web slot…"
                            : whatsappState === "starting"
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
                        width={220}
                        height={220}
                        loading="lazy"
                        decoding="async"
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
                        {phoneOtpSent ? "Step 2 of 2 · Enter OTP" : "One-time mobile check · ₹10 Bonus"}
                      </span>
                      <h2 id="phone-verify-modal-title">
                        Verify your mobile number
                      </h2>
                      <p className="phone-popup-subtitle">
                        {phoneOtpSent
                          ? `Enter the 6-digit verification code sent by SMS to ${formatPhoneForDisplay(phoneInput)}.`
                          : "Verify your +91 number (optional) via SMS OTP to qualify for the one-time ₹10 bonus on your first ₹100+ recharge, or skip anytime."}
                      </p>

                      {renderPhoneVerificationFlow("modal")}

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
                          <div className="auth-provider-stack">
                            <button
                              type="button"
                              className="google-button"
                              disabled={phonePopupLoginLoading}
                              onClick={() =>
                                void loginFromPhonePopupWithSocial(
                                  createGoogleAuthProvider(),
                                  "Google",
                                )
                              }
                            >
                              <span className="google-mark">G</span>
                              <span>Continue with Google</span>
                            </button>
                            <button
                              type="button"
                              className="facebook-button"
                              disabled={phonePopupLoginLoading}
                              onClick={() =>
                                void loginFromPhonePopupWithSocial(
                                  createFacebookAuthProvider(),
                                  "Facebook",
                                )
                              }
                            >
                              <span className="facebook-mark">f</span>
                              <span>Continue with Facebook</span>
                            </button>
                            <button
                              type="button"
                              className="google-button passkey-button"
                              disabled={phonePopupLoginLoading}
                              onClick={() => void loginFromPhonePopupWithPasskey()}
                            >
                              <span className="passkey-mark" aria-hidden="true">
                                <svg
                                  width="15"
                                  height="15"
                                  viewBox="0 0 24 24"
                                  fill="none"
                                  stroke="currentColor"
                                  strokeWidth="2"
                                  strokeLinecap="round"
                                  strokeLinejoin="round"
                                >
                                  <circle cx="7.5" cy="15.5" r="4.5" />
                                  <path d="m21 2-9.6 9.6" />
                                  <path d="m15.5 7.5 2.5 2.5" />
                                </svg>
                              </span>
                              <span>Sign in with Passkey (Touch ID / Device)</span>
                            </button>
                          </div>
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
                          {phonePopupLoginOtpSentTo && (
                            <p className="admin-help" style={{ marginBottom: 8 }}>
                              Sent 6-digit login code to <strong>{phonePopupLoginOtpSentTo}</strong>.
                            </p>
                          )}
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
                                setPhonePopupLoginChallengePhone("");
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
            <LeadCrmModal
              key={crmModalLead?.id || "closed-crm"}
              lead={crmModalLead}
              saving={crmSaving}
              conflict={crmConflict}
              onDismissConflict={() => setCrmConflict(null)}
              onClose={() => {
                setCrmConflict(null);
                closeCrmModal(true);
              }}
              onSave={saveLeadCrmUpdate}
            />
            <LeadAuditQuoteModal
              key={auditQuoteLead?.id || "closed-audit-quote"}
              lead={auditQuoteLead}
              getToken={async () => (await auth.currentUser?.getIdToken()) ?? null}
              onClose={() => setAuditQuoteLead(null)}
              onNotify={(msg) => showToast(msg)}
              onUpdated={(patch) => {
                if (!auditQuoteLead?.id) return;
                setSavedLeads((cur) =>
                  cur.map((item) => (item?.id === auditQuoteLead.id ? { ...item, ...patch } : item)),
                );
              }}
            />
            <LeadInboxModal
              key={inboxModalLead?.id || "closed-inbox"}
              lead={inboxModalLead}
              getToken={async () => (await auth.currentUser?.getIdToken()) ?? null}
              onClose={() => setInboxModalLead(null)}
              onNotify={(msg) => showToast(msg)}
              onUpdated={(patch) => {
                if (!inboxModalLead?.id) return;
                setSavedLeads((cur) =>
                  cur.map((item) => (item?.id === inboxModalLead.id ? { ...item, ...patch } : item)),
                );
              }}
            />
            {workspaceResolved && pendingInvites.length > 0 && (() => {
              const activeInvite = pendingInvites[0];
              return (
                <div className="modal-backdrop team-invite-modal-backdrop" role="presentation">
                  <div
                    className="whatsapp-modal team-invite-modal"
                    role="dialog"
                    aria-modal="true"
                    aria-labelledby="pending-invite-title"
                  >
                    <span className="modal-kicker">
                      Team Invitation {pendingInvites.length > 1 ? `(1 of ${pendingInvites.length})` : ""}
                    </span>
                    <h2 id="pending-invite-title">
                      Join {activeInvite.workspaceName}?
                    </h2>
                    <p>
                      <strong>{activeInvite.inviterName || activeInvite.inviterEmail || "Workspace owner"}</strong>
                      {activeInvite.inviterEmail ? ` (${activeInvite.inviterEmail})` : ""} invited{" "}
                      <strong>{activeInvite.memberEmail}</strong> as a{" "}
                      <strong>{activeInvite.role.toUpperCase()}</strong>.
                    </p>
                    <div className="team-invite-scope-box">
                      {activeInvite.role === "telecaller" ? (
                        <p>
                          Telecaller access restricts your view to leads explicitly assigned to you and CRM outreach tools inside their workspace. Your personal workspace and wallet stay hidden while joined.
                        </p>
                      ) : (
                        <p>
                          Manager access lets you discover leads, assign saved leads, and run workspace campaigns. Billing and wallet remain restricted to the owner.
                        </p>
                      )}
                      <small>
                        Nothing changes unless you accept. Expires{" "}
                        {new Date(activeInvite.expiresAt).toLocaleDateString("en-IN")}.
                      </small>
                    </div>
                    {inviteActionError && (
                      <p className="inline-field-error" role="alert">
                        {inviteActionError}
                      </p>
                    )}
                    <div className="team-invite-actions">
                      <button
                        type="button"
                        className="primary-button macos-control"
                        disabled={inviteActionBusy !== null}
                        onClick={() => void respondToPendingInvite(activeInvite.id, "accept")}
                      >
                        {inviteActionBusy === "accept" ? "Accepting…" : "Accept & Join Workspace"}
                      </button>
                      <button
                        type="button"
                        className="text-button macos-control danger-text-btn"
                        disabled={inviteActionBusy !== null}
                        onClick={() => void respondToPendingInvite(activeInvite.id, "decline")}
                      >
                        {inviteActionBusy === "decline" ? "Declining…" : "Decline Invite"}
                      </button>
                      <button
                        type="button"
                        className="text-button macos-control"
                        disabled={inviteActionBusy !== null}
                        onClick={() => setSignOutConfirmOpen(true)}
                      >
                        Sign out
                      </button>
                    </div>
                  </div>
                </div>
              );
            })()}
            <CommandPaletteModal
              open={commandPaletteOpen}
              onClose={() => setCommandPaletteOpen(false)}
              commands={[
                { id: "nav-overview", label: "Go to Overview", group: "Navigate", keywords: "home dashboard", shortcut: "1", onSelect: () => changeSection("Overview") },
                ...(workspaceCaps.canDiscoverLeads
                  ? [{ id: "nav-find", label: "Find new leads", group: "Navigate", keywords: "discover search", shortcut: "2", onSelect: () => changeSection("Find leads") }]
                  : []),
                { id: "nav-saved", label: "Open Saved Leads & CRM", group: "Navigate", keywords: "crm saved pipeline", shortcut: "3", onSelect: () => changeSection("Saved leads") },
                ...(workspaceCaps.canManageTemplates
                  ? [{ id: "nav-outreach", label: "Open Outreach & Templates", group: "Navigate", keywords: "whatsapp sms email", onSelect: () => openSettingsOutreach("whatsapp") }]
                  : []),
                ...(workspaceCaps.canViewWallet
                  ? [
                      { id: "nav-wallet", label: "Open Wallet & Billing", group: "Navigate", keywords: "upi topup gst invoice", onSelect: () => changeSection("Wallet") },
                      { id: "nav-referral", label: "Open Refer & Earn", group: "Navigate", keywords: "invite bonus referral", onSelect: () => changeSection("Refer & Earn") },
                      { id: "nav-subscription", label: "Open Subscription & Plans", group: "Navigate", keywords: "upgrade growth scale plans", onSelect: () => changeSection("Subscription") },
                    ]
                  : []),
                { id: "nav-settings", label: "Open Settings & Security", group: "Navigate", keywords: "security 2fa passkey", onSelect: () => changeSection("Settings") },
                { id: "act-refresh", label: "Refresh workspace leads", group: "Actions", keywords: "sync reload", onSelect: () => void refreshWorkspaceLeads(undefined, true) },
                { id: "act-queue", label: "Open Outreach Queue Monitor", group: "Actions", keywords: "pause resume jobs", onSelect: () => { setQueueModalOpen(true); void refreshQueueSummary(); } },
                { id: "act-help", label: "Contact support", group: "Actions", keywords: "help", onSelect: openHelp },
                { id: "act-signout", label: "Sign out", group: "Account", keywords: "logout", onSelect: () => setSignOutConfirmOpen(true) },
              ]}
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
            <IdleTimeoutWatcher
              enabled={Boolean(auth.currentUser)}
              timeoutMs={USER_IDLE_TIMEOUT_MS}
              label="LeadGlut workspace"
              onSaveDraft={() => {
                saveLocalDraft("dashboard", auth.currentUser?.uid, {
                  whatsappTemplate,
                  smsTemplateBody,
                  emailTemplateSubject,
                  emailTemplateBody,
                  discoveryCategory,
                  discoveryCity,
                  businessNameInput,
                  profileNameInput,
                });
              }}
              onIdleLogout={signOut}
            />
    </>
  );
}
