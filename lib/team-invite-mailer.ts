import nodemailer, { type Transporter } from "nodemailer";
import { escapeHtml, safeHttpUrl } from "./html-escape";
import { runWithTimeout } from "./timeout";

export type TeamInviteEmailPayload = {
  toEmail: string;
  inviteeName: string;
  inviterName: string;
  inviterEmail: string | null;
  workspaceName: string;
  role: "manager" | "telecaller";
  rawToken: string;
  expiresAt: string;
  baseUrl?: string;
};

export type TeamInviteEmailResult = {
  sent: boolean;
  reason?: string;
  acceptUrl: string;
  declineUrl: string;
  subject: string;
  html: string;
  text: string;
};

export function resolvePublicAppOrigin(explicitBaseUrl?: string): string {
  const candidates = [
    explicitBaseUrl,
    process.env.APP_URL,
    process.env.NEXT_PUBLIC_APP_URL,
    "https://leadglut.in",
  ];
  for (const raw of candidates) {
    if (typeof raw !== "string" || !raw.trim()) continue;
    const cleaned = safeHttpUrl(raw.trim());
    if (cleaned) {
      return cleaned.replace(/\/+$/, "");
    }
  }
  return "https://leadglut.in";
}

export function buildTeamInviteEmailContent(payload: TeamInviteEmailPayload): {
  subject: string;
  html: string;
  text: string;
  acceptUrl: string;
  declineUrl: string;
} {
  const origin = resolvePublicAppOrigin(payload.baseUrl);
  const encodedToken = encodeURIComponent(payload.rawToken);
  const rawAccept = `${origin}/team/invite?token=${encodedToken}&decision=accept`;
  const rawDecline = `${origin}/team/invite?token=${encodedToken}&decision=decline`;
  const acceptUrl = safeHttpUrl(rawAccept) || `${origin}/`;
  const declineUrl = safeHttpUrl(rawDecline) || `${origin}/`;

  const roleLabel = payload.role === "manager" ? "Manager" : "Telecaller";
  const safeWorkspace = escapeHtml(payload.workspaceName || "LeadGlut Workspace");
  const safeInvitee = escapeHtml(payload.inviteeName || payload.toEmail);
  const safeInviter = escapeHtml(payload.inviterName || payload.inviterEmail || "Workspace owner");
  const safeInviterEmail = escapeHtml(payload.inviterEmail || "");
  const safeRole = escapeHtml(roleLabel);
  const safeAcceptUrl = escapeHtml(acceptUrl);
  const safeDeclineUrl = escapeHtml(declineUrl);

  const expiryDate = new Date(payload.expiresAt);
  const formattedExpiry = Number.isNaN(expiryDate.getTime())
    ? payload.expiresAt
    : expiryDate.toUTCString();
  const safeExpiry = escapeHtml(formattedExpiry);

  const roleSummary =
    payload.role === "manager"
      ? "Managers can view and discover workspace leads and manage CRM outreach."
      : "Telecallers only see saved leads explicitly assigned to them by the workspace owner.";

  const subject = `Team invite: Join ${payload.workspaceName || "LeadGlut Workspace"} as ${roleLabel}`;

  const text = [
    `Hi ${payload.inviteeName || payload.toEmail},`,
    "",
    `${payload.inviterName || "A workspace owner"}${payload.inviterEmail ? ` (${payload.inviterEmail})` : ""} invited you to join "${payload.workspaceName || "LeadGlut Workspace"}" on LeadGlut as a ${roleLabel}.`,
    roleSummary,
    "",
    "Nothing changes on your account until you accept this invitation.",
    "",
    `Accept invite: ${acceptUrl}`,
    `Decline invite: ${declineUrl}`,
    "",
    `This single-use invitation expires on ${formattedExpiry}. Sign in with ${payload.toEmail} to respond.`,
  ].join("\n");

  const html = `<!doctype html>
<html>
  <body style="margin:0;padding:24px;background:#f4f7f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#111a14;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #d9e4dc;border-radius:14px;overflow:hidden;">
      <tr>
        <td style="padding:24px 28px;border-bottom:1px solid #ebf1ed;">
          <div style="display:flex;align-items:center;gap:8px;margin-bottom:14px;">
            <img src="https://leadglut.in/logo.png" alt="LeadGlut" width="24" height="24" style="display:inline-block;vertical-align:middle;border-radius:6px;" />
            <span style="font-size:15px;font-weight:700;color:#0f172a;letter-spacing:-0.02em;vertical-align:middle;">leadglut</span>
          </div>
          <span style="display:inline-block;font-size:11px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:#1b6b3a;background:#e8f6ec;padding:4px 10px;border-radius:999px;">Team Seat Invitation</span>
          <h1 style="margin:12px 0 6px;font-size:20px;line-height:1.3;color:#111a14;">Join ${safeWorkspace}</h1>
          <p style="margin:0;font-size:14px;line-height:1.5;color:#4a5a50;">
            Hi ${safeInvitee}, <strong>${safeInviter}</strong>${safeInviterEmail ? ` (${safeInviterEmail})` : ""} invited you to join their workspace as a <strong>${safeRole}</strong>.
          </p>
        </td>
      </tr>
      <tr>
        <td style="padding:22px 28px;">
          <p style="margin:0 0 12px;font-size:14px;line-height:1.55;color:#2e3d33;">
            ${escapeHtml(roleSummary)}
          </p>
          <p style="margin:0 0 20px;font-size:13px;line-height:1.5;color:#54655a;background:#f7faf8;padding:10px 12px;border-radius:8px;border:1px solid #e4ece7;">
            Your personal account remains unchanged until you explicitly accept this invite. You can also accept or decline inside the LeadGlut dashboard when signed in as <strong>${escapeHtml(payload.toEmail)}</strong>.
          </p>
          <table role="presentation" cellspacing="0" cellpadding="0">
            <tr>
              <td style="padding-right:10px;">
                <a href="${safeAcceptUrl}" style="display:inline-block;background:#157f3d;color:#ffffff;text-decoration:none;font-size:14px;font-weight:600;padding:11px 20px;border-radius:9px;">Accept Invite</a>
              </td>
              <td>
                <a href="${safeDeclineUrl}" style="display:inline-block;background:#ffffff;color:#b42318;text-decoration:none;font-size:14px;font-weight:600;padding:10px 18px;border-radius:9px;border:1px solid #f2c6c2;">Decline Invite</a>
              </td>
            </tr>
          </table>
          <p style="margin:20px 0 0;font-size:12px;line-height:1.5;color:#6c7b71;">
            Single-use invite link expires on ${safeExpiry}. If you were not expecting this invite, click Decline or ignore this email.
          </p>
        </td>
      </tr>
    </table>
  </body>
</html>`;

  return { subject, html, text, acceptUrl, declineUrl };
}

