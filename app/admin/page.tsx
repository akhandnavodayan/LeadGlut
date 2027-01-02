"use client";

import { FormEvent, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  BarChart3,
  Bell,
  Check,
  CreditCard,
  Database,
  Flag,
  IndianRupee,
  LogOut,
  Mail,
  Megaphone,
  QrCode,
  Smartphone,
  Sparkles,
  Tag,
  TrendingUp,
  Users,
  Wallet as WalletLucideIcon,
  Wrench,
} from "lucide-react";
import {
  onAuthStateChanged,
  signOut,
  User,
} from "firebase/auth";
import { auth, createGoogleAuthProvider, signInWithSocialPopup } from "../../lib/firebase";
import { isPopupDismissedCode, mapSocialAuthError } from "../../lib/auth-error-copy";
import { BrandMark } from "../../components/BrandGlyphs";
import { ActionFeedback } from "../../components/ActionFeedback";
import { ThemeToggleButton } from "../../components/ThemeToggle";
import { pushAppToast } from "../../components/ToastViewport";
import { DEFAULT_APP_PRICING, type PlanTierId } from "../../lib/pricing-config-shared";
import type { ManualUpiRequestDto } from "../../lib/manual-upi-store";
import {
  DEFAULT_FEATURE_FLAGS,
  FEATURE_FLAG_LABELS,
  type FeatureFlagKey,
  type FeatureFlagsMap,
} from "../../lib/feature-flags-shared";
import type { TrackedErrorEvent } from "../../lib/error-tracker";
import { fetchWithTimeout, readApiJson, sanitizeUiError } from "../../lib/safe-fetch";
import { SEARCH_DEBOUNCE_MS, createDebouncedAbortSearch } from "../../lib/debounced-search";
import { compressImageToWebp } from "../../lib/image-compression";
import { ADMIN_IDLE_TIMEOUT_MS } from "../../lib/idle-session-core";
import {
  IdleTimeoutWatcher,
  clearLocalDraft,
  loadLocalDraft,
  saveLocalDraft,
} from "../../components/IdleTimeoutWatcher";

function getTimeGreeting(hour = new Date().getHours()) {
  if (hour < 5) return "Good night";
  if (hour < 12) return "Good morning";
  if (hour < 17) return "Good afternoon";
  if (hour < 21) return "Good evening";
  return "Good night";
}

type AdminOtpSenderSessionStatus = {
  status: string;
  state: string;
  linked: boolean;
  phoneLabel: string | null;
  qrDataUrl: string | null;
  authStep: string | null;
  authPrompt: string | null;
  hasCodeInput: boolean;
  maskedSender?: string | null;
  isActive?: boolean;
};

type AdminOtpSenderSummary = {
  configured: boolean;
  source: "db" | "env" | "none";
  maskedSender: string | null;
  senderKey: string | null;
  isAdminSession: boolean;
  connectionStatus: string;
  state: string;
  linked: boolean;
  phoneLabel: string | null;
  updatedBy: string | null;
  updatedAt: string | null;
  adminSession: AdminOtpSenderSessionStatus;
  availableSenders: Array<{
    senderKey: string;
    maskedSender: string | null;
    phoneLabel: string | null;
    linked: boolean;
    lastConnectedAt: string | null;
    isAdminSession: boolean;
    isActive: boolean;
  }>;
};

type AdminData = {
  settings: {
    welcomeBonus: number;
    leadPrice: number;
    minRechargeInr?: number;
    planPricing?: Record<PlanTierId, { priceInr: number; creditsInr: number }>;
    maintenance?: {
      fullWebsite: boolean;
      blockLogin: boolean;
      blockDashboard: boolean;
      blockNewUsers: boolean;
      message: string;
    };
  };
  coupons: Array<{
    id: string;
    code: string;
    discountPercent?: number;
    creditAmount?: number;
    uses?: number;
    maxUses?: number;
    expiresAt?: string | null;
    active?: boolean;
  }>;
  leads: Array<Record<string, unknown> & { id: string }>;
  stats: {
    leads: number;
    users: number;
    coupons: number;
    walletBalance: number;
    todayTopup: number;
    activeUsers: number;
    inactiveWeek: number;
    inactiveMonth: number;
    phoneVerifiedUsers?: number;
    paidUsers?: number;
    readyToNudgeUsers?: number;
    topSources?: Array<{ source: string; count: number }>;
  };
  quotaDegraded?: boolean;
  monthlyReport: Array<{
    month: string;
    topup: number;
    leadPurchases: number;
    promoCredits: number;
    newUsers: number;
  }>;
  contactMessages: Array<{
    id: string;
    name: string;
    email: string;
    subject: string;
    message: string;
    status?: string;
    createdAt?: unknown;
  }>;
  popups: Array<{
    id: string;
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
    type: string;
    active?: boolean;
  }>;
  users: Array<{
    uid: string;
    email: string;
    displayName: string;
    walletBalance: number;
    blockedUntil?: unknown;
    permanentlyBlocked?: boolean;
    phoneVerified?: boolean;
    topupCount?: number;
    acquisitionSource?: string;
    acquisitionLandingPath?: string;
    history: Array<{
      id: string;
      type?: string;
      amount?: number;
      leadName?: string | null;
      note?: string | null;
      coupon?: string | null;
      createdAtIso?: string | null;
      createdAt?: { seconds?: number; _seconds?: number };
    }>;
  }>;
  featureFlags?: FeatureFlagsMap;
  trackedErrors?: TrackedErrorEvent[];
  deadLetterJobs?: Array<{
    id: string;
    sourceQueue: string;
    sourceJobId: string;
    userId: string | null;
    payload: Record<string, unknown>;
    errorMessage: string;
    attemptCount: number;
    replayCount: number;
    status: string;
    createdAt: string | null;
    updatedAt: string | null;
    replayedAt: string | null;
  }>;
  auditLogs?: Array<{
    id: string;
    seq: number;
    ts: string;
    actorUid: string;
    actorRole: string;
    action: string;
    targetType: string;
    targetId: string;
    ip: string;
    status: string;
    entryHash: string;
  }>;
  auditIntegrity?: {
    valid: boolean;
    count: number;
    brokenIndex: number | null;
    reason: string | null;
  };
};

const emptyData: AdminData = {
  settings: {
    welcomeBonus: 10,
    leadPrice: 1,
    minRechargeInr: DEFAULT_APP_PRICING.minRechargeInr,
    planPricing: {
      starter: { ...DEFAULT_APP_PRICING.planPricing.starter },
      pro: { ...DEFAULT_APP_PRICING.planPricing.pro },
      agency: { ...DEFAULT_APP_PRICING.planPricing.agency },
    },
  },
  coupons: [],
  leads: [],
  popups: [],
  users: [],
  featureFlags: { ...DEFAULT_FEATURE_FLAGS },
  trackedErrors: [],
  deadLetterJobs: [],
  auditLogs: [],
  auditIntegrity: { valid: true, count: 0, brokenIndex: null, reason: null },
  stats: {
    leads: 0,
    users: 0,
    coupons: 0,
    walletBalance: 0,
    todayTopup: 0,
    activeUsers: 0,
    inactiveWeek: 0,
    inactiveMonth: 0,
  },
  monthlyReport: [],
  contactMessages: [],
};

