"use strict";

const crypto = require("node:crypto");

const WEBAUTHN_CHALLENGE_TTL_MS = 5 * 60 * 1000;

class WebAuthnVerificationError extends Error {
  constructor(message, code = "WEBAUTHN_INVALID", status = 400) {
    super(message);
    this.name = "WebAuthnVerificationError";
    this.code = code;
    this.status = status;
  }
}

function toBase64Url(input) {
  return Buffer.from(input).toString("base64url");
}

function fromBase64Url(str) {
  if (typeof str !== "string" || !str.trim()) {
    throw new Error("Expected non-empty base64url string.");
  }
  const clean = str.trim().replace(/-/g, "+").replace(/_/g, "/");
  return Buffer.from(clean, "base64");
}

function readUIntBE(buf, offset, byteLen) {
  let value = 0;
  for (let i = 0; i < byteLen; i += 1) {
    value = value * 256 + buf[offset + i];
  }
  return value;
}

/**
 * Minimal self-contained CBOR decoder covering WebAuthn attestationObject & COSE keys.
 */
function decodeCborItem(buf, offset = 0) {
  if (offset >= buf.length) throw new Error("Unexpected end of CBOR payload.");
  const initial = buf[offset];
  const majorType = initial >> 5;
  const additional = initial & 0x1f;
  let pos = offset + 1;

  let arg = additional;
  if (additional === 24) {
    if (pos + 1 > buf.length) throw new Error("Truncated CBOR uint8.");
    arg = buf[pos];
    pos += 1;
  } else if (additional === 25) {
    if (pos + 2 > buf.length) throw new Error("Truncated CBOR uint16.");
    arg = buf.readUInt16BE(pos);
    pos += 2;
  } else if (additional === 26) {
    if (pos + 4 > buf.length) throw new Error("Truncated CBOR uint32.");
    arg = buf.readUInt32BE(pos);
    pos += 4;
  } else if (additional === 27) {
    if (pos + 8 > buf.length) throw new Error("Truncated CBOR uint64.");
    arg = readUIntBE(buf, pos, 8);
    pos += 8;
  } else if (additional > 27) {
    throw new Error(`Unsupported CBOR additional info: ${additional}`);
  }

  if (majorType === 0) {
    return { value: arg, nextOffset: pos };
  }
  if (majorType === 1) {
    return { value: -1 - arg, nextOffset: pos };
  }
  if (majorType === 2) {
    if (pos + arg > buf.length) throw new Error("Truncated CBOR byte string.");
    const slice = Buffer.from(buf.subarray(pos, pos + arg));
    return { value: slice, nextOffset: pos + arg };
  }
  if (majorType === 3) {
    if (pos + arg > buf.length) throw new Error("Truncated CBOR text string.");
    const text = buf.subarray(pos, pos + arg).toString("utf8");
    return { value: text, nextOffset: pos + arg };
  }
  if (majorType === 4) {
    const arr = [];
    for (let i = 0; i < arg; i += 1) {
      const next = decodeCborItem(buf, pos);
      arr.push(next.value);
      pos = next.nextOffset;
    }
    return { value: arr, nextOffset: pos };
  }
  if (majorType === 5) {
    const map = {};
    for (let i = 0; i < arg; i += 1) {
      const k = decodeCborItem(buf, pos);
      pos = k.nextOffset;
      const v = decodeCborItem(buf, pos);
      pos = v.nextOffset;
      map[String(k.value)] = v.value;
    }
    return { value: map, nextOffset: pos };
  }
  if (majorType === 7) {
    if (additional === 20) return { value: false, nextOffset: pos };
    if (additional === 21) return { value: true, nextOffset: pos };
    if (additional === 22) return { value: null, nextOffset: pos };
    return { value: undefined, nextOffset: pos };
  }

  throw new Error(`Unsupported CBOR major type: ${majorType}`);
}

