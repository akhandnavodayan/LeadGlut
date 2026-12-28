"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const puppeteer = require("puppeteer");
const { cleanStaleBrowserLocks, resolveWhatsAppPuppeteerConfig } = require("./browser-config");

const DESKTOP_USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const RESERVED_IG_HANDLES = new Set([
  "accounts",
  "explore",
  "reels",
  "reel",
  "stories",
  "direct",
  "about",
  "p",
  "tv",
  "developer",
  "privacy",
  "legal",
]);

const pendingTwoFactorSessions = new Map();
const userOperationLocks = new Map();

const LOGIN_USERNAME_SELECTORS = [
  'input[name="username"]',
  'input[name="email"]',
  'input[autocomplete="username"]',
  'input[aria-label*="username" i]',
  'input[aria-label*="email" i]',
  'input[aria-label*="mobile" i]',
  'input[placeholder*="username" i]',
  'input[placeholder*="phone" i]',
];

const LOGIN_PASSWORD_SELECTORS = [
  'input[name="password"]',
  'input[name="pass"]',
  'input[autocomplete="current-password"]',
  'input[aria-label*="password" i]',
  'input[type="password"]',
];

const TWO_FACTOR_CODE_SELECTORS = [
  'input[name="verificationCode"]',
  'input[name="approvals_code"]',
  'input[name="security_code"]',
  'input[autocomplete="one-time-code"]',
  'input[inputmode="numeric"]',
  'input[aria-label*="security code" i]',
  'input[aria-label*="verification code" i]',
  'input[aria-label*="code" i]',
  'input[placeholder*="code" i]',
];

const LOGIN_CONSENT_BUTTON_TEXTS = new Set([
  "allow all cookies",
  "accept all cookies",
  "accept all",
  "decline optional cookies",
  "only allow essential cookies",
  "allow essential and optional cookies",
  "not now",
]);

const LOGIN_SWITCH_BUTTON_TEXTS = new Set([
  "log into another account",
  "log in to another account",
  "use another account",
  "switch accounts",
]);

function normalizeButtonLabel(text) {
  return String(text || "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function classifyLoginUiAction(buttons = [], { hasUsernameInput = false, hasPasswordInput = false } = {}) {
  for (const button of buttons) {
    if (!button || button.disabled) continue;
    const normalized = normalizeButtonLabel(button.text);
    if (!normalized) continue;
    if (LOGIN_CONSENT_BUTTON_TEXTS.has(normalized)) {
      return { action: "dismiss_consent", text: normalized };
    }
  }

  if (!hasUsernameInput || !hasPasswordInput) {
    for (const button of buttons) {
      if (!button || button.disabled) continue;
      const normalized = normalizeButtonLabel(button.text);
      if (!normalized) continue;
      if (LOGIN_SWITCH_BUTTON_TEXTS.has(normalized)) {
        return { action: "switch_account", text: normalized };
      }
    }

    if (!hasUsernameInput && !hasPasswordInput) {
      for (const button of buttons) {
        if (!button || button.disabled) continue;
        const normalized = normalizeButtonLabel(button.text);
        if (normalized === "log in" || normalized === "sign in") {
          return { action: "open_login_form", text: normalized };
        }
      }
    }
  }

  return null;
}

function resolveLoginSubmitButton(buttons = []) {
  for (const button of buttons) {
    if (!button || button.disabled) continue;
    if (String(button.type || "").toLowerCase() === "submit") {
      return button;
    }
  }
  for (const button of buttons) {
    if (!button || button.disabled) continue;
    const normalized = normalizeButtonLabel(button.text || button.value);
    if (normalized === "log in" || normalized === "sign in") {
      return button;
    }
  }
  return null;
}

function buildDesktopUserAgent(rawUa = "") {
  const candidate = String(rawUa || "").trim();
  if (!candidate) return DESKTOP_USER_AGENT;
  return candidate.replace(/HeadlessChrome\//gi, "Chrome/");
}

function buildUserAgentClientHints(desktopUa = DESKTOP_USER_AGENT, arch = process.arch) {
  const ua = buildDesktopUserAgent(desktopUa);
  const verMatch = ua.match(/Chrome\/([\d.]+)/i);
  const fullVersion = verMatch?.[1] || "131.0.0.0";
  const majorVersion = fullVersion.split(".")[0] || "131";
  const isMac = /Macintosh/i.test(ua);
  const platform = isMac ? "macOS" : "Linux";
  const platformVersion = isMac ? "15.0.0" : "6.5.0";
  const architecture = arch === "arm64" ? "arm" : "x86";
  return {
    userAgent: ua,
    platform,
    userAgentMetadata: {
      brands: [
        { brand: "Chromium", version: majorVersion },
        { brand: "Google Chrome", version: majorVersion },
        { brand: "Not_A Brand", version: "24" },
      ],
      fullVersionList: [
        { brand: "Chromium", version: fullVersion },
        { brand: "Google Chrome", version: fullVersion },
        { brand: "Not_A Brand", version: "24.0.0.0" },
      ],
      fullVersion,
      platform,
      platformVersion,
      architecture,
      model: "",
      mobile: false,
      bitness: "64",
      wow64: false,
    },
  };
}

function classifyClassicAjaxLoginResponse(payload = {}, fallbackLoginId = "") {
  if (!payload || typeof payload !== "object") {
    return { outcome: "error", message: "Instagram returned an unexpected response." };
  }
  if (payload.authenticated === true) {
    return { outcome: "authenticated" };
  }
  if (payload.two_factor_required === true && payload.two_factor_info?.two_factor_identifier) {
    const info = payload.two_factor_info;
    const phoneMask = info.obfuscated_phone_number_2 || info.obfuscated_phone_number || null;
    const smsOn = Boolean(info.sms_two_factor_on);
    const whatsappOn = Boolean(info.whatsapp_two_factor_on);
    const totpOn = Boolean(info.totp_two_factor_on);
    const approvalOnly = Boolean(info.pending_trusted_notification && !smsOn && !totpOn && !whatsappOn);
    let promptMessage = "Enter the 6-digit 2FA security code from Instagram (SMS / Authenticator app / backup code).";
    if (approvalOnly) {
      promptMessage = "Approve the login notification in your Instagram app, or enter a 6-digit 2FA / backup code below.";
    } else if (smsOn && phoneMask) {
      promptMessage = `Enter the 6-digit SMS verification code sent by Instagram to ${phoneMask} (or your Authenticator / backup code).`;
    } else if (whatsappOn && phoneMask) {
      promptMessage = `Enter the 6-digit WhatsApp verification code sent by Instagram to ${phoneMask} (or SMS / Authenticator / backup code).`;
    } else if (totpOn) {
      promptMessage = "Enter the 6-digit code from your Authenticator app (or an 8-digit backup code).";
    }
    return {
      outcome: "two_factor",
      twoFactorMethod: approvalOnly ? "approval" : "code",
      promptMessage,
      twoFactorContext: {
        mode: "ajax",
        username: String(info.username || fallbackLoginId || "").trim(),
        identifier: String(info.two_factor_identifier),
        smsOn,
        whatsappOn,
        totpOn,
        phoneMask,
      },
    };
  }
  const errorType = String(payload.error_type || "").toLowerCase();
  const message = String(payload.message || "").trim();
  if (
    payload.checkpoint_url ||
    errorType.includes("checkpoint") ||
    message.toLowerCase().includes("challenge_required")
  ) {
    return {
      outcome: "checkpoint",
      message: "Instagram asked for a security check / verification ('This Was Me' or CAPTCHA).",
    };
  }
  if (errorType.includes("rate_limit") || /wait a few minutes/i.test(message)) {
    return {
      outcome: "rate_limited",
      message: message || "Instagram rate-limited login attempts from this server. Please wait a few minutes and retry.",
    };
  }
  if (errorType === "userinvalidcredentials" || payload.user === true || /incorrect/i.test(message)) {
    return {
      outcome: "error",
      message: message || "The login information you entered is incorrect.",
    };
  }
  return {
    outcome: "error",
    message: message || "Instagram login could not be completed.",
  };
}

function resolveAjaxTwoFactorMethods(twoFactorContext = {}, code = "") {
  const cleanCode = String(code || "").replace(/\s+/g, "");
  if (cleanCode.length === 8) {
    return ["2"];
  }
  const methods = [];
  if (twoFactorContext.smsOn) methods.push("1");
  if (twoFactorContext.totpOn) methods.push("3");
  if (twoFactorContext.whatsappOn) methods.push("5");
  if (!methods.length) {
    methods.push("1", "3");
  }
  return [...new Set(methods)];
}

async function ensureInstagramRootCookies(page) {
  const url = (page.url() || "").toLowerCase();
  if (!url.includes("instagram.com")) {
    await page
      .goto("https://www.instagram.com/accounts/login/?hl=en", {
        waitUntil: "domcontentloaded",
        timeout: 20_000,
      })
      .catch(() => undefined);
    await delay(1000);
  }
  return page
    .evaluate(() => document.cookie.match(/(?:^|;\s*)csrftoken=([^;]+)/)?.[1] || "")
    .catch(() => "");
}

async function attemptClassicWebAjaxLogin(page, loginId, password) {
  const csrfToken = await ensureInstagramRootCookies(page);
  const rawResult = await page
    .evaluate(async ({ csrf, user, pass }) => {
      const ts = Math.floor(Date.now() / 1000);
      const body = new URLSearchParams({
        enc_password: `#PWD_INSTAGRAM_BROWSER:0:${ts}:${pass}`,
        username: user,
        queryParams: "{}",
        optIntoOneTap: "false",
      });
      const res = await fetch("/api/v1/web/accounts/login/ajax/", {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "X-CSRFToken": csrf,
          "X-IG-App-ID": "936619743392459",
          "X-Requested-With": "XMLHttpRequest",
        },
        body: body.toString(),
      });
      const text = await res.text().catch(() => "");
      let json = null;
      try {
        json = text ? JSON.parse(text) : null;
      } catch {
        json = null;
      }
      return { status: res.status, json, rawText: text.slice(0, 240) };
    }, { csrf: csrfToken, user: String(loginId || "").trim(), pass: String(password || "") })
    .catch(() => null);

  if (!rawResult || !rawResult.json) {
    return { outcome: "error", message: "Instagram login endpoint returned an invalid response." };
  }
  return classifyClassicAjaxLoginResponse(rawResult.json, loginId);
}

async function submitClassicWebTwoFactorAjax(page, twoFactorContext, twoFactorCode) {
  const csrfToken = await ensureInstagramRootCookies(page);
  const cleanCode = String(twoFactorCode || "").trim().replace(/\s+/g, "");
  const methods = resolveAjaxTwoFactorMethods(twoFactorContext, cleanCode);
  let lastError = "Invalid 2FA code. Enter the latest 6-digit code and try again.";

  for (const method of methods) {
    const rawResult = await page
      .evaluate(async ({ csrf, username, identifier, code, verificationMethod }) => {
        const body = new URLSearchParams({
          username,
          verificationCode: code,
          identifier,
          queryParams: "{}",
          trust_signal: "true",
          verification_method: verificationMethod,
        });
        const res = await fetch("/api/v1/web/accounts/login/ajax/two_factor/", {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded",
            "X-CSRFToken": csrf,
            "X-IG-App-ID": "936619743392459",
            "X-Requested-With": "XMLHttpRequest",
          },
          body: body.toString(),
        });
        const text = await res.text().catch(() => "");
        let json = null;
        try {
          json = text ? JSON.parse(text) : null;
        } catch {
          json = null;
        }
        return { status: res.status, json };
      }, {
        csrf: csrfToken,
        username: twoFactorContext.username,
        identifier: twoFactorContext.identifier,
        code: cleanCode,
        verificationMethod: method,
      })
      .catch(() => null);

    const json = rawResult?.json;
    if (json?.authenticated === true) {
      return { outcome: "authenticated" };
    }
    if (json?.checkpoint_url || String(json?.error_type || "").toLowerCase().includes("checkpoint")) {
      return {
        outcome: "checkpoint",
        message: "Instagram asked for a security check / verification after 2FA.",
      };
    }
    if (json?.message) {
      lastError = String(json.message);
    }
    if (/wait a few minutes/i.test(lastError) || String(json?.error_type || "").toLowerCase().includes("rate_limit")) {
      return { outcome: "error", message: lastError };
    }
  }
  return { outcome: "error", message: lastError };
}

