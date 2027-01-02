"use client";

import { useMemo, useState } from "react";
import Link from "next/link";

export type DirectoryCityItem = {
  slug: string;
  name: string;
  state: string;
  hubs: string[];
};

export type DirectoryIndustryItem = {
  slug: string;
  name: string;
  categoryQuery: string;
  typicalRetainerInr: string;
};

export function LeadsDirectoryBrowser({
  cities,
  industries,
}: {
  cities: DirectoryCityItem[];
  industries: DirectoryIndustryItem[];
}) {
  const [query, setQuery] = useState("");
  const [selectedCitySlug, setSelectedCitySlug] = useState<string>("all");

  const filteredIndustries = useMemo(() => {
    const q = query.trim().toLowerCase();
    return industries.filter((ind) => {
      if (!q) return true;
      return (
        ind.name.toLowerCase().includes(q) ||
        ind.categoryQuery.toLowerCase().includes(q) ||
        ind.slug.toLowerCase().includes(q) ||
        cities.some((c) => c.name.toLowerCase().includes(q))
      );
    });
  }, [industries, cities, query]);

  const visibleCities = useMemo(() => {
    const q = query.trim().toLowerCase();
    return cities.filter((c) => {
      if (selectedCitySlug !== "all" && c.slug !== selectedCitySlug) return false;
      if (!q) return true;
      const matchesCity =
        c.name.toLowerCase().includes(q) ||
        c.state.toLowerCase().includes(q) ||
        c.hubs.some((h) => h.toLowerCase().includes(q));
      const matchesIndustry = industries.some(
        (ind) => ind.name.toLowerCase().includes(q) || ind.categoryQuery.toLowerCase().includes(q),
      );
      return matchesCity || matchesIndustry;
    });
  }, [cities, industries, query, selectedCitySlug]);

  const customFinderHref = useMemo(() => {
    const q = query.trim();
    if (!q) return "/?signup=1";
    return `/?signup=1&niche=${encodeURIComponent(q)}`;
  }, [query]);

  return (
    <div style={{ marginTop: 20 }}>
      <div className="tool-panel" style={{ marginTop: 0, gap: 14 }}>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "center", justifyContent: "space-between" }}>
          <label style={{ flex: "1 1 280px", margin: 0 }}>
            Search any business niche or Indian city
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Try: Dentists, Surat, Weddings, Packers, Clinics, Indore..."
            />
          </label>
          <div style={{ display: "flex", alignItems: "flex-end", gap: 10 }}>
            <Link className="primary-button" href={customFinderHref}>
              Search Live in LeadGlut <span>→</span>
            </Link>
          </div>
        </div>
        <div className="growth-chip-grid" style={{ marginTop: 0 }}>
          <button
            type="button"
            className="growth-link-chip"
            onClick={() => setSelectedCitySlug("all")}
            style={selectedCitySlug === "all" ? { borderColor: "#5b4cf5", background: "#f0edfd", color: "#4f40e8", fontWeight: 700 } : undefined}
          >
            All {cities.length} Cities
          </button>
          {cities.map((c) => (
            <button
              key={c.slug}
              type="button"
              className="growth-link-chip"
              onClick={() => setSelectedCitySlug(c.slug)}
              style={selectedCitySlug === c.slug ? { borderColor: "#5b4cf5", background: "#f0edfd", color: "#4f40e8", fontWeight: 700 } : undefined}
            >
              {c.name}
            </button>
          ))}
        </div>
      </div>

      <div className="growth-grid-2">
        {filteredIndustries.map((ind) => (
          <article key={ind.slug} className="growth-card">
            <span className="panel-kicker">Typical Retainer: {ind.typicalRetainerInr}</span>
            <h3>{ind.name}</h3>
            <p>Select a city for localized Google Maps audit gaps, cold pitches &amp; FAQs:</p>
            <div className="growth-chip-grid">
              {visibleCities.map((city) => (
                <Link
                  key={`${ind.slug}-${city.slug}`}
                  className="growth-link-chip"
                  href={`/leads/${ind.slug}-in-${city.slug}`}
                >
                  {city.name}
                </Link>
              ))}
            </div>
          </article>
        ))}
      </div>
    </div>
  );
}
