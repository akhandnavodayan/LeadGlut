import { NextRequest, NextResponse } from "next/server";

function resolveEdgeRequestId(rawValue: string | null) {
  const trimmed = typeof rawValue === "string" ? rawValue.trim() : "";
  if (/^[a-zA-Z0-9._-]{8,64}$/.test(trimmed)) {
    return trimmed;
  }
  return crypto.randomUUID();
}

function isStagingRequest(request: NextRequest) {
  if (process.env.IS_STAGING === "1" || process.env.MONGODB_DB === "leadglut_staging") {
    return true;
  }
  const host = (request.headers.get("host") || "").trim().toLowerCase();
  return /^staging\./.test(host);
}

export function middleware(request: NextRequest) {
  const requestId = resolveEdgeRequestId(request.headers.get("x-request-id"));
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-request-id", requestId);

  const response = NextResponse.next({
    request: { headers: requestHeaders },
  });
  response.headers.set("x-request-id", requestId);
  if (isStagingRequest(request)) {
    response.headers.set("X-Robots-Tag", "noindex, nofollow, noarchive");
  }
  return response;
}

export const config = {
  matcher: ["/api/:path*"],
};
