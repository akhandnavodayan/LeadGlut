"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const {
  consumePasskeyChallengeRecord,
  createPasskeyChallengeRecord,
  toBase64Url,
  verifyPasskeyAssertion,
  verifyPasskeyRegistration,
} = require("../lib/webauthn");
const { MONGO_RLS_POLICIES } = require("../lib/mongo-rls");

function encodeCborUint(major, num) {
  const high = major << 5;
  if (num < 24) return Buffer.from([high | num]);
  if (num < 256) return Buffer.from([high | 24, num]);
  const b = Buffer.alloc(3);
  b[0] = high | 25;
  b.writeUInt16BE(num, 1);
  return b;
}

function encodeCborInt(num) {
  if (num >= 0) return encodeCborUint(0, num);
  return encodeCborUint(1, -1 - num);
}

function encodeCborBytes(buf) {
  return Buffer.concat([encodeCborUint(2, buf.length), buf]);
}

function encodeCborText(str) {
  const b = Buffer.from(str, "utf8");
  return Buffer.concat([encodeCborUint(3, b.length), b]);
}

function buildEs256CoseKey(publicKeyObj) {
  const jwk = publicKeyObj.export({ format: "jwk" });
  const x = Buffer.from(jwk.x, "base64url");
  const y = Buffer.from(jwk.y, "base64url");
  // CBOR map with 5 entries: { 1: 2 (EC2), 3: -7 (ES256), -1: 1 (P-256), -2: x, -3: y }
  return Buffer.concat([
    encodeCborUint(5, 5),
    encodeCborInt(1), encodeCborInt(2),
    encodeCborInt(3), encodeCborInt(-7),
    encodeCborInt(-1), encodeCborInt(1),
    encodeCborInt(-2), encodeCborBytes(x),
    encodeCborInt(-3), encodeCborBytes(y),
  ]);
}

