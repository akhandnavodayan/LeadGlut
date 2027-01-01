import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "../../../../lib/api-auth";
import { isQuotaExceededError, resolveApiError } from "../../../../lib/api-errors";
import { adminServices } from "../../../../lib/firebase-admin";
import { sanitizeAttributionPayload } from "../../../../lib/growth-attribution-core";
import { runWithTimeout } from "../../../../lib/timeout";
import { parsePaginationParams } from "../../../../lib/pagination";
import { normalizePhoneToE164 } from "../../../../lib/phone-identity";
import { enforceRateLimit } from "../../../../lib/rate-limit";
import { loadWorkspacePlan } from "../../../../lib/plans-store";
import { loadAppPricingSettings } from "../../../../lib/pricing-config";
import { getManualUpiConfig } from "../../../../lib/payment-provider";
import { assertWorkspaceRole, resolveWorkspaceForUser } from "../../../../lib/team-store";
import { getOrLoadCached } from "../../../../lib/ttl-cache";
import {
  listMongoWalletTransactions,
  loadMongoWalletAccount,
  recordFirstTouchAttributionToMongo,
  syncWalletAccountToMongo,
} from "../../../../lib/wallet-mongo";
import {
  getWalletTransactionHistory,
  initializeWallet,
} from "../../../../lib/wallet-ledger";
import { withApiRoute } from "../../../../lib/api-route";

async function recoverLinkedPhoneFromAuth(uid: string, tokenPhone: unknown): Promise<string | null> {
  const fromToken = normalizePhoneToE164(tokenPhone);
  if (fromToken) return fromToken;
  return getOrLoadCached<string | null>(`phonecheck:${uid}`, 3_600_000, async () => {
    try {
      const { auth } = adminServices();
      const firebaseUser = await runWithTimeout(
        () => auth.getUser(uid),
        4000,
        "Authentication lookup timed out.",
      );
      return normalizePhoneToE164(firebaseUser.phoneNumber);
    } catch {
      return null;
    }
  });
}

async function readOptionalAttribution(request: NextRequest) {
  if (request.method !== "POST") return null;
  try {
    const rawText = await request.text();
    if (!rawText || rawText.length > 4096) return null;
    const parsed = JSON.parse(rawText) as { attribution?: unknown };
    return sanitizeAttributionPayload(parsed?.attribution ?? parsed);
  } catch {
    return null;
  }
}

