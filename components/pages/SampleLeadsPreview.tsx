"use client";

import { useState } from "react";
import { LiquidGlassPillBar } from "../LiquidGlassPillBar";
import { MomentumCardDeck } from "../MomentumCardDeck";
import { SmartLink } from "../SmartLink";

type SampleCategoryKey = "clinics" | "salons" | "agencies" | "realestate";

type SampleLeadItem = {
  id: string;
  businessName: string;
  city: string;
  category: string;
  rating: string;
  signal: string;
  signalTone: "high" | "medium";
  maskedPhone: string;
  channels: string[];
  score: number;
};

const SAMPLE_CATEGORIES: Array<{ id: SampleCategoryKey; label: string; marketHref: string }> = [
  { id: "clinics", label: "Dental & Clinics", marketHref: "/leads/dentists-in-lucknow" },
  { id: "salons", label: "Salons & Spas", marketHref: "/leads/salons-spas-in-jaipur" },
  { id: "agencies", label: "Coaching & Institutes", marketHref: "/leads/coaching-institutes-in-delhi-ncr" },
  { id: "realestate", label: "Real Estate & Interiors", marketHref: "/leads/real-estate-in-pune" },
];

const SAMPLE_LEADS_BY_CATEGORY: Record<SampleCategoryKey, SampleLeadItem[]> = {
  clinics: [
    {
      id: "sample-clinic-1",
      businessName: "Aarav Dental & Implant Centre",
      city: "Gomti Nagar, Lucknow",
      category: "Dental Clinic",
      rating: "4.7★ (118)",
      signal: "No website · WhatsApp active",
      signalTone: "high",
      maskedPhone: "+91 98••• ••410",
      channels: ["WhatsApp", "SMS", "Call"],
      score: 94,
    },
    {
      id: "sample-clinic-2",
      businessName: "City Care Skin & Laser Studio",
      city: "Indiranagar, Bengaluru",
      category: "Dermatology",
      rating: "4.6★ (84)",
      signal: "Slow mobile site · Needs booking funnel",
      signalTone: "high",
      maskedPhone: "+91 97••• ••829",
      channels: ["WhatsApp", "Email", "Instagram"],
      score: 91,
    },
    {
      id: "sample-clinic-3",
      businessName: "Verma Physiotherapy Clinic",
      city: "Civil Lines, Prayagraj",
      category: "Physiotherapy",
      rating: "4.8★ (62)",
      signal: "Verified GMB phone · Ready for website pitch",
      signalTone: "medium",
      maskedPhone: "+91 94••• ••205",
      channels: ["WhatsApp", "SMS"],
      score: 88,
    },
  ],
  salons: [
    {
      id: "sample-salon-1",
      businessName: "Velvet Scissors Unisex Salon",
      city: "Vaishali Nagar, Jaipur",
      category: "Hair & Makeup",
      rating: "4.6★ (142)",
      signal: "Active Instagram · No booking page",
      signalTone: "high",
      maskedPhone: "+91 96••• ••314",
      channels: ["Instagram", "WhatsApp"],
      score: 92,
    },
    {
      id: "sample-salon-2",
      businessName: "Glow & GRACE Bridal Studio",
      city: "Banjara Hills, Hyderabad",
      category: "Bridal Makeup",
      rating: "4.9★ (95)",
      signal: "No SSL website · Phone verified",
      signalTone: "high",
      maskedPhone: "+91 99••• ••671",
      channels: ["WhatsApp", "SMS", "Call"],
      score: 90,
    },
    {
      id: "sample-salon-3",
      businessName: "Urban Grooming Lounge",
      city: "Alkapuri, Vadodara",
      category: "Salon & Spa",
      rating: "4.5★ (73)",
      signal: "Listed on Maps · Missing online reviews CTA",
      signalTone: "medium",
      maskedPhone: "+91 98••• ••519",
      channels: ["WhatsApp", "Email"],
      score: 85,
    },
  ],
  agencies: [
    {
      id: "sample-coaching-1",
      businessName: "Sankalp NEET & JEE Academy",
      city: "Rajendra Nagar, Patna",
      category: "Coaching Institute",
      rating: "4.7★ (210)",
      signal: "Outdated form · WhatsApp inquiry ready",
      signalTone: "high",
      maskedPhone: "+91 93••• ••908",
      channels: ["WhatsApp", "SMS", "Email"],
      score: 93,
    },
    {
      id: "sample-coaching-2",
      businessName: "Apex Spoken English & IELTS",
      city: "Sector 17, Chandigarh",
      category: "Test Prep",
      rating: "4.8★ (134)",
      signal: "No lead capture pixel · Phone verified",
      signalTone: "high",
      maskedPhone: "+91 98••• ••142",
      channels: ["WhatsApp", "Call"],
      score: 89,
    },
    {
      id: "sample-coaching-3",
      businessName: "BrightStep Coding Bootcamp",
      city: "Vijay Nagar, Indore",
      category: "IT Training",
      rating: "4.6★ (57)",
      signal: "Instagram bio link missing CRM form",
      signalTone: "medium",
      maskedPhone: "+91 95••• ••774",
      channels: ["Instagram", "WhatsApp", "Email"],
      score: 86,
    },
  ],
  realestate: [
    {
      id: "sample-re-1",
      businessName: "Shreeji Homes & Plots",
      city: "Baner, Pune",
      category: "Real Estate",
      rating: "4.5★ (68)",
      signal: "No property landing page · High ticket",
      signalTone: "high",
      maskedPhone: "+91 98••• ••603",
      channels: ["WhatsApp", "SMS", "Call"],
      score: 95,
    },
    {
      id: "sample-re-2",
      businessName: "KalaKriti Modular Kitchens",
      city: "Salt Lake, Kolkata",
      category: "Interior Design",
      rating: "4.8★ (109)",
      signal: "Active Instagram · Missing quote funnel",
      signalTone: "high",
      maskedPhone: "+91 90••• ••488",
      channels: ["Instagram", "WhatsApp", "Email"],
      score: 91,
    },
    {
      id: "sample-re-3",
      businessName: "Nirman Civil & Turnkey Builders",
      city: "S.G. Highway, Ahmedabad",
      category: "Architecture & Build",
      rating: "4.6★ (79)",
      signal: "Slow brochure PDF site · Phone verified",
      signalTone: "medium",
      maskedPhone: "+91 97••• ••390",
      channels: ["WhatsApp", "Call"],
      score: 87,
    },
  ],
};

