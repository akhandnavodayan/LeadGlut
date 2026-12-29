import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "../../../lib/api-auth";
import {
  isFirestoreQuotaOpen,
  isQuotaExceededError,
  resolveApiError,
  runFirestoreWithGuard,
} from "../../../lib/api-errors";
import { adminServices } from "../../../lib/firebase-admin";
import { tryMongoCollection } from "../../../lib/mongo-client";
import { enforceRateLimit } from "../../../lib/rate-limit";
import { withApiRoute } from "../../../lib/api-route";
import { parseJsonWithSchema, PopupDismissSchema } from "../../../lib/validation-schemas";
import { getShortLivedObjectUrl } from "../../../lib/object-storage";

async function handleGet(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    const rate = enforceRateLimit(`popup-read:${user.uid}`, 60, 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Too many popup requests." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" } },
      );
    }
    const [popupsCol, dismissalsCol] = await Promise.all([
      tryMongoCollection<Record<string, unknown>>("popups"),
      tryMongoCollection<Record<string, unknown>>("popup_dismissals"),
    ]);

    if (popupsCol) {
      const [activePopups, dismissals] = await Promise.all([
        popupsCol.find({ active: true }).sort({ createdAt: -1 }).limit(15).toArray().catch(() => null),
        dismissalsCol
          ? dismissalsCol.find({ userId: user.uid }).limit(100).toArray().catch(() => [])
          : Promise.resolve([]),
      ]);
      if (Array.isArray(activePopups) && activePopups.length > 0) {
        const dismissedIds = new Set(dismissals.map((item) => String(item.popupId || "")));
        const popup = activePopups.find(
          (item) =>
            !dismissedIds.has(String(item.id || item._id)) &&
            (!item.targetUserId || item.targetUserId === user.uid),
        );
        const signedImageUrl =
          popup && typeof popup.imageStorageKey === "string" && popup.imageStorageKey
            ? await getShortLivedObjectUrl(popup.imageStorageKey, { expiresInSec: 900 }).catch(
                () => String(popup.imageUrl || ""),
              )
            : popup?.imageUrl;
        return NextResponse.json(
          {
            popup: popup
              ? {
                  ...popup,
                  id: String(popup.id || popup._id),
                  ...(signedImageUrl !== undefined ? { imageUrl: signedImageUrl } : {}),
                }
              : null,
          },
          { headers: { "Cache-Control": "private, no-store" } },
        );
      }
    }

    if (isFirestoreQuotaOpen()) {
      return NextResponse.json({ popup: null, quotaDegraded: true });
    }

    const { db } = adminServices();
    const [snapshot, dismissed] = await runFirestoreWithGuard(
      () =>
        Promise.all([
          db.collection("popups").where("active", "==", true).limit(10).get(),
          db.collection("users").doc(user.uid).collection("dismissedPopups").limit(50).get(),
        ]),
      3000,
    );
    const dismissedIds = new Set(dismissed.docs.map((item) => item.id));
    const popup = snapshot.docs
      .sort((a, b) => (b.data().createdAt?.toMillis?.() || 0) - (a.data().createdAt?.toMillis?.() || 0))
      .find((item) => !dismissedIds.has(item.id) && (!item.data().targetUserId || item.data().targetUserId === user.uid));
    const popupData = popup ? (popup.data() as Record<string, unknown>) : null;
    const signedImageUrl =
      popupData && typeof popupData.imageStorageKey === "string" && popupData.imageStorageKey
        ? await getShortLivedObjectUrl(popupData.imageStorageKey, { expiresInSec: 900 }).catch(
            () => String(popupData.imageUrl || ""),
          )
        : popupData?.imageUrl;
    return NextResponse.json(
      {
        popup:
          popup && popupData
            ? {
                id: popup.id,
                ...popupData,
                ...(signedImageUrl !== undefined ? { imageUrl: signedImageUrl } : {}),
              }
            : null,
      },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (error) {
    if (isQuotaExceededError(error) || (error && typeof error === "object" && "code" in error && error.code === "DEADLINE_EXCEEDED")) {
      return NextResponse.json({ popup: null, quotaDegraded: true });
    }
    const resolved = resolveApiError(error, "Popup could not be loaded.");
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status },
    );
  }
}

export const GET = withApiRoute("/api/popup", handleGet);

async function handlePost(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    const rate = enforceRateLimit(`popup-dismiss:${user.uid}`, 30, 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Too many popup dismiss requests." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" } },
      );
    }
    const parsedBody = await parseJsonWithSchema(request, PopupDismissSchema, {
      fallbackMessage: "Popup id is required.",
    });
    if (!parsedBody.ok) return parsedBody.response;
    const body = parsedBody.data;
    const now = new Date();
    const dismissalsCol = await tryMongoCollection("popup_dismissals");
    if (dismissalsCol) {
      await dismissalsCol
        .updateOne(
          { userId: user.uid, popupId: body.popupId },
          { $set: { userId: user.uid, popupId: body.popupId, dismissedAt: now } },
          { upsert: true },
        )
        .catch(() => undefined);
    }
    if (!isFirestoreQuotaOpen()) {
      await runFirestoreWithGuard(
        () =>
          adminServices()
            .db.collection("users")
            .doc(user.uid)
            .collection("dismissedPopups")
            .doc(body.popupId!)
            .set({ dismissedAt: now }),
        2500,
      ).catch((error) => {
        if (!dismissalsCol && !isQuotaExceededError(error)) throw error;
      });
    }
    return NextResponse.json({ dismissed: true });
  } catch (error) {
    if (isQuotaExceededError(error) || (error && typeof error === "object" && "code" in error && error.code === "DEADLINE_EXCEEDED")) {
      return NextResponse.json({ dismissed: true, quotaDegraded: true });
    }
    const resolved = resolveApiError(error, "Popup could not be dismissed.");
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status },
    );
  }
}

export const POST = withApiRoute("/api/popup", handlePost);
