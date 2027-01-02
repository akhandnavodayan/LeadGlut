const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

test("shared CSS design tokens define colors, spacing, radii, and typography for light and dark themes", () => {
  const css = fs.readFileSync(path.join(__dirname, "../app/globals.css"), "utf8");
  for (const token of [
    "--ink:",
    "--muted:",
    "--bg:",
    "--surface:",
    "--line:",
    "--border-strong:",
    "--green:",
    "--danger:",
    "--danger-bg:",
    "--success:",
    "--radius-sm:",
    "--radius-md:",
    "--radius-lg:",
    "--space-1:",
    "--space-4:",
    "--space-6:",
    "--font-sans:",
    "--font-mono:",
    "--font-serif:",
  ]) {
    assert.ok(css.includes(token), `Missing design token ${token}`);
  }
  assert.match(css, /font-family:\s*var\(--font-sans\)/);
  assert.match(css, /\[data-theme="dark"\][\s\S]{0,420}--danger:#fca5a5/);
});
