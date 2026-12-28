"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const {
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
  describeInstagramLoadFailure,
  extractTwoFactorPromptText,
  isChromiumHttpErrorPage,
  isElementClickFailure,
  parseInstagramSessionCookiesInput,
  parseProxyConfig,
  resolveAjaxTwoFactorMethods,
  resolveLoginSubmitButton,
  sanitizeTargetHandle,
} = require("../instagram-service");

test("LOGIN_USERNAME_SELECTORS and LOGIN_PASSWORD_SELECTORS support both Instagram classic and Meta unified fields", () => {
  assert.ok(LOGIN_USERNAME_SELECTORS.includes('input[name="username"]'));
  assert.ok(LOGIN_USERNAME_SELECTORS.includes('input[name="email"]'));
  assert.ok(LOGIN_USERNAME_SELECTORS.includes('input[autocomplete="username"]'));
  assert.ok(LOGIN_PASSWORD_SELECTORS.includes('input[name="password"]'));
  assert.ok(LOGIN_PASSWORD_SELECTORS.includes('input[name="pass"]'));
  assert.ok(LOGIN_PASSWORD_SELECTORS.includes('input[type="password"]'));
});

test("classifyLoginUiAction prioritizes cookie consent, then switch-account, then splash log in button", () => {
  assert.deepEqual(
    classifyLoginUiAction(
      [
        { text: "Log in with Facebook" },
        { text: " Allow\n  all cookies " },
      ],
      { hasUsernameInput: false, hasPasswordInput: false },
    ),
    { action: "dismiss_consent", text: "allow all cookies" },
  );

  assert.deepEqual(
    classifyLoginUiAction(
      [
        { text: "Continue as demo" },
        { text: "Log into another account" },
      ],
      { hasUsernameInput: false, hasPasswordInput: false },
    ),
    { action: "switch_account", text: "log into another account" },
  );

  assert.deepEqual(
    classifyLoginUiAction(
      [
        { text: "Log in with Facebook" },
        { text: "Log in" },
      ],
      { hasUsernameInput: false, hasPasswordInput: false },
    ),
    { action: "open_login_form", text: "log in" },
  );

  assert.equal(
    classifyLoginUiAction(
      [{ text: "Log in" }],
      { hasUsernameInput: true, hasPasswordInput: true },
    ),
    null,
  );
});

test("resolveLoginSubmitButton falls back from button[type=submit] to a non-submit Log in button", () => {
  const withSubmitType = [
    { text: "Show", type: "button" },
    { text: "Log in", type: "submit" },
  ];
  assert.equal(resolveLoginSubmitButton(withSubmitType)?.text, "Log in");

  const divRoleButton = [
    { text: "Log in with Facebook", type: "button" },
    { text: "Log in", type: "" },
  ];
  assert.equal(resolveLoginSubmitButton(divRoleButton)?.text, "Log in");
});

test("sanitizeTargetHandle extracts normalized handles from URLs and @mentions", () => {
  assert.equal(sanitizeTargetHandle("https://www.instagram.com/lead.glut_studio/?hl=en"), "lead.glut_studio");
  assert.equal(sanitizeTargetHandle("@MyBrand.Official"), "mybrand.official");
  assert.equal(sanitizeTargetHandle("https://www.instagram.com/accounts/login/"), null);
});

test("resolveLoginSubmitButton accepts Meta unified input[type=submit] and value labels", () => {
  assert.equal(
    resolveLoginSubmitButton([{ text: "", value: "Log in", type: "submit" }])?.value,
    "Log in",
  );
  assert.equal(
    resolveLoginSubmitButton([{ text: "", value: "Log in", type: "button" }])?.value,
    "Log in",
  );
});

test("buildDesktopUserAgent matches browser version while removing HeadlessChrome", () => {
  assert.equal(
    buildDesktopUserAgent("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/153.0.0.0 Safari/537.36"),
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.0.0 Safari/537.36",
  );
});