function parseProxyConfig(rawUrl = "") {
  const trimmed = String(rawUaOrProxy(rawUrl)).trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (!parsed.hostname) return null;
    const server = `${parsed.protocol}//${parsed.host}`;
    const username = parsed.username ? decodeURIComponent(parsed.username) : "";
    const password = parsed.password ? decodeURIComponent(parsed.password) : "";
    return { server, username, password };
  } catch {
    return null;
  }
}

function rawUaOrProxy(value) {
  return value == null ? "" : String(value);
}

function isChromiumHttpErrorPage(snapshot = {}, httpStatus = 0, currentUrl = "") {
  const url = String(currentUrl || snapshot.url || "").toLowerCase();
  if (url.startsWith("chrome-error://")) return true;
  if (Number(httpStatus) >= 400) return true;
  const heading = String(snapshot.heading || "").toLowerCase();
  const title = String(snapshot.title || "").toLowerCase();
  const body = String(snapshot.bodySnippet || "").toLowerCase();
  return (
    heading.includes("this page isn’t working") ||
    heading.includes("this page isn't working") ||
    heading.includes("this site can’t be reached") ||
    heading.includes("this site can't be reached") ||
    body.includes("http error ") ||
    body.includes("err_too_many_redirects") ||
    (title === "www.instagram.com" && heading.includes("isn"))
  );
}

