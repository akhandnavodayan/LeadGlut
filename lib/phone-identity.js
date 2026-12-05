"use strict";

function normalizePhoneToE164(value) {
  if (typeof value !== "string" || !value.trim() || !/^[+\d\s().-]+$/.test(value.trim())) {
    return null;
  }

  const input = value.trim();
  let digits = input.replace(/\D/g, "");
  if (input.startsWith("00")) digits = digits.slice(2);
  if (digits.startsWith("91") && digits.length === 12) digits = digits.slice(2);
  if (digits.length !== 10 || !/^[6-9]\d{9}$/.test(digits)) return null;
  return `+91${digits}`;
}

module.exports = { normalizePhoneToE164 };
