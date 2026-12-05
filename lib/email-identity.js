"use strict";

const disposableDomains = new Set([
  "10minutemail.com",
  "dispostable.com",
  "emailondeck.com",
  "fakeinbox.com",
  "getnada.com",
  "guerrillamail.com",
  "guerrillamailblock.com",
  "mail.tm",
  "mailcatch.com",
  "maildrop.cc",
  "mailinator.com",
  "mailinator.net",
  "mailnesia.com",
  "mohmal.com",
  "sharklasers.com",
  "tempmail.com",
  "temp-mail.org",
  "tempmailo.com",
  "throwawaymail.com",
  "trashmail.com",
  "yopmail.com",
]);

function canonicalEmail(email) {
  if (typeof email !== "string") return null;
  const normalized = email.trim().toLowerCase();
  const separator = normalized.lastIndexOf("@");
  if (separator <= 0 || separator === normalized.length - 1 || normalized.indexOf("@") !== separator) {
    return null;
  }

  let local = normalized.slice(0, separator).split("+", 1)[0];
  let domain = normalized.slice(separator + 1);
  if (!local || !/^[^\s@]+$/.test(local) || !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(domain)) {
    return null;
  }
  if (domain === "googlemail.com") domain = "gmail.com";
  if (domain === "gmail.com") local = local.replace(/\./g, "");
  return local ? `${local}@${domain}` : null;
}

function isDisposableEmail(email) {
  const canonical = canonicalEmail(email);
  if (!canonical) return false;
  const domain = canonical.slice(canonical.lastIndexOf("@") + 1);
  return [...disposableDomains].some((blocked) => domain === blocked || domain.endsWith(`.${blocked}`));
}

module.exports = { canonicalEmail, isDisposableEmail };