function describeInstagramLoadFailure({ snapshot = {}, httpStatus = 0, navigationError = "" } = {}) {
  const body = String(snapshot.bodySnippet || "");
  const combinedNav = `${body}\n${String(navigationError || "")}`;
  const codeMatch = combinedNav.match(/HTTP ERROR (\d{3})/i) || combinedNav.match(/(ERR_[A-Z0-9_]+)/);
  const parsedHttp = codeMatch?.[1] && /^\d{3}$/.test(codeMatch[1]) ? Number(codeMatch[1]) : 0;
  const effectiveStatus = parsedHttp || (Number(httpStatus) >= 400 ? Number(httpStatus) : 0);
  const errCode = codeMatch?.[1] && !/^\d{3}$/.test(codeMatch[1]) ? codeMatch[1] : "";

  if (effectiveStatus === 429 || effectiveStatus === 403) {
    console.warn(`[ops] Instagram HTTP ${effectiveStatus} on login page load; configure INSTAGRAM_PROXY_URL if running from a datacenter VM.`);
    return {
      status: 429,
      retryable: false,
      message:
        `Instagram temporarily limited login access from this server (HTTP ${effectiveStatus}). ` +
        `Please wait a few minutes, approve any Instagram app security alert, or retry later.`,
    };
  }

  if (errCode === "ERR_TOO_MANY_REDIRECTS") {
    return {
      status: 503,
      retryable: true,
      message: "Instagram entered a redirect loop (ERR_TOO_MANY_REDIRECTS). Cleared session cache — please retry.",
    };
  }

  if (errCode === "ERR_PROXY_CONNECTION_FAILED") {
    console.warn("[ops] Outbound Instagram proxy failed (ERR_PROXY_CONNECTION_FAILED). Verify INSTAGRAM_PROXY_URL.");
    return {
      status: 502,
      retryable: false,
      message: "Outbound Instagram network proxy connection failed. Please try again later or contact support.",
    };
  }

  if (effectiveStatus >= 400) {
    return {
      status: 503,
      retryable: true,
      message: `Instagram returned HTTP ${effectiveStatus} instead of the login form. Please retry shortly.`,
    };
  }

  const hint = snapshot.heading || snapshot.title || errCode || navigationError || "";
  const hintSuffix = hint ? ` (Instagram showed: "${hint}")` : "";
  return {
    status: 503,
    retryable: true,
    message: `Instagram login form did not load${hintSuffix}. Please retry in a moment.`,
  };
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function igClientId(uid) {
  const hash = crypto.createHash("sha256").update(String(uid || "")).digest("hex").slice(0, 32);
  return `ig-${hash}`;
}

function igSessionDir(authRoot, uid) {
  return path.join(authRoot, "instagram-sessions", igClientId(uid));
}

function encryptionKey(env = process.env) {
  const rawSecret =
    env.INSTAGRAM_ENCRYPTION_KEY ||
    env.INTEGRATION_ENCRYPTION_KEY ||
    env.SESSION_SECRET ||
    env.WHATSAPP_SERVER_API_KEY ||
    env.FIREBASE_PRIVATE_KEY ||
    "leadglut-dev-instagram-session-key";
  return crypto.createHash("sha256").update(String(rawSecret)).digest();
}

function encryptPayload(value) {
  const json = JSON.stringify(value);
  const key = encryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(json, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString("base64")}:${tag.toString("base64")}:${encrypted.toString("base64")}`;
}

function decryptPayload(raw) {
  if (!raw || typeof raw !== "string") return null;
  const parts = raw.split(":");
  if (parts.length !== 4 || parts[0] !== "v1") return null;
  try {
    const key = encryptionKey();
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(parts[1], "base64"));
    decipher.setAuthTag(Buffer.from(parts[2], "base64"));
    const plaintext = Buffer.concat([
      decipher.update(Buffer.from(parts[3], "base64")),
      decipher.final(),
    ]).toString("utf8");
    return JSON.parse(plaintext);
  } catch {
    return null;
  }
}

function httpError(message, status = 400, retryable = false, extra = {}) {
  const error = new Error(message);
  error.status = status;
  error.retryable = retryable;
  Object.assign(error, extra);
  return error;
}

function sanitizeTargetHandle(value) {
  const raw = String(value || "").trim();
  if (!raw) return null;
  let candidate = raw;
  if (/^https?:\/\//i.test(raw) || /instagram\.com\//i.test(raw)) {
    const withProtocol = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
    try {
      const url = new URL(withProtocol);
      if (!/^(www\.|m\.)?instagram\.com$/i.test(url.hostname)) return null;
      candidate = url.pathname.split("/").filter(Boolean)[0] || "";
    } catch {
      return null;
    }
  }
  const clean = candidate.replace(/^@+/, "").trim().toLowerCase();
  if (
    !/^[a-z0-9._]{1,30}$/.test(clean) ||
    clean.startsWith(".") ||
    clean.endsWith(".") ||
    clean.includes("..") ||
    RESERVED_IG_HANDLES.has(clean)
  ) {
    return null;
  }
  return clean;
}

async function withUserLock(uid, task) {
  const previous = userOperationLocks.get(uid) || Promise.resolve();
  let release;
  const current = new Promise((resolve) => {
    release = resolve;
  });
  const chained = previous.catch(() => undefined).then(() => current);
  userOperationLocks.set(uid, chained);
  await previous.catch(() => undefined);
  try {
    return await task();
  } finally {
    release();
    if (userOperationLocks.get(uid) === chained) {
      userOperationLocks.delete(uid);
    }
  }
}

function instagramSessionsCollection(mongoose) {
  return mongoose?.connection?.db?.collection("instagram_sessions") || null;
}

async function closePendingTwoFactor(uid) {
  const pending = pendingTwoFactorSessions.get(uid);
  if (!pending) return;
  pendingTwoFactorSessions.delete(uid);
  if (pending.timeout) clearTimeout(pending.timeout);
  await pending.browser?.close().catch(() => undefined);
}

async function launchInstagramPage(authRoot, uid) {
  const puppeteerConfig = await resolveWhatsAppPuppeteerConfig();
  const sessionDir = igSessionDir(authRoot, uid);
  fs.mkdirSync(sessionDir, { recursive: true });
  cleanStaleBrowserLocks(sessionDir);

  const proxy = parseProxyConfig(process.env.INSTAGRAM_PROXY_URL || "");
  const args = [
    ...puppeteerConfig.args,
    "--disable-blink-features=AutomationControlled",
    "--window-size=1280,860",
    ...(proxy ? [`--proxy-server=${proxy.server}`] : []),
  ];
  const browser = await puppeteer.launch({
    headless: puppeteerConfig.headless,
    executablePath: puppeteerConfig.executablePath,
    userDataDir: sessionDir,
    ignoreDefaultArgs: ["--enable-automation"],
    args: [...new Set(args)],
    defaultViewport: { width: 1280, height: 860 },
  });
  const pages = await browser.pages();
  const page = pages[0] || (await browser.newPage());
  await page.evaluateOnNewDocument(() => {
    Object.defineProperty(navigator, "webdriver", { get: () => undefined });
    if (!window.chrome) {
      Object.defineProperty(window, "chrome", { value: { runtime: {}, app: { isInstalled: false } }, enumerable: true });
    }
    Object.defineProperty(navigator, "languages", { get: () => ["en-US", "en"] });
    if (!navigator.plugins || navigator.plugins.length === 0) {
      Object.defineProperty(navigator, "plugins", {
        get: () => [
          { name: "Chrome PDF Plugin" },
          { name: "Chrome PDF Viewer" },
          { name: "Native Client" },
        ],
      });
    }
  });
  if (proxy?.username || proxy?.password) {
    await page.authenticate({ username: proxy.username, password: proxy.password });
  }
  const clientHints = buildUserAgentClientHints(await browser.userAgent().catch(() => ""));
  await page.setUserAgent(clientHints);
  await page.setExtraHTTPHeaders({ "Accept-Language": "en-US,en;q=0.9" });
  page.setDefaultTimeout(20_000);
  return { browser, page, sessionDir };
}

async function clearPageCookiesAndStorage(page) {
  try {
    const cdp = await page.createCDPSession();
    await cdp.send("Network.clearBrowserCookies").catch(() => undefined);
    await cdp.detach().catch(() => undefined);
  } catch {
    const cookies = await page.cookies("https://www.instagram.com/").catch(() => []);
    if (cookies.length) {
      await page.deleteCookie(...cookies).catch(() => undefined);
    }
  }
}

async function readPageLoadSnapshot(page) {
  return page
    .evaluate(() => ({
      url: window.location.href || "",
      title: document.title || "",
      heading: (document.querySelector("h1, h2, [role='heading']")?.textContent || "").replace(/\s+/g, " ").trim(),
      bodySnippet: (document.body?.innerText || "").replace(/\s+/g, " ").trim().slice(0, 220),
    }))
    .catch(() => ({ url: page.url() || "", title: "", heading: "", bodySnippet: "" }));
}

async function navigateToInstagramLogin(page) {
  // Warm root instagram.com first on fresh sessions so device cookies (mid, ig_did, datr, csrftoken) initialize
  const existingCookies = await page.cookies("https://www.instagram.com/").catch(() => []);
  const hasWarmDeviceCookies = existingCookies.some((c) => c.name === "mid" || c.name === "ig_did");
  if (!hasWarmDeviceCookies) {
    await page
      .goto("https://www.instagram.com/", {
        waitUntil: "domcontentloaded",
        timeout: 20_000,
      })
      .catch(() => undefined);
    await page.waitForNetworkIdle({ idleTime: 600, timeout: 3_500 }).catch(() => undefined);
  }

  const entryUrls = [
    "https://www.instagram.com/accounts/login/?hl=en",
    "https://www.instagram.com/",
    "https://www.instagram.com/accounts/login/",
    "https://m.instagram.com/accounts/login/",
  ];

  let lastHttpStatus = 0;
  let lastErrorSnapshot = { url: "", title: "", heading: "", bodySnippet: "" };
  let lastNavError = "";

  for (let index = 0; index < entryUrls.length; index += 1) {
    const targetUrl = entryUrls[index];
    if (index > 0) {
      await clearPageCookiesAndStorage(page);
      await delay(1500);
    }

    let response = null;
    let navFailed = false;
    try {
      response = await page.goto(targetUrl, {
        waitUntil: "domcontentloaded",
        timeout: 30_000,
      });
    } catch (error) {
      navFailed = true;
      lastNavError = String(error?.message || error || "");
    }

    await page.waitForNetworkIdle({ idleTime: 750, timeout: 5_000 }).catch(() => undefined);
    const status = typeof response?.status === "function" ? Number(response.status()) : 0;
    const snapshot = await readPageLoadSnapshot(page);
    if (!navFailed && !isChromiumHttpErrorPage(snapshot, status, snapshot.url || page.url())) {
      return { ok: true, status, snapshot };
    }

    lastHttpStatus = status || lastHttpStatus;
    lastErrorSnapshot = snapshot;
    console.warn(
      `Instagram login navigation attempt ${index + 1} (${targetUrl}) failed: status=${status}, title="${snapshot.title}", heading="${snapshot.heading}".`,
    );
  }

  return {
    ok: false,
    httpStatus: lastHttpStatus,
    snapshot: lastErrorSnapshot,
    navigationError: lastNavError,
  };
}

async function restoreCookiesToPage(mongoose, uid, page) {
  const col = instagramSessionsCollection(mongoose);
  if (!col) return null;
  const doc = await col.findOne({ _id: uid }).catch(() => null);
  if (!doc) return null;
  const cookies = decryptPayload(doc.encryptedCookies);
  if (Array.isArray(cookies) && cookies.length > 0) {
    await page.setCookie(
      ...cookies.filter((cookie) => cookie && typeof cookie.name === "string" && typeof cookie.value === "string"),
    ).catch(() => undefined);
  }
  return doc;
}

async function saveSessionCookies(mongoose, uid, page, metadata = {}) {
  const col = instagramSessionsCollection(mongoose);
  if (!col) return;
  const cookies = await page.cookies("https://www.instagram.com/").catch(() => []);
  const encryptedCookies = encryptPayload(cookies);
  const now = new Date();
  await col.updateOne(
    { _id: uid },
    {
      $set: {
        uid,
        linked: metadata.linked !== false,
        authState: metadata.authState || "connected",
        handle: metadata.handle || "",
        loginId: metadata.loginId || "",
        encryptedCookies,
        cookiesUpdatedAt: now,
        updatedAt: now,
      },
      $setOnInsert: { createdAt: now },
    },
    { upsert: true },
  );
}

async function hasAuthenticatedCookie(page) {
  const [wwwCookies, rootCookies] = await Promise.all([
    page.cookies("https://www.instagram.com/").catch(() => []),
    page.cookies("https://instagram.com/").catch(() => []),
  ]);
  return [...wwwCookies, ...rootCookies].some((cookie) => cookie.name === "sessionid" && Boolean(cookie.value));
}

function classifyTwoFactorState({ url = "", hasCodeInput = false, bodyText = "" } = {}) {
  const urlLower = String(url || "").toLowerCase();
  const textLower = String(bodyText || "").replace(/\s+/g, " ").trim().toLowerCase();
  const isTwoFactorUrl =
    urlLower.includes("two_factor") ||
    urlLower.includes("two_step_verification") ||
    urlLower.includes("auth_platform") ||
    urlLower.includes("codeentry");
  const isCodeText =
    textLower.includes("enter a 6-digit login code") ||
    textLower.includes("enter the 6-digit") ||
    textLower.includes("enter confirmation code") ||
    textLower.includes("two-factor authentication") ||
    textLower.includes("two-step verification") ||
    textLower.includes("authenticator app") ||
    textLower.includes("backup code") ||
    textLower.includes("security code");
  const isApprovalText =
    textLower.includes("check your notifications on another device") ||
    textLower.includes("waiting for approval") ||
    textLower.includes("approve this login") ||
    textLower.includes("approve your login") ||
    (isTwoFactorUrl && textLower.includes("try another way"));

  if (hasCodeInput || isTwoFactorUrl || isCodeText || isApprovalText) {
    return {
      twoFactor: true,
      method: hasCodeInput ? "code" : isApprovalText ? "approval" : "code",
    };
  }
  return { twoFactor: false, method: null };
}

function classifyPostLoginState({
  url = "",
  hasSessionCookie = false,
  hasLoginForm = false,
  hasLoggedInShell = false,
  bodyText = "",
} = {}) {
  const urlLower = String(url || "").toLowerCase();
  if (!hasSessionCookie) return { authenticated: false };
  if (
    urlLower.includes("two_factor") ||
    urlLower.includes("two_step_verification") ||
    urlLower.includes("/challenge") ||
    urlLower.includes("checkpoint") ||
    urlLower.includes("/accounts/suspended")
  ) {
    return { authenticated: false };
  }
  const textLower = String(bodyText || "").replace(/\s+/g, " ").trim().toLowerCase();
  if (
    urlLower.includes("/accounts/onetap") ||
    textLower.includes("save your login info")
  ) {
    return { authenticated: true };
  }
  if (hasLoggedInShell) {
    return { authenticated: true };
  }
  if (!urlLower.includes("/accounts/login") && !hasLoginForm) {
    return { authenticated: true };
  }
  return { authenticated: false };
}

async function dismissBenignDialogs(page) {
  await page.evaluate((labelsList) => {
    const labels = new Set(labelsList);
    const buttons = Array.from(document.querySelectorAll("button, [role='button']"));
    for (const button of buttons) {
      const text = (button.textContent || "").replace(/\s+/g, " ").trim().toLowerCase();
      if (labels.has(text)) {
        button.click();
        return true;
      }
    }
    return false;
  }, [...LOGIN_CONSENT_BUTTON_TEXTS]).catch(() => false);
}

async function detectChallengeOrCaptcha(page) {
  const url = (page.url() || "").toLowerCase();
  if (
    url.includes("/challenge") ||
    url.includes("checkpoint") ||
    url.includes("/accounts/suspended") ||
    url.includes("captcha") ||
    url.includes("arkose")
  ) {
    return "Instagram requested a security checkpoint or CAPTCHA verification.";
  }

  const found = await page.evaluate(() => {
    const hasCaptchaIframe = Boolean(
      document.querySelector(
        'iframe[src*="recaptcha"], iframe[src*="arkose"], iframe[src*="captcha"], #arkose',
      ),
    );
    if (hasCaptchaIframe) return "Instagram showed a CAPTCHA challenge.";

    const bodyText = (document.body?.innerText || "").toLowerCase();
    if (
      bodyText.includes("suspicious login attempt") ||
      bodyText.includes("we detected an unusual login attempt") ||
      bodyText.includes("help us confirm you own this account") ||
      bodyText.includes("confirm you're human") ||
      bodyText.includes("confirm that you're not a robot") ||
      bodyText.includes("your account has been suspended")
    ) {
      return "Instagram asked to verify this login in its app or security challenge.";
    }
    return null;
  }).catch(() => null);

  return found;
}

async function readLoginErrorText(page) {
  return page.evaluate(() => {
    const selectors = [
      "#slfErrorAlert",
      '[data-testid="login-error-message"]',
      '[role="alert"]',
    ];
    for (const selector of selectors) {
      const el = document.querySelector(selector);
      const text = el?.textContent?.trim();
      if (text && text.length > 4) return text;
    }
    const bodyText = (document.body?.innerText || "").toLowerCase();
    const knownPhrases = [
      "sorry, your password was incorrect",
      "the password that you've entered is incorrect",
      "the username you entered doesn't belong to an account",
      "the email address or mobile number you entered isn't connected to an account",
      "we couldn't connect to instagram",
      "there was a problem logging you into instagram",
      "the login information you entered is incorrect",
      "please check the security code and try again",
      "that code didn't work",
      "the code you entered is incorrect",
      "code is incorrect",
      "this code is no longer valid",
      "please wait a few minutes before you try again",
    ];
    for (const phrase of knownPhrases) {
      if (bodyText.includes(phrase)) {
        return phrase.charAt(0).toUpperCase() + phrase.slice(1) + ".";
      }
    }
    return null;
  }).catch(() => null);
}

function extractTwoFactorPromptText(bodyText = "") {
  const normalized = String(bodyText || "").replace(/\s+/g, " ").trim();
  if (!normalized) return null;
  const patterns = [
    /(check your whatsapp messages[^]*?enter the code we sent to[^.]{0,120}\.?)/i,
    /(enter the \d+-digit code[^.]{0,140}\.?)/i,
    /(enter the code we sent to[^.]{0,140}\.?)/i,
    /(check your notifications on another device[^.]{0,140}\.?)/i,
    /(open your authentication app[^.]{0,140}\.?)/i,
    /(enter a \d+-digit login code[^.]{0,140}\.?)/i,
  ];
  for (const pattern of patterns) {
    const match = normalized.match(pattern);
    if (match?.[1]) {
      return match[1].replace(/\s+/g, " ").trim().replace(/\.?$/, ".");
    }
  }
  return null;
}

async function findTwoFactorCodeInput(page) {
  const found = await page
    .evaluate((selectors) => {
      const isVisible = (el) => {
        if (!el || !el.isConnected) return false;
        const style = window.getComputedStyle(el);
        if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) {
          return false;
        }
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      };
      for (const el of document.querySelectorAll("[data-leadglut-ig-2fa-input]")) {
        el.removeAttribute("data-leadglut-ig-2fa-input");
      }
      const isAllowedCodeField = (el) => {
        if (!isVisible(el) || el.disabled) return false;
        const type = String(el.type || "").toLowerCase();
        if (["hidden", "password", "email", "checkbox", "radio", "submit", "button"].includes(type)) {
          return false;
        }
        const hint = `${el.name || ""} ${el.getAttribute("aria-label") || ""} ${el.getAttribute("placeholder") || ""}`.toLowerCase();
        if (hint.includes("search") || hint.includes("username") || hint.includes("password") || hint.includes("email")) {
          return false;
        }
        return true;
      };
      for (const selector of selectors) {
        const matches = document.querySelectorAll(selector);
        for (const el of matches) {
          if (!isAllowedCodeField(el)) continue;
          el.setAttribute("data-leadglut-ig-2fa-input", "1");
          return true;
        }
      }
      const urlLower = String(window.location.href || "").toLowerCase();
      if (
        urlLower.includes("two_factor") ||
        urlLower.includes("two_step") ||
        urlLower.includes("auth_platform") ||
        urlLower.includes("codeentry")
      ) {
        const fallbackInputs = document.querySelectorAll(
          'input[type="text"], input[type="tel"], input[type="number"], input:not([type])',
        );
        for (const el of fallbackInputs) {
          if (!isAllowedCodeField(el)) continue;
          el.setAttribute("data-leadglut-ig-2fa-input", "1");
          return true;
        }
      }
      return false;
    }, TWO_FACTOR_CODE_SELECTORS)
    .catch(() => false);
  if (!found) return null;
  return page.$('[data-leadglut-ig-2fa-input="1"]');
}

async function inspectTwoFactorPrompt(page) {
  let codeInput = await findTwoFactorCodeInput(page);
  let snapshot = await page
    .evaluate(() => ({
      url: window.location.href || "",
      bodyText: (document.body?.innerText || "").slice(0, 1200),
    }))
    .catch(() => ({ url: page.url() || "", bodyText: "" }));

  const urlLower = String(snapshot.url || "").toLowerCase();
  const isTwoFactorRoute =
    urlLower.includes("two_factor") ||
    urlLower.includes("two_step") ||
    urlLower.includes("auth_platform") ||
    urlLower.includes("codeentry");

  if (isTwoFactorRoute && !codeInput) {
    // Allow Meta's React SPA brief time to mount the WhatsApp/SMS/Authenticator prompt and code input
    for (let attempt = 0; attempt < 4; attempt += 1) {
      await delay(650);
      codeInput = await findTwoFactorCodeInput(page);
      snapshot = await page
        .evaluate(() => ({
          url: window.location.href || "",
          bodyText: (document.body?.innerText || "").slice(0, 1200),
        }))
        .catch(() => ({ url: page.url() || "", bodyText: "" }));
      if (codeInput || extractTwoFactorPromptText(snapshot.bodyText)) break;
    }
  }

  const classified = classifyTwoFactorState({
    url: snapshot.url,
    hasCodeInput: Boolean(codeInput),
    bodyText: snapshot.bodyText,
  });
  return {
    ...classified,
    promptMessage: classified.twoFactor ? extractTwoFactorPromptText(snapshot.bodyText) : null,
  };
}

async function isTwoFactorPrompt(page) {
  const state = await inspectTwoFactorPrompt(page);
  return state.twoFactor;
}

async function extractLoggedInHandle(page, fallbackHandle = "") {
  const readFromCurrentDom = async () =>
    page.evaluate((reserved) => {
      const reservedSet = new Set(reserved);
      const links = Array.from(document.querySelectorAll('nav a[href^="/"], aside a[href^="/"], a[role="link"][href^="/"]'));
      for (const link of links) {
        const href = link.getAttribute("href") || "";
        const match = href.match(/^\/([a-zA-Z0-9._]{1,30})\/?$/);
        if (!match) continue;
        const slug = match[1].toLowerCase();
        if (!reservedSet.has(slug)) {
          const text = (link.textContent || "").toLowerCase();
          const ariaLabel = (link.getAttribute("aria-label") || "").toLowerCase();
          if (text.includes("profile") || ariaLabel.includes("profile") || link.querySelector("img")) {
            return slug;
          }
        }
      }
      return null;
    }, [...RESERVED_IG_HANDLES]).catch(() => null);

  let detected = await readFromCurrentDom();
  if (!detected && !sanitizeTargetHandle(fallbackHandle)) {
    await page.goto("https://www.instagram.com/", { waitUntil: "domcontentloaded", timeout: 15_000 }).catch(() => undefined);
    await delay(1000);
    await dismissBenignDialogs(page);
    detected = await readFromCurrentDom();
    if (!detected) {
      detected = await page
        .evaluate(async () => {
          try {
            const res = await fetch("/api/v1/accounts/current_user/?edit=true", {
              headers: { "X-Requested-With": "XMLHttpRequest", "X-IG-App-ID": "936619743392459" },
            });
            if (!res.ok) return null;
            const data = await res.json();
            return data?.user?.username || null;
          } catch {
            return null;
          }
        })
        .catch(() => null);
    }
    if (!detected) {
      await page.goto("https://www.instagram.com/accounts/edit/", { waitUntil: "domcontentloaded", timeout: 12_000 }).catch(() => undefined);
      await delay(800);
      detected = await page
        .evaluate(() => {
          const userField = document.querySelector('input[name="username"], input[aria-label*="Username" i]');
          return userField && typeof userField.value === "string" ? userField.value.trim() : null;
        })
        .catch(() => null);
    }
  }

  return sanitizeTargetHandle(detected) || sanitizeTargetHandle(fallbackHandle) || "";
}

async function checkPostLoginSnapshot(page) {
  const hasSessionCookie = await hasAuthenticatedCookie(page);
  const pageState = await page
    .evaluate((passwordSelectors) => {
      const hasLoginForm = passwordSelectors.some((selector) => {
        const el = document.querySelector(selector);
        if (!el) return false;
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      });
      const hasLoggedInShell = Boolean(
        document.querySelector('a[href="/direct/inbox/"], svg[aria-label="Home"], a[href="/"] svg, nav a[href^="/explore"]'),
      );
      return {
        url: window.location.href || "",
        hasLoginForm,
        hasLoggedInShell,
        bodyText: (document.body?.innerText || "").slice(0, 800),
      };
    }, LOGIN_PASSWORD_SELECTORS)
    .catch(() => ({ url: page.url() || "", hasLoginForm: false, hasLoggedInShell: false, bodyText: "" }));

  return classifyPostLoginState({
    url: pageState.url,
    hasSessionCookie,
    hasLoginForm: pageState.hasLoginForm,
    hasLoggedInShell: pageState.hasLoggedInShell,
    bodyText: pageState.bodyText,
  });
}

async function waitForInstagramAuthResolution(page, timeoutMs = 40_000, { ignoreTwoFactorDuringWait = false } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const challenge = await detectChallengeOrCaptcha(page);
    if (challenge) {
      return { outcome: "checkpoint", message: challenge };
    }
    if (!ignoreTwoFactorDuringWait) {
      const twoFactorState = await inspectTwoFactorPrompt(page);
      if (twoFactorState.twoFactor) {
        return {
          outcome: "two_factor",
          twoFactorMethod: twoFactorState.method,
          promptMessage: twoFactorState.promptMessage || null,
        };
      }
    }
    const errText = await readLoginErrorText(page);
    if (errText) {
      return { outcome: "error", message: errText };
    }
    const postLogin = await checkPostLoginSnapshot(page);
    if (postLogin.authenticated) {
      return { outcome: "authenticated" };
    }
    await delay(500);
  }

  // Final recovery check in case sessionid was set before URL finished navigating
  if (await hasAuthenticatedCookie(page)) {
    await page.goto("https://www.instagram.com/", { waitUntil: "domcontentloaded", timeout: 14_000 }).catch(() => undefined);
    await dismissBenignDialogs(page);
    const challengeAfterNav = await detectChallengeOrCaptcha(page);
    if (challengeAfterNav) {
      return { outcome: "checkpoint", message: challengeAfterNav };
    }
    const twoFactorAfterNav = await inspectTwoFactorPrompt(page);
    if (twoFactorAfterNav.twoFactor) {
      return { outcome: "two_factor", twoFactorMethod: twoFactorAfterNav.method };
    }
    const postLoginAfterNav = await checkPostLoginSnapshot(page);
    if (postLoginAfterNav.authenticated) {
      return { outcome: "authenticated" };
    }
  }

  if (ignoreTwoFactorDuringWait) {
    const stillTwoFactor = await inspectTwoFactorPrompt(page);
    if (stillTwoFactor.twoFactor) {
      return {
        outcome: "two_factor",
        twoFactorMethod: stillTwoFactor.method,
        promptMessage: stillTwoFactor.promptMessage || null,
      };
    }
  }

  return {
    outcome: "timeout",
    message: "Instagram login timed out while waiting for verification. Verify your ID & password, check any prompt on Instagram, and try again.",
  };
}

async function clearAndTypeField(page, elementHandle, text) {
  const expected = String(text ?? "");
  await elementHandle.click({ clickCount: 1 }).catch(() => undefined);
  await page.evaluate((el) => {
    if (!el || !el.isConnected) return;
    el.scrollIntoView?.({ block: "center", inline: "center", behavior: "instant" });
    el.focus?.();
  }, elementHandle).catch(() => undefined);
  await delay(60);

  const clearExisting = async () => {
    const existingLength = await page
      .evaluate((el) => (typeof el?.value === "string" ? el.value.length : 0), elementHandle)
      .catch(() => 0);
    if (existingLength > 0) {
      await elementHandle.click({ clickCount: 3 }).catch(() => undefined);
      await page.evaluate((el) => {
        if (typeof el?.setSelectionRange === "function") {
          el.setSelectionRange(0, el.value.length);
        } else if (typeof el?.select === "function") {
          el.select();
        }
      }, elementHandle).catch(() => undefined);
      await page.keyboard.press("Backspace").catch(() => undefined);
      const remainingLength = await page
        .evaluate((el) => (typeof el?.value === "string" ? el.value.length : 0), elementHandle)
        .catch(() => 0);
      if (remainingLength > 0) {
        await page.keyboard.press("End").catch(() => undefined);
        for (let i = 0; i < remainingLength; i += 1) {
          await page.keyboard.press("Backspace").catch(() => undefined);
        }
      }
    }
  };

  await clearExisting();
  await elementHandle.type(expected, { delay: 25 });
  await delay(80);

  const actualValue = await page
    .evaluate((el) => (typeof el?.value === "string" ? el.value : ""), elementHandle)
    .catch(() => "");
  if (actualValue !== expected) {
    // Fallback for React controlled inputs when partial autofill/focus race occurred
    await elementHandle.click({ clickCount: 1 }).catch(() => undefined);
    await page.evaluate((el, val) => {
      if (!el || !el.isConnected) return;
      el.focus?.();
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement?.prototype || {}, "value")?.set;
      if (setter) {
        setter.call(el, val);
      } else {
        el.value = val;
      }
      el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: val }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    }, elementHandle, expected).catch(() => undefined);
  }
}

function isElementClickFailure(error) {
  const message = String(error?.message || error || "");
  return /not clickable|not an Element|detached from document|Execution context was destroyed|Cannot read properties of null/i.test(message);
}

async function safeClickMarkedElement(
  page,
  selector,
  { dismissOverlays = true, formSubmitFallback = false, enterKeyFallback = false } = {},
) {
  const readClickableBox = async () =>
    page.evaluate((sel) => {
      const candidates = Array.from(document.querySelectorAll(sel));
      for (const el of candidates) {
        if (!el || !el.isConnected) continue;
        const style = window.getComputedStyle(el);
        if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) continue;
        el.scrollIntoView?.({ block: "center", inline: "center", behavior: "instant" });
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) continue;
        const cx = rect.left + rect.width / 2;
        const cy = rect.top + rect.height / 2;
        const topEl = document.elementFromPoint(cx, cy);
        const blockedByOverlay = Boolean(topEl && topEl !== el && !el.contains(topEl) && !topEl.contains(el));
        return { found: true, x: cx, y: cy, blockedByOverlay };
      }
      return { found: false, x: 0, y: 0, blockedByOverlay: false };
    }, selector).catch(() => ({ found: false, x: 0, y: 0, blockedByOverlay: false }));

  let box = await readClickableBox();
  if (box.found && box.blockedByOverlay && dismissOverlays) {
    await dismissBenignDialogs(page).catch(() => undefined);
    await delay(300);
    box = await readClickableBox();
  }

  let clicked = false;
  if (box.found && !box.blockedByOverlay) {
    const handle = await page.$(selector).catch(() => null);
    if (handle) {
      try {
        await handle.click({ delay: 20 });
        clicked = true;
      } catch (error) {
        if (!isElementClickFailure(error)) {
          // Try coordinate + DOM fallback before giving up
        }
      }
    }
    if (!clicked) {
      try {
        await page.mouse.move(box.x, box.y);
        await page.mouse.click(box.x, box.y, { delay: 20 });
        clicked = true;
      } catch {
        // Fallback to DOM click below
      }
    }
  }

  if (!clicked) {
    clicked = await page.evaluate((sel, submitFallback) => {
      const candidates = Array.from(document.querySelectorAll(sel));
      for (const el of candidates) {
        if (!el || !el.isConnected) continue;
        el.scrollIntoView?.({ block: "center", inline: "center", behavior: "instant" });
        el.focus?.();
        for (const eventName of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) {
          el.dispatchEvent(new MouseEvent(eventName, { bubbles: true, cancelable: true, view: window }));
        }
        if (typeof el.click === "function") el.click();
        if (submitFallback) {
          const form = el.closest("form");
          if (form && typeof form.requestSubmit === "function") {
            form.requestSubmit(el instanceof HTMLButtonElement || el instanceof HTMLInputElement ? el : undefined);
          }
        }
        return true;
      }
      return false;
    }, selector, formSubmitFallback).catch(() => false);
  }

  if (!clicked && enterKeyFallback) {
    await page.keyboard.press("Enter").catch(() => undefined);
    return true;
  }
  return clicked;
}

async function waitForInstagramLoginForm(
  page,
  { timeoutMs = 28_000, allowAlreadyAuthenticated = true } = {},
) {
  const startedAt = Date.now();
  const deadline = startedAt + timeoutMs;
  let lastActionKey = "";
  let lastActionAt = 0;

  while (Date.now() < deadline) {
    const challenge = await detectChallengeOrCaptcha(page);
    if (challenge) {
      return { status: "checkpoint", message: challenge };
    }
    if (await isTwoFactorPrompt(page)) {
      return { status: "two_factor" };
    }

    const domState = await page.evaluate(
      ({ usernameSelectors, passwordSelectors, consentTexts, switchTexts }) => {
        const isVisible = (el) => {
          if (!el) return false;
          const style = window.getComputedStyle(el);
          if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) {
            return false;
          }
          const rect = el.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0;
        };

        for (const tagged of document.querySelectorAll("[data-leadglut-ig-user], [data-leadglut-ig-pass]")) {
          tagged.removeAttribute("data-leadglut-ig-user");
          tagged.removeAttribute("data-leadglut-ig-pass");
        }

        const findFirstVisible = (selectors) => {
          for (const selector of selectors) {
            const matches = document.querySelectorAll(selector);
            for (const candidate of matches) {
              if (isVisible(candidate) && !candidate.disabled) {
                return candidate;
              }
            }
          }
          return null;
        };

        let passEl = findFirstVisible(passwordSelectors);
        let userEl = findFirstVisible(usernameSelectors);

        if (!userEl && passEl) {
          const scope = passEl.closest("form") || document;
          const fallbacks = scope.querySelectorAll('input[type="text"], input[type="email"], input:not([type])');
          for (const candidate of fallbacks) {
            if (!isVisible(candidate) || candidate.disabled || candidate === passEl) continue;
            const hint = `${candidate.name || ""} ${candidate.getAttribute("aria-label") || ""} ${candidate.getAttribute("placeholder") || ""}`.toLowerCase();
            if (!hint.includes("search")) {
              userEl = candidate;
              break;
            }
          }
        }

        const consentSet = new Set(consentTexts);
        const switchSet = new Set(switchTexts);
        const rawButtons = Array.from(document.querySelectorAll("button, [role='button'], a[role='button']"));
        let actionToClick = null;

        for (const button of rawButtons) {
          if (!isVisible(button) || button.disabled || button.getAttribute("aria-disabled") === "true") continue;
          const text = (button.textContent || "").replace(/\s+/g, " ").trim().toLowerCase();
          if (consentSet.has(text)) {
            actionToClick = { kind: "consent", text, element: button };
            break;
          }
        }

        if (!actionToClick && (!userEl || !passEl)) {
          for (const button of rawButtons) {
            if (!isVisible(button) || button.disabled || button.getAttribute("aria-disabled") === "true") continue;
            const text = (button.textContent || "").replace(/\s+/g, " ").trim().toLowerCase();
            if (switchSet.has(text)) {
              actionToClick = { kind: "switch", text, element: button };
              break;
            }
          }
        }

        if (!actionToClick && !userEl && !passEl) {
          for (const button of rawButtons) {
            if (!isVisible(button) || button.disabled || button.getAttribute("aria-disabled") === "true") continue;
            const text = (button.textContent || "").replace(/\s+/g, " ").trim().toLowerCase();
            if (text === "log in" || text === "sign in") {
              actionToClick = { kind: "open_login", text, element: button };
              break;
            }
          }
        }

        if (userEl && passEl && (!actionToClick || actionToClick.kind !== "consent")) {
          userEl.setAttribute("data-leadglut-ig-user", "1");
          passEl.setAttribute("data-leadglut-ig-pass", "1");
          return { found: true };
        }

        const heading =
          (document.querySelector("h1, h2, [role='heading']")?.textContent || "").replace(/\s+/g, " ").trim() ||
          document.title ||
          "";

        return {
          found: false,
          action: actionToClick
            ? (() => {
                actionToClick.element.setAttribute("data-leadglut-ig-action", "1");
                return { kind: actionToClick.kind, text: actionToClick.text };
              })()
            : null,
          heading: heading.slice(0, 120),
          url: window.location.href,
        };
      },
      {
        usernameSelectors: LOGIN_USERNAME_SELECTORS,
        passwordSelectors: LOGIN_PASSWORD_SELECTORS,
        consentTexts: [...LOGIN_CONSENT_BUTTON_TEXTS],
        switchTexts: [...LOGIN_SWITCH_BUTTON_TEXTS],
      },
    ).catch(() => ({ found: false, action: null, heading: "", url: page.url() || "" }));

    if (domState.found) {
      const usernameInput = await page.$('[data-leadglut-ig-user="1"]');
      const passwordInput = await page.$('[data-leadglut-ig-pass="1"]');
      if (usernameInput && passwordInput) {
        return { status: "form", usernameInput, passwordInput };
      }
    }

    if (domState.action) {
      const actionKey = `${domState.action.kind}:${domState.action.text}:${domState.url}`;
      if (actionKey !== lastActionKey || Date.now() - lastActionAt > 2500) {
        const clickedAction = await safeClickMarkedElement(page, '[data-leadglut-ig-action="1"]', {
          dismissOverlays: false,
        }).catch(() => false);
        if (clickedAction) {
          lastActionKey = actionKey;
          lastActionAt = Date.now();
          await delay(1100);
          continue;
        }
      }
    }

    if (allowAlreadyAuthenticated && Date.now() - startedAt > 3000) {
      const hasSession = await hasAuthenticatedCookie(page);
      const currentUrl = (page.url() || "").toLowerCase();
      if (hasSession && !currentUrl.includes("/accounts/login") && !currentUrl.includes("two_factor")) {
        return { status: "already_authenticated" };
      }
    }

    await delay(500);
  }

  const finalSnapshot = await page
    .evaluate(() => ({
      title: document.title || "",
      heading: (document.querySelector("h1, h2, [role='heading']")?.textContent || "").replace(/\s+/g, " ").trim(),
      bodySnippet: (document.body?.innerText || "").replace(/\s+/g, " ").trim().slice(0, 180),
    }))
    .catch(() => ({ title: "", heading: "", bodySnippet: "" }));

  return {
    status: "timeout",
    snapshot: finalSnapshot,
  };
}

async function trySwitchTwoFactorToCodeInput(page) {
  const clickedOtherWay = await page
    .evaluate(() => {
      const isVisible = (el) => {
        if (!el || !el.isConnected) return false;
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      };
      for (const el of document.querySelectorAll("[data-leadglut-ig-try-other]")) {
        el.removeAttribute("data-leadglut-ig-try-other");
      }
      const candidates = Array.from(document.querySelectorAll("button, a, [role='button']"));
      const tryOther = candidates.find((el) => {
        if (!isVisible(el)) return false;
        const text = (el.textContent || "").replace(/\s+/g, " ").trim().toLowerCase();
        return text.includes("try another way") || text.includes("use another method");
      });
      if (tryOther) {
        tryOther.setAttribute("data-leadglut-ig-try-other", "1");
        return true;
      }
      return false;
    })
    .catch(() => false);

  if (!clickedOtherWay) return null;
  await safeClickMarkedElement(page, '[data-leadglut-ig-try-other="1"]', { dismissOverlays: false }).catch(() => false);
  await delay(1400);

  let input = await findTwoFactorCodeInput(page);
  if (input) return input;

  const pickedMethod = await page
    .evaluate(() => {
      const isVisible = (el) => {
        if (!el || !el.isConnected) return false;
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      };
      for (const el of document.querySelectorAll("[data-leadglut-ig-2fa-method], [data-leadglut-ig-2fa-continue]")) {
        el.removeAttribute("data-leadglut-ig-2fa-method");
        el.removeAttribute("data-leadglut-ig-2fa-continue");
      }
      const items = Array.from(document.querySelectorAll("button, label, [role='button'], [role='radio'], div"));
      const preferred = ["authentication app", "text message", "sms", "backup code"];
      for (const phrase of preferred) {
        const match = items.find((el) => {
          if (!isVisible(el)) return false;
          const text = (el.textContent || "").replace(/\s+/g, " ").trim().toLowerCase();
          return text.includes(phrase) && text.length < 80;
        });
        if (match) {
          match.setAttribute("data-leadglut-ig-2fa-method", "1");
          break;
        }
      }
      const continueBtn = Array.from(document.querySelectorAll("button, [role='button']")).find((el) => {
        if (!isVisible(el)) return false;
        const text = (el.textContent || "").replace(/\s+/g, " ").trim().toLowerCase();
        return text === "continue" || text === "next";
      });
      if (continueBtn) continueBtn.setAttribute("data-leadglut-ig-2fa-continue", "1");
      return Boolean(document.querySelector('[data-leadglut-ig-2fa-method="1"]'));
    })
    .catch(() => false);

  if (pickedMethod) {
    await safeClickMarkedElement(page, '[data-leadglut-ig-2fa-method="1"]', { dismissOverlays: false }).catch(() => false);
    await delay(300);
    await safeClickMarkedElement(page, '[data-leadglut-ig-2fa-continue="1"]', { dismissOverlays: false }).catch(() => false);
    await delay(1400);
    input = await findTwoFactorCodeInput(page);
  }
  return input;
}

async function loginInstagramAccount({
  uid,
  authRoot,
  mongoose,
  loginId,
  password,
  twoFactorCode = "",
  checkTwoFactorApproval = false,
  fallbackHandle = "",
}) {
  return withUserLock(uid, async () => {
    const inferredFallbackHandle =
      fallbackHandle ||
      (!String(loginId || "").includes("@") || String(loginId || "").startsWith("@")
        ? sanitizeTargetHandle(loginId)
        : "");

    const pending = pendingTwoFactorSessions.get(uid);
    if ((twoFactorCode || checkTwoFactorApproval) && pending?.page && !pending.page.isClosed()) {
      clearTimeout(pending.timeout);
      pendingTwoFactorSessions.delete(uid);
      const { browser, page, twoFactorContext } = pending;
      let keepPendingBrowser = false;
      try {
        const preCheck = await checkPostLoginSnapshot(page);
        let resolved;
        if (preCheck.authenticated) {
          resolved = { outcome: "authenticated" };
        } else if (twoFactorCode && twoFactorContext?.mode === "ajax") {
          resolved = await submitClassicWebTwoFactorAjax(page, twoFactorContext, twoFactorCode);
          if (resolved.outcome === "error") {
            keepPendingBrowser = true;
            const timeout = setTimeout(() => {
              void closePendingTwoFactor(uid);
            }, 180_000);
            timeout.unref?.();
            pendingTwoFactorSessions.set(uid, { browser, page, timeout, twoFactorContext });
            throw httpError(
              resolved.message || "Invalid 2FA code. Enter the latest 6-digit code and try again.",
              400,
              false,
              { authState: "requires_2fa", requiresTwoFactor: true },
            );
          }
          if (resolved.outcome === "authenticated") {
            await page.goto("https://www.instagram.com/", { waitUntil: "domcontentloaded", timeout: 15_000 }).catch(() => undefined);
          }
        } else if (twoFactorCode) {
          let codeInput = await findTwoFactorCodeInput(page);
          if (!codeInput) {
            codeInput = await trySwitchTwoFactorToCodeInput(page);
          }
          if (!codeInput) {
            throw httpError("The 2FA prompt expired. Please click Login & connect again.", 409, false);
          }
          await clearAndTypeField(page, codeInput, String(twoFactorCode).trim());
          await page.evaluate(() => {
            const isVisible = (el) => {
              if (!el || !el.isConnected) return false;
              const style = window.getComputedStyle(el);
              if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) return false;
              const rect = el.getBoundingClientRect();
              return rect.width > 0 && rect.height > 0;
            };
            const trustCheckbox = Array.from(document.querySelectorAll('input[type="checkbox"]')).find(
              (cb) => isVisible(cb) && !cb.checked,
            );
            if (trustCheckbox) {
              trustCheckbox.click();
            }
            for (const el of document.querySelectorAll("[data-leadglut-ig-2fa-submit]")) {
              el.removeAttribute("data-leadglut-ig-2fa-submit");
            }
            const buttons = Array.from(
              document.querySelectorAll('button, input[type="submit"], [role="button"]'),
            ).filter((btn) => isVisible(btn) && !btn.disabled && btn.getAttribute("aria-disabled") !== "true");
            const submit =
              buttons.find((b) => {
                const text = (b.textContent || b.value || "").replace(/\s+/g, " ").trim().toLowerCase();
                return (
                  text.includes("confirm") ||
                  text.includes("continue") ||
                  text.includes("submit") ||
                  text.includes("verify") ||
                  text === "next"
                ) && !text.includes("try another") && !text.includes("resend");
              }) ||
              buttons.find((b) => String(b.type || "").toLowerCase() === "submit");
            if (submit) submit.setAttribute("data-leadglut-ig-2fa-submit", "1");
          });
          await safeClickMarkedElement(page, '[data-leadglut-ig-2fa-submit="1"]', {
            dismissOverlays: false,
            formSubmitFallback: true,
            enterKeyFallback: true,
          });
          await delay(1200);
          resolved = await waitForInstagramAuthResolution(page, 20_000, { ignoreTwoFactorDuringWait: true });
        } else {
          resolved = await waitForInstagramAuthResolution(page, 12_000, { ignoreTwoFactorDuringWait: true });
          if (resolved.outcome === "two_factor") {
            keepPendingBrowser = true;
            const timeout = setTimeout(() => {
              void closePendingTwoFactor(uid);
            }, 180_000);
            timeout.unref?.();
            pendingTwoFactorSessions.set(uid, { browser, page, timeout });
            return {
              ok: false,
              requiresTwoFactor: true,
              twoFactorMethod: resolved.twoFactorMethod || "approval",
              authState: "requires_2fa",
              message: "Still waiting for login approval on your Instagram app, or enter the 6-digit 2FA code below.",
            };
          }
        }

        if (resolved.outcome === "error" || (twoFactorCode && resolved.outcome === "two_factor")) {
          if (await isTwoFactorPrompt(page)) {
            keepPendingBrowser = true;
            const timeout = setTimeout(() => {
              void closePendingTwoFactor(uid);
            }, 180_000);
            timeout.unref?.();
            pendingTwoFactorSessions.set(uid, { browser, page, timeout });
          }
          throw httpError(
            resolved.message || "Invalid 2FA code. Enter the latest 6-digit code and try again.",
            400,
            false,
            { authState: keepPendingBrowser ? "requires_2fa" : "disconnected", requiresTwoFactor: keepPendingBrowser },
          );
        }

        if (resolved.outcome !== "authenticated") {
          const authState = resolved.outcome === "checkpoint" ? "checkpoint" : "disconnected";
          throw httpError(
            resolved.message || "Instagram 2FA verification failed.",
            resolved.outcome === "checkpoint" ? 409 : 400,
            false,
            { authState },
          );
        }
        await dismissBenignDialogs(page);
        await delay(1000);
        await dismissBenignDialogs(page);
        const handle = await extractLoggedInHandle(page, inferredFallbackHandle);
        if (!handle) {
          throw httpError("Signed in, but could not determine your Instagram handle. Include your @username once and retry.", 400, false);
        }
        await saveSessionCookies(mongoose, uid, page, {
          linked: true,
          authState: "connected",
          handle,
          loginId,
        });
        return {
          ok: true,
          authState: "connected",
          handle,
          displayHandle: `@${handle}`,
          profileUrl: `https://www.instagram.com/${handle}/`,
        };
      } finally {
        if (!keepPendingBrowser) {
          await browser.close().catch(() => undefined);
        }
      }
    }

    await closePendingTwoFactor(uid);
    const col = instagramSessionsCollection(mongoose);
    const existingDoc = col ? await col.findOne({ _id: uid }).catch(() => null) : null;
    const switchingAccount =
      Boolean(existingDoc?.loginId && loginId) &&
      String(existingDoc.loginId).trim().toLowerCase() !== String(loginId).trim().toLowerCase();
    const shouldReuseSession = Boolean(existingDoc?.linked === true && !switchingAccount);
    if (!shouldReuseSession) {
      fs.rmSync(igSessionDir(authRoot, uid), { recursive: true, force: true });
    }

    const { browser, page } = await launchInstagramPage(authRoot, uid);
    let keepBrowserOpenFor2FA = false;
    try {
      if (shouldReuseSession) {
        await restoreCookiesToPage(mongoose, uid, page);
      }

      const navResult = await navigateToInstagramLogin(page);
      if (!navResult.ok) {
        const failure = describeInstagramLoadFailure(navResult);
        throw httpError(failure.message, failure.status, failure.retryable);
      }
      await dismissBenignDialogs(page);

      const formResult = await waitForInstagramLoginForm(page, {
        timeoutMs: 26_000,
        allowAlreadyAuthenticated: shouldReuseSession,
      });

      if (formResult.status === "checkpoint") {
        throw httpError(
          `${formResult.message} Complete verification directly on Instagram first, then reconnect.`,
          409,
          false,
          { authState: "checkpoint" },
        );
      }

      if (formResult.status === "two_factor") {
        keepBrowserOpenFor2FA = true;
        const timeout = setTimeout(() => {
          void closePendingTwoFactor(uid);
        }, 180_000);
        timeout.unref?.();
        pendingTwoFactorSessions.set(uid, { browser, page, timeout });
        const twoFactorState = await inspectTwoFactorPrompt(page).catch(() => ({ method: "code" }));
        return {
          ok: false,
          requiresTwoFactor: true,
          twoFactorMethod: twoFactorState.method || "code",
          authState: "requires_2fa",
          message:
            twoFactorState.promptMessage ||
            (twoFactorState.method === "approval"
              ? "Approve the login notification in your Instagram app, or enter a 6-digit 2FA / backup code below."
              : "Enter the 6-digit 2FA security code from Instagram (WhatsApp / SMS / Authenticator app) to finish logging in."),
        };
      }

      if (formResult.status === "already_authenticated") {
        await dismissBenignDialogs(page);
        const handle = await extractLoggedInHandle(page, inferredFallbackHandle || existingDoc?.handle);
        if (handle) {
          await saveSessionCookies(mongoose, uid, page, {
            linked: true,
            authState: "connected",
            handle,
            loginId,
          });
          return {
            ok: true,
            authState: "connected",
            handle,
            displayHandle: `@${handle}`,
            profileUrl: `https://www.instagram.com/${handle}/`,
          };
        }
      }

      if (formResult.status !== "form" || !formResult.usernameInput || !formResult.passwordInput) {
        const failure = describeInstagramLoadFailure({ snapshot: formResult.snapshot });
        throw httpError(failure.message, failure.status, failure.retryable);
      }

      await clearAndTypeField(page, formResult.usernameInput, String(loginId).trim());
      await clearAndTypeField(page, formResult.passwordInput, String(password));

      // Wait briefly for Meta/Instagram React validation to enable the visible Log in control
      const submitDeadline = Date.now() + 2_500;
      let submitMarked = false;
      while (Date.now() < submitDeadline) {
        submitMarked = await page.evaluate(() => {
          const isVisible = (el) => {
            if (!el || !el.isConnected) return false;
            const style = window.getComputedStyle(el);
            if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) {
              return false;
            }
            const rect = el.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0;
          };
          for (const el of document.querySelectorAll("[data-leadglut-ig-submit]")) {
            el.removeAttribute("data-leadglut-ig-submit");
          }
          const candidates = Array.from(
            document.querySelectorAll('button, input[type="submit"], input[type="button"], [role="button"]'),
          ).filter((btn) => isVisible(btn) && !btn.disabled && btn.getAttribute("aria-disabled") !== "true");
          const submit =
            candidates.find((btn) => {
              const text = (btn.textContent || btn.value || "").replace(/\s+/g, " ").trim().toLowerCase();
              return text === "log in" || text === "sign in";
            }) ||
            candidates.find((btn) => {
              const text = (btn.textContent || btn.value || "").replace(/\s+/g, " ").trim().toLowerCase();
              return String(btn.type || "").toLowerCase() === "submit" && text !== "log in with facebook";
            }) ||
            candidates.find((btn) => String(btn.type || "").toLowerCase() === "submit");
          if (submit) {
            submit.setAttribute("data-leadglut-ig-submit", "1");
            return true;
          }
          return false;
        }).catch(() => false);
        if (submitMarked) break;
        await delay(150);
      }

      const clickedSubmit = await safeClickMarkedElement(page, '[data-leadglut-ig-submit="1"]', {
        formSubmitFallback: true,
        enterKeyFallback: true,
      });
      if (!clickedSubmit) {
        await page.keyboard.press("Enter").catch(() => undefined);
      }

      let resolved = await waitForInstagramAuthResolution(page, 22_000);
      if (resolved.outcome !== "authenticated" && resolved.outcome !== "two_factor" && resolved.outcome !== "checkpoint") {
        // Fallback cleanly to Instagram's classic web AJAX login when Meta CAA web login rejects/stalls headless browsers
        const ajaxOutcome = await attemptClassicWebAjaxLogin(page, String(loginId).trim(), String(password));
        if (ajaxOutcome.outcome === "authenticated") {
          await page.goto("https://www.instagram.com/", { waitUntil: "domcontentloaded", timeout: 15_000 }).catch(() => undefined);
          resolved = { outcome: "authenticated" };
        } else if (ajaxOutcome.outcome === "two_factor") {
          keepBrowserOpenFor2FA = true;
          const timeout = setTimeout(() => {
            void closePendingTwoFactor(uid);
          }, 180_000);
          timeout.unref?.();
          pendingTwoFactorSessions.set(uid, {
            browser,
            page,
            timeout,
            twoFactorContext: ajaxOutcome.twoFactorContext,
          });
          return {
            ok: false,
            requiresTwoFactor: true,
            twoFactorMethod: ajaxOutcome.twoFactorMethod || "code",
            authState: "requires_2fa",
            message: ajaxOutcome.promptMessage,
          };
        } else if (ajaxOutcome.outcome === "checkpoint") {
          resolved = { outcome: "checkpoint", message: ajaxOutcome.message };
        } else if (ajaxOutcome.message && resolved.outcome === "timeout") {
          resolved = { outcome: "error", message: ajaxOutcome.message };
        }
      }

      if (resolved.outcome === "two_factor") {
        keepBrowserOpenFor2FA = true;
        const timeout = setTimeout(() => {
          void closePendingTwoFactor(uid);
        }, 180_000);
        timeout.unref?.();
        pendingTwoFactorSessions.set(uid, { browser, page, timeout });
        return {
          ok: false,
          requiresTwoFactor: true,
          twoFactorMethod: resolved.twoFactorMethod || "code",
          authState: "requires_2fa",
          message:
            resolved.promptMessage ||
            (resolved.twoFactorMethod === "approval"
              ? "Approve the login notification in your Instagram app, or enter a 6-digit 2FA / backup code below."
              : "Enter the 6-digit 2FA security code from Instagram (WhatsApp / SMS / Authenticator app) to finish logging in."),
        };
      }

      if (resolved.outcome === "checkpoint") {
        throw httpError(
          "Instagram asked for a security check / verification ('This Was Me' or CAPTCHA). Approve it directly on Instagram first, then click Login & connect again.",
          409,
          false,
          { authState: "checkpoint" },
        );
      }

      if (resolved.outcome !== "authenticated") {
        const rawErr = resolved.message || "Instagram login failed. Verify your username and password.";
        const hasProxy = Boolean(process.env.INSTAGRAM_PROXY_URL?.trim());
        if (!hasProxy && /incorrect/i.test(rawErr)) {
          console.warn("[ops] Instagram returned invalid credentials on direct server IP; consider setting INSTAGRAM_PROXY_URL for datacenter VMs.");
        }
        const enrichedErr = /incorrect/i.test(rawErr)
          ? hasProxy
            ? `${rawErr} Double-check your username & password, approve any recent login alert in your Instagram app, or switch to the Browser Session Cookie tab to connect without a password.`
            : `${rawErr} Meta frequently blocks password logins from automated cloud browsers even with the right password — switch to the "Browser session cookie" tab above to connect directly with your Chrome sessionid cookie (or approve any "This Was Me" prompt in the Instagram app).`
          : rawErr;
        throw httpError(enrichedErr, 400, false, { authState: "disconnected" });
      }

      await dismissBenignDialogs(page);
      await delay(1200);
      await dismissBenignDialogs(page);

      const handle = await extractLoggedInHandle(page, inferredFallbackHandle);
      if (!handle) {
        throw httpError(
          "Logged into Instagram, but could not verify the account handle. Enter your @username directly and retry.",
          400,
          false,
        );
      }

      await saveSessionCookies(mongoose, uid, page, {
        linked: true,
        authState: "connected",
        handle,
        loginId,
      });

      return {
        ok: true,
        authState: "connected",
        handle,
        displayHandle: `@${handle}`,
        profileUrl: `https://www.instagram.com/${handle}/`,
      };
    } finally {
      if (!keepBrowserOpenFor2FA) {
        await browser.close().catch(() => undefined);
      }
    }
  });
}

