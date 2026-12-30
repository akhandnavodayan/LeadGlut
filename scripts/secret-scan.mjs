#!/usr/bin/env node
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { scanRepositorySecrets } = require("../lib/secret-scanner");

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const args = new Set(process.argv.slice(2));
const stagedOnly = args.has("--staged");
const noHistory = args.has("--no-history");
const repoDir = path.resolve(__dirname, "..");

const result = scanRepositorySecrets({
  repoDir,
  stagedOnly,
  scanHistory: !noHistory && !stagedOnly,
  historyLimit: Number(process.env.SECRET_SCAN_HISTORY_LIMIT || 100),
  scanBuiltBundles: !stagedOnly,
});

console.log(
  `Secret scan checked ${result.filesScanned} repo file(s), ${result.commitsScanned} commit(s), ${result.bundleFilesScanned} bundle file(s).`,
);

if (!result.clean) {
  console.error(`FAIL: Found ${result.findings.length} potential exposed secret(s):`);
  for (const item of result.findings) {
    console.error(` - [${item.ruleId}] ${item.source}:${item.line} (${item.label}) ${item.preview}`);
  }
  process.exit(1);
}

console.log("PASS: No exposed secrets detected.");
