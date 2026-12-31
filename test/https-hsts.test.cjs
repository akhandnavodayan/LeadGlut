const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { resolveCspHeaderConfig } = require("../lib/csp");

const SITE_DIR = path.resolve(__dirname, "..");

function walkFiles(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(full));
    } else if (/\.(tsx?|jsx?|css|ejs)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

test("HTTPS redirect, starter short HSTS header, and upgrade-insecure-requests are configured with zero mixed content", () => {
  const nextCfg = fs.readFileSync(path.join(SITE_DIR, "next.config.ts"), "utf8");
  assert.match(nextCfg, /Strict-Transport-Security/);
  assert.match(nextCfg, /HSTS_MAX_AGE \|\| 300/);

  const cspEnforce = resolveCspHeaderConfig({ NODE_ENV: "production", CSP_MODE: "enforce" });
  assert.match(cspEnforce.headerValue, /upgrade-insecure-requests/);
  const cspReport = resolveCspHeaderConfig({ NODE_ENV: "production" });
  assert.equal(cspReport.upgradeHeaderValue, "upgrade-insecure-requests");

  const nginxHttps = fs.readFileSync(path.join(SITE_DIR, "scripts/nginx-https.conf"), "utf8");
  assert.match(nginxHttps, /return 301 https:\/\/\$host\$request_uri;/);
  assert.match(nginxHttps, /max-age=300; includeSubDomains/);

  const scanRoots = [
    path.join(SITE_DIR, "app"),
    path.join(SITE_DIR, "components"),
    path.resolve(SITE_DIR, "../views"),
  ];
  for (const root of scanRoots) {
    for (const file of walkFiles(root)) {
      const content = fs.readFileSync(file, "utf8");
      const matches = content.match(/http:\/\/[^\s"'`<>)]+/g) || [];
      for (const hit of matches) {
        if (/^http:\/\/(127\.0\.0\.1|localhost|www\.w3\.org|schemas\.)/.test(hit)) continue;
        assert.fail(`Mixed content insecure URL "${hit}" found in ${file}`);
      }
    }
  }
});