test("parseProxyConfig parses proxy server and optional auth safely", () => {
  assert.deepEqual(
    parseProxyConfig("http://user%401:p%40ss@proxy.example.com:8080"),
    { server: "http://proxy.example.com:8080", username: "user@1", password: "p@ss" },
  );
  assert.equal(parseProxyConfig("not a url"), null);
});

test("isChromiumHttpErrorPage and describeInstagramLoadFailure diagnose HTTP 429 and redirect loops", () => {
  assert.equal(
    isChromiumHttpErrorPage({ heading: "This page isn’t working", bodySnippet: "HTTP ERROR 429" }, 429, "https://www.instagram.com/"),
    true,
  );
  const err429 = describeInstagramLoadFailure({
    snapshot: { heading: "This page isn’t working", bodySnippet: "If the problem continues, contact the site owner. HTTP ERROR 429" },
    httpStatus: 0,
  });
  assert.equal(err429.status, 429);
  assert.match(err429.message, /HTTP 429/i);
  assert.doesNotMatch(err429.message, /INSTAGRAM_PROXY_URL/i);

  const redirects = describeInstagramLoadFailure({
    snapshot: { heading: "This page isn’t working", bodySnippet: "ERR_TOO_MANY_REDIRECTS" },
    httpStatus: 0,
  });
  assert.equal(redirects.status, 503);
  assert.match(redirects.message, /ERR_TOO_MANY_REDIRECTS/);
});

test("isElementClickFailure recognizes Puppeteer not-clickable and detached node errors", () => {
  assert.equal(isElementClickFailure(new Error("Node is either not clickable or not an Element")), true);
  assert.equal(isElementClickFailure(new Error("Node is detached from document")), true);
  assert.equal(isElementClickFailure(new Error("Wrong password")), false);
});

test("classifyTwoFactorState supports code prompts, Meta two-step URLs, and app push approval", () => {
  assert.ok(TWO_FACTOR_CODE_SELECTORS.includes('input[name="verificationCode"]'));
  assert.ok(TWO_FACTOR_CODE_SELECTORS.includes('input[name="approvals_code"]'));
  assert.deepEqual(
    classifyTwoFactorState({
      url: "https://www.instagram.com/accounts/login/two_factor?next=%2F",
      hasCodeInput: true,
      bodyText: "Enter a 6-digit login code generated by your authentication app.",
    }),
    { twoFactor: true, method: "code" },
  );
  assert.deepEqual(
    classifyTwoFactorState({
      url: "https://www.instagram.com/auth_platform/codeentry/",
      hasCodeInput: false,
      bodyText: "Check your notifications on another device. Try another way.",
    }),
    { twoFactor: true, method: "approval" },
  );
  assert.deepEqual(
    classifyTwoFactorState({
      url: "https://www.instagram.com/accounts/login/",
      hasCodeInput: false,
      bodyText: "Phone number, username, or email Password Log in",
    }),
    { twoFactor: false, method: null },
  );
});

test("classifyPostLoginState recognizes authenticated sessionid across /accounts/onetap and home shell", () => {
  assert.deepEqual(
    classifyPostLoginState({
      url: "https://www.instagram.com/accounts/onetap/?next=%2F",
      hasSessionCookie: true,
      hasLoginForm: false,
      hasLoggedInShell: false,
      bodyText: "Save your login info?",
    }),
    { authenticated: true },
  );
  assert.deepEqual(
    classifyPostLoginState({
      url: "https://www.instagram.com/accounts/login/two_factor",
      hasSessionCookie: true,
      hasLoginForm: false,
      hasLoggedInShell: false,
      bodyText: "Enter security code",
    }),
    { authenticated: false },
  );
  assert.equal(
    extractTwoFactorPromptText(
      "Webglut Agency • Instagram Check your WhatsApp messages Enter the code we sent to your WhatsApp account at +**********12. Code Continue",
    ),
    "Check your WhatsApp messages Enter the code we sent to your WhatsApp account at +**********12.",
  );
});

