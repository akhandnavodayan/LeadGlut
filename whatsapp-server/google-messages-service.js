"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const puppeteer = require("puppeteer-core");
const {
  resolveWhatsAppPuppeteerConfig,
  cleanStaleBrowserLocks,
} = require("./browser-config");

const DAILY_GOOGLE_MESSAGES_LIMIT = 100;
const GOOGLE_MESSAGES_WEB_URL = "https://messages.google.com/web";
const GOOGLE_MESSAGES_AUTH_URL = "https://messages.google.com/web/authentication";

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function gmClientId(uid) {
  const hash = crypto.createHash("sha256").update(String(uid || "")).digest("hex").slice(0, 32);
  return `gm-${hash}`;
}

function gmSessionDir(authRoot, uid) {
  return path.join(authRoot, ".gm_auth", gmClientId(uid));
}

function normalizeSmsPhone(value) {
  const raw = String(value ?? "").replace(/[\s().-]/g, "").trim();
  if (!raw) return null;
  if (/^\+[1-9]\d{6,14}$/.test(raw)) return raw;
  const digits = raw.replace(/\D/g, "");
  if (/^[6-9]\d{9}$/.test(digits)) return `+91${digits}`;
  if (/^0[6-9]\d{9}$/.test(digits)) return `+91${digits.slice(1)}`;
  if (/^91[6-9]\d{9}$/.test(digits)) return `+${digits}`;
  if (/^[1-9]\d{9,14}$/.test(digits)) return `+${digits}`;
  return null;
}

function buildDesktopUserAgent(rawUa = "") {
  const cleaned = String(rawUa || "").trim();
  if (cleaned) {
    return cleaned.replace(/HeadlessChrome\/([^\s]+)/g, "Chrome/$1");
  }
  return "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
}

function classifyGoogleMessagesPageState(snapshot = {}) {
  const rawUrl = String(snapshot.url || "").trim();
  let pathname = rawUrl.split("?")[0].toLowerCase();
  try {
    if (rawUrl) pathname = new URL(rawUrl).pathname.toLowerCase();
  } catch {
    // Keep path-prefix fallback for relative URLs in tests.
  }
  const hasStartChat = Boolean(snapshot.hasStartChat);
  const hasConversationList = Boolean(snapshot.hasConversationList);
  const hasQrElement = Boolean(snapshot.hasQrElement);
  const hasSwitchToQr = Boolean(snapshot.hasSwitchToQr);
  const hasGoogleAuthScreen = Boolean(snapshot.hasGoogleAuthScreen);
  const hasWelcomeSignIn = Boolean(snapshot.hasWelcomeSignIn);

  if ((pathname.includes("/conversations") || hasStartChat || hasConversationList) && !hasQrElement) {
    return "ready";
  }
  if (hasQrElement) {
    return "qr";
  }
  if (hasSwitchToQr) {
    return "switch_to_qr";
  }
  if (hasGoogleAuthScreen) {
    return "google_auth";
  }
  if (hasWelcomeSignIn) {
    return "sign_in";
  }
  return "starting";
}

function gmSessionsCollection(mongoose) {
  return mongoose?.connection?.db?.collection("google_messages_sessions") || null;
}

function httpError(message, status = 400, retryable = false, code = null) {
  const error = new Error(message);
  error.status = status;
  error.retryable = retryable;
  if (code) error.code = code;
  return error;
}

function normalizeComposerText(value) {
  return String(value ?? "")
    .replace(/\u00a0/g, " ")
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function isComposerTextVerified(actualText, expectedText) {
  const actual = normalizeComposerText(actualText);
  const expected = normalizeComposerText(expectedText);
  if (!actual || !expected) return false;
  if (actual === expected || actual.includes(expected)) return true;
  const actualCompact = actual.replace(/\s+/g, "");
  const expectedCompact = expected.replace(/\s+/g, "");
  if (!actualCompact || !expectedCompact) return false;
  return (
    actualCompact === expectedCompact ||
    actualCompact.includes(expectedCompact)
  );
}

function isComposerCleared(afterText, _expectedText) {
  if (afterText === null || afterText === undefined) return false;
  return normalizeComposerText(afterText) === "";
}

function isSendButtonLabelValid(label) {
  const text = String(label || "").replace(/\s+/g, " ").trim().toLowerCase();
  if (!text) return false;
  if (
    text.includes("feedback") ||
    text.includes("resend") ||
    text.includes("send to +") ||
    text.includes("send file") ||
    text.includes("send photo") ||
    text.includes("send image") ||
    text.includes("send video") ||
    text.includes("send audio") ||
    text.includes("send voice") ||
    text.includes("voice message") ||
    text.includes("microphone") ||
    text.includes("send emoji") ||
    text.includes("send sticker") ||
    text.includes("schedule")
  ) {
    return false;
  }
  return text === "send" || text.startsWith("send ") || /\bsend\s+(sms|mms|rcs|message|text|encrypted|from|with)\b/.test(text);
}

async function dismissBlockingGmDialogs(page) {
  await page.evaluate(() => {
    const isVisible = (el) => {
      if (!el || !el.isConnected) return false;
      const style = window.getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) return false;
      const r = el.getBoundingClientRect();
      return r.width > 12 && r.height > 12;
    };
    const useHereButtons = Array.from(
      document.querySelectorAll("mws-butter-bar button, mw-butter-bar button, [role='banner'] button, button"),
    ).filter((btn) => isVisible(btn) && !btn.disabled && /^use here$/i.test((btn.textContent || "").replace(/\s+/g, " ").trim()));
    for (const btn of useHereButtons) {
      btn.click();
    }
    const dialogs = Array.from(
      document.querySelectorAll('.cdk-overlay-container [aria-modal="true"], [role="dialog"], [role="alertdialog"], mws-dialog, mw-dialog'),
    ).filter(isVisible);
    for (const dialog of dialogs) {
      const txt = (dialog.textContent || "").replace(/\s+/g, " ").trim().toLowerCase();
      const buttons = Array.from(dialog.querySelectorAll("button, [role='button']")).filter(
        (btn) => isVisible(btn) && !btn.disabled,
      );
      if (txt.includes("another") || txt.includes("other window") || txt.includes("other tab") || txt.includes("use here")) {
        const useHere =
          dialog.querySelector("[data-e2e-action-button-confirm]") ||
          buttons.find((b) => /\buse here\b/i.test(b.textContent || ""));
        if (useHere) {
          useHere.click();
          continue;
        }
      }
      if (txt.includes("notification")) {
        const later = buttons.find((b) => /\b(no thanks|not now|dismiss|later|cancel)\b/i.test(b.textContent || ""));
        if (later) {
          later.click();
          continue;
        }
      }
      if (txt.includes("rcs") || txt.includes("remember this") || txt.includes("feature")) {
        const ack =
          dialog.querySelector("[data-e2e-action-button-confirm]") ||
          buttons.find((b) => /\b(got it|ok|agree|continue|yes|dismiss)\b/i.test(b.textContent || ""));
        if (ack) {
          ack.click();
        }
      }
    }
  }).catch(() => undefined);
}

async function createGoogleMessagesBrowser(authRoot, uid) {
  const sessionDir = gmSessionDir(authRoot, uid);
  fs.mkdirSync(sessionDir, { recursive: true });
  cleanStaleBrowserLocks(sessionDir);
  const browserConfig = await resolveWhatsAppPuppeteerConfig();
  const browser = await puppeteer.launch({
    executablePath: browserConfig.executablePath,
    headless: browserConfig.headless,
    userDataDir: sessionDir,
    args: [
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--disable-dev-shm-usage",
      "--disable-gpu",
      "--disable-blink-features=AutomationControlled",
    ],
  });
  const pages = await browser.pages();
  const page = pages[0] || (await browser.newPage());
  await page.evaluateOnNewDocument(() => {
    Object.defineProperty(navigator, "webdriver", { get: () => undefined });
  });
  const rawUa = await browser.userAgent().catch(() => "");
  await page.setUserAgent(buildDesktopUserAgent(rawUa));
  await page.setExtraHTTPHeaders({ "Accept-Language": "en-US,en;q=0.9" });
  await page.setViewport({ width: 1280, height: 840 });
  page.setDefaultTimeout(20_000);
  return { browser, page };
}

