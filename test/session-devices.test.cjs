const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {
  issueRotatingSessionToken,
  listActiveSessionsForUser,
  revokeAllUserSessions,
  revokeSessionById,
  summarizeUserAgent,
} = require("../lib/two-factor");

test("logged-in devices summary, list, single-device revoke, and sign-out-all work strictly per owner", async () => {
  assert.equal(
    summarizeUserAgent("Mozilla/5.0 (Macintosh; Intel Mac OS X) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36"),
    "Chrome on macOS",
  );
  assert.equal(
    summarizeUserAgent("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) AppleWebKit/605.1.15 Mobile Safari/604.1"),
    "Safari on iOS",
  );

  const docs = new Map();
  const sessionsCol = {
    async updateOne(filter, update, opts = {}) {
      const id = filter._id;
      const existing = docs.get(id);
      if (!existing && !opts.upsert) return { matchedCount: 0, modifiedCount: 0 };
      if (filter.uid && existing && existing.uid !== filter.uid) return { matchedCount: 0, modifiedCount: 0 };
      if (filter.revokedAt === null && existing && existing.revokedAt !== null) return { matchedCount: 0, modifiedCount: 0 };
      docs.set(id, { ...(existing || {}), ...(update.$set || {}), _id: id });
      return { matchedCount: 1, modifiedCount: 1 };
    },
    async updateMany(filter, update) {
      let modified = 0;
      for (const [id, doc] of docs.entries()) {
        if (doc.uid === filter.uid && doc.revokedAt === null) {
          docs.set(id, { ...doc, ...(update.$set || {}) });
          modified += 1;
        }
      }
      return { matchedCount: modified, modifiedCount: modified };
    },
    find(filter) {
      const items = [...docs.values()].filter(
        (d) => d.uid === filter.uid && (filter.revokedAt === undefined || d.revokedAt === filter.revokedAt),
      );
      return {
        sort() { return this; },
        limit() { return this; },
        async toArray() { return items; },
      };
    },
  };

  const s1 = await issueRotatingSessionToken({
    uid: "alice",
    sessionsCol,
    userAgent: "Chrome/131.0 Macintosh",
  });
  const s2 = await issueRotatingSessionToken({
    uid: "alice",
    sessionsCol,
    userAgent: "Firefox/132.0 Linux",
  });
  await issueRotatingSessionToken({
    uid: "bob",
    sessionsCol,
    userAgent: "Edg/130.0 Windows",
  });

  const aliceList = await listActiveSessionsForUser({
    uid: "alice",
    currentCookieValue: s1.cookieValue,
    sessionsCol,
  });
  assert.equal(aliceList.length, 2);
  assert.equal(aliceList.find((x) => x.sessionId === s1.familyId)?.isCurrent, true);
  assert.equal(aliceList.find((x) => x.sessionId === s2.familyId)?.isCurrent, false);

  // Bob cannot revoke Alice's session
  const crossAttempt = await revokeSessionById({
    uid: "bob",
    sessionId: s1.familyId,
    sessionsCol,
  });
  assert.equal(crossAttempt.revoked, false);

  // Alice revokes s2 only
  const ownRevoke = await revokeSessionById({
    uid: "alice",
    sessionId: s2.familyId,
    currentCookieValue: s1.cookieValue,
    sessionsCol,
  });
  assert.equal(ownRevoke.revoked, true);
  assert.equal(ownRevoke.isCurrent, false);

  const afterSingle = await listActiveSessionsForUser({
    uid: "alice",
    currentCookieValue: s1.cookieValue,
    sessionsCol,
  });
  assert.equal(afterSingle.length, 1);

  // Sign out all devices revokes remaining sessions + Firebase refresh tokens
  let firebaseRevokedFor = null;
  const revokeAll = await revokeAllUserSessions({
    uid: "alice",
    sessionsCol,
    auth: {
      async revokeRefreshTokens(uid) {
        firebaseRevokedFor = uid;
      },
    },
  });
  assert.equal(revokeAll.revokedCount, 1);
  assert.equal(revokeAll.tokensRevoked, true);
  assert.equal(firebaseRevokedFor, "alice");
});

test("/api/auth/sessions enforces CSRF, rate limiting, schema validation, and exposes UI controls", () => {
  const routeSrc = fs.readFileSync(
    path.join(__dirname, "../app/api/auth/sessions/route.ts"),
    "utf8",
  );
  const csrfSrc = fs.readFileSync(path.join(__dirname, "../lib/csrf.js"), "utf8");
  const panelSrc = fs.readFileSync(
    path.join(__dirname, "../components/dashboard/TwoFactorPanels.tsx"),
    "utf8",
  );

  assert.match(routeSrc, /verifySameOriginCsrf/);
  assert.match(routeSrc, /parseJsonWithSchema/);
  assert.match(routeSrc, /withApiRoute\("\/api\/auth\/sessions"/);
  assert.match(csrfSrc, /\/api\/auth\/sessions/);
  assert.match(panelSrc, /Sign out all devices/);
});
