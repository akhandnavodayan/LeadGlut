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
});
