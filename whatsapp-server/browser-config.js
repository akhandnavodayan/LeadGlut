"use strict";

const fs = require("node:fs");
const path = require("node:path");

const SYSTEM_CHROME_PATHS = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/snap/bin/chromium",
];

const STANDARD_BROWSER_ARGS = [
  "--no-sandbox",
  "--disable-setuid-sandbox",
  "--disable-dev-shm-usage",
  "--disable-gpu",
  "--no-first-run",
  "--no-default-browser-check",
];

async function defaultLoadSparticuz() {
  const mod = await import("@sparticuz/chromium");
  return mod?.default || mod;
}

function defaultPuppeteerExecutablePath() {
  try {
    const puppeteer = require("puppeteer");
    const candidate = puppeteer.executablePath?.();
    return typeof candidate === "string" && candidate ? candidate : null;
  } catch {
    return null;
  }
}

function sanitizeSparticuzArgs(rawArgs = []) {
  const filtered = (Array.isArray(rawArgs) ? rawArgs : []).filter(
    (arg) => typeof arg === "string" && arg && !arg.startsWith("--headless"),
  );
  const combined = [...filtered, ...STANDARD_BROWSER_ARGS];
  return [...new Set(combined)];
}

async function resolveWhatsAppPuppeteerConfig(options = {}) {
  const env = options.env || process.env;
  const platform = options.platform || process.platform;
  const arch = options.arch || process.arch;
  const fileExists = options.fileExists || ((targetPath) => Boolean(targetPath) && fs.existsSync(targetPath));
  const systemPaths = options.systemPaths || SYSTEM_CHROME_PATHS;
  const getPuppeteerExecutablePath = options.getPuppeteerExecutablePath || defaultPuppeteerExecutablePath;
  const loadSparticuz = options.loadSparticuz || defaultLoadSparticuz;

  const envCandidates = [env.PUPPETEER_EXECUTABLE_PATH, env.CHROME_EXECUTABLE_PATH]
    .map((value) => (typeof value === "string" ? value.trim() : ""))
    .filter(Boolean);

  for (const candidate of envCandidates) {
    if (fileExists(candidate)) {
      return {
        source: "env",
        executablePath: candidate,
        headless: true,
        args: [...STANDARD_BROWSER_ARGS],
      };
    }
  }

  for (const candidate of systemPaths) {
    if (fileExists(candidate)) {
      return {
        source: "system",
        executablePath: candidate,
        headless: true,
        args: [...STANDARD_BROWSER_ARGS],
      };
    }
  }

  const puppeteerBinary = getPuppeteerExecutablePath();
  if (puppeteerBinary && fileExists(puppeteerBinary)) {
    return {
      source: "puppeteer",
      executablePath: puppeteerBinary,
      headless: true,
      args: [...STANDARD_BROWSER_ARGS],
    };
  }

  if (platform === "linux" && arch === "x64") {
    const chromium = await loadSparticuz();
    const executablePath = await chromium.executablePath();
    if (executablePath && fileExists(executablePath)) {
      return {
        source: "sparticuz-chromium",
        executablePath,
        headless: "shell",
        args: sanitizeSparticuzArgs(chromium.args),
      };
    }
  }

  throw new Error(
    `No compatible Chrome/Chromium browser was found for ${platform}/${arch}. Install Google Chrome or Chromium, or set PUPPETEER_EXECUTABLE_PATH.`,
  );
}

/** Remove stale Chromium lockfiles from session root and Default profile directory. */
function cleanStaleBrowserLocks(sessionDir, fsModule = fs) {
  if (!sessionDir || !fsModule.existsSync(sessionDir)) return;
  const targets = [sessionDir, path.join(sessionDir, "Default")];
  for (const baseDir of targets) {
    if (!fsModule.existsSync(baseDir)) continue;
    for (const lockName of ["SingletonLock", "SingletonCookie", "SingletonSocket", "DevToolsActivePort"]) {
      const target = path.join(baseDir, lockName);
      try {
        fsModule.rmSync(target, { force: true });
      } catch {
        // Ignore best-effort stale lock cleanup failures.
      }
    }
  }
}

function isCorruptSessionError(error) {
  const message = String(error?.message || error || "");
  return /End of central directory|FILE_ENDED|unzipper|corrupt|invalid signature|ENOENT.*\.zip/i.test(message);
}

function describeWhatsAppInitError(error) {
  const message = String(error?.message || error || "");
  const code = error?.code;
  if (/No compatible Chrome\/Chromium|ENOEXEC|cannot execute binary file/i.test(message) || code === "ENOEXEC") {
    return "WhatsApp browser could not start: Chromium binary is missing or incompatible. Verify Google Chrome/Chromium or PUPPETEER_EXECUTABLE_PATH.";
  }
  if (/error while loading shared libraries|libnss|libatk|libgbm|libasound/i.test(message)) {
    return "WhatsApp browser is missing required Linux Chromium libraries on the server.";
  }
  if (isCorruptSessionError(error)) {
    return "Saved WhatsApp session was corrupted and reset. Please try again to scan a fresh QR code.";
  }
  if (/auth timeout|ERR_CONNECTION|ERR_NAME_NOT_RESOLVED|Timed out|timeout/i.test(message)) {
    return "WhatsApp Web timed out while loading. Please try again.";
  }
  if (/MONGODB_URI|Mongo|topology|ECONNREFUSED/i.test(message)) {
    return "WhatsApp session database could not be reached. Please try again shortly.";
  }
  return "WhatsApp could not start. Check the service logs and try again.";
}

module.exports = {
  SYSTEM_CHROME_PATHS,
  STANDARD_BROWSER_ARGS,
  sanitizeSparticuzArgs,
  resolveWhatsAppPuppeteerConfig,
  cleanStaleBrowserLocks,
  isCorruptSessionError,
  describeWhatsAppInitError,
};
