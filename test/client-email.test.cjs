"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const {
  ClientIntegrationError,
  decryptSecret,
  encryptSecret,
  normalizeInstagramCookieInput,
  normalizeInstagramHandle,
  normalizeInstagramLoginInput,
  redactInstagramIntegration,
  sendEmailWithClientIntegration,
  validateEmailIntegrationInput,
} = require("../lib/client-email");

test("client integration secret encryption roundtrips cleanly", () => {
  const env = { INTEGRATION_ENCRYPTION_KEY: "unit-test-secret-key" };
  const ciphertext = encryptSecret("app-password-xyz", env);
  assert.notEqual(ciphertext, "app-password-xyz");
  assert.equal(ciphertext.startsWith("v1:"), true);
  assert.equal(decryptSecret(ciphertext, env), "app-password-xyz");
});

test("normalizeInstagramHandle validates and normalizes handles and profile URLs", () => {
  assert.deepEqual(normalizeInstagramHandle("@LeadGlut.Agency"), {
    handle: "leadglut.agency",
    displayHandle: "@leadglut.agency",
    profileUrl: "https://www.instagram.com/leadglut.agency/",
  });
  assert.deepEqual(normalizeInstagramHandle("https://www.instagram.com/AcmeStudio/?igsh=123"), {
    handle: "acmestudio",
    displayHandle: "@acmestudio",
    profileUrl: "https://www.instagram.com/acmestudio/",
  });
  assert.throws(
    () => normalizeInstagramHandle("https://www.instagram.com/accounts/login/"),
    (error) => error instanceof ClientIntegrationError && error.code === "INVALID_INSTAGRAM_HANDLE",
  );
  assert.throws(
    () => normalizeInstagramHandle("https://evil.example.com/user"),
    (error) => error instanceof ClientIntegrationError && error.code === "INVALID_INSTAGRAM_HANDLE",
  );
});

test("validateEmailIntegrationInput rejects invalid hosts/SSRF and preserves existing secret on edit", () => {
  assert.throws(
    () =>
      validateEmailIntegrationInput({
        fromEmail: "sales@acme.in",
        host: "127.0.0.1",
        port: 465,
        password: "secret",
      }),
    (error) => error instanceof ClientIntegrationError && error.code === "INVALID_SMTP_HOST",
  );

  const edited = validateEmailIntegrationInput(
    {
      fromName: "Acme Sales",
      fromEmail: "Sales@Acme.in",
      host: "smtp.gmail.com",
      port: 465,
      secure: true,
    },
    "v1:existing",
  );
  assert.equal(edited.fromEmail, "sales@acme.in");
  assert.equal(edited.username, "sales@acme.in");
  assert.equal(edited.rawPassword, "");
});

test("outreach email sending strictly requires client integration and uses client sender", async () => {
  await assert.rejects(
    sendEmailWithClientIntegration({
      config: null,
      to: "lead@example.com",
      subject: "Hello",
      text: "Test message",
    }),
    (error) => error instanceof ClientIntegrationError && error.code === "EMAIL_INTEGRATION_NOT_CONFIGURED",
  );

  const sentMessages = [];
  let createdTransportOpts = null;
  const fakeNodemailer = {
    createTransport(opts) {
      createdTransportOpts = opts;
      return {
        async sendMail(mail) {
          sentMessages.push(mail);
          return { messageId: "msg-client-123" };
        },
      };
    },
  };
  const publicLookup = async () => [{ address: "142.250.193.109", family: 4 }];
  const env = { INTEGRATION_ENCRYPTION_KEY: "test-key" };
  const encryptedPassword = encryptSecret("my-app-pass", env);

  const result = await sendEmailWithClientIntegration({
    config: {
      configured: true,
      fromName: "Acme Outreach",
      fromEmail: "founder@acme.in",
      replyTo: "replies@acme.in",
      host: "smtp.gmail.com",
      port: 465,
      secure: true,
      username: "founder@acme.in",
      encryptedPassword,
    },
    to: "prospect@clinic.in",
    subject: "Quick intro",
    text: "Hi there!",
    nodemailerLib: fakeNodemailer,
    lookup: publicLookup,
    env,
  });

  assert.equal(result.from, "founder@acme.in");
  assert.equal(result.messageId, "msg-client-123");
  assert.equal(createdTransportOpts.host, "smtp.gmail.com");
  assert.equal(createdTransportOpts.auth.user, "founder@acme.in");
  assert.equal(createdTransportOpts.auth.pass, "my-app-pass");
  assert.equal(sentMessages[0].from, "\"Acme Outreach\" <founder@acme.in>");
  assert.equal(sentMessages[0].replyTo, "replies@acme.in");
  assert.equal(sentMessages[0].to, "prospect@clinic.in");
});

test("normalizeInstagramLoginInput validates username/email ID, password, and 2FA cleanly and redacts secrets", () => {
  const login = normalizeInstagramLoginInput({
    username: "@MyBrand.Official",
    password: "ig-secret-password",
  });
  assert.equal(login.loginId, "mybrand.official");
  assert.equal(login.normalizedHandle.displayHandle, "@mybrand.official");
  assert.equal(login.rawPassword, "ig-secret-password");

  const emailLogin = normalizeInstagramLoginInput({
    username: "founder@mybrand.in",
    password: "ig-secret-password",
    twoFactorCode: "123 456",
  });
  assert.equal(emailLogin.loginId, "founder@mybrand.in");
  assert.equal(emailLogin.normalizedHandle, null);
  assert.equal(emailLogin.twoFactorCode, "123456");

  assert.throws(
    () => normalizeInstagramLoginInput({ username: "@mybrand", password: "" }, ""),
    (err) => err instanceof ClientIntegrationError && err.code === "MISSING_INSTAGRAM_PASSWORD",
  );

  const redacted = redactInstagramIntegration({
    connected: true,
    handle: "mybrand.official",
    loginVerified: true,
    hasPassword: true,
    encryptedPassword: "v1:secret:should:never-leak",
    authState: "connected",
  });
  assert.equal(redacted.connected, true);
  assert.equal(redacted.displayHandle, "@mybrand.official");
  assert.equal(redacted.hasPassword, true);
  assert.equal("encryptedPassword" in redacted, false);
});

test("normalizeInstagramCookieInput validates session cookie and optional handle", () => {
  const valid = normalizeInstagramCookieInput({
    username: "@webglut_agency",
    sessionCookie: "77123456789%3Aabcdef123456%3A27%3AAYfxyz",
  });
  assert.equal(valid.normalizedHandle.handle, "webglut_agency");
  assert.equal(valid.sessionCookie, "77123456789%3Aabcdef123456%3A27%3AAYfxyz");

  const withoutHandle = normalizeInstagramCookieInput({
    sessionCookie: "[{\"name\":\"sessionid\",\"value\":\"1234567890abcdef\"}]",
  });
  assert.equal(withoutHandle.normalizedHandle, null);

  assert.throws(
    () => normalizeInstagramCookieInput({ sessionCookie: "" }),
    (err) => err instanceof ClientIntegrationError && err.code === "MISSING_INSTAGRAM_COOKIE",
  );
  assert.throws(
    () => normalizeInstagramCookieInput({ sessionCookie: "line1\nline2" }),
    (err) => err instanceof ClientIntegrationError && err.code === "INVALID_INSTAGRAM_COOKIE",
  );
});
