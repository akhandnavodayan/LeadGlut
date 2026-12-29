const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { THEME_INIT_SCRIPT, computeScriptSha256, resolveCspHeaderConfig } = require("../lib/csp");

test("CSP starts in Report-Only mode, hashes the theme init script, omits script unsafe-inline, and toggles to Enforce", () => {
  const reportOnly = resolveCspHeaderConfig({ NODE_ENV: "production" });
  assert.equal(reportOnly.headerName, "Content-Security-Policy-Report-Only");
  assert.match(reportOnly.headerValue, /report-uri \/api\/csp-report/);
  assert.match(reportOnly.headerValue, new RegExp(`'${computeScriptSha256(THEME_INIT_SCRIPT).replace(/[+]/g, "\\+")}'`));

  const scriptDirective = reportOnly.headerValue
    .split(";")
    .find((part) => part.trim().startsWith("script-src "));
  assert.ok(scriptDirective, "script-src directive must be present");
  assert.doesNotMatch(scriptDirective, /'unsafe-inline'/);

  const enforced = resolveCspHeaderConfig({ CSP_MODE: "enforce", NODE_ENV: "production" });
  assert.equal(enforced.headerName, "Content-Security-Policy");

  const themeScriptTs = fs.readFileSync(
    path.join(__dirname, "../lib/theme-script.ts"),
    "utf8",
  );
  assert.ok(themeScriptTs.includes(THEME_INIT_SCRIPT), "TS and CJS theme init script strings must stay identical");
});
