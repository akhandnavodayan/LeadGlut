"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { CopyPitchButton } from "../seo/CopyPitchButton";

const NICHES = [
  "Dental Clinic",
  "Real Estate Builder",
  "Beauty Salon / Spa",
  "Restaurant / Cafe",
  "Interior Designer",
  "Coaching Institute",
] as const;

const GOALS = [
  { id: "website", label: "Website Build / Redesign" },
  { id: "maps", label: "Google Maps Ranking & Reviews" },
  { id: "whatsapp", label: "WhatsApp Automation & Leads" },
] as const;

export function ColdCallOpenerTool() {
  const [niche, setNiche] = useState<(typeof NICHES)[number]>("Dental Clinic");
  const [city, setCity] = useState("Mumbai");
  const [language, setLanguage] = useState<"Hinglish" | "English" | "Hindi">("Hinglish");
  const [goal, setGoal] = useState<(typeof GOALS)[number]["id"]>("website");
  const [agencyName, setAgencyName] = useState("Webglut Studio");

  const scripts = useMemo(() => {
    const cleanCity = city.trim() || "your city";
    const cleanAgency = agencyName.trim() || "our agency";
    const offerMap = {
      website: {
        en: "turning Google Maps visitors into direct WhatsApp bookings with a fast mobile landing page",
        hi: "Google Maps se aane wale clients ko seedhe fast website + WhatsApp booking link par lane",
      },
      maps: {
        en: "ranking higher in the top 3 Google Maps pack so local buyers call you directly",
        hi: "Google Maps par top 3 results me rank kara kar direct phone calls badhane",
      },
      whatsapp: {
        en: "automating instant WhatsApp catalog replies and appointment follow-ups",
        hi: "WhatsApp par instant reply aur automated customer follow-up setup karne",
      },
    }[goal];

    let opener = "";
    if (language === "Hinglish") {
      opener = `Namaste, main ${cleanAgency} se bol raha hoon — sir/ma'am maine abhi ${cleanCity} me aapka ${niche} Google Maps par dekha. Aapke reviews kaafi strong hain, bas ek chhoti si website/digital gap dikhi jisse daily customers competitor ke paas jaa rahe hain. Agar 30 seconds dein, toh kya main WhatsApp par 2-minute free audit bhej doon jisse ${offerMap.hi} me madad mile?`;
    } else if (language === "Hindi") {
      opener = `नमस्ते जी, मैं ${cleanAgency} से बात कर रहा हूँ। मैंने अभी ${cleanCity} में गूगल मैप्स पर आपका ${niche} देखा — आपकी रेटिंग बहुत अच्छी है, लेकिन वेबसाइट/डिजिटल लिंक न होने से कई ग्राहक दूसरे विकल्प पर चले जाते हैं। क्या मैं आपको व्हाट्सऐप पर 60-सेकंड का मुफ्त ऑडिट भेज दूँ?`;
    } else {
      opener = `Hi there, this is ${cleanAgency} calling. I was reviewing top-rated ${niche.toLowerCase()} listings in ${cleanCity} on Google Maps—your customer reputation stands out, though there's a clear gap ${offerMap.en}. Not looking to pitch anything heavy on a cold call—may I drop a 60-second personalized audit link on your WhatsApp so you can glance at it whenever free?`;
    }

    const objections = [
      {
        title: "“Abhi requirement nahi hai” / Not interested right now",
        reply: `Bilkul samajhta hoon sir! Main sell karne ke liye nahi bhej raha—sirf 3 quick issues dikhane ke liye audit link WhatsApp kar raha hoon jo aap apni existing team se bhi theek karwa sakte hain. Is number par WhatsApp hai na?`,
      },
      {
        title: "“Details WhatsApp par bhej do” / Send on WhatsApp",
        reply: `Done sir, abhi bhej raha hoon! Audit me top 2 quick fixes highlight kiye hain for ${cleanCity} ${niche.toLowerCase()} searches — dekh kar bas 'OK' likh dena agar demo call rakhni ho.`,
      },
      {
        title: "“Already kisi agency ke saath kaam kar rahe hain”",
        reply: `Bahut badhiya sir! Phir toh aap aur jaldi samajh jayenge—main aapko ek quick second-opinion checklist bhej deta hoon for ${niche.toLowerCase()}, zero obligation.`,
      },
    ];

    return { opener, objections };
  }, [niche, city, language, goal, agencyName]);

  return (
    <section className="tool-panel" aria-label="Cold Call and Voice Note Generator">
      <div className="growth-grid-2" style={{ marginTop: 0, alignItems: "start" }}>
        <div style={{ display: "grid", gap: 14 }}>
          <label>
            Target Niche
            <select value={niche} onChange={(e) => setNiche(e.target.value as (typeof NICHES)[number])}>
              {NICHES.map((n) => (
                <option key={n} value={n}>{n}</option>
              ))}
            </select>
          </label>
          <label>
            Prospect City
            <input type="text" value={city} onChange={(e) => setCity(e.target.value)} placeholder="e.g., Surat" />
          </label>
          <label>
            Your Agency / Name
            <input type="text" value={agencyName} onChange={(e) => setAgencyName(e.target.value)} placeholder="Webglut Studio" />
          </label>
          <label>
            Pitch Goal
            <select value={goal} onChange={(e) => setGoal(e.target.value as (typeof GOALS)[number]["id"])}>
              {GOALS.map((g) => (
                <option key={g.id} value={g.id}>{g.label}</option>
              ))}
            </select>
          </label>
          <div>
            <span className="panel-kicker">Language</span>
            <div className="growth-chip-grid">
              {(["Hinglish", "English", "Hindi"] as const).map((lang) => (
                <button
                  key={lang}
                  type="button"
                  className="growth-link-chip"
                  onClick={() => setLanguage(lang)}
                  style={language === lang ? { borderColor: "#5b4cf5", fontWeight: 700 } : undefined}
                >
                  {lang}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="growth-card">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
            <span className="panel-kicker">30-Second Opener ({language})</span>
            <CopyPitchButton text={scripts.opener} label="Copy opener" />
          </div>
          <div className="growth-pitch-box">{scripts.opener}</div>

          <span className="panel-kicker" style={{ marginTop: 10 }}>
            Top 3 Objection Replies
          </span>
          <div style={{ display: "grid", gap: 10 }}>
            {scripts.objections.map((obj) => (
              <div key={obj.title} className="growth-pitch-box" style={{ padding: 12, fontSize: 13 }}>
                <strong style={{ display: "block", marginBottom: 4 }}>{obj.title}</strong>
                <span>{obj.reply}</span>
              </div>
            ))}
          </div>

          <div className="growth-cta-row">
            <Link
              className="primary-button"
              href={`/?signup=1&niche=${encodeURIComponent(niche)}&city=${encodeURIComponent(city.trim() || "Mumbai")}`}
            >
              Find {niche} Numbers in {city || "India"} @ ₹1 <span>→</span>
            </Link>
          </div>
        </div>
      </div>
    </section>
  );
}
