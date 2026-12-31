const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

test("browser caching headers separate immutable hashed assets, short public pages, and private no-store routes", () => {
  const cfg = fs.readFileSync(path.join(__dirname, "../next.config.ts"), "utf8");
  assert.match(cfg, /\/_next\/static\/:path\*/);
  assert.match(cfg, /public, max-age=31536000, immutable/);
  assert.match(cfg, /public, max-age=60, s-maxage=3600, stale-while-revalidate=86400/);
  assert.match(cfg, /\/\(login\|reset-password\)/);
  assert.match(cfg, /\/api\/:path\*/);
  assert.match(cfg, /\/admin\/:path\*/);
  assert.match(cfg, /private, no-store, max-age=0/);
  assert.match(cfg, /public, max-age=0, must-revalidate/);
});

test("release script clears route-cache before restart and root page does not reset auth boot on state change", () => {
  const vmRelease = fs.readFileSync(path.join(__dirname, "../scripts/vm-release.sh"), "utf8");
  const rootPage = fs.readFileSync(path.join(__dirname, "../components/pages/HomeClient.tsx"), "utf8");
  const errBoundary = fs.readFileSync(path.join(__dirname, "../app/error.tsx"), "utf8");

  assert.match(vmRelease, /\.next\/server\/route-cache/);
  assert.match(rootPage, /maintenanceRef\.current/);
  assert.match(rootPage, /startupSafetyTimer[\s\S]*\}\s*,\s*\[\]\s*\);/);
  assert.match(errBoundary, /ChunkLoadError/);
});
