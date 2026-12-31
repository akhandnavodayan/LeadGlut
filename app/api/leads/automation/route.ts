import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "../../../../lib/api-auth";
import { isQuotaExceededError, resolveApiError } from "../../../../lib/api-errors";
import { adminServices } from "../../../../lib/firebase-admin";
import { enforceRateLimit } from "../../../../lib/rate-limit";
import { assertWorkspaceRole, resolveWorkspaceForUser } from "../../../../lib/team-store";
import { loadMongoWalletAccount, syncWalletAccountToMongo } from "../../../../lib/wallet-mongo";
import { withApiRoute } from "../../../../lib/api-route";
import { AutomationSettingsSchema, parseJsonWithSchema } from "../../../../lib/validation-schemas";

const defaults = {
  enabled: false,
  autoContact: false,
  random: false,
  dailyLimit: 10,
  category: "dental clinics",
  city: "Delhi",
};

function formatAutomationResponse(data: Record<string, unknown>, today: string) {
  return {
    settings: {
      enabled: typeof data.autoLeadEnabled === "boolean" ? data.autoLeadEnabled : defaults.enabled,
      autoContact:
        typeof data.autoLeadAutoContact === "boolean" ? data.autoLeadAutoContact : defaults.autoContact,
      random: typeof data.autoLeadRandom === "boolean" ? data.autoLeadRandom : defaults.random,
      dailyLimit: Number(data.autoLeadDailyLimit ?? defaults.dailyLimit),
      category:
        typeof data.autoLeadCategory === "string" && data.autoLeadCategory
          ? data.autoLeadCategory
          : defaults.category,
      city:
        typeof data.autoLeadCity === "string" && data.autoLeadCity
          ? data.autoLeadCity
          : defaults.city,
    },
    dailyFound: data.autoLeadDay === today ? Number(data.autoLeadCount ?? 0) : 0,
    dailyContacted: data.contactDay === today ? Number(data.contactCount ?? 0) : 0,
  };
}

async function handleGet(request: NextRequest) {
  let uid = "";
  const today = new Date().toISOString().slice(0, 10);
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    const { db } = adminServices();
    const workspace = await resolveWorkspaceForUser(db, user);
    assertWorkspaceRole(workspace, ["owner", "manager"], "view auto-lead discovery rules");
    uid = workspace.workspaceOwnerUid;
    const mongoAccount = await loadMongoWalletAccount(uid).catch(() => null);
    if (mongoAccount && typeof mongoAccount.autoLeadEnabled === "boolean") {
      return NextResponse.json(formatAutomationResponse(mongoAccount, today));
    }
    const snapshot = await db.collection("users").doc(uid).get();
    const data = (snapshot.data() || {}) as Record<string, unknown>;
    await syncWalletAccountToMongo(uid, {
      autoLeadEnabled: data.autoLeadEnabled ?? defaults.enabled,
      autoLeadAutoContact: data.autoLeadAutoContact ?? defaults.autoContact,
      autoLeadRandom: data.autoLeadRandom ?? defaults.random,
      autoLeadDailyLimit: Number(data.autoLeadDailyLimit ?? defaults.dailyLimit),
      autoLeadCategory: data.autoLeadCategory || defaults.category,
      autoLeadCity: data.autoLeadCity || defaults.city,
    }).catch(() => false);
    return NextResponse.json(formatAutomationResponse(data, today));
  } catch (error) {
    if (isQuotaExceededError(error)) {
      const mongoAccount = uid ? await loadMongoWalletAccount(uid).catch(() => null) : null;
      if (mongoAccount) {
        return NextResponse.json({
          ...formatAutomationResponse(mongoAccount, today),
          quotaDegraded: true,
        });
      }
      return NextResponse.json({ settings: defaults, dailyFound: 0, dailyContacted: 0, quotaDegraded: true });
    }
    const resolved = resolveApiError(error, "Automation settings could not be loaded.");
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status },
    );
  }
}

export const GET = withApiRoute("/api/leads/automation", handleGet);

async function handlePost(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    const rate = enforceRateLimit(`leads-automation:${user.uid}`, 30, 60 * 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Too many automation updates. Please wait a moment." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" } },
      );
    }
    const { db } = adminServices();
    const workspace = await resolveWorkspaceForUser(db, user);
    assertWorkspaceRole(workspace, ["owner", "manager"], "update auto-lead discovery rules");
    const parsedBody = await parseJsonWithSchema(request, AutomationSettingsSchema);
    if (!parsedBody.ok) return parsedBody.response;
    const body = parsedBody.data as Partial<typeof defaults>;
    const dailyLimit = Number(body.dailyLimit);
    if (!Number.isInteger(dailyLimit) || dailyLimit < 1 || dailyLimit > 20) {
      return NextResponse.json({ error: "Auto leads are limited to a maximum of 20 per day." }, { status: 400 });
    }
    const category = String(body.category || "").trim();
    const city = String(body.city || "").trim();
    if (!body.random && (!category || !city)) {
      return NextResponse.json({ error: "Enter a category and city, or enable random leads." }, { status: 400 });
    }
    const now = new Date();
    const fields = {
      autoLeadEnabled: Boolean(body.enabled),
      autoLeadAutoContact: Boolean(body.autoContact),
      autoLeadRandom: Boolean(body.random),
      autoLeadDailyLimit: dailyLimit,
      autoLeadCategory: category || defaults.category,
      autoLeadCity: city || defaults.city,
    };
    const syncedMongo = await syncWalletAccountToMongo(user.uid, fields, now).catch(() => false);
    try {
      await db.collection("users").doc(user.uid).set(
        { ...fields, updatedAt: now },
        { merge: true },
      );
    } catch (firestoreError) {
      if (!syncedMongo || !isQuotaExceededError(firestoreError)) {
        throw firestoreError;
      }
    }
    return NextResponse.json({
      settings: {
        enabled: fields.autoLeadEnabled,
        autoContact: fields.autoLeadEnabled && fields.autoLeadAutoContact,
        random: fields.autoLeadRandom,
        dailyLimit,
        category: fields.autoLeadCategory,
        city: fields.autoLeadCity,
      },
      quotaDegraded: syncedMongo ? undefined : false,
    });
  } catch (error) {
    const resolved = resolveApiError(error, "Automation settings could not be saved.", 400);
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status },
    );
  }
}

export const POST = withApiRoute("/api/leads/automation", handlePost);
