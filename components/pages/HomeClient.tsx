"use client";

import dynamic from "next/dynamic";
import { FormEvent, useEffect, useLayoutEffect, useRef, useState } from "react";

const useIsomorphicLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect;
import type { AuthProvider } from "firebase/auth";
import { canonicalEmail, isDisposableEmail } from "../../lib/email-identity";
import {
  sendCustomAuthEmail,
  sendEmailVerificationOtp,
  verifyEmailOtpCode,
} from "../../lib/custom-auth-email";
import {
  formatPhoneAuthError,
  formatPhoneForDisplay,
  isValidOtpCode,
  normalizeOtpCode,
  normalizePhoneToE164,
} from "../../lib/phone-identity";
import { performPasskeySignIn } from "../../lib/webauthn-client";
import {
  isPopupDismissedCode,
  mapSignInAuthError,
  mapSocialAuthError,
  SIGN_IN_AUTH_MESSAGES,
  waitForAuthTimingFloor,
} from "../../lib/auth-error-copy";
import {
  fetchWithTimeout,
  readApiJson,
  sanitizeUiError,
} from "../../lib/safe-fetch";
import { ActionFeedback } from "../../components/ActionFeedback";
import { ArrowUpRight, Check, Compass, Play, Sparkles, Wrench } from "lucide-react";
import { BrandMark, Logo } from "../../components/BrandGlyphs";
import { GlassSurface } from "../../components/GlassSurface";
import { LiquidGlassPillBar } from "../../components/LiquidGlassPillBar";
import { ProgressiveBlurBackdrop } from "../../components/ProgressiveBlurBackdrop";
import { captureBrowserGrowthAttribution } from "../../lib/growth-attribution-core";
import { ShareActions } from "../../components/seo/ShareActions";
import { PasswordInput } from "../../components/PasswordInput";
import { ThemeToggleButton } from "../../components/ThemeToggle";
import { pushAppToast } from "../../components/ToastViewport";
import { AutoShowcase } from "../../components/pages/AutoShowcase";
import { LandingPage } from "../../components/pages/LandingPage";
import { LandingHeroVisual } from "../../components/pages/LandingHeroVisual";
import { LandingQuickFinder } from "../../components/pages/LandingQuickFinder";
import { SampleLeadsPreview } from "../../components/pages/SampleLeadsPreview";
import { DEFAULT_APP_PRICING, normalizeAppPricingSettings, type AppPricingSettings } from "../../lib/pricing-config-shared";
import { SmartLink } from "../../components/SmartLink";
import { useDialogEscapeAndFocus } from "../../components/useDialogEscapeAndFocus";
import { isChunkLoadError, refreshPoisonedChunkAndReload } from "../../lib/chunk-recovery";
import { AEO_ANSWER_BLOCKS, LANDING_FAQS, OFFICIAL_SOCIAL_PROFILES } from "../../lib/seo";
import type {
  DashboardMaintenanceSettings,
  InitialWorkspaceState,
} from "../../components/DashboardClient";
import type { PendingTeamInviteView } from "../../components/dashboard/TeamAndBillingPanels";

const LiveLeadPreview = dynamic(
  () => import("../../components/pages/LiveLeadPreview").then((m) => m.LiveLeadPreview),
  { ssr: false },
);

const TwoFactorGateModal = dynamic(
  () =>
    import("../../components/dashboard/TwoFactorPanels").then(
      (m) => m.TwoFactorGateModal,
    ),
  { ssr: false },
);

const DashboardClient = dynamic(() => import("../../components/DashboardClient"), {
  ssr: false,
  loading: () => (
    <main id="main-content" tabIndex={-1} className="auth-loading-screen">
      <div className="preloader-orbit">
        <span className="preloader-core"><BrandMark size={58} /></span>
        <i></i>
        <i></i>
        <i></i>
      </div>
      <div className="preloader-brand">LeadGlut</div>
      <p>Preparing your workspace</p>
      <div className="preloader-progress">
        <span></span>
      </div>
      <small>Loading modules · Syncing workspace</small>
    </main>
  ),
});

type View = "landing" | "dashboard";

const DEFAULT_MAINTENANCE: DashboardMaintenanceSettings = {
  fullWebsite: false,
  blockLogin: false,
  blockDashboard: false,
  blockNewUsers: false,
  message: "We are making a few improvements. Please check back soon.",
};

type HomeAuthRuntime = Pick<
  typeof import("firebase/auth"),
  | "browserLocalPersistence"
  | "createUserWithEmailAndPassword"
  | "onAuthStateChanged"
  | "reload"
  | "setPersistence"
  | "signInWithCustomToken"
  | "signInWithEmailAndPassword"
  | "updateProfile"
> &
  Pick<
    typeof import("../../lib/firebase"),
    | "auth"
    | "createFacebookAuthProvider"
    | "createGoogleAuthProvider"
    | "signInWithSocialPopup"
  > & {
    firebaseSignOut: typeof import("firebase/auth")["signOut"];
  };

let homeAuthRuntimePromise: Promise<HomeAuthRuntime> | null = null;

function loadHomeAuthRuntime(): Promise<HomeAuthRuntime> {
  if (!homeAuthRuntimePromise) {
    homeAuthRuntimePromise = Promise.all([
      import("firebase/auth"),
      import("../../lib/firebase"),
    ])
      .then(([authSdk, firebase]) => ({
        browserLocalPersistence: authSdk.browserLocalPersistence,
        createUserWithEmailAndPassword: authSdk.createUserWithEmailAndPassword,
        onAuthStateChanged: authSdk.onAuthStateChanged,
        reload: authSdk.reload,
        setPersistence: authSdk.setPersistence,
        signInWithCustomToken: authSdk.signInWithCustomToken,
        signInWithEmailAndPassword: authSdk.signInWithEmailAndPassword,
        updateProfile: authSdk.updateProfile,
        firebaseSignOut: authSdk.signOut,
        auth: firebase.auth,
        createFacebookAuthProvider: firebase.createFacebookAuthProvider,
        createGoogleAuthProvider: firebase.createGoogleAuthProvider,
        signInWithSocialPopup: firebase.signInWithSocialPopup,
      }))
      .catch((error: unknown) => {
        homeAuthRuntimePromise = null;
        throw error;
      });
  }
  return homeAuthRuntimePromise;
}

function syncSessionUiHintCookie(active: boolean) {
  if (typeof document === "undefined") return;
  try {
    const secureSuffix =
      typeof window !== "undefined" && window.location?.protocol === "https:"
        ? "; Secure"
        : "";
    if (active) {
      document.cookie = `leadglut_ui_hint=1; path=/; max-age=2592000; SameSite=Lax${secureSuffix}`;
      try {
        window.localStorage.setItem("leadglut_session_hint", "1");
      } catch {
        // Ignore storage errors in restricted browsing modes
      }
    } else {
      document.cookie = `leadglut_ui_hint=; path=/; max-age=0; SameSite=Lax${secureSuffix}`;
      try {
        window.localStorage.removeItem("leadglut_session_hint");
      } catch {
        // Ignore storage errors
      }
      document.documentElement.removeAttribute("data-session-pending");
    }
  } catch {
    // Optional UX hint only
  }
}

