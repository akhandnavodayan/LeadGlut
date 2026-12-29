"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const { escapeHtml, safeHttpUrl, serializeJsonForScript } = require("../lib/html-escape");
const { renderGstInvoiceHtml } = require("../lib/invoice");
const { buildLeadsCsv } = require("../lib/lead-export");

const PROJECT_ROOT = path.resolve(__dirname, "..");

function walkFiles(dir, extensions, results = []) {
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === ".next" || entry.name === ".next-dev") continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(fullPath, extensions, results);
    } else if (extensions.some((ext) => entry.name.endsWith(ext))) {
      results.push(fullPath);
    }
  }
  return results;
}

test("escapeHtml neutralizes HTML control characters and backticks", () => {
  const dirty = `<script>alert("xss" & 'test' + \`bt\`)</script>`;
  const clean = escapeHtml(dirty);
  assert.equal(clean.includes("<"), false);
  assert.equal(clean.includes(">"), false);
  assert.equal(clean.includes("\""), false);
  assert.equal(clean.includes("'"), false);
  assert.equal(clean.includes("`"), false);
  assert.equal(
    clean,
    "&lt;script&gt;alert(&quot;xss&quot; &amp; &#39;test&#39; + &#96;bt&#96;)&lt;/script&gt;",
  );
  assert.equal(escapeHtml(null), "");
  assert.equal(escapeHtml(undefined), "");
});

test("safeHttpUrl blocks javascript, vbscript, data, obfuscated control schemes, and protocol-relative links", () => {
  assert.equal(safeHttpUrl("https://www.webglut.me/dashboard?x=1"), "https://www.webglut.me/dashboard?x=1");
  assert.equal(safeHttpUrl("http://example.com"), "http://example.com/");

  const dangerous = [
    "javascript:alert(1)",
    "JaVaScRiPt:alert(document.cookie)",
    "java\tscript:alert(1)",
    "java\nscript:alert(1)",
    "\u200Bjavascript:alert(1)",
    "vbscript:msgbox(1)",
    "data:text/html,<script>alert(1)</script>",
    "//evil.example.com/phish",
    "file:///etc/passwd",
  ];
  for (const url of dangerous) {
    assert.equal(safeHttpUrl(url, { fallback: "#" }), "#", `Expected ${url} to be blocked`);
    assert.equal(safeHttpUrl(url, { fallback: "#", allowRelativePath: true }), "#");
  }

  assert.equal(
    safeHttpUrl("/settings?tab=security", { fallback: "#", allowRelativePath: true }),
    "/settings?tab=security",
  );
  assert.equal(
    safeHttpUrl("sharmaclinic.in", { fallback: "", allowBareDomain: true }),
    "https://sharmaclinic.in/",
  );
  assert.equal(
    safeHttpUrl("javascript:alert(1)", { fallback: "", allowBareDomain: true }),
    "",
  );
});

test("serializeJsonForScript prevents </script> breakout and line separator injection while roundtripping", () => {
  const payload = {
    token: `</script><script>alert("pwned")</script><!--\u2028\u2029&'`,
  };
  const encoded = serializeJsonForScript(payload);
  assert.equal(encoded.includes("<"), false);
  assert.equal(encoded.includes(">"), false);
  assert.equal(encoded.includes("&"), false);
  assert.equal(encoded.includes("\u2028"), false);
  assert.equal(encoded.includes("\u2029"), false);
  assert.deepEqual(JSON.parse(encoded), payload);
});

test("renderGstInvoiceHtml escapes XSS payloads across all user-writable fields", () => {
  const xss = `<script>alert(1)</script><img src=x onerror=alert(2)>" onmouseover="alert(3)'`;
  const html = renderGstInvoiceHtml({
    invoiceNumber: xss,
    issuedAtIso: "2026-12-29T10:00:00.000Z",
    paymentId: xss,
    orderId: xss,
    amountPaise: 11800,
    buyerName: xss,
    buyerCompany: xss,
    buyerEmail: xss,
    buyerGstin: xss,
    buyerAddress: xss,
    sellerName: xss,
    sellerGstin: xss,
    sellerAddress: xss,
  });

  assert.equal(html.includes("<script>"), false);
  assert.equal(html.includes("<img "), false);
  assert.equal(html.includes("\" onmouseover="), false);
  assert.ok(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
});

test("buildLeadsCsv prevents spreadsheet formula injection in user notes and business names", () => {
  const csv = buildLeadsCsv([
    {
      name: `=HYPERLINK("http://evil.example","Click")`,
      phone: "+919876543210",
      crmNotes: `@SUM(1+1)*cmd|' /C calc'!A0`,
    },
  ]);
  assert.ok(csv.includes(`"'=HYPERLINK(`));
  assert.ok(csv.includes(`"'@SUM(`));
});

test("static XSS sink audit confirms no unsafe raw HTML or unguarded inline-script EJS in webglut-site or views", () => {
  const sourceFiles = walkFiles(PROJECT_ROOT, [".ts", ".tsx", ".js", ".cjs"]);
  const allowedRawHtmlFiles = new Set([
    path.join(PROJECT_ROOT, "app/layout.tsx"), // static themeInitScript only
  ]);

  for (const file of sourceFiles) {
    if (file.includes(`${path.sep}test${path.sep}`)) continue;
    const content = fs.readFileSync(file, "utf8");
    const rel = path.relative(PROJECT_ROOT, file);

    assert.equal(
      /\.(outerHTML|insertAdjacentHTML)\b|\bdocument\.write\s*\(/m.test(content),
      false,
      `Unsafe DOM HTML sink found in ${rel}`,
    );

    for (const match of content.matchAll(/\.innerHTML\s*=\s*([^;\n]+)/g)) {
      const rhs = match[1].trim();
      assert.ok(
        rhs === `""` || rhs === `''`,
        `Non-empty .innerHTML write found in ${rel}: ${rhs}`,
      );
    }

    if (content.includes("dangerouslySetInnerHTML")) {
      assert.ok(
        allowedRawHtmlFiles.has(file),
        `Unexpected dangerouslySetInnerHTML usage in ${rel}`,
      );
      assert.match(content, /dangerouslySetInnerHTML=\{\{\s*__html:\s*themeInitScript\s*\}\}/);
    }
  }

  // Ensure DashboardClient popup CTA link goes through safeHttpUrl
  const dashboardSrc = fs.readFileSync(path.join(PROJECT_ROOT, "components/DashboardClient.tsx"), "utf8");
  assert.equal(/href=\{popup\.buttonUrl\b/.test(dashboardSrc), false);
  assert.match(dashboardSrc, /safeHttpUrl\(popup\.buttonUrl/);

  // Ensure legacy EJS templates have no raw <%- JSON.stringify(...) %> without script-tag escaping
  const legacyViewsDir = path.resolve(PROJECT_ROOT, "..", "views");
  for (const viewFile of walkFiles(legacyViewsDir, [".ejs"])) {
    const content = fs.readFileSync(viewFile, "utf8");
    const rel = path.relative(path.resolve(PROJECT_ROOT, ".."), viewFile);
    assert.equal(
      /<%-\s*JSON\.stringify\([^)]+\)\s*%>/.test(content),
      false,
      `Unescaped JSON.stringify in script context inside ${rel}`,
    );
  }
});