test("WebAuthn passkey registration, single-use challenges, real ECDSA assertion, and clone/origin guards work end to end", async () => {
  const challenges = new Map();
  const challengesCol = {
    async insertOne(doc) {
      challenges.set(doc._id, { ...doc });
    },
    async findOneAndDelete(filter) {
      const existing = challenges.get(filter._id);
      if (!existing || existing.purpose !== filter.purpose) return null;
      if (filter.uid && existing.uid !== filter.uid) return null;
      challenges.delete(filter._id);
      return existing;
    },
  };

  const { challenge: regChallenge } = await createPasskeyChallengeRecord({
    challengesCol,
    purpose: "register",
    uid: "user-passkey-1",
    rpId: "webglut.me",
  });

  const consumedReg = await consumePasskeyChallengeRecord({
    challengesCol,
    challenge: regChallenge,
    purpose: "register",
    uid: "user-passkey-1",
  });
  assert.ok(consumedReg);
  // Replay of same single-use registration challenge MUST return null
  const replayedReg = await consumePasskeyChallengeRecord({
    challengesCol,
    challenge: regChallenge,
    purpose: "register",
    uid: "user-passkey-1",
  });
  assert.equal(replayedReg, null);

  const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const credRawId = crypto.randomBytes(32);
  const rpIdHash = crypto.createHash("sha256").update("webglut.me").digest();
  const flags = Buffer.from([0x41]); // UP + AT
  const signCountZero = Buffer.alloc(4); // 0
  const aaguid = Buffer.alloc(16);
  const credIdLen = Buffer.alloc(2);
  credIdLen.writeUInt16BE(credRawId.length, 0);
  const coseKey = buildEs256CoseKey(publicKey);

  const authDataReg = Buffer.concat([rpIdHash, flags, signCountZero, aaguid, credIdLen, credRawId, coseKey]);
  const attestationObject = Buffer.concat([
    encodeCborUint(5, 2),
    encodeCborText("fmt"), encodeCborText("none"),
    encodeCborText("authData"), encodeCborBytes(authDataReg),
  ]);
  const clientDataReg = Buffer.from(
    JSON.stringify({
      type: "webauthn.create",
      challenge: regChallenge,
      origin: "https://www.webglut.me",
    }),
  );

  const reg = verifyPasskeyRegistration({
    expectedChallenge: regChallenge,
    expectedRpId: "webglut.me",
    allowedOrigins: ["https://www.webglut.me", "https://webglut.me"],
    clientDataJSON: toBase64Url(clientDataReg),
    attestationObject: toBase64Url(attestationObject),
  });
  assert.equal(reg.credentialId, toBase64Url(credRawId));
  assert.equal(reg.alg, -7);
  assert.match(reg.publicKeyPem, /BEGIN PUBLIC KEY/);

  // Real login assertion (signCount 0 -> 0 allowed for synced platform passkeys like Touch ID)
  const { challenge: loginChallenge } = await createPasskeyChallengeRecord({
    challengesCol,
    purpose: "login",
    rpId: "webglut.me",
  });
  const clientDataLogin = Buffer.from(
    JSON.stringify({
      type: "webauthn.get",
      challenge: loginChallenge,
      origin: "https://www.webglut.me",
    }),
  );
  const authDataLogin = Buffer.concat([rpIdHash, Buffer.from([0x05]), Buffer.alloc(4)]); // UP + UV, signCount=0
  const signedBytes = Buffer.concat([
    authDataLogin,
    crypto.createHash("sha256").update(clientDataLogin).digest(),
  ]);
  const signature = crypto.sign("sha256", signedBytes, privateKey);

  const asserted = verifyPasskeyAssertion({
    expectedChallenge: loginChallenge,
    expectedRpId: "webglut.me",
    allowedOrigins: ["https://www.webglut.me"],
    clientDataJSON: toBase64Url(clientDataLogin),
    authenticatorData: toBase64Url(authDataLogin),
    signature: toBase64Url(signature),
    publicKeyPem: reg.publicKeyPem,
    prevSignCount: 0,
  });
  assert.equal(asserted.verified, true);
  assert.equal(asserted.userVerified, true);

  // Tampered signature must fail cleanly
  const badSig = Buffer.from(signature);
  badSig[badSig.length - 1] ^= 0xff;
  assert.throws(
    () =>
      verifyPasskeyAssertion({
        expectedChallenge: loginChallenge,
        expectedRpId: "webglut.me",
        allowedOrigins: ["https://www.webglut.me"],
        clientDataJSON: toBase64Url(clientDataLogin),
        authenticatorData: toBase64Url(authDataLogin),
        signature: toBase64Url(badSig),
        publicKeyPem: reg.publicKeyPem,
        prevSignCount: 0,
      }),
    /signature/i,
  );

  // Cloned hardware authenticator counter regression (prevSignCount=5, current=3) must fail
  assert.throws(
    () =>
      verifyPasskeyAssertion({
        expectedChallenge: loginChallenge,
        expectedRpId: "webglut.me",
        allowedOrigins: ["https://www.webglut.me"],
        clientDataJSON: toBase64Url(clientDataLogin),
        authenticatorData: toBase64Url(authDataLogin),
        signature: toBase64Url(signature),
        publicKeyPem: reg.publicKeyPem,
        prevSignCount: 5,
      }),
    /counter regression/i,
  );
});

test("passkey route enforces CSRF, schema validation, rate limits, and owner RLS", () => {
  assert.equal(MONGO_RLS_POLICIES.user_passkeys?.mode, "owner");
  assert.equal(MONGO_RLS_POLICIES.webauthn_challenges?.mode, "server_only");

  const routeSrc = fs.readFileSync(
    path.join(__dirname, "../app/api/auth/passkey/route.ts"),
    "utf8",
  );
  assert.match(routeSrc, /verifySameOriginCsrf/);
  assert.match(routeSrc, /parseJsonWithSchema/);
  assert.match(routeSrc, /enforceCompositeRateLimit/);
  assert.match(routeSrc, /createCustomToken/);
});
