import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "../../../lib/api-auth";
import {
  isFirestoreQuotaOpen,
  isQuotaExceededError,
  resolveApiError,
  runFirestoreWithGuard,
} from "../../../lib/api-errors";
import { adminServices } from "../../../lib/firebase-admin";
import { tryMongoCollection } from "../../../lib/mongo-client";
import { enforceRateLimit, extractClientIp } from "../../../lib/rate-limit";
import { invalidateCachePrefix } from "../../../lib/ttl-cache";
import { withApiRoute } from "../../../lib/api-route";
import { MaintenanceUpdateSchema, parseJsonWithSchema } from "../../../lib/validation-schemas";

export type MaintenanceSettings = {
  fullWebsite: boolean;
  blockLogin: boolean;
  blockDashboard: boolean;
  blockNewUsers: boolean;
  message: string;
};

const defaults: MaintenanceSettings = {
  fullWebsite: false,
  blockLogin: false,
  blockDashboard: false,
  blockNewUsers: false,
  message: "We are making a few improvements. Please check back soon.",
};

const MAINTENANCE_CACHE_TTL_MS = 60_000;
let cachedMaintenance: { value: MaintenanceSettings; cachedAt: number } | null = null;
let maintenanceInFlight: Promise<{ maintenance: MaintenanceSettings; quotaDegraded?: boolean }> | null = null;

async function readMaintenanceCached(): Promise<{ maintenance: MaintenanceSettings; quotaDegraded?: boolean }> {
  const now = Date.now();
  if (cachedMaintenance && now - cachedMaintenance.cachedAt < MAINTENANCE_CACHE_TTL_MS) {
    return { maintenance: cachedMaintenance.value };
  }
  if (maintenanceInFlight) {
    return maintenanceInFlight;
  }

  maintenanceInFlight = (async () => {
    try {
      const settingsCol = await tryMongoCollection<{ _id: string; maintenance?: Partial<MaintenanceSettings> }>("app_settings");
      if (settingsCol) {
        const mongoDoc = await settingsCol.findOne({ _id: "app" }).catch(() => null);
        if (mongoDoc?.maintenance) {
          const merged: MaintenanceSettings = { ...defaults, ...mongoDoc.maintenance };
          cachedMaintenance = { value: merged, cachedAt: Date.now() };
          return { maintenance: merged };
        }
      }
      if (isFirestoreQuotaOpen()) {
        return {
          maintenance: cachedMaintenance?.value || defaults,
          quotaDegraded: true,
        };
      }
      const { db } = adminServices();
      const snap = await runFirestoreWithGuard(() => db.collection("settings").doc("app").get(), 2500);
      const data = snap.data() || {};
      const merged: MaintenanceSettings = { ...defaults, ...(data.maintenance || {}) };
      cachedMaintenance = { value: merged, cachedAt: Date.now() };
      if (settingsCol) {
        void settingsCol.updateOne(
          { _id: "app" },
          { $set: { ...data, maintenance: merged, updatedAt: new Date() } },
          { upsert: true },
        ).catch(() => undefined);
      }
      return { maintenance: merged };
    } catch (error) {
      const resolved = resolveApiError(error, "Maintenance status could not be loaded.");
      if (resolved.quotaExceeded) {
        return {
          maintenance: cachedMaintenance?.value || defaults,
          quotaDegraded: true,
        };
      }
      return {
        maintenance: cachedMaintenance?.value || defaults,
      };
    } finally {
      maintenanceInFlight = null;
    }
  })();

  return maintenanceInFlight;
}

async function handleGet(request: NextRequest) {
  const ip = extractClientIp(request.headers);
  const rate = enforceRateLimit(`maintenance-ip:${ip}`, 180, 60 * 1000);
  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Too many status requests." },
      { status: 429, headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" } },
    );
  }
  try {
    const result = await readMaintenanceCached();
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ maintenance: defaults }, { headers: { "Cache-Control": "no-store" } });
  }
}

export const GET = withApiRoute("/api/maintenance", handleGet);

async function handlePost(request: NextRequest) {
  try {
    const admin = await requireAdmin(request);
    const rate = enforceRateLimit(`maintenance-admin:${admin.uid}`, 60, 60 * 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Too many maintenance updates." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" } },
      );
    }
    const parsedBody = await parseJsonWithSchema(request, MaintenanceUpdateSchema, {
      fallbackMessage: "Invalid maintenance settings payload.",
    });
    if (!parsedBody.ok) return parsedBody.response;
    const body = parsedBody.data;
    const maintenance: MaintenanceSettings = {
      fullWebsite: Boolean(body.fullWebsite),
      blockLogin: Boolean(body.blockLogin),
      blockDashboard: Boolean(body.blockDashboard),
      blockNewUsers: Boolean(body.blockNewUsers),
      message: String(body.message || defaults.message).trim().slice(0, 300) || defaults.message,
    };
    const now = new Date();
    let savedInMongo = false;
    const settingsCol = await tryMongoCollection<{ _id: string }>("app_settings");
    if (settingsCol) {
      await settingsCol
        .updateOne(
          { _id: "app" },
          { $set: { maintenance, updatedAt: now, updatedBy: admin.email } },
          { upsert: true },
        )
        .then(() => {
          savedInMongo = true;
        })
        .catch(() => undefined);
    }
    const { db } = adminServices();
    try {
      await runFirestoreWithGuard(
        () => db.collection("settings").doc("app").set({ maintenance, updatedAt: now, updatedBy: admin.email }, { merge: true }),
        3500,
      );
    } catch (firestoreErr) {
      if (!savedInMongo || !isQuotaExceededError(firestoreErr)) {
        if (!savedInMongo) throw firestoreErr;
      }
    }
    cachedMaintenance = { value: maintenance, cachedAt: Date.now() };
    invalidateCachePrefix("admin:");
    return NextResponse.json({ message: "Maintenance settings saved.", maintenance });
  } catch (error) {
    const resolved = resolveApiError(error, "Maintenance settings could not be saved.", 400);
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status },
    );
  }
}

export const POST = withApiRoute("/api/maintenance", handlePost);