function padFixed(buf, size) {
  if (!Buffer.isBuffer(buf)) throw new Error("Expected Buffer for COSE key coordinate.");
  if (buf.length === size) return buf;
  if (buf.length > size) return buf.subarray(buf.length - size);
  return Buffer.concat([Buffer.alloc(size - buf.length), buf]);
}

function coseKeyToPem(cose) {
  if (!cose || typeof cose !== "object") {
    throw new Error("Missing COSE public key.");
  }
  const kty = Number(cose["1"]);
  const alg = Number(cose["3"]);

  // EC2 P-256 (-7 ES256)
  if (kty === 2) {
    const crv = Number(cose["-1"]);
    if (crv !== 1 || alg !== -7) {
      throw new Error(`Unsupported EC2 passkey curve/algorithm (crv=${crv}, alg=${alg}).`);
    }
    const x = padFixed(Buffer.from(cose["-2"]), 32);
    const y = padFixed(Buffer.from(cose["-3"]), 32);
    const keyObj = crypto.createPublicKey({
      key: {
        kty: "EC",
        crv: "P-256",
        x: x.toString("base64url"),
        y: y.toString("base64url"),
      },
      format: "jwk",
    });
    return {
      alg: -7,
      publicKeyPem: keyObj.export({ type: "spki", format: "pem" }).toString(),
    };
  }

  // RSA (-257 RS256)
  if (kty === 3) {
    if (alg !== -257) {
      throw new Error(`Unsupported RSA passkey algorithm (alg=${alg}).`);
    }
    const n = Buffer.from(cose["-1"]);
    const e = Buffer.from(cose["-2"]);
    const keyObj = crypto.createPublicKey({
      key: {
        kty: "RSA",
        n: n.toString("base64url"),
        e: e.toString("base64url"),
      },
      format: "jwk",
    });
    return {
      alg: -257,
      publicKeyPem: keyObj.export({ type: "spki", format: "pem" }).toString(),
    };
  }

  throw new Error(`Unsupported passkey key type (${kty}).`);
}

function parseAuthenticatorData(authDataBuf, { expectAttested = false } = {}) {
  if (!Buffer.isBuffer(authDataBuf) || authDataBuf.length < 37) {
    throw new Error("Invalid WebAuthn authenticatorData length.");
  }
  const rpIdHash = authDataBuf.subarray(0, 32);
  const flags = authDataBuf[32];
  const userPresent = (flags & 0x01) !== 0;
  const userVerified = (flags & 0x04) !== 0;
  const hasAttestedCredential = (flags & 0x40) !== 0;
  const signCount = authDataBuf.readUInt32BE(33);

  let credentialId = null;
  let coseKey = null;

  if (expectAttested) {
    if (!hasAttestedCredential || authDataBuf.length < 55) {
      throw new Error("Attestation missing attested credential data.");
    }
    const credIdLen = authDataBuf.readUInt16BE(53);
    const credStart = 55;
    const credEnd = credStart + credIdLen;
    if (credIdLen <= 0 || credEnd > authDataBuf.length) {
      throw new Error("Invalid attested credentialId length.");
    }
    credentialId = authDataBuf.subarray(credStart, credEnd).toString("base64url");
    const decodedCose = decodeCborItem(authDataBuf, credEnd);
    coseKey = decodedCose.value;
  }

  return {
    rpIdHash,
    flags,
    userPresent,
    userVerified,
    hasAttestedCredential,
    signCount,
    credentialId,
    coseKey,
  };
}

