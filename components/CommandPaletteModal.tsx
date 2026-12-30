"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Search, X } from "lucide-react";

export type CommandItem = {
  id: string;
  label: string;
  group: string;
  keywords?: string;
  shortcut?: string;
  onSelect: () => void;
};

export function CommandPaletteModal({
  open,
  commands,
  onClose,
}: {
  open: boolean;
  commands: CommandItem[];
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const filtered = useMemo(() => {
    const clean = query.trim().toLowerCase();
    if (!clean) return commands;
    return commands.filter((cmd) => {
      const hay = `${cmd.label} ${cmd.group} ${cmd.keywords || ""}`.toLowerCase();
      return hay.includes(clean);
    });
  }, [commands, query]);

  useEffect(() => {
    if (!open) {
      setQuery("");
      setActiveIndex(0);
      return;
    }
    const timer = window.setTimeout(() => inputRef.current?.focus(), 10);
    return () => window.clearTimeout(timer);
  }, [open]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  if (!open) return null;

  const activeItem = filtered[activeIndex] || filtered[0] || null;

  return (
    <div
      className="modal-backdrop command-palette-backdrop"
      role="presentation"
      onClick={onClose}
    >
      <div
        className="command-palette-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Quick command search"
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            onClose();
            return;
          }
          if (event.key === "ArrowDown") {
            event.preventDefault();
            setActiveIndex((prev) => (filtered.length ? (prev + 1) % filtered.length : 0));
            return;
          }
          if (event.key === "ArrowUp") {
            event.preventDefault();
            setActiveIndex((prev) => (filtered.length ? (prev - 1 + filtered.length) % filtered.length : 0));
            return;
          }
          if (event.key === "Enter" && activeItem) {
            event.preventDefault();
            activeItem.onSelect();
            onClose();
          }
        }}
      >
        <div className="command-palette-input-row">
          <Search size={16} aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Jump to a page or action…"
            role="combobox"
            aria-expanded="true"
            aria-controls="command-palette-listbox"
            aria-activedescendant={activeItem ? `cmd-opt-${activeItem.id}` : undefined}
            aria-autocomplete="list"
          />
          <button
            type="button"
            className="icon-button has-tooltip"
            aria-label="Close command menu"
            data-tooltip="Close (Esc)"
            onClick={onClose}
          >
            <X size={15} />
          </button>
        </div>

        <div
          id="command-palette-listbox"
          className="command-palette-list"
          role="listbox"
          aria-label="Matching workspace commands"
        >
          {filtered.length === 0 ? (
            <p className="command-palette-empty">
              No matching pages or actions for &ldquo;{query}&rdquo;.
            </p>
          ) : (
            filtered.map((cmd, idx) => {
              const selected = idx === activeIndex;
              return (
                <button
                  key={cmd.id}
                  id={`cmd-opt-${cmd.id}`}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  className={
                    selected ? "command-palette-option active" : "command-palette-option"
                  }
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => {
                    cmd.onSelect();
                    onClose();
                  }}
                >
                  <span className="command-palette-label">{cmd.label}</span>
                  <span className="command-palette-meta">
                    <small>{cmd.group}</small>
                    {cmd.shortcut && <kbd>{cmd.shortcut}</kbd>}
                  </span>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
