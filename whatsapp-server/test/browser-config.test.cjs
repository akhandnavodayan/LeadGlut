"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const {
  describeWhatsAppInitError,
  isCorruptSessionError,
  resolveWhatsAppPuppeteerConfig,
  sanitizeSparticuzArgs,
} = require("../browser-config");

test("sanitizeSparticuzArgs strips conflicting quoted --headless flags and adds standard Linux args", () => {
  const args = sanitizeSparticuzArgs([
    "--no-pings",
    "--headless='shell'",
    "--headless=new",
    "--no-sandbox",
  ]);
  assert.equal(args.some((flag) => flag.startsWith("--headless")), false);
  assert.equal(args.includes("--no-pings"), true);
  assert.equal(args.includes("--no-sandbox"), true);
  assert.equal(args.includes("--disable-dev-shm-usage"), true);
});

test("resolveWhatsAppPuppeteerConfig prefers macOS system Chrome instead of Linux sparticuz ELF binary", async () => {
  const macChrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  const config = await resolveWhatsAppPuppeteerConfig({
    env: {},
    platform: "darwin",
    arch: "arm64",
    fileExists: (target) => target === macChrome,
    getPuppeteerExecutablePath: () => null,
    loadSparticuz: () => {
      throw new Error("should not call sparticuz when system Chrome exists on darwin");
    },
  });
  assert.equal(config.source, "system");
  assert.equal(config.executablePath, macChrome);
  assert.equal(config.headless, true);
  assert.equal(config.args.includes("--single-process"), false);
});

test("resolveWhatsAppPuppeteerConfig uses headless=shell and sanitized args for sparticuz on Linux x64", async () => {
  const config = await resolveWhatsAppPuppeteerConfig({
    env: {},
    platform: "linux",
    arch: "x64",
    systemPaths: ["/usr/bin/chromium"],
    fileExists: (target) => target === "/tmp/chromium",
    getPuppeteerExecutablePath: () => null,
    loadSparticuz: async () => ({
      args: ["--single-process", "--headless='shell'", "--no-zygote"],
      executablePath: async () => "/tmp/chromium",
    }),
  });
  assert.equal(config.source, "sparticuz-chromium");
  assert.equal(config.executablePath, "/tmp/chromium");
  assert.equal(config.headless, "shell");
  assert.equal(config.args.some((flag) => flag.startsWith("--headless")), false);
  assert.equal(config.args.includes("--disable-gpu"), true);
});

test("resolveWhatsAppPuppeteerConfig honors explicit PUPPETEER_EXECUTABLE_PATH first", async () => {
  const config = await resolveWhatsAppPuppeteerConfig({
    env: { PUPPETEER_EXECUTABLE_PATH: "/custom/chrome" },
    platform: "linux",
    arch: "x64",
    fileExists: (target) => target === "/custom/chrome",
    getPuppeteerExecutablePath: () => null,
  });
  assert.equal(config.source, "env");
  assert.equal(config.executablePath, "/custom/chrome");
  assert.equal(config.headless, true);
});

test("describeWhatsAppInitError maps ENOEXEC, shared libs, timeouts, and corrupt archives cleanly", () => {
  assert.match(
    describeWhatsAppInitError(Object.assign(new Error("spawn /tmp/chromium ENOEXEC"), { code: "ENOEXEC" })),
    /Chromium binary is missing or incompatible/i,
  );
  assert.match(
    describeWhatsAppInitError(new Error("error while loading shared libraries: libnss3.so")),
    /Linux Chromium libraries/i,
  );
  assert.equal(isCorruptSessionError(new Error("FILE_ENDED")), true);
  assert.match(
    describeWhatsAppInitError(new Error("FILE_ENDED")),
    /corrupted and reset/i,
  );
  assert.match(
    describeWhatsAppInitError(new Error("auth timeout")),
    /timed out while loading/i,
  );
});
