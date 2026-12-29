"use strict";

/**
 * Escapes HTML special characters in untrusted or user-written text before
 * interpolating into HTML emails, GST invoices, or raw markup documents.
 */
function escapeHtml(raw) {
  return String(raw ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
    .replace(/`/g, "&#96;");
}

/**
 * Validates that a dynamic URL uses http(s) (or optionally a safe local path),
 * neutralizing `javascript:`, `vbscript:`, `data:`, and whitespace-obfuscated schemes.
 */
function safeHttpUrl(
  raw,
  {
    fallback = "#",
    allowRelativePath = false,
    allowBareDomain = false,
  } = {},
) {
  if (typeof raw !== "string") return fallback;
  // Remove ASCII control chars / zero-width chars attackers use inside `java\tscript:`
  const cleaned = raw.replace(/[\u0000-\u001F\u007F-\u009F\u200B-\u200D\uFEFF]/g, "").trim();
  if (!cleaned) return fallback;

  if (allowRelativePath && cleaned.startsWith("/") && !cleaned.startsWith("//")) {
    return cleaned;
  }

  let candidate = cleaned;
  if (
    allowBareDomain &&
    !/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(candidate) &&
    !candidate.startsWith("//") &&
    candidate.includes(".")
  ) {
    candidate = `https://${candidate}`;
  }

  try {
    const parsed = new URL(candidate);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.toString();
    }
  } catch {
    return fallback;
  }
  return fallback;
}

/**
 * Serializes data safely for inline `<script>` embedding so `<`, `>`, `&`, and
 * JS line separators cannot close a `<script>` tag or inject code.
 */
function serializeJsonForScript(value) {
  return JSON.stringify(value === undefined ? null : value).replace(
    /[<>&\u2028\u2029]/g,
    (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

module.exports = {
  escapeHtml,
  safeHttpUrl,
  serializeJsonForScript,
};
