import crypto from "node:crypto";
import dns from "node:dns/promises";
import fs from "node:fs";
import net from "node:net";
import chromium from "@sparticuz/chromium";
import puppeteer from "puppeteer-core";

const clean = (value) => String(value || "").replace(/\s+/g, " ").trim();
const emailPattern = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i;
const autoSearches = [
  { category: "dental clinics", city: "Delhi" },
  { category: "coaching institutes", city: "Mumbai" },
  { category: "real estate agencies", city: "Bengaluru" },
  { category: "gyms and fitness studios", city: "Hyderabad" },
  { category: "salons and spas", city: "Pune" },
  { category: "chartered accountants", city: "Kolkata" },
  { category: "restaurants", city: "Chennai" },
  { category: "interior designers", city: "Ahmedabad" },
  { category: "private schools", city: "Jaipur" },
  { category: "diagnostic laboratories", city: "Lucknow" },
  { category: "law firms", city: "Gurugram" },
  { category: "physiotherapy clinics", city: "Indore" },
];

function publicUrl(value) {
  try {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol) || !url.hostname || isPrivateHostname(url.hostname)) return "";
    return url.href;
  } catch {
    return "";
  }
}

function isPrivateAddress(address) {
  if (net.isIPv4(address)) {
    const [first, second] = address.split(".").map(Number);
    return first === 10
      || first === 127
      || (first === 169 && second === 254)
      || (first === 172 && second >= 16 && second <= 31)
      || (first === 192 && second === 168)
      || first === 0;
  }
  if (net.isIPv6(address)) {
    const normalized = address.toLowerCase();
    if (normalized.startsWith("::ffff:")) {
      const mapped = normalized.slice("::ffff:".length);
      if (net.isIPv4(mapped)) return isPrivateAddress(mapped);
    }
    return normalized === "::1"
      || normalized === "::"
      || normalized.startsWith("fc")
      || normalized.startsWith("fd")
      || normalized.startsWith("fe8")
      || normalized.startsWith("fe9")
      || normalized.startsWith("fea")
      || normalized.startsWith("feb");
  }
  return true;
}

function isPrivateHostname(hostname) {
  const normalized = hostname.toLowerCase().replace(/\.$/, "");
  return normalized === "localhost"
    || normalized.endsWith(".localhost")
    || normalized.endsWith(".local")
    || normalized === "metadata.google.internal"
    || (net.isIP(normalized) > 0 && isPrivateAddress(normalized));
}

async function isSafePublicUrl(value) {
  const url = publicUrl(value);
  if (!url) return false;
  try {
    const addresses = await dns.lookup(new URL(url).hostname, { all: true });
    return addresses.length > 0 && addresses.every(({ address }) => !isPrivateAddress(address));
  } catch {
    return false;
  }
}

function instagramProfile(value) {
  try {
    const url = new URL(value);
    if (!/^(www\.)?instagram\.com$/i.test(url.hostname)) return "";
    const handle = url.pathname.split("/").filter(Boolean)[0];
    return handle && !/^(accounts|explore|reels|stories|direct|about)$/i.test(handle)
      ? `https://www.instagram.com/${handle}/`
      : "";
  } catch {
    return "";
  }
}

async function findPublicContacts(browser, website) {
  const url = publicUrl(website);
  if (!url || !(await isSafePublicUrl(url))) return { email: null, instagram: null };
  const page = await browser.newPage();
  page.setDefaultTimeout(10000);
  try {
    await page.setRequestInterception(true);
    page.on("request", async (request) => {
      if (await isSafePublicUrl(request.url())) await request.continue();
      else await request.abort("blockedbyclient");
    });
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 20000 });
    const contacts = await page.$$eval("a", (links) => links.map((link) => ({
      href: link.href,
      text: link.textContent || "",
    })));
    const instagram = contacts.map((contact) => instagramProfile(contact.href)).find(Boolean) || null;
    const email = contacts.map((contact) => contact.href.replace(/^mailto:/i, ""))
      .map((value) => value.match(emailPattern)?.[0] || "")
      .find(Boolean)
      || (await page.evaluate(() => document.body?.innerText || "")).match(emailPattern)?.[0]
      || null;
    return { email, instagram };
  } catch {
    return { email: null, instagram: null };
  } finally {
    await page.close().catch(() => undefined);
  }
}

function getChromePath() {
  const candidates = [
    process.env.CHROME_EXECUTABLE_PATH || "",
  ];
  return candidates.find((candidate) => candidate && fs.existsSync(candidate));
}

async function launchBrowser() {
  const executablePath = getChromePath();
  if (executablePath) {
    return puppeteer.launch({ headless: true, executablePath, args: ["--disable-gpu"] });
  }
  if (process.platform !== "linux" || process.arch !== "x64") {
    throw new Error("Chrome was not found. Install Chrome or set CHROME_EXECUTABLE_PATH.");
  }
  return puppeteer.launch({
    args: await puppeteer.defaultArgs({
      args: [...chromium.args, "--disable-gpu"],
      headless: "shell",
    }),
    executablePath: await chromium.executablePath(),
    headless: "shell",
  });
}