test("buildUserAgentClientHints preserves real Chrome client hints and OS metadata without HeadlessChrome", () => {
  const macHints = buildUserAgentClientHints(
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/135.0.0.0 Safari/537.36",
    "arm64",
  );
  assert.equal(macHints.platform, "macOS");
  assert.equal(macHints.userAgentMetadata.architecture, "arm");
  assert.equal(macHints.userAgentMetadata.fullVersion, "135.0.0.0");
  assert.ok(!macHints.userAgent.includes("HeadlessChrome"));
  assert.ok(macHints.userAgentMetadata.brands.some((b) => b.brand === "Google Chrome" && b.version === "135"));

  const linuxHints = buildUserAgentClientHints(
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/134.0.0.0 Safari/537.36",
    "x64",
  );
  assert.equal(linuxHints.platform, "Linux");
  assert.equal(linuxHints.userAgentMetadata.architecture, "x86");
});

test("classifyClassicAjaxLoginResponse and resolveAjaxTwoFactorMethods parse 2FA SMS/TOTP metadata cleanly", () => {
  const twoFa = classifyClassicAjaxLoginResponse(
    {
      two_factor_required: true,
      two_factor_info: {
        username: "webglut_agency",
        two_factor_identifier: "id_123",
        sms_two_factor_on: true,
        totp_two_factor_on: false,
        whatsapp_two_factor_on: false,
        obfuscated_phone_number_2: "+91 ***** ***12",
      },
    },
    "Webglut_agency",
  );
  assert.equal(twoFa.outcome, "two_factor");
  assert.equal(twoFa.twoFactorMethod, "code");
  assert.ok(twoFa.promptMessage.includes("+91 ***** ***12"));
  assert.deepEqual(resolveAjaxTwoFactorMethods(twoFa.twoFactorContext, "123456"), ["1"]);
  assert.deepEqual(resolveAjaxTwoFactorMethods(twoFa.twoFactorContext, "12345678"), ["2"]);
  assert.equal(classifyClassicAjaxLoginResponse({ authenticated: true }).outcome, "authenticated");
});

test("parseInstagramSessionCookiesInput parses raw sessionid, Cookie header, and Cookie-Editor JSON safely", () => {
  const bare = parseInstagramSessionCookiesInput("sessionid=77123456789%3Aabcdef123456%3A27");
  assert.equal(bare.length, 1);
  assert.equal(bare[0].name, "sessionid");
  assert.equal(bare[0].value, "77123456789%3Aabcdef123456%3A27");
  assert.equal(bare[0].domain, ".instagram.com");

  const header = parseInstagramSessionCookiesInput("csrftoken=csrf123; ds_user_id=9988; sessionid=abc123def456ghi");
  assert.equal(header.length, 3);
  assert.equal(header.find((c) => c.name === "sessionid")?.value, "abc123def456ghi");

  const json = parseInstagramSessionCookiesInput(
    JSON.stringify([
      { name: "sessionid", value: "xyz987uvw654321", domain: ".instagram.com" },
      { name: "other", value: "evil_value", domain: ".evil.com" },
    ]),
  );
  assert.equal(json.length, 1);
  assert.equal(json[0].name, "sessionid");

  assert.throws(() => parseInstagramSessionCookiesInput("short"), /sessionid/i);
  assert.throws(() => parseInstagramSessionCookiesInput("[{\"name\":\"csrftoken\",\"value\":\"onlycsrf\"}]"), /sessionid/i);
});

test("classifyProfileFollowButtonText recognizes Following, Requested, and Follow actions reliably", () => {
  assert.equal(classifyProfileFollowButtonText("Following", ""), "following");
  assert.equal(classifyProfileFollowButtonText("Following\nOptions", ""), "following");
  assert.equal(classifyProfileFollowButtonText("", "Following"), "following");
  assert.equal(classifyProfileFollowButtonText("Requested", ""), "requested");
  assert.equal(classifyProfileFollowButtonText("Follow", ""), "can_follow");
  assert.equal(classifyProfileFollowButtonText("Follow back", ""), "can_follow");
  assert.equal(classifyProfileFollowButtonText("Message", ""), null);
  assert.equal(classifyProfileFollowButtonText("Options", "Options"), null);
});
