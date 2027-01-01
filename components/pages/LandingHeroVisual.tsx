export function LandingHeroVisual() {
  return (
    <div className="hero-visual landing-orb-visual" aria-hidden="true">
      <div className="glow"></div>
      <div className="orb">
        <span className="orb-inner"></span>
        <span className="orb-word">
          find
          <br />
          your
          <br />
          fit
        </span>
      </div>
      <div className="float-card card-top glass-status-card">
        <span className="mini-avatar coral">✦</span>
        <span>
          <span className="font-semibold">New lead match</span>
          <small>Ready to review</small>
        </span>
        <span className="match">High intent</span>
      </div>
      <div className="float-card card-bottom glass-status-card">
        <span className="check-circle">✓</span>
        <span>
          <span className="font-semibold">Workspace ready</span>
          <small>Start reviewing leads</small>
        </span>
      </div>
      <span className="sparkle-one">✦</span>
      <span className="sparkle-two">✦</span>
    </div>
  );
}
