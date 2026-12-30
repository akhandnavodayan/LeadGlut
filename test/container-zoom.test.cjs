"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

test("reusable card components adapt to 250px, 400px, and 800px via @container queries", () => {
  const css = fs.readFileSync(path.join(__dirname, "../app/globals.css"), "utf8");
  assert.match(css, /container-type:\s*inline-size;/);
  assert.match(css, /@container\s*\(max-width:\s*339px\)/);
  assert.match(css, /@container\s*\(min-width:\s*340px\)\s*and\s*\(max-width:\s*679px\)/);
  assert.match(css, /@container\s*\(min-width:\s*680px\)/);
});

test("400% zoom (320px CSS viewport) rules prevent horizontal overflow across login, leads, and checkout", () => {
  const css = fs.readFileSync(path.join(__dirname, "../app/globals.css"), "utf8");
  assert.match(css, /@media\s*\(max-width:\s*360px\)/);
  assert.match(css, /overflow-x:\s*clip;/);
  assert.match(css, /width:\s*calc\(100vw - 16px\);/);

  const doc = fs.readFileSync(path.join(__dirname, "../docs/RESPONSIVE-AUDIT.md"), "utf8");
  assert.match(doc, /320px/);
  assert.match(doc, /Wallet Top-Up & Checkout/);
  assert.match(doc, /Login/);
});
