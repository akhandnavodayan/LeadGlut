import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { NextConfig } from "next";
import { PHASE_DEVELOPMENT_SERVER } from "next/constants";
import { resolveCspHeaderConfig } from "./lib/csp";

function resolveBuildVersion() {
  const fromEnv =
    process.env.APP_VERSION ||
    process.env.NEXT_PUBLIC_APP_VERSION ||
    process.env.VERCEL_GIT_COMMIT_SHA ||
    process.env.GITHUB_SHA ||
    "";
  if (fromEnv.trim()) return fromEnv.trim().slice(0, 32);
  try {
    return execFileSync("git", ["rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim() || "0.1.0";
  } catch {
    try {
      const pkg = JSON.parse(readFileSync(resolve(process.cwd(), "package.json"), "utf8")) as { version?: string };
      return pkg.version || "0.1.0";
    } catch {
      return "0.1.0";
    }
  }
}

function isStagingEnvironment() {
  if (process.env.IS_STAGING === "1" || process.env.MONGODB_DB === "leadglut_staging") {
    return true;
  }
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || process.env.APP_BASE_URL || "";
  return /staging\./i.test(siteUrl);
}

export default function nextConfig(phase: string): NextConfig {
  const parentEnvPath = resolve(process.cwd(), "../.env");
  if (
    (!process.env.MONGODB_URI ||
      !process.env.WHATSAPP_SERVER_URL ||
      !process.env.WHATSAPP_SERVER_API_KEY) &&
    existsSync(parentEnvPath)
  ) {
    try {
      (process as { loadEnvFile?: (path: string) => void }).loadEnvFile?.(parentEnvPath);
    } catch {
      // Optional parent .env fallback for local `next dev` / `next start` runs.
    }
  }
  const appVersion = resolveBuildVersion();
  const staging = isStagingEnvironment();
  const csp = resolveCspHeaderConfig(process.env);
  const hstsMaxAge = Math.max(60, Number(process.env.HSTS_MAX_AGE || 300));

  return {
    // Isolate dev or atomic staging builds so `next build` never corrupts a running server's `.next` chunks
    // (`NoFallbackError` / `ChunkLoadError`).
    distDir:
      process.env.NEXT_BUILD_DIST_DIR?.trim() ||
      (phase === PHASE_DEVELOPMENT_SERVER ? ".next-dev" : ".next"),
    assetPrefix: process.env.CDN_URL?.trim().replace(/\/+$/, "") || undefined,
    reactStrictMode: true,
    compress: true,
    poweredByHeader: false,
    env: {
      APP_VERSION: appVersion,
      NEXT_PUBLIC_APP_VERSION: appVersion,
      NEXT_PUBLIC_IS_STAGING: staging ? "1" : "0",
    },
    outputFileTracingRoot: process.cwd(),
    outputFileTracingIncludes: {
      "/api/leads/discover": ["./node_modules/@sparticuz/chromium/bin/**"],
    },
    serverExternalPackages: ["firebase-admin", "@sparticuz/chromium", "puppeteer-core"],
    async rewrites() {
      return [
        {
          source: "/__/auth/:path*",
          destination: "https://leadglut.firebaseapp.com/__/auth/:path*",
        },
        {
          source: "/__/firebase/:path*",
          destination: "https://leadglut.firebaseapp.com/__/firebase/:path*",
        },
      ];
    },
    async headers() {
      return [
        {
          source: "/_next/static/:path*",
          headers: [
            {
              key: "Cache-Control",
              value: "public, max-age=31536000, immutable",
            },
          ],
        },
        {
          source: "/",
          headers: [
            {
              key: "Cache-Control",
              value: "public, max-age=0, must-revalidate",
            },
          ],
        },
        {
          source: "/(our-story|privacy|contact)",
          headers: [
            {
              key: "Cache-Control",
              value: "public, max-age=60, s-maxage=3600, stale-while-revalidate=86400",
            },
          ],
        },
        {
          source: "/(llms\\.txt|llms-full\\.txt|sitemap\\.xml)",
          headers: [
            {
              key: "Cache-Control",
              value: "public, max-age=300, s-maxage=3600, stale-while-revalidate=86400",
            },
          ],
        },
        {
          source: "/(login|reset-password)",
          headers: [
            {
              key: "Cache-Control",
              value: "private, no-store, max-age=0",
            },
            {
              key: "X-Robots-Tag",
              value: "noindex, nofollow, noarchive",
            },
          ],
        },
        {
          source: "/(team|audit|quote)/:path*",
          headers: [
            {
              key: "Cache-Control",
              value: "private, no-store, max-age=0",
            },
            {
              key: "X-Robots-Tag",
              value: "noindex, nofollow, noarchive",
            },
          ],
        },
        {
          source: "/api/:path*",
          headers: [
            {
              key: "Cache-Control",
              value: "private, no-store, max-age=0",
            },
          ],
        },
        {
          source: "/admin/:path*",
          headers: [
            {
              key: "Cache-Control",
              value: "private, no-store, max-age=0",
            },
            {
              key: "X-Robots-Tag",
              value: "noindex, nofollow, noarchive",
            },
          ],
        },
        {
          source: "/:path*",
          headers: [
            { key: "X-Content-Type-Options", value: "nosniff" },
            { key: "X-Frame-Options", value: "SAMEORIGIN" },
            { key: "Cross-Origin-Opener-Policy", value: "same-origin-allow-popups" },
            { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
            { key: csp.headerName, value: csp.headerValue },
            ...(csp.upgradeHeaderValue
              ? [{ key: "Content-Security-Policy", value: csp.upgradeHeaderValue }]
              : []),
            ...(process.env.NODE_ENV === "production"
              ? [{ key: "Strict-Transport-Security", value: `max-age=${hstsMaxAge}; includeSubDomains` }]
              : []),
            ...(staging
              ? [{ key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" }]
              : []),
          ],
        },
      ];
    },
  };
}