export async function sendTeamInviteEmail(
  payload: TeamInviteEmailPayload,
  options?: { transport?: Pick<Transporter, "sendMail"> | null },
): Promise<TeamInviteEmailResult> {
  const content = buildTeamInviteEmailContent(payload);
  const smtpUser =
    process.env.AUTH_EMAIL_FROM ||
    process.env.ZOHO_SMTP_USER ||
    "contact@webglut.in";
  const smtpHost = process.env.ZOHO_SMTP_HOST || "smtp.zoho.in";
  const smtpPort = Number(process.env.ZOHO_SMTP_PORT || 465);
  const smtpSecure = process.env.ZOHO_SMTP_SECURE !== "false";
  const smtpPass = process.env.ZOHO_APP_PASSWORD || "";

  if (!options?.transport && !smtpPass) {
    return {
      sent: false,
      reason: "SMTP_NOT_CONFIGURED",
      ...content,
    };
  }

  const transporter =
    options?.transport ||
    nodemailer.createTransport({
      host: smtpHost,
      port: smtpPort,
      secure: smtpSecure,
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 15_000,
      auth: {
        user: smtpUser,
        pass: smtpPass,
      },
    });

  try {
    await runWithTimeout(
      () =>
        transporter.sendMail({
          from: `LeadGlut Team <${smtpUser}>`,
          to: payload.toEmail,
          subject: content.subject,
          html: content.html,
          text: content.text,
        }),
      15_000,
      "Team invite email delivery timed out.",
    );
    return {
      sent: true,
      ...content,
    };
  } catch (error) {
    return {
      sent: false,
      reason: error instanceof Error ? error.message : "SMTP_SEND_FAILED",
      ...content,
    };
  }
}