function parseAndVerifyClientData({
  clientDataJSON,
  expectedType,
  expectedChallenge,
  allowedOrigins,
}) {
  const rawBytes = fromBase64Url(clientDataJSON);
  let parsed;
  try {
    parsed = JSON.parse(rawBytes.toString("utf8"));
  } catch {
    throw new Error("Malformed WebAuthn clientDataJSON.");
  }

  if (!parsed || parsed.type !== expectedType) {
    throw new Error(`Invalid WebAuthn ceremony type (${String(parsed?.type || "")}).`);
  }
  const challengeA = Buffer.from(String(parsed.challenge || ""), "utf8");
  const challengeB = Buffer.from(String(expectedChallenge || ""), "utf8");
  if (
    challengeA.length === 0 ||
    challengeA.length !== challengeB.length ||
    !crypto.timingSafeEqual(challengeA, challengeB)
  ) {
    throw new Error("Passkey challenge mismatch or expired.");
  }

  const origin = String(parsed.origin || "").toLowerCase();
  const originList = Array.isArray(allowedOrigins) ? allowedOrigins : [...(allowedOrigins || [])];
  if (!origin || !originList.some((allowed) => String(allowed).toLowerCase() === origin)) {
    throw new Error("Passkey origin mismatch.");
  }

  return { clientDataBytes: rawBytes, parsed };
}

function verifyRpIdHash(rpIdHash, expectedRpId) {
  const expected = crypto.createHash("sha256").update(String(expectedRpId || "")).digest();
  if (rpIdHash.length !== expected.length || !crypto.timingSafeEqual(rpIdHash, expected)) {
    throw new Error("Passkey RP ID verification failed.");
  }
}

function resolveRpContext(headers) {
  const rawHost = (
    headers?.get?.("x-forwarded-host") ||
    headers?.get?.("host") ||
    headers?.["x-forwarded-host"] ||
    headers?.host ||
    ""
  )
    .toString()
    .split(",")[0]
    .trim()
    .toLowerCase();
  const hostNoPort = rawHost.split(":")[0] || "leadglut.in";
  const rpId = hostNoPort === "www.leadglut.in" || hostNoPort === "leadglut.in"
    ? "leadglut.in"
    : hostNoPort === "www.webglut.me" || hostNoPort === "webglut.me"
      ? "webglut.me"
      : hostNoPort === "www.webglut.in" || hostNoPort === "webglut.in"
        ? "webglut.in"
        : hostNoPort;

  const allowedOrigins = new Set([
    `https://${rpId}`,
    `https://www.${rpId}`,
    `http://${rawHost}`,
    `https://${rawHost}`,
    "https://leadglut.in",
    "https://www.leadglut.in",
    "https://webglut.me",
    "https://www.webglut.me",
    "https://webglut.in",
    "https://www.webglut.in",
    "http://localhost:3000",
    "http://127.0.0.1:3000",
  ]);
  if (process.env.APP_URL) allowedOrigins.add(String(process.env.APP_URL).trim().toLowerCase());
  if (process.env.NEXT_PUBLIC_SITE_URL) allowedOrigins.add(String(process.env.NEXT_PUBLIC_SITE_URL).trim().toLowerCase());
  return { rpId, allowedOrigins: [...allowedOrigins] };
}

function verifyPasskeyRegistration({
  expectedChallenge,
  expectedRpId,
  allowedOrigins,
  clientDataJSON,
  attestationObject,
}) {
  const { clientDataBytes } = parseAndVerifyClientData({
    clientDataJSON,
    expectedType: "webauthn.create",
    expectedChallenge,
    allowedOrigins,
  });

  const attBuf = fromBase64Url(attestationObject);
  const { value: attObj } = decodeCborItem(attBuf, 0);
  if (!attObj || !Buffer.isBuffer(attObj.authData)) {
    throw new Error("Invalid attestationObject authData.");
  }

  const parsedAuth = parseAuthenticatorData(attObj.authData, { expectAttested: true });
  verifyRpIdHash(parsedAuth.rpIdHash, expectedRpId);
  if (!parsedAuth.userPresent) {
    throw new Error("Passkey registration requires user presence confirmation.");
  }

  const { alg, publicKeyPem } = coseKeyToPem(parsedAuth.coseKey);
  return {
    credentialId: parsedAuth.credentialId,
    publicKeyPem,
    alg,
    signCount: parsedAuth.signCount,
    clientDataHash: crypto.createHash("sha256").update(clientDataBytes).digest("hex"),
  };
}