const PLATFORM_GUARANTEES = [
  {
    title: "Pay-As-You-Go Economy",
    detail: "No mandatory ₹5,000+/month US SaaS lock-in. Unlock qualified +91 leads at ₹1/lead via Razorpay UPI & cards.",
  },
  {
    title: "Direct Multi-Channel CRM",
    detail: "Save prospects once, track reply stages and follow-up reminders, and launch WhatsApp Web, Google Messages SMS, or SMTP email.",
  },
  {
    title: "Server-Verified Security & Wallet Ledger",
    detail: "Owner/manager/telecaller RBAC, HMAC-verified Razorpay webhooks, and idempotent double-entry wallet debits so duplicate clicks never double-charge.",
  },
];

export function SampleLeadsPreview({
  onUnlockClick,
}: {
  onUnlockClick: () => void;
}) {
  const [selectedCategory, setSelectedCategory] = useState<SampleCategoryKey>("clinics");
  const currentTab = SAMPLE_CATEGORIES.find((c) => c.id === selectedCategory) || SAMPLE_CATEGORIES[0];
  const sampleLeads = SAMPLE_LEADS_BY_CATEGORY[selectedCategory];

  return (
    <section
      className="testimonials-section reveal"
      id="testimonials"
      data-reveal
      aria-label="Live lead format preview and platform architecture"
    >
      <div className="section-heading">
        <span className="panel-kicker">Interactive Lead Preview</span>
        <h2>See what unlocks before you sign up.</h2>
        <p>
          Preview real LeadGlut card data — industry category, website audit gap, masked +91 phone readiness,
          and multi-channel outreach actions. Phone numbers unmask immediately when unlocked inside your workspace.
        </p>
      </div>

      <LiquidGlassPillBar
        role="tablist"
        ariaLabel="Sample lead categories"
        className="sample-preview-tabs"
        buttonClassName="sample-preview-tab"
        activeButtonClassName="active"
        activeId={selectedCategory}
        onSelect={(id) => setSelectedCategory(id as SampleCategoryKey)}
        items={SAMPLE_CATEGORIES.map((tab) => ({ id: tab.id, label: tab.label }))}
      />

      <MomentumCardDeck className="sample-preview-grid is-carousel" ariaLabel="Sample business lead cards">
        {sampleLeads.map((item) => (
          <article key={item.id} className="sample-preview-card">
            <div className="sample-preview-head">
              <div>
                <span className="sample-preview-category">{item.category}</span>
                <h3>{item.businessName}</h3>
                <small>{item.city}</small>
              </div>
              <span className="sample-preview-score" title="Lead fit signal score">
                Fit {item.score}/100
              </span>
            </div>
            <div className="sample-preview-meta">
              <span className={item.signalTone === "high" ? "sample-signal-high" : "sample-signal-med"}>
                {item.signal}
              </span>
              <span className="sample-rating">{item.rating}</span>
            </div>
            <div className="sample-preview-footer">
              <div>
                <small>Verified +91 contact</small>
                <code>{item.maskedPhone}</code>
              </div>
              <button
                type="button"
                className="text-button"
                onClick={onUnlockClick}
              >
                Unlock for ₹1 →
              </button>
            </div>
            <div className="sample-preview-channels">
              {item.channels.map((ch) => (
                <span key={ch}>{ch}</span>
              ))}
            </div>
          </article>
        ))}
      </MomentumCardDeck>

      <div className="sample-preview-actions">
        <SmartLink href={currentTab.marketHref} className="text-button">
          Browse full {currentTab.label} market →
        </SmartLink>
        <button type="button" className="primary-button" onClick={onUnlockClick}>
          Start searching free →
        </button>
      </div>

      <div className="testimonial-grid sample-pillars-grid" aria-label="Built-in platform guarantees">
        {PLATFORM_GUARANTEES.map((pillar) => (
          <article key={pillar.title} className="sample-pillar-card">
            <h3>{pillar.title}</h3>
            <p>{pillar.detail}</p>
          </article>
        ))}
      </div>
    </section>
  );
}
