"use strict";

/**
 * Strips Unicode Private Use Area icon glyphs (such as Google Maps' `\uE0C8` location pin),
 * zero-width characters, and collapses repeated whitespace into a clean single space.
 */
function cleanLeadText(value) {
  return String(value ?? "")
    .replace(/[\uE000-\uF8FF]/g, " ")
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

module.exports = {
  cleanLeadText,
};
