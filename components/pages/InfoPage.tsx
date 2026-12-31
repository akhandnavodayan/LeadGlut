import { ReactNode } from "react";
import { SmartLink } from "../SmartLink";

type InfoPageProps = {
  eyebrow: string;
  title: string;
  intro: string;
  children: ReactNode;
};

export function InfoPage({ eyebrow, title, intro, children }: InfoPageProps) {
  return (
    <main className="info-page">
      <header className="info-nav">
        <SmartLink className="logo" href="/" aria-label="LeadGlut home">
          <span className="logo-mark">L</span>
          <span>leadglut</span>
        </SmartLink>
        <nav className="info-nav-actions" aria-label="Primary navigation">
          <SmartLink className="info-back" href="/">Back to home</SmartLink>
          <SmartLink className="nav-cta" href="/?signup=1">Get started <span>→</span></SmartLink>
        </nav>
      </header>
      <article className="info-content" id="main-content" tabIndex={-1}>
        <div className="info-hero">
          <span className="panel-kicker">{eyebrow}</span>
          <h1>{title}</h1>
          <p>{intro}</p>
          <div className="info-hero-orbit" aria-hidden="true"><span>✦</span><i></i><b>leadglut</b></div>
        </div>
        <div className="info-body">{children}</div>
      </article>
      <footer className="info-footer">
        <span>© 2026 LeadGlut by Webglut</span>
        <nav aria-label="Footer navigation">
          <SmartLink href="/">Home</SmartLink>
          <SmartLink href="/our-story">Our story</SmartLink>
          <SmartLink href="/contact">Contact</SmartLink>
          <SmartLink href="/privacy">Privacy</SmartLink>
          <a href="/llms.txt">LLMs.txt</a>
        </nav>
      </footer>
    </main>
  );
}
