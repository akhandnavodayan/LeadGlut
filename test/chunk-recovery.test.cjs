"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");

const SITE_DIR = path.resolve(__dirname, "..");

function loadTsModule(relPath) {
  const fullPath = path.join(SITE_DIR, relPath);
  const source = fs.readFileSync(fullPath, "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  });
  const mod = new Module(fullPath, module);
  mod.filename = fullPath;
  mod.paths = Module._nodeModulePaths(path.dirname(fullPath));
  mod._compile(outputText, fullPath);
  return mod.exports;
}

test("chunk recovery utility detects chunk failures, enforces same-origin static URLs, and builds cache-busted reload URLs", () => {
  const recovery = loadTsModule("lib/chunk-recovery.ts");
  const errSrc = fs.readFileSync(path.join(SITE_DIR, "app/error.tsx"), "utf8");
  const globalErrSrc = fs.readFileSync(path.join(SITE_DIR, "app/global-error.tsx"), "utf8");
  const urlFiltersSrc = fs.readFileSync(path.join(SITE_DIR, "lib/url-filters.ts"), "utf8");

  assert.equal(
    recovery.isChunkLoadError("Loading chunk 1495 failed.\n(error: https://webglut.me/_next/static/chunks/1495.8c3bd1d4c9a91e1f.js)"),
    true,
  );
  assert.equal(recovery.isChunkLoadError("Failed to fetch dynamically imported module"), true);
  assert.equal(recovery.isChunkLoadError("Ordinary TypeError"), false);

  assert.equal(
    recovery.extractSameOriginStaticChunkUrl(
      "Loading chunk 1495 failed.\n(error: https://webglut.me/_next/static/chunks/1495.8c3bd1d4c9a91e1f.js)",
      "https://webglut.me",
    ),
    "https://webglut.me/_next/static/chunks/1495.8c3bd1d4c9a91e1f.js",
  );
  assert.equal(
    recovery.extractSameOriginStaticChunkUrl(
      "error: https://evil.example/_next/static/chunks/1495.js",
      "https://webglut.me",
    ),
    null,
  );
  assert.equal(
    recovery.extractSameOriginStaticChunkUrl(
      "error: https://webglut.me/api/errors",
      "https://webglut.me",
    ),
    null,
  );

  assert.equal(
    recovery.buildCacheBustReloadUrl("https://webglut.me/?tab=Saved+leads#top", 1700000000000),
    "https://webglut.me/?tab=Saved+leads&_cr=1700000000000#top",
  );

  // Clicking Try again or Reload page on a ChunkLoadError triggers cache-healing reload instead of broken reset()
  assert.match(errSrc, /refreshPoisonedChunkAndReload/);
  assert.match(errSrc, /force:\s*true/);
  assert.match(globalErrSrc, /refreshPoisonedChunkAndReload/);
  assert.match(globalErrSrc, /force:\s*true/);

  // Transient _cr param is cleaned automatically when syncing URL state
  assert.match(urlFiltersSrc, /"_cr"/);
});

test("nginx-https.conf never attaches immutable Cache-Control with always on static chunks", () => {
  const nginxConf = fs.readFileSync(path.join(SITE_DIR, "scripts/nginx-https.conf"), "utf8");
  const staticBlock = nginxConf.match(/location\s+\/_next\/static\/\s*\{[\s\S]*?\}/);
  assert.ok(staticBlock, "location /_next/static/ block must exist");
  assert.doesNotMatch(
    staticBlock[0],
    /Cache-Control[^\n]*always/,
    "Static Cache-Control must not include 'always' or 502/504 errors get cached for 1 year",
  );
  assert.match(staticBlock[0], /proxy_hide_header\s+Cache-Control;/);
});