export default function AdminPage() {
  const [data, setData] = useState<AdminData>(emptyData);
  const [flagSavingKey, setFlagSavingKey] = useState<string | null>(null);
  const [errorBusyId, setErrorBusyId] = useState<string | null>(null);
  const [errorBulkBusy, setErrorBulkBusy] = useState<"" | "old_versions" | "all">("");
  const [errorFilter, setErrorFilter] = useState<"open" | "resolved" | "all">("open");
  const [nudgeCouponCode, setNudgeCouponCode] = useState("");
  const [nudgeBusy, setNudgeBusy] = useState(false);
  const [showReadyToNudgeOnly, setShowReadyToNudgeOnly] = useState(false);
  const [loginError, setLoginError] = useState("");
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(false);
  const [actionFeedback, setActionFeedback] = useState<"idle" | "loading" | "success" | "error">("idle");
  const [importText, setImportText] = useState("");
  const [singleLead, setSingleLead] = useState({
    businessName: "",
    phone: "",
    city: "",
    category: "",
    email: "",
    website: "",
    instagram: "",
  });
  const [coupon, setCoupon] = useState({
    code: "",
    discountPercent: "10",
    creditAmount: "0",
    maxUses: "0",
    expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10),
  });
  const [authUser, setAuthUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [popup, setPopup] = useState({
    title: "",
    header: "",
    body: "",
    footer: "",
    imageUrl: "",
    buttonText: "",
    buttonUrl: "",
    duration: 0,
    backgroundColor: "#ffffff",
    accentColor: "#5b4cf5",
    type: "style-1",
  });
  const [editingPopupId, setEditingPopupId] = useState<string | null>(null);
  const [popupImageName, setPopupImageName] = useState("");
  const [maintenance, setMaintenance] = useState({
    fullWebsite: false,
    blockLogin: false,
    blockDashboard: false,
    blockNewUsers: false,
    message: "We are making a few improvements. Please check back soon.",
  });
  const [selectedUserId, setSelectedUserId] = useState("");
  const [userSearch, setUserSearch] = useState("");
  const [debouncedUserSearch, setDebouncedUserSearch] = useState("");
  const [promoAmount, setPromoAmount] = useState("10");
  const [promoNote, setPromoNote] = useState("");
  const [userPopup, setUserPopup] = useState({
    title: "",
    header: "",
    body: "",
    footer: "",
    imageUrl: "",
    buttonText: "",
    buttonUrl: "",
    duration: 0,
    backgroundColor: "#ffffff",
    accentColor: "#5b4cf5",
    type: "style-1",
  });
  const [userPopupImageName, setUserPopupImageName] = useState("");
  const [pushNotification, setPushNotification] = useState({
    title: "",
    body: "",
    imageUrl: "",
    buttonUrl: "",
  });
  const [activeSection, setActiveSection] = useState("users");
  const [userModalTab, setUserModalTab] = useState<
    "access" | "promo" | "popup" | "history"
  >("access");
  const [manualUpiRequests, setManualUpiRequests] = useState<ManualUpiRequestDto[]>([]);
  const [manualUpiCounts, setManualUpiCounts] = useState({ all: 0, pending: 0, approved: 0, rejected: 0 });
  const [manualUpiFilter, setManualUpiFilter] = useState<"pending" | "approved" | "rejected" | "all">("pending");
  const [manualUpiSearch, setManualUpiSearch] = useState("");
  const [manualUpiLoading, setManualUpiLoading] = useState(false);
  const [manualUpiDecisionBusyId, setManualUpiDecisionBusyId] = useState<string | null>(null);
  const [manualUpiApproveTarget, setManualUpiApproveTarget] = useState<ManualUpiRequestDto | null>(null);
  const [manualUpiRejectTarget, setManualUpiRejectTarget] = useState<ManualUpiRequestDto | null>(null);
  const [manualUpiRejectReason, setManualUpiRejectReason] = useState("");
  const [manualUpiPreviewUrl, setManualUpiPreviewUrl] = useState<string | null>(null);
  const [otpSender, setOtpSender] = useState<AdminOtpSenderSummary | null>(null);
  const [otpSenderLoading, setOtpSenderLoading] = useState(false);
  const [otpSenderBusy, setOtpSenderBusy] = useState(false);
  const [otpSenderPairing, setOtpSenderPairing] = useState(false);
  const [otpSenderError, setOtpSenderError] = useState("");
  const [otpSenderEmail, setOtpSenderEmail] = useState("");
  const [otpSenderPassword, setOtpSenderPassword] = useState("");
  const [otpSenderCode, setOtpSenderCode] = useState("");
  const [otpSenderTestPhone, setOtpSenderTestPhone] = useState("");
  const [otpSenderTestStatus, setOtpSenderTestStatus] = useState("");
  const loadDataPromiseRef = useRef<Promise<boolean> | null>(null);
  const lastAdminLoadedAtRef = useRef<number>(0);
  const loadDataRef = useRef<(force?: boolean) => Promise<boolean>>(async () => false);

  const request = async (payload?: Record<string, unknown>, showFeedback = true) => {
    const user = auth.currentUser;
    if (!user) throw new Error("Please sign in as an admin.");
    if (showFeedback && payload) setActionFeedback("loading");
    try {
      const token = await user.getIdToken();
      const response = await fetchWithTimeout("/api/admin", {
        method: payload ? "POST" : "GET",
        headers: {
          Authorization: `Bearer ${token}`,
          ...(payload ? { "Content-Type": "application/json" } : {}),
        },
        body: payload ? JSON.stringify(payload) : undefined,
      }, 10_000);
      const parsed = await readApiJson<AdminData>(response);
      if (!parsed.ok) {
        const err = new Error(sanitizeUiError(parsed.data.error, "Admin request failed."));
        Object.assign(err, { status: parsed.status });
        throw err;
      }
      if (showFeedback && payload) {
        setActionFeedback("success");
        window.setTimeout(() => setActionFeedback("idle"), 1200);
      }
      return parsed.data as AdminData & { error?: string; message?: string };
    } catch (error) {
      if (showFeedback && payload) {
        setActionFeedback("error");
        window.setTimeout(() => setActionFeedback("idle"), 1800);
      }
      throw error;
    }
  };

  const loadManualUpi = async (
    statusOverride = manualUpiFilter,
    queryOverride = manualUpiSearch,
  ) => {
    const user = auth.currentUser;
    if (!user) return;
    setManualUpiLoading(true);
    try {
      const token = await user.getIdToken();
      const params = new URLSearchParams({ status: statusOverride, limit: "100" });
      if (queryOverride.trim()) params.set("q", queryOverride.trim());
      const res = await fetchWithTimeout(
        `/api/admin/manual-upi?${params.toString()}`,
        { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" },
        10_000,
      );
      const parsed = await readApiJson<{
        requests?: ManualUpiRequestDto[];
        counts?: { all: number; pending: number; approved: number; rejected: number };
      }>(res);
      if (parsed.ok) {
        if (Array.isArray(parsed.data.requests)) setManualUpiRequests(parsed.data.requests);
        if (parsed.data.counts) setManualUpiCounts(parsed.data.counts);
      }
    } catch {
      // Optional refresh
    } finally {
      setManualUpiLoading(false);
    }
  };

  const decideManualUpi = async (
    reqItem: ManualUpiRequestDto,
    action: "approve" | "reject",
    reason?: string,
  ) => {
    const user = auth.currentUser;
    if (!user || manualUpiDecisionBusyId) return;
    setManualUpiDecisionBusyId(reqItem.id);
    setActionFeedback("loading");
    try {
      const token = await user.getIdToken();
      const res = await fetchWithTimeout(
        `/api/admin/manual-upi/${encodeURIComponent(reqItem.id)}/decision`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            action,
            ...(action === "reject" && reason ? { rejectionReason: reason } : {}),
          }),
        },
        15_000,
      );
      const parsed = await readApiJson<{
        ok?: boolean;
        credited?: boolean;
        balance?: number | null;
        firstRechargeBonusGranted?: boolean;
        request?: ManualUpiRequestDto;
      }>(res);
      if (!parsed.ok) {
        throw new Error(parsed.data.error || "Decision failed.");
      }
      setManualUpiApproveTarget(null);
      setManualUpiRejectTarget(null);
      setManualUpiRejectReason("");
      await Promise.all([loadManualUpi(manualUpiFilter, manualUpiSearch), loadData(true)]);
      setActionFeedback("success");
      window.setTimeout(() => setActionFeedback("idle"), 1200);
      pushAppToast({
        type: "success",
        message:
          action === "approve"
            ? `Approved ₹${reqItem.amountInr} (UTR ${reqItem.utr})${parsed.data.firstRechargeBonusGranted ? " + ₹10 bonus" : ""}.`
            : `Rejected UTR ${reqItem.utr}.`,
      });
    } catch (error) {
      setActionFeedback("error");
      window.setTimeout(() => setActionFeedback("idle"), 1800);
      pushAppToast({
        type: "error",
        message: sanitizeUiError(error, "Could not save manual UPI decision."),
      });
    } finally {
      setManualUpiDecisionBusyId(null);
    }
  };

  const loadOtpSender = async (poll = false) => {
    const user = auth.currentUser;
    if (!user) return;
    setOtpSenderLoading(true);
    try {
      const token = await user.getIdToken();
      const res = await fetchWithTimeout(
        `/api/admin/otp-sender${poll ? "?poll=1" : ""}`,
        { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" },
        18_000,
      );
      const parsed = await readApiJson<AdminOtpSenderSummary>(res);
      if (!parsed.ok) {
        throw new Error(parsed.data.error || "Could not load OTP SMS sender.");
      }
      setOtpSender(parsed.data as AdminOtpSenderSummary);
      setOtpSenderError("");
      if (parsed.data.adminSession?.linked || parsed.data.adminSession?.state === "ready") {
        setOtpSenderPairing(false);
      }
    } catch (error) {
      setOtpSenderError(sanitizeUiError(error, "Could not load OTP SMS sender status."));
    } finally {
      setOtpSenderLoading(false);
    }
  };

  const runOtpSenderAction = async (payload: Record<string, unknown>, successMsg?: string) => {
    const user = auth.currentUser;
    if (!user || otpSenderBusy) return;
    setOtpSenderBusy(true);
    setOtpSenderError("");
    setOtpSenderTestStatus("");
    setActionFeedback("loading");
    try {
      const token = await user.getIdToken();
      const res = await fetchWithTimeout(
        "/api/admin/otp-sender",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify(payload),
        },
        26_000,
      );
      const parsed = await readApiJson<AdminOtpSenderSummary & { message?: string }>(res);
      if (!parsed.ok) {
        throw new Error(parsed.data.error || "OTP sender action failed.");
      }
      if (typeof parsed.data.configured === "boolean") {
        setOtpSender(parsed.data as AdminOtpSenderSummary);
      }
      if (payload.action === "pair_start") {
        setOtpSenderPairing(true);
      } else if (
        payload.action === "disconnect" ||
        parsed.data.adminSession?.linked ||
        parsed.data.adminSession?.state === "ready"
      ) {
        setOtpSenderPairing(false);
      }
      if (payload.action === "pair_step") {
        setOtpSenderPassword("");
        setOtpSenderCode("");
      }
      if (payload.action === "test_send" && parsed.data.message) {
        setOtpSenderTestStatus(parsed.data.message);
      }
      setActionFeedback("success");
      window.setTimeout(() => setActionFeedback("idle"), 1200);
      if (successMsg || parsed.data.message) {
        pushAppToast({ type: "success", message: successMsg || parsed.data.message || "Updated OTP sender." });
      }
    } catch (error) {
      setActionFeedback("error");
      window.setTimeout(() => setActionFeedback("idle"), 1800);
      const msg = sanitizeUiError(error, "OTP sender action failed.");
      setOtpSenderError(msg);
      pushAppToast({ type: "error", message: msg });
    } finally {
      setOtpSenderBusy(false);
    }
  };

  useEffect(() => {
    if (!authUser || activeSection !== "otp_sender" || !otpSenderPairing) return;
    const timer = window.setInterval(() => {
      void loadOtpSender(true);
    }, 3000);
    return () => window.clearInterval(timer);
  }, [authUser, activeSection, otpSenderPairing]);

  const loadData = async (force = false) => {
    if (!force && loadDataPromiseRef.current) {
      return loadDataPromiseRef.current;
    }
    if (!force && Date.now() - lastAdminLoadedAtRef.current < 10_000 && authUser) {
      return true;
    }
    const run = (async () => {
      try {
        const loaded = (await request(undefined, false)) as AdminData;
        lastAdminLoadedAtRef.current = Date.now();
        setData(loaded);
        if (loaded.settings.maintenance)
          setMaintenance(loaded.settings.maintenance);
        setLoginError(
          loaded.quotaDegraded
            ? "Running with MongoDB/cached fallback because Firestore read quota is temporarily busy."
            : "",
        );
        void loadManualUpi();
        void loadOtpSender(false);
        return true;
      } catch (error) {
        const message = sanitizeUiError(error, "Admin data could not be loaded.");
        const status = error && typeof error === "object" && "status" in error ? Number(error.status) : 0;
        setLoginError(message);
        if (message === "Admin access is required." || status === 403 || status === 401) {
          await signOut(auth);
          setAuthUser(null);
          return false;
        }
        return Boolean(auth.currentUser);
      } finally {
        loadDataPromiseRef.current = null;
      }
    })();
    loadDataPromiseRef.current = run;
    return run;
  };
  loadDataRef.current = loadData;

  useEffect(() => {
    const allowed = new Set([
      "users",
      "reports",
      "messages",
      "maintenance",
      "flags",
      "errors",
      "manual_upi",
      "wallet",
      "coupons",
      "push",
      "popups",
      "leads",
    ]);
    const syncSectionFromUrl = () => {
      const section = new URLSearchParams(window.location.search).get("section");
      if (section && allowed.has(section)) {
        setActiveSection(section);
      }
    };
    syncSectionFromUrl();
    window.addEventListener("popstate", syncSectionFromUrl);
    return () => window.removeEventListener("popstate", syncSectionFromUrl);
  }, []);

  useEffect(() => {
    let mounted = true;
    const authReadyRef = { current: false };
    const safetyTimer = window.setTimeout(() => {
      if (!mounted || authReadyRef.current) return;
      if (auth.currentUser) {
        setAuthUser(auth.currentUser);
      }
      authReadyRef.current = true;
      setAuthReady(true);
    }, 6000);
    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      if (!mounted) return;
      setAuthReady(false);
      if (!user) {
        window.clearTimeout(safetyTimer);
        authReadyRef.current = true;
        setAuthUser(null);
        setAuthReady(true);
        return;
      }
      const allowed = await loadDataRef.current();
      if (!mounted) return;
      window.clearTimeout(safetyTimer);
      if (allowed) {
        setAuthUser(user);
        const restoredDraft = loadLocalDraft<{
          importText?: string;
          promoNote?: string;
          popup?: typeof popup;
          pushNotification?: typeof pushNotification;
        }>("admin", user.uid);
        if (restoredDraft?.data) {
          if (typeof restoredDraft.data.importText === "string" && restoredDraft.data.importText) {
            setImportText(restoredDraft.data.importText);
          }
          if (typeof restoredDraft.data.promoNote === "string" && restoredDraft.data.promoNote) {
            setPromoNote(restoredDraft.data.promoNote);
          }
          if (restoredDraft.data.popup?.title || restoredDraft.data.popup?.body) {
            setPopup(restoredDraft.data.popup);
          }
          if (restoredDraft.data.pushNotification?.title || restoredDraft.data.pushNotification?.body) {
            setPushNotification(restoredDraft.data.pushNotification);
          }
          clearLocalDraft("admin", user.uid);
          pushAppToast({ type: "info", message: "Restored your unsaved admin draft." });
        }
      }
      authReadyRef.current = true;
      setAuthReady(true);
    });
    return () => {
      mounted = false;
      window.clearTimeout(safetyTimer);
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    const handleClick = (event: MouseEvent) => {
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
    document.addEventListener("click", handleClick);
    return () => document.removeEventListener("click", handleClick);
  }, []);

  const userSearchMountedRef = useRef(false);
  const adminSearchDebouncerRef = useRef<ReturnType<typeof createDebouncedAbortSearch<AdminData | null>> | null>(null);

  useEffect(() => {
    const controller = createDebouncedAbortSearch<AdminData | null>({
      delayMs: SEARCH_DEBOUNCE_MS,
      fetcher: async (query, signal) => {
        setDebouncedUserSearch(query);
        const user = auth.currentUser;
        if (!user) return null;
        const token = await user.getIdToken();
        if (signal.aborted) return null;
        const url = `/api/admin?limit=100${query ? `&q=${encodeURIComponent(query)}` : ""}`;
        const response = await fetchWithTimeout(
          url,
          { headers: { Authorization: `Bearer ${token}` }, signal },
          10_000,
        );
        const parsed = await readApiJson<AdminData>(response);
        if (!parsed.ok || !parsed.data) return null;
        return parsed.data as AdminData;
      },
      onResult: (loaded) => {
        if (loaded) setData(loaded);
      },
    });
    adminSearchDebouncerRef.current = controller;
    return () => controller.cancel();
  }, []);

  useEffect(() => {
    if (!userSearchMountedRef.current) {
      userSearchMountedRef.current = true;
      return;
    }
    adminSearchDebouncerRef.current?.trigger(userSearch);
  }, [userSearch]);

  useEffect(() => {
    if (!authUser) return;
    const timer = window.setTimeout(() => {
      void loadManualUpi(manualUpiFilter, manualUpiSearch);
    }, 220);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authUser, manualUpiFilter, manualUpiSearch]);

  const login = async (event: FormEvent) => {
    event.preventDefault();
    setLoading(true);
    setLoginError("");
    setActionFeedback("loading");
    try {
      await signInWithSocialPopup(createGoogleAuthProvider());
      setLoginError("");
      await loadData(false);
      setActionFeedback("success");
      window.setTimeout(() => setActionFeedback("idle"), 1200);
    } catch (error) {
      const code = error && typeof error === "object" && "code" in error
        ? String(error.code)
        : "";
      setLoginError(
        code
          ? mapSocialAuthError(
              code,
              "Google",
              sanitizeUiError(error, "Google sign-in failed."),
            )
          : sanitizeUiError(error, "Google sign-in failed."),
      );
      setActionFeedback(isPopupDismissedCode(code) ? "idle" : "error");
      window.setTimeout(() => setActionFeedback("idle"), 1800);
    } finally {
      setLoading(false);
    }
  };

  const saveSettings = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setMessage("");
    try {
      const result = await request({
        action: "updateSettings",
        welcomeBonus: data.settings.welcomeBonus,
        leadPrice: data.settings.leadPrice,
        minRechargeInr: Number(data.settings.minRechargeInr ?? 1),
        planPricing: data.settings.planPricing || DEFAULT_APP_PRICING.planPricing,
      });
      setData((current) => ({
        ...current,
        settings: {
          ...current.settings,
          ...(result.settings || {}),
        },
      }));
      setMessage("Pricing and wallet limits saved live.");
      pushAppToast({ type: "success", message: "Pricing and minimum recharge limit updated live." });
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : "Settings could not be saved.",
      );
    }
  };

  const resolveBulkErrors = async (mode: "old_versions" | "all") => {
    if (errorBulkBusy) return;
    setErrorBulkBusy(mode);
    try {
      const res = await request({ action: "resolveBulkErrors", mode });
      if (res.trackedErrors) {
        setData((prev) => ({ ...prev, trackedErrors: res.trackedErrors }));
      }
      pushAppToast({
        type: "success",
        message: res.message || "Error tracker updated.",
      });
    } catch (error) {
      pushAppToast({
        type: "error",
        message: sanitizeUiError(error, "Could not resolve errors."),
      });
    } finally {
      setErrorBulkBusy("");
    }
  };

  const sendFunnelNudge = async () => {
    if (nudgeBusy) return;
    setNudgeBusy(true);
    setMessage("");
    try {
      const res = await request({
        action: "nudgeReadyUsers",
        couponCode: nudgeCouponCode || undefined,
      });
      pushAppToast({
        type: "success",
        message: res.message || "Funnel nudge sent.",
      });
      setMessage(res.message || "Funnel nudge sent.");
    } catch (error) {
      pushAppToast({
        type: "error",
        message: sanitizeUiError(error, "Could not send funnel nudge."),
      });
    } finally {
      setNudgeBusy(false);
    }
  };

  const saveMaintenance = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setMessage("");
    setActionFeedback("loading");
    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) throw new Error("Please sign in as an admin.");
      const response = await fetchWithTimeout("/api/maintenance", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(maintenance),
      }, 10_000);
      const parsed = await readApiJson<{ maintenance?: typeof maintenance }>(response);
      if (!parsed.ok)
        throw new Error(
          sanitizeUiError(parsed.data.error, "Maintenance settings could not be saved."),
        );
      if (parsed.data.maintenance) setMaintenance(parsed.data.maintenance);
      setMessage("Maintenance settings saved.");
      setActionFeedback("success");
      window.setTimeout(() => setActionFeedback("idle"), 1200);
    } catch (error) {
      setMessage(
        error instanceof Error
          ? error.message
          : "Maintenance settings could not be saved.",
      );
      setActionFeedback("error");
      window.setTimeout(() => setActionFeedback("idle"), 1800);
    }
  };

  const userAction = async (
    payload: Record<string, unknown>,
    success: string,
  ) => {
    setMessage("");
    try {
      await request(payload);
      await loadData(true);
      setMessage(success);
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : "User action failed.",
      );
    }
  };

  const sendPromo = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    await userAction(
      {
        action: "promoCredit",
        uid: selectedUserId,
        amount: Number(promoAmount),
        note: promoNote,
      },
      "Promo cash added.",
    );
    setPromoNote("");
  };

  const sendUserPopup = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    await userAction(
      { action: "createUserPopup", uid: selectedUserId, ...userPopup },
      "Personal popup sent.",
    );
    setUserPopup({
      title: "",
      header: "",
      body: "",
      footer: "",
      imageUrl: "",
      buttonText: "",
      buttonUrl: "",
      duration: 0,
      backgroundColor: "#ffffff",
      accentColor: "#5b4cf5",
      type: "style-1",
    });
  };

  const sendPushNotification = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    await userAction(
      {
        action: "sendPushNotification",
        ...(selectedUserId ? { uid: selectedUserId } : {}),
        ...pushNotification,
      },
      selectedUserId ? "Push notification sent." : "Push notification broadcast sent.",
    );
    setPushNotification({ title: "", body: "", imageUrl: "", buttonUrl: "" });
  };

  const createCoupon = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setMessage("");
    try {
      await request({
        action: "createCoupon",
        ...coupon,
        discountPercent: Number(coupon.discountPercent),
        creditAmount: Number(coupon.creditAmount),
        maxUses: Number(coupon.maxUses),
      });
      setCoupon({
        code: "",
        discountPercent: "10",
        creditAmount: "0",
        maxUses: "0",
        expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10),
      });
      await loadData();
      setMessage("Coupon created.");
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : "Coupon could not be created.",
      );
    }
  };

  const importLeads = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setMessage("");
    try {
      const leads = JSON.parse(importText) as Array<Record<string, unknown>>;
      const result = await request({ action: "importLeads", leads });
      setImportText("");
      await loadData(true);
      setMessage(result.message || "Leads imported.");
    } catch (error) {
      setMessage(
        error instanceof Error
          ? error.message
          : "Paste a valid JSON array of leads.",
      );
    }
  };

  const addSingleAvailableLead = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setMessage("");
    try {
      const result = await request({
        action: "importLeads",
        leads: [{ ...singleLead, status: "available" }],
      });
      setSingleLead({
        businessName: "",
        phone: "",
        city: "",
        category: "",
        email: "",
        website: "",
        instagram: "",
      });
      await loadData();
      setMessage(result.message || "Available lead added.");
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : "Lead could not be added.",
      );
    }
  };

  const createPopup = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setMessage("");
    try {
      await request({
        action: editingPopupId ? "updatePopup" : "createPopup",
        ...(editingPopupId ? { id: editingPopupId } : {}),
        ...popup,
      });
      setPopup({
        title: "",
        header: "",
        body: "",
        footer: "",
        imageUrl: "",
        buttonText: "",
        buttonUrl: "",
        duration: 0,
        backgroundColor: "#ffffff",
        accentColor: "#5b4cf5",
        type: "style-1",
      });
      setPopupImageName("");
      setEditingPopupId(null);
      await loadData(true);
      setMessage(editingPopupId ? "Popup updated." : "Popup sent to users.");
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : "Popup could not be saved.",
      );
    }
  };

  const chooseImage = (file: File | undefined, target: "global" | "user") => {
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      setMessage("Please choose an image file.");
      return;
    }
    if (file.size > 700 * 1024) {
      setMessage("Image must be smaller than 700 KB.");
      return;
    }
    if (!file) return;
    compressImageToWebp(file, {
      mode: "fit",
      maxWidth: 720,
      maxHeight: 420,
      quality: 0.84,
      maxDataUrlLength: 420_000,
    })
      .then((webpDataUrl) => {
        if (target === "global") {
          setPopup((current) => ({
            ...current,
            imageUrl: webpDataUrl,
          }));
          setPopupImageName(file.name);
        } else {
          setUserPopup((current) => ({
            ...current,
            imageUrl: webpDataUrl,
          }));
          setUserPopupImageName(file.name);
        }
      })
      .catch((error) => {
        const message = sanitizeUiError(error, "Could not compress popup image.");
        setLoginError(message);
        pushAppToast({ type: "error", message });
      });
  };

  const editPopup = (item: AdminData["popups"][number]) => {
    if (!item?.id) return;
    setEditingPopupId(item.id);
    setPopup({
      title: item.title,
      header: item.header || "",
      body: item.body,
      footer: item.footer || "",
      imageUrl: item.imageUrl || "",
      buttonText: item.buttonText || "",
      buttonUrl: item.buttonUrl || "",
      duration: item.duration || 0,
      backgroundColor: item.backgroundColor || "#ffffff",
      accentColor: item.accentColor || "#5b4cf5",
      type: item.type,
    });
    const prefersReduced =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
    window.scrollTo({ top: 0, behavior: prefersReduced ? "auto" : "smooth" });
  };

  const deletePopup = async (id: string) => {
    if (!window.confirm("Delete this popup permanently?")) return;
    try {
      await request({ action: "deletePopup", id });
      await loadData(true);
      setMessage("Popup deleted.");
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : "Popup could not be deleted.",
      );
    }
  };

  if (!authReady) {
    return (
      <main id="main-content" tabIndex={-1} className="admin-login">
        <ActionFeedback state={actionFeedback} />
        <div className="admin-login-card">
          <div className="logo">
            <BrandMark size={28} />
            <span>leadglut</span>
          </div>
          <p>Checking admin session...</p>
        </div>
      </main>
    );
  }

  if (!authUser) {
    return (
      <main id="main-content" tabIndex={-1} className="admin-login">
        <ActionFeedback state={actionFeedback} />
        <div className="admin-login-card">
          <div className="logo">
            <BrandMark size={28} />
            <span>leadglut</span>
          </div>
          <span className="panel-kicker">Admin console</span>
          <h1>Manage your growth engine.</h1>
          <p>
            Sign in with an email listed in <code>ADMIN_EMAILS</code>.
          </p>
          <form onSubmit={login}>
            <button className="primary-button full" disabled={loading}>
              {loading ? "Connecting to Google..." : "Continue with Google"} <span>→</span>
            </button>
          </form>
          {loginError && <p className="admin-error">{loginError}</p>}
        </div>
      </main>
    );
  }

  const visibleUsers = data.users.filter((user) => {
    if (showReadyToNudgeOnly && !(user.phoneVerified && Number(user.topupCount || 0) === 0)) {
      return false;
    }
    return `${user.displayName} ${user.email}`
      .toLowerCase()
      .includes(debouncedUserSearch.toLowerCase());
  });
  const selectedUser = data.users.find((user) => user.uid === selectedUserId);
  const openSection = (section: string, button?: HTMLButtonElement | null) => {
    if (button) button.blur();
    setActiveSection(section);
    window.history.pushState({}, "", `/admin?section=${section}`);
  };

  const openErrorCount = (data.trackedErrors || []).filter((item) => !item.resolved).length;
  const adminNavGroups: Array<{
    title: string;
    items: Array<{ id: string; label: string; badge?: number; Icon: typeof Users }>;
  }> = [
    {
      title: "Operations",
      items: [
        { id: "users", label: "Users", Icon: Users },
        { id: "reports", label: "Reports", Icon: BarChart3 },
        {
          id: "manual_upi",
          label: "Manual UPI",
          badge: manualUpiCounts.pending > 0 ? manualUpiCounts.pending : undefined,
          Icon: QrCode,
        },
        { id: "wallet", label: "Wallet & pricing", Icon: WalletLucideIcon },
      ],
    },
    {
      title: "Growth & Outreach",
      items: [
        { id: "otp_sender", label: "OTP SMS Sender", Icon: Smartphone },
        { id: "coupons", label: "Coupons", Icon: Tag },
        { id: "push", label: "Push notifications", Icon: Bell },
        { id: "popups", label: "Popups", Icon: Megaphone },
        { id: "leads", label: "Lead library", Icon: Database },
      ],
    },
    {
      title: "System",
      items: [
        { id: "messages", label: "Messages", Icon: Mail },
        {
          id: "errors",
          label: "Error tracker",
          badge: openErrorCount > 0 ? openErrorCount : undefined,
          Icon: AlertTriangle,
        },
        { id: "flags", label: "Feature flags", Icon: Flag },
        { id: "maintenance", label: "Maintenance", Icon: Wrench },
      ],
    },
  ];
  const allAdminItems = adminNavGroups.flatMap((g) => g.items);
  const activeAdminLabel = allAdminItems.find((item) => item.id === activeSection)?.label || "Control centre";

  return (
    <main id="main-content" tabIndex={-1} className="admin-page admin-shell-saas">
      <IdleTimeoutWatcher
        enabled={Boolean(authUser)}
        timeoutMs={ADMIN_IDLE_TIMEOUT_MS}
        label="admin console"
        onSaveDraft={() => {
          const hasDraft = Boolean(
            importText.trim() ||
              promoNote.trim() ||
              popup.title.trim() ||
              popup.body.trim() ||
              pushNotification.title.trim() ||
              pushNotification.body.trim(),
          );
          if (hasDraft) {
            saveLocalDraft("admin", authUser?.uid, {
              importText,
              promoNote,
              popup,
              pushNotification,
            });
          }
        }}
        onIdleLogout={async () => {
          await signOut(auth);
          setAuthUser(null);
        }}
      />
      <ActionFeedback state={actionFeedback} />
      <aside className="admin-sidebar" aria-label="Admin navigation">
        <div className="admin-sidebar-top">
          <div className="logo">
            <BrandMark size={28} />
            <span>
              leadglut <small>admin</small>
            </span>
          </div>
          <span className="admin-status">
            {data.quotaDegraded ? "● Quota fallback" : "● System live"}
          </span>
        </div>

        <nav className="admin-section-menu" aria-label="Admin sections">
          {adminNavGroups.map((group) => (
            <div key={group.title} className="admin-nav-group">
              <span className="admin-nav-group-label">{group.title}</span>
              {group.items.map(({ id, label, badge, Icon }) => (
                <button
                  type="button"
                  key={id}
                  className={activeSection === id ? "active" : ""}
                  aria-current={activeSection === id ? "page" : undefined}
                  onClick={(event) => openSection(id, event.currentTarget)}
                >
                  <Icon size={15} className="admin-nav-icon" aria-hidden="true" />
                  <span className="admin-nav-text">{label}</span>
                  {typeof badge === "number" && badge > 0 && (
                    <span className="admin-nav-badge">{badge}</span>
                  )}
                </button>
              ))}
            </div>
          ))}
        </nav>

        <div className="admin-sidebar-footer">
          <div className="admin-sidebar-actions">
            <ThemeToggleButton className="icon-button" />
            <button
              type="button"
              className="text-button admin-signout-btn"
              onClick={() => {
                void fetch("/api/auth/logout", { method: "POST", keepalive: true }).catch(() => undefined);
                void signOut(auth);
              }}
            >
              <LogOut size={14} aria-hidden="true" />
              <span>Sign out</span>
            </button>
          </div>
        </div>
      </aside>

      <div className="admin-shell-body">
        <header className="admin-header admin-topbar">
          <div className="admin-topbar-title">
            <span className="panel-kicker">Control centre</span>
            <h1>{activeAdminLabel}</h1>
            <p>
              {getTimeGreeting()}, admin. Manage pricing, manual UPI approvals, OTP SMS sender, and your lead library.
            </p>
          </div>
          <div className="admin-header-actions">
            <span className="admin-status admin-topbar-status">
              {data.quotaDegraded ? "● Quota fallback mode" : "● System live"}
            </span>
            <ThemeToggleButton className="icon-button" />
            <button
              type="button"
              className="text-button"
              onClick={() => {
                void fetch("/api/auth/logout", { method: "POST", keepalive: true }).catch(() => undefined);
                void signOut(auth);
              }}
            >
              Sign out
            </button>
          </div>
        </header>
        <div className="admin-content">
          {message && <div className="admin-message">{message}</div>}
          {loginError && (
            <div className="admin-error admin-message">{loginError}</div>
          )}
          <div className="admin-stats admin-stats-primary">
            <article className="admin-kpi-primary">
              <span className="kpi-circle-badge is-indigo" aria-hidden="true"><Database size={16} strokeWidth={1.9} /></span>
              <span className="stat-label">Total leads</span>
              <strong>{data.stats.leads.toLocaleString("en-IN")}</strong>
              <span className="kpi-delta-row">
                <span className="kpi-delta-text is-up">↑ Library</span>
                <span>verified records</span>
              </span>
            </article>
            <article className="admin-kpi-primary">
              <span className="kpi-circle-badge is-indigo" aria-hidden="true"><Users size={16} strokeWidth={1.9} /></span>
              <span className="stat-label">Total users</span>
              <strong>{data.stats.users.toLocaleString("en-IN")}</strong>
              <span className="kpi-delta-row">
                <span className="kpi-delta-text is-up">↑ {data.stats.activeUsers} active</span>
                <span>in 7 days</span>
              </span>
            </article>
            <article className="admin-kpi-primary">
              <span className="kpi-circle-badge is-indigo" aria-hidden="true"><IndianRupee size={16} strokeWidth={1.9} /></span>
              <span className="stat-label">Today&apos;s top-up</span>
              <strong>₹{data.stats.todayTopup.toLocaleString("en-IN")}</strong>
              <span className="kpi-delta-row">
                <span className="kpi-delta-text is-up">↑ {manualUpiCounts.pending} pending</span>
                <span>UPI queue</span>
              </span>
            </article>
            <article className="admin-kpi-primary">
              <span className="kpi-circle-badge is-indigo" aria-hidden="true"><CreditCard size={16} strokeWidth={1.9} /></span>
              <span className="stat-label">Total wallet balance</span>
              <strong>₹{data.stats.walletBalance.toLocaleString("en-IN")}</strong>
              <span className="kpi-delta-row">
                <span className="kpi-delta-text is-up">
                  ↑{" "}
                  {data.stats.phoneVerifiedUsers
                    ? `${Math.round(((data.stats.paidUsers ?? 0) / Math.max(1, data.stats.phoneVerifiedUsers)) * 100)}%`
                    : "0%"}
                </span>
                <span>verified to paid</span>
              </span>
            </article>
          </div>
          <div className="admin-secondary-stats">
            <div>
              <small>Coupons</small>
              <strong>{data.stats.coupons}</strong>
            </div>
            <div>
              <small>Active 7d</small>
              <strong>{data.stats.activeUsers}</strong>
            </div>
            <div>
              <small>Inactive 7d</small>
              <strong>{data.stats.inactiveWeek}</strong>
            </div>
            <div>
              <small>Inactive 30d</small>
              <strong>{data.stats.inactiveMonth}</strong>
            </div>
            <div>
              <small>+91 verified</small>
              <strong>{data.stats.phoneVerifiedUsers ?? 0}</strong>
            </div>
            <div>
              <small>Paid users</small>
              <strong>{data.stats.paidUsers ?? 0}</strong>
            </div>
            <div>
              <small>Ready to nudge</small>
              <strong>{data.stats.readyToNudgeUsers ?? 0}</strong>
            </div>
            <div>
              <small><TrendingUp size={12} style={{ verticalAlign: "-1px" }} /> Paid conversion</small>
              <strong>
                {data.stats.phoneVerifiedUsers
                  ? `${Math.round(((data.stats.paidUsers ?? 0) / Math.max(1, data.stats.phoneVerifiedUsers)) * 100)}%`
                  : "0%"}
              </strong>
            </div>
          </div>
        {activeSection === "push" && (
          <section
            className={
              activeSection === "push"
                ? "admin-card admin-wide"
                : "admin-card admin-wide admin-screen-hidden"
            }
          >
            <span className="panel-kicker">Browser push</span>
            <h2>Send a push notification</h2>
            <p className="admin-help">
              Users must enable notifications from the bell button in their dashboard.
              {selectedUserId ? " The selected user will receive this message." : " Without a selected user, all enabled devices will receive it."}
            </p>
            <form onSubmit={sendPushNotification} className="settings-form">
              <label>
                Notification title
                <input
                  required
                  maxLength={120}
                  value={pushNotification.title}
                  onChange={(event) => setPushNotification({ ...pushNotification, title: event.target.value })}
                />
              </label>
              <label>
                Message
                <textarea
                  required
                  maxLength={500}
                  value={pushNotification.body}
                  onChange={(event) => setPushNotification({ ...pushNotification, body: event.target.value })}
                />
              </label>
              <label>
                Image URL (optional)
                <input
                  type="url"
                  value={pushNotification.imageUrl}
                  onChange={(event) => setPushNotification({ ...pushNotification, imageUrl: event.target.value })}
                />
              </label>
              <label>
                Open link (optional)
                <input
                  type="url"
                  value={pushNotification.buttonUrl}
                  onChange={(event) => setPushNotification({ ...pushNotification, buttonUrl: event.target.value })}
                />
              </label>
              <button className="primary-button" type="submit">
                Send push notification <span>→</span>
              </button>
            </form>
          </section>
        )}
        {activeSection === "reports" && (
          <section className="admin-report-page">
            <div className="admin-report-hero">
              <div>
                <span className="panel-kicker">Analytics centre</span>
                <h2>Business reports</h2>
                <p>Track revenue, user activity and growth from one clear view.</p>
              </div>
              <div className="report-period">Last 12 months</div>
            </div>
            <div className="report-summary-grid">
              <div className="report-summary-card"><small>Today&apos;s top-ups</small><strong>₹{data.stats.todayTopup.toLocaleString("en-IN")}</strong><span>Successful payments today</span></div>
              <div className="report-summary-card"><small>Wallet money</small><strong>₹{data.stats.walletBalance.toLocaleString("en-IN")}</strong><span>Across all user wallets</span></div>
              <div className="report-summary-card"><small>Active users</small><strong>{data.stats.activeUsers}</strong><span>Seen in the last 7 days</span></div>
              <div className="report-summary-card"><small>Monthly top-ups</small><strong>₹{data.monthlyReport.reduce((sum, item) => sum + item.topup, 0).toLocaleString("en-IN")}</strong><span>Rolling 12-month total</span></div>
            </div>
            <div className="report-visual-grid">
              <div className="admin-card report-chart-card">
                <span className="panel-kicker">User activity</span>
                <h3>Engagement split</h3>
                <div className="report-pie-row">
                  <div className="report-pie" style={{ background: `conic-gradient(#5b4cf5 0 ${(data.stats.activeUsers / Math.max(data.stats.users, 1)) * 100}%, #f59e0b ${(data.stats.activeUsers / Math.max(data.stats.users, 1)) * 100}% ${((data.stats.activeUsers + data.stats.inactiveWeek) / Math.max(data.stats.users, 1)) * 100}%, #e2e8f0 0)` }}><span>{data.stats.users}</span></div>
                  <div className="report-legend"><span><i className="legend-active" /> Active <b>{data.stats.activeUsers}</b></span><span><i className="legend-week" /> Inactive 7d <b>{data.stats.inactiveWeek}</b></span><span><i className="legend-month" /> Inactive 30d <b>{data.stats.inactiveMonth}</b></span></div>
                </div>
              </div>
              <div className="admin-card report-chart-card">
                <span className="panel-kicker">Revenue</span>
                <h3>Top-up performance</h3>
                <div className="report-bars">
                  {data.monthlyReport.map((item) => {
                    const maxTopup = Math.max(...data.monthlyReport.map((entry) => entry.topup), 1);
                    return <div className="report-bar-item" key={item.month}><div className="report-bar-track"><span style={{ height: `${Math.max(4, (item.topup / maxTopup) * 100)}%` }} /></div><small>{new Date(`${item.month}-01T00:00:00`).toLocaleDateString("en-IN", { month: "short" })}</small></div>;
                  })}
                </div>
                <div className="report-chart-total">₹{data.monthlyReport.reduce((sum, item) => sum + item.topup, 0).toLocaleString("en-IN")} <small>total top-ups</small></div>
              </div>
            </div>
            <div className="admin-card admin-report-card">
              <div className="report-table-heading"><div><span className="panel-kicker">Acquisition channels</span><h3>Top signup sources</h3></div><span className="report-record-count">{(data.stats.topSources || []).length} channels</span></div>
              <div className="admin-funnel-sources">
                {(data.stats.topSources || []).map((item) => (
                  <span className="admin-funnel-pill" key={item.source}>
                    <strong>{item.source}</strong> · {item.count} user{item.count === 1 ? "" : "s"}
                  </span>
                ))}
                {(!data.stats.topSources || !data.stats.topSources.length) && (
                  <p className="admin-help">Attribution data populates as users initialize workspaces.</p>
                )}
              </div>
            </div>
            <div className="admin-card admin-report-card">
              <div className="report-table-heading"><div><span className="panel-kicker">Detailed report</span><h3>Monthly business summary</h3></div><span className="report-record-count">{data.monthlyReport.length} months</span></div>
              <div className="admin-report-table-wrap">
                <table className="admin-report-table">
                  <thead><tr><th>Month</th><th>Top-ups</th><th>New users</th><th>Lead purchases</th><th>Promo credits</th></tr></thead>
                  <tbody>{data.monthlyReport.map((report) => <tr key={report.month}><td><strong>{new Date(`${report.month}-01T00:00:00`).toLocaleDateString("en-IN", { month: "long", year: "numeric" })}</strong></td><td className="report-money">₹{report.topup.toLocaleString("en-IN")}</td><td>{report.newUsers}</td><td>{report.leadPurchases}</td><td>₹{report.promoCredits.toLocaleString("en-IN")}</td></tr>)}</tbody>
                </table>
              </div>
            </div>
          </section>
        )}
        {activeSection === "messages" && (
          <section className="admin-card admin-wide contact-messages-card">
            <div className="report-table-heading">
              <div><span className="panel-kicker">Inbox</span><h2>Contact messages</h2><p className="admin-help">Messages submitted from the public contact page.</p></div>
              <span className="report-record-count">{data.contactMessages.length} messages</span>
            </div>
            <div className="contact-message-list">
              {data.contactMessages.filter((item) => Boolean(item?.id)).map((item) => (
                <article className="contact-message-item" key={item.id}>
                  <div className="contact-message-meta">
                    <div><strong>{item.name}</strong><a href={`mailto:${item.email}`}>{item.email}</a></div>
                    <small>{item.createdAt && typeof item.createdAt === "object" && "seconds" in item.createdAt ? new Date(Number(item.createdAt.seconds) * 1000).toLocaleString("en-IN") : "Recently"}</small>
                  </div>
                  <h3>{item.subject}</h3>
                  <p>{item.message}</p>
                </article>
              ))}
              {!data.contactMessages.length && <p className="admin-help">No contact messages yet.</p>}
            </div>
          </section>
        )}
        <section
          className={
            activeSection === "manual_upi"
              ? "admin-card admin-wide"
              : "admin-card admin-wide admin-screen-hidden"
          }
          id="manual_upi"
        >
          <div className="admin-errors-header">
            <div>
              <span className="panel-kicker">PhonePe / UPI verification</span>
              <h2>Manual UPI Approvals ({manualUpiCounts.pending} pending)</h2>
              <p className="admin-help">
                Verify the 12-digit UTR and amount in your PhonePe/UPI bank statement before approving. Double-approving the same UTR or request is blocked atomically.
              </p>
            </div>
            <div className="admin-errors-actions">
              {(["pending", "approved", "rejected", "all"] as const).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  className={manualUpiFilter === tab ? "active" : ""}
                  onClick={() => setManualUpiFilter(tab)}
                >
                  {tab === "pending"
                    ? `Pending (${manualUpiCounts.pending})`
                    : tab === "approved"
                      ? `Approved (${manualUpiCounts.approved})`
                      : tab === "rejected"
                        ? `Rejected (${manualUpiCounts.rejected})`
                        : `All (${manualUpiCounts.all})`}
                </button>
              ))}
              <button
                type="button"
                className="text-button"
                disabled={manualUpiLoading}
                onClick={() => void loadManualUpi(manualUpiFilter, manualUpiSearch)}
              >
                {manualUpiLoading ? "Refreshing…" : "Refresh"}
              </button>
            </div>
          </div>

          <div className="admin-upi-toolbar">
            <input
              type="search"
              placeholder="Search by 12-digit UTR, user email, name, or UID"
              value={manualUpiSearch}
              onChange={(event) => setManualUpiSearch(event.target.value)}
            />
          </div>

          <div className="admin-errors-list">
            {manualUpiRequests.length === 0 ? (
              <p className="admin-help">
                {manualUpiFilter === "pending"
                  ? "No pending UPI recharge requests right now."
                  : "No UPI recharge requests match this filter."}
              </p>
            ) : (
              manualUpiRequests.map((reqItem) => {
                const busy = manualUpiDecisionBusyId === reqItem.id;
                return (
                  <article className="admin-error-row" key={reqItem.id}>
                    <div className="admin-error-meta">
                      <span className={`manual-upi-status-pill ${reqItem.status}`}>
                        {reqItem.status.toUpperCase()}
                      </span>
                      <strong>₹{reqItem.amountInr.toLocaleString("en-IN")}</strong>
                      <code>UTR: {reqItem.utr}</code>
                      <button
                        type="button"
                        className="text-button"
                        onClick={() => {
                          void navigator.clipboard.writeText(reqItem.utr).then(() => {
                            pushAppToast({ type: "success", message: `Copied UTR ${reqItem.utr}` });
                          });
                        }}
                      >
                        Copy UTR
                      </button>
                      <small>
                        {reqItem.createdAt
                          ? new Date(reqItem.createdAt).toLocaleString("en-IN")
                          : "recently"}
                      </small>
                    </div>
                    <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 12, marginTop: 6 }}>
                      <div>
                        <strong>{reqItem.userName || "LeadGlut User"}</strong>{" "}
                        <small style={{ opacity: 0.8 }}>
                          {reqItem.userEmail || reqItem.uid} · UID <code>{reqItem.uid}</code>
                          {reqItem.upiIdSnapshot ? ` · UPI ${reqItem.upiIdSnapshot}` : ""}
                        </small>
                        {reqItem.status === "rejected" && reqItem.rejectionReason && (
                          <p className="manual-upi-reject-reason">Reason: {reqItem.rejectionReason}</p>
                        )}
                        {reqItem.status === "approved" && reqItem.reviewedBy && (
                          <p className="admin-help" style={{ margin: "4px 0 0" }}>
                            Approved by {reqItem.reviewedBy}
                            {reqItem.firstRechargeBonusGranted ? " · +₹10 first-recharge bonus credited" : ""}
                          </p>
                        )}
                      </div>
                      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
                        {reqItem.screenshotUrl && (
                          <button
                            type="button"
                            className="text-button"
                            onClick={() => setManualUpiPreviewUrl(reqItem.screenshotUrl || null)}
                          >
                            View screenshot
                          </button>
                        )}
                        {reqItem.status === "pending" && (
                          <>
                            <button
                              type="button"
                              className="primary-button"
                              disabled={busy}
                              onClick={() => setManualUpiApproveTarget(reqItem)}
                            >
                              {busy ? "Processing…" : "Approve"}
                            </button>
                            <button
                              type="button"
                              className="text-button"
                              disabled={busy}
                              onClick={() => {
                                setManualUpiRejectTarget(reqItem);
                                setManualUpiRejectReason("");
                              }}
                            >
                              Reject
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  </article>
                );
              })
            )}
          </div>
        </section>
        <section
          className={
            activeSection === "otp_sender"
              ? "admin-card admin-wide"
              : "admin-card admin-wide admin-screen-hidden"
          }
          id="otp_sender"
        >
          <div className="admin-errors-header">
            <div>
              <span className="panel-kicker">Server-side SMS OTP delivery</span>
              <h2>OTP SMS Sender (Google Messages)</h2>
              <p className="admin-help">
                Link your personal Android phone via Google Messages QR code to power both Mobile Login OTP and Wallet Phone Verification OTP without editing server `.env` files.
              </p>
            </div>
            <div className="admin-errors-actions">
              <button
                type="button"
                className="text-button"
                disabled={otpSenderLoading || otpSenderBusy}
                onClick={() => void loadOtpSender(false)}
              >
                {otpSenderLoading ? "Checking…" : "Refresh status"}
              </button>
            </div>
          </div>

          <div
            style={{
              display: "grid",
              gap: 14,
              padding: 16,
              borderRadius: 14,
              border: "1px solid var(--line)",
              marginBottom: 16,
            }}
          >
            <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
              <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
                <span
                  className={`manual-upi-status-pill ${
                    otpSender?.connectionStatus === "connected"
                      ? "approved"
                      : otpSender?.connectionStatus === "needs_qr"
                        ? "pending"
                        : "rejected"
                  }`}
                >
                  {otpSender?.connectionStatus === "connected"
                    ? "Connected"
                    : otpSender?.connectionStatus === "needs_qr"
                      ? "Needs QR Pair"
                      : otpSender?.connectionStatus === "connecting"
                        ? "Connecting"
                        : "Disconnected"}
                </span>
                <strong>{otpSender?.maskedSender || "No active OTP sender configured"}</strong>
                {otpSender?.phoneLabel && <small>({otpSender.phoneLabel})</small>}
              </div>
              <small style={{ opacity: 0.78 }}>
                Source: {otpSender?.source === "db" ? "Admin DB" : otpSender?.source === "env" ? "Env fallback" : "Not configured"}
                {otpSender?.updatedBy ? ` · Updated by ${otpSender.updatedBy}` : ""}
              </small>
            </div>

            {otpSenderError && <p className="admin-error">{otpSenderError}</p>}

            <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 10 }}>
              <button
                type="button"
                className="primary-button"
                disabled={otpSenderBusy}
                onClick={() => void runOtpSenderAction({ action: "pair_start", reset: false })}
              >
                {otpSender?.adminSession?.linked
                  ? "Show / Refresh My QR Session →"
                  : "Link My Phone via QR →"}
              </button>
              {otpSender?.adminSession?.linked && !otpSender.adminSession.isActive && (
                <button
                  type="button"
                  className="text-button"
                  disabled={otpSenderBusy}
                  onClick={() =>
                    void runOtpSenderAction(
                      { action: "use_admin_session" },
                      "Admin Google Messages session activated for OTP SMS.",
                    )
                  }
                >
                  Set my linked phone as active OTP sender
                </button>
              )}
              {otpSender?.adminSession?.linked && (
                <button
                  type="button"
                  className="text-button"
                  disabled={otpSenderBusy}
                  onClick={() =>
                    void runOtpSenderAction({ action: "disconnect" }, "Disconnected admin Google Messages session.")
                  }
                >
                  Disconnect admin phone
                </button>
              )}
            </div>

            {(otpSenderPairing || otpSender?.adminSession?.qrDataUrl || otpSender?.adminSession?.authStep) && (
              <div
                style={{
                  display: "grid",
                  gap: 12,
                  padding: 14,
                  borderRadius: 12,
                  border: "1px dashed var(--line)",
                }}
              >
                <strong>Pair your Google Messages device (Server-side)</strong>
                {otpSender?.adminSession?.qrDataUrl ? (
                  <div style={{ display: "grid", justifyItems: "start", gap: 8 }}>
                    <img
                      src={otpSender.adminSession.qrDataUrl}
                      alt="Google Messages pairing QR code"
                      width={220}
                      height={220}
                      style={{ borderRadius: 12, background: "#ffffff", padding: 8 }}
                    />
                    <small className="admin-help">
                      On your phone: open Google Messages → Profile / Menu → Device pairing → Scan QR code.
                    </small>
                  </div>
                ) : (
                  <p className="admin-help">
                    {otpSender?.adminSession?.authPrompt ||
                      "Starting Google Messages pairing session… If Google asks for sign-in confirmation below, complete the step."}
                  </p>
                )}

                {otpSender?.adminSession?.authStep && (
                  <form
                    className="settings-form"
                    onSubmit={(event) => {
                      event.preventDefault();
                      const step = otpSender.adminSession.authStep;
                      const body: Record<string, unknown> = { action: "pair_step" };
                      if (step === "email") body.email = otpSenderEmail.trim();
                      else if (step === "password") body.password = otpSenderPassword;
                      else if (otpSender.adminSession.hasCodeInput && otpSenderCode.trim()) body.code = otpSenderCode.trim();
                      void runOtpSenderAction(body);
                    }}
                  >
                    {otpSender.adminSession.authStep === "email" && (
                      <label>
                        Google Account Email
                        <input
                          type="email"
                          required
                          value={otpSenderEmail}
                          onChange={(e) => setOtpSenderEmail(e.target.value)}
                          placeholder="sender@gmail.com"
                        />
                      </label>
                    )}
                    {otpSender.adminSession.authStep === "password" && (
                      <label>
                        Google Account Password
                        <input
                          type="password"
                          required
                          value={otpSenderPassword}
                          onChange={(e) => setOtpSenderPassword(e.target.value)}
                          placeholder="Enter Google password"
                        />
                      </label>
                    )}
                    {otpSender.adminSession.authStep === "challenge" && otpSender.adminSession.hasCodeInput && (
                      <label>
                        Verification code
                        <input
                          type="text"
                          required
                          value={otpSenderCode}
                          onChange={(e) => setOtpSenderCode(e.target.value)}
                          placeholder="Enter 2FA/challenge code"
                        />
                      </label>
                    )}
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                      <button type="submit" className="primary-button" disabled={otpSenderBusy}>
                        Continue pairing →
                      </button>
                      <button
                        type="button"
                        className="text-button"
                        disabled={otpSenderBusy}
                        onClick={() => void runOtpSenderAction({ action: "pair_step", reset: true })}
                      >
                        Reset / Switch to QR
                      </button>
                    </div>
                  </form>
                )}
              </div>
            )}

            {otpSender?.availableSenders && otpSender.availableSenders.length > 0 && (
              <div style={{ display: "grid", gap: 8 }}>
                <span className="panel-kicker">Available Linked Sessions</span>
                <div style={{ display: "grid", gap: 8 }}>
                  {otpSender.availableSenders.map((item) => (
                    <div
                      key={item.senderKey}
                      style={{
                        display: "flex",
                        flexWrap: "wrap",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 10,
                        padding: "10px 12px",
                        borderRadius: 10,
                        border: "1px solid var(--line)",
                      }}
                    >
                      <div>
                        <strong>{item.maskedSender}</strong>
                        {item.isAdminSession && <small style={{ marginLeft: 8 }}>(Your Admin Session)</small>}
                        <div className="admin-help" style={{ margin: "2px 0 0" }}>
                          {item.linked ? "Linked" : "Not currently linked"}
                          {item.phoneLabel ? ` · ${item.phoneLabel}` : ""}
                        </div>
                      </div>
                      {item.isActive ? (
                        <span className="manual-upi-status-pill approved">
                          <Check size={12} aria-hidden="true" /> Active Sender
                        </span>
                      ) : (
                        <button
                          type="button"
                          className="text-button"
                          disabled={otpSenderBusy}
                          onClick={() =>
                            void runOtpSenderAction(
                              { action: "select_sender", senderKey: item.senderKey },
                              "Updated active OTP SMS sender.",
                            )
                          }
                        >
                          Use this sender
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            <form
              className="settings-form"
              style={{ marginTop: 6 }}
              onSubmit={(event) => {
                event.preventDefault();
                if (!otpSenderTestPhone.trim()) return;
                void runOtpSenderAction({ action: "test_send", phoneNumber: otpSenderTestPhone.trim() });
              }}
            >
              <label>
                Send a test verification OTP SMS (+91 number)
                <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center" }}>
                  <input
                    type="tel"
                    inputMode="tel"
                    value={otpSenderTestPhone}
                    onChange={(e) => setOtpSenderTestPhone(e.target.value)}
                    placeholder="98765 43210"
                    style={{ flex: "1 1 220px" }}
                  />
                  <button type="submit" className="primary-button" disabled={otpSenderBusy || !otpSender?.configured}>
                    {otpSenderBusy ? "Sending…" : "Send Test OTP →"}
                  </button>
                </div>
              </label>
              {otpSenderTestStatus && <p className="admin-message">{otpSenderTestStatus}</p>}
            </form>
          </div>
        </section>
        <div
          className={
            activeSection === "wallet" || activeSection === "coupons"
              ? "admin-grid"
              : "admin-grid admin-screen-hidden"
          }
        >
          <section
            className={
              activeSection === "wallet"
                ? "admin-card admin-wide"
                : "admin-card admin-wide admin-screen-hidden"
            }
            id="wallet"
          >
            <span className="panel-kicker">Revenue rules</span>
            <h2>Wallet settings &amp; growth plan pricing</h2>
            <form onSubmit={saveSettings}>
              <div className="admin-wallet-settings-grid">
                <div>
                  <label>
                    Welcome bonus (₹)
                    <input
                      type="number"
                      min="10"
                      max="10"
                      readOnly
                      value={data.settings.welcomeBonus}
                    />
                  </label>
                  <p className="admin-help">₹10 after a verified phone and a captured ₹100+ first recharge; one claim per canonical email and phone.</p>
                  <label>
                    Price per lead (₹)
                    <input
                      type="number"
                      min="1"
                      max="1"
                      readOnly
                      value={data.settings.leadPrice}
                    />
                  </label>
                  <label>
                    Minimum wallet recharge (₹)
                    <input
                      type="number"
                      min="1"
                      max="5000"
                      required
                      value={data.settings.minRechargeInr ?? 1}
                      onChange={(event) =>
                        setData({
                          ...data,
                          settings: {
                            ...data.settings,
                            minRechargeInr: Math.max(1, Math.min(5000, Math.round(Number(event.target.value) || 1))),
                          },
                        })
                      }
                    />
                  </label>
                  <p className="admin-help">
                    Enforced live in Razorpay order checkout &amp; Wallet quick-topup presets (₹1 to ₹5,000).
                  </p>
                </div>
                <div className="admin-plan-pricing-box">
                  <strong className="admin-plan-pricing-title">Monthly Growth Plan pricing &amp; included credits (₹)</strong>
                  {(
                    [
                      { key: "starter" as const, label: "Starter Growth (2 seats)" },
                      { key: "pro" as const, label: "Agency Pro (5 seats)" },
                      { key: "agency" as const, label: "Scale Agency (15 seats)" },
                    ] as const
                  ).map((tier) => {
                    const currentTier =
                      data.settings.planPricing?.[tier.key] ||
                      DEFAULT_APP_PRICING.planPricing[tier.key];
                    return (
                      <div key={tier.key} className="admin-plan-tier-row">
                        <small>{tier.label}</small>
                        <label style={{ margin: 0 }}>
                          Price (₹/mo)
                          <input
                            type="number"
                            min="1"
                            max="50000"
                            required
                            value={currentTier.priceInr}
                            onChange={(event) => {
                              const nextPrice = Math.max(1, Math.min(50000, Math.round(Number(event.target.value) || 1)));
                              setData({
                                ...data,
                                settings: {
                                  ...data.settings,
                                  planPricing: {
                                    ...(data.settings.planPricing || DEFAULT_APP_PRICING.planPricing),
                                    [tier.key]: {
                                      ...currentTier,
                                      priceInr: nextPrice,
                                    },
                                  },
                                },
                              });
                            }}
                          />
                        </label>
                        <label style={{ margin: 0 }}>
                          Credits (₹)
                          <input
                            type="number"
                            min="0"
                            max="50000"
                            required
                            value={currentTier.creditsInr}
                            onChange={(event) => {
                              const nextCredits = Math.max(0, Math.min(50000, Math.round(Number(event.target.value) || 0)));
                              setData({
                                ...data,
                                settings: {
                                  ...data.settings,
                                  planPricing: {
                                    ...(data.settings.planPricing || DEFAULT_APP_PRICING.planPricing),
                                    [tier.key]: {
                                      ...currentTier,
                                      creditsInr: nextCredits,
                                    },
                                  },
                                },
                              });
                            }}
                          />
                        </label>
                      </div>
                    );
                  })}
                  <button className="primary-button" style={{ marginTop: 10 }}>
                    Save settings <span>→</span>
                  </button>
                </div>
              </div>
            </form>
          </section>
          <section
            className={
              activeSection === "coupons"
                ? "admin-card"
                : "admin-card admin-screen-hidden"
            }
            id="coupons"
          >
            <span className="panel-kicker">Promotions</span>
            <h2>Create coupon</h2>
            <form onSubmit={createCoupon} className="admin-form-grid">
              <label>
                Code
                <input
                  required
                  value={coupon.code}
                  onChange={(event) =>
                    setCoupon({ ...coupon, code: event.target.value })
                  }
                  placeholder="WELCOME20"
                />
              </label>
              <label>
                Discount %
                <input
                  type="number"
                  min="0"
                  max="100"
                  value={coupon.discountPercent}
                  onChange={(event) =>
                    setCoupon({
                      ...coupon,
                      discountPercent: event.target.value,
                    })
                  }
                />
              </label>
              <label>
                Credit ₹
                <input
                  type="number"
                  min="0"
                  value={coupon.creditAmount}
                  onChange={(event) =>
                    setCoupon({ ...coupon, creditAmount: event.target.value })
                  }
                />
              </label>
              <label>
                Max uses
                <input
                  type="number"
                  min="0"
                  value={coupon.maxUses}
                  onChange={(event) =>
                    setCoupon({ ...coupon, maxUses: event.target.value })
                  }
                />
              </label>
              <label>
                Expires (UTC)
                <input
                  type="date"
                  required
                  value={coupon.expiresAt}
                  onChange={(event) =>
                    setCoupon({ ...coupon, expiresAt: event.target.value })
                  }
                />
              </label>
              <button className="primary-button">
                Create coupon <span>→</span>
              </button>
            </form>
          </section>
          <section
            className={
              activeSection === "coupons"
                ? "admin-card"
                : "admin-card admin-screen-hidden"
            }
          >
            <span className="panel-kicker">Active promotions</span>
            <h2>Coupons</h2>
            <div className="admin-table">
              {data.coupons.length ? (
                data.coupons.filter((item) => Boolean(item?.id)).map((item) => (
                  <div key={item.id}>
                    <strong>{item.code}</strong>
                    <span>
                      {item.creditAmount
                        ? `₹${item.creditAmount} credit`
                        : `${item.discountPercent || 0}% off`}{" "}
                      · {item.uses || 0}/{item.maxUses || "∞"} uses
                      {item.expiresAt
                        ? ` · expires ${new Date(item.expiresAt).toLocaleDateString()}`
                        : " · no expiry set"}
                    </span>
                    <button
                      type="button"
                      className={
                        item.active
                          ? "coupon-active coupon-action"
                          : "coupon-off coupon-action"
                      }
                      onClick={async () => {
                        try {
                          await request({
                            action: "toggleCoupon",
                            id: item.id,
                            active: !item.active,
                          });
                          await loadData();
                        } catch (error) {
                          setMessage(
                            error instanceof Error
                              ? error.message
                              : "Coupon could not be updated.",
                          );
                        }
                      }}
                    >
                      {item.active ? "Active" : "Off"}
                    </button>
                  </div>
                ))
              ) : (
                <p className="admin-help">No coupons created yet.</p>
              )}
            </div>
          </section>
        </div>
        <section
          className={
            activeSection === "users"
              ? "admin-card admin-wide user-management-card"
              : "admin-card admin-wide user-management-card admin-screen-hidden"
          }
          id="users"
        >
          <span className="panel-kicker">User management</span>
          <h2>Users and wallet activity</h2>
          <p className="admin-help">
            View email, balance and recent top-up/transaction history. Actions
            apply immediately.
          </p>
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 10,
              marginBottom: 12,
              padding: "10px 12px",
              borderRadius: 12,
              border: "1px solid var(--line)",
            }}
          >
            <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
              <strong>Ready to nudge (+91, ₹0): {data.stats.readyToNudgeUsers ?? 0}</strong>
              <button
                type="button"
                className="text-button"
                onClick={() => setShowReadyToNudgeOnly((prev) => !prev)}
              >
                {showReadyToNudgeOnly ? "Show all users" : "Filter ready to nudge"}
              </button>
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
              <select
                aria-label="Optional coupon code for nudge popup"
                value={nudgeCouponCode}
                onChange={(event) => setNudgeCouponCode(event.target.value)}
              >
                <option value="">No coupon code</option>
                {data.coupons
                  .filter((c) => c.active !== false && c.code)
                  .map((c) => (
                    <option key={c.code} value={c.code}>
                      {c.code}
                    </option>
                  ))}
              </select>
              <button
                type="button"
                className="primary-button"
                disabled={nudgeBusy}
                onClick={() => void sendFunnelNudge()}
              >
                {nudgeBusy ? "Sending…" : "Nudge verified ₹0 users →"}
              </button>
            </div>
          </div>
          <input
            className="admin-user-search"
            placeholder="Search name or email"
            value={userSearch}
            onChange={(event) => setUserSearch(event.target.value)}
          />
          <div className="admin-user-list">
            {visibleUsers.map((user) => (
              <article className={"admin-user-row"} key={user.uid}>
                <div>
                  <strong>{user.displayName || "Unnamed user"}</strong>
                  <small>{user.email || "Email unavailable"}</small>
                  <small>
                    Balance: ₹{user.walletBalance.toLocaleString("en-IN")} ·{" "}
                    {user.permanentlyBlocked
                      ? "Permanently blocked"
                      : user.blockedUntil
                        ? "Temporarily blocked"
                        : "Active"}
                    {user.acquisitionSource ? ` · Source: ${user.acquisitionSource}` : ""}
                    {user.phoneVerified
                      ? user.topupCount && user.topupCount > 0
                        ? ` · Paid (${user.topupCount})`
                        : " · Ready to nudge"
                      : ""}
                  </small>
                </div>
                <button
                  type="button"
                  className="text-button"
                  onClick={(event) => {
                    event.stopPropagation();
                    setUserModalTab("access");
                    setSelectedUserId(user.uid);
                  }}
                >
                  Manage
                </button>
              </article>
            ))}
            {!visibleUsers.length && (
              <p className="admin-help">No users found.</p>
            )}
          </div>
          {selectedUser && (
            <div
              className="admin-user-modal-backdrop"
              onClick={() => setSelectedUserId("")}
            >
              <div
                className="admin-user-detail"
                role="dialog"
                aria-modal="true"
                onClick={(event) => event.stopPropagation()}
              >
                <div className="admin-user-modal-header">
                  <div className="admin-user-avatar">
                    {(selectedUser.displayName || selectedUser.email || "U")
                      .slice(0, 2)
                      .toUpperCase()}
                  </div>
                  <div>
                    <span className="panel-kicker">User controls</span>
                    <h3>{selectedUser.displayName || "Unnamed user"}</h3>
                    <p className="admin-user-email">
                      {selectedUser.email || "Email unavailable"}
                    </p>
                  </div>
                  <span
                    className={
                      selectedUser.permanentlyBlocked ||
                      selectedUser.blockedUntil
                        ? "admin-user-status blocked"
                        : "admin-user-status"
                    }
                  >
                    {selectedUser.permanentlyBlocked
                      ? "Blocked"
                      : selectedUser.blockedUntil
                        ? "Temp blocked"
                        : "Active"}
                  </span>
                </div>
                <button
                  type="button"
                  className="close-button"
                  onClick={() => setSelectedUserId("")}
                >
                  ×
                </button>
                <div className="admin-user-balance">
                  <span>Current wallet balance</span>
                  <strong>
                    ₹{selectedUser.walletBalance.toLocaleString("en-IN")}
                  </strong>
                  {selectedUser.email && (!selectedUser.topupCount || selectedUser.topupCount === 0) && (
                    <a
                      href={`mailto:${encodeURIComponent(selectedUser.email)}?subject=${encodeURIComponent("Quick help getting started with LeadGlut (₹1/lead)")}&body=${encodeURIComponent(`Hi ${selectedUser.displayName || "there"},\n\nI saw you joined LeadGlut! Want help finding local business leads without websites in your city? Verify +91 and top up ₹100 to unlock your ₹10 bonus credit.\n\nReply anytime or open: https://leadglut.in/leads\n\n- Akhand, LeadGlut`)}`}
                      className="text-button"
                    >
                      Send check-in email ↗
                    </a>
                  )}
                </div>
                <nav
                  className="admin-user-tabs"
                  aria-label="User management sections"
                >
                  <button
                    type="button"
                    className={userModalTab === "access" ? "active" : ""}
                    onClick={() => setUserModalTab("access")}
                  >
                    Account access
                  </button>
                  <button
                    type="button"
                    className={userModalTab === "promo" ? "active" : ""}
                    onClick={() => setUserModalTab("promo")}
                  >
                    Promo cash
                  </button>
                  <button
                    type="button"
                    className={userModalTab === "popup" ? "active" : ""}
                    onClick={() => setUserModalTab("popup")}
                  >
                    Personal popup
                  </button>
                  <button
                    type="button"
                    className={userModalTab === "history" ? "active" : ""}
                    onClick={() => setUserModalTab("history")}
                  >
                    Account history
                  </button>
                </nav>
                <div
                  className={
                    userModalTab === "access"
                      ? "admin-tab-panel"
                      : "admin-tab-panel admin-tab-panel-hidden"
                  }
                >
                  <h4 className="admin-modal-section-title">Account access</h4>
                  <div className="admin-user-actions">
                    <button
                      type="button"
                      className="text-button"
                      onClick={() =>
                        void userAction(
                          {
                            action: "blockUser",
                            uid: selectedUser.uid,
                            mode: selectedUser.permanentlyBlocked
                              ? "unblock"
                              : "permanent",
                          },
                          selectedUser.permanentlyBlocked
                            ? "User unblocked."
                            : "User permanently blocked.",
                        )
                      }
                    >
                      {selectedUser.permanentlyBlocked
                        ? "Unblock"
                        : "Permanent block"}
                    </button>
                    <button
                      type="button"
                      className="text-button"
                      onClick={() =>
                        void userAction(
                          {
                            action: "blockUser",
                            uid: selectedUser.uid,
                            mode: selectedUser.blockedUntil
                              ? "unblock"
                              : "temporary",
                          },
                          selectedUser.blockedUntil
                            ? "User unblocked."
                            : "User temporarily blocked for 24 hours.",
                        )
                      }
                    >
                      {selectedUser.blockedUntil
                        ? "Remove temp block"
                        : "Temp block 24h"}
                    </button>
                    <button
                      type="button"
                      className="text-button"
                      onClick={() =>
                        void userAction(
                          {
                            action: "blockUser",
                            uid: selectedUser.uid,
                            mode: "unblock",
                          },
                          "Account unblocked and security limits cleared.",
                        )
                      }
                    >
                      Reset blocks & limits
                    </button>
                    <button
                      type="button"
                      className="coupon-off coupon-action"
                      onClick={() => {
                        if (
                          window.confirm(
                            "Delete this user and their account permanently?",
                          )
                        )
                          void userAction(
                            { action: "deleteUser", uid: selectedUser.uid },
                            "User deleted.",
                          );
                      }}
                    >
                      Delete user
                    </button>
                  </div>
                </div>
                <div
                  className={
                    userModalTab === "promo"
                      ? "admin-tab-panel"
                      : "admin-tab-panel admin-tab-panel-hidden"
                  }
                >
                  <h4 className="admin-modal-section-title">Send promo cash</h4>
                  <form
                    className="admin-form-grid admin-modal-form"
                    onSubmit={sendPromo}
                  >
                    <label>
                      Promo cash (₹)
                      <input
                        type="number"
                        min="1"
                        max="100000"
                        value={promoAmount}
                        onChange={(event) => setPromoAmount(event.target.value)}
                      />
                    </label>
                    <label>
                      Promo note
                      <input
                        value={promoNote}
                        onChange={(event) => setPromoNote(event.target.value)}
                        placeholder="Special offer"
                      />
                    </label>
                    <button className="primary-button">
                      Send promo cash <span>→</span>
                    </button>
                  </form>
                </div>
                <div
                  className={
                    userModalTab === "popup"
                      ? "admin-tab-panel"
                      : "admin-tab-panel admin-tab-panel-hidden"
                  }
                >
                  <h4 className="admin-modal-section-title">
                    Send personal popup
                  </h4>
                  <form
                    className="personal-popup-composer"
                    onSubmit={sendUserPopup}
                  >
                    <div className="personal-popup-intro">
                      <span className="personal-popup-icon" aria-hidden="true">
                        <Sparkles size={15} />
                      </span>
                      <div>
                        <strong>Message this user directly</strong>
                        <small>
                          It will appear the next time they open LeadGlut.
                        </small>
                      </div>
                    </div>
                    <div className="personal-popup-layout">
                      <div className="personal-popup-fields">
                        <label>
                          Choose a look
                          <div className="popup-style-grid">
                            {Array.from({ length: 10 }, (_, index) => (
                              <button
                                type="button"
                                className={
                                  userPopup.type === `style-${index + 1}`
                                    ? "popup-style-option active"
                                    : "popup-style-option"
                                }
                                key={index}
                                onClick={() =>
                                  setUserPopup({
                                    ...userPopup,
                                    type: `style-${index + 1}`,
                                  })
                                }
                              >
                                <span
                                  className={`popup-style-swatch style-${index + 1}`}
                                ></span>
                                <small>{index + 1}</small>
                              </button>
                            ))}
                          </div>
                        </label>
                        <label>
                          Popup title
                          <input
                            required
                            value={userPopup.title}
                            onChange={(event) =>
                              setUserPopup({
                                ...userPopup,
                                title: event.target.value,
                              })
                            }
                            placeholder="A special update for you"
                          />
                        </label>
                        <label>
                          Message
                          <textarea
                            required
                            value={userPopup.body}
                            onChange={(event) =>
                              setUserPopup({
                                ...userPopup,
                                body: event.target.value,
                              })
                            }
                            placeholder="Write a short message..."
                          />
                        </label>
                        <div className="personal-popup-extra-grid">
                          <label>
                            Header{" "}
                            <input
                              value={userPopup.header}
                              onChange={(event) =>
                                setUserPopup({
                                  ...userPopup,
                                  header: event.target.value,
                                })
                              }
                              placeholder="Optional"
                            />
                          </label>
                          <label>
                            Footer{" "}
                            <input
                              value={userPopup.footer}
                              onChange={(event) =>
                                setUserPopup({
                                  ...userPopup,
                                  footer: event.target.value,
                                })
                              }
                              placeholder="Optional"
                            />
                          </label>
                        </div>
                        <label className="image-file-picker">
                          Image file
                          <input
                            type="file"
                            accept="image/*"
                            onChange={(event) =>
                              chooseImage(event.target.files?.[0], "user")
                            }
                          />
                          <small>
                            {userPopupImageName || "Optional · max 700 KB"}
                          </small>
                        </label>
                        <div className="personal-popup-extra-grid">
                          <label>
                            Button text{" "}
                            <input
                              value={userPopup.buttonText}
                              onChange={(event) =>
                                setUserPopup({
                                  ...userPopup,
                                  buttonText: event.target.value,
                                })
                              }
                              placeholder="Optional"
                            />
                          </label>
                          <label>
                            Button URL{" "}
                            <input
                              value={userPopup.buttonUrl}
                              onChange={(event) =>
                                setUserPopup({
                                  ...userPopup,
                                  buttonUrl: event.target.value,
                                })
                              }
                              placeholder="https://..."
                            />
                          </label>
                        </div>
                      </div>
                      <div className="personal-popup-preview">
                        <span className="panel-kicker">Live preview</span>
                        <div
                          className={`personal-preview-card ${userPopup.type}`}
                        >
                          {userPopup.imageUrl && (
                            <img
                              className="broadcast-preview-image"
                              src={userPopup.imageUrl}
                              alt=""
                              width={480}
                              height={180}
                              loading="lazy"
                              decoding="async"
                            />
                          )}
                          <span className="preview-popup-kicker">
                            {userPopup.header || "LeadGlut"}
                          </span>
                          <h5>{userPopup.title || "Your popup title"}</h5>
                          <p>
                            {userPopup.body || "Your message will appear here."}
                          </p>
                          {userPopup.buttonText && (
                            <button type="button">
                              {userPopup.buttonText}
                            </button>
                          )}
                          <small>
                            {userPopup.footer || "Personal message"}
                          </small>
                        </div>
                      </div>
                    </div>
                    <button className="primary-button personal-popup-submit">
                      Send personal popup <span>→</span>
                    </button>
                  </form>
                </div>
                <div
                  className={
                    userModalTab === "history"
                      ? "admin-tab-panel"
                      : "admin-tab-panel admin-tab-panel-hidden"
                  }
                >
                  <h4 className="admin-modal-section-title">
                    Recent account history
                  </h4>
                  <div className="admin-user-history">
                    {selectedUser.history.length ? (
                      selectedUser.history.map((item) => {
                        const amount = Number(item.amount || 0);
                        const debit =
                          item.type === "lead_purchase" ||
                          item.type === "discovery_search" ||
                          amount < 0;
                        const detail = item.leadName || item.note || (item.coupon ? `Coupon ${item.coupon}` : "");
                        const secs = item.createdAt?.seconds ?? item.createdAt?._seconds;
                        const when = item.createdAtIso
                          ? new Date(item.createdAtIso).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })
                          : secs
                            ? new Date(secs * 1000).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })
                            : "";
                        return (
                          <div key={item?.id || `${item?.type || "tx"}-${amount}-${when}`}>
                            <strong>
                              {item.type || "Transaction"}
                              {detail ? ` · ${detail}` : ""}
                            </strong>
                            <span>
                              {when ? `${when} · ` : ""}
                              {debit ? "−" : "+"} ₹
                              {Math.abs(amount).toLocaleString("en-IN")}
                            </span>
                          </div>
                        );
                      })
                    ) : (
                      <p className="admin-help">No account transactions yet.</p>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}
        </section>
        <section
          className={
            activeSection === "maintenance"
              ? "admin-card admin-wide maintenance-card"
              : "admin-card admin-wide maintenance-card admin-screen-hidden"
          }
          id="maintenance"
        >
          <span className="panel-kicker">Site controls</span>
          <h2>Maintenance mode</h2>
          <p className="admin-help">
            Choose which parts of the site should be temporarily unavailable.
          </p>
          <form onSubmit={saveMaintenance}>
            <label className="toggle-row">
              <span>
                <strong>Full website</strong>
                <small>
                  Show maintenance page instead of the public landing page.
                </small>
              </span>
              <input
                type="checkbox"
                checked={maintenance.fullWebsite}
                onChange={(event) =>
                  setMaintenance({
                    ...maintenance,
                    fullWebsite: event.target.checked,
                  })
                }
              />
            </label>
            <label className="toggle-row">
              <span>
                <strong>Block dashboard</strong>
                <small>
                  Keep landing page available but prevent signed-in users from
                  opening the dashboard.
                </small>
              </span>
              <input
                type="checkbox"
                checked={maintenance.blockDashboard}
                onChange={(event) =>
                  setMaintenance({
                    ...maintenance,
                    blockDashboard: event.target.checked,
                  })
                }
              />
            </label>
            <label className="toggle-row">
              <span>
                <strong>Block login</strong>
                <small>Stop existing users from signing in.</small>
              </span>
              <input
                type="checkbox"
                checked={maintenance.blockLogin}
                onChange={(event) =>
                  setMaintenance({
                    ...maintenance,
                    blockLogin: event.target.checked,
                  })
                }
              />
            </label>
            <label className="toggle-row">
              <span>
                <strong>Block new users</strong>
                <small>
                  Keep existing login available but stop new account creation.
                </small>
              </span>
              <input
                type="checkbox"
                checked={maintenance.blockNewUsers}
                onChange={(event) =>
                  setMaintenance({
                    ...maintenance,
                    blockNewUsers: event.target.checked,
                  })
                }
              />
            </label>
            <label>
              Maintenance message
              <textarea
                value={maintenance.message}
                onChange={(event) =>
                  setMaintenance({
                    ...maintenance,
                    message: event.target.value,
                  })
                }
              />
            </label>
            <button className="primary-button">
              Save maintenance settings <span>→</span>
            </button>
          </form>
        </section>
        <section
          className={
            activeSection === "flags"
              ? "admin-card admin-wide flags-admin-card"
              : "admin-card admin-wide flags-admin-card admin-screen-hidden"
          }
          id="flags"
        >
          <span className="panel-kicker">Kill switches &amp; Rollouts</span>
          <h2>Feature flags</h2>
          <p className="admin-help">
            Turn individual product capabilities on or off immediately without restarting servers or redeploying code.
          </p>
          <div className="admin-flags-list">
            {(Object.keys(FEATURE_FLAG_LABELS) as FeatureFlagKey[]).map((flagKey) => {
              const meta = FEATURE_FLAG_LABELS[flagKey];
              const flagsObj = data.featureFlags || DEFAULT_FEATURE_FLAGS;
              const isOn = flagsObj[flagKey] !== false;
              const busy = flagSavingKey === flagKey;
              return (
                <label className="toggle-row admin-flag-row" key={flagKey}>
                  <span>
                    <strong>{meta.label}</strong>
                    <small>{meta.description}</small>
                  </span>
                  <div className="admin-flag-control">
                    <span className={`admin-flag-badge ${isOn ? "on" : "off"}`}>
                      {busy ? "Saving…" : isOn ? "Enabled" : "Disabled"}
                    </span>
                    <input
                      type="checkbox"
                      checked={isOn}
                      disabled={Boolean(flagSavingKey)}
                      onChange={async (event) => {
                        const nextVal = event.target.checked;
                        setFlagSavingKey(flagKey);
                        try {
                          const res = await request({
                            action: "updateFlags",
                            flags: { [flagKey]: nextVal },
                          });
                          setData((prev) => ({
                            ...prev,
                            featureFlags: res.featureFlags || {
                              ...(prev.featureFlags || DEFAULT_FEATURE_FLAGS),
                              [flagKey]: nextVal,
                            },
                          }));
                          pushAppToast({
                            type: "success",
                            message: `${meta.label} ${nextVal ? "enabled" : "disabled"}.`,
                          });
                        } catch (error) {
                          pushAppToast({
                            type: "error",
                            message: sanitizeUiError(error, "Could not update feature flag."),
                          });
                        } finally {
                          setFlagSavingKey(null);
                        }
                      }}
                    />
                  </div>
                </label>
              );
            })}
          </div>
        </section>
        <section
          className={
            activeSection === "errors"
              ? "admin-card admin-wide errors-admin-card"
              : "admin-card admin-wide errors-admin-card admin-screen-hidden"
          }
          id="errors"
        >
          <div className="admin-errors-header">
            <div>
              <span className="panel-kicker">Observability &amp; Incidents</span>
              <h2>Error tracker</h2>
              <p className="admin-help">
                Deduplicated server and client runtime errors stored safely with secrets redacted (auto-expires in 30 days).
              </p>
            </div>
            <div className="admin-errors-filter">
              {(["open", "resolved", "all"] as const).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  className={errorFilter === tab ? "active" : ""}
                  onClick={() => setErrorFilter(tab)}
                >
                  {tab === "open" ? "Open" : tab === "resolved" ? "Resolved" : "All"}
                </button>
              ))}
              <button
                type="button"
                className="text-button"
                disabled={Boolean(errorBulkBusy)}
                onClick={() => void resolveBulkErrors("old_versions")}
              >
                {errorBulkBusy === "old_versions" ? "Resolving…" : "Resolve old-build errors"}
              </button>
              <button
                type="button"
                className="text-button"
                disabled={Boolean(errorBulkBusy)}
                onClick={() => void resolveBulkErrors("all")}
              >
                {errorBulkBusy === "all" ? "Clearing…" : "Resolve all open"}
              </button>
            </div>
          </div>
          <div className="admin-errors-list">
            {(() => {
              const items = (data.trackedErrors || []).filter((item) => {
                if (errorFilter === "open") return !item.resolved;
                if (errorFilter === "resolved") return item.resolved;
                return true;
              });
              if (!items.length) {
                return (
                  <p className="admin-help">
                    {errorFilter === "open"
                      ? "Zero open runtime errors recorded. Everything looks healthy."
                      : "No error events match this filter."}
                  </p>
                );
              }
              return items.map((item) => {
                const busy = errorBusyId === item.fingerprint;
                return (
                  <article className={`admin-error-item ${item.resolved ? "resolved" : ""}`} key={item.id || item.fingerprint}>
                    <div className="admin-error-meta">
                      <span className={`severity-pill severity-${item.severity || "error"}`}>
                        {(item.severity || "error").toUpperCase()}
                      </span>
                      <span className="source-pill">{item.source || "server"}</span>
                      <span className="source-pill">v{item.version || "0.1.0"}</span>
                      <code>{item.route || "/"}</code>
                      <span className="count-pill">×{item.count || 1}</span>
                      <small>
                        Last seen{" "}
                        {item.lastSeenAt
                          ? new Date(item.lastSeenAt).toLocaleString("en-IN")
                          : "recently"}
                      </small>
                    </div>
                    <strong className="admin-error-title">{item.message}</strong>
                    {item.stackPreview && (
                      <pre className="admin-error-stack">{item.stackPreview}</pre>
                    )}
                    <div className="admin-error-actions">
                      <button
                        type="button"
                        className="text-button"
                        disabled={busy}
                        onClick={async () => {
                          setErrorBusyId(item.fingerprint);
                          try {
                            const res = await request({
                              action: "resolveError",
                              fingerprint: item.fingerprint,
                              resolved: !item.resolved,
                            });
                            if (res.trackedErrors) {
                              setData((prev) => ({
                                ...prev,
                                trackedErrors: res.trackedErrors,
                              }));
                            }
                            pushAppToast({
                              type: "success",
                              message: item.resolved ? "Error reopened." : "Error marked resolved.",
                            });
                          } catch (error) {
                            pushAppToast({
                              type: "error",
                              message: sanitizeUiError(error, "Could not update error status."),
                            });
                          } finally {
                            setErrorBusyId(null);
                          }
                        }}
                      >
                        {busy ? "Updating…" : item.resolved ? "Reopen" : "Mark resolved"}
                      </button>
                    </div>
                  </article>
                );
              });
            })()}
          </div>
          <div className="admin-errors-header" style={{ marginTop: 28 }}>
            <div>
              <span className="panel-kicker">Dead-Letter Queue</span>
              <h3>Terminally failed background jobs</h3>
              <p className="admin-help">
                Jobs that exhausted all retry attempts land here so you can inspect the cause and replay them safely.
              </p>
            </div>
          </div>
          <div className="admin-errors-list">
            {(() => {
              const dlqItems = data.deadLetterJobs || [];
              if (!dlqItems.length) {
                return <p className="admin-help">Dead-letter queue is empty.</p>;
              }
              return dlqItems.map((dlq) => {
                const busy = errorBusyId === dlq.id;
                return (
                  <article className={`admin-error-item ${dlq.status === "replayed" ? "resolved" : ""}`} key={dlq.id}>
                    <div className="admin-error-meta">
                      <span className="source-pill">{dlq.sourceQueue}</span>
                      <code>{dlq.sourceJobId}</code>
                      <span className="count-pill">attempts: {dlq.attemptCount}</span>
                      <span className="source-pill">{dlq.status}</span>
                    </div>
                    <strong className="admin-error-title">{dlq.errorMessage}</strong>
                    <div className="admin-error-actions">
                      <button
                        type="button"
                        className="text-button"
                        disabled={busy}
                        onClick={async () => {
                          setErrorBusyId(dlq.id);
                          try {
                            const res = await request({ action: "replayDeadLetterJob", id: dlq.id });
                            if (res.deadLetterJobs) {
                              setData((prev) => ({ ...prev, deadLetterJobs: res.deadLetterJobs }));
                            }
                            pushAppToast({
                              type: "success",
                              message: res.message || "Job replayed cleanly.",
                            });
                          } catch (error) {
                            pushAppToast({
                              type: "error",
                              message: sanitizeUiError(error, "Could not replay job."),
                            });
                          } finally {
                            setErrorBusyId(null);
                          }
                        }}
                      >
                        {busy ? "Replaying…" : "Replay job"}
                      </button>
                    </div>
                  </article>
                );
              });
            })()}
          </div>
          <div style={{ marginTop: 22, paddingTop: 18, borderTop: "1px solid var(--border-subtle, #e2e8f0)" }}>
            <div className="section-heading" style={{ marginBottom: 10 }}>
              <div>
                <h2>Security Audit Log (Append-Only Hash Chain)</h2>
                <p>
                  Tamper-evident SHA-256 hash chain for sensitive admin, billing, and auth actions.{" "}
                  {data.auditIntegrity?.valid !== false
                    ? `Verified (${data.auditIntegrity?.count ?? 0} checked).`
                    : `Integrity warning: ${data.auditIntegrity?.reason || "chain mismatch"}.`}
                </p>
              </div>
            </div>
            {(data.auditLogs || []).length === 0 ? (
              <div className="admin-empty-state">No audit log events recorded yet.</div>
            ) : (
              (data.auditLogs || []).slice(0, 20).map((entry) => (
                <article key={entry.id} className="admin-error-row">
                  <div className="admin-error-meta">
                    <span className="count-pill">#{entry.seq}</span>
                    <code>{entry.action}</code>
                    <span className="source-pill">
                      {entry.targetType}:{entry.targetId || "-"}
                    </span>
                    <span className="source-pill">{entry.actorRole}</span>
                  </div>
                  <div style={{ fontSize: 12, opacity: 0.78 }}>
                    Actor <code>{entry.actorUid}</code> at {entry.ts} (hash{" "}
                    <code>{entry.entryHash.slice(0, 12)}…</code>)
                  </div>
                </article>
              ))
            )}
          </div>
        </section>{" "}
        <section
          className={
            activeSection === "popups"
              ? "admin-card admin-wide popup-admin-card"
              : "admin-card admin-wide popup-admin-card admin-screen-hidden"
          }
          id="popups"
        >
          <span className="panel-kicker">Popup broadcaster</span>{" "}
          <h2>{editingPopupId ? "Edit popup" : "Send a popup"}</h2>
          <p className="admin-help">
            Choose one of 10 looks. Image URL, header, footer and button are
            optional.
          </p>
          <form onSubmit={createPopup} className="broadcast-popup-composer">
            <div className="personal-popup-intro">
              <span className="personal-popup-icon">✦</span>
              <div>
                <strong>Broadcast to your users</strong>
                <small>
                  Design the message once and preview it before sending.
                </small>
              </div>
            </div>
            <div className="personal-popup-layout">
              <div className="personal-popup-fields">
                <label>
                  Choose a look
                  <div className="popup-style-grid">
                    {Array.from({ length: 10 }, (_, index) => (
                      <button
                        type="button"
                        className={
                          popup.type === `style-${index + 1}`
                            ? "popup-style-option active"
                            : "popup-style-option"
                        }
                        key={index}
                        onClick={() =>
                          setPopup({ ...popup, type: `style-${index + 1}` })
                        }
                      >
                        <span
                          className={`popup-style-swatch style-${index + 1}`}
                        ></span>
                        <small>{index + 1}</small>
                      </button>
                    ))}
                  </div>
                </label>
                <label>
                  Title
                  <input
                    required
                    value={popup.title}
                    onChange={(event) =>
                      setPopup({ ...popup, title: event.target.value })
                    }
                    placeholder="Important update"
                  />
                </label>
                <label>
                  Header
                  <input
                    value={popup.header}
                    onChange={(event) =>
                      setPopup({ ...popup, header: event.target.value })
                    }
                  />
                </label>
                <label>
                  Footer
                  <input
                    value={popup.footer}
                    onChange={(event) =>
                      setPopup({ ...popup, footer: event.target.value })
                    }
                  />
                </label>
                <div className="image-source-picker">
                  <label>
                    <span>Image URL</span>
                    <input
                      value={
                        popup.imageUrl.startsWith("data:image/")
                          ? ""
                          : popup.imageUrl
                      }
                      onChange={(event) =>
                        setPopup({ ...popup, imageUrl: event.target.value })
                      }
                      placeholder="https://..."
                    />
                  </label>
                  <span className="image-or">OR</span>
                  <label className="image-file-picker">
                    <span>Choose image file</span>
                    <input
                      type="file"
                      accept="image/*"
                      onChange={(event) =>
                        chooseImage(event.target.files?.[0], "global")
                      }
                    />
                    <small>
                      {popupImageName || "PNG, JPG or WebP · max 700 KB"}
                    </small>
                  </label>
                </div>
                <label>
                  Button text
                  <input
                    value={popup.buttonText}
                    onChange={(event) =>
                      setPopup({ ...popup, buttonText: event.target.value })
                    }
                    placeholder="Learn more"
                  />
                </label>
                <label>
                  Button URL
                  <input
                    value={popup.buttonUrl}
                    onChange={(event) =>
                      setPopup({ ...popup, buttonUrl: event.target.value })
                    }
                    placeholder="https://..."
                  />
                </label>
                <div className="notification-style-grid">
                  <label>Auto-close timer (seconds)<input type="number" min="0" max="60" value={popup.duration} onChange={(event) => setPopup({ ...popup, duration: Number(event.target.value) })} /><small>0 keeps it open until dismissed.</small></label>
                  <label>Card colour<input type="color" value={popup.backgroundColor} onChange={(event) => setPopup({ ...popup, backgroundColor: event.target.value })} /></label>
                  <label>Accent colour<input type="color" value={popup.accentColor} onChange={(event) => setPopup({ ...popup, accentColor: event.target.value })} /></label>
                </div>
                <label className="admin-wide-label">
                  Message
                  <textarea
                    required
                    value={popup.body}
                    onChange={(event) =>
                      setPopup({ ...popup, body: event.target.value })
                    }
                  />
                </label>{" "}
                <div className="personal-popup-extra-grid">
                  <label>
                    Button text
                    <input
                      value={popup.buttonText}
                      onChange={(event) =>
                        setPopup({ ...popup, buttonText: event.target.value })
                      }
                      placeholder="Optional"
                    />
                  </label>
                  <label>
                    Button URL
                    <input
                      value={popup.buttonUrl}
                      onChange={(event) =>
                        setPopup({ ...popup, buttonUrl: event.target.value })
                      }
                      placeholder="https://..."
                    />
                  </label>
                </div>
              </div>
              <div className="personal-popup-preview">
                <span className="panel-kicker">Live preview</span>
                <div className={`personal-preview-card ${popup.type}`} style={{ backgroundColor: popup.backgroundColor, borderColor: popup.accentColor }}>
                  {popup.imageUrl && (
                    <img
                      className="broadcast-preview-image"
                      src={popup.imageUrl}
                      alt=""
                      width={480}
                      height={180}
                      loading="lazy"
                      decoding="async"
                    />
                  )}
                  <span className="preview-popup-kicker">
                    {popup.header || "LeadGlut"}
                  </span>
                  <h5>{popup.title || "Your popup title"}</h5>
                  <p>{popup.body || "Your message will appear here."}</p>
                  {popup.buttonText && (
                    <button type="button" style={{ backgroundColor: popup.accentColor }}>{popup.buttonText}</button>
                  )}
                  <small>{popup.footer || "Broadcast message"}</small>
                </div>
              </div>
            </div>
            <div className="broadcast-popup-actions">
              <button className="primary-button">
                {editingPopupId ? "Update popup" : "Send popup"} <span>→</span>
              </button>
              {editingPopupId && (
                <button
                  type="button"
                  className="text-button"
                  onClick={() => {
                    setEditingPopupId(null);
                    setPopup({
                      title: "",
                      header: "",
                      body: "",
                      footer: "",
                      imageUrl: "",
                      buttonText: "",
                      buttonUrl: "",
                      duration: 0,
                      backgroundColor: "#ffffff",
                      accentColor: "#5b4cf5",
                      type: "style-1",
                    });
                  }}
                >
                  Cancel edit
                </button>
              )}
            </div>
          </form>
        </section>{" "}
        <section
          className={
            activeSection === "popups"
              ? "admin-card admin-wide popup-history-card"
              : "admin-card admin-wide popup-history-card admin-screen-hidden"
          }
          id="popup-history"
        >
          <span className="panel-kicker">Popup history</span>
          <h2>Sent popups</h2>
          <div className="admin-table">
            {data.popups.length ? (
              data.popups.filter((item) => Boolean(item?.id)).map((item) => (
                <div key={item.id}>
                  <strong>{item.title}</strong>
                  <span>{item.type}</span>
                  <button
                    type="button"
                    className="text-button"
                    onClick={() => editPopup(item)}
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    className="coupon-off coupon-action"
                    onClick={() => void deletePopup(item.id)}
                  >
                    Delete
                  </button>
                </div>
              ))
            ) : (
              <p className="admin-help">No popups sent yet.</p>
            )}
          </div>
        </section>
        <section
          className={
            activeSection === "leads"
              ? "admin-card admin-wide"
              : "admin-card admin-wide admin-screen-hidden"
          }
          id="leads"
        >
          <span className="panel-kicker">Lead library</span>
          <h2>Add to Available leads (₹1/lead)</h2>
          <p className="admin-help">
            Add individual leads directly into Available leads so users can purchase them for ₹1 into Saved leads, or paste a bulk JSON array below.
          </p>
          <form onSubmit={addSingleAvailableLead} className="admin-single-lead-form">
            <label>
              Business name
              <input
                required
                value={singleLead.businessName}
                onChange={(event) => setSingleLead({ ...singleLead, businessName: event.target.value })}
                placeholder="Acme Dental Studio"
              />
            </label>
            <label>
              Indian mobile (+91)
              <input
                required
                value={singleLead.phone}
                onChange={(event) => setSingleLead({ ...singleLead, phone: event.target.value })}
                placeholder="+91 98765 43210"
              />
            </label>
            <label>
              City
              <input
                required
                value={singleLead.city}
                onChange={(event) => setSingleLead({ ...singleLead, city: event.target.value })}
                placeholder="Delhi"
              />
            </label>
            <label>
              Category
              <input
                required
                value={singleLead.category}
                onChange={(event) => setSingleLead({ ...singleLead, category: event.target.value })}
                placeholder="Dental clinics"
              />
            </label>
            <label>
              Email (optional)
              <input
                type="email"
                value={singleLead.email}
                onChange={(event) => setSingleLead({ ...singleLead, email: event.target.value })}
                placeholder="hello@business.in"
              />
            </label>
            <label>
              Instagram (optional)
              <input
                value={singleLead.instagram}
                onChange={(event) => setSingleLead({ ...singleLead, instagram: event.target.value })}
                placeholder="https://instagram.com/handle"
              />
            </label>
            <button className="primary-button" type="submit">
              Add to Available leads <span>→</span>
            </button>
          </form>
          <p className="admin-help">
            Or paste a JSON array with fields like <code>businessName</code>,{" "}
            <code>phone</code>, <code>city</code>, <code>category</code> and{" "}
            <code>website</code>.
          </p>
          <form onSubmit={importLeads}>
            <textarea
              value={importText}
              onChange={(event) => setImportText(event.target.value)}
              placeholder={
                '[{"businessName":"Acme Studio","phone":"+919876543210","city":"Delhi","category":"SaaS"}]'
              }
            />
            <button className="primary-button">
              Import JSON leads <span>→</span>
            </button>
          </form>
        </section>
      </div>
      </div>
      {manualUpiApproveTarget && (
        <div className="admin-upi-modal-backdrop" onClick={() => setManualUpiApproveTarget(null)}>
          <div
            className="admin-upi-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="approve-upi-dialog-title"
            onClick={(event) => event.stopPropagation()}
          >
            <h3 id="approve-upi-dialog-title">Confirm wallet credit</h3>
            <p className="admin-help" style={{ margin: 0 }}>
              Approve recharge of <strong>₹{manualUpiApproveTarget.amountInr.toLocaleString("en-IN")}</strong> for{" "}
              <strong>{manualUpiApproveTarget.userEmail || manualUpiApproveTarget.uid}</strong>?
            </p>
            <div style={{ display: "grid", gap: 6, fontSize: 13 }}>
              <span>UTR / Ref: <code>{manualUpiApproveTarget.utr}</code></span>
              <span>Payee UPI: <code>{manualUpiApproveTarget.upiIdSnapshot || "-"}</code></span>
            </div>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 10 }}>
              <button
                type="button"
                className="text-button"
                disabled={Boolean(manualUpiDecisionBusyId)}
                onClick={() => setManualUpiApproveTarget(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="primary-button"
                disabled={Boolean(manualUpiDecisionBusyId)}
                onClick={() => void decideManualUpi(manualUpiApproveTarget, "approve")}
              >
                {manualUpiDecisionBusyId === manualUpiApproveTarget.id
                  ? "Crediting…"
                  : `Approve & Credit ₹${manualUpiApproveTarget.amountInr.toLocaleString("en-IN")}`}
              </button>
            </div>
          </div>
        </div>
      )}
      {manualUpiRejectTarget && (
        <div className="admin-upi-modal-backdrop" onClick={() => setManualUpiRejectTarget(null)}>
          <div
            className="admin-upi-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="reject-upi-dialog-title"
            onClick={(event) => event.stopPropagation()}
          >
            <h3 id="reject-upi-dialog-title">Reject UPI request</h3>
            <p className="admin-help" style={{ margin: 0 }}>
              Rejecting <strong>₹{manualUpiRejectTarget.amountInr.toLocaleString("en-IN")}</strong> (UTR{" "}
              <code>{manualUpiRejectTarget.utr}</code>) will not credit the wallet.
            </p>
            <label style={{ display: "grid", gap: 6, fontSize: 13 }}>
              Rejection reason shown to user
              <input
                type="text"
                maxLength={280}
                value={manualUpiRejectReason}
                onChange={(event) => setManualUpiRejectReason(event.target.value)}
                placeholder="e.g. UTR not found in PhonePe bank statement"
              />
            </label>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 10 }}>
              <button
                type="button"
                className="text-button"
                disabled={Boolean(manualUpiDecisionBusyId)}
                onClick={() => setManualUpiRejectTarget(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="primary-button"
                disabled={Boolean(manualUpiDecisionBusyId)}
                onClick={() =>
                  void decideManualUpi(manualUpiRejectTarget, "reject", manualUpiRejectReason)
                }
              >
                {manualUpiDecisionBusyId === manualUpiRejectTarget.id ? "Rejecting…" : "Confirm Reject"}
              </button>
            </div>
          </div>
        </div>
      )}
      {manualUpiPreviewUrl && (
        <div className="admin-upi-modal-backdrop" onClick={() => setManualUpiPreviewUrl(null)}>
          <div
            className="admin-upi-modal admin-upi-modal-wide"
            role="dialog"
            aria-modal="true"
            aria-label="Payment screenshot preview"
            onClick={(event) => event.stopPropagation()}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <strong>Payment Screenshot</strong>
              <button type="button" className="text-button" onClick={() => setManualUpiPreviewUrl(null)}>
                Close
              </button>
            </div>
            <img
              src={manualUpiPreviewUrl}
              alt="User uploaded UPI payment screenshot"
              style={{ maxWidth: "100%", maxHeight: "70vh", objectFit: "contain", borderRadius: 10 }}
            />
          </div>
        </div>
      )}
    </main>
  );
}
