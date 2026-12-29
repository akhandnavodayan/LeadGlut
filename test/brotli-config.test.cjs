"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

test("Nginx compression config enables Brotli with Gzip fallback and covers text/JSON/JS/CSS/SVG", () => {
  const confPath = path.resolve(__dirname, "..", "scripts/nginx-compression.conf");
  const src = fs.readFileSync(confPath, "utf8");

  assert.match(src, /\bbrotli on;/);
  assert.match(src, /\bbrotli_comp_level\s+[4-6];/);
  for (const mime of ["text/css", "application/json", "application/javascript", "image/svg\\+xml"]) {
    assert.match(src, new RegExp(`brotli_types[\\s\\S]*${mime}`), `Missing ${mime} in brotli_types`);
    assert.match(src, new RegExp(`gzip_types[\\s\\S]*${mime}`), `Missing ${mime} in gzip_types`);
  }

  assert.match(src, /\bgzip on;/);
  assert.match(src, /\bgzip_vary on;/);
  assert.match(src, /\bgzip_proxied any;/);
});
