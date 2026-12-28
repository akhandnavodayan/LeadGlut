import { existsSync } from "node:fs";
import { resolve } from "node:path";
import type { NextConfig } from "next";
import { PHASE_DEVELOPMENT_SERVER } from "next/constants";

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
  return {
    // Isolate dev artifacts so running `next build` never corrupts a running `next dev` manifest
    // (`react-server-dom-webpack` "Cannot read properties of undefined (reading 'id')").
    distDir: phase === PHASE_DEVELOPMENT_SERVER ? ".next-dev" : ".next",
    reactStrictMode: true,
    outputFileTracingRoot: process.cwd(),
    outputFileTracingIncludes: {
      "/api/leads/discover": ["./node_modules/@sparticuz/chromium/bin/**"],
    },
    serverExternalPackages: ["firebase-admin", "@sparticuz/chromium", "puppeteer-core"],
  };
}
