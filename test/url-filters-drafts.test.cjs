"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const test = require("node:test");

const { parseDraftRecord, serializeDraftRecord } = require("../lib/idle-session-core");

test("URL filter helpers roundtrip tab/search/filter/category/stage and preserve external params", async () => {
  const { buildDashboardUrlSearch, parseDashboardUrlFilters } = await import(
    pathToFileURL(path.join(__dirname, "../lib/url-filters.ts")).href
  );

  const built = buildDashboardUrlSearch("?utm_source=email&tab=Overview", {
    tab: "Saved leads",
    q: "dental lucknow",
    filter: "replied",
    category: "Clinic",
    stage: "followup",
  });
  assert.match(built, /utm_source=email/);
  assert.match(built, /tab=Saved\+leads|tab=Saved%20leads/);
  assert.match(built, /q=dental\+lucknow|q=dental%20lucknow/);
  assert.match(built, /filter=replied/);

  const parsed = parseDashboardUrlFilters(built);
  assert.deepEqual(parsed, {
    tab: "Saved leads",
    q: "dental lucknow",
    filter: "replied",
    category: "Clinic",
    stage: "followup",
  });

  // Invalid filter values are ignored while defaults stay clean
  const stripped = buildDashboardUrlSearch(built, {
    tab: "Overview",
    q: "",
    filter: "all",
    category: "all",
    stage: "all",
  });
  assert.equal(stripped, "?utm_source=email");
});

test("auto-saved drafts scrub secrets, restore safely, and DashboardClient binds conditional beforeunload & alert inbox", () => {
  const raw = serializeDraftRecord({
    whatsappTemplate: "Hello <B_Name>",
    password: "do-not-persist-secrets",
    apiKey: "rzp_live_hidden",
  });
  const restored = parseDraftRecord(raw);
  assert.ok(restored);
  assert.equal(restored.data.whatsappTemplate, "Hello <B_Name>");
  assert.equal(restored.data.password, undefined);
  assert.equal(restored.data.apiKey, undefined);

  const dashSrc = fs.readFileSync(
    path.join(__dirname, "../components/DashboardClient.tsx"),
    "utf8",
  );
  assert.match(dashSrc, /hasUnsavedComposerDraft/);
  assert.match(dashSrc, /window\.addEventListener\("beforeunload"/);
  assert.match(dashSrc, /className="disabled-reason-hint"/);
  assert.match(dashSrc, /Mark all read|onMarkAllAlertsRead/);
});
