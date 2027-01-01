"use client";

import { useState } from "react";
import Link from "next/link";

const QUICK_MARKETS = [
  { label: "Dentists in Mumbai", niche: "Dentist", city: "Mumbai", href: "/leads/dentists-in-mumbai" },
  { label: "Salons in Surat", niche: "Beauty Salon", city: "Surat", href: "/leads/salons-spas-in-surat" },
  { label: "Real Estate in Delhi NCR", niche: "Real Estate Agency", city: "Delhi NCR", href: "/leads/real-estate-in-delhi-ncr" },
  { label: "Interior Studios in Bengaluru", niche: "Interior Designer", city: "Bengaluru", href: "/leads/interior-designers-in-bengaluru" },
  { label: "Clinics in Indore", niche: "Medical Clinic", city: "Indore", href: "/leads/clinics-healthcare-in-indore" },
] as const;

export function LandingQuickFinder({
  onLaunchSignup,
}: {
  onLaunchSignup: (niche: string, city: string) => void;
}) {
  const [niche, setNiche] = useState("Dental Clinic");
  const [city, setCity] = useState("Mumbai");

  return (
    <section className="landing-quick-finder" aria-label="Try live market discovery">
      <div className="quick-finder-card">
        <div className="quick-finder-head">
          <span className="panel-kicker">Instant Indian B2B Market Launcher</span>
          <h2>Test any Indian city &amp; business niche right now</h2>
          <p>
            Pick a target city &amp; industry to pre-load live discovery for ₹1/lead—plus get a{" "}
            <strong>₹10 wallet bonus</strong> after +91 verification and your first ₹100 top-up.
          </p>
        </div>

        <form
          className="quick-finder-form"
          onSubmit={(e) => {
            e.preventDefault();
            onLaunchSignup(niche.trim() || "Dentist", city.trim() || "Mumbai");
          }}
        >
          <label>
            <span className="sr-only">Business category</span>
            <input
              type="text"
              value={niche}
              onChange={(e) => setNiche(e.target.value)}
              placeholder="e.g., Dentists, Salons, Builders..."
            />
          </label>
          <label>
            <span className="sr-only">City in India</span>
            <input
              type="text"
              value={city}
              onChange={(e) => setCity(e.target.value)}
              placeholder="e.g., Mumbai, Surat, Jaipur..."
            />
          </label>
          <button type="submit" className="primary-button">
            Find Leads at ₹1 <span>→</span>
          </button>
        </form>

        <div className="growth-chip-grid" style={{ marginTop: 14 }}>
          {QUICK_MARKETS.map((m) => (
            <Link key={m.href} className="growth-link-chip" href={m.href}>
              {m.label}
            </Link>
          ))}
          <Link className="growth-link-chip" href="/leads">
            Explore all 225+ markets →
          </Link>
        </div>
      </div>
    </section>
  );
}
