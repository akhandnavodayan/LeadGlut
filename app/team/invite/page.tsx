"use client";

import { ChangeEvent, FormEvent, Suspense, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { UsersRound } from "lucide-react";
import {
  browserLocalPersistence,
  onAuthStateChanged,
  setPersistence,
  signInWithEmailAndPassword,
  signOut as firebaseSignOut,
  type User,
} from "firebase/auth";
import { Logo } from "../../../components/BrandGlyphs";
import { PasswordInput } from "../../../components/PasswordInput";
import { auth, createGoogleAuthProvider, signInWithSocialPopup } from "../../../lib/firebase";
import { fetchWithTimeout, readApiJson, sanitizeUiError } from "../../../lib/safe-fetch";
import { mapSignInAuthError, mapSocialAuthError } from "../../../lib/auth-error-copy";

type InvitePreviewData = {
  invite: {
    id: string;
    workspaceName: string;
    inviterEmail: string | null;
    inviterName: string | null;
    memberEmail: string;
    name: string;
    role: "manager" | "telecaller";
    status: string;
    expiresAt: string;
  };
  emailMatches: boolean;
};

function TeamInviteInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const rawToken = (searchParams.get("token") || "").trim();
  const suggestedDecision = searchParams.get("decision") === "decline" ? "decline" : "accept";

  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [loadingInvite, setLoadingInvite] = useState(false);
  const [preview, setPreview] = useState<InvitePreviewData | null>(null);
  const [inviteError, setInviteError] = useState("");
  const [submittingDecision, setSubmittingDecision] = useState<"accept" | "decline" | null>(null);
  const [completedMessage, setCompletedMessage] = useState("");

  const [signInEmail, setSignInEmail] = useState("");
  const [signInPassword, setSignInPassword] = useState("");
  const [signInLoading, setSignInLoading] = useState(false);
  const [signInError, setSignInError] = useState("");

  const loadInvite = useCallback(
    async (currentUser: User) => {
      if (!rawToken) {
        setInviteError("Missing invitation token in link.");
        setPreview(null);
        return;
      }
      setLoadingInvite(true);
      setInviteError("");
      try {
        const idToken = await currentUser.getIdToken();
        const res = await fetchWithTimeout(
          `/api/team/invite?token=${encodeURIComponent(rawToken)}`,
          { headers: { Authorization: `Bearer ${idToken}` }, cache: "no-store" },
          10_000,
        );
        const parsed = await readApiJson<InvitePreviewData>(res);
        if (!parsed.ok || !parsed.data.invite) {
          throw new Error(parsed.data.error || "Could not load this invitation.");
        }
        setPreview({
          invite: parsed.data.invite,
          emailMatches: Boolean(parsed.data.emailMatches),
        });
      } catch (err) {
        setPreview(null);
        setInviteError(sanitizeUiError(err, "Could not load this invitation."));
      } finally {
        setLoadingInvite(false);
      }
    },
    [rawToken],
  );

  useEffect(() => {
    let mounted = true;
    let unsub = () => {};
    void setPersistence(auth, browserLocalPersistence)
      .then(() => {
        if (!mounted) return;
        unsub = onAuthStateChanged(auth, (nextUser) => {
          if (!mounted) return;
          setUser(nextUser);
          setAuthReady(true);
          if (nextUser) {
            void loadInvite(nextUser);
          } else {
            setPreview(null);
          }
        });
      })
      .catch(() => {
        if (mounted) setAuthReady(true);
      });
    return () => {
      mounted = false;
      unsub();
    };
  }, [loadInvite]);

  const handleDecision = async (decision: "accept" | "decline") => {
    if (!user || !rawToken || submittingDecision) return;
    setSubmittingDecision(decision);
    setInviteError("");
    try {
      const idToken = await user.getIdToken();
      const res = await fetchWithTimeout(
        "/api/team/invite",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${idToken}`,
          },
          body: JSON.stringify({ token: rawToken, decision }),
        },
        12_000,
      );
      const parsed = await readApiJson<{ message?: string }>(res);
      if (!parsed.ok) {
        throw new Error(parsed.data.error || "Could not submit your response.");
      }
      setCompletedMessage(
        parsed.data.message ||
          (decision === "accept"
            ? "Invitation accepted. Redirecting to dashboard…"
            : "Invitation declined."),
      );
      window.setTimeout(() => {
        router.push("/");
      }, 1200);
    } catch (err) {
      setInviteError(sanitizeUiError(err, "Could not submit your response."));
    } finally {
      setSubmittingDecision(null);
    }
  };

  const handleEmailSignIn = async (event: FormEvent) => {
    event.preventDefault();
    if (signInLoading) return;
    setSignInError("");
    setSignInLoading(true);
    try {
      await signInWithEmailAndPassword(auth, signInEmail.trim(), signInPassword);
    } catch (err) {
      const code = (err as { code?: string })?.code || "";
      setSignInError(mapSignInAuthError(code));
    } finally {
      setSignInLoading(false);
    }
  };

  const handleGoogleSignIn = async () => {
    if (signInLoading) return;
    setSignInError("");
    setSignInLoading(true);
    try {
      await signInWithSocialPopup(createGoogleAuthProvider());
    } catch (err) {
      const code = (err as { code?: string })?.code || "";
      setSignInError(mapSocialAuthError(code, "Google"));
    } finally {
      setSignInLoading(false);
    }
  };

  return (
    <main id="main-content" tabIndex={-1} className="team-invite-page">
      <div className="team-invite-card macos-card">
        <div className="team-invite-brand">
          <Logo />
          <span className="panel-kicker">Team Seat Invitation</span>
        </div>

        {!authReady && <p>Checking your session…</p>}

        {authReady && !rawToken && (
          <div className="team-invite-alert error" role="alert">
            <strong>Invalid invitation link</strong>
            <p>No invitation token was included in this URL. Ask the workspace owner to send a fresh invite.</p>
            <Link href="/" className="primary-button macos-control">
              Return to LeadGlut
            </Link>
          </div>
        )}

        {authReady && rawToken && !user && (
          <div className="team-invite-signin">
            <h1>Sign in to view this invitation</h1>
            <p>
              Sign in with the email address that received this invite so you can Accept or Decline safely.
            </p>
            <div className="auth-social-stack">
              <button
                type="button"
                className="social-auth-button macos-control"
                disabled={signInLoading}
                onClick={() => void handleGoogleSignIn()}
              >
                Continue with Google
              </button>
            </div>
            <div className="auth-divider"><span>or sign in with email</span></div>
            <form onSubmit={(e) => void handleEmailSignIn(e)} className="team-invite-form-stack">
              <label>
                Email
                <input
                  type="email"
                  className="macos-input"
                  value={signInEmail}
                  onChange={(e) => setSignInEmail(e.target.value)}
                  placeholder="you@agency.com"
                  required
                />
              </label>
              <label>
                Password
                <PasswordInput
                  className="macos-input"
                  value={signInPassword}
                  onChange={(e: ChangeEvent<HTMLInputElement>) => setSignInPassword(e.target.value)}
                  placeholder="Enter password"
                  required
                />
              </label>
              {signInError && <p className="inline-field-error" role="alert">{signInError}</p>}
              <button type="submit" className="primary-button macos-control" disabled={signInLoading}>
                {signInLoading ? "Signing in…" : "Sign in to review invite"}
              </button>
            </form>
          </div>
        )}

        {authReady && rawToken && user && loadingInvite && (
          <p>Loading invitation details…</p>
        )}

        {authReady && rawToken && user && !loadingInvite && completedMessage && (
          <div className="team-invite-alert success" role="status">
            <strong>{completedMessage}</strong>
            <p>Your workspace permissions are up to date.</p>
            <Link href="/" className="primary-button macos-control">
              Open Dashboard →
            </Link>
          </div>
        )}

        {authReady && rawToken && user && !loadingInvite && !completedMessage && inviteError && (
          <div className="team-invite-alert error" role="alert">
            <strong>Unable to use this invite</strong>
            <p>{inviteError}</p>
            <div className="team-invite-actions">
              <Link href="/" className="text-button macos-control">
                Go to Dashboard
              </Link>
              <button
                type="button"
                className="text-button macos-control"
                onClick={() => void firebaseSignOut(auth)}
              >
                Switch account
              </button>
            </div>
          </div>
        )}

        {authReady && rawToken && user && !loadingInvite && !completedMessage && preview && (
          <div className="team-invite-review">
            <div className="team-invite-icon" aria-hidden="true">
              <UsersRound size={21} strokeWidth={1.8} />
            </div>
            <h1>Join {preview.invite.workspaceName}</h1>
            <p>
              <strong>{preview.invite.inviterName || preview.invite.inviterEmail || "Workspace owner"}</strong>
              {preview.invite.inviterEmail ? ` (${preview.invite.inviterEmail})` : ""} invited{" "}
              <strong>{preview.invite.memberEmail}</strong> to join as a{" "}
              <strong>{preview.invite.role.toUpperCase()}</strong>.
            </p>
            <div className="team-invite-scope-box">
              {preview.invite.role === "telecaller" ? (
                <p>
                  <strong>Telecaller permissions:</strong> You will only see saved leads explicitly assigned to you and CRM/outreach tools inside your assigned workspace. You will not see billing, wallet, or lead discovery.
                </p>
              ) : (
                <p>
                  <strong>Manager permissions:</strong> You can discover leads, assign and work workspace saved leads, and manage outreach campaigns. Billing and wallet remain restricted to the owner.
                </p>
              )}
              <small>
                Your account stays private in your own workspace until you click Accept.
              </small>
            </div>

            {!preview.emailMatches && (
              <div className="team-invite-alert error" role="alert">
                <strong>Wrong account signed in</strong>
                <p>
                  You are signed in as <strong>{user.email || "unknown"}</strong>, but this invite is for{" "}
                  <strong>{preview.invite.memberEmail}</strong>. Sign out and sign in with that verified email to respond.
                </p>
                <button
                  type="button"
                  className="text-button macos-control"
                  onClick={() => void firebaseSignOut(auth)}
                >
                  Sign out &amp; switch account
                </button>
              </div>
            )}

            {preview.emailMatches && (
              <div className="team-invite-actions">
                <button
                  type="button"
                  className={
                    suggestedDecision === "accept"
                      ? "primary-button macos-control"
                      : "text-button macos-control"
                  }
                  disabled={submittingDecision !== null}
                  onClick={() => void handleDecision("accept")}
                >
                  {submittingDecision === "accept" ? "Accepting…" : "Accept & Join Workspace"}
                </button>
                <button
                  type="button"
                  className={
                    suggestedDecision === "decline"
                      ? "primary-button macos-control danger-outline-btn"
                      : "text-button macos-control danger-text-btn"
                  }
                  disabled={submittingDecision !== null}
                  onClick={() => void handleDecision("decline")}
                >
                  {submittingDecision === "decline" ? "Declining…" : "Decline Invite"}
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </main>
  );
}

export default function TeamInvitePage() {
  return (
    <Suspense fallback={<main id="main-content" tabIndex={-1} className="team-invite-page"><div className="team-invite-card macos-card"><p>Loading invitation…</p></div></main>}>
      <TeamInviteInner />
    </Suspense>
  );
}