async function readPageSnapshotAndQr(page) {
  const state = await page.evaluate(() => {
    const isVisible = (el) => {
      if (!el || !el.isConnected) return false;
      const style = window.getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };

    const url = window.location.href || "";
    const urlLower = url.toLowerCase();
    const startChatEl =
      document.querySelector('a[href*="/web/conversations/new"], [data-e2e-start-chat-button]') ||
      Array.from(document.querySelectorAll("button, a, [role='button']")).find(
        (el) => isVisible(el) && /\bstart chat\b/i.test((el.textContent || "").trim()),
      );
    const convListEl = document.querySelector("mws-conversations-list, mws-conversation-list-item, mw-conversation-list");

    const switchBtn = Array.from(document.querySelectorAll("button, a, [role='button']")).find((el) => {
      if (!isVisible(el)) return false;
      const label = (el.textContent || "").replace(/\s+/g, " ").trim().toLowerCase();
      return (
        label.includes("pair with qr") ||
        label.includes("switch to qr") ||
        label.includes("qr code pairing")
      );
    });
    if (switchBtn) {
      switchBtn.setAttribute("data-leadglut-gm-switch-qr", "1");
    }

    const welcomeSignInBtn =
      document.querySelector("[data-e2e-welcome-page-sign-in-button]") ||
      (urlLower.includes("/web/welcome")
        ? Array.from(document.querySelectorAll("button, a[role='button']")).find(
            (el) => isVisible(el) && /^sign in$/i.test((el.textContent || "").replace(/\s+/g, " ").trim()),
          )
        : null);
    if (welcomeSignInBtn && isVisible(welcomeSignInBtn)) {
      welcomeSignInBtn.setAttribute("data-leadglut-gm-signin", "1");
    }

    // Ensure "Remember this computer" stays enabled so session persists reliably
    const rememberToggle = document.querySelector(
      'mat-slide-toggle button, mat-slide-toggle input[type="checkbox"], [aria-label*="Remember this" i], input[type="checkbox"]',
    );
    let needsRememberClick = false;
    if (rememberToggle && isVisible(rememberToggle)) {
      const checkedAttr = rememberToggle.getAttribute("aria-checked");
      const isChecked =
        checkedAttr === "true" ||
        Boolean(rememberToggle.checked) ||
        Boolean(rememberToggle.closest("mat-slide-toggle.mat-mdc-slide-toggle-checked, mat-slide-toggle.mat-checked"));
      if (!isChecked) {
        rememberToggle.setAttribute("data-leadglut-gm-remember", "1");
        needsRememberClick = true;
      }
    }

    const qrRoot =
      document.querySelector("mw-qr-code canvas, mw-qr-code img, [data-e2e-qr-code] canvas, [data-e2e-qr-code] img, [data-e2e-qr-code]") ||
      document.querySelector('img[alt*="QR" i], img[src^="data:image/png"], img[src^="data:image/svg"], canvas[aria-label*="QR" i]');

    let qrDirectDataUrl = null;
    if (qrRoot && isVisible(qrRoot)) {
      qrRoot.setAttribute("data-leadglut-gm-qr", "1");
      if (qrRoot.tagName === "CANVAS") {
        try {
          qrDirectDataUrl = qrRoot.toDataURL("image/png");
        } catch {
          qrDirectDataUrl = null;
        }
      } else if (qrRoot.tagName === "IMG" && qrRoot.src?.startsWith("data:image")) {
        qrDirectDataUrl = qrRoot.src;
      }
    }

    const visibleInputs = Array.from(document.querySelectorAll("input")).filter(
      (el) => el.type !== "hidden" && isVisible(el) && !el.disabled,
    );
    const emailInput = visibleInputs.find(
      (el) => el.id === "identifierId" || el.type === "email" || el.name === "identifier",
    );
    const passwordInput = visibleInputs.find(
      (el) => el.type === "password" || el.name === "Passwd" || el.name === "password",
    );
    const codeInput = visibleInputs.find((el) => {
      const hint = `${el.name || ""} ${el.id || ""} ${el.getAttribute("aria-label") || ""} ${el.autocomplete || ""}`.toLowerCase();
      return (
        el !== emailInput &&
        el !== passwordInput &&
        (hint.includes("pin") || hint.includes("code") || hint.includes("otp") || el.inputMode === "numeric" || el.type === "tel")
      );
    });

    const bodyText = (document.body?.innerText || "").replace(/\s+/g, " ").trim();
    const bodyLower = bodyText.toLowerCase();
    const isGoogleAuthUrl =
      urlLower.includes("accounts.google.com") ||
      urlLower.includes("/web/pair") ||
      urlLower.includes("/web/onboarding") ||
      urlLower.includes("/web/messagessetup");

    let authError = "";
    const errCandidates = document.querySelectorAll(
      '[aria-live="assertive"], .o6cuMc, [jsname="B34EJ"], [data-is-error="true"], .Ekjuhf',
    );
    for (const el of errCandidates) {
      if (!isVisible(el)) continue;
      const t = (el.textContent || "").replace(/\s+/g, " ").trim();
      if (t.length > 3 && t.length < 220) {
        authError = t;
        break;
      }
    }

    let authStep = null;
    if (isGoogleAuthUrl || emailInput || passwordInput || codeInput) {
      if (
        bodyLower.includes("this browser or app may not be secure") ||
        bodyLower.includes("couldn’t sign you in") ||
        bodyLower.includes("couldn't sign you in")
      ) {
        authStep = "blocked";
      } else if (emailInput || urlLower.includes("/signin/identifier")) {
        authStep = "email";
      } else if (passwordInput || urlLower.includes("/signin/challenge/pwd")) {
        authStep = "password";
      } else if (
        urlLower.includes("/web/pair") ||
        bodyLower.includes("emoji") ||
        bodyLower.includes("match the") ||
        bodyLower.includes("tap the matching")
      ) {
        authStep = "emoji";
      } else if (
        codeInput ||
        (urlLower.includes("accounts.google.com") && urlLower.includes("/challenge")) ||
        bodyLower.includes("2-step") ||
        bodyLower.includes("verify it") ||
        bodyLower.includes("tap yes") ||
        bodyLower.includes("check your") ||
        bodyLower.includes("notification")
      ) {
        authStep = "challenge";
      }
    }

    const heading = (document.querySelector("h1, h2, [role='heading']")?.textContent || "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 120);
    const promptContainer = document.querySelector(
      '[role="main"], mw-pair-page-container, main, form',
    );
    if (promptContainer && isVisible(promptContainer)) {
      promptContainer.setAttribute("data-leadglut-gm-prompt", "1");
    }

    const deviceLabelEl = document.querySelector("[data-e2e-account-name], mw-main-nav [aria-label]");
    const rawDeviceLabel = (deviceLabelEl?.getAttribute("aria-label") || deviceLabelEl?.textContent || "").trim().slice(0, 80);
    const ignoredUiLabels = /^(dismiss|dismiss banner|menu|navigation|main menu|close|back|search|settings|start chat|help|feedback)$/i;
    const phoneLabel = rawDeviceLabel && !ignoredUiLabels.test(rawDeviceLabel) ? rawDeviceLabel : null;

    return {
      url,
      hasStartChat: Boolean(startChatEl),
      hasConversationList: Boolean(convListEl),
      hasSwitchToQr: Boolean(switchBtn),
      hasWelcomeSignIn: Boolean(welcomeSignInBtn && isVisible(welcomeSignInBtn)),
      hasGoogleAuthScreen: Boolean(authStep),
      authStep,
      authError: authError || null,
      authPromptText: heading || bodyText.slice(0, 200),
      hasCodeInput: Boolean(codeInput),
      needsRememberClick,
      hasQrElement: Boolean(qrRoot && isVisible(qrRoot)),
      qrDirectDataUrl,
      phoneLabel,
    };
  }).catch(() => null);

  if (!state) return { classified: "starting", qrDataUrl: null, phoneLabel: null };

  if (state.needsRememberClick) {
    await page.evaluate(() => {
      document.querySelector('[data-leadglut-gm-remember="1"]')?.click();
    }).catch(() => undefined);
  }

  let qrDataUrl = state.qrDirectDataUrl || null;
  if (state.hasQrElement && !qrDataUrl) {
    const qrHandle = await page.$('[data-leadglut-gm-qr="1"]').catch(() => null);
    if (qrHandle) {
      const base64 = await qrHandle.screenshot({ encoding: "base64" }).catch(() => null);
      if (base64) {
        qrDataUrl = `data:image/png;base64,${base64}`;
      }
    }
  } else if (!qrDataUrl && (state.authStep === "emoji" || state.authStep === "challenge")) {
    const promptHandle = await page.$('[data-leadglut-gm-prompt="1"]').catch(() => null);
    const base64 = promptHandle
      ? await promptHandle.screenshot({ encoding: "base64" }).catch(() => null)
      : await page.screenshot({ encoding: "base64", clip: { x: 240, y: 80, width: 800, height: 600 } }).catch(() => null);
    if (base64) {
      qrDataUrl = `data:image/png;base64,${base64}`;
    }
  }

  return {
    classified: classifyGoogleMessagesPageState(state),
    qrDataUrl,
    phoneLabel: state.phoneLabel || null,
    hasSwitchToQr: state.hasSwitchToQr,
    authStep: state.authStep || null,
    authError: state.authError || null,
    authPromptText: state.authPromptText || null,
    hasCodeInput: Boolean(state.hasCodeInput),
  };
}

class GoogleMessagesManager {
  constructor({ authRoot, mongoose }) {
    this.authRoot = authRoot;
    this.mongoose = mongoose;
    this.clients = new Map();
    this.userLocks = new Map();
    this.pollTimers = new Map();
  }

  async withUserLock(uid, task) {
    const prev = this.userLocks.get(uid) || Promise.resolve();
    let release;
    const next = new Promise((resolve) => {
      release = resolve;
    });
    this.userLocks.set(uid, next);
    await prev.catch(() => undefined);
    try {
      return await task();
    } finally {
      release();
      if (this.userLocks.get(uid) === next) {
        this.userLocks.delete(uid);
      }
    }
  }

  async getSessionLinkDoc(uid) {
    const col = gmSessionsCollection(this.mongoose);
    if (!col) return null;
    return col.findOne({ _id: uid }).catch(() => null);
  }

  async saveSessionLink(uid, fields = {}) {
    const col = gmSessionsCollection(this.mongoose);
    if (!col) return;
    const now = new Date();
    await col.updateOne(
      { _id: uid },
      {
        $set: {
          uid,
          clientId: gmClientId(uid),
          linked: true,
          needsReauth: false,
          phoneLabel: fields.phoneLabel || null,
          lastConnectedAt: now,
          updatedAt: now,
        },
        $setOnInsert: { linkedAt: now },
      },
      { upsert: true },
    ).catch((err) => {
      console.warn("Google Messages session save warning:", err?.message || err);
    });
  }

  async markSessionUnlinked(uid, fields = {}) {
    const runtime = this.clients.get(uid);
    if (runtime) runtime.savedLinked = false;
    const col = gmSessionsCollection(this.mongoose);
    if (!col) return;
    await col.updateOne(
      { _id: uid },
      {
        $set: {
          linked: false,
          updatedAt: new Date(),
          ...fields,
        },
      },
    ).catch(() => undefined);
  }

  clearRuntimePoll(uid) {
    const timer = this.pollTimers.get(uid);
    if (timer) {
      clearInterval(timer);
      this.pollTimers.delete(uid);
    }
  }

  async destroyRuntime(uid) {
    this.clearRuntimePoll(uid);
    const runtime = this.clients.get(uid);
    if (!runtime) return;
    this.clients.delete(uid);
    if (runtime.browser) {
      await runtime.browser.close().catch(() => undefined);
    }
  }

  async startOrRestoreClient(uid, { qrRequested = false, retry = false } = {}) {
    if (retry) {
      await this.destroyRuntime(uid);
    }
    const existing = this.clients.get(uid);
    if (existing) {
      if (qrRequested) existing.qrRequested = true;
      if (existing.state !== "disconnected") {
        return existing;
      }
      await this.destroyRuntime(uid);
    }

    const runtime = {
      uid,
      state: "starting",
      qrRequested,
      qrDataUrl: null,
      authStep: null,
      authPrompt: null,
      hasCodeInput: false,
      signInClicked: false,
      startedAt: Date.now(),
      phoneLabel: null,
      error: null,
      browser: null,
      page: null,
      refreshState: null,
      refreshing: false,
      savedLinked: false,
      manualUnlink: false,
      lastAttemptAt: Date.now(),
    };
    this.clients.set(uid, runtime);

    runtime.initPromise = (async () => {
      try {
        const { browser, page } = await createGoogleMessagesBrowser(this.authRoot, uid);
        if (this.clients.get(uid) !== runtime || runtime.manualUnlink) {
          await browser.close().catch(() => undefined);
          return runtime;
        }
        runtime.browser = browser;
        runtime.page = page;

        browser.on("disconnected", () => {
          this.clearRuntimePoll(uid);
          if (this.clients.get(uid) === runtime) {
            runtime.state = "disconnected";
            runtime.browser = null;
            runtime.page = null;
            if (!runtime.manualUnlink) {
              runtime.error = "Google Messages session closed unexpectedly. Reconnecting cleanly.";
            }
          }
        });

        await page.goto(GOOGLE_MESSAGES_WEB_URL, { waitUntil: "domcontentloaded", timeout: 35_000 });
        await delay(1400);

        const refreshState = async () => {
          if (
            runtime.refreshing ||
            this.clients.get(uid) !== runtime ||
            runtime.manualUnlink ||
            !runtime.page ||
            runtime.page.isClosed()
          ) {
            if (this.clients.get(uid) !== runtime || !runtime.page || runtime.page.isClosed()) {
              this.clearRuntimePoll(uid);
            }
            return;
          }
          runtime.refreshing = true;
          try {
            let inspected = await readPageSnapshotAndQr(runtime.page);
            if (inspected.classified === "switch_to_qr") {
              await runtime.page.evaluate(() => {
                document.querySelector('[data-leadglut-gm-switch-qr="1"]')?.click();
              }).catch(() => undefined);
              await delay(900);
              inspected = await readPageSnapshotAndQr(runtime.page);
            }

            if (inspected.classified === "sign_in" && runtime.qrRequested && !runtime.signInClicked) {
              runtime.signInClicked = true;
              await runtime.page.evaluate(() => {
                document.querySelector('[data-leadglut-gm-signin="1"]')?.click();
              }).catch(() => undefined);
              await runtime.page.waitForSelector('input#identifierId, mw-qr-code canvas, mw-qr-code img', { timeout: 6500 }).catch(() => undefined);
              inspected = await readPageSnapshotAndQr(runtime.page);
            }

            if (inspected.classified === "ready") {
              await dismissBlockingGmDialogs(runtime.page);
              const wasReady = runtime.state === "ready";
              runtime.state = "ready";
              runtime.qrDataUrl = null;
              runtime.authStep = null;
              runtime.authPrompt = null;
              runtime.hasCodeInput = false;
              runtime.error = null;
              if (inspected.phoneLabel) runtime.phoneLabel = inspected.phoneLabel;
              if (!wasReady || !runtime.savedLinked) {
                runtime.savedLinked = true;
                await this.saveSessionLink(uid, { phoneLabel: runtime.phoneLabel });
              }
              return;
            }

            if (inspected.classified === "qr" && inspected.qrDataUrl) {
              runtime.state = "qr";
              runtime.qrDataUrl = inspected.qrDataUrl;
              runtime.authStep = null;
              runtime.authPrompt = null;
              runtime.hasCodeInput = false;
              runtime.error = null;
              return;
            }

            if (inspected.classified === "google_auth") {
              runtime.state = "google_auth";
              runtime.authStep = inspected.authStep || "challenge";
              runtime.authPrompt = inspected.authPromptText || null;
              runtime.hasCodeInput = Boolean(inspected.hasCodeInput);
              runtime.qrDataUrl = inspected.qrDataUrl || null;
              runtime.error = inspected.authError || (inspected.authStep === "blocked"
                ? "Google blocked automated sign-in on this browser. Try again or use Fast2SMS / MSG91 / Custom Webhook in SMS settings."
                : null);
              return;
            }

            if (inspected.classified === "sign_in") {
              runtime.state = "google_auth";
              runtime.authStep = "email";
              runtime.authPrompt = "Click Sign in to link your Google Messages account.";
              runtime.hasCodeInput = false;
              runtime.error = null;
              return;
            }

            if (runtime.state !== "ready") {
              runtime.state = "starting";
              if (Date.now() - runtime.startedAt > 35_000) {
                runtime.error = "Google Messages Web is taking longer than expected. Click Try again to reload the pairing session.";
              }
            }
          } finally {
            runtime.refreshing = false;
          }
        };

        runtime.refreshState = refreshState;
        await refreshState();
        const interval = setInterval(() => {
          void refreshState().catch(() => undefined);
        }, 2500);
        interval.unref?.();
        this.pollTimers.set(uid, interval);
        return runtime;
      } catch (error) {
        runtime.state = "disconnected";
        runtime.error = error instanceof Error ? error.message : "Google Messages Web could not start.";
        return runtime;
      }
    })();

    return runtime;
  }

  async submitGoogleAuthStep(uid, { email = "", password = "", code = "", reset = false } = {}) {
    return this.withUserLock(uid, async () => {
      if (reset || !this.clients.get(uid) || this.clients.get(uid).state === "disconnected") {
        const started = await this.startOrRestoreClient(uid, { qrRequested: true, retry: Boolean(reset) });
        if (started.initPromise) {
          await Promise.race([started.initPromise, delay(18_000)]);
        }
        return this.clients.get(uid) || started;
      }

      const runtime = this.clients.get(uid);
      if (runtime.initPromise) {
        await Promise.race([runtime.initPromise, delay(18_000)]);
      }
      const page = runtime.page;
      if (!page || page.isClosed()) {
        throw httpError("Google Messages session expired. Click Try again.", 409, true);
      }

      const cleanEmail = String(email || "").trim();
      const rawPassword = String(password || "");
      const cleanCode = String(code || "").trim();

      if (cleanEmail) {
        const emailHandle = await page.$('input#identifierId, input[type="email"], input[name="identifier"]').catch(() => null);
        if (emailHandle) {
          await emailHandle.click({ clickCount: 3 }).catch(() => undefined);
          await emailHandle.type(cleanEmail, { delay: 25 });
          await page.evaluate(() => {
            const btn = document.querySelector('#identifierNext button, button[type="submit"]');
            if (btn) btn.click();
          }).catch(() => undefined);
          await page.keyboard.press("Enter").catch(() => undefined);
          await delay(3500);
        }
      } else if (rawPassword) {
        const passHandle = await page.$('input[name="Passwd"], input[type="password"]:not([name="hiddenPassword"])').catch(() => null);
        if (passHandle) {
          await passHandle.click({ clickCount: 3 }).catch(() => undefined);
          await passHandle.type(rawPassword, { delay: 25 });
          await page.evaluate(() => {
            const btn = document.querySelector('#passwordNext button, button[type="submit"]');
            if (btn) btn.click();
          }).catch(() => undefined);
          await page.keyboard.press("Enter").catch(() => undefined);
          await delay(4500);
        }
      } else if (cleanCode) {
        const codeHandle = await page.$(
          'input[name="pin"], input[name="idvPin"], input[name="totpPin"], input[id="idvPin"], input[id="totpPin"], input[autocomplete="one-time-code"], input[inputmode="numeric"], input[type="tel"]',
        ).catch(() => null);
        if (codeHandle) {
          await codeHandle.click({ clickCount: 3 }).catch(() => undefined);
          await codeHandle.type(cleanCode, { delay: 25 });
          await page.evaluate(() => {
            const buttons = Array.from(document.querySelectorAll("button, [role='button']"));
            const btn = buttons.find((b) => /\b(next|verify|continue|confirm)\b/i.test(b.textContent || "")) || document.querySelector('button[type="submit"]');
            if (btn) btn.click();
          }).catch(() => undefined);
          await page.keyboard.press("Enter").catch(() => undefined);
          await delay(4000);
        }
      }

      if (typeof runtime.refreshState === "function") {
        await runtime.refreshState();
      }
      return this.clients.get(uid) || runtime;
    });
  }

  async waitUntilReady(uid, timeoutMs = 25_000) {
    const runtime = await this.startOrRestoreClient(uid, { qrRequested: false });
    if (runtime.initPromise) {
      await runtime.initPromise;
    }
    const deadline = Date.now() + timeoutMs;
    let firstUnreadyAt = null;
    while (Date.now() < deadline) {
      const current = this.clients.get(uid);
      if (!current) break;
      if (current.state === "ready" && current.page && !current.page.isClosed()) {
        return current;
      }
      if (current.state === "qr" || current.state === "google_auth" || current.state === "sign_in") {
        // Give Google Messages Web a brief hydration window after PM2 restarts before marking unlinked.
        if (!firstUnreadyAt) firstUnreadyAt = Date.now();
        if (Date.now() - firstUnreadyAt >= 6_500) {
          await this.markSessionUnlinked(uid, { needsReauth: true });
          throw httpError(
            "Google Messages Web needs to be re-linked in Settings → Integrations.",
            409,
            false,
            "GOOGLE_MESSAGES_NOT_CONNECTED",
          );
        }
        if (typeof current.refreshState === "function") {
          await current.refreshState().catch(() => undefined);
        }
      } else {
        firstUnreadyAt = null;
      }
      if (current.state === "disconnected") {
        throw httpError(current.error || "Google Messages session is disconnected.", 503, true);
      }
      await delay(800);
    }
    throw httpError("Google Messages Web did not finish loading in time. Retrying.", 503, true);
  }

  async sendSms({ uid, to, text, onDeliveryAttempted }) {
    const normalizedTo = normalizeSmsPhone(to);
    if (!normalizedTo) {
      throw httpError("Invalid phone number for Google Messages SMS.", 400, false);
    }
    const cleanText = String(text || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim();
    if (cleanText.length < 2) {
      throw httpError("SMS message text cannot be empty.", 400, false);
    }

    return this.withUserLock(uid, async () => {
      const runtime = await this.waitUntilReady(uid, 28_000);
      const linkDoc = await this.getSessionLinkDoc(uid);
      if ((!linkDoc || linkDoc.linked !== true) && runtime.state !== "ready") {
        throw httpError(
          "Link your Google Messages app (QR code) in Settings → Integrations first.",
          409,
          false,
          "GOOGLE_MESSAGES_NOT_CONNECTED",
        );
      }
      if (!linkDoc?.linked && runtime.state === "ready") {
        runtime.savedLinked = true;
        await this.saveSessionLink(uid, { phoneLabel: runtime.phoneLabel });
      }

      const page = runtime.page;

      const clickStartChatIfVisible = async () =>
        page.evaluate(() => {
          const isVisible = (el) => {
            if (!el || !el.isConnected) return false;
            const style = window.getComputedStyle(el);
            if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) return false;
            const r = el.getBoundingClientRect();
            return r.width > 12 && r.height > 12;
          };
          const queryAllDeep = (selector) => {
            const out = [];
            const visit = (root) => {
              if (!root || !root.querySelectorAll) return;
              for (const el of root.querySelectorAll(selector)) out.push(el);
              for (const node of root.querySelectorAll("*")) {
                if (node.shadowRoot) visit(node.shadowRoot);
              }
            };
            visit(document);
            return out;
          };
          const direct = queryAllDeep('a[href*="/web/conversations/new"], [data-e2e-start-chat-button]').find(isVisible);
          if (direct) {
            direct.click();
            return true;
          }
          const byText = queryAllDeep("button, a, [role='button']").find(
            (el) => isVisible(el) && /\bstart chat\b/i.test((el.textContent || "").trim()),
          );
          if (byText) {
            byText.click();
            return true;
          }
          return false;
        }).catch(() => false);

      const markVisibleRecipientInput = async () =>
        page.evaluate(() => {
          const isVisible = (el) => {
            if (!el || !el.isConnected) return false;
            const style = window.getComputedStyle(el);
            if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) return false;
            const r = el.getBoundingClientRect();
            return r.width >= 30 && r.height >= 12;
          };
          const queryAllDeep = (selector) => {
            const out = [];
            const visit = (root) => {
              if (!root || !root.querySelectorAll) return;
              for (const el of root.querySelectorAll(selector)) out.push(el);
              for (const node of root.querySelectorAll("*")) {
                if (node.shadowRoot) visit(node.shadowRoot);
              }
            };
            visit(document);
            return out;
          };
          for (const prev of queryAllDeep("[data-leadglut-gm-recipient]")) {
            prev.removeAttribute("data-leadglut-gm-recipient");
          }
          const inSidebarNav = (el) =>
            Boolean(el.closest?.('nav, [role="navigation"], mw-conversations-list, mws-conversations-list'));
          const isEditableRecipient = (el) => {
            if (!isVisible(el) || el.disabled || el.readOnly) return false;
            if (el.getAttribute("aria-disabled") === "true") return false;
            const type = (el.getAttribute("type") || "").toLowerCase();
            if (["checkbox", "radio", "hidden", "file", "submit", "button"].includes(type)) return false;
            return !inSidebarNav(el);
          };

          const selectors = [
            'input[aria-label*="Type a name" i]',
            'input[placeholder*="Type a name" i]',
            'input[placeholder*="phone number" i]',
            'input[aria-label*="phone number" i]',
            'input[placeholder*="recipient" i]',
            'input[aria-label*="recipient" i]',
            "mw-contact-selector input",
            "mws-contact-selector input",
            "mw-contact-chips-input input",
            "mws-contact-chips-input input",
            "mw-new-conversation input",
            "mws-new-conversation input",
          ];
          for (const sel of selectors) {
            const match = queryAllDeep(sel).find(isEditableRecipient);
            if (match) {
              match.setAttribute("data-leadglut-gm-recipient", "1");
              const r = match.getBoundingClientRect();
              return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
            }
          }

          if (window.location.href.toLowerCase().includes("/conversations/new")) {
            const mainInputs = queryAllDeep('[role="main"] input, main input, input[role="combobox"]');
            const fallback = mainInputs.find((el) => {
              if (!isEditableRecipient(el)) return false;
              const hint = `${el.getAttribute("placeholder") || ""} ${el.getAttribute("aria-label") || ""}`.toLowerCase();
              return !hint.includes("search messages") && !hint.includes("search conversations");
            });
            if (fallback) {
              fallback.setAttribute("data-leadglut-gm-recipient", "1");
              const r = fallback.getBoundingClientRect();
              return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
            }
          }
          return null;
        }).catch(() => null);

      const alreadyOnGmWeb = (() => {
        try {
          const u = new URL(page.url());
          return u.hostname === "messages.google.com" && u.pathname.startsWith("/web");
        } catch {
          return false;
        }
      })();

      let recipientCoords = null;
      if (alreadyOnGmWeb) {
        await dismissBlockingGmDialogs(page);
        recipientCoords = await markVisibleRecipientInput();
        if (!recipientCoords) {
          const spaClicked = await clickStartChatIfVisible();
          if (spaClicked) {
            const spaDeadline = Date.now() + 1_800;
            while (Date.now() < spaDeadline) {
              await delay(100);
              recipientCoords = await markVisibleRecipientInput();
              if (recipientCoords) break;
            }
          }
        }
      }

      if (!recipientCoords) {
        await page.goto(`${GOOGLE_MESSAGES_WEB_URL}/conversations/new`, {
          waitUntil: "domcontentloaded",
          timeout: 25_000,
        }).catch(() => undefined);

        let authState = { classified: "starting" };
        const navSettleDeadline = Date.now() + 6_000;
        while (Date.now() < navSettleDeadline) {
          await dismissBlockingGmDialogs(page);
          authState = await readPageSnapshotAndQr(page);
          if (authState.classified === "ready") break;
          await delay(200);
        }
        if (
          authState.classified === "qr" ||
          authState.classified === "switch_to_qr" ||
          authState.classified === "google_auth" ||
          authState.classified === "sign_in"
        ) {
          runtime.state = authState.classified;
          await this.markSessionUnlinked(uid, { needsReauth: true });
          throw httpError(
            "Google Messages phone pairing expired. Re-link in Settings → Integrations.",
            409,
            false,
            "GOOGLE_MESSAGES_NOT_CONNECTED",
          );
        }
      }

      if (!recipientCoords) {
        recipientCoords = await markVisibleRecipientInput();
      }
      if (!recipientCoords) {
        const recDeadline = Date.now() + 12_000;
        let lastStartChatAttempt = 0;
        while (Date.now() < recDeadline) {
          await dismissBlockingGmDialogs(page);
          recipientCoords = await markVisibleRecipientInput();
          if (recipientCoords) break;
          if (Date.now() - lastStartChatAttempt >= 1_400) {
            lastStartChatAttempt = Date.now();
            await clickStartChatIfVisible();
          }
          await delay(180);
        }
      }

      const recipientInput = recipientCoords
        ? await page.$('[data-leadglut-gm-recipient="1"]').catch(() => null)
        : null;
      if (!recipientCoords) {
        const snap = await readPageSnapshotAndQr(page);
        if (snap.classified === "qr" || snap.classified === "google_auth" || snap.classified === "sign_in") {
          await this.markSessionUnlinked(uid, { needsReauth: true });
          throw httpError(
            "Google Messages phone pairing expired. Re-link in Settings → Integrations.",
            409,
            false,
            "GOOGLE_MESSAGES_NOT_CONNECTED",
          );
        }
        const pathOnly = (() => {
          try { return new URL(page.url()).pathname; } catch { return "unknown"; }
        })();
        throw httpError(`Could not open new SMS recipient input on Google Messages (${pathOnly}). Retrying.`, 503, true);
      }

      await page.mouse.click(recipientCoords.x, recipientCoords.y).catch(() => undefined);
      if (recipientInput) {
        await recipientInput.click({ clickCount: 3 }).catch(() => undefined);
      }
      await page.evaluate(() => {
        const walkFind = (root, selector) => {
          if (!root || !root.querySelectorAll) return null;
          const direct = root.querySelector(selector);
          if (direct) return direct;
          for (const node of root.querySelectorAll("*")) {
            if (node.shadowRoot) {
              const found = walkFind(node.shadowRoot, selector);
              if (found) return found;
            }
          }
          return null;
        };
        const el = walkFind(document, '[data-leadglut-gm-recipient="1"]');
        if (el) {
          el.scrollIntoView?.({ block: "center", inline: "center" });
          el.focus?.();
          el.value = "";
          el.dispatchEvent(new Event("input", { bubbles: true }));
        }
      }).catch(() => undefined);
      if (recipientInput) {
        await recipientInput.type(normalizedTo, { delay: 6 });
      } else {
        await page.keyboard.type(normalizedTo, { delay: 6 });
      }

      const optionDeadline = Date.now() + 7_000;
      let clickedRecipientOption = false;
      while (Date.now() < optionDeadline) {
        const optionCoords = await page.evaluate((phone) => {
          const isVisible = (el) => {
            if (!el || !el.isConnected) return false;
            const style = window.getComputedStyle(el);
            if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) return false;
            const r = el.getBoundingClientRect();
            return r.width > 10 && r.height > 10;
          };
          const queryAllDeep = (selector) => {
            const out = [];
            const visit = (root) => {
              if (!root || !root.querySelectorAll) return;
              for (const el of root.querySelectorAll(selector)) out.push(el);
              for (const node of root.querySelectorAll("*")) {
                if (node.shadowRoot) visit(node.shadowRoot);
              }
            };
            visit(document);
            return out;
          };
          const cleanDigits = phone.replace(/\D/g, "").slice(-10);
          for (const prev of queryAllDeep("[data-leadglut-gm-contact-option]")) {
            prev.removeAttribute("data-leadglut-gm-contact-option");
          }
          const candidates = queryAllDeep(
            "[data-e2e-send-to-button], mw-send-to-button, mws-send-to-button, mw-contact-row, mws-contact-row, mw-contact-selector-button, mws-contact-selector-button, [role='option'], [role='listbox'] button, mat-option, mat-list-item, [role='main'] button, main button, .cdk-overlay-pane button",
          );
          const match = candidates.find((el) => {
            if (!isVisible(el)) return false;
            if (el.closest?.('nav, [role="navigation"], mw-conversations-list, mws-conversations-list')) return false;
            const rawText = el.textContent || "";
            const txtNoSpace = rawText.replace(/\s+/g, "").toLowerCase();
            const digitsOnly = rawText.replace(/\D/g, "");
            return txtNoSpace.includes("sendto") || (cleanDigits && digitsOnly.includes(cleanDigits));
          });
          if (match) {
            const target = match.querySelector?.("button, a, [role='button']") || match;
            target.setAttribute("data-leadglut-gm-contact-option", "1");
            const r = target.getBoundingClientRect();
            return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
          }
          return null;
        }, normalizedTo).catch(() => null);

        if (optionCoords) {
          await page.mouse.click(optionCoords.x, optionCoords.y).catch(() => undefined);
          await page.evaluate(() => {
            const walkFind = (root, selector) => {
              if (!root || !root.querySelectorAll) return null;
              const direct = root.querySelector(selector);
              if (direct) return direct;
              for (const node of root.querySelectorAll("*")) {
                if (node.shadowRoot) {
                  const found = walkFind(node.shadowRoot, selector);
                  if (found) return found;
                }
              }
              return null;
            };
            walkFind(document, '[data-leadglut-gm-contact-option="1"]')?.click();
          }).catch(() => undefined);
          clickedRecipientOption = true;
          break;
        }
        await delay(100);
      }

      if (!clickedRecipientOption) {
        await page.mouse.click(recipientCoords.x, recipientCoords.y).catch(() => undefined);
        await page.keyboard.press("Enter");
      }

      // Wait for Google Messages Web to finish navigating/mounting the active visible composer
      const markVisibleComposer = async () =>
        page.evaluate(() => {
          const isVisible = (el) => {
            if (!el || !el.isConnected) return false;
            const style = window.getComputedStyle(el);
            if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) return false;
            const r = el.getBoundingClientRect();
            return r.width >= 20 && r.height >= 10;
          };
          const queryAllDeep = (selector) => {
            const out = [];
            const visit = (root) => {
              if (!root || !root.querySelectorAll) return;
              for (const el of root.querySelectorAll(selector)) out.push(el);
              for (const node of root.querySelectorAll("*")) {
                if (node.shadowRoot) visit(node.shadowRoot);
              }
            };
            visit(document);
            return out;
          };
          const findInnerEditableDeep = (root) => {
            if (!root) return null;
            const light = root.querySelector?.(
              'textarea, div[contenteditable="true"], [role="textbox"][contenteditable="true"]',
            );
            if (light) return light;
            if (root.shadowRoot) return findInnerEditableDeep(root.shadowRoot);
            return null;
          };
          for (const prev of queryAllDeep("[data-leadglut-gm-composer]")) {
            prev.removeAttribute("data-leadglut-gm-composer");
          }

          const rawCandidates = queryAllDeep(
            'mws-autosize-textarea textarea, mw-autosize-textarea textarea, textarea[data-e2e-message-input-box], mw-message-compose textarea, mws-message-compose textarea, textarea, div[contenteditable="true"], [role="textbox"], [data-e2e-message-input-box]',
          );
          const resolved = new Set();
          for (const node of rawCandidates) {
            const innerEditable = findInnerEditableDeep(node);
            if (innerEditable && innerEditable !== node) {
              resolved.add(innerEditable);
              continue;
            }
            const isEditable =
              node.tagName === "TEXTAREA" ||
              node.isContentEditable ||
              node.getAttribute("contenteditable") === "true" ||
              node.getAttribute("contenteditable") === "";
            if (isEditable) {
              resolved.add(node);
            }
          }

          let bestEl = null;
          let bestScore = -1;
          for (const el of resolved) {
            if (!isVisible(el)) continue;
            if (el.disabled || el.readOnly || el.getAttribute("aria-disabled") === "true") continue;
            if (el.getAttribute("aria-hidden") === "true") continue;
            if (
              el.closest?.(
                'header, nav, [role="navigation"], [role="banner"], mw-main-nav, mw-conversations-list, mws-conversations-list, mw-contact-selector, mws-contact-selector, mw-contact-chips-input, mws-contact-chips-input',
              )
            ) {
              continue;
            }
            const cls = typeof el.className === "string" ? el.className : "";
            if (cls.includes("cdk-textarea-autosize-measurer")) continue;
            const hint = `${el.getAttribute("placeholder") || ""} ${el.getAttribute("aria-label") || ""}`.toLowerCase();
            if (hint.includes("type a name") || hint.includes("phone number") || hint.includes("recipient") || hint.includes("search")) {
              continue;
            }

            let score = 0;
            const composeAncestor = el.closest?.(
              "mws-message-compose, mw-message-compose, mws-autosize-textarea, mw-autosize-textarea, [data-e2e-message-input-box]",
            );
            if (composeAncestor || el.hasAttribute("data-e2e-message-input-box")) score += 100;
            if (/(text message|rcs message|chat message|sms|text \(|reply|message)/i.test(hint)) score += 60;
            const rect = el.getBoundingClientRect();
            if (rect.top > window.innerHeight * 0.4) score += 30;
            if (el.tagName === "TEXTAREA") score += 40;
            else if (el.getAttribute("role") === "textbox") score += 10;

            if (score > bestScore) {
              bestScore = score;
              bestEl = el;
            }
          }

          if (!bestEl) return null;
          bestEl.setAttribute("data-leadglut-gm-composer", "1");
          const r = bestEl.getBoundingClientRect();
          return {
            tag: bestEl.tagName,
            inCompose: bestScore >= 100,
            x: r.left + r.width / 2,
            y: r.top + r.height / 2,
          };
        }).catch(() => null);

      const readComposerValue = async () =>
        page.evaluate(() => {
          const walkFind = (root) => {
            if (!root || !root.querySelectorAll) return null;
            const direct = root.querySelector('[data-leadglut-gm-composer="1"]');
            if (direct) return direct;
            for (const node of root.querySelectorAll("*")) {
              if (node.shadowRoot) {
                const found = walkFind(node.shadowRoot);
                if (found) return found;
              }
            }
            return null;
          };
          const el = walkFind(document);
          if (!el || !el.isConnected) return null;
          if (el.tagName === "TEXTAREA" || el.tagName === "INPUT") {
            return String(el.value ?? "");
          }
          return String(el.innerText ?? el.textContent ?? "");
        }).catch(() => null);

      // Give Google Messages Web a brief transition beat, then attach as soon as active composer is mounted
      let composerMeta = null;
      const composerDeadline = Date.now() + 14_000;
      await delay(180);
      while (Date.now() < composerDeadline) {
        await dismissBlockingGmDialogs(page);
        const candidate = await markVisibleComposer();
        if (candidate && (candidate.inCompose || Date.now() > composerDeadline - 11_000)) {
          composerMeta = candidate;
          break;
        }
        await delay(120);
      }
      if (!composerMeta) {
        const pathOnly = (() => {
          try { return new URL(page.url()).pathname; } catch { return "unknown"; }
        })();
        throw httpError(`Google Messages composer did not open for this number (${pathOnly}). Retrying.`, 503, true);
      }

      const focusAndVerifyComposer = async ({ clearExisting = true } = {}) => {
        const focusMeta = await page.evaluate(() => {
          const walkFind = (root, selector) => {
            if (!root || !root.querySelectorAll) return null;
            const direct = root.querySelector(selector);
            if (direct) return direct;
            for (const node of root.querySelectorAll("*")) {
              if (node.shadowRoot) {
                const found = walkFind(node.shadowRoot, selector);
                if (found) return found;
              }
            }
            return null;
          };
          const getDeepActiveElement = () => {
            let active = document.activeElement;
            while (active && active.shadowRoot && active.shadowRoot.activeElement) {
              active = active.shadowRoot.activeElement;
            }
            return active;
          };
          const el = walkFind(document, '[data-leadglut-gm-composer="1"]');
          if (!el || !el.isConnected) return null;
          el.scrollIntoView?.({ block: "center", inline: "center" });
          el.focus?.({ preventScroll: true });
          const rect = el.getBoundingClientRect();
          const currentValue =
            el.tagName === "TEXTAREA" || el.tagName === "INPUT"
              ? String(el.value ?? "")
              : String(el.innerText ?? el.textContent ?? "");
          return {
            tag: el.tagName,
            focused: getDeepActiveElement() === el,
            hasText: currentValue.length > 0,
            x: rect.left + rect.width / 2,
            y: rect.top + rect.height / 2,
          };
        }).catch(() => null);

        if (!focusMeta) return false;
        if (!focusMeta.focused) {
          await page.mouse.click(focusMeta.x, focusMeta.y).catch(() => undefined);
          await delay(60);
        }

        if (clearExisting && focusMeta.hasText) {
          await page.keyboard.down("Control").catch(() => undefined);
          await page.keyboard.press("KeyA").catch(() => undefined);
          await page.keyboard.up("Control").catch(() => undefined);
          await page.keyboard.press("Backspace").catch(() => undefined);
          await page.evaluate(() => {
            const walkFind = (root, selector) => {
              if (!root || !root.querySelectorAll) return null;
              const direct = root.querySelector(selector);
              if (direct) return direct;
              for (const node of root.querySelectorAll("*")) {
                if (node.shadowRoot) {
                  const found = walkFind(node.shadowRoot, selector);
                  if (found) return found;
                }
              }
              return null;
            };
            const el = walkFind(document, '[data-leadglut-gm-composer="1"]');
            if (!el) return;
            if ((el.tagName === "TEXTAREA" || el.tagName === "INPUT") && el.value) {
              const proto =
                el.tagName === "TEXTAREA"
                  ? window.HTMLTextAreaElement?.prototype
                  : window.HTMLInputElement?.prototype;
              const setter = proto && Object.getOwnPropertyDescriptor(proto, "value")?.set;
              if (setter) setter.call(el, "");
              else el.value = "";
              el.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, inputType: "deleteContentBackward", data: "" }));
            }
          }).catch(() => undefined);
          await delay(60);
        }
        return true;
      };

      const waitForVerifiedText = async (maxWaitMs = 420) => {
        const deadline = Date.now() + maxWaitMs;
        let lastValue = await readComposerValue();
        while (!isComposerTextVerified(lastValue, cleanText) && Date.now() < deadline) {
          await delay(80);
          lastValue = await readComposerValue();
        }
        return lastValue;
      };

      await focusAndVerifyComposer({ clearExisting: true });

      // Method 1 (preferred): Chromium CDP Input.insertText dispatches real trusted browser input events (~20ms)
      const cdp = await page.createCDPSession().catch(() => null);
      if (cdp) {
        try {
          await cdp.send("Input.insertText", { text: cleanText });
        } catch {
          // Fall back below if CDP insertText is unavailable.
        } finally {
          await cdp.detach().catch(() => undefined);
        }
      }
      let typedValue = await waitForVerifiedText(400);

      // Method 2: Real trusted line-by-line keyboard typing fallback (never injects raw textContent or space hacks)
      if (!isComposerTextVerified(typedValue, cleanText)) {
        await focusAndVerifyComposer({ clearExisting: true });
        const lines = cleanText.split(/\n/);
        for (let i = 0; i < lines.length; i += 1) {
          if (lines[i]) {
            await page.keyboard.type(lines[i], { delay: 8 });
          }
          if (i < lines.length - 1) {
            await page.keyboard.down("Shift");
            await page.keyboard.press("Enter");
            await page.keyboard.up("Shift");
          }
        }
        typedValue = await waitForVerifiedText(400);
      }

      // Method 3: Trusted native control setter (<textarea>/<input>) or execCommand("insertText") for contenteditable DIV
      // Never write raw el.textContent or inject dummy whitespace so blank SMS is impossible.
      if (!isComposerTextVerified(typedValue, cleanText)) {
        await focusAndVerifyComposer({ clearExisting: true });
        await page.evaluate((value) => {
          const walkFind = (root) => {
            if (!root || !root.querySelectorAll) return null;
            const direct = root.querySelector('[data-leadglut-gm-composer="1"]');
            if (direct) return direct;
            for (const node of root.querySelectorAll("*")) {
              if (node.shadowRoot) {
                const found = walkFind(node.shadowRoot);
                if (found) return found;
              }
            }
            return null;
          };
          const el = walkFind(document);
          if (!el) return;
          el.focus?.({ preventScroll: true });
          if (el.tagName === "TEXTAREA" || el.tagName === "INPUT") {
            const proto =
              el.tagName === "TEXTAREA"
                ? window.HTMLTextAreaElement?.prototype
                : window.HTMLInputElement?.prototype;
            const setter = proto && Object.getOwnPropertyDescriptor(proto, "value")?.set;
            if (setter) {
              setter.call(el, value);
            } else {
              el.value = value;
            }
            el.setSelectionRange?.(value.length, value.length);
            el.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, inputType: "insertText", data: value }));
            el.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
          } else {
            const sel = window.getSelection();
            if (sel) {
              const range = document.createRange();
              range.selectNodeContents(el);
              sel.removeAllRanges();
              sel.addRange(range);
            }
            document.execCommand?.("insertText", false, value);
          }
        }, cleanText).catch(() => undefined);
        typedValue = await waitForVerifiedText(400);
      }

      if (!isComposerTextVerified(typedValue, cleanText)) {
        const actualLen = String(typedValue || "").trim().length;
        throw httpError(
          `Could not enter message text into Google Messages (${composerMeta.tag}, len=${actualLen}). Retrying.`,
          503,
          true,
        );
      }

      // Wait for Google Messages' real Send button to become enabled (proves Angular form received the text)
      const findEnabledSendButton = async () =>
        page.evaluate(() => {
          const isVisible = (el) => {
            if (!el || !el.isConnected) return false;
            const style = window.getComputedStyle(el);
            if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) return false;
            const r = el.getBoundingClientRect();
            return r.width > 8 && r.height > 8;
          };
          const queryAllDeep = (selector) => {
            const out = [];
            const visit = (root) => {
              if (!root || !root.querySelectorAll) return;
              for (const el of root.querySelectorAll(selector)) out.push(el);
              for (const node of root.querySelectorAll("*")) {
                if (node.shadowRoot) visit(node.shadowRoot);
              }
            };
            visit(document);
            return out;
          };
          for (const prev of queryAllDeep("[data-leadglut-gm-send]")) {
            prev.removeAttribute("data-leadglut-gm-send");
          }
          const isButtonEnabled = (btn) =>
            isVisible(btn) &&
            !btn.disabled &&
            btn.getAttribute("aria-disabled") !== "true" &&
            !btn.closest?.('[disabled], [aria-disabled="true"]') &&
            !btn.classList?.contains("disabled");

          const validLabel = (label, allowEmpty = false) => {
            const t = String(label || "").replace(/\s+/g, " ").trim().toLowerCase();
            if (!t) return allowEmpty;
            if (
              t.includes("feedback") ||
              t.includes("resend") ||
              t.includes("send to +") ||
              t.includes("send file") ||
              t.includes("send photo") ||
              t.includes("send image") ||
              t.includes("send video") ||
              t.includes("send audio") ||
              t.includes("send voice") ||
              t.includes("voice message") ||
              t.includes("microphone") ||
              t.includes("send emoji") ||
              t.includes("send sticker") ||
              t.includes("schedule")
            ) {
              return false;
            }
            return t === "send" || t.startsWith("send ") || /\bsend\s+(sms|mms|rcs|message|text|encrypted|from|with)\b/.test(t);
          };

          const primary = queryAllDeep(
            'mws-message-send-button button, mw-message-send-button button, button[data-e2e-send-text-button], [data-e2e-send-text-button] button',
          );
          for (const btn of primary) {
            if (!isButtonEnabled(btn)) continue;
            const label = btn.getAttribute("aria-label") || btn.getAttribute("mattooltip") || btn.textContent || "";
            if (!validLabel(label, true)) continue;
            btn.setAttribute("data-leadglut-gm-send", "1");
            const r = btn.getBoundingClientRect();
            return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
          }

          const composeButtons = queryAllDeep(
            'mws-message-compose button, mw-message-compose button, button[aria-label*="Send" i]',
          );
          for (const btn of composeButtons) {
            if (!isButtonEnabled(btn)) continue;
            const label = btn.getAttribute("aria-label") || btn.getAttribute("mattooltip") || btn.textContent || "";
            if (validLabel(label, false)) {
              btn.setAttribute("data-leadglut-gm-send", "1");
              const r = btn.getBoundingClientRect();
              return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
            }
          }
          return null;
        }).catch(() => null);

      let sendCoords = null;
      const sendWaitDeadline = Date.now() + 4_000;
      while (Date.now() < sendWaitDeadline) {
        sendCoords = await findEnabledSendButton();
        if (sendCoords) break;
        await delay(100);
      }

      if (!sendCoords) {
        throw httpError(
          `Google Messages Send button did not activate for ${composerMeta.tag}; message was not sent. Retrying.`,
          503,
          true,
        );
      }

      const preSendValue = await readComposerValue();
      if (!isComposerTextVerified(preSendValue, cleanText)) {
        throw httpError(
          "Google Messages composer lost message text before clicking Send. Aborted blank SMS and retrying.",
          503,
          true,
        );
      }

      if (typeof onDeliveryAttempted === "function") {
        const okToSend = await onDeliveryAttempted();
        if (okToSend === false) {
          throw httpError("Google Messages job lost its lock before sending.", 409, false);
        }
      }

      await page.mouse.click(sendCoords.x, sendCoords.y).catch(() => undefined);

      // Wait for Google Messages to clear the active composer (proof the typed message actually submitted)
      let submitted = false;
      const verifySendDeadline = Date.now() + 5_500;
      let retrySendClicked = false;
      while (Date.now() < verifySendDeadline) {
        await delay(180);
        const sendError = await page.evaluate(() => {
          const textContent = (document.body?.innerText || "").toLowerCase();
          if (
            textContent.includes("not sent. tap to try again") ||
            textContent.includes("message not sent") ||
            textContent.includes("failed to send")
          ) {
            return "Google Messages on your phone reported the SMS was not sent.";
          }
          return null;
        }).catch(() => null);
        if (sendError) {
          throw httpError(sendError, 502, true);
        }

        let remaining = await readComposerValue();
        if (remaining === null) {
          const reattached = await markVisibleComposer();
          if (reattached) {
            remaining = await readComposerValue();
          }
        }
        if (isComposerCleared(remaining, cleanText)) {
          submitted = true;
          break;
        }
        if (!retrySendClicked && Date.now() > verifySendDeadline - 2_500) {
          retrySendClicked = true;
          await page.evaluate(() => {
            const walkFind = (root, selector) => {
              if (!root || !root.querySelectorAll) return null;
              const direct = root.querySelector(selector);
              if (direct) return direct;
              for (const node of root.querySelectorAll("*")) {
                if (node.shadowRoot) {
                  const found = walkFind(node.shadowRoot, selector);
                  if (found) return found;
                }
              }
              return null;
            };
            const btn = walkFind(document, '[data-leadglut-gm-send="1"]');
            if (btn && !btn.disabled && btn.getAttribute("aria-disabled") !== "true") {
              btn.click();
            }
          }).catch(() => undefined);
        }
      }

      if (!submitted) {
        throw httpError(
          "Message text stayed unsent inside the Google Messages composer. Check phone connection and retry.",
          503,
          true,
        );
      }

      await this.saveSessionLink(uid, { phoneLabel: runtime.phoneLabel });
      return {
        provider: "google_messages",
        to: normalizedTo,
        messageId: `gm_${Date.now()}`,
      };
    });
  }

  async disconnect(uid) {
    const runtime = this.clients.get(uid);
    if (runtime) runtime.manualUnlink = true;
    await this.destroyRuntime(uid);
    const col = gmSessionsCollection(this.mongoose);
    if (col) {
      await col.deleteOne({ _id: uid }).catch(() => undefined);
    }
    fs.rmSync(gmSessionDir(this.authRoot, uid), { recursive: true, force: true });
    return { disconnected: true };
  }

  async restoreLinkedSessionsOnBoot() {
    const col = gmSessionsCollection(this.mongoose);
    if (!col) return;
    const docs = await col.find({ linked: true }).limit(25).toArray().catch(() => []);
    if (!docs.length) return;
    console.info(`Auto-restoring ${docs.length} linked Google Messages session(s)...`);
    docs.forEach((doc, index) => {
      if (!doc?.uid || this.clients.has(doc.uid)) return;
      const timer = setTimeout(() => {
        if (!this.clients.has(doc.uid)) {
          void this.startOrRestoreClient(doc.uid, { qrRequested: false }).catch(() => undefined);
        }
      }, index * 1500);
      timer.unref?.();
    });
  }

  async closeAll() {
    const uids = [...this.clients.keys()];
    await Promise.all(uids.map((uid) => this.destroyRuntime(uid)));
  }
}

module.exports = {
  DAILY_GOOGLE_MESSAGES_LIMIT,
  GOOGLE_MESSAGES_AUTH_URL,
  GOOGLE_MESSAGES_WEB_URL,
  GoogleMessagesManager,
  classifyGoogleMessagesPageState,
  gmClientId,
  gmSessionDir,
  isComposerCleared,
  isComposerTextVerified,
  isSendButtonLabelValid,
  normalizeSmsPhone,
};
