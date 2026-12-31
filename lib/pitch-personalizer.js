"use strict";

const { computeLeadProspectScore } = require("./prospect-score");

function hashSeedToUint32(seed) {
  const str = String(seed || "leadglut");
  let hash = 0x811c9dc5;
  for (let i = 0; i < str.length; i += 1) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/**
 * Resolves single or nested `{Hi|Namaste|Hello}` Spintax expressions deterministically
 * per seed/lead so every recipient gets natural variation without copy-paste repetition.
 */
function resolveSpintax(input, { seed = "default", variantOffset = 0 } = {}) {
  if (typeof input !== "string" || !input.includes("{") || !input.includes("|")) {
    return typeof input === "string" ? input : "";
  }
  let current = input;
  let state = (hashSeedToUint32(seed) + Number(variantOffset || 0)) >>> 0;
  const nextRand = () => {
    // Mulberry32 deterministic step
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  // Resolve innermost `{a|b}` blocks first up to 6 nesting levels.
  const innermostRe = /\{([^{}\r\n]*\|[^{}\r\n]*)\}/g;
  for (let pass = 0; pass < 6; pass += 1) {
    let changed = false;
    current = current.replace(innermostRe, (full, body) => {
      // Ignore JSON-like `{"key": "val"}` fragments.
      if (/":\s*/.test(body)) return full;
      const parts = body.split("|");
      if (parts.length < 2) return full;
      changed = true;
      const idx = Math.floor(nextRand() * parts.length) % parts.length;
      return parts[idx];
    });
    if (!changed) break;
  }
  return current;
}

/**
 * Substitutes Handlebars-style fallback tags `{{field || "fallback"}}` in addition to
 * `<B_Name>` tags, then evaluates Spintax.
 */
function substituteTemplateVariables(template, lead = {}, extra = {}) {
  if (typeof template !== "string") return "";
  const city = String(lead.location || extra.city || "").trim();
  const business = String(lead.name || "").trim();
  const category = String(lead.category || lead.work || extra.category || "").trim();
  const phone = String(lead.phone || "").trim();
  const website = String(lead.website || "").trim();
  const scoreInfo = computeLeadProspectScore(lead);

  const websiteGap =
    scoreInfo.websiteTag === "no_website"
      ? "website missing"
      : scoreInfo.websiteTag === "social_only"
        ? "sirf social page (no dedicated website)"
        : scoreInfo.insecureHttp
          ? "HTTPS SSL missing"
          : "speed & mobile polish";

  const fieldMap = {
    name: business,
    business,
    b_name: business,
    location: city,
    city,
    category,
    work: category,
    phone,
    number: phone,
    website,
    website_gap: websiteGap,
    audit_url: String(extra.auditUrl || "").trim(),
    quote_url: String(extra.quoteUrl || "").trim(),
    unsubscribe_url: String(extra.unsubscribeUrl || "").trim(),
  };

  let out = template.replace(/\{\{\s*([^}]+?)\s*\}\}/g, (_, expr) => {
    const options = expr.split("||").map((part) => part.trim());
    for (const opt of options) {
      const literalMatch = opt.match(/^["'](.*)["']$/);
      if (literalMatch) {
        if (literalMatch[1]) return literalMatch[1];
        continue;
      }
      const val = fieldMap[opt.toLowerCase()];
      if (typeof val === "string" && val.trim()) {
        return val.trim();
      }
    }
    return "";
  });

  if (extra.resolveSpintax !== false) {
    out = resolveSpintax(out, {
      seed: extra.spintaxSeed || `${lead.id || business}:${phone}`,
      variantOffset: extra.variantOffset || 0,
    });
  }
  return out;
}

function buildPersonalizedPitch({
  lead = {},
  channel = "whatsapp",
  tone = "hinglish",
  audit = null,
  seed,
} = {}) {
  const cleanTone = ["hinglish", "english", "hindi"].includes(tone) ? tone : "hinglish";
  const cleanChannel = ["whatsapp", "sms", "email"].includes(channel) ? channel : "whatsapp";
  const name = String(lead.name || "").trim() || (cleanTone === "english" ? "there" : "Sir/Ma'am");
  const city = String(lead.location || "").trim();
  const category = String(lead.category || lead.work || "").trim();
  const scoreInfo = computeLeadProspectScore(lead);

  const cityPhrase = city ? ` (${city})` : "";
  const catPhrase = category ? `${category} ` : "";

  let gapReasonEn = "a modern mobile booking website";
  let gapReasonHi = "ek fast mobile website aur Google inquiry setup";
  if (audit && Array.isArray(audit.issues) && audit.issues.length > 0) {
    gapReasonEn = audit.issues[0];
    gapReasonHi = audit.issues[0];
  } else if (scoreInfo.websiteTag === "no_website") {
    gapReasonEn = "no website is linked on Google yet, so local searches go to competitors";
    gapReasonHi = "abhi Google par website link nahi dikh rahi, jisse local customers competitors ke paas jaa rahe hain";
  } else if (scoreInfo.websiteTag === "social_only") {
    gapReasonEn = "customers only see a social profile instead of a fast Google-indexed website";
    gapReasonHi = "abhi sirf social profile hai, dedicated website aur WhatsApp booking page nahi hai";
  } else if (scoreInfo.insecureHttp) {
    gapReasonEn = "the site opens over HTTP without an SSL security badge";
    gapReasonHi = "website par abhi HTTPS SSL security nahi hai (Not Secure warning dikhta hai)";
  } else if (scoreInfo.hasRating && Number(scoreInfo.rating) < 4.0) {
    gapReasonEn = `upgrading customer conversion alongside your ${scoreInfo.rating}★ listing`;
    gapReasonHi = `${scoreInfo.rating}★ profile ke saath website aur QR feedback se trust 2x ho sakta hai`;
  }

  let body = "";
  let subject = "";

  if (cleanTone === "english") {
    if (cleanChannel === "sms") {
      body = `{Hi|Hello} ${name} team${cityPhrase}, noticed ${gapReasonEn}. We build fast mobile websites for ${catPhrase}businesses starting ₹2,000. Reply YES for 2 live demos.`;
    } else if (cleanChannel === "email") {
      subject = `{Quick website idea|2 live demo ideas} for ${name}${cityPhrase}`;
      body = `{Hi|Hello} ${name} team,\n\nI was looking at ${catPhrase}businesses${cityPhrase} and noticed ${gapReasonEn}.\n\nWe help businesses launch a fast, mobile-first website with direct WhatsApp inquiries in 48 hours.\n\nJust reply "DEMO" and I will share 2 tailored previews for ${name}.`;
    } else {
      body = `{Hi|Hello} *${name}*${cityPhrase},\n\nI checked your ${catPhrase}profile and noticed ${gapReasonEn}.\n\nWe can set up a crisp mobile website + direct WhatsApp button for ${name} starting ₹2,000.\n\n{Would you like to see 2 sample demos?|Reply DEMO if you want to check a sample link.}`;
    }
  } else if (cleanTone === "hindi") {
    if (cleanChannel === "sms") {
      body = `नमस्ते ${name} जी${cityPhrase}, ${gapReasonHi}। हम ₹2,000 से मोबाइल फ्रेंडली वेबसाइट + WhatsApp बुकिंग सेटअप करते हैं। डेमो के लिए DEMO रिप्लाई करें।`;
    } else if (cleanChannel === "email") {
      subject = `${name}${cityPhrase} के लिए वेबसाइट और ऑनलाइन बुकिंग प्रस्ताव`;
      body = `नमस्ते ${name} जी,\n\nहमने ${city ? `${city} में ` : ""}आपकी ${catPhrase}प्रोफ़ाइल देखी — ${gapReasonHi}।\n\nहम 48 घंटे में ${name} के लिए तेज़ मोबाइल वेबसाइट और डायरेक्ट WhatsApp/QR सिस्टम बना देते हैं।\n\nडेमो देखने के लिए कृपया इस ईमेल पर DEMO रिप्लाई करें।`;
    } else {
      body = `नमस्ते *${name}* जी${cityPhrase},\n\nआपकी ${catPhrase}प्रोफ़ाइल देखकर लगा कि ${gapReasonHi}।\n\nहम ₹2,000 से एक साफ मोबाइल वेबसाइट + WhatsApp इंक्वायरी बटन तैयार कर देते हैं।\n\n{क्या मैं आपको 2 सैंपल डेमो भेजूं?|डेमो देखने के लिए बस DEMO लिखकर भेजें।}`;
    }
  } else {
    // Default natural Hinglish
    if (cleanChannel === "sms") {
      body = `{Namaste|Hello} ${name} ji${cityPhrase}, ${gapReasonHi}. Hum sirf Rs.2,000 me mobile website + WhatsApp setup kar dete hain. Demo ke liye YES reply karein.`;
    } else if (cleanChannel === "email") {
      subject = `{Quick website idea|Website & QR setup} for ${name}${cityPhrase}`;
      body = `{Namaste|Hello} ${name} team,\n\nHumne ${city ? `${city} me ` : ""}aapke ${catPhrase}business ko dekha — ${gapReasonHi}.\n\nHum 48 hours me ${name} ke liye fast mobile website + counter QR / WhatsApp inquiry system launch kar sakte hain (starting ₹2,000).\n\n2 live demos dekhne ke liye bas reply karein.`;
    } else {
      body = `{Namaste|Hi|Hello} *${name}* ji${cityPhrase},\n\nAapke ${catPhrase}business ke baare me ek quick suggestion tha — ${gapReasonHi}.\n\nHum aapke liye fast mobile website + direct WhatsApp inquiry setup sirf ₹2,000 me ready kar sakte hain.\n\n{Kya main aapko 2 sample demos bheju?|Reply *DEMO* agar aap preview dekhna chahein.}`;
    }
  }

  const rendered = resolveSpintax(body, { seed: seed || `${lead.id || name}:${cleanChannel}` });
  const renderedSubject = subject
    ? resolveSpintax(subject, { seed: seed || `${lead.id || name}:${cleanChannel}` })
    : "";

  return {
    channel: cleanChannel,
    tone: cleanTone,
    spintaxTemplate: body,
    renderedBody: rendered,
    ...(renderedSubject ? { subject: renderedSubject } : {}),
    openingHook: rendered.split("\n")[0] || "",
    prospectScore: scoreInfo,
    usedAi: false,
  };
}

async function generateAiPitchWithFallback({
  lead = {},
  channel = "whatsapp",
  tone = "hinglish",
  audit = null,
  seed,
  apiKey = process.env.GEMINI_API_KEY,
} = {}) {
  const baseline = buildPersonalizedPitch({ lead, channel, tone, audit, seed });
  const cleanKey = typeof apiKey === "string" ? apiKey.trim() : "";
  if (!cleanKey) {
    return baseline;
  }

  try {
    const prompt = [
      `Write one short, polite ${tone} cold ${channel} outreach message (max 70 words) to a local Indian business.`,
      `Business: ${lead.name || "Local business"}`,
      lead.category ? `Category: ${lead.category}` : "",
      lead.location ? `City: ${lead.location}` : "",
      baseline.prospectScore.websiteTag === "no_website" ? "Gap: No website listed yet" : "",
      lead.website ? `Website: ${lead.website}` : "",
      lead.rating ? `Rating: ${lead.rating} stars` : "",
      "Include one curly Spintax greeting like {Namaste|Hi} and do NOT invent fake metrics or claim past client work.",
    ]
      .filter(Boolean)
      .join("\n");

    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${encodeURIComponent(cleanKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: prompt }] }],
          generationConfig: { maxOutputTokens: 180, temperature: 0.65 },
        }),
        signal: AbortSignal.timeout(6000),
      },
    );
    if (!response.ok) return baseline;
    const data = await response.json().catch(() => null);
    const aiText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (typeof aiText !== "string" || aiText.trim().length < 20) {
      return baseline;
    }
    const cleanAi = aiText.trim().slice(0, 1200);
    return {
      ...baseline,
      spintaxTemplate: cleanAi,
      renderedBody: resolveSpintax(cleanAi, { seed: seed || `${lead.id || ""}:${channel}` }),
      usedAi: true,
    };
  } catch {
    return baseline;
  }
}

module.exports = {
  buildPersonalizedPitch,
  generateAiPitchWithFallback,
  resolveSpintax,
  substituteTemplateVariables,
};
