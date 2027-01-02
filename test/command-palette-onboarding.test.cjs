"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

test("Cmd+K / Ctrl+K command palette provides ARIA combobox search, keyboard arrows, and global hotkey", () => {
  const paletteSrc = fs.readFileSync(
    path.join(__dirname, "../components/CommandPaletteModal.tsx"),
    "utf8",
  );
  assert.match(paletteSrc, /role="combobox"/);
  assert.match(paletteSrc, /role="listbox"/);
  assert.match(paletteSrc, /aria-activedescendant/);
  assert.match(paletteSrc, /ArrowDown/);
  assert.match(paletteSrc, /ArrowUp/);
  assert.match(paletteSrc, /Escape/);

  const dashSrc = fs.readFileSync(
    path.join(__dirname, "../components/DashboardClient.tsx"),
    "utf8",
  );
  assert.match(dashSrc, /setCommandPaletteOpen/);
  assert.match(dashSrc, /event\.metaKey\s*\|\|\s*event\.ctrlKey/);
  assert.match(dashSrc, /Search…[\s\S]*header-search-kbd[\s\S]*⌘K/);
  assert.match(dashSrc, /Skip onboarding/);
});

test("accessible icon tooltips trigger on both :hover and :focus-visible", () => {
  const css = fs.readFileSync(path.join(__dirname, "../app/globals.css"), "utf8");
  assert.match(css, /\.has-tooltip:hover::after,\s*\.has-tooltip:focus-visible::after/);
  const dashSrc = fs.readFileSync(
    path.join(__dirname, "../components/DashboardClient.tsx"),
    "utf8",
  );
  assert.match(dashSrc, /data-tooltip="/);
});
