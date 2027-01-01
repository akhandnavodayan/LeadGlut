"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const ROOT = path.resolve(__dirname, "..");
const TOOL_PAGES = [
  ["app/tools/page.tsx", "/tools"],
  ["app/tools/outreach-templates/page.tsx", "/tools/outreach-templates"],
  ["app/tools/whatsapp-link-generator/page.tsx", "/tools/whatsapp-link-generator"],
  ["app/tools/agency-proposal-maker/page.tsx", "/tools/agency-proposal-maker"],
  ["app/tools/cold-call-opener-generator/page.tsx", "/tools/cold-call-opener-generator"],
  ["app/tools/website-audit-checklist/page.tsx", "/tools/website-audit-checklist"],
  ["app/tools/roi-calculator/page.tsx", "/tools/roi-calculator"],
];

test("every free tools page has unique metadata, a canonical path, and home/leads links", () => {
  const titles = new Set();
  for (const [file, canonicalPath] of TOOL_PAGES) {
    const source = fs.readFileSync(path.join(ROOT, file), "utf8");
    const title = source.match(/title:\s*"([^"]+)"/)?.[1];
    const description = source.match(/description:\s*"([^"]+)"/)?.[1];
    const pathOption = source.match(/path:\s*"([^"]+)"/)?.[1];

    assert.ok(title, `${file} must define a title`);
    assert.ok(!titles.has(title), `${file} title must be unique`);
    assert.ok(title.length <= 50, `${file} title must stay concise (<= 50 chars before suffix); got ${title.length}`);
    titles.add(title);
    assert.ok(description, `${file} must define a meta description`);
    assert.ok(
      description.length >= 100 && description.length <= 130,
      `${file} description must be 100-130 characters; got ${description.length}`,
    );
    assert.equal(pathOption, canonicalPath, `${file} must set its canonical metadata path`);
    assert.match(source, /buildPageMetadata\(/, `${file} must use shared metadata handling`);
    assert.match(source, /<GrowthShell>/, `${file} must render shared internal navigation`);
    assert.match(source, /href="\/leads"/, `${file} must link to /leads inside page body`);
    assert.match(source, /href="\/(\?signup=1)?"/, `${file} must link to / inside page body`);
    if (canonicalPath !== "/tools") {
      assert.match(source, /"@type":\s*"WebApplication"/, `${file} must emit WebApplication JSON-LD`);
    }
  }

  const shell = fs.readFileSync(path.join(ROOT, "components/pages/GrowthShell.tsx"), "utf8");
  assert.match(shell, /href="\/"/, "the shared shell must link to home");
  assert.match(shell, /href="\/leads"/, "the shared shell must link to the lead directory");
});
