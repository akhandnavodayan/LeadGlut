"use strict";

const crypto = require("node:crypto");
const { NextResponse } = require("next/server");

function computeStrongEtag(payload) {
  const serialized = typeof payload === "string" ? payload : JSON.stringify(payload ?? null);
  const digest = crypto.createHash("sha256").update(serialized).digest("base64url").slice(0, 27);
  return `"${digest}"`;
}

function normalizeTag(tag) {
  return String(tag || "").trim().replace(/^W\//i, "");
}

function isEtagMatch(ifNoneMatchHeader, etag) {
  if (!ifNoneMatchHeader || !etag) return false;
  const header = String(ifNoneMatchHeader).trim();
  if (!header) return false;
  if (header === "*") return true;
  const cleanTarget = normalizeTag(etag);
  return header
    .split(",")
    .map(normalizeTag)
    .some((candidate) => candidate && candidate === cleanTarget);
}

function jsonWithEtag(request, payload, options = {}) {
  const status = Number(options.status || 200);
  const headers = new Headers(options.headers || {});
  if (!headers.has("Cache-Control")) {
    headers.set("Cache-Control", "private, no-store");
  }

  const etag = computeStrongEtag(payload);
  headers.set("ETag", etag);
  if (!headers.has("Vary")) {
    headers.set("Vary", "Authorization");
  }

  const ifNoneMatch =
    typeof request?.headers?.get === "function"
      ? request.headers.get("if-none-match")
      : request?.headers?.["if-none-match"];

  if (status === 200 && isEtagMatch(ifNoneMatch, etag)) {
    return new NextResponse(null, { status: 304, headers });
  }

  return NextResponse.json(payload, { status, headers });
}

module.exports = {
  computeStrongEtag,
  isEtagMatch,
  jsonWithEtag,
};
