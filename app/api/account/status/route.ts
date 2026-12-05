import { NextRequest, NextResponse } from "next/server";
import { adminServices } from "../../../../lib/firebase-admin";
import { isAdminEmail } from "../../../../lib/api-auth";
import { canonicalEmail, isDisposableEmail } from "../../../../lib/email-identity";
import { enforceFirestoreRateLimit } from "../../../../lib/firestore-rate-limit";

export async function GET(request: NextRequest) {
  try {
    const authorization = request.headers.get("authorization");
    if (!authorization?.startsWith("Bearer ")) {
      return NextResponse.json({ error: "Missing Firebase authorization token." }, { status: 401 });
    }
    const { auth, db } = adminServices();
    const user = await auth.verifyIdToken(authorization.slice("Bearer ".length));
    const rate = await enforceFirestoreRateLimit(db, `account-status:${user.uid}`, 60, 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Account status request limit reached." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter) } },
      );
    }
    const identity = canonicalEmail(user.email);
    if (!identity || isDisposableEmail(user.email)) {
      return NextResponse.json({ error: "A supported email address is required." }, { status: 403 });
    }
    const userRef = db.collection("users").doc(user.uid);
    await userRef.set({
      uid: user.uid,
      email: user.email,
      canonicalEmail: identity,
      emailVerified: user.email_verified === true,
      updatedAt: new Date(),
    }, { merge: true });
    const data = (await userRef.get()).data() || {};
    const blockedUntil = data.blockedUntil?.toDate ? data.blockedUntil.toDate() : data.blockedUntil ? new Date(data.blockedUntil) : null;
    const blocked = Boolean(data.permanentlyBlocked) || Boolean(blockedUntil && blockedUntil.getTime() > Date.now());
    return NextResponse.json({
      blocked,
      permanentlyBlocked: Boolean(data.permanentlyBlocked),
      blockedUntil: blockedUntil?.toISOString() || null,
      isAdmin: isAdminEmail(user.email),
    });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Account status could not be loaded." }, { status: 401 });
  }
}
