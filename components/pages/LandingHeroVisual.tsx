import { GlassSurface } from "../GlassSurface";

export function LandingHeroVisual() {
  return (
    <div className="hero-visual landing-saas-visual" aria-hidden="true">
      <div className="landing-mockup-glow" />

      <div className="landing-saas-frame">
        <aside className="landing-mock-sidebar">
          <div className="landing-mock-brand">
            <span className="landing-mock-dot" />
            <span>LeadGlut</span>
          </div>
          <nav className="landing-mock-nav">
            <span className="is-active">Overview</span>
            <span>Find leads</span>
            <span>Saved leads</span>
            <span>Wallet</span>
            <span>Settings</span>
          </nav>
          <div className="landing-mock-upgrade">
            <strong>Upgrade plan</strong>
            <small>Unlock auto-leads &amp; teams</small>
            <span className="landing-mock-upgrade-btn">Upgrade now</span>
          </div>
        </aside>

        <div className="landing-mock-main">
          <div className="landing-mock-topbar">
            <div>
              <strong>Overview</strong>
              <small>Verified B2B pipeline · India</small>
            </div>
            <span className="landing-mock-search">Search…</span>
          </div>

          <div className="landing-mock-kpis">
            <div className="landing-mock-kpi">
              <small>Wallet Balance</small>
              <strong>₹1,450</strong>
              <span className="is-up">↑ ₹1 / lead</span>
            </div>
            <div className="landing-mock-kpi">
              <small>Verified Pool</small>
              <strong>1,240</strong>
              <span className="is-up">↑ 18.4%</span>
            </div>
            <div className="landing-mock-kpi">
              <small>WhatsApp Sent</small>
              <strong>312</strong>
              <span className="is-up">↑ 24.1%</span>
            </div>
            <div className="landing-mock-kpi">
              <small>Reply Rate</small>
              <strong>19.6%</strong>
              <span className="is-indigo">Active</span>
            </div>
          </div>

          <div className="landing-mock-lower">
            <div className="landing-mock-chart-card">
              <div className="landing-mock-card-head">
                <strong>Outreach Overview</strong>
                <span>7 days</span>
              </div>
              <svg viewBox="0 0 260 92" className="landing-mock-svg" preserveAspectRatio="none">
                <defs>
                  <linearGradient id="landingMockIndigoFade" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#6d5dfc" stopOpacity="0.32" />
                    <stop offset="100%" stopColor="#6d5dfc" stopOpacity="0.02" />
                  </linearGradient>
                </defs>
                <line x1="8" y1="24" x2="252" y2="24" stroke="rgba(109,93,252,0.12)" strokeDasharray="3 3" />
                <line x1="8" y1="54" x2="252" y2="54" stroke="rgba(109,93,252,0.12)" strokeDasharray="3 3" />
                <path
                  d="M 8 76 C 36 52, 52 62, 78 58 C 106 54, 124 24, 150 32 C 176 40, 194 46, 218 36 C 236 28, 244 18, 252 12 L 252 84 L 8 84 Z"
                  fill="url(#landingMockIndigoFade)"
                />
                <path
                  d="M 8 76 C 36 52, 52 62, 78 58 C 106 54, 124 24, 150 32 C 176 40, 194 46, 218 36 C 236 28, 244 18, 252 12"
                  fill="none"
                  stroke="#5b4cf5"
                  strokeWidth="2.6"
                  strokeLinecap="round"
                />
              </svg>
            </div>

            <div className="landing-mock-bars-card">
              <div className="landing-mock-card-head">
                <strong>Top Niches</strong>
                <span>View all</span>
              </div>
              <div className="landing-mock-bar-list">
                <div>
                  <span>Dental Clinics</span>
                  <div className="landing-mock-track"><i style={{ width: "86%", background: "#6d5dfc" }} /></div>
                </div>
                <div>
                  <span>Hair Salons</span>
                  <div className="landing-mock-track"><i style={{ width: "68%", background: "#3b82f6" }} /></div>
                </div>
                <div>
                  <span>Real Estate</span>
                  <div className="landing-mock-track"><i style={{ width: "52%", background: "#10b981" }} /></div>
                </div>
                <div>
                  <span>Fitness Studios</span>
                  <div className="landing-mock-track"><i style={{ width: "36%", background: "#f59e0b" }} /></div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <GlassSurface
        blur={14}
        tint={0.72}
        edge={0.92}
        bend={14}
        borderRadius={14}
        specularTracking
        className="float-card card-top glass-status-card"
      >
        <div className="card-badge-row">
          <span className="pulse-dot" />
          <strong>Verified ₹1 / lead</strong>
        </div>
        <p>Filtered by city, category &amp; missing website</p>
      </GlassSurface>

      <GlassSurface
        blur={14}
        tint={0.72}
        edge={0.92}
        bend={14}
        borderRadius={14}
        specularTracking
        className="float-card card-bottom glass-status-card"
      >
        <strong>WhatsApp + SMS Ready</strong>
        <p>Send first message · Track replies</p>
      </GlassSurface>
    </div>
  );
}
