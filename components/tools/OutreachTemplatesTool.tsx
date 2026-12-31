"use client";

import { useMemo, useState } from "react";
import { CopyPitchButton } from "../seo/CopyPitchButton";

type ScriptItem = {
  id: string;
  channel: "WhatsApp" | "SIM SMS" | "Cold Email" | "Hinglish";
  niche: string;
  title: string;
  body: string;
};

const SCRIPTS: ScriptItem[] = [
  {
    id: "wa-noweb-1",
    channel: "WhatsApp",
    niche: "No Website Prospects",
    title: "4.5★ Google Maps Rating, Missing Website Opener",
    body: "Hi {business_name} team! Noticed your great {rating}★ Google rating in {city}, but there's no dedicated website linked yet—so mobile searchers often go to competitors. Want me to build a live 1-page preview with your WhatsApp booking link today?",
  },
  {
    id: "hinglish-dentist",
    channel: "Hinglish",
    niche: "Dentists & Clinics",
    title: "Clinic Appointment & Map Rank Follow-Up",
    body: "Namaste {business_name} ji! {city} mein log Google Maps pe daily clinic search karte hain. Aapke listing pe ek fast mobile website + WhatsApp appointment link lagane se weekly patient calls boost ho sakti hain. Kya main 60-second audit share karun?",
  },
  {
    id: "wa-realtor",
    channel: "WhatsApp",
    niche: "Real Estate & Builders",
    title: "Site Visit & NRI Brochure Pitch",
    body: "Hello {business_name}, saw your active listings in {city}. We help builders convert Google Maps & property enquiries into instant WhatsApp brochure + site-visit bookings. Can I send a sample landing flow?",
  },
  {
    id: "wa-salon",
    channel: "WhatsApp",
    niche: "Salons & Spas",
    title: "Direct WhatsApp Booking & Reel Funnel",
    body: "Hi {business_name} team! People searching salons in {city} usually book within 5 minutes if pricing & WhatsApp slots are visible online. Interested in a quick website + automated festive offer flow?",
  },
  {
    id: "wa-coaching",
    channel: "WhatsApp",
    niche: "Coaching & Institutes",
    title: "Admission Batch Demo Booking Pitch",
    body: "Hi {business_name}, saw students checking your {city} centre on Google Maps. Adding a clear batch schedule page + 1-tap demo enquiry on WhatsApp increases parent trust immediately. Can I share 2 quick improvement ideas?",
  },
  {
    id: "hinglish-gym",
    channel: "Hinglish",
    niche: "Gyms & Fitness",
    title: "Zero-Commission Trial Pass Funnel",
    body: "Hi {business_name} team! {city} mein log nearby gym search karte hain—par agar quick 7-day trial WhatsApp link na dikhe toh lead miss ho jaati hai. Free audit scorecard bhejun kya?",
  },
  {
    id: "sms-short-1",
    channel: "SIM SMS",
    niche: "Universal Local B2B",
    title: "Crisp 150-Char Local SMS Opener",
    body: "Hi {business_name}, saw your top {city} listing on Google Maps. Sent 3 quick tips to get more direct calls without ads—reply YES for link.",
  },
  {
    id: "sms-website-gap",
    channel: "SIM SMS",
    niche: "Web Design Agencies",
    title: "No-Website SIM SMS Opener",
    body: "{business_name}: Customers searching your service in {city} don't see a website on your Maps card. Built a sample idea—want the preview link?",
  },
  {
    id: "email-audit",
    channel: "Cold Email",
    niche: "Interior Designers",
    title: "Portfolio Speed & Consultation Request Email",
    body: "Subject: Quick idea for {business_name}'s {city} consultation leads\n\nHi {business_name} team,\n\nI was browsing top interior studios in {city} and noticed your portfolio photos look great on Maps, though prospective homeowners don't have a fast mobile estimate request page on your link.\n\nWe created a 3-point breakdown to double direct consultation bookings without spending extra on ads. Worth sending over?\n\nBest regards,\n{your_name}",
  },
  {
    id: "email-b2b-ca",
    channel: "Cold Email",
    niche: "CA & Tax Consultants",
    title: "SME Retainer Clarity & Trust Email",
    body: "Subject: Helping founders in {city} find {business_name} faster\n\nHello {business_name},\n\nFounders comparing GST & compliance firms in {city} look closely at SSL trust, clear service pages, and fast consultation scheduling.\n\nHappy to share a brief complimentary audit highlighting 3 quick wins for your site—just reply 'Send' if useful.\n\nWarmly,\n{your_name}",
  },
  {
    id: "wa-followup-48h",
    channel: "WhatsApp",
    niche: "Follow-Up Nudge",
    title: "48-Hour Polite Bump",
    body: "Hi {business_name} — quick nudge in case my earlier message got buried during client hours. Still happy to share that free {city} visibility audit whenever you have 2 minutes.",
  },
  {
    id: "hinglish-restaurant",
    channel: "Hinglish",
    niche: "Restaurants & Cafes",
    title: "Direct Zero-Aggregator Ordering Pitch",
    body: "Namaste {business_name} ji! {city} mein dine-in & party orders direct WhatsApp menu link se lene par Swiggy/Zomato commission bach sakti hai. Demo QR menu dikhaun?",
  },
];

const CHANNELS = ["All", "WhatsApp", "Hinglish", "SIM SMS", "Cold Email"] as const;

export function OutreachTemplatesTool() {
  const [selectedChannel, setSelectedChannel] = useState<(typeof CHANNELS)[number]>("All");
  const [query, setQuery] = useState("");

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return SCRIPTS.filter((item) => {
      if (selectedChannel !== "All" && item.channel !== selectedChannel) return false;
      if (!q) return true;
      return (
        item.title.toLowerCase().includes(q) ||
        item.niche.toLowerCase().includes(q) ||
        item.body.toLowerCase().includes(q)
      );
    });
  }, [selectedChannel, query]);

  return (
    <section className="tool-panel" aria-label="Cold Outreach Templates Library">
      <div style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "center", justifyContent: "space-between" }}>
        <div className="growth-chip-grid" style={{ marginTop: 0 }}>
          {CHANNELS.map((ch) => (
            <button
              key={ch}
              type="button"
              className="growth-link-chip"
              onClick={() => setSelectedChannel(ch)}
              style={
                selectedChannel === ch
                  ? { borderColor: "#22c55e", fontWeight: 700 }
                  : undefined
              }
            >
              {ch}
            </button>
          ))}
        </div>
        <label style={{ minWidth: 240, margin: 0 }}>
          <span className="sr-only">Filter outreach scripts</span>
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter by niche (dentist, salon, SMS...)"
          />
        </label>
      </div>

      <div className="growth-grid-2" style={{ marginTop: 8 }}>
        {filtered.map((item) => (
          <article key={item.id} className="growth-card">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
              <span className="panel-kicker">
                {item.channel} · {item.niche}
              </span>
              <CopyPitchButton text={item.body} label="Copy script" />
            </div>
            <h3>{item.title}</h3>
            <div className="growth-pitch-box">{item.body}</div>
          </article>
        ))}
      </div>
    </section>
  );
}