function indianMobileNumber(value) {
  const digits = clean(value).replace(/\D/g, "");
  const mobile = digits.startsWith("91") && digits.length === 12
    ? digits.slice(2)
    : digits.startsWith("0") && digits.length === 11
      ? digits.slice(1)
      : digits;
  return /^[6-9]\d{9}$/.test(mobile) ? mobile : null;
}

function isPurchased(lead = {}) {
  return Boolean(lead.buyerUid || lead.purchasedBy || lead.buyerId)
    || lead.isSold === true
    || lead.status === "purchased";
}

async function persistAvailableLead(db, job, leaseId, lead) {
  const jobRef = db.collection("discoveryJobs").doc(job.id);
  const newLeadRef = db.collection("leads").doc(lead.id);
  const legacyId = crypto.createHash("sha256")
    .update(`${lead.businessName.toLowerCase()}|${lead.city.toLowerCase()}`)
    .digest("hex");
  const legacyLeadRef = db.collection("leads").doc(legacyId);
  const resultRef = jobRef.collection("results").doc(lead.id);
  const legacyResultRef = jobRef.collection("results").doc(legacyId);
  const userRef = db.collection("users").doc(job.userId);

  return db.runTransaction(async (transaction) => {
    const [jobSnapshot, phoneLeadSnapshot, legacyLeadSnapshot, resultSnapshot, legacyResultSnapshot] = await Promise.all([
      transaction.get(jobRef),
      transaction.get(newLeadRef),
      transaction.get(legacyLeadRef),
      transaction.get(resultRef),
      transaction.get(legacyResultRef),
    ]);
    if (!jobSnapshot.exists || jobSnapshot.get("status") !== "running" || jobSnapshot.get("leaseId") !== leaseId) {
      throw new Error("Discovery job lease was lost.");
    }
    const jobData = jobSnapshot.data() || {};
    if (resultSnapshot.exists || legacyResultSnapshot.exists) {
      return { found: Number(jobData.found ?? 0), saved: Number(jobData.saved ?? 0), duplicate: true };
    }
    if (Number(jobData.found ?? 0) >= Number(jobData.target ?? 0)) {
      return { found: Number(jobData.found ?? 0), saved: Number(jobData.saved ?? 0), targetReached: true };
    }

    const useLegacyId = legacyLeadSnapshot.exists
      && (!phoneLeadSnapshot.exists || isPurchased(legacyLeadSnapshot.data() || {}));
    const leadRef = useLegacyId ? legacyLeadRef : newLeadRef;
    const chosenLeadId = useLegacyId ? legacyId : lead.id;
    const existingSnapshot = useLegacyId ? legacyLeadSnapshot : phoneLeadSnapshot;
    const existing = existingSnapshot.data() || {};
    if (existingSnapshot.exists && isPurchased(existing)) {
      transaction.set(useLegacyId ? legacyResultRef : resultRef, {
        status: "already_purchased",
        createdAt: new Date(),
      });
      return { found: Number(jobData.found ?? 0), saved: Number(jobData.saved ?? 0), duplicate: true };
    }

    let userSnapshot = null;
    let userData = {};
    const auto = job.mode === "configured";
    if (auto) {
      userSnapshot = await transaction.get(userRef);
      userData = userSnapshot.data() || {};
      const dayCount = userData.autoLeadDay === job.automationDay
        ? Number(userData.autoLeadCount ?? 0)
        : 0;
      if (dayCount >= Number(job.dailyLimit ?? 0)) {
        transaction.set(useLegacyId ? legacyResultRef : resultRef, {
          status: "daily_limit",
          createdAt: new Date(),
        });
        return { found: Number(jobData.found ?? 0), saved: Number(jobData.saved ?? 0), targetReached: true };
      }
    }

    const isNewAvailable = !existingSnapshot.exists || isPurchased(existing) || existing.status === "withdrawn";
    const found = Number(jobData.found ?? 0) + 1;
    const saved = Number(jobData.saved ?? 0) + (isNewAvailable ? 1 : 0);
    const now = new Date();
    transaction.set(leadRef, {
      ...lead,
      id: chosenLeadId,
      status: "available",
      buyerUid: null,
      purchasedBy: null,
      buyerId: null,
      isSold: false,
      pricePaise: 100,
      price: 1,
      ...(existing.createdAt ? { createdAt: existing.createdAt } : { createdAt: now }),
      updatedAt: now,
    }, { merge: true });
    transaction.set(useLegacyId ? legacyResultRef : resultRef, {
      status: isNewAvailable ? "saved" : "already_available",
      createdAt: now,
    });
    transaction.update(jobRef, { found, saved, updatedAt: now });
    if (auto && isNewAvailable) {
      const dayCount = userData.autoLeadDay === job.automationDay
        ? Number(userData.autoLeadCount ?? 0)
        : 0;
      transaction.set(userRef, {
        autoLeadDay: job.automationDay,
        autoLeadCount: dayCount + 1,
        updatedAt: now,
      }, { merge: true });
    }
    return { found, saved };
  });
}

