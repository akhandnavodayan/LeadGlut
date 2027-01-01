const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

test("prefers-reduced-motion is respected and the landing hero avoids heavy animation bundles", () => {
  const css = fs.readFileSync(path.join(__dirname, "../app/globals.css"), "utf8");
  const hero = fs.readFileSync(path.join(__dirname, "../components/pages/LandingHeroVisual.tsx"), "utf8");
  const orb = fs.readFileSync(path.join(__dirname, "../components/pages/SageOrbCanvas.tsx"), "utf8");
  const landing = fs.readFileSync(path.join(__dirname, "../components/pages/LandingPage.tsx"), "utf8");
  const admin = fs.readFileSync(path.join(__dirname, "../app/admin/page.tsx"), "utf8");
  const homePage = fs.readFileSync(path.join(__dirname, "../components/pages/HomeClient.tsx"), "utf8");
  const dashboard = fs.readFileSync(path.join(__dirname, "../components/DashboardClient.tsx"), "utf8");

  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(hero, /aria-hidden="true"/);
  assert.doesNotMatch(hero, /framer-motion|SageOrbCanvas|getBoundingClientRect/);
  assert.match(orb, /prefers-reduced-motion: reduce/);
  assert.match(orb, /if \(reducedMotion \|\| !orb\.current\) return;/);
  assert.match(landing, /prefersReduced \? "auto" : "smooth"/);
  assert.match(admin, /prefersReduced \? "auto" : "smooth"/);
  assert.match(homePage, /prefersReduced \? "auto" : "smooth"/);
  assert.match(dashboard, /prefersReduced \? "auto" : "smooth"/);
  assert.doesNotMatch(admin, /behavior:\s*"smooth"/);
  assert.doesNotMatch(homePage, /behavior:\s*"smooth"/);
  assert.doesNotMatch(dashboard, /behavior:\s*"smooth"/);
});
