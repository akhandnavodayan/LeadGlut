import { NextRequest, NextResponse } from "next/server";
import { computeOutreachAnalytics } from "../../../lib/analytics";
import { requireUser } from "../../../lib/api-auth";
import { resolveApiError } from "../../../lib/api-errors";
import { adminServices } from "../../../lib/firebase-admin";
import { listSavedLeadsWithFallback } from "../../../lib/leads-store";
import { enforceRateLimit } from "../../../lib/rate-limit";
import { resolveWorkspaceForUser } from "../../../lib/team-store";
import { getWalletTransactionHistory } from "../../../lib/wallet-ledger";
import { listMongoWalletTransactions } from "../../../lib/wallet-mongo";
import { loadLatestNightlyReport } from "../../../lib/nightly-reports";
import { getOrLoadCached } from "../../../lib/ttl-cache";
import { jsonWithEtag } from "../../../lib/http-etag";
import { withApiRoute } from "../../../lib/api-route";

export const runtime = "nodejs";

async function handleGet(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    const rate = enforceRateLimit(`analytics:${user.uid}`, 120, 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Analytics rate limit reached. Try again shortly." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter) } },
      );
    }

    const { db } = adminServices();
    const workspace = await resolveWorkspaceForUser(db, user);
    const cacheScope = workspace.isSubAccount && workspace.role === "telecaller" ? user.uid : "all";
    const payload = await getOrLoadCached(
      `analytics-view:${workspace.workspaceOwnerUid}:${workspace.role}:${cacheScope}`,
      30_000,
      async () => {
        const saved = await listSavedLeadsWithFallback(db, workspace.workspaceOwnerUid, {
          ...(workspace.isSubAccount && workspace.role === "telecaller"
            ? { assignedToUid: user.uid, assignedToEmail: workspace.actorEmail }
            : {}),
        });

        let transactions: Array<Record<string, unknown>> = [];
        if (!workspace.isSubAccount) {
          const rawTx = await getWalletTransactionHistory(db, workspace.workspaceOwnerUid, 250)
            .catch(() => listMongoWalletTransactions(workspace.workspaceOwnerUid, 250))
            .catch(() => []);
          transactions = Array.isArray(rawTx) ? (rawTx as Array<Record<string, unknown>>) : [];
        }

        const analytics = computeOutreachAnalytics({
          leads: saved.leads,
          transactions,
          nowMs: Date.now(),
        });
        const latestNightlyReport = await loadLatestNightlyReport(workspace.workspaceOwnerUid).catch(() => null);

        return {
          analytics,
          latestNightlyReport,
          workspaceRole: workspace.role,
          ...(saved.quotaDegraded ? { quotaDegraded: true } : {}),
        };
      },
      { staleWhileErrorMs: 120_000 },
    );

    return jsonWithEtag(
      request,
      payload,
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (error) {
    const resolved = resolveApiError(error, "Analytics could not be loaded.");
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export const GET = withApiRoute("/api/analytics", handleGet);
