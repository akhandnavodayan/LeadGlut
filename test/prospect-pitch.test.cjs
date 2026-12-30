"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { computeLeadProspectScore, matchesPoolIntentFilter } = require("../lib/prospect-score");
const {
  buildPersonalizedPitch,
  generateAiPitchWithFallback,
  resolveSpintax,
  substituteTemplateVariables,
} = require("../lib/pitch-personalizer");
const { renderOutreachTemplate } = require("../lib/outreach-templates");

test("computeLeadProspectScore scores high-intent leads and matches pool filters cleanly", () => {
  const hotMedical = computeLeadProspectScore({
    name: "Shanti Medical Store",
    phone: "+919876543210",
    instagram: "https://instagram.com/shantimedical",
    website: "",
    rating: 3.6,
    reviews: 24,
  });
  assert.ok(hotMedical.score >= 70);
  assert.equal(hotMedical.tier, "hot");
  assert.equal(hotMedical.websiteTag, "social_only");
  const pureNoSite = computeLeadProspectScore({ name: "No Site", phone: "9876543210", website: "", instagram: "" });
  assert.equal(pureNoSite.websiteTag, "no_website");
  assert.equal(matchesPoolIntentFilter({ name: "Shanti Medical", phone: "9876543210", website: "" }, "hot"), false);
  assert.equal(
    matchesPoolIntentFilter(
      { name: "Shanti Medical", phone: "9876543210", email: "a@b.com", website: "" },
      "hot",
    ),
    true,
  );
  assert.equal(
    matchesPoolIntentFilter({ name: "Site Co", website: "http://legacy-clinic.in", phone: "9876543210" }, "no_website"),
    true,
  );
  assert.equal(
    matchesPoolIntentFilter({ name: "Low Rating", rating: 3.4, website: "https://ok.com" }, "low_rating"),
    true,
  );
  assert.equal(
    matchesPoolIntentFilter({ name: "Good Site", rating: 4.7, website: "https://ok.com" }, "low_rating"),
    false,
  );
});

test("resolveSpintax produces deterministic seeded variations, supports nesting, and preserves JSON braces", () => {
  const tpl = "{Namaste|Hello|Hi} {ji|sir} — {{name || \"Owner\"}}!";
  const rendered = substituteTemplateVariables(tpl, { id: "lead-a", phone: "9999999999" });
  assert.match(rendered, /^(Namaste|Hello|Hi) (ji|sir) — Owner!$/);

  const nested = resolveSpintax("{A|{B|C}}", { seed: "seed-1" });
  assert.ok(["A", "B", "C"].includes(nested));

  const jsonUntouched = resolveSpintax('{"foo": "bar"} {Yes|No}', { seed: "seed-2" });
  assert.ok(jsonUntouched.startsWith('{"foo": "bar"} '));
});

test("renderOutreachTemplate evaluates legacy tags, fallbacks, and Spintax together", () => {
  const msg = renderOutreachTemplate(
    "{Namaste|Hello} <B_Name> from {{city || \"your city\"}} ({{website_gap}})",
    { id: "lead-1", name: "City Care Dental", phone: "9876543210", location: "", website: "" },
  );
  assert.match(msg, /^(Namaste|Hello) City Care Dental from your city \(website missing\)$/);
});

test("buildPersonalizedPitch & generateAiPitchWithFallback work with zero external AI key", async () => {
  const waPitch = buildPersonalizedPitch({
    lead: { id: "l1", name: "Apex Clinic", location: "Lucknow", category: "dental", website: "" },
    channel: "whatsapp",
    tone: "hinglish",
  });
  assert.equal(waPitch.usedAi, false);
  assert.ok(waPitch.renderedBody.includes("Apex Clinic"));
  assert.ok(waPitch.renderedBody.includes("Lucknow"));

  const fallbackAi = await generateAiPitchWithFallback({
    lead: { id: "l2", name: "Gupta Pharma", location: "Kanpur", website: "http://gupta.in" },
    channel: "email",
    tone: "english",
    apiKey: "",
  });
  assert.equal(fallbackAi.usedAi, false);
  assert.ok(fallbackAi.subject && fallbackAi.subject.includes("Gupta Pharma"));
  assert.match(fallbackAi.renderedBody, /SSL/i);
});