async function disconnectInstagramSession({ uid, authRoot, mongoose }) {
  return withUserLock(uid, async () => {
    await closePendingTwoFactor(uid);
    const col = instagramSessionsCollection(mongoose);
    if (col) {
      await col.deleteOne({ _id: uid }).catch(() => undefined);
    }
    const sessionDir = igSessionDir(authRoot, uid);
    cleanStaleBrowserLocks(sessionDir);
    fs.rmSync(sessionDir, { recursive: true, force: true });
    return { disconnected: true };
  });
}

/**
 * Parse a user-supplied `sessionid` string, Cookie header string, or Cookie-Editor
 * JSON export into sanitized Puppeteer cookies scoped strictly to Instagram.
 */
function parseInstagramSessionCookiesInput(rawInput) {
  const raw = String(rawInput || "").trim();
  if (!raw) {
    throw httpError("Paste your Instagram sessionid cookie value or exported cookie JSON.", 400, false);
  }

  const normalizeEntry = (entry) => {
    const name = String(entry?.name || "").trim();
    const value = String(entry?.value || "").trim();
    if (!name || !value || /[\r\n]/.test(value)) return null;
    const rawDomain = String(entry?.domain || ".instagram.com").trim().toLowerCase();
    if (rawDomain && !rawDomain.endsWith("instagram.com")) {
      return null;
    }
    const expires = Number(entry?.expirationDate ?? entry?.expires ?? 0);
    return {
      name,
      value,
      domain: rawDomain.startsWith(".") || rawDomain === "instagram.com" ? ".instagram.com" : rawDomain,
      path: typeof entry?.path === "string" && entry.path.startsWith("/") ? entry.path : "/",
      secure: true,
      httpOnly: typeof entry?.httpOnly === "boolean" ? entry.httpOnly : name === "sessionid",
      ...(Number.isFinite(expires) && expires > Date.now() / 1000 ? { expires: Math.floor(expires) } : {}),
    };
  };

  let cookies = [];
  if (raw.startsWith("[") || raw.startsWith("{")) {
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw httpError("Cookie JSON is invalid. Copy the full Cookie-Editor JSON array or just your sessionid value.", 400, false);
    }
    const list = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.cookies)
        ? parsed.cookies
        : [parsed];
    cookies = list.map(normalizeEntry).filter(Boolean);
  } else if (raw.includes("sessionid=") && raw.includes(";")) {
    cookies = raw
      .split(";")
      .map((pair) => {
        const eqIdx = pair.indexOf("=");
        if (eqIdx <= 0) return null;
        return normalizeEntry({
          name: pair.slice(0, eqIdx).trim(),
          value: pair.slice(eqIdx + 1).trim(),
        });
      })
      .filter(Boolean);
  } else {
    const value = raw.replace(/^sessionid\s*=\s*/i, "").replace(/^["']|["']$/g, "").trim();
    if (!value || value.length < 12 || /\s/.test(value)) {
      throw httpError(
        "Enter a valid Instagram sessionid cookie value (found in Chrome DevTools → Application → Cookies → instagram.com).",
        400,
        false,
      );
    }
    cookies = [
      normalizeEntry({
        name: "sessionid",
        value,
        httpOnly: true,
      }),
    ].filter(Boolean);
  }

  const sessionCookie = cookies.find((c) => c.name === "sessionid" && c.value.length >= 12);
  if (!sessionCookie) {
    throw httpError(
      "No valid Instagram sessionid cookie was found. Copy the sessionid cookie while logged into instagram.com.",
      400,
      false,
    );
  }
  return cookies;
}

/**
 * Connect an Instagram account using browser session cookies (`sessionid` or Cookie-Editor JSON),
 * avoiding Meta's password-login fraud filter on cloud servers cleanly per userId.
 */
async function connectInstagramWithCookies({
  uid,
  authRoot,
  mongoose,
  sessionCookie,
  fallbackHandle = "",
}) {
  const cookies = parseInstagramSessionCookiesInput(sessionCookie);
  return withUserLock(uid, async () => {
    await closePendingTwoFactor(uid);
    const sessionDir = igSessionDir(authRoot, uid);
    cleanStaleBrowserLocks(sessionDir);
    fs.rmSync(sessionDir, { recursive: true, force: true });

    const { browser, page } = await launchInstagramPage(authRoot, uid);
    try {
      await page.setCookie(...cookies);
      await page
        .goto("https://www.instagram.com/", {
          waitUntil: "domcontentloaded",
          timeout: 30_000,
        })
        .catch(() => undefined);
      await delay(2200);
      await dismissBenignDialogs(page);

      const challenge = await detectChallengeOrCaptcha(page);
      if (challenge) {
        throw httpError(
          `${challenge} Approve verification directly on Instagram first, then paste a fresh sessionid cookie.`,
          409,
          false,
          { authState: "checkpoint" },
        );
      }

      const currentUrl = (page.url() || "").toLowerCase();
      const hasSession = await hasAuthenticatedCookie(page);
      if (!hasSession || currentUrl.includes("/accounts/login") || currentUrl.includes("/accounts/suspended")) {
        throw httpError(
          "This Instagram sessionid cookie is invalid or expired. Log in to instagram.com in Chrome, copy a fresh sessionid cookie, and try again.",
          401,
          false,
          { authState: "disconnected" },
        );
      }

      const inferredFallback = sanitizeTargetHandle(fallbackHandle) || "";
      const handle = await extractLoggedInHandle(page, inferredFallback);
      if (!handle) {
        throw httpError(
          "Session cookie verified, but your Instagram handle could not be detected. Enter your @username above and retry.",
          400,
          false,
        );
      }

      await saveSessionCookies(mongoose, uid, page, {
        linked: true,
        authState: "connected",
        handle,
        loginId: handle,
      });

      return {
        ok: true,
        authState: "connected",
        handle,
        displayHandle: `@${handle}`,
        profileUrl: `https://www.instagram.com/${handle}/`,
      };
    } finally {
      await browser.close().catch(() => undefined);
    }
  });
}

/**
 * Normalizes a profile header/action button label to distinguish follow state reliably.
 */
function classifyProfileFollowButtonText(rawText = "", rawAria = "") {
  const norm = String(rawText || "").replace(/\s+/g, " ").trim().toLowerCase();
  const aria = String(rawAria || "").replace(/\s+/g, " ").trim().toLowerCase();
  const matchesWord = (word) =>
    norm === word ||
    norm.startsWith(`${word} `) ||
    aria === word ||
    aria.startsWith(`${word} `);

  if (matchesWord("following")) return "following";
  if (matchesWord("requested")) return "requested";
  if (norm === "follow back" || aria === "follow back") return "can_follow";
  if (norm === "follow" || aria === "follow") return "can_follow";
  return null;
}

async function inspectAndFollowOnProfilePage(page, targetHandle) {
  await page.goto(`https://www.instagram.com/${targetHandle}/?hl=en`, {
    waitUntil: "domcontentloaded",
    timeout: 30_000,
  });

  const inspectProfileActionState = async (markFollowButton = false) =>
    page.evaluate((shouldMarkFollow) => {
      const bodyText = (document.body?.innerText || "").toLowerCase();
      if (
        bodyText.includes("sorry, this page isn't available") ||
        bodyText.includes("the link you followed may be broken")
      ) {
        return { missing: true, state: "missing" };
      }

      const dialogText = (document.querySelector('[role="dialog"]')?.textContent || "").toLowerCase();
      if (
        dialogText.includes("try again later") ||
        dialogText.includes("we restrict certain activity") ||
        dialogText.includes("action blocked")
      ) {
        return {
          blocked: true,
          state: "blocked",
          error: "Instagram temporarily limited follow actions on this account. Wait before following more leads.",
        };
      }

      const isVisible = (el) => {
        if (!el || !el.isConnected) return false;
        const style = window.getComputedStyle(el);
        if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) return false;
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      };

      const classifyLabel = (rawText, rawAria) => {
        const norm = String(rawText || "").replace(/\s+/g, " ").trim().toLowerCase();
        const aria = String(rawAria || "").replace(/\s+/g, " ").trim().toLowerCase();
        const matchesWord = (word) =>
          norm === word ||
          norm.startsWith(`${word} `) ||
          aria === word ||
          aria.startsWith(`${word} `);
        if (matchesWord("following")) return "following";
        if (matchesWord("requested")) return "requested";
        if (norm === "follow back" || aria === "follow back") return "can_follow";
        if (norm === "follow" || aria === "follow") return "can_follow";
        return null;
      };

      for (const prev of document.querySelectorAll('[data-leadglut-ig-follow="1"]')) {
        prev.removeAttribute("data-leadglut-ig-follow");
      }

      const seen = new Set();
      const orderedCandidates = [];
      const selectors = [
        "main header button",
        "main header [role='button']",
        "header button",
        "header [role='button']",
        "main section button",
        "main section [role='button']",
        "main button",
        "main [role='button']",
      ];
      for (const sel of selectors) {
        for (const el of document.querySelectorAll(sel)) {
          if (seen.has(el) || !isVisible(el)) continue;
          seen.add(el);
          orderedCandidates.push(el);
        }
      }

      for (const candidate of orderedCandidates) {
        const state = classifyLabel(
          candidate.innerText || candidate.textContent || "",
          candidate.getAttribute("aria-label") || "",
        );
        if (state === "following" || state === "requested") {
          return { state };
        }
      }

      for (const candidate of orderedCandidates) {
        const state = classifyLabel(
          candidate.innerText || candidate.textContent || "",
          candidate.getAttribute("aria-label") || "",
        );
        if (state === "can_follow") {
          if (shouldMarkFollow) {
            candidate.setAttribute("data-leadglut-ig-follow", "1");
          }
          return { state: "can_follow" };
        }
      }

      return { state: "unknown" };
    }, markFollowButton).catch(() => ({ state: "unknown" }));

  const checkSessionStillValid = async () => {
    const authedCookie = await hasAuthenticatedCookie(page);
    if (!authedCookie) return false;
    await page.goto("https://www.instagram.com/", {
      waitUntil: "domcontentloaded",
      timeout: 20_000,
    }).catch(() => undefined);
    await delay(1500);
    const homeUrl = (page.url() || "").toLowerCase();
    const stillHasCookie = await hasAuthenticatedCookie(page);
    return Boolean(stillHasCookie && !homeUrl.includes("/accounts/login") && !homeUrl.includes("/accounts/suspended"));
  };

  let pageStatus = { state: "unknown" };
  const loadDeadline = Date.now() + 10_000;
  await delay(1_600);
  while (Date.now() < loadDeadline) {
    await dismissBenignDialogs(page);
    const challenge = await detectChallengeOrCaptcha(page);
    if (challenge) {
      throw httpError(
        `${challenge} Approve verification in Instagram and reconnect your account.`,
        409,
        false,
        { authState: "checkpoint" },
      );
    }
    const currentUrl = (page.url() || "").toLowerCase();
    if (currentUrl.includes("/accounts/login")) {
      const sessionHealthy = await checkSessionStillValid();
      if (!sessionHealthy) {
        throw httpError("Instagram session expired. Reconnect your Instagram ID & password in Settings → Integrations.", 409, false, {
          sessionExpired: true,
        });
      }
      throw httpError(`Instagram redirected @${targetHandle} to login temporarily. Retrying safely.`, 503, true);
    }
    pageStatus = await inspectProfileActionState(true);
    if (pageStatus.missing || pageStatus.blocked || pageStatus.state !== "unknown") {
      break;
    }
    await delay(500);
  }

  if (pageStatus.missing) {
    throw httpError(`Instagram profile @${targetHandle} was not found or is unavailable.`, 404, false);
  }
  if (pageStatus.blocked) {
    throw httpError(pageStatus.error, 429, false);
  }
  if (pageStatus.state === "following" || pageStatus.state === "requested") {
    return { followed: true, alreadyFollowing: true, followState: pageStatus.state };
  }
  if (pageStatus.state !== "can_follow") {
    throw httpError(`Could not locate the Follow button on @${targetHandle}.`, 503, true);
  }

  const clickedFollow = await safeClickMarkedElement(page, '[data-leadglut-ig-follow="1"]');
  if (!clickedFollow) {
    throw httpError(`Follow button disappeared on @${targetHandle}.`, 503, true);
  }

  let afterClick = { state: "pending" };
  const confirmDeadline = Date.now() + 9_500;
  await delay(1_400);
  while (Date.now() < confirmDeadline) {
    afterClick = await inspectProfileActionState(false);
    if (afterClick.blocked) {
      throw httpError(afterClick.error, 429, false);
    }
    if (afterClick.state === "following" || afterClick.state === "requested") {
      return { followed: true, alreadyFollowing: false, followState: afterClick.state };
    }
    await delay(600);
  }

  // Reload once cleanly to verify whether the follow mutation persisted on Instagram before throwing a retryable error.
  await page.reload({ waitUntil: "domcontentloaded", timeout: 20_000 }).catch(() => undefined);
  const reloadDeadline = Date.now() + 6_000;
  await delay(1_500);
  while (Date.now() < reloadDeadline) {
    const reloaded = await inspectProfileActionState(false);
    if (reloaded.blocked) {
      throw httpError(reloaded.error, 429, false);
    }
    if (reloaded.state === "following" || reloaded.state === "requested") {
      return { followed: true, alreadyFollowing: false, followState: reloaded.state };
    }
    if (reloaded.state === "can_follow") break;
    await delay(500);
  }

  throw httpError(`Instagram did not confirm following @${targetHandle}. Retrying safely.`, 503, true);
}

