"use client";

import { useEffect } from "react";

/**
 * Closes active dialogs on Escape and restores keyboard focus back to the
 * element that triggered the modal once it closes.
 */
export function useDialogEscapeAndFocus(isOpen: boolean, onClose: () => void) {
  useEffect(() => {
    if (!isOpen || typeof document === "undefined") return;
    const previousFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      if (previousFocus && document.contains(previousFocus)) {
        previousFocus.focus();
      }
    };
  }, [isOpen, onClose]);
}
