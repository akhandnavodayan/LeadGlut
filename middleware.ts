import { NextRequest, NextResponse } from "next/server";
import { verifySameOriginCsrf } from "./lib/csrf";
import {
  canonicalUrlForPath,
  isStagingEnvironmentOrHost,
  resolveSecondaryDomainRedirect,
} from "./lib/seo";

function resolveEdgeRequestId(rawValue: string | null) {
  const trimmed = typeof rawValue === "string" ? rawValue.trim() : "";
  if (/^[a-zA-Z0-9._-]{8,64}$/.test(trimmed)) {
    return trimmed;
  }
  return crypto.randomUUID();
}

export function middleware(request: NextRequest) {
  const requestId = resolveEdgeRequestId(request.headers.get("x-request-id"));
  const host = request.headers.get("host") || "";
  const pathname = request.nextUrl.pathname || "/";
  const isApiRoute = pathname.startsWith("/api/");

  // LeadGlut uses explicit API routes instead of React Server Actions; drop spoofed Next-Action probes early at Edge.
  const nextActionHeader = request.headers.get("next-action");
  if (nextActionHeader !== null) {
    const denied = NextResponse.json(
      { error: "Unsupported action request.", code: "INVALID_SERVER_ACTION" },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
    denied.headers.set("x-request-id", requestId);
    return denied;
  }

  if (!isApiRoute) {
    const redirectTarget = resolveSecondaryDomainRedirect({
      method: request.method,
      host,
      pathname,
      search: request.nextUrl.search || "",
    });
    if (redirectTarget) {
      const redirectRes = NextResponse.redirect(redirectTarget, { status: 301 });
      redirectRes.headers.set("x-request-id", requestId);
      redirectRes.headers.set("Cache-Control", "public, max-age=3600");
      return redirectRes;
    }

    const response = NextResponse.next();
    response.headers.set("x-request-id", requestId);
    const isCanonicalPublicPage =
      pathname === "/" ||
      pathname === "/our-story" ||
      pathname === "/contact" ||
      pathname === "/privacy" ||
      pathname === "/leads" ||
      pathname.startsWith("/leads/") ||
      pathname === "/tools" ||
      pathname.startsWith("/tools/") ||
      pathname.startsWith("/solutions/");
    if (isStagingEnvironmentOrHost(host)) {
      response.headers.set("X-Robots-Tag", "noindex, nofollow, noarchive");
    } else if (isCanonicalPublicPage) {
      response.headers.set("Link", `<${canonicalUrlForPath(pathname)}>; rel="canonical"`);
    }
    return response;
  }

  const csrf = verifySameOriginCsrf({
    method: request.method,
    pathname,
    headers: request.headers,
  });
  if (!csrf.allowed) {
    const denied = NextResponse.json(
      { error: csrf.error || "CSRF validation failed.", code: csrf.code || "CSRF_BLOCKED" },
      { status: csrf.status || 403, headers: { "Cache-Control": "no-store" } },
    );
    denied.headers.set("x-request-id", requestId);
    return denied;
  }

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-request-id", requestId);

  const response = NextResponse.next({
    request: { headers: requestHeaders },
  });
  response.headers.set("x-request-id", requestId);
  if (isStagingEnvironmentOrHost(host)) {
    response.headers.set("X-Robots-Tag", "noindex, nofollow, noarchive");
  }
  return response;
}

export const config = {
  matcher: [
    "/api/:path*",
    "/",
    "/our-story",
    "/contact",
    "/privacy",
    "/leads",
    "/leads/:path*",
    "/tools",
    "/tools/:path*",
    "/solutions/:path*",
    "/sitemap.xml",
    "/llms.txt",
    "/llms-full.txt",
  ],
};
