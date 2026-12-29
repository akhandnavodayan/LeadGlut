const test = require("node:test");
const assert = require("node:assert/strict");
const {
  issueRotatingSessionToken,
  rotateRefreshSessionToken,
  revokeSessionTokenFamily,
} = require("../lib/two-factor");

function createMemorySessionsCol() {
  const docs = new Map();
  return {
    async findOne(filter) {
      return docs.get(filter._id) ? { ...docs.get(filter._id) } : null;
    },
    async updateOne(filter, update) {
      const existing = docs.get(filter._id) || {};
      if (filter.currentTokenHash && existing.currentTokenHash !== filter.currentTokenHash) {
        return { modifiedCount: 0 };
      }
      const next = { ...existing, ...(update.$set || {}) };
      docs.set(filter._id, next);
      return { modifiedCount: 1 };
    },
    _docs: docs,
  };
}

test("refresh token rotates on every use and revokes entire session family upon replay", async () => {
  const sessionsCol = createMemorySessionsCol();
  const revokedFirebaseUids = [];
  const authMock = {
    async revokeRefreshTokens(uid) {
      revokedFirebaseUids.push(uid);
    },
  };

  const issued = await issueRotatingSessionToken({ uid: "user_1", sessionsCol });
  assert.ok(issued?.cookieValue);

  // Use token #1 once -> succeeds and issues token #2
  const rotated1 = await rotateRefreshSessionToken({
    cookieValue: issued.cookieValue,
    expectedUid: "user_1",
    sessionsCol,
    auth: authMock,
  });
  assert.equal(rotated1.ok, true);
  assert.notEqual(rotated1.cookieValue, issued.cookieValue);

  // Replay token #1 -> detected as token reuse and terminates session family + Firebase refresh tokens
  const replayAttempt = await rotateRefreshSessionToken({
    cookieValue: issued.cookieValue,
    expectedUid: "user_1",
    sessionsCol,
    auth: authMock,
  });
  assert.equal(replayAttempt.ok, false);
  assert.equal(replayAttempt.reuseDetected, true);
  assert.equal(replayAttempt.code, "REFRESH_TOKEN_REUSE");
  assert.deepEqual(revokedFirebaseUids, ["user_1"]);

  // Even the newer token #2 is now rejected because the entire family was revoked
  const afterKill = await rotateRefreshSessionToken({
    cookieValue: rotated1.cookieValue,
    expectedUid: "user_1",
    sessionsCol,
    auth: authMock,
  });
  assert.equal(afterKill.ok, false);
  assert.equal(afterKill.code, "SESSION_REVOKED");

  // Explicit logout revokes another fresh session cleanly
  const issued2 = await issueRotatingSessionToken({ uid: "user_1", sessionsCol });
  await revokeSessionTokenFamily({ cookieValue: issued2.cookieValue, sessionsCol });
  const afterLogout = await rotateRefreshSessionToken({
    cookieValue: issued2.cookieValue,
    expectedUid: "user_1",
    sessionsCol,
  });
  assert.equal(afterLogout.ok, false);
  assert.equal(afterLogout.code, "SESSION_REVOKED");
});
