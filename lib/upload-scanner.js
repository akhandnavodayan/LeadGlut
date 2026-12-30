"use strict";

const { execFileSync } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const EICAR_SIGNATURE =
  "X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*";

const POLYGLOT_PATTERNS = [
  { id: "eicar_test_virus", regex: /X5O!P%@AP\[4\\PZX54\(P\^\)7CC\)7\}\$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!\$H\+H\*/ },
  { id: "embedded_script_tag", regex: /<\s*\/?\s*script\b/i },
  { id: "embedded_svg_tag", regex: /<\s*svg\b/i },
  { id: "embedded_php_tag", regex: /<\?(?:php|=)/i },
  { id: "embedded_html_iframe", regex: /<\s*(?:!doctype\s+html|html|iframe|object|embed)\b/i },
  { id: "embedded_script_uri", regex: /(?:javascript|vbscript):/i },
  { id: "embedded_dom_handler", regex: /\bon(?:load|error|click|mouseover)\s*=/i },
];

class UploadSecurityError extends Error {
  constructor(message, code = "UPLOAD_BLOCKED_SECURITY", status = 400) {
    super(message);
    this.name = "UploadSecurityError";
    this.code = code;
    this.status = status;
  }
}

function resolveQuarantineDir(env = process.env) {
  if (typeof env.UPLOAD_QUARANTINE_DIR === "string" && env.UPLOAD_QUARANTINE_DIR.trim()) {
    return path.resolve(env.UPLOAD_QUARANTINE_DIR.trim());
  }
  if (typeof env.UPLOAD_STORAGE_DIR === "string" && env.UPLOAD_STORAGE_DIR.trim()) {
    return path.resolve(path.dirname(env.UPLOAD_STORAGE_DIR.trim()), "quarantine");
  }
  const cwd = process.cwd();
  const base = path.basename(cwd) === "webglut-site" ? path.resolve(cwd, "..") : cwd;
  return path.join(base, "storage", "quarantine");
}

function scanUploadBuffer(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new UploadSecurityError("Empty upload payload rejected.", "UPLOAD_EMPTY");
  }

  // Reject embedded Linux ELF executables appended to image polyglots
  if (buffer.includes(Buffer.from([0x7f, 0x45, 0x4c, 0x46]))) {
    throw new UploadSecurityError(
      "Uploaded file failed security scan (embedded executable payload blocked).",
      "UPLOAD_MALWARE_ELF",
    );
  }

  const rawText = buffer.toString("latin1");
  const compactText = rawText.replace(/\x00+/g, "");

  for (const candidate of [rawText, compactText]) {
    if (candidate.includes(EICAR_SIGNATURE)) {
      throw new UploadSecurityError(
        "Uploaded file failed security quarantine scan (malware signature blocked).",
        "UPLOAD_MALWARE_EICAR",
      );
    }
    for (const rule of POLYGLOT_PATTERNS) {
      if (rule.regex.test(candidate)) {
        throw new UploadSecurityError(
          "Uploaded file failed security scan (active script or HTML polyglot payload blocked).",
          `UPLOAD_${rule.id.toUpperCase()}`,
        );
      }
    }
  }

  return { clean: true, findings: [] };
}

function defaultClamRunner(quarantineFilePath, env = process.env) {
  const configuredBin = typeof env.CLAMAV_BIN === "string" && env.CLAMAV_BIN.trim()
    ? env.CLAMAV_BIN.trim()
    : "";
  const candidates = configuredBin ? [configuredBin] : ["clamdscan", "clamscan"];
  let lastError = null;
  for (const bin of candidates) {
    try {
      execFileSync(bin, ["--no-summary", quarantineFilePath], {
        stdio: "pipe",
        timeout: 15_000,
      });
      return { clean: true, binary: bin };
    } catch (error) {
      lastError = error;
      if (error && error.code === "ENOENT") {
        continue;
      }
      // Exit code 1 means infected; exit code 2 or daemon error fails closed when ClamAV is enabled
      throw new UploadSecurityError(
        "Uploaded file failed antivirus quarantine scan and was deleted.",
        "UPLOAD_CLAMAV_REJECTED",
      );
    }
  }
  throw new UploadSecurityError(
    `ClamAV antivirus scanner is enabled but unavailable (${lastError?.message || "ENOENT"}).`,
    "UPLOAD_SCANNER_UNAVAILABLE",
    503,
  );
}

async function quarantineAndScanUpload({
  buffer,
  env = process.env,
  clamRunner = null,
}) {
  scanUploadBuffer(buffer);

  const quarantineDir = resolveQuarantineDir(env);
  fs.mkdirSync(quarantineDir, { recursive: true, mode: 0o700 });
  const quarantineFilePath = path.join(
    quarantineDir,
    `${Date.now()}-${crypto.randomUUID()}.part`,
  );

  let clamUsed = false;
  try {
    fs.writeFileSync(quarantineFilePath, buffer, { mode: 0o600 });
    const enableClam = env.ENABLE_CLAMAV === "1" || typeof clamRunner === "function";
    if (enableClam) {
      clamUsed = true;
      const runClam = typeof clamRunner === "function"
        ? clamRunner
        : (targetPath) => defaultClamRunner(targetPath, env);
      const outcome = await runClam(quarantineFilePath, buffer);
      if (outcome && outcome.clean === false) {
        throw new UploadSecurityError(
          "Uploaded file was rejected by antivirus quarantine scan.",
          "UPLOAD_CLAMAV_REJECTED",
        );
      }
    }
    return {
      clean: true,
      engine: clamUsed ? "builtin+clamav" : "builtin",
      quarantineCleaned: true,
    };
  } finally {
    try {
      fs.rmSync(quarantineFilePath, { force: true });
    } catch {
      // Best-effort quarantine cleanup
    }
  }
}

module.exports = {
  EICAR_SIGNATURE,
  UploadSecurityError,
  quarantineAndScanUpload,
  resolveQuarantineDir,
  scanUploadBuffer,
};
