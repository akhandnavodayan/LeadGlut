"use client";

import { useEffect, useState } from "react";
import { Monitor, Moon, Sun } from "lucide-react";

export type ThemeMode = "light" | "dark" | "system";

const THEME_STORAGE_KEY = "leadglut-theme";

function resolveAppliedTheme(mode: ThemeMode): "light" | "dark" {
  if (mode === "light" || mode === "dark") return mode;
  if (typeof window !== "undefined" && window.matchMedia?.("(prefers-color-scheme: dark)").matches) {
    return "dark";
  }
  return "light";
}

export function applyThemePreference(mode: ThemeMode) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, mode);
  } catch {
    // Ignore storage quota errors
  }
  const resolved = resolveAppliedTheme(mode);
  document.documentElement.setAttribute("data-theme", resolved);
  document.documentElement.style.colorScheme = resolved;
}

export function getStoredThemePreference(): ThemeMode {
  if (typeof window === "undefined") return "system";
  try {
    const raw = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (raw === "dark" || raw === "light" || raw === "system") return raw;
  } catch {
    // Ignore storage errors
  }
  return "system";
}

export function ThemeToggleButton({ className = "" }: { className?: string }) {
  const [applied, setApplied] = useState<"light" | "dark">("light");

  useEffect(() => {
    const sync = () => {
      const mode = getStoredThemePreference();
      const resolved = resolveAppliedTheme(mode);
      setApplied(resolved);
      document.documentElement.setAttribute("data-theme", resolved);
      document.documentElement.style.colorScheme = resolved;
    };
    sync();
    const media = window.matchMedia?.("(prefers-color-scheme: dark)");
    const onMediaChange = () => {
      if (getStoredThemePreference() === "system") sync();
    };
    media?.addEventListener?.("change", onMediaChange);
    window.addEventListener("storage", sync);
    return () => {
      media?.removeEventListener?.("change", onMediaChange);
      window.removeEventListener("storage", sync);
    };
  }, []);

  const toggle = () => {
    const next: ThemeMode = applied === "dark" ? "light" : "dark";
    applyThemePreference(next);
    setApplied(next);
  };

  return (
    <button
      type="button"
      className={`theme-toggle-btn ${className}`.trim()}
      onClick={toggle}
      aria-label={applied === "dark" ? "Switch to light mode" : "Switch to dark mode"}
      title={applied === "dark" ? "Switch to light mode" : "Switch to dark mode"}
    >
      {applied === "dark" ? <Sun size={15} strokeWidth={1.9} /> : <Moon size={15} strokeWidth={1.9} />}
    </button>
  );
}

export function ThemeModeSelector() {
  const [mode, setMode] = useState<ThemeMode>("system");

  useEffect(() => {
    setMode(getStoredThemePreference());
  }, []);

  const handleSelect = (next: ThemeMode) => {
    setMode(next);
    applyThemePreference(next);
  };

  return (
    <div className="theme-selector-group" role="radiogroup" aria-label="Appearance theme">
      {(
        [
          ["light", "Light", Sun],
          ["dark", "Dark", Moon],
          ["system", "System", Monitor],
        ] as const
      ).map(([value, label, Icon]) => (
        <button
          key={value}
          type="button"
          role="radio"
          aria-checked={mode === value}
          className={`theme-mode-pill${mode === value ? " active" : ""}`}
          onClick={() => handleSelect(value)}
        >
          <Icon size={13} strokeWidth={1.9} />
          {label}
        </button>
      ))}
    </div>
  );
}