async function followInstagramProfile({ uid, authRoot, mongoose, targetHandle, targetUrl }) {
  const cleanHandle = sanitizeTargetHandle(targetHandle || targetUrl);
  if (!cleanHandle) {
    throw httpError("This lead does not have a valid Instagram username.", 400, false);
  }

  return withUserLock(uid, async () => {
    const col = instagramSessionsCollection(mongoose);
    const sessionDoc = col ? await col.findOne({ _id: uid }).catch(() => null) : null;
    if (!sessionDoc || sessionDoc.linked !== true || !sessionDoc.encryptedCookies) {
      throw httpError(
        "Instagram account is not logged in. Connect your Instagram ID & password in Settings → Integrations.",
        409,
        false,
      );
    }

    const { browser, page } = await launchInstagramPage(authRoot, uid);
    try {
      await restoreCookiesToPage(mongoose, uid, page);
      const result = await inspectAndFollowOnProfilePage(page, cleanHandle);
      await saveSessionCookies(mongoose, uid, page, {
        linked: true,
        authState: "connected",
        handle: sessionDoc.handle,
        loginId: sessionDoc.loginId,
      });
      return {
        ...result,
        targetHandle: cleanHandle,
      };
    } catch (error) {
      if (error?.sessionExpired && col) {
        await col.updateOne(
          { _id: uid },
          { $set: { linked: false, authState: "disconnected", updatedAt: new Date() } },
        ).catch(() => undefined);
      } else if (error?.authState === "checkpoint" && col) {
        await col.updateOne(
          { _id: uid },
          { $set: { linked: false, authState: "checkpoint", updatedAt: new Date() } },
        ).catch(() => undefined);
      }
      throw error;
    } finally {
      await browser.close().catch(() => undefined);
    }
  });
}

module.exports = {
  LOGIN_PASSWORD_SELECTORS,
  LOGIN_USERNAME_SELECTORS,
  TWO_FACTOR_CODE_SELECTORS,
  buildDesktopUserAgent,
  buildUserAgentClientHints,
  classifyClassicAjaxLoginResponse,
  classifyLoginUiAction,
  classifyPostLoginState,
  classifyProfileFollowButtonText,
  classifyTwoFactorState,
  cleanStaleBrowserLocks,
  connectInstagramWithCookies,
  describeInstagramLoadFailure,
  disconnectInstagramSession,
  extractTwoFactorPromptText,
  followInstagramProfile,
  igClientId,
  isChromiumHttpErrorPage,
  isElementClickFailure,
  loginInstagramAccount,
  parseInstagramSessionCookiesInput,
  parseProxyConfig,
  resolveAjaxTwoFactorMethods,
  resolveLoginSubmitButton,
  safeClickMarkedElement,
  sanitizeTargetHandle,
};
