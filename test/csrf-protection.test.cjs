const test = require("node:test");
const assert = require("node:assert/strict");
const { verifySameOriginCsrf } = require("../lib/csrf");

test("CSRF guard blocks cross-site and mismatched-origin cookie POSTs while allowing same-origin & Bearer API requests", () => {
  const blockedCrossOrigin = verifySameOriginCsrf({
    method: "POST",
    pathname: "/api/auth/logout",
    headers: {
      host: "www.webglut.me",
      origin: "https://evil.example",
      cookie: "leadglut_2fa=abc",
    },
  });
  assert.equal(blockedCrossOrigin.allowed, false);
  assert.equal(blockedCrossOrigin.status, 403);
  assert.equal(blockedCrossOrigin.code, "CSRF_ORIGIN_MISMATCH");

  const blockedCrossSiteFetch = verifySameOriginCsrf({
    method: "POST",
    pathname: "/api/auth/two-factor",
    headers: {
      host: "www.webglut.me",
      "sec-fetch-site": "cross-site",
      cookie: "leadglut_2fa=abc",
    },
  });
  assert.equal(blockedCrossSiteFetch.allowed, false);
  assert.equal(blockedCrossSiteFetch.status, 403);
  assert.equal(blockedCrossSiteFetch.code, "CSRF_CROSS_SITE_BLOCKED");

  const allowedSameOrigin = verifySameOriginCsrf({
    method: "POST",
    pathname: "/api/auth/logout",
    headers: {
      host: "www.webglut.me",
      origin: "https://www.webglut.me",
      "sec-fetch-site": "same-origin",
      cookie: "leadglut_2fa=abc",
    },
  });
  assert.equal(allowedSameOrigin.allowed, true);

  const allowedBearerNoCookie = verifySameOriginCsrf({
    method: "POST",
    pathname: "/api/leads/purchase",
    headers: {
      host: "www.webglut.me",
      authorization: "Bearer eyJfake",
    },
  });
  assert.equal(allowedBearerNoCookie.allowed, true);

  const allowedWebhook = verifySameOriginCsrf({
    method: "POST",
    pathname: "/api/razorpay/webhook",
    headers: {
      host: "www.webglut.me",
      origin: "https://api.razorpay.com",
    },
  });
  assert.equal(allowedWebhook.allowed, true);
});
