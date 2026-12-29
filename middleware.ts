import { NextRequest, NextResponse } from "next/server";

function resolveEdgeRequestId(rawValue: string | null) {
  const trimmed = typeof rawValue === "string" ? rawValue.trim() : "";
  if (/^[a-zA-Z0-9._-]{8,64}$/.test(trimmed)) {
    return trimmed;
  }
  return crypto.randomUUID();
}

export function middleware(request: NextRequest) {
  const requestId = resolveEdgeRequestId(request.headers.get("x-request-id"));
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-request-id", requestId);

  const response = NextResponse.next({
    request: { headers: requestHeaders },
  });
  response.headers.set("x-request-id", requestId);
  return response;
}

export const config = {
  matcher: ["/api/:path*"],
};
