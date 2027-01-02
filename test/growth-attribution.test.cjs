"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { describe, it } = require("node:test");

const {
  buildGrowthShareUrl,
  extractReferrerHost,
  inferDefaultSourceForPath,
  parseGrowthAttributionFromUrl,
  sanitizeAttributionPayload,
  sanitizeAttributionToken,
  sanitizeLandingPath,
  sanitizeReferralCode,
} = require("../lib/growth-attribution-core");

describe("growth attribution and referral capture", () => {
  it("extracts explicit UTM parameters and referral codes safely", () => {
    const parsed = parseGrowthAttributionFromUrl(
      "https://leadglut.in/tools/whatsapp-link-generator?ref=ak_2027&utm_source=Instagram&utm_medium=Reels+Bio&utm_campaign=Challenge-100",
      "https://l.instagram.com/",
    );
    assert.equal(parsed.referralCode, "AK_2027");
    assert.deepEqual(parsed.attribution, {
      source: "instagram",
      medium: "reels_bio",
      campaign: "challenge-100",
      content: "",
      landingPath: "/tools/whatsapp-link-generator",
      referrerHost: "instagram.com",
      hasExplicitSignal: true,
    });
  });

  it("infers clean organic channels when UTM parameters are absent", () => {
    assert.equal(inferDefaultSourceForPath("/tools/agency-proposal-maker", ""), "tools");
    assert.equal(inferDefaultSourceForPath("/leads/dentists-in-surat", ""), "seo_leads");
    assert.equal(
      inferDefaultSourceForPath("/solutions/justdial-google-maps-leads-alternative", ""),
      "seo_solutions",
    );
    assert.equal(inferDefaultSourceForPath("/", "peerlist.io"), "peerlist");
    assert.equal(inferDefaultSourceForPath("/", ""), "direct");
  });

  it("ignores internal LeadGlut and Webglut hosts as external referrers", () => {
    assert.equal(extractReferrerHost("https://leadglut.in/leads"), "");
    assert.equal(extractReferrerHost("https://webglut.me/?tab=Wallet"), "");
    assert.equal(extractReferrerHost("https://www.google.com/search?q=leadglut"), "google.com");
  });

  it("sanitizes untrusted attribution payloads strictly", () => {
    const clean = sanitizeAttributionPayload({
      source: "  <script>PeerList</script>!! ",
      medium: "spotlight_launch_" + "x".repeat(80),
      campaign: "Jan 2027 Launch",
      landingPath: "/leads/dentists-in-mumbai?foo=bar#hash",
      referrerHost: "https://evil.test",
    });
    assert.equal(clean?.source, "script_peerlist_script");
    assert.equal(clean?.medium.length, 40);
    assert.equal(clean?.campaign, "jan_2027_launch");
    assert.equal(clean?.landingPath, "/leads/dentists-in-mumbai");
    assert.equal(sanitizeAttributionToken("  *** ", 20), "");
    assert.equal(sanitizeReferralCode("ab"), "");
    assert.equal(sanitizeReferralCode("lg-win99"), "LG-WIN99");
    assert.equal(sanitizeLandingPath("no-slash?x=1"), "/no-slash");
  });

  it("builds consistent UTM-tagged share URLs for referrals", () => {
    const url = buildGrowthShareUrl("https://leadglut.in/", "akhand01", "whatsapp");
    assert.equal(
      url,
      "https://leadglut.in/?ref=AKHAND01&utm_source=whatsapp&utm_medium=referral",
    );
  });

  it("mounts global attribution tracker and auto-referral hooks cleanly", () => {
    const layoutSrc = fs.readFileSync(path.resolve(__dirname, "../app/layout.tsx"), "utf8");
    const dashboardSrc = fs.readFileSync(
      path.resolve(__dirname, "../components/DashboardClient.tsx"),
      "utf8",
    );
    const homeSrc = fs.readFileSync(
      path.resolve(__dirname, "../components/pages/HomeClient.tsx"),
      "utf8",
    );
    assert.match(layoutSrc, /<GrowthAttributionTracker\s*\/>/);
    assert.match(dashboardSrc, /readPendingReferralCode/);
    assert.match(dashboardSrc, /<ReferralWalletCard/);
    assert.doesNotMatch(dashboardSrc, /saved-milestone-strip/);
    assert.match(homeSrc, /225\+ Lead Markets/);
  });
});
