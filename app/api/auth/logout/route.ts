import { NextRequest, NextResponse } from "next/server";
import { verifySameOriginCsrf } from "../../../../lib/csrf";
import { TWO_FACTOR_COOKIE_NAME } from "../../../../lib/two-factor";
import { withApiRoute } from "../../../../lib/api-route";

export const runtime = "nodejs";

async function handlePost(request: NextRequest) {
  const csrf = verifySameOriginCsrf({
    method: request.method,
    pathname: "/api/auth/logout",
    headers: request.headers,
  });
  if (!csrf.allowed) {
    return NextResponse.json(
      { error: csrf.error || "Invalid request origin.", code: csrf.code || "CSRF_BLOCKED" },
      { status: 403, headers: { "Cache-Control": "no-store" } },
    );
  }

  const response = NextResponse.json(
    { ok: true, signedOut: true },
    { headers: { "Cache-Control": "no-store" } },
  );
  response.cookies.set(TWO_FACTOR_COOKIE_NAME, "", {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 0,
  });
  return response;
}

export const POST = withApiRoute("/api/auth/logout", handlePost);