function verifyPasskeyAssertion({
  expectedChallenge,
  expectedRpId,
  allowedOrigins,
  clientDataJSON,
  authenticatorData,
  signature,
  publicKeyPem,
  prevSignCount = 0,
}) {
  const { clientDataBytes } = parseAndVerifyClientData({
    clientDataJSON,
    expectedType: "webauthn.get",
    expectedChallenge,
    allowedOrigins,
  });

  const authBuf = fromBase64Url(authenticatorData);
  const parsedAuth = parseAuthenticatorData(authBuf, { expectAttested: false });
  verifyRpIdHash(parsedAuth.rpIdHash, expectedRpId);
  if (!parsedAuth.userPresent) {
    throw new WebAuthnVerificationError("Passkey assertion requires user presence.", "WEBAUTHN_USER_MISSING", 401);
  }

  const prevCount = Number(prevSignCount || 0);
  if ((prevCount > 0 || parsedAuth.signCount > 0) && parsedAuth.signCount <= prevCount) {
    throw new WebAuthnVerificationError(
      "Passkey counter regression detected (possible cloned credential).",
      "WEBAUTHN_CLONED_COUNTER",
      401,
    );
  }

  const clientHash = crypto.createHash("sha256").update(clientDataBytes).digest();
  const signedData = Buffer.concat([authBuf, clientHash]);
  const sigBuf = fromBase64Url(signature);
  const keyObj = crypto.createPublicKey(publicKeyPem);
  const valid = crypto.verify("sha256", signedData, keyObj, sigBuf);
  if (!valid) {
    throw new WebAuthnVerificationError("Invalid passkey cryptographic signature.", "WEBAUTHN_BAD_SIGNATURE", 401);
  }

  return {
    verified: true,
    newSignCount: parsedAuth.signCount,
    userVerified: parsedAuth.userVerified,
  };
}

function generateChallengeString() {
  return crypto.randomBytes(32).toString("base64url");
}

async function createPasskeyChallengeRecord({
  challengesCol,
  purpose,
  uid = null,
  rpId,
  now = new Date(),
}) {
  if (!challengesCol || typeof challengesCol.insertOne !== "function") {
    throw new Error("Passkey challenge store is unavailable.");
  }
  const challenge = generateChallengeString();
  const expiresAt = new Date(now.getTime() + WEBAUTHN_CHALLENGE_TTL_MS);
  await challengesCol.insertOne({
    _id: challenge,
    purpose,
    uid: uid ? String(uid) : null,
    rpId: String(rpId || ""),
    createdAt: now,
    expiresAt,
  });
  return { challenge, expiresAt };
}

async function consumePasskeyChallengeRecord({
  challengesCol,
  challenge,
  purpose,
  uid = null,
  now = new Date(),
}) {
  const cleanChallenge = String(challenge || "").trim();
  if (!cleanChallenge || !challengesCol) return null;

  let doc = null;
  if (typeof challengesCol.findOneAndDelete === "function") {
    doc = await challengesCol.findOneAndDelete({
      _id: cleanChallenge,
      purpose,
      ...(uid ? { uid: String(uid) } : {}),
    });
  } else if (typeof challengesCol.findOne === "function" && typeof challengesCol.deleteOne === "function") {
    const found = await challengesCol.findOne({
      _id: cleanChallenge,
      purpose,
      ...(uid ? { uid: String(uid) } : {}),
    });
    if (found) {
      await challengesCol.deleteOne({ _id: cleanChallenge });
      doc = found;
    }
  }
  if (!doc) return null;
  if (doc.expiresAt && new Date(doc.expiresAt).getTime() <= now.getTime()) {
    return null;
  }
  return doc;
}

module.exports = {
  WEBAUTHN_CHALLENGE_TTL_MS,
  WebAuthnVerificationError,
  consumePasskeyChallengeRecord,
  coseKeyToPem,
  createPasskeyChallengeRecord,
  decodeCborItem,
  fromBase64Url,
  generateChallengeString,
  parseAuthenticatorData,
  resolveRpContext,
  toBase64Url,
  verifyPasskeyAssertion,
  verifyPasskeyRegistration,
};
