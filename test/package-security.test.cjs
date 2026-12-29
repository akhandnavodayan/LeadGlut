"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const PROJECT_ROOT = path.resolve(__dirname, "..");

function parseMajorMinorPatch(rawVersion = "") {
  const match = String(rawVersion).match(/(\d+)\.(\d+)\.(\d+)/);
  assert.ok(match, `Expected semver version in "${rawVersion}"`);
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function compareSemver(a, b) {
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

test("web and worker dependencies stay at patched floors against critical/high CVEs", () => {
  const webPkg = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, "package.json"), "utf8"));
  const waPkg = JSON.parse(
    fs.readFileSync(path.join(PROJECT_ROOT, "whatsapp-server/package.json"), "utf8"),
  );

  // mongodb >= 7.9.0 patches SRV validation (GHSA-qmhq-mh7j-xr7c) & OIDC confusion (GHSA-c5cf-gf4q-92vj)
  assert.ok(
    compareSemver(parseMajorMinorPatch(webPkg.dependencies.mongodb), [7, 9, 0]) >= 0,
    `Expected web mongodb >= 7.9.0, got ${webPkg.dependencies.mongodb}`,
  );
  // firebase-admin >= 14.7.0 resolves transitive uuid & Google SDK advisories
  assert.ok(
    compareSemver(parseMajorMinorPatch(webPkg.dependencies["firebase-admin"]), [14, 7, 0]) >= 0,
    `Expected web firebase-admin >= 14.7.0, got ${webPkg.dependencies["firebase-admin"]}`,
  );
  assert.ok(
    compareSemver(parseMajorMinorPatch(waPkg.dependencies["firebase-admin"]), [14, 7, 0]) >= 0,
    `Expected worker firebase-admin >= 14.7.0, got ${waPkg.dependencies["firebase-admin"]}`,
  );
  // postcss override >= 8.5.23 resolves path traversal/CSS stringify advisories inside Next 15
  assert.ok(
    compareSemver(parseMajorMinorPatch(webPkg.overrides?.postcss), [8, 5, 23]) >= 0,
    `Expected postcss override >= 8.5.23, got ${webPkg.overrides?.postcss}`,
  );
  // mongoose >= 9.13.7 resolves critical transitive mongodb driver CVEs in whatsapp-server
  assert.ok(
    compareSemver(parseMajorMinorPatch(waPkg.dependencies.mongoose), [9, 13, 7]) >= 0,
    `Expected worker mongoose >= 9.13.7, got ${waPkg.dependencies.mongoose}`,
  );
});

test("Dependabot configuration covers web, whatsapp-server, and GitHub Actions", () => {
  const dependabotPath = path.join(PROJECT_ROOT, ".github/dependabot.yml");
  assert.equal(fs.existsSync(dependabotPath), true, ".github/dependabot.yml is missing");
  const yml = fs.readFileSync(dependabotPath, "utf8");
  assert.match(yml, /^version:\s*2/m);
  assert.match(yml, /package-ecosystem:\s*"npm"/);
  assert.match(yml, /directory:\s*"\/"/);
  assert.match(yml, /directory:\s*"\/whatsapp-server"/);
  assert.match(yml, /package-ecosystem:\s*"github-actions"/);
  assert.match(yml, /interval:\s*"weekly"/);
});
