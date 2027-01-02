"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import { LayoutGrid, Search, X } from "lucide-react";
import { LayoutGroup, motion, useReducedMotion } from "framer-motion";
import { GlassSurface } from "./GlassSurface";
import { GLASS_SPRING_450 } from "../lib/glass-refraction";

export type QuickSearchItem = {
  id: string;
  label: string;
  hint?: string;
  onSelect: () => void;
};

type ExpandableSearchDockProps = {
  /** Primary tab/utility content visible when collapsed; shrinks to one round button when expanded. */
  children: ReactNode;
  query: string;
  onQueryChange: (next: string) => void;
  placeholder?: string;
  searchAriaLabel?: string;
  collapsedTabsAriaLabel?: string;
  quickItems?: QuickSearchItem[];
  className?: string;
  tone?: "auto" | "light" | "dark";
  onOpenStateChange?: (open: boolean) => void;
};

/**
 * Single-movement Search Expand dock:
 * Clicking the round search trigger expands it into a live frosted search field while sibling tabs/controls
 * compact into a single round button in one Framer Motion layout spring (not two opacity fades).
 * Focuses the real <input> synchronously inside the click gesture so mobile keyboards open at once,
 * and closing or pressing Escape restores the exact previous tab state and scroll position.
 */
export function ExpandableSearchDock({
  children,
  query,
  onQueryChange,
  placeholder = "Search tabs or leads…",
  searchAriaLabel = "Expand quick search",
  collapsedTabsAriaLabel = "Show tabs and restore view",
  quickItems = [],
  className = "",
  tone = "auto",
  onOpenStateChange,
}: ExpandableSearchDockProps) {
  const prefersReducedMotion = useReducedMotion();
  const [expanded, setExpanded] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const savedScrollYRef = useRef<number>(0);
  const rootRef = useRef<HTMLDivElement | null>(null);

  const springTransition = prefersReducedMotion
    ? { duration: 0.01 }
    : GLASS_SPRING_450;

  const focusInputNow = useCallback(() => {
    const input = inputRef.current;
    if (!input) return;
    try {
      input.focus({ preventScroll: true });
    } catch {
      input.focus();
    }
  }, []);

  const openSearch = useCallback(() => {
    savedScrollYRef.current = typeof window !== "undefined" ? window.scrollY : 0;
    // Focus synchronously within user tap/click so iOS/Android opens the virtual keyboard immediately.
    focusInputNow();
    setExpanded(true);
    onOpenStateChange?.(true);
    window.requestAnimationFrame(() => focusInputNow());
  }, [focusInputNow, onOpenStateChange]);

  const closeSearch = useCallback(
    (restoreScroll = true) => {
      const targetY = savedScrollYRef.current;
      inputRef.current?.blur();
      setExpanded(false);
      onOpenStateChange?.(false);
      if (restoreScroll && typeof window !== "undefined") {
        window.requestAnimationFrame(() => {
          window.scrollTo({ top: targetY, behavior: "auto" });
        });
      }
    },
    [onOpenStateChange],
  );

  useEffect(() => {
    if (!expanded) return;
    const onGlobalKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closeSearch(true);
      }
    };
    const onOutsidePointer = (event: PointerEvent) => {
      if (!rootRef.current) return;
      if (!rootRef.current.contains(event.target as Node)) {
        closeSearch(false);
      }
    };
    window.addEventListener("keydown", onGlobalKeyDown);
    window.addEventListener("pointerdown", onOutsidePointer);
    return () => {
      window.removeEventListener("keydown", onGlobalKeyDown);
      window.removeEventListener("pointerdown", onOutsidePointer);
    };
  }, [expanded, closeSearch]);

  const filteredQuickItems = useMemo(() => {
    const clean = query.trim().toLowerCase();
    if (!clean) return quickItems.slice(0, 5);
    return quickItems
      .filter((item) => `${item.label} ${item.hint || ""}`.toLowerCase().includes(clean))
      .slice(0, 5);
  }, [quickItems, query]);

  const handleInputKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeSearch(true);
      return;
    }
    if (event.key === "Enter" && filteredQuickItems.length > 0 && query.trim()) {
      event.preventDefault();
      const first = filteredQuickItems[0];
      first.onSelect();
      closeSearch(false);
    }
  };

  return (
    <div
      ref={rootRef}
      className={`lg-search-dock ${expanded ? "is-expanded" : "is-collapsed"} ${className}`.trim()}
      data-search-expanded={expanded ? "true" : "false"}
    >
      <LayoutGroup>
        <div className="lg-search-dock-row">
          <motion.div
            layout
            transition={springTransition}
            className={`lg-dock-tabs-slot${expanded ? " is-compacted" : ""}`}
          >
            {expanded ? (
              <motion.button
                layout
                type="button"
                className="lg-dock-round-btn lg-dock-restore-btn"
                aria-label={collapsedTabsAriaLabel}
                title="Back to tabs (Esc)"
                onClick={() => closeSearch(true)}
                transition={springTransition}
              >
                <LayoutGrid size={16} strokeWidth={2} aria-hidden="true" />
              </motion.button>
            ) : (
              <motion.div layout transition={springTransition} className="lg-dock-tabs-content">
                {children}
              </motion.div>
            )}
          </motion.div>

          <motion.div
            layout
            transition={springTransition}
            className={`lg-dock-search-slot${expanded ? " is-open" : ""}`}
          >
            <GlassSurface
              as="div"
              blur={14}
              tint={expanded ? 0.72 : 0.64}
              edge={0.88}
              bend={expanded ? 12 : 8}
              tone={tone}
              borderRadius={999}
              specularTracking
              className={`lg-dock-search-capsule${expanded ? " is-open" : ""}`}
            >
              <button
                type="button"
                className="lg-dock-search-trigger"
                aria-label={expanded ? "Search" : searchAriaLabel}
                title={expanded ? "Search" : "Quick search"}
                onClick={() => {
                  if (!expanded) openSearch();
                  else focusInputNow();
                }}
              >
                <Search size={15} strokeWidth={2} aria-hidden="true" />
              </button>

              <input
                ref={inputRef}
                type="search"
                value={query}
                tabIndex={expanded ? 0 : -1}
                aria-hidden={!expanded}
                aria-label={placeholder}
                placeholder={placeholder}
                className="lg-dock-search-input"
                onChange={(event) => onQueryChange(event.target.value)}
                onKeyDown={handleInputKeyDown}
              />

              {expanded && (
                <button
                  type="button"
                  className="lg-dock-search-close"
                  aria-label="Close search (Esc)"
                  title="Close (Esc)"
                  onClick={() => {
                    if (query) {
                      onQueryChange("");
                      focusInputNow();
                    } else {
                      closeSearch(true);
                    }
                  }}
                >
                  <X size={14} strokeWidth={2.2} aria-hidden="true" />
                </button>
              )}
            </GlassSurface>
          </motion.div>
        </div>
      </LayoutGroup>

      {expanded && filteredQuickItems.length > 0 && (
        <GlassSurface
          blur={16}
          tint={0.78}
          edge={0.88}
          bend={10}
          tone={tone}
          borderRadius={16}
          className="lg-dock-search-suggestions"
          role="listbox"
          aria-label="Quick matches"
        >
          {filteredQuickItems.map((item) => (
            <button
              key={item.id}
              type="button"
              role="option"
              aria-selected="false"
              className="lg-dock-suggestion-item"
              onClick={() => {
                item.onSelect();
                closeSearch(false);
              }}
            >
              <span>{item.label}</span>
              {item.hint && <small>{item.hint}</small>}
            </button>
          ))}
        </GlassSurface>
      )}
    </div>
  );
}
