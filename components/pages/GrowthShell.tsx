import Link from "next/link";
import type { ReactNode } from "react";
import { BrandMark } from "../BrandGlyphs";
import { OFFICIAL_SOCIAL_PROFILES } from "../../lib/seo";
import { ThemeToggleButton } from "../ThemeToggle";

export function GrowthShell({
  children,
}: {
  children: ReactNode;
}) {
  return (
    <div className="growth-hub-shell">
      <header>
        <nav className="top-nav" aria-label="Primary navigation">
          <Link className="logo" href="/" aria-label="LeadGlut home">
            <BrandMark size={28} />
            <span>leadglut</span>
          </Link>
          <div className="nav-links">
            <Link href="/leads">Lead Directory</Link>
            <Link href="/tools">Free Tools</Link>
            <Link href="/solutions/google-maps-lead-finder-india">Maps Finder</Link>
            <Link href="/our-story">Our Story</Link>
            <Link href="/contact">Contact</Link>
          </div>
          <div className="nav-actions">
            <ThemeToggleButton className="icon-button" />
            <Link className="login-button" href="/?auth=signin">
              Sign in
            </Link>
            <Link className="nav-cta" href="/?signup=1">
              Get started <span>→</span>
            </Link>
          </div>
        </nav>
      </header>
      <main id="main-content" tabIndex={-1} className="growth-container">
        {children}
      </main>
      <footer className="landing-footer">
        <div className="footer-brand">
          <Link className="logo" href="/" aria-label="LeadGlut home">
            <BrandMark size={28} />
            <span>leadglut</span>
          </Link>
          <p>
            Verified local business leads across India, agency CRM, and WhatsApp outreach by{" "}
            <a href="https://webglut.in" rel="noopener noreferrer" target="_blank">
              Webglut
            </a>
            .
          </p>
          <div className="footer-social-row" aria-label="Official LeadGlut social profiles">
            {OFFICIAL_SOCIAL_PROFILES.map((profile) => (
              <a
                key={profile.url}
                className="footer-social-link"
                href={profile.url}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={`Visit ${profile.label} profile`}
              >
                {profile.label}
              </a>
            ))}
          </div>
        </div>
        <div className="footer-links">
          <div>
            <strong>Lead Markets</strong>
            <Link href="/leads">All 225+ Markets</Link>
            <Link href="/leads/dentists-in-mumbai">Dentists in Mumbai</Link>
            <Link href="/leads/real-estate-in-delhi-ncr">Real Estate in Delhi NCR</Link>
            <Link href="/leads/salons-spas-in-surat">Salons in Surat</Link>
            <Link href="/solutions/hindi-hinglish-whatsapp-lead-outreach">Hinglish Lead Guide</Link>
          </div>
          <div>
            <strong>Free Growth Tools</strong>
            <Link href="/tools">All 6 Free Tools</Link>
            <Link href="/tools/whatsapp-link-generator">WhatsApp Link &amp; QR</Link>
            <Link href="/tools/website-audit-checklist">Website Audit Grader</Link>
            <Link href="/tools/cold-call-opener-generator">Cold Call Script Maker</Link>
            <Link href="/tools/agency-proposal-maker">Agency Proposal Quote (₹)</Link>
          </div>
          <div>
            <strong>Company</strong>
            <Link href="/our-story">Our story</Link>
            <Link href="/contact">Contact</Link>
            <Link href="/privacy">Privacy</Link>
            <a href="/llms.txt">LLMs.txt</a>
          </div>
        </div>
        <div className="footer-bottom">
          <span>© 2026 LeadGlut by Webglut. Built for better growth.</span>
          <span>leadglut.in · hello@leadglut.com</span>
        </div>
      </footer>
    </div>
  );
}
