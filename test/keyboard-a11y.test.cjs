const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

test("keyboard navigation provides skip link, main landmark, high-contrast global focus rings, and modal Escape restore", () => {
  const layoutSrc = fs.readFileSync(path.join(__dirname, "../app/layout.tsx"), "utf8");
  const cssSrc = fs.readFileSync(path.join(__dirname, "../app/globals.css"), "utf8");
  const dashSrc = fs.readFileSync(path.join(__dirname, "../components/DashboardClient.tsx"), "utf8");
  const pageSrc = fs.readFileSync(path.join(__dirname, "../components/pages/HomeClient.tsx"), "utf8");
  const hookSrc = fs.readFileSync(
    path.join(__dirname, "../components/useDialogEscapeAndFocus.ts"),
    "utf8",
  );

  assert.match(layoutSrc, /<body>\s*<a className="skip-link"\s+href="#main-content"/);
  assert.match(dashSrc, /<main\b[^>]*id="main-content"[^>]*tabIndex=\{-1\}/);
  assert.match(pageSrc, /<main\b[^>]*id="main-content"[^>]*tabIndex=\{-1\}/);
  const infoSrc = fs.readFileSync(path.join(__dirname, "../components/pages/InfoPage.tsx"), "utf8");
  assert.match(infoSrc, /<main\b[^>]*id="main-content"[^>]*tabIndex=\{-1\}/);
  assert.match(cssSrc, /\.skip-link:focus,\s*\.skip-link:focus-visible/);
  assert.match(cssSrc, /a:focus-visible,\s*button:focus-visible,\s*input:focus-visible/);
  assert.match(hookSrc, /event\.key === "Escape"/);
  assert.match(hookSrc, /previousFocus\.focus\(\)/);
  assert.match(hookSrc, /onCloseRef/);
  assert.match(hookSrc, /\},\s*\[isOpen\]\)/);
  assert.doesNotMatch(hookSrc, /\[\s*isOpen\s*,\s*onClose\s*\]/);
  assert.match(dashSrc, /useDialogEscapeAndFocus\(whatsappConnectOpen/);
});
