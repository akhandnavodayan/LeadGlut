"use client";

import { useRouter } from "next/navigation";
import { ReactNode, useEffect, useRef, useState } from "react";
import { shouldPrefetchOnConnection } from "../../lib/smart-prefetch";

export function LandingPage({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [showBackToTop, setShowBackToTop] = useState(false);
  const cursorRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!shouldPrefetchOnConnection()) return;
    const timer = window.setTimeout(() => {
      router.prefetch("/our-story");
      router.prefetch("/contact");
      router.prefetch("/tools");
      router.prefetch("/leads");
    }, 1200);
    return () => window.clearTimeout(timer);
  }, [router]);

  useEffect(() => {
    const observed = new WeakSet<HTMLElement>();
    const revealVisibleInViewport = () => {
      const revealItems = Array.from(document.querySelectorAll<HTMLElement>("[data-reveal]"));
      const thresholdY = window.innerHeight + 160;
      for (const item of revealItems) {
        if (!item.classList.contains("is-visible")) {
          const rect = item.getBoundingClientRect();
          if (rect.top <= thresholdY) {
            item.classList.add("is-visible");
          }
        }
        if (!observed.has(item)) {
          observed.add(item);
          observer.observe(item);
        }
      }
    };
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting || entry.boundingClientRect.top <= window.innerHeight + 160) {
            entry.target.classList.add("is-visible");
            observer.unobserve(entry.target);
          }
        }
      },
      { threshold: 0.01, rootMargin: "120px 0px 120px 0px" },
    );
    revealVisibleInViewport();
    const mutationObserver = new MutationObserver(() => revealVisibleInViewport());
    mutationObserver.observe(document.body, { childList: true, subtree: true });
    const fallbackTimer = window.setTimeout(revealVisibleInViewport, 450);
    const handleScroll = () => {
      setShowBackToTop(window.scrollY > 560);
      revealVisibleInViewport();
    };
    handleScroll();
    window.addEventListener("scroll", handleScroll, { passive: true });
    return () => {
      window.clearTimeout(fallbackTimer);
      mutationObserver.disconnect();
      observer.disconnect();
      window.removeEventListener("scroll", handleScroll);
    };
  }, []);

  useEffect(() => {
    const handlePointerMove = (event: PointerEvent) => {
      if (event.pointerType !== "mouse" || !cursorRef.current) return;
      cursorRef.current.style.transform = `translate3d(${event.clientX - 18}px, ${event.clientY - 18}px, 0)`;
    };
    window.addEventListener("pointermove", handlePointerMove, { passive: true });
    return () => window.removeEventListener("pointermove", handlePointerMove);
  }, []);

  const scrollToTop = () => {
    const prefersReduced = Boolean(
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches,
    );
    window.scrollTo({ top: 0, behavior: prefersReduced ? "auto" : "smooth" });
  };

  return (
    <div data-page="landing">
      {children}
      <div ref={cursorRef} className="cursor-glow" aria-hidden="true"></div>
      <button
        className={`back-to-top${showBackToTop ? " visible" : ""}`}
        type="button"
        onClick={scrollToTop}
        aria-label="Back to top"
        aria-hidden={!showBackToTop}
        tabIndex={showBackToTop ? 0 : -1}
      >
        <span>↑</span>
        <small>Top</small>
      </button>
    </div>
  );
}
