import { NextResponse } from "next/server";
import { TWO_FACTOR_COOKIE_NAME } from "../../../../lib/two-factor";

export const runtime = "nodejs";

export async function POST() {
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