async function runSearch(db, job, leaseId, browser, search, warnings) {
  const page = await browser.newPage();
  page.setDefaultTimeout(15000);
  try {
    await page.goto(`https://www.google.com/maps/search/${encodeURIComponent(`${search.category} in ${search.city}`)}`, {
      waitUntil: "domcontentloaded",
      timeout: 60000,
    });
    const linkSelector = 'a[href*="/maps/place/"], a[href*="/maps?cid="]';
    await page.waitForSelector('a[href*="/maps/place/"], [role="feed"]', { timeout: 25000 });
    const places = new Map();
    let unchanged = 0;
    const candidateLimit = Math.min(100, Math.max(search.limit * 3, search.limit + 10));
    for (let attempt = 0; attempt < 45 && places.size < candidateLimit && unchanged < 7; attempt += 1) {
      const links = await page.$$eval(linkSelector, (items) => items.map((item) => ({
        href: item.href,
        label: item.getAttribute("aria-label") || item.textContent || "",
      })));
      const previousSize = places.size;
      for (const link of links) {
        try {
          const url = new URL(link.href);
          if (url.pathname.includes("/maps/place/") || url.searchParams.has("cid")) {
            url.search = "";
            places.set(url.href, clean(link.label));
          }
        } catch {
          continue;
        }
      }
      unchanged = previousSize === places.size ? unchanged + 1 : 0;
      if (places.size >= candidateLimit) break;
      await page.evaluate(() => {
        document.querySelector('[role="feed"]')?.scrollBy(0, 900);
        window.scrollBy(0, window.innerHeight);
      });
      await new Promise((resolve) => setTimeout(resolve, 1400));
    }

    if (places.size === 0) {
      throw new Error(`No business listings were returned for "${search.category} in ${search.city}".`);
    }

    for (const [url, label] of [...places.entries()].slice(0, candidateLimit)) {
      const jobSnapshot = await db.collection("discoveryJobs").doc(job.id).get();
      if (
        !jobSnapshot.exists ||
        jobSnapshot.get("leaseId") !== leaseId ||
        Number(jobSnapshot.get("found") ?? 0) >= Number(jobSnapshot.get("target") ?? 0)
      ) break;
      try {
        await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60000 });
        await new Promise((resolve) => setTimeout(resolve, 900));
        const details = await page.evaluate(() => {
          const text = (selector) => document.querySelector(selector)?.innerText || "";
          return {
            name: text("h1"),
            phone: text('button[data-item-id^="phone:"], a[href^="tel:"]'),
            address: text('button[data-item-id="address"]'),
            website: document.querySelector('a[data-item-id="authority"]')?.href || "",
            instagram: [...document.querySelectorAll('a[href*="instagram.com"]')].map((link) => link.href)[0] || "",
          };
        });
        const businessName = clean(details.name) || label;
        if (!businessName || /^(results|google maps)$/i.test(businessName)) continue;
        const phone = indianMobileNumber(details.phone);
        if (!phone) continue;
        const websiteContacts = await findPublicContacts(browser, details.website);
        const instagram = websiteContacts.instagram || instagramProfile(details.instagram) || null;
        const id = crypto.createHash("sha256")
          .update(`${phone}|${search.city.toLowerCase()}`)
          .digest("hex");
        const lead = {
          id,
          businessName,
          phone,
          address: clean(details.address),
          website: clean(details.website),
          email: websiteContacts.email,
          instagram,
          category: search.category,
          city: search.city,
          source: "google_maps",
          discoveredByJob: job.id,
        };
        await persistAvailableLead(db, job, leaseId, lead);
      } catch (error) {
        warnings.push(error instanceof Error ? error.message : "A business listing could not be read.");
      }
    }
  } finally {
    await page.close().catch(() => undefined);
  }
}

export async function processDiscoveryJob(db, job, leaseId) {
  let browser;
  const warnings = [];
  try {
    browser = await launchBrowser();
    const searches = Array.isArray(job.searches) ? job.searches : [];
    for (const search of searches) {
      const snapshot = await db.collection("discoveryJobs").doc(job.id).get();
      if (!snapshot.exists || snapshot.get("leaseId") !== leaseId) throw new Error("Discovery job lease was lost.");
      if (Number(snapshot.get("found") ?? 0) >= Number(snapshot.get("target") ?? 0)) break;
      await runSearch(db, job, leaseId, browser, search, warnings);
    }
    const current = await db.collection("discoveryJobs").doc(job.id).get();
    return {
      found: Number(current.get("found") ?? 0),
      saved: Number(current.get("saved") ?? 0),
      warning: warnings.slice(0, 20).join(" "),
    };
  } finally {
    await browser?.close().catch(() => undefined);
  }
}

export { autoSearches };