export function HomeClient({
  initialSessionHint = false,
  initialPricing,
}: {
  initialSessionHint?: boolean;
  initialPricing?: AppPricingSettings;
}) {
  const [view, setView] = useState<View>("landing");
  const [authReady, setAuthReady] = useState(false);
  const [authRuntimeReady, setAuthRuntimeReady] = useState(false);
  const [clientSessionHint, setClientSessionHint] = useState(initialSessionHint);
  const [livePricing, setLivePricing] = useState<AppPricingSettings>(() =>
    normalizeAppPricingSettings(initialPricing || DEFAULT_APP_PRICING),
  );
  useEffect(() => {
    if (view !== "landing") return;
    let active = true;
    void fetch("/api/pricing", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((payload) => {
        if (!active || !payload?.settings) return;
        setLivePricing(normalizeAppPricingSettings(payload.settings));
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [view]);
  const authReadyRef = useRef(false);
  const authRuntimeRef = useRef<HomeAuthRuntime | null>(null);
  const authListenerStarterRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    authReadyRef.current = authReady;
  }, [authReady]);

  useIsomorphicLayoutEffect(() => {
    if (typeof window === "undefined") return;
    try {
      const url = new URL(window.location.href);
      const hasTab = Boolean((url.searchParams.get("tab") || "").trim());
      const hasModalParam = url.searchParams.get("auth") === "signin" || url.searchParams.get("signup") === "1";
      const hasHintCookie = /(?:^|;\s*)(?:leadglut_ui_hint=1|lg_2fa_session=)/.test(document.cookie || "");
      let hasLocalHint = false;
      try {
        hasLocalHint = window.localStorage.getItem("leadglut_session_hint") === "1";
      } catch {
        hasLocalHint = false;
      }
      if (!initialSessionHint && !hasModalParam && (hasTab || hasHintCookie || hasLocalHint)) {
        setClientSessionHint(true);
      }
    } catch {
      // Optional UX hint only
    }
  }, [initialSessionHint]);

  const [authUid, setAuthUid] = useState<string | null>(null);
  const [userEmail, setUserEmail] = useState<string | null>(null);
  const [userName, setUserName] = useState("there");
  const [workspaceHydration, setWorkspaceHydration] = useState<{
    resolved: boolean;
    workspace: InitialWorkspaceState | null;
    pendingInvites: PendingTeamInviteView[];
  }>({ resolved: false, workspace: null, pendingInvites: [] });

  const [landingNavId, setLandingNavId] = useState("how");
  const [authOpen, setAuthOpen] = useState(false);
  useDialogEscapeAndFocus(authOpen, () => setAuthOpen(false));
  const [authMode, setAuthMode] = useState<"signin" | "signup" | "reset" | "verify" | "phone">(
    "signup",
  );
  const [authEmail, setAuthEmail] = useState("");
  const [authPassword, setAuthPassword] = useState("");
  const [emailOtpCode, setEmailOtpCode] = useState("");
  const [emailOtpCooldown, setEmailOtpCooldown] = useState(0);
  const [phoneLoginNumber, setPhoneLoginNumber] = useState("");
  const [phoneLoginOtp, setPhoneLoginOtp] = useState("");
  const [phoneLoginChallengePhone, setPhoneLoginChallengePhone] = useState("");
  const [phoneLoginOtpSent, setPhoneLoginOtpSent] = useState(false);
  const [phoneLoginCooldown, setPhoneLoginCooldown] = useState(0);
  const [fullName, setFullName] = useState("");
  const [authError, setAuthError] = useState("");
  const [authMessage, setAuthMessage] = useState("");
  const [authFieldErrors, setAuthFieldErrors] = useState<{
    name?: string;
    email?: string;
    password?: string;
  }>({});
  const [authLoading, setAuthLoading] = useState(false);

  const [blockedAccount, setBlockedAccount] = useState<{
    permanent: boolean;
    until: string | null;
  } | null>(null);
  const [signOutConfirmOpen, setSignOutConfirmOpen] = useState(false);
  const [twoFactorRequired, setTwoFactorRequired] = useState(false);
  const [maintenance, setMaintenance] = useState<DashboardMaintenanceSettings>(
    DEFAULT_MAINTENANCE,
  );
  const [maintenanceNoticeOpen, setMaintenanceNoticeOpen] = useState(false);

  useIsomorphicLayoutEffect(() => {
    if (typeof document === "undefined") return;
    if (
      view === "dashboard" ||
      authReady ||
      maintenance.fullWebsite ||
      Boolean(blockedAccount) ||
      Boolean(twoFactorRequired && authUid)
    ) {
      document.documentElement.removeAttribute("data-session-pending");
    }
  }, [authReady, authUid, blockedAccount, maintenance.fullWebsite, twoFactorRequired, view]);

  const pendingVerificationRef = useRef(false);
  const maintenanceRef = useRef(maintenance);
  maintenanceRef.current = maintenance;
  const authMessageRef = useRef(authMessage);
  authMessageRef.current = authMessage;
  const maintenanceCacheRef = useRef<{
    value: DashboardMaintenanceSettings;
    checkedAt: number;
  } | null>(null);

  useEffect(() => {
    captureBrowserGrowthAttribution();
    const url = new URL(window.location.href);
    let mutated = false;
    if (url.searchParams.has("_cr")) {
      url.searchParams.delete("_cr");
      mutated = true;
    }
    const intentNiche = (url.searchParams.get("niche") || "").trim();
    const intentCity = (url.searchParams.get("city") || "").trim();
    if (intentNiche || intentCity) {
      try {
        window.localStorage.setItem(
          "leadglut-discovery-prefill",
          JSON.stringify({ category: intentNiche, location: intentCity }),
        );
      } catch {
        // Optional onboarding handoff only
      }
      if (url.searchParams.has("niche")) {
        url.searchParams.delete("niche");
        mutated = true;
      }
      if (url.searchParams.has("city")) {
        url.searchParams.delete("city");
        mutated = true;
      }
    }
    if (url.searchParams.get("auth") === "signin") {
      setAuthMode("signin");
      setAuthOpen(true);
      url.searchParams.delete("auth");
      mutated = true;
    } else if (url.searchParams.get("signup") === "1") {
      setAuthMode("signup");
      setAuthOpen(true);
      url.searchParams.delete("signup");
      mutated = true;
    }
    if (!mutated) return;
    window.history.replaceState(
      window.history.state,
      "",
      `${url.pathname}${url.search}${url.hash}`,
    );
  }, []);

  useEffect(() => {
    const onUnhandledRejection = (event: PromiseRejectionEvent) => {
      if (isChunkLoadError(event.reason)) {
        void refreshPoisonedChunkAndReload(event.reason, { throttleMs: 15_000 });
      }
    };
    window.addEventListener("unhandledrejection", onUnhandledRejection);
    return () => window.removeEventListener("unhandledrejection", onUnhandledRejection);
  }, []);

  useEffect(() => {
    let mounted = true;
    let unsubscribe = () => {};
    let authListenerStarted = false;

    const startupSafetyTimer = window.setTimeout(() => {
      if (!mounted || authReadyRef.current) return;
      const currentUser = authRuntimeRef.current?.auth.currentUser;
      if (currentUser) {
        const isPasswordUser = currentUser.providerData.some(
          (provider) => provider.providerId === "password",
        );
        if (
          !pendingVerificationRef.current &&
          (!isPasswordUser || currentUser.emailVerified)
        ) {
          syncSessionUiHintCookie(true);
          setAuthUid(currentUser.uid);
          setUserEmail(currentUser.email || null);
          setUserName(
            currentUser.displayName || currentUser.email?.split("@")[0] || "there",
          );
          setView("dashboard");
        } else {
          syncSessionUiHintCookie(false);
          setView("landing");
        }
      } else {
        syncSessionUiHintCookie(false);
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
          3500,
        );
        const parsed = await readApiJson<{
          maintenance?: DashboardMaintenanceSettings;
        }>(response);
        if (!parsed.ok || !parsed.data.maintenance) return maintenanceRef.current;
        maintenanceCacheRef.current = {
          value: parsed.data.maintenance,
          checkedAt: Date.now(),
        };
        if (mounted) setMaintenance(parsed.data.maintenance);
        return parsed.data.maintenance;
      } catch {
        return maintenanceRef.current;
      }
    };

    const initialMaintenance = fetchMaintenance();
    const currentUrl = new URL(window.location.href);
    const hasTabParam = Boolean((currentUrl.searchParams.get("tab") || "").trim());
    const hasAuthModalParam =
      currentUrl.searchParams.get("auth") === "signin" ||
      currentUrl.searchParams.get("signup") === "1";
    let hasLocalSessionHint = false;
    try {
      hasLocalSessionHint = window.localStorage.getItem("leadglut_session_hint") === "1";
    } catch {
      hasLocalSessionHint = false;
    }
    const hasSessionHint = document.cookie
      .split(";")
      .some((cookie) => {
        const trimmed = cookie.trim();
        return trimmed === "leadglut_ui_hint=1" || trimmed.startsWith("lg_2fa_session=");
      }) ||
      hasLocalSessionHint ||
      (!hasAuthModalParam && hasTabParam);

    const startAuthListener = () => {
      if (!mounted || authListenerStarted) return;
      authListenerStarted = true;
      void loadHomeAuthRuntime()
        .then(async (runtime) => {
          if (!mounted) return;
          authRuntimeRef.current = runtime;
          setAuthRuntimeReady(true);
          await runtime.setPersistence(runtime.auth, runtime.browserLocalPersistence);
          if (!mounted) return;
          unsubscribe = runtime.onAuthStateChanged(runtime.auth, async (user) => {
            if (!mounted) return;
            if (!user) {
              window.clearTimeout(startupSafetyTimer);
              syncSessionUiHintCookie(false);
              setAuthUid(null);
              setUserEmail(null);
              setWorkspaceHydration({ resolved: false, workspace: null, pendingInvites: [] });
              setBlockedAccount(null);
              setTwoFactorRequired(false);
              setView("landing");
              setAuthReady(true);
              return;
            }

            const isPasswordUser = user.providerData.some(
              (provider) => provider.providerId === "password",
            );
            if (
              pendingVerificationRef.current ||
              (isPasswordUser && !user.emailVerified)
            ) {
              window.clearTimeout(startupSafetyTimer);
              syncSessionUiHintCookie(false);
              setAuthUid(null);
              setUserEmail(user.email || null);
              setView("landing");
              setAuthReady(true);
              setAuthOpen(true);
              setAuthMode("verify");
              if (!authMessageRef.current) {
                setAuthMessage("Enter the 6-digit code sent to your email, or click Resend code.");
              }
              return;
            }

            const fallbackName =
              user.displayName || user.email?.split("@")[0] || "there";
            setUserName(fallbackName);
            setUserEmail(user.email || null);

            const [maintenanceConfig, accountResponse] = await Promise.all([
              Promise.race([
                initialMaintenance,
                new Promise<DashboardMaintenanceSettings>((resolve) =>
                  window.setTimeout(() => resolve(DEFAULT_MAINTENANCE), 900),
                ),
              ]),
              Promise.race([
                user
                  .getIdToken()
                  .then((token) =>
                    fetchWithTimeout(
                      "/api/account/status",
                      {
                        headers: { Authorization: `Bearer ${token}` },
                        cache: "no-store",
                      },
                      4200,
                    ),
                  )
                  .catch(() => null),
                new Promise<Response | null>((resolve) =>
                  window.setTimeout(() => resolve(null), 3200),
                ),
              ]),
            ]);

            if (!mounted) return;
            if (maintenanceConfig.fullWebsite || maintenanceConfig.blockDashboard) {
              window.clearTimeout(startupSafetyTimer);
              setView("landing");
              setAuthReady(true);
              setMaintenanceNoticeOpen(true);
              return;
            }

            if (accountResponse) {
              const parsedAccount = await readApiJson<{
                blocked?: boolean;
                permanentlyBlocked?: boolean;
                blockedUntil?: string | null;
                isAdmin?: boolean;
                twoFactorRequired?: boolean;
                code?: string;
                workspace?: InitialWorkspaceState;
                pendingInvites?: PendingTeamInviteView[];
              }>(accountResponse);
              if (!mounted) return;
              if (parsedAccount.ok) {
                if (parsedAccount.data.isAdmin) {
                  window.clearTimeout(startupSafetyTimer);
                  syncSessionUiHintCookie(false);
                  await runtime.firebaseSignOut(runtime.auth);
                  setWorkspaceHydration({ resolved: false, workspace: null, pendingInvites: [] });
                  setAuthError("This admin account can only access the admin panel.");
                  setAuthMode("signin");
                  setAuthOpen(true);
                  setView("landing");
                  setAuthReady(true);
                  return;
                }
                if (parsedAccount.data.blocked) {
                  window.clearTimeout(startupSafetyTimer);
                  setWorkspaceHydration({ resolved: false, workspace: null, pendingInvites: [] });
                  setBlockedAccount({
                    permanent: Boolean(parsedAccount.data.permanentlyBlocked),
                    until: parsedAccount.data.blockedUntil || null,
                  });
                  setAuthUid(user.uid);
                  setView("landing");
                  setAuthReady(true);
                  return;
                }
                if (parsedAccount.data.workspace) {
                  setWorkspaceHydration({
                    resolved: true,
                    workspace: parsedAccount.data.workspace,
                    pendingInvites: Array.isArray(parsedAccount.data.pendingInvites)
                      ? parsedAccount.data.pendingInvites
                      : [],
                  });
                }
                setTwoFactorRequired(false);
                setBlockedAccount(null);
              } else if (
                parsedAccount.status === 403 &&
                (parsedAccount.data.twoFactorRequired ||
                  parsedAccount.data.code === "TWO_FACTOR_REQUIRED")
              ) {
                window.clearTimeout(startupSafetyTimer);
                setAuthUid(user.uid);
                setTwoFactorRequired(true);
                setAuthOpen(false);
                setView("landing");
                setAuthReady(true);
                return;
              } else if (parsedAccount.status === 401 || parsedAccount.status === 403) {
                window.clearTimeout(startupSafetyTimer);
                syncSessionUiHintCookie(false);
                await runtime.firebaseSignOut(runtime.auth);
                setAuthError(
                  sanitizeUiError(
                    parsedAccount.data.error,
                    "Your session could not be verified. Please sign in again.",
                  ),
                );
                setAuthMode("signin");
                setAuthOpen(true);
                setView("landing");
                setAuthReady(true);
                return;
              }
            }

            window.clearTimeout(startupSafetyTimer);
            syncSessionUiHintCookie(true);
            setAuthUid(user.uid);
            setBlockedAccount(null);
            setTwoFactorRequired(false);
            setView("dashboard");
            setAuthOpen(false);
            setAuthReady(true);
          });
        })
        .catch(() => {
          authListenerStarted = false;
          window.clearTimeout(startupSafetyTimer);
          syncSessionUiHintCookie(false);
          setAuthError("Firebase authentication could not be initialized.");
          setAuthReady(true);
        });
    };

    authListenerStarterRef.current = startAuthListener;
    if (hasSessionHint) {
      startAuthListener();
    } else {
      window.clearTimeout(startupSafetyTimer);
      setAuthReady(true);
    }

    return () => {
      mounted = false;
      authListenerStarterRef.current = null;
      window.clearTimeout(startupSafetyTimer);
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (authOpen) authListenerStarterRef.current?.();
  }, [authOpen]);

  useEffect(() => {
    if (emailOtpCooldown <= 0) return;
    const timer = window.setInterval(() => {
      setEmailOtpCooldown((prev) => (prev > 1 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [emailOtpCooldown]);

  useEffect(() => {
    if (phoneLoginCooldown <= 0) return;
    const timer = window.setInterval(() => {
      setPhoneLoginCooldown((prev) => (prev > 1 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [phoneLoginCooldown]);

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
    pendingVerificationRef.current = false;
    setAuthMode(mode);
    setEmailOtpCode("");
    setEmailOtpCooldown(0);
    setPhoneLoginOtp("");
    setPhoneLoginOtpSent(false);
    setPhoneLoginChallengePhone("");
    setPhoneLoginCooldown(0);
    setAuthError("");
    setAuthMessage("");
    setAuthFieldErrors({});
    setAuthOpen(true);
  };

  const requestHomePhoneLoginOtp = async () => {
    if (authLoading) return;
    setAuthError("");
    setAuthMessage("");
    const normalizedPhone = normalizePhoneToE164(phoneLoginNumber);
    if (!normalizedPhone) {
      setAuthError("Enter a valid 10-digit Indian mobile number.");
      return;
    }
    setAuthLoading(true);
    try {
      setPhoneLoginNumber(formatPhoneForDisplay(normalizedPhone));
      const response = await fetchWithTimeout(
        "/api/auth/phone/login/send",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ phoneNumber: normalizedPhone }),
        },
        12_000,
      );
      const parsed = await readApiJson<{ ok?: boolean; error?: string; retryAfterSec?: number }>(response);
      if (!parsed.ok) {
        const retrySec = Number(parsed.data.retryAfterSec || 0);
        if (response.status === 429 && retrySec > 0) {
          setPhoneLoginCooldown(retrySec);
        }
        throw new Error(parsed.data.error || "Could not send login OTP.");
      }
      setPhoneLoginOtp("");
      setPhoneLoginOtpSent(true);
      setPhoneLoginChallengePhone(normalizedPhone);
      setPhoneLoginCooldown(60);
      setAuthMessage(
        `If a LeadGlut account is linked to this number, a 6-digit OTP will arrive by SMS at ${formatPhoneForDisplay(normalizedPhone)}.`,
      );
    } catch (error) {
      setAuthError(formatPhoneAuthError(error, "Could not send mobile login OTP."));
    } finally {
      setAuthLoading(false);
    }
  };

  const enterApp = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setAuthError("");
    setAuthMessage("");
    setAuthFieldErrors({});

    const nextFieldErrors: { name?: string; email?: string; password?: string } = {};
    if (authMode !== "verify" && authMode !== "phone") {
      if (!authEmail.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(authEmail.trim())) {
        nextFieldErrors.email = "Enter a valid email address (e.g. you@company.com).";
      } else if (authMode === "signup" && isDisposableEmail(authEmail)) {
        nextFieldErrors.email = "Disposable email addresses are not supported.";
      }
    }
    if (authMode === "signup" || authMode === "signin") {
      if (!authPassword || authPassword.length < 6) {
        nextFieldErrors.password = "Password must be at least 6 characters.";
      }
    }
    if (Object.keys(nextFieldErrors).length > 0) {
      setAuthFieldErrors(nextFieldErrors);
      return;
    }

    if (authMode === "phone" && !phoneLoginOtpSent) {
      await requestHomePhoneLoginOtp();
      return;
    }

    setAuthLoading(true);
    const authStartedAt = Date.now();
    try {
      if (
        maintenance.fullWebsite ||
        maintenance.blockLogin ||
        (authMode === "signup" && maintenance.blockNewUsers)
      ) {
        throw new Error(maintenance.message);
      }
      if (authMode === "phone") {
        if (!phoneLoginChallengePhone) {
          throw new Error("Request a mobile OTP first.");
        }
        const cleanOtp = normalizeOtpCode(phoneLoginOtp);
        if (!isValidOtpCode(cleanOtp)) {
          throw new Error("Enter the 6-digit login OTP sent to your mobile.");
        }
        const runtime = await loadHomeAuthRuntime();
        authRuntimeRef.current = runtime;
        setAuthRuntimeReady(true);
        await runtime.setPersistence(runtime.auth, runtime.browserLocalPersistence);

        const verifyRes = await fetchWithTimeout(
          "/api/auth/phone/login/verify",
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              phoneNumber: phoneLoginChallengePhone,
              code: cleanOtp,
            }),
          },
          12_000,
        );
        const parsedVerify = await readApiJson<{ customToken?: string; error?: string }>(verifyRes);
        if (!parsedVerify.ok || !parsedVerify.data.customToken) {
          throw new Error(parsedVerify.data.error || "Mobile login OTP verification failed.");
        }
        const credential = await runtime.signInWithCustomToken(runtime.auth, parsedVerify.data.customToken);
        const idToken = await credential.user.getIdToken();
        const roleResponse = await fetchWithTimeout(
          "/api/account/status",
          {
            headers: { Authorization: `Bearer ${idToken}` },
            cache: "no-store",
          },
          4500,
        ).catch(() => null);
        if (roleResponse) {
          const parsedRole = await readApiJson<{
            isAdmin?: boolean;
            twoFactorRequired?: boolean;
            code?: string;
          }>(roleResponse);
          if (parsedRole.ok && parsedRole.data.isAdmin) {
            await runtime.firebaseSignOut(runtime.auth);
            throw new Error("This admin account can only access the admin panel.");
          }
          if (
            parsedRole.status === 403 &&
            (parsedRole.data.twoFactorRequired || parsedRole.data.code === "TWO_FACTOR_REQUIRED")
          ) {
            setAuthOpen(false);
            setAuthUid(credential.user.uid);
            setUserEmail(credential.user.email || null);
            setTwoFactorRequired(true);
            setAuthReady(true);
            return;
          }
        }
        pendingVerificationRef.current = false;
        syncSessionUiHintCookie(true);
        setAuthUid(credential.user.uid);
        setUserEmail(credential.user.email || null);
        setUserName(credential.user.displayName || credential.user.email?.split("@")[0] || "there");
        setPhoneLoginOtp("");
        setPhoneLoginOtpSent(false);
        setPhoneLoginChallengePhone("");
        setAuthOpen(false);
        setView("dashboard");
        setAuthReady(true);
        return;
      }
      if (authMode === "reset") {
        const result = await sendCustomAuthEmail(authEmail, "reset");
        setAuthMessage(
          result.message ||
            "If an account exists for that email, a password reset link is on its way. Check your inbox and spam folder.",
        );
        return;
      }

      if (authMode === "verify") {
        const runtime = await loadHomeAuthRuntime();
        authRuntimeRef.current = runtime;
        setAuthRuntimeReady(true);
        await runtime.setPersistence(runtime.auth, runtime.browserLocalPersistence);
        const user = runtime.auth.currentUser;
        if (!user) {
          setAuthError("Please sign in again to verify your email.");
          setAuthMode("signin");
          return;
        }
        const cleanOtp = emailOtpCode.trim();
        if (!/^\d{6}$/.test(cleanOtp)) {
          setAuthError("Enter the 6-digit verification code sent to your email.");
          return;
        }
        const token = await user.getIdToken();
        await verifyEmailOtpCode(token, cleanOtp);
        await runtime.reload(user);
        await user.getIdToken(true);
        pendingVerificationRef.current = false;
        syncSessionUiHintCookie(true);
        window.location.reload();
        return;
      }

      if (authMode === "signup" && !canonicalEmail(authEmail)) {
        throw new Error("Enter a valid email address.");
      }

      const runtime = await loadHomeAuthRuntime();
      authRuntimeRef.current = runtime;
      setAuthRuntimeReady(true);
      await runtime.setPersistence(runtime.auth, runtime.browserLocalPersistence);
      const credential =
        authMode === "signup"
          ? await runtime.createUserWithEmailAndPassword(
              runtime.auth,
              authEmail.trim().toLowerCase(),
              authPassword,
            )
          : await runtime.signInWithEmailAndPassword(
              runtime.auth,
              authEmail.trim().toLowerCase(),
              authPassword,
            );

      if (authMode === "signup" && fullName.trim()) {
        await runtime.updateProfile(credential.user, { displayName: fullName.trim() });
      }

      if (
        credential.user.providerData.some(
          (provider) => provider.providerId === "password",
        ) &&
        !credential.user.emailVerified
      ) {
        pendingVerificationRef.current = true;
        setUserEmail(credential.user.email || authEmail);
        setEmailOtpCode("");
        setAuthMode("verify");
        setAuthReady(true);
        setView("landing");
        try {
          const token = await credential.user.getIdToken();
          const sent = await sendEmailVerificationOtp(token);
          if (sent.alreadyVerified) {
            await runtime.reload(credential.user);
            await credential.user.getIdToken(true);
            pendingVerificationRef.current = false;
            syncSessionUiHintCookie(true);
            window.location.reload();
            return;
          }
          setEmailOtpCooldown(Math.max(1, Number(sent.resendCooldownSec || 60)));
          setAuthMessage(
            `We sent a 6-digit verification code to ${credential.user.email ?? authEmail}.`,
          );
        } catch (otpError) {
          const retrySec =
            otpError && typeof otpError === "object" && "retryAfterSec" in otpError
              ? Number((otpError as { retryAfterSec?: number }).retryAfterSec || 0)
              : 0;
          if (retrySec > 0) setEmailOtpCooldown(retrySec);
          setAuthError(
            sanitizeUiError(otpError, "Could not send verification code. Click Resend code to try again."),
          );
        }
        return;
      }

      const idToken = await credential.user.getIdToken();
      const roleResponse = await fetchWithTimeout(
        "/api/account/status",
        {
          headers: { Authorization: `Bearer ${idToken}` },
          cache: "no-store",
        },
        4500,
      ).catch(() => null);
      if (roleResponse) {
        const parsedRole = await readApiJson<{
          isAdmin?: boolean;
          blocked?: boolean;
          permanentlyBlocked?: boolean;
          blockedUntil?: string | null;
          twoFactorRequired?: boolean;
          code?: string;
        }>(roleResponse);
        if (parsedRole.ok && parsedRole.data.isAdmin) {
          await runtime.firebaseSignOut(runtime.auth);
          throw new Error("This admin account can only access the admin panel.");
        }
        if (
          parsedRole.status === 403 &&
          (parsedRole.data.twoFactorRequired ||
            parsedRole.data.code === "TWO_FACTOR_REQUIRED")
        ) {
          setAuthOpen(false);
          setAuthUid(credential.user.uid);
          setUserEmail(credential.user.email || null);
          setTwoFactorRequired(true);
          setAuthReady(true);
          return;
        }
      }

      pendingVerificationRef.current = false;
      syncSessionUiHintCookie(true);
      setAuthUid(credential.user.uid);
      setUserEmail(credential.user.email || null);
      setUserName(
        credential.user.displayName ||
          credential.user.email?.split("@")[0] ||
          "there",
      );
      setAuthOpen(false);
      setView("dashboard");
      setAuthReady(true);
    } catch (error) {
      await waitForAuthTimingFloor(authStartedAt);
      const code =
        error instanceof Error && "code" in error ? String(error.code) : "";
      setAuthError(
        code && SIGN_IN_AUTH_MESSAGES[code]
          ? mapSignInAuthError(code)
          : sanitizeUiError(error, "Authentication failed. Please check your details."),
      );
      setAuthReady(true);
      setView("landing");
    } finally {
      setAuthLoading(false);
    }
  };

  const signInWithSocialProvider = async (
    provider: AuthProvider,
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
    const runtime = authRuntimeRef.current;
    if (!runtime) {
      setAuthLoading(false);
      setAuthError("Authentication is still initializing. Please try again.");
      return;
    }
    try {
      // Trigger popup directly in the click turn so browsers preserve user gesture.
      const credential = await runtime.signInWithSocialPopup(provider);
      if (isDisposableEmail(credential.user.email)) {
        await runtime.firebaseSignOut(runtime.auth);
        throw new Error("Disposable email addresses are not supported.");
      }
      pendingVerificationRef.current = false;
      syncSessionUiHintCookie(true);
      setAuthUid(credential.user.uid);
      setUserEmail(credential.user.email || null);
      setUserName(
        credential.user.displayName ||
          credential.user.email?.split("@")[0] ||
          "there",
      );
      setAuthOpen(false);
      setAuthReady(true);
    } catch (error) {
      const code =
        error instanceof Error && "code" in error ? String(error.code) : "";
      if (isPopupDismissedCode(code)) {
        setAuthError("");
        setAuthMessage(mapSocialAuthError(code, providerName));
      } else {
        setAuthMessage("");
        setAuthError(
          code
            ? mapSocialAuthError(
                code,
                providerName,
                sanitizeUiError(error, `${providerName} sign-in failed. Please try again.`),
              )
            : sanitizeUiError(error, `${providerName} sign-in failed. Please try again.`),
        );
      }
      setAuthReady(true);
      setView("landing");
    } finally {
      setAuthLoading(false);
    }
  };

  const signInWithGoogle = () => {
    const runtime = authRuntimeRef.current;
    if (runtime) {
      return signInWithSocialProvider(runtime.createGoogleAuthProvider(), "Google");
    }
  };

  const signInWithFacebook = () => {
    const runtime = authRuntimeRef.current;
    if (runtime) {
      return signInWithSocialProvider(runtime.createFacebookAuthProvider(), "Facebook");
    }
  };

  const signInWithPasskey = async () => {
    if (authLoading) return;
    setAuthLoading(true);
    setAuthError("");
    setAuthMessage("");
    setAuthFieldErrors({});
    try {
      const runtime = await loadHomeAuthRuntime();
      authRuntimeRef.current = runtime;
      setAuthRuntimeReady(true);
      await runtime.setPersistence(runtime.auth, runtime.browserLocalPersistence);
      const customToken = await performPasskeySignIn(authEmail);
      const credential = await runtime.signInWithCustomToken(runtime.auth, customToken);
      pendingVerificationRef.current = false;
      syncSessionUiHintCookie(true);
      setAuthUid(credential.user.uid);
      setUserEmail(credential.user.email || null);
      setUserName(credential.user.displayName || credential.user.email?.split("@")[0] || "there");
      setAuthOpen(false);
      setAuthReady(true);
    } catch (error) {
      setAuthError(sanitizeUiError(error, "Passkey sign-in failed. Use your password or Google login as backup."));
    } finally {
      setAuthLoading(false);
    }
  };

  const resendVerificationEmail = async () => {
    if (emailOtpCooldown > 0) return;
    setAuthLoading(true);
    setAuthError("");
    setAuthMessage("");
    try {
      const runtime = await loadHomeAuthRuntime();
      authRuntimeRef.current = runtime;
      setAuthRuntimeReady(true);
      const user = runtime.auth.currentUser;
      if (!user) {
        setAuthError("Please sign in again to resend the verification code.");
        setAuthMode("signin");
        return;
      }
      const token = await user.getIdToken();
      const sent = await sendEmailVerificationOtp(token);
      if (sent.alreadyVerified) {
        await runtime.reload(user);
        await user.getIdToken(true);
        pendingVerificationRef.current = false;
        syncSessionUiHintCookie(true);
        window.location.reload();
        return;
      }
      setEmailOtpCooldown(Math.max(1, Number(sent.resendCooldownSec || 60)));
      setAuthMessage(
        `A fresh 6-digit verification code was sent to ${user.email ?? authEmail}.`,
      );
    } catch (error) {
      const retrySec =
        error && typeof error === "object" && "retryAfterSec" in error
          ? Number((error as { retryAfterSec?: number }).retryAfterSec || 0)
          : 0;
      if (retrySec > 0) setEmailOtpCooldown(retrySec);
      const code =
        error && typeof error === "object" && "code" in error ? String(error.code) : "";
      setAuthError(
        code === "auth/too-many-requests"
          ? "Too many verification emails requested. Please try again later."
          : sanitizeUiError(error, "Could not send the verification code."),
      );
    } finally {
      setAuthLoading(false);
    }
  };

  const handleGlobalSignOut = async () => {
    setSignOutConfirmOpen(false);
    pendingVerificationRef.current = false;
    syncSessionUiHintCookie(false);
    await fetch("/api/auth/logout", { method: "POST", keepalive: true }).catch(() => undefined);
    const runtime = await loadHomeAuthRuntime();
    await runtime.firebaseSignOut(runtime.auth);
    setAuthUid(null);
    setBlockedAccount(null);
    setTwoFactorRequired(false);
    setView("landing");
    pushAppToast({ type: "info", message: "Signed out of LeadGlut." });
  };

  if (!authReady && (initialSessionHint || clientSessionHint)) {
    return (
      <main id="main-content" tabIndex={-1} className="auth-loading-screen">
        <div className="preloader-orbit">
          <span className="preloader-core"><BrandMark size={58} /></span>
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

  if (maintenance.fullWebsite) {
    return (
      <main id="main-content" tabIndex={-1} className="auth-loading-screen">
        <div className="preloader-orbit">
          <span className="preloader-core"><BrandMark size={58} /></span>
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
      <main id="main-content" tabIndex={-1} className="account-blocked-screen">
        <div className="account-blocked-card">
          <div className="account-blocked-icon">!</div>
          <span className="panel-kicker">Account access</span>
          <h1>
            {blockedAccount.permanent
              ? "Your account is permanently blocked."
              : "Your account is temporarily blocked."}
          </h1>
          <p>
            {blockedAccount.permanent
              ? "You cannot access the LeadGlut dashboard because this account has been permanently blocked."
              : until
                ? `Dashboard access is paused until ${until.toLocaleString("en-IN")}.`
                : "Dashboard access is temporarily paused."}
          </p>
          <div className="account-blocked-actions">
            <a
              className="primary-button"
              href="mailto:support@leadglut.com?subject=LeadGlut%20account%20access"
            >
              Contact support <span>→</span>
            </a>
            <button
              className="text-button"
              onClick={() => setSignOutConfirmOpen(true)}
            >
              Sign out
            </button>
          </div>
        </div>
        {signOutConfirmOpen && (
          <div
            className="modal-backdrop"
            onClick={() => setSignOutConfirmOpen(false)}
          >
            <div
              className="whatsapp-modal"
              role="dialog"
              aria-modal="true"
              onClick={(event) => event.stopPropagation()}
            >
              <button
                type="button"
                className="close-button"
                onClick={() => setSignOutConfirmOpen(false)}
              >
                ×
              </button>
              <span className="modal-kicker">Account session</span>
              <h2>Sign out of LeadGlut?</h2>
              <p>
                You can sign back in anytime using your verified email or Google
                account.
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
                  onClick={() => void handleGlobalSignOut()}
                >
                  Yes, sign out
                </button>
              </div>
            </div>
          </div>
        )}
      </main>
    );
  }

  if (twoFactorRequired && authUid) {
    return (
      <main id="main-content" tabIndex={-1} className="auth-loading-screen">
        <TwoFactorGateModal
          open={true}
          userEmail={userEmail}
          onVerified={() => {
            syncSessionUiHintCookie(true);
            setTwoFactorRequired(false);
            setView("dashboard");
          }}
          onSignOut={() => void handleGlobalSignOut()}
        />
      </main>
    );
  }

  if (view === "dashboard" && authUid) {
    return (
      <DashboardClient
        key={authUid}
        initialUserName={userName}
        initialWorkspace={workspaceHydration.resolved ? workspaceHydration.workspace : null}
        initialPendingInvites={workspaceHydration.pendingInvites}
        onSignedOut={(options) => {
          syncSessionUiHintCookie(false);
          setBlockedAccount(null);
          setTwoFactorRequired(false);
          setWorkspaceHydration({ resolved: false, workspace: null, pendingInvites: [] });
          setView("landing");
          if (options?.openAuth) {
            setAuthMode(options.authMode || "signin");
            setAuthError(options.authError || "");
            setAuthMessage(options.authMessage || "");
            setAuthOpen(true);
          }
        }}
        onAccountBlocked={(blocked) => {
          setBlockedAccount(blocked);
          setView("landing");
        }}
        onMaintenanceBlocked={(nextMaintenance) => {
          setMaintenance(nextMaintenance);
          setMaintenanceNoticeOpen(true);
          setView("landing");
        }}
        onRequireTwoFactor={() => {
          setTwoFactorRequired(true);
          setView("landing");
        }}
      />
    );
  }

  return (
    <>
      <ActionFeedback state={authLoading ? "loading" : "idle"} />
      <div className="landing-page">
        <LandingPage>
          <header className="lg-landing-header-shell">
            <ProgressiveBlurBackdrop direction="top" maxBlurPx={20} layers={5} />
            <GlassSurface
              as="nav"
              blur={12}
              tint={0.62}
              edge={0.86}
              bend={10}
              borderRadius={0}
              specularTracking
              className="top-nav lg-landing-top-nav"
              aria-label="Primary navigation"
            >
              <Logo />
              <LiquidGlassPillBar
                role="navigation"
                ariaLabel="Sections"
                className="nav-links"
                buttonClassName="lg-landing-nav-link"
                activeButtonClassName="active"
                activeId={landingNavId}
                onSelect={(id) => {
                  setLandingNavId(id);
                  if (id === "leads") {
                    window.location.assign("/leads");
                  } else if (id === "tools") {
                    window.location.assign("/tools");
                  } else {
                    const prefersReduced =
                      typeof window !== "undefined" &&
                      window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
                    document
                      .getElementById(id)
                      ?.scrollIntoView({ behavior: prefersReduced ? "auto" : "smooth" });
                  }
                }}
                items={[
                  { id: "how", label: "How it works", href: "#how" },
                  { id: "leads", label: "Lead Directory", href: "/leads" },
                  { id: "tools", label: "Free Tools", href: "/tools" },
                  { id: "pricing", label: "Plans & pricing", href: "#pricing" },
                  { id: "faq", label: "FAQ answers", href: "#faq" },
                ]}
              />
              <div className="nav-actions">
                <ThemeToggleButton className="icon-button" />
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
            </GlassSurface>
          </header>
          <main id="main-content" tabIndex={-1}>
            <section className="hero">
            <div className="hero-copy">
              <div className="pill">
                <span className="pulse-dot"></span> B2B &amp; Local Business Lead Finder
              </div>
              <h1>
                Verified local business leads,
                <br />
                <i>from ₹1 per lead.</i>
              </h1>
              <p>
                LeadGlut finds high-intent Google Maps and B2B leads across India,
                organizes prospects in your agency CRM, and automates WhatsApp, SMS &amp; Email outreach.
              </p>
              <div className="hero-actions">
                <button
                  className="primary-button large"
                  onClick={() => openAuth("signup")}
                >
                  Start finding leads <span>→</span>
                </button>
                <button
                  className="play-button"
                  onClick={() => {
                    const prefersReduced =
                      typeof window !== "undefined" &&
                      window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
                    document
                      .getElementById("how")
                      ?.scrollIntoView({ behavior: prefersReduced ? "auto" : "smooth" });
                  }}
                >
                  <span className="inline-icon-text" style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                    <Play size={11} fill="currentColor" aria-hidden="true" />
                  </span>{" "}
                  See how it works
                </button>
              </div>
              <div className="trusted">
                <span>Trusted by ambitious Indian agencies</span>
                <div className="trust-logos">
                  <span className="font-bold">northstar</span>
                  <span className="font-bold">LOOM</span>
                  <span className="font-bold serif">arc.</span>
                  <span className="font-bold">◒ notion</span>
                </div>
              </div>
            </div>
            <LandingHeroVisual />
          </section>
          <LiveLeadPreview />
          <LandingQuickFinder
            onLaunchSignup={(niche, city) => {
              try {
                window.localStorage.setItem(
                  "leadglut-discovery-prefill",
                  JSON.stringify({ category: niche, location: city }),
                );
              } catch {
                // Optional prefill handoff only
              }
              openAuth("signup");
            }}
          />
          <section className="feature-strip">
            <div>
              <span className="feature-number">01</span>
              <span>
                <span className="font-semibold">Precision matching</span>
                <small>Verified Google Maps &amp; B2B criteria.</small>
              </span>
            </div>
            <div>
              <span className="feature-number">02</span>
              <span>
                <span className="font-semibold">Pay for intent</span>
                <small>Just ₹1 for every qualified lead unlocked.</small>
              </span>
            </div>
            <div>
              <span className="feature-number">03</span>
              <span>
                <span className="font-semibold">WhatsApp &amp; SMS ready</span>
                <small>Reach out directly from one CRM workspace.</small>
              </span>
            </div>
          </section>
          <AutoShowcase />
          <section className="landing-story reveal" id="how" data-reveal>
            <div className="story-copy">
              <span className="panel-kicker">How it works</span>
              <h2>Your next best customer is already looking.</h2>
              <p>
                LeadGlut turns scattered Google Maps signals into a clear,
                actionable B2B pipeline. Discover, audit, and connect with businesses that fit
                your agency or offer.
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
                <small>Choose the city, niche, and digital gap that matter to you.</small>
              </div>
              <div className="story-card raised">
                <span className="story-number">02</span>
                <strong>Get matched instantly</strong>
                <small>High-intent local businesses, not stale scraped CSV lists.</small>
              </div>
              <div className="story-card">
                <span className="story-number">03</span>
                <strong>Move with confidence</strong>
                <small>Unlock verified contacts for ₹1 and follow up via WhatsApp or SMS.</small>
              </div>
            </div>
          </section>
          <section
            className="aeo-answers-section reveal below-fold-section"
            id="answers"
            data-reveal
            aria-labelledby="aeo-answers-title"
          >
            <div className="section-heading">
              <span className="panel-kicker">Quick Answers</span>
              <h2 id="aeo-answers-title">Built for search, speed, and real sales outcomes.</h2>
              <p>Clear answers on how LeadGlut works for Indian agencies, freelancers, and local sales teams.</p>
            </div>
            <div className="aeo-answers-grid">
              {AEO_ANSWER_BLOCKS.map((item) => (
                <article key={item.id} className="aeo-answer-card">
                  <span className="panel-kicker">{item.kicker}</span>
                  <h3>{item.question}</h3>
                  <p>{item.answer}</p>
                </article>
              ))}
            </div>
          </section>
          <section className="feature-section reveal" id="features" data-reveal>
            <div className="section-heading">
              <span className="panel-kicker">Our features</span>
              <h2>Everything you need to find the right people.</h2>
              <p>
                From first Google Maps signal to first WhatsApp conversation, LeadGlut keeps your
                lead workflow simple and focused.
              </p>
            </div>
            <div className="feature-grid">
              <article>
                <span className="feature-icon" aria-hidden="true"><Compass size={18} /></span>
                <h3>Google Maps lead finder</h3>
                <p>
                  Search by industry, Indian city, website gap, and buying intent instead of
                  outdated spreadsheets.
                </p>
              </article>
              <article>
                <span className="feature-icon" aria-hidden="true"><Sparkles size={18} /></span>
                <h3>Smart lead scoring &amp; audits</h3>
                <p>
                  See which prospects lack a fast website or SSL certificate and share instant
                  website audit reports.
                </p>
              </article>
              <article>
                <span className="feature-icon" aria-hidden="true"><ArrowUpRight size={15} /></span>
                <h3>WhatsApp, SMS &amp; Email CRM</h3>
                <p>
                  Save, assign to team telecallers, and launch compliant outreach from one
                  collaborative workspace.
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
              <h2>All your lead channels, working together.</h2>
              <p>
                Connect WhatsApp Web, Google Messages SIM SMS, SMTP email, and outbound webhooks
                for Google Sheets, Pabbly Connect, or Zapier in one clear view.
              </p>
              <div className="integration-chips">
                <span>WhatsApp Web</span>
                <span>SIM SMS</span>
                <span>Google Sheets</span>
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
                <span className="font-bold preview-window-more">•••</span>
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
                    SIM SMS <b>64</b>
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
                    <span className="font-semibold">+28 this week</span>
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
                <span className="benefit-number font-bold">01</span>
                <h3>Save hours every week</h3>
                <p>
                  Stop manual searching across directories and focus on
                  qualified local business opportunities.
                </p>
              </div>
              <div>
                <span className="benefit-number font-bold">02</span>
                <h3>Spend with confidence</h3>
                <p>
                  At ₹1 per qualified lead, your acquisition cost stays predictable and
                  transparent via Razorpay UPI &amp; Cards.
                </p>
              </div>
              <div>
                <span className="benefit-number font-bold">03</span>
                <h3>Grow with your team</h3>
                <p>
                  Invite managers or telecallers with role-based permissions and scale outreach smoothly.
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
                LeadGlut gives agencies and B2B founders an affordable workspace built specifically
                for Indian local business outreach.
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
                <span className="why-point-icon" aria-hidden="true"><Compass size={16} /></span>
                <span>
                  <strong>Relevant from the start</strong>
                  <small>
                    Search by industry, Indian city, and website quality signals that matter to
                    your offer.
                  </small>
                </span>
                <span className="font-bold">01</span>
              </div>
              <div>
                <span className="why-point-icon">₹</span>
                <span>
                  <strong>Transparent by design</strong>
                  <small>
                    Every qualified lead costs just ₹{livePricing.leadPrice}. Start Pay-As-You-Go or unlock white-label Growth plans from ₹{livePricing.planPricing.starter.priceInr.toLocaleString("en-IN")}/mo.
                  </small>
                </span>
                <span className="font-bold">02</span>
              </div>
              <div>
                <span className="why-point-icon" aria-hidden="true"><ArrowUpRight size={16} /></span>
                <span>
                  <strong>Made for action</strong>
                  <small>
                    Generate audit links, send proposals, and message prospects on WhatsApp or SMS in one workspace.
                  </small>
                </span>
                <span className="font-bold">03</span>
              </div>
            </div>
          </section>
          <section className="landing-details below-fold-section" aria-label="How LeadGlut works step by step">
            <div className="detail-intro">
              <span className="panel-kicker">Built for momentum</span>
              <h2>
                Less hunting.
                <br />
                <i>More growing.</i>
              </h2>
              <p>
                LeadGlut keeps your pipeline focused on businesses most likely to say yes.
                Set your niche once, then spend your time closing clients.
              </p>
            </div>
            <div className="detail-list">
              <div>
                <span>01</span>
                <strong>Tell us who you want to reach</strong>
                <small>
                  Pick a business category, Indian city, and website signal that fit your service.
                </small>
              </div>
              <div>
                <span>02</span>
                <strong>Review your best matches</strong>
                <small>
                  Inspect lead fit scores, contact availability, and digital presence before unlocking.
                </small>
              </div>
              <div>
                <span>03</span>
                <strong>Turn insight into action</strong>
                <small>
                  Save verified leads into your CRM and start WhatsApp, SMS, or Email conversations immediately.
                </small>
              </div>
            </div>
          </section>
          <section className="landing-banner pricing-section below-fold-section" id="pricing">
            <div className="pricing-copy">
              <span className="panel-kicker">Simple, transparent pricing</span>
              <h2>
                Every qualified lead
                <br />
                <i>just ₹1.</i>
              </h2>
              <p>
                Start free on Pay-As-You-Go (top up from ₹{livePricing.minRechargeInr.toLocaleString("en-IN")}) and pay ₹{livePricing.leadPrice} per unlocked lead, or choose a monthly Growth Plan
                (Starter ₹{livePricing.planPricing.starter.priceInr.toLocaleString("en-IN")}/mo · Pro ₹{livePricing.planPricing.pro.priceInr.toLocaleString("en-IN")}/mo · Scale ₹{livePricing.planPricing.agency.priceInr.toLocaleString("en-IN")}/mo) to remove WhatsApp branding and add team seats.
              </p>
              <div className="pricing-points">
                <span className="inline-icon-text">
                  <Check size={14} aria-hidden="true" /> Free workspace · ₹{livePricing.leadPrice}/lead Pay-As-You-Go · Min recharge ₹{livePricing.minRechargeInr.toLocaleString("en-IN")}
                </span>
                <span className="inline-icon-text">
                  <Check size={14} aria-hidden="true" /> ₹{livePricing.welcomeBonus} bonus after +91 phone verification and ₹100+ recharge
                </span>
                <span className="inline-icon-text">
                  <Check size={14} aria-hidden="true" /> Optional ₹{livePricing.planPricing.starter.priceInr.toLocaleString("en-IN")}–₹{livePricing.planPricing.agency.priceInr.toLocaleString("en-IN")}/mo Growth Plans remove WhatsApp footer
                </span>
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
          <SampleLeadsPreview onUnlockClick={() => openAuth("signup")} />
          <section className="faq-section reveal below-fold-section" id="faq" data-reveal>
            <div className="section-heading">
              <span className="panel-kicker">Frequently asked questions</span>
              <h2>Questions, answered clearly.</h2>
            </div>
            <div className="faq-list">
              {LANDING_FAQS.map((item, idx) => (
                <details key={item.question} open={idx === 0}>
                  <summary>{item.question}</summary>
                  <p>{item.answer}</p>
                </details>
              ))}
            </div>
          </section>
          </main>
          <footer className="landing-footer below-fold-section" id="about">
            <div className="footer-brand">
              <Logo />
              <p>
                High-intent local business leads, CRM &amp; WhatsApp outreach by{" "}
                <a href="https://webglut.in" rel="noopener noreferrer" target="_blank">
                  Webglut
                </a>
                .
              </p>
              <div className="footer-social-row" aria-label="Official LeadGlut social profiles">
                {OFFICIAL_SOCIAL_PROFILES.map((profile) => (
                  <a
                    key={profile.url}
                    className="footer-social-link"
                    href={profile.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={`Visit ${profile.label} profile`}
                  >
                    {profile.label}
                  </a>
                ))}
              </div>
              <ShareActions
                url="https://leadglut.in/"
                title="LeadGlut — Verified Local Business Leads in India from ₹1"
                text="Discover Google Maps business leads across India & automate WhatsApp/SMS outreach from ₹1/lead:"
              />
            </div>
            <div className="footer-links">
              <div>
                <strong>Product</strong>
                <SmartLink href="/leads">225+ Lead Markets</SmartLink>
                <SmartLink href="/tools">Free Growth Tools</SmartLink>
                <SmartLink href="/solutions/google-maps-lead-finder-india">Maps Lead Finder</SmartLink>
                <SmartLink href="/solutions/whatsapp-outreach-crm-india">WhatsApp CRM</SmartLink>
              </div>
              <div>
                <strong>Company</strong>
                <SmartLink href="/our-story">Our story</SmartLink>
                <SmartLink href="/contact">Contact</SmartLink>
                <SmartLink href="/privacy">Privacy</SmartLink>
                <a href="/llms.txt">LLMs.txt</a>
              </div>
              <div>
                <strong>Get started</strong>
                <button onClick={() => openAuth("signup")}>
                  Create account
                </button>
                <button onClick={() => openAuth("signin")}>Sign in</button>
                <a href="#pricing">Pricing (₹1/lead)</a>
                <a href="#faq">Frequently asked questions</a>
              </div>
            </div>
            <div className="footer-bottom">
              <span>© 2026 LeadGlut by Webglut. Built for better growth.</span>
              <span>leadglut.in · hello@leadglut.com</span>
            </div>
          </footer>
          {authOpen && (
            <div className="modal-backdrop" onClick={() => setAuthOpen(false)}>
              <form
                className="auth-modal"
                onSubmit={enterApp}
                noValidate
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
                        : authMode === "phone"
                          ? "SMS one-time login"
                          : "Welcome back"}
                </span>
                <h2>
                  {authMode === "signup"
                    ? "Create your account"
                    : authMode === "reset"
                      ? "Reset your password"
                      : authMode === "verify"
                        ? "Verify your email"
                        : authMode === "phone"
                          ? "Sign in with mobile OTP"
                          : "Sign in to LeadGlut"}
                </h2>
                <p>
                  {authMode === "signup"
                    ? "Your next customer is closer than you think."
                    : authMode === "reset"
                      ? "Enter your email and we'll send you a secure reset link."
                      : authMode === "verify"
                        ? "Enter the 6-digit verification code we sent to your inbox."
                        : authMode === "phone"
                          ? "Enter a +91 mobile number already linked to an existing LeadGlut account."
                          : "Pick up where you left off."}
                </p>
                {authMode === "signup" && (
                  <label>
                    Full name
                    <input
                      className={authFieldErrors.name ? "input-invalid" : ""}
                      value={fullName}
                      onChange={(event) => {
                        setFullName(event.target.value);
                        if (authFieldErrors.name) {
                          setAuthFieldErrors((prev) => ({ ...prev, name: undefined }));
                        }
                      }}
                      placeholder="Akhand Pratap Singh"
                    />
                    {authFieldErrors.name && (
                      <span className="field-error-text">{authFieldErrors.name}</span>
                    )}
                  </label>
                )}
                {authMode !== "verify" && authMode !== "phone" && (
                  <label>
                    Email address
                    <input
                      className={authFieldErrors.email ? "input-invalid" : ""}
                      type="email"
                      value={authEmail}
                      onChange={(event) => {
                        setAuthEmail(event.target.value);
                        if (authFieldErrors.email) {
                          setAuthFieldErrors((prev) => ({ ...prev, email: undefined }));
                        }
                      }}
                      placeholder="you@company.com"
                    />
                    {authFieldErrors.email && (
                      <span className="field-error-text">{authFieldErrors.email}</span>
                    )}
                  </label>
                )}
                {(authMode === "signup" || authMode === "signin") && (
                  <label>
                    Password
                    <PasswordInput
                      className={authFieldErrors.password ? "input-invalid" : ""}
                      minLength={6}
                      value={authPassword}
                      onChange={(event) => {
                        setAuthPassword(event.target.value);
                        if (authFieldErrors.password) {
                          setAuthFieldErrors((prev) => ({ ...prev, password: undefined }));
                        }
                      }}
                      placeholder="••••••••"
                    />
                    {authFieldErrors.password && (
                      <span className="field-error-text">{authFieldErrors.password}</span>
                    )}
                  </label>
                )}
                {authMode === "signin" && (
                  <button
                    type="button"
                    className="forgot-password"
                    onClick={() => {
                      setAuthError("");
                      setAuthMessage("");
                      setAuthFieldErrors({});
                      setAuthMode("reset");
                    }}
                  >
                    Forgot password?
                  </button>
                )}
                {authMode === "verify" && (
                  <>
                    <div className="verification-note">
                      <strong>{authEmail || userEmail}</strong>
                      {authMessage && <span>{authMessage}</span>}
                    </div>
                    <label>
                      6-digit verification code
                      <input
                        className="email-otp-input"
                        type="text"
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        maxLength={6}
                        placeholder="123456"
                        value={emailOtpCode}
                        onChange={(event) => {
                          const digits = event.target.value.replace(/\D/g, "").slice(0, 6);
                          setEmailOtpCode(digits);
                          if (authError) setAuthError("");
                        }}
                      />
                    </label>
                  </>
                )}
                {authMode === "phone" && (
                  <>
                    <label>
                      Linked Indian mobile number
                      <div className="phone-input-field">
                        <span className="phone-prefix-chip" aria-hidden="true">
                          {phoneLoginNumber.trim().startsWith("+") ? "IN" : "+91"}
                        </span>
                        <input
                          className="phone-number-input"
                          type="tel"
                          inputMode="tel"
                          autoComplete="tel"
                          placeholder="98765 43210"
                          value={phoneLoginNumber}
                          disabled={phoneLoginOtpSent}
                          onChange={(event) => {
                            setPhoneLoginNumber(event.target.value);
                            if (authError) setAuthError("");
                          }}
                        />
                      </div>
                    </label>
                    {phoneLoginOtpSent && (
                      <label>
                        6-digit SMS login OTP
                        <input
                          className="email-otp-input"
                          type="text"
                          inputMode="numeric"
                          autoComplete="one-time-code"
                          maxLength={6}
                          placeholder="123456"
                          value={phoneLoginOtp}
                          onChange={(event) => {
                            setPhoneLoginOtp(normalizeOtpCode(event.target.value));
                            if (authError) setAuthError("");
                          }}
                        />
                      </label>
                    )}
                  </>
                )}
                {authError && <p className="auth-error">{authError}</p>}
                {authMessage && authMode !== "verify" && (
                  <p className="auth-message">{authMessage}</p>
                )}
                {authMode === "phone" ? (
                  <>
                    <button
                      type="submit"
                      disabled={
                        authLoading ||
                        !authRuntimeReady ||
                        (!phoneLoginOtpSent && phoneLoginCooldown > 0) ||
                        (phoneLoginOtpSent && !isValidOtpCode(phoneLoginOtp))
                      }
                      className="primary-button full"
                    >
                      {authLoading
                        ? phoneLoginOtpSent
                          ? "Signing in..."
                          : "Sending OTP..."
                        : phoneLoginOtpSent
                          ? "Verify & Sign in"
                          : phoneLoginCooldown > 0
                            ? `Wait ${phoneLoginCooldown}s`
                            : "Send login OTP"}{" "}
                      {!authLoading && (phoneLoginOtpSent || phoneLoginCooldown <= 0) && <span>→</span>}
                    </button>
                    {phoneLoginOtpSent && (
                      <div className="phone-otp-meta">
                        <button
                          type="button"
                          className="text-button verification-resend"
                          disabled={authLoading || phoneLoginCooldown > 0}
                          onClick={() => void requestHomePhoneLoginOtp()}
                        >
                          {phoneLoginCooldown > 0
                            ? `Resend OTP in ${phoneLoginCooldown}s`
                            : "Resend OTP"}
                        </button>
                        <button
                          type="button"
                          className="text-button verification-resend"
                          disabled={authLoading}
                          onClick={() => {
                            setPhoneLoginOtpSent(false);
                            setPhoneLoginOtp("");
                            setPhoneLoginChallengePhone("");
                            setAuthError("");
                            setAuthMessage("");
                          }}
                        >
                          Change number
                        </button>
                      </div>
                    )}
                    <div className="auth-switch">
                      Prefer email or Google?{" "}
                      <button
                        type="button"
                        onClick={() => {
                          setAuthError("");
                          setAuthMessage("");
                          setPhoneLoginOtpSent(false);
                          setAuthMode("signin");
                        }}
                      >
                        Back to Sign in
                      </button>
                    </div>
                  </>
                ) : authMode === "verify" ? (
                  <>
                    <button
                      type="submit"
                      disabled={authLoading || !authRuntimeReady}
                      className="primary-button full"
                    >
                      {authLoading
                        ? "Verifying..."
                        : "Verify Email"}{" "}
                      {!authLoading && <span>→</span>}
                    </button>
                    <button
                      type="button"
                      disabled={authLoading || !authRuntimeReady || emailOtpCooldown > 0}
                      className="text-button verification-resend"
                      onClick={resendVerificationEmail}
                    >
                      {authLoading
                        ? "Sending..."
                        : emailOtpCooldown > 0
                          ? `Resend code in ${emailOtpCooldown}s`
                          : "Resend code"}
                    </button>
                    <div className="auth-switch">
                      Want to use another account?{" "}
                      <button
                        type="button"
                        onClick={() => {
                          pendingVerificationRef.current = false;
                          setAuthError("");
                          setAuthMessage("");
                          setAuthFieldErrors({});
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
                      disabled={authLoading || !authRuntimeReady}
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
                        <div className="auth-provider-stack">
                          <button
                            type="button"
                            disabled={authLoading || !authRuntimeReady}
                            className="google-button"
                            onClick={signInWithGoogle}
                          >
                            <span className="google-mark">G</span>
                            <span>Continue with Google</span>
                          </button>
                          <button
                            type="button"
                            disabled={authLoading || !authRuntimeReady}
                            className="facebook-button"
                            onClick={signInWithFacebook}
                          >
                            <span className="facebook-mark">f</span>
                            <span>Continue with Facebook</span>
                          </button>
                          {authMode === "signin" && (
                            <button
                              type="button"
                              disabled={authLoading || !authRuntimeReady}
                              className="google-button passkey-button"
                              onClick={() => void signInWithPasskey()}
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
                          )}
                          {authMode === "signin" && (
                            <button
                              type="button"
                              disabled={authLoading || !authRuntimeReady}
                              className="google-button passkey-button"
                              onClick={() => {
                                setAuthError("");
                                setAuthMessage("");
                                setAuthFieldErrors({});
                                setPhoneLoginOtp("");
                                setPhoneLoginOtpSent(false);
                                setAuthMode("phone");
                              }}
                            >
                              <span>Sign in with Mobile OTP →</span>
                            </button>
                          )}
                        </div>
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
                          setAuthFieldErrors({});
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
                <div className="maintenance-icon" aria-hidden="true"><Wrench size={20} /></div>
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
      </div>
    </>
  );
}