async function handleInitialize(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    const rate = enforceRateLimit(`wallet-sync:${user.uid}`, 120, 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Too many wallet refresh requests. Please try again shortly." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" } },
      );
    }
    const [attribution, workspace] = await Promise.all([
      readOptionalAttribution(request),
      resolveWorkspaceForUser(adminServices().db, user),
    ]);
    const { db } = adminServices();
    assertWorkspaceRole(workspace, ["owner"], "access the workspace wallet");
    try {
      const initialization = await initializeWallet(db, user);
      let phoneVerified = initialization.phoneVerified === true;
      let phoneE164 = typeof initialization.phoneE164 === "string" ? initialization.phoneE164 : null;

      if (!phoneVerified || !phoneE164) {
        const authPhone = await recoverLinkedPhoneFromAuth(user.uid, (user as { phone_number?: unknown }).phone_number);
        if (authPhone) {
          phoneVerified = true;
          phoneE164 = authPhone;
          await syncWalletAccountToMongo(
            user.uid,
            { phoneVerified: true, phoneE164: authPhone, phoneVerifiedAt: new Date() },
            new Date(),
          ).catch(() => false);
        }
      }

      const historyPaging = parsePaginationParams(
        { limit: request.nextUrl.searchParams.get("historyLimit") || "50" },
        { defaultLimit: 50, maxLimit: 100 },
      );
      const [history, activePlan, pricingSettings] = await Promise.all([
        getWalletTransactionHistory(db, user.uid, historyPaging.limit).catch(() => []),
        loadWorkspacePlan({ db, userId: workspace.workspaceOwnerUid }).catch(() => null),
        loadAppPricingSettings({ db }),
        attribution
          ? recordFirstTouchAttributionToMongo(user.uid, attribution).catch(() => false)
          : Promise.resolve(false),
      ]);

      return NextResponse.json(
        {
          balance: initialization.balancePaise / 100,
          phoneVerified,
          phoneE164,
          firstRechargeBonusClaimed: initialization.firstRechargeBonusClaimed,
          history: history.slice(0, historyPaging.limit),
          historyPagination: {
            limit: historyPaging.limit,
            maxLimit: historyPaging.maxLimit,
          },
          pricing: {
            minRechargeInr: pricingSettings.minRechargeInr,
            leadPrice: pricingSettings.leadPrice,
            welcomeBonus: pricingSettings.welcomeBonus,
          },
          paymentConfig: getManualUpiConfig(),
          ...(activePlan ? { activePlan } : {}),
          ...(initialization.quotaDegraded ? { quotaDegraded: true } : {}),
        },
        { headers: { "Cache-Control": "no-store" } },
      );
    } catch (innerError) {
      if (
        isQuotaExceededError(innerError) ||
        (innerError && typeof innerError === "object" && "code" in innerError && innerError.code === "DEADLINE_EXCEEDED")
      ) {
        const [mongoAccount, mongoHistory] = await Promise.all([
          loadMongoWalletAccount(user.uid).catch(() => null),
          listMongoWalletTransactions(user.uid, 50).catch(() => []),
        ]);
        const fallbackBalancePaise =
          mongoAccount && Number.isSafeInteger(mongoAccount.walletBalancePaise)
            ? Number(mongoAccount.walletBalancePaise)
            : 0;
        let phoneE164 =
          normalizePhoneToE164(mongoAccount?.phoneE164) ||
          (typeof mongoAccount?.phoneE164 === "string" && mongoAccount.phoneE164.trim()
            ? mongoAccount.phoneE164.trim()
            : null);
        let phoneVerified = mongoAccount?.phoneVerified === true || Boolean(phoneE164);

        if (!phoneVerified || !phoneE164) {
          const authPhone = await recoverLinkedPhoneFromAuth(user.uid, (user as { phone_number?: unknown }).phone_number);
          if (authPhone) {
            phoneVerified = true;
            phoneE164 = authPhone;
            await syncWalletAccountToMongo(
              user.uid,
              { phoneVerified: true, phoneE164: authPhone, phoneVerifiedAt: new Date() },
              new Date(),
            ).catch(() => false);
          }
        }

        const [activePlan, pricingSettings] = await Promise.all([
          loadWorkspacePlan({ db, userId: workspace.workspaceOwnerUid }).catch(() => null),
          loadAppPricingSettings({ db }),
        ]);

        return NextResponse.json(
          {
            balance: fallbackBalancePaise / 100,
            phoneVerified,
            phoneE164,
            firstRechargeBonusClaimed: mongoAccount?.firstRechargeBonusClaimed === true,
            history: Array.isArray(mongoHistory) ? mongoHistory : [],
            pricing: {
              minRechargeInr: pricingSettings.minRechargeInr,
              leadPrice: pricingSettings.leadPrice,
              welcomeBonus: pricingSettings.welcomeBonus,
            },
            paymentConfig: getManualUpiConfig(),
            ...(activePlan ? { activePlan } : {}),
            quotaDegraded: true,
          },
          { headers: { "Cache-Control": "no-store" } },
        );
      }
      throw innerError;
    }
  } catch (error) {
    const resolved = resolveApiError(error, "Unable to initialize wallet.");
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status, headers: { "Cache-Control": "no-store" } },
    );
  }
}

async function handleGet(request: NextRequest) {
  return handleInitialize(request);
}

export const GET = withApiRoute("/api/wallet/initialize", handleGet);

async function handlePost(request: NextRequest) {
  return handleInitialize(request);
}

export const POST = withApiRoute("/api/wallet/initialize", handlePost);
