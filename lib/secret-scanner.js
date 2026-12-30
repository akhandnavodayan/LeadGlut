"use strict";

const crypto = require("node:crypto");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

// SHA-256 of the intentionally public Firebase Web SDK apiKey (`leadglut` client config).
// Any OTHER Google AIza key (Maps, Places, Server) in source, git history, or built client chunks fails the scan.
const PUBLIC_FIREBASE_WEB_KEY_SHA256 = new Set([
  "48f00d5a7598d0ba3b53f23ffe4e5c39c64444f0907c3a4da3152e9bf3c95d7b",
]);

function isSyntheticTestPlaceholder(line, sourceLabel) {
  const isTestOrExample =
    /(?:^|:)(?:\.env\.example|whatsapp-server\/\.env\.example|test\/|docs\/)/i.test(sourceLabel || "");
  if (!isTestOrExample) return false;
  return /(?:YOUR_PRIVATE_KEY|old-key-2026|rzp_live_abc123|rzp_live_1234567890|FakeKey12345|superpass123|example\.com)/i.test(
    line || "",
  );
}

const SECRET_PATTERNS = [
  {
    id: "private_key_pem",
    label: "PEM Private Key",
    regex: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/g,
  },
  {
    id: "razorpay_live_key",
    label: "Razorpay Live Key",
    regex: /\brzp_live_[A-Za-z0-9]{12,}\b/g,
  },
  {
    id: "mongodb_uri_credentials",
    label: "MongoDB URI with embedded password",
    regex: /mongodb(?:\+srv)?:\/\/[^/\s"'`<>:${}]+:[^/\s"'`<>@${}]{6,}@[^\s"'`<>]+/g,
    ignoreMatch: (m) => /:(?:password|pass|example|placeholder|changeme|<[^>]+>|\*+)@/i.test(m),
  },
  {
    id: "github_pat",
    label: "GitHub Personal Access Token",
    regex: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{24,}\b/g,
  },
  {
    id: "aws_access_key",
    label: "AWS Access Key ID",
    regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  },
  {
    id: "slack_token",
    label: "Slack Token",
    regex: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/g,
  },
  {
    id: "stripe_live_secret",
    label: "Stripe Live Secret Key",
    regex: /\bsk_live_[0-9A-Za-z]{16,}\b/g,
  },
  {
    id: "google_service_account_secret",
    label: "Google Service Account / Unbound AIza Key",
    regex: /\bAIza[0-9A-Za-z_-]{35}\b/g,
    ignoreMatch: (matchedStr) => {
      const digest = crypto.createHash("sha256").update(matchedStr).digest("hex");
      return PUBLIC_FIREBASE_WEB_KEY_SHA256.has(digest);
    },
  },
  {
    id: "hardcoded_server_env_secret",
    label: "Hardcoded Server Secret Assignment",
    regex: /\b(?:RAZORPAY_KEY_SECRET|ZOHO_APP_PASSWORD|FIREBASE_PRIVATE_KEY|MEDIA_SIGNING_SECRET|SESSION_SECRET|INTEGRATION_ENCRYPTION_KEY|INTEGRATION_ENCRYPTION_KEYS|AUDIT_LOG_HMAC_SECRET)\s*[:=]\s*["'][A-Za-z0-9+/=_-]{20,}["']/g,
    ignoreMatch: (m) => /(?:test|dummy|example|placeholder|changeme|dev-|staging-|mock|fake|sample|replace)/i.test(m),
  },
];

const TEXT_EXTENSIONS = new Set([
  ".js", ".cjs", ".mjs", ".ts", ".tsx", ".jsx", ".json", ".yml", ".yaml",
  ".md", ".sh", ".conf", ".env", ".txt", ".css", ".html", ".sql",
]);

function isLikelyTextFile(filePath) {
  const base = path.basename(filePath);
  if (base.startsWith(".env")) return true;
  if (base === "pre-commit" || base === "Dockerfile") return true;
  return TEXT_EXTENSIONS.has(path.extname(filePath).toLowerCase());
}

function scanTextForSecrets(text, sourceLabel = "input") {
  if (typeof text !== "string" || !text) return [];
  const findings = [];
  const lines = text.split(/\r?\n/);

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx += 1) {
    const line = lines[lineIdx];
    if (!line || line.includes("secret-scan:allow")) continue;
    if (isSyntheticTestPlaceholder(line, sourceLabel)) continue;

    for (const rule of SECRET_PATTERNS) {
      rule.regex.lastIndex = 0;
      let match;
      while ((match = rule.regex.exec(line)) !== null) {
        const matchedStr = match[0];
        if (typeof rule.ignoreMatch === "function" && rule.ignoreMatch(matchedStr, line)) {
          continue;
        }
        findings.push({
          source: sourceLabel,
          line: lineIdx + 1,
          ruleId: rule.id,
          label: rule.label,
          preview: `${matchedStr.slice(0, 8)}…[REDACTED]`,
        });
      }
    }
  }
  return findings;
}

function runGitCommand(args, cwd) {
  try {
    return execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch {
    return "";
  }
}

function collectFilesRecursively(dirPath) {
  const out = [];
  if (!fs.existsSync(dirPath)) return out;
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectFilesRecursively(full));
    } else if (entry.isFile() && isLikelyTextFile(full)) {
      out.push(full);
    }
  }
  return out;
}

function scanRepositorySecrets({
  repoDir = process.cwd(),
  scanHistory = true,
  historyLimit = 50,
  scanBuiltBundles = true,
  stagedOnly = false,
} = {}) {
  const findings = [];
  let filesScanned = 0;
  let commitsScanned = 0;
  let bundleFilesScanned = 0;

  const gitListArgs = stagedOnly
    ? ["diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z"]
    : ["ls-files", "-z"];
  const rawList = runGitCommand(gitListArgs, repoDir);
  const relFiles = rawList ? rawList.split("\0").filter(Boolean) : [];

  for (const relPath of relFiles) {
    if (!isLikelyTextFile(relPath)) continue;
    if (relPath === "lib/secret-scanner.js") continue;

    let content = "";
    if (stagedOnly) {
      content = runGitCommand(["show", `:${relPath}`], repoDir);
    } else {
      const absPath = path.join(repoDir, relPath);
      if (!fs.existsSync(absPath)) continue;
      const stat = fs.statSync(absPath);
      if (!stat.isFile() || stat.size > 1_500_000) continue;
      content = fs.readFileSync(absPath, "utf8");
    }
    filesScanned += 1;
    findings.push(...scanTextForSecrets(content, `file:${relPath}`));
  }

  if (scanHistory && !stagedOnly) {
    const logLimit = Math.max(1, Math.min(500, Number(historyLimit) || 50));
    const logRaw = runGitCommand(
      ["log", `-n`, String(logLimit), "--pretty=format:__COMMIT__%h", "-p", "--no-color"],
      repoDir,
    );
    if (logRaw) {
      let currentCommit = "unknown";
      let currentFile = "";
      for (const line of logRaw.split(/\r?\n/)) {
        if (line.startsWith("__COMMIT__")) {
          currentCommit = line.slice("__COMMIT__".length).trim();
          commitsScanned += 1;
          continue;
        }
        if (line.startsWith("+++ b/")) {
          currentFile = line.slice("+++ b/".length).trim();
          continue;
        }
        if (!line.startsWith("+") || line.startsWith("+++")) continue;
        if (currentFile === "lib/secret-scanner.js") continue;
        const added = line.slice(1);
        findings.push(...scanTextForSecrets(added, `git:${currentCommit}:${currentFile}`));
      }
    }
  }

  if (scanBuiltBundles && !stagedOnly) {
    const staticDir = path.join(repoDir, ".next", "static");
    const bundleFiles = collectFilesRecursively(staticDir);
    for (const filePath of bundleFiles) {
      const stat = fs.statSync(filePath);
      if (stat.size > 4_000_000) continue;
      const rel = path.relative(repoDir, filePath);
      const body = fs.readFileSync(filePath, "utf8");
      bundleFilesScanned += 1;
      findings.push(...scanTextForSecrets(body, `bundle:${rel}`));
    }
  }

  return {
    clean: findings.length === 0,
    filesScanned,
    commitsScanned,
    bundleFilesScanned,
    findings,
  };
}

module.exports = {
  SECRET_PATTERNS,
  scanRepositorySecrets,
  scanTextForSecrets,
};
