import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "../../../lib/api-auth";
import { resolveApiError } from "../../../lib/api-errors";
import { adminServices } from "../../../lib/firebase-admin";
import { loadUserIntegrations } from "../../../lib/integrations-store";
import { isFollowUpDue } from "../../../lib/lead-crm";
import { listSavedLeadsWithFallback } from "../../../lib/leads-store";
import { isMongoConfigured, tryMongoCollection } from "../../../lib/mongo-client";
import { enforceRateLimit } from "../../../lib/rate-limit";
import { resolveWorkspaceForUser } from "../../../lib/team-store";
import { loadUserOutreachAutomation } from "../../../lib/templates-store";
import { loadMongoWalletAccount } from "../../../lib/wallet-mongo";
import { loadLatestNightlyReport } from "../../../lib/nightly-reports";
import { getOrLoadCached } from "../../../lib/ttl-cache";
import { withApiRoute } from "../../../lib/api-route";

export const runtime = "nodejs";

async function handleGet(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    const rate = enforceRateLimit(`alerts-get:${user.uid}`, 120, 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Too many alert checks." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter) } },
      );
    }

    const { db } = adminServices();
    const workspace = await resolveWorkspaceForUser(db, user);
    const ownerUid = workspace.workspaceOwnerUid;
    const cacheScope = workspace.isSubAccount && workspace.role === "telecaller" ? user.uid : "all";
    const alerts = await getOrLoadCached(
      `alerts-view:${ownerUid}:${workspace.role}:${cacheScope}`,
      10_000,
      async () => {
        const [automation, account, integrations, saved] = await Promise.all([
          loadUserOutreachAutomation(db, ownerUid),
          !workspace.isSubAccount ? loadMongoWalletAccount(ownerUid).catch(() => null) : Promise.resolve(null),
          loadUserIntegrations(db, ownerUid),
          listSavedLeadsWithFallback(db, ownerUid, {
            ...(workspace.isSubAccount && workspace.role === "telecaller"
              ? { assignedToUid: user.uid, assignedToEmail: workspace.actorEmail }
              : {}),
          }).catch(() => ({ leads: [] })),
        ]);

        const nextAlerts: Array<{
          id: string;
          severity: "warning" | "info" | "success";
          title: string;
          description: string;
          actionLabel?: string;
          actionTarget?: "wallet" | "integrations" | "saved_replied" | "saved_followup";
        }> = [];

        if (!workspace.isSubAccount && account) {
          const balanceRupees = Number.isSafeInteger(account.walletBalancePaise)
            ? Number(account.walletBalancePaise) / 100
            : Number(account.walletBalance ?? 0);
          const threshold = automation.lowBalanceAlertRupees ?? 50;
          if (threshold > 0 && balanceRupees <= threshold) {
            nextAlerts.push({
              id: "low_balance",
              severity: "warning",
              title: `Low wallet balance (₹${balanceRupees.toFixed(0)})`,
              description: `Balance is at or below your ₹${threshold} alert limit. Recharge to keep auto-discovery and lead unlocks running.`,
              actionLabel: "Open Wallet",
              actionTarget: "wallet",
            });
          }
        }

        if (isMongoConfigured()) {
          const waCol = await tryMongoCollection<Record<string, unknown>>("whatsapp_sessions");
          const waSession = waCol ? await waCol.findOne({ _id: ownerUid } as never).catch(() => null) : null;
          if (waSession?.needsReauth === true) {
            nextAlerts.push({
              id: "whatsapp_disconnected",
              severity: "warning",
              title: "WhatsApp Web needs re-linking",
              description: "Your WhatsApp Web session disconnected on the phone. Re-scan QR to resume queued WhatsApp campaigns.",
              actionLabel: "Check Integrations",
              actionTarget: "integrations",
            });
          }

          if (integrations.sms?.provider === "google_messages") {
            const day = new Date().toISOString().slice(0, 10);
            const usedToday = account?.smsDay === day ? Number(account.smsCount ?? 0) : 0;
            if (usedToday >= 90) {
              nextAlerts.push({
                id: "sms_daily_quota_near",
                severity: "warning",
                title: `Google Messages daily SIM quota (${usedToday}/100)`,
                description: `${Math.max(0, 100 - usedToday)} SIM SMS remaining for today.`,
                actionLabel: "Integrations",
                actionTarget: "integrations",
              });
            }
          }
        }

        const nowMs = Date.now();
        const unreadReplies = saved.leads.filter((lead) => lead.unreadReply === true).length;
        const dueFollowups = saved.leads.filter((lead) => {
          const due = isFollowUpDue(typeof lead.followUpAt === "string" ? lead.followUpAt : null, nowMs);
          return due === "overdue" || due === "today";
        }).length;

        if (unreadReplies > 0) {
          nextAlerts.push({
            id: "unread_replies",
            severity: "success",
            title: `${unreadReplies} new WhatsApp ${unreadReplies === 1 ? "reply" : "replies"}`,
            description: "Leads replied to your WhatsApp pitch — review hot leads while they're active.",
            actionLabel: "View Hot Leads",
            actionTarget: "saved_replied",
          });
        }

        if (dueFollowups > 0) {
          nextAlerts.push({
            id: "due_followups",
            severity: "info",
            title: `${dueFollowups} follow-${dueFollowups === 1 ? "up is" : "ups are"} due today`,
            description: "Check your CRM follow-up list so warm prospects don't go cold.",
            actionLabel: "Open Follow-ups",
            actionTarget: "saved_followup",
          });
        }

        const nightly = await loadLatestNightlyReport(ownerUid).catch(() => null);
        if (nightly && Date.now() - Number(nightly.generatedAtMs || 0) <= 36 * 60 * 60 * 1000) {
          nextAlerts.push({
            id: `nightly_report_${nightly.dateKey}`,
            severity: "info",
            title: `Nightly workspace report ready (${nightly.dateKey})`,
            description: `${nightly.funnel.contactedAny} leads contacted, ${nightly.funnel.repliedCount} WhatsApp replies, and ${nightly.funnel.wonCount} won deal(s).`,
            actionLabel: nightly.funnel.repliedCount > 0 ? "View Hot Leads" : "Open Overview",
            actionTarget: nightly.funnel.repliedCount > 0 ? "saved_replied" : "wallet",
          });
        }

        return nextAlerts;
      },
      { staleWhileErrorMs: 120_000 },
    );

    return NextResponse.json({ alerts }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const resolved = resolveApiError(error, "Alerts could not be loaded.");
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export const GET = withApiRoute("/api/alerts", handleGet);
