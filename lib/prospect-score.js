"use strict";

const { auditLeadWebsite } = require("./lead-crm");

/**
 * Computes a deterministic 0-100 prospecting intent score and signal tags
 * for Find Leads & Saved Leads prioritization (no paid third-party APIs needed).
 */
function computeLeadProspectScore(lead = {}) {
  const name = typeof lead.name === "string" ? lead.name.trim() : "";
  const phoneDigits = String(lead.phone || "").replace(/\D/g, "");
  const email = typeof lead.email === "string" ? lead.email.trim() : "";
  const instagram = typeof lead.instagram === "string" ? lead.instagram.trim() : "";
  const website = typeof lead.website === "string" ? lead.website.trim() : "";
  const websiteAudit = auditLeadWebsite(website, instagram);
  const insecureHttp = websiteAudit.tag === "has_website" && website.toLowerCase().startsWith("http://");

  const hasPhone = phoneDigits.length >= 8;
  const hasEmail = email.includes("@");
  const hasInstagram = Boolean(instagram);

  const ratingNum = Number(lead.rating);
  const hasRating = Number.isFinite(ratingNum) && ratingNum > 0;
  const reviewNum = Number(lead.reviews ?? lead.reviewCount);
  const hasReviews = Number.isFinite(reviewNum) && reviewNum > 0;

  let score = name ? 8 : 0;
  const badges = [];

  if (hasPhone) score += 25;
  if (hasEmail) score += 10;
  if (hasInstagram) score += 10;

  if (websiteAudit.tag === "no_website") {
    score += 35;
    badges.push("No Website");
  } else if (websiteAudit.tag === "social_only") {
    score += 25;
    badges.push("Social Only");
  } else if (insecureHttp) {
    score += 20;
    badges.push("HTTP / No SSL");
  } else {
    score += 6;
  }

  if (hasPhone) badges.push("Mobile Ready");
  if (hasInstagram && badges.length < 3) badges.push("Has Instagram");

  if (hasRating) {
    if (ratingNum < 4.0) {
      score += 12;
      if (badges.length < 3) badges.push(`Low Rating (${ratingNum.toFixed(1)}★)`);
    } else {
      score += 8;
    }
  }
  if (hasReviews && reviewNum >= 15) {
    score += 8;
  }

  const clamped = Math.max(0, Math.min(100, Math.round(score)));
  const tier = clamped >= 70 ? "hot" : clamped >= 45 ? "warm" : "standard";

  return {
    score: clamped,
    tier,
    websiteTag: websiteAudit.tag,
    websiteLabel: insecureHttp ? "HTTP (No SSL)" : websiteAudit.label,
    insecureHttp,
    hasPhone,
    hasEmail,
    hasInstagram,
    hasRating,
    rating: hasRating ? ratingNum : null,
    badges: badges.slice(0, 3),
  };
}

function matchesPoolIntentFilter(lead = {}, filterKey = "all") {
  if (!filterKey || filterKey === "all") return true;
  const info = computeLeadProspectScore(lead);
  if (filterKey === "hot") return info.tier === "hot";
  if (filterKey === "no_website") {
    return info.websiteTag === "no_website" || info.websiteTag === "social_only" || info.insecureHttp;
  }
  if (filterKey === "mobile_ready") return info.hasPhone;
  if (filterKey === "has_instagram") return info.hasInstagram;
  if (filterKey === "low_rating") return info.hasRating && Number(info.rating) < 4.0;
  return true;
}

module.exports = {
  computeLeadProspectScore,
  matchesPoolIntentFilter,
};
