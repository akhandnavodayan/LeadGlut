import crypto from "node:crypto";
import dns from "node:dns/promises";
import fs from "node:fs";
import net from "node:net";
import chromium from "@sparticuz/chromium";
import puppeteer from "puppeteer-core";
import phoneIdentity from "../lib/phone-identity.js";
import apiErrorsModule from "../lib/api-errors.js";
import mongoClientModule from "../lib/mongo-client.js";
import cacheModule from "../lib/ttl-cache.js";

const { isFirestoreQuotaOpen } = apiErrorsModule;
const { isMongoConfigured, tryMongoCollection } = mongoClientModule;
const { invalidateCachePrefix } = cacheModule;

function clean(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}
const { normalizePhoneToE164 } = phoneIdentity;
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
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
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
  const phone = clean(String(value || "").replace(/[\u200e\u200f\u202a-\u202e\ufeff]/g, ""))
    .replace(/^tel:/i, "")
    .replace(/^phone\s*:/i, "")
    .trim();
  const direct = normalizePhoneToE164(phone);
  if (direct) return direct;
  const candidates = phone.match(/(?<!\d)(?:\+?91[\s().-]*)?0?[6-9](?:[\s().-]*\d){9}(?!\d)/g) || [];
  return candidates.map(normalizePhoneToE164).find(Boolean) || null;
}

function leadIdForPhoneAndCity(phone, city) {
  const phoneDigits = String(phone || "").replace(/\D/g, "").slice(-10);
  return crypto.createHash("sha256")
    .update(`${phoneDigits}|${clean(city).toLowerCase()}`)
    .digest("hex");
}

function resolveConfiguredProviders(job = {}, env = process.env) {
  const allowed = new Set(["google_maps", "google_places", "serpapi", "openstreetmap"]);
  const explicit = Array.isArray(job?.providers) && job.providers.length
    ? job.providers
    : env.DISCOVERY_PROVIDERS
      ? String(env.DISCOVERY_PROVIDERS).split(",")
      : null;
  if (explicit) {
    const selected = explicit
      .map((item) => clean(item).toLowerCase())
      .filter((item) => allowed.has(item));
    if (selected.length > 0) return [...new Set(selected)];
  }
  const providers = ["google_maps"];
  if (env.GOOGLE_PLACES_API_KEY || env.GOOGLE_MAPS_API_KEY) {
    providers.push("google_places");
  }
  if (env.SERPAPI_API_KEY) {
    providers.push("serpapi");
  }
  providers.push("openstreetmap");
  return providers;
}

function expandSearchQueries(search) {
  const category = clean(search?.category);
  const city = clean(search?.city);
  if (!category || !city) return [];
  const raw = [
    `${category} in ${city}`,
    `top ${category} in ${city}`,
    `best ${category} ${city}`,
    `${category} near ${city}`,
  ];
  return [...new Set(raw.map((entry) => clean(entry)))];
}

function isPurchased(lead = {}) {
  return Boolean(lead.buyerUid || lead.purchasedBy || lead.buyerId)
    || lead.isSold === true
    || lead.status === "purchased";
}

async function isJobTargetReached(db, jobId, leaseId) {
  if (isMongoConfigured()) {
    const jobsCol = await tryMongoCollection("discovery_jobs");
    const mongoJob = jobsCol ? await jobsCol.findOne({ _id: jobId }).catch(() => null) : null;
    if (mongoJob) {
      if (mongoJob.leaseId !== leaseId) {
        return { stopped: true, leaseLost: true, target: 0, saved: 0, found: 0 };
      }
      const target = Number(mongoJob.target ?? 0);
      const saved = Number(mongoJob.saved ?? 0);
      const found = Number(mongoJob.found ?? 0);
      return {
        stopped: saved >= target,
        leaseLost: false,
        target,
        saved,
        found,
      };
    }
  }
  if (!db || isFirestoreQuotaOpen()) {
    return { stopped: true, leaseLost: true, target: 0, saved: 0, found: 0 };
  }
  const snapshot = await db.collection("discoveryJobs").doc(jobId).get();
  if (!snapshot.exists || snapshot.get("leaseId") !== leaseId) {
    return { stopped: true, leaseLost: true, target: 0, saved: 0, found: 0 };
  }
  const target = Number(snapshot.get("target") ?? 0);
  const saved = Number(snapshot.get("saved") ?? 0);
  const found = Number(snapshot.get("found") ?? 0);
  return {
    stopped: saved >= target,
    leaseLost: false,
    target,
    saved,
    found,
  };
}

async function persistAvailableLeadMongo(job, leaseId, resolvedLead, legacyId) {
  const [jobsCol, resultsCol, leadsCol, savedCol, walletCol] = await Promise.all([
    tryMongoCollection("discovery_jobs"),
    tryMongoCollection("discovery_job_results"),
    tryMongoCollection("leads"),
    tryMongoCollection("saved_leads"),
    tryMongoCollection("wallet_accounts"),
  ]);
  if (!jobsCol || !resultsCol || !leadsCol || !savedCol) return null;

  const jobData = await jobsCol.findOne({ _id: job.id });
  if (!jobData) return null;
  if (jobData.status !== "running" || jobData.leaseId !== leaseId) {
    throw new Error("Discovery job lease was lost.");
  }

  const [existingResultPhone, existingResultLegacy, phoneLead, legacyLead] = await Promise.all([
    resultsCol.findOne({ jobId: job.id, leadKey: resolvedLead.id }),
    resultsCol.findOne({ jobId: job.id, leadKey: legacyId }),
    leadsCol.findOne({ _id: resolvedLead.id }),
    leadsCol.findOne({ _id: legacyId }),
  ]);

  if (existingResultPhone || existingResultLegacy) {
    return {
      found: Number(jobData.found ?? 0),
      saved: Number(jobData.saved ?? 0),
      duplicate: true,
      newLead: false,
    };
  }
  if (Number(jobData.saved ?? 0) >= Number(jobData.target ?? 0)) {
    return {
      found: Number(jobData.found ?? 0),
      saved: Number(jobData.saved ?? 0),
      targetReached: true,
      newLead: false,
    };
  }

  const useLegacyId = Boolean(legacyLead) && (!phoneLead || isPurchased(legacyLead));
  const chosenLeadId = useLegacyId ? legacyId : resolvedLead.id;
  const existing = (useLegacyId ? legacyLead : phoneLead) || {};
  const existingExists = useLegacyId ? Boolean(legacyLead) : Boolean(phoneLead);
  const existingSaved = await savedCol.findOne({ _id: `${job.userId}:${chosenLeadId}` }).catch(() => null);

  if ((existingExists && isPurchased(existing)) || Boolean(existingSaved?.purchasedAt)) {
    await resultsCol.updateOne(
      { _id: `${job.id}:${chosenLeadId}` },
      { $setOnInsert: { jobId: job.id, leadKey: chosenLeadId, status: "already_purchased", createdAt: new Date() } },
      { upsert: true },
    ).catch(() => undefined);
    return { found: Number(jobData.found ?? 0), saved: Number(jobData.saved ?? 0), duplicate: true, newLead: false };
  }

  if (existingExists && existing.status === "pending_review") {
    await resultsCol.updateOne(
      { _id: `${job.id}:${chosenLeadId}` },
      { $setOnInsert: { jobId: job.id, leadKey: chosenLeadId, status: "pending_review", createdAt: new Date() } },
      { upsert: true },
    ).catch(() => undefined);
    return { found: Number(jobData.found ?? 0), saved: Number(jobData.saved ?? 0), duplicate: true, newLead: false };
  }

  const auto = job.mode === "configured" || jobData.mode === "configured";
  let userData = {};
  if (auto && walletCol) {
    userData = (await walletCol.findOne({ _id: job.userId }).catch(() => null)) || {};
    const automationDay = job.automationDay || jobData.automationDay;
    const dayCount = userData.autoLeadDay === automationDay ? Number(userData.autoLeadCount ?? 0) : 0;
    const dailyLimit = Number(job.dailyLimit ?? jobData.dailyLimit ?? 0);
    if (dayCount >= dailyLimit) {
      await resultsCol.updateOne(
        { _id: `${job.id}:${chosenLeadId}` },
        { $setOnInsert: { jobId: job.id, leadKey: chosenLeadId, status: "daily_limit", createdAt: new Date() } },
        { upsert: true },
      ).catch(() => undefined);
      return { found: Number(jobData.found ?? 0), saved: Number(jobData.saved ?? 0), targetReached: true, newLead: false };
    }
  }

  const isStaleUnpurchasedDiscovery = existingExists
    && !isPurchased(existing)
    && Boolean(existing.discoveredByJob)
    && !existing.importedBy;
  const isNewAvailable = !existingExists
    || isPurchased(existing)
    || isStaleUnpurchasedDiscovery
    || existing.status === "withdrawn"
    || existing.status === "duplicate";
  const autoSaveToUser = (jobData.autoSave === true || job.autoSave === true) && isNewAvailable;
  const now = new Date();
  const preserve = (next, previous) => clean(next) || clean(previous) || null;
  const mergedBusinessName = preserve(resolvedLead.businessName, existing.businessName || existing.name);
  const mergedPhone = normalizePhoneToE164(resolvedLead.phone) || normalizePhoneToE164(existing.phone);
  const mergedAddress = preserve(resolvedLead.address, existing.address);
  const mergedWebsite = preserve(resolvedLead.website, existing.website);
  const mergedEmail = preserve(resolvedLead.email, existing.email);
  const mergedInstagram = preserve(resolvedLead.instagram, existing.instagram);
  const mergedCategory = preserve(resolvedLead.category, existing.category);
  const mergedCity = preserve(resolvedLead.city, existing.city);

  const leadDocPayload = {
    ...resolvedLead,
    id: chosenLeadId,
    businessName: mergedBusinessName,
    phone: mergedPhone,
    address: mergedAddress,
    website: mergedWebsite,
    email: mergedEmail,
    instagram: mergedInstagram,
    category: mergedCategory,
    city: mergedCity,
    status: autoSaveToUser ? "purchased" : "available",
    duplicateOf: null,
    buyerUid: autoSaveToUser ? job.userId : null,
    purchasedBy: autoSaveToUser ? job.userId : null,
    buyerId: autoSaveToUser ? job.userId : null,
    isSold: autoSaveToUser,
    ...(autoSaveToUser ? { purchasedAt: now } : {}),
    pricePaise: 100,
    price: 1,
    createdAt: existing.createdAt || now,
    updatedAt: now,
  };
  const savedLeadPayload = autoSaveToUser
    ? {
        id: chosenLeadId,
        userId: job.userId,
        leadId: chosenLeadId,
        name: mergedBusinessName || "Unnamed business",
        phone: mergedPhone,
        work: [mergedCategory, "Direct discovery"].filter(Boolean).join(" · ") || "Business lead",
        location: mergedAddress || mergedCity || "India",
        website: mergedWebsite,
        email: mergedEmail,
        instagram: mergedInstagram,
        category: mergedCategory,
        status: "purchased",
        source: resolvedLead.source || existing.source || "google_maps",
        discoveredByJob: job.id,
        purchasedAt: now,
        createdAt: existing.createdAt || now,
        updatedAt: now,
      }
    : null;

  const writeTasks = [
    leadsCol.updateOne(
      { _id: chosenLeadId },
      { $set: leadDocPayload },
      { upsert: true },
    ),
    resultsCol.updateOne(
      { _id: `${job.id}:${chosenLeadId}` },
      {
        $set: {
          jobId: job.id,
          leadKey: chosenLeadId,
          status: autoSaveToUser ? "saved_to_user" : isNewAvailable ? "saved" : "already_available",
          createdAt: now,
        },
      },
      { upsert: true },
    ),
  ];

  if (savedLeadPayload) {
    writeTasks.push(
      savedCol.updateOne(
        { _id: `${job.userId}:${chosenLeadId}` },
        { $set: savedLeadPayload },
        { upsert: true },
      ),
    );
  }
  if (!useLegacyId && legacyLead && !isPurchased(legacyLead) && legacyId !== resolvedLead.id) {
    writeTasks.push(
      leadsCol.updateOne(
        { _id: legacyId },
        { $set: { status: "duplicate", duplicateOf: resolvedLead.id, updatedAt: now } },
      ),
    );
  }
  if (auto && isNewAvailable && walletCol) {
    const automationDay = job.automationDay || jobData.automationDay;
    const prevCount = userData.autoLeadDay === automationDay ? Number(userData.autoLeadCount ?? 0) : 0;
    writeTasks.push(
      walletCol.updateOne(
        { _id: job.userId },
        { $set: { autoLeadDay: automationDay, autoLeadCount: prevCount + 1, updatedAt: now } },
        { upsert: true },
      ),
    );
  }

  await Promise.all(writeTasks);

  const updatedJob = await jobsCol.findOneAndUpdate(
    { _id: job.id, status: "running", leaseId },
    {
      $inc: {
        found: 1,
        saved: isNewAvailable ? 1 : 0,
      },
      $set: { updatedAt: now },
    },
    { returnDocument: "after" },
  );
  invalidateCachePrefix("leads:");

  return {
    found: Number(updatedJob?.found ?? Number(jobData.found ?? 0) + 1),
    saved: Number(updatedJob?.saved ?? Number(jobData.saved ?? 0) + (isNewAvailable ? 1 : 0)),
    newLead: isNewAvailable,
    savedToUser: autoSaveToUser,
    duplicate: false,
  };
}

async function persistAvailableLead(db, job, leaseId, lead) {
  const normalizedPhone = indianMobileNumber(lead?.phone);
  const businessName = clean(lead?.businessName);
  if (!businessName || /^(results|google maps)$/i.test(businessName) || !normalizedPhone) {
    if (isMongoConfigured()) {
      const jobsCol = await tryMongoCollection("discovery_jobs");
      const mongoJob = jobsCol ? await jobsCol.findOne({ _id: job.id }).catch(() => null) : null;
      if (mongoJob) {
        return {
          found: Number(mongoJob.found ?? 0),
          saved: Number(mongoJob.saved ?? 0),
          newLead: false,
          skippedInvalid: true,
        };
      }
    }
    const jobSnapshot = db && !isFirestoreQuotaOpen()
      ? await db.collection("discoveryJobs").doc(job.id).get().catch(() => null)
      : null;
    return {
      found: Number(jobSnapshot?.get("found") ?? 0),
      saved: Number(jobSnapshot?.get("saved") ?? 0),
      newLead: false,
      skippedInvalid: true,
    };
  }

  const resolvedLead = {
    ...lead,
    id: lead.id || leadIdForPhoneAndCity(normalizedPhone, lead.city),
    businessName,
    phone: normalizedPhone,
  };
  const legacyId = crypto.createHash("sha256")
    .update(`${resolvedLead.businessName.toLowerCase()}|${clean(resolvedLead.city).toLowerCase()}`)
    .digest("hex");

  if (job?.storage === "mongodb" || isMongoConfigured()) {
    const mongoResult = await persistAvailableLeadMongo(job, leaseId, resolvedLead, legacyId);
    if (mongoResult) return mongoResult;
  }

  const jobRef = db.collection("discoveryJobs").doc(job.id);
  const newLeadRef = db.collection("leads").doc(resolvedLead.id);
  const legacyLeadRef = db.collection("leads").doc(legacyId);
  const resultRef = jobRef.collection("results").doc(resolvedLead.id);
  const legacyResultRef = jobRef.collection("results").doc(legacyId);
  const userRef = db.collection("users").doc(job.userId);
  const savedLeadRef = userRef.collection("savedLeads").doc(resolvedLead.id);
  const legacySavedLeadRef = userRef.collection("savedLeads").doc(legacyId);
  let mongoMirrorDoc = null;

  const txResult = await db.runTransaction(async (transaction) => {
    const [
      jobSnapshot,
      phoneLeadSnapshot,
      legacyLeadSnapshot,
      resultSnapshot,
      legacyResultSnapshot,
      savedLeadSnapshot,
      legacySavedLeadSnapshot,
    ] = await Promise.all([
      transaction.get(jobRef),
      transaction.get(newLeadRef),
      transaction.get(legacyLeadRef),
      transaction.get(resultRef),
      transaction.get(legacyResultRef),
      transaction.get(savedLeadRef),
      transaction.get(legacySavedLeadRef),
    ]);
    if (!jobSnapshot.exists || jobSnapshot.get("status") !== "running" || jobSnapshot.get("leaseId") !== leaseId) {
      throw new Error("Discovery job lease was lost.");
    }
    const jobData = jobSnapshot.data() || {};
    if (resultSnapshot.exists || legacyResultSnapshot.exists) {
      return { found: Number(jobData.found ?? 0), saved: Number(jobData.saved ?? 0), duplicate: true, newLead: false };
    }
    if (Number(jobData.saved ?? 0) >= Number(jobData.target ?? 0)) {
      return { found: Number(jobData.found ?? 0), saved: Number(jobData.saved ?? 0), targetReached: true, newLead: false };
    }

    const useLegacyId = legacyLeadSnapshot.exists
      && (!phoneLeadSnapshot.exists || isPurchased(legacyLeadSnapshot.data() || {}));
    const leadRef = useLegacyId ? legacyLeadRef : newLeadRef;
    const chosenLeadId = useLegacyId ? legacyId : resolvedLead.id;
    const targetSavedRef = useLegacyId ? legacySavedLeadRef : savedLeadRef;
    const existingSavedSnapshot = useLegacyId ? legacySavedLeadSnapshot : savedLeadSnapshot;
    const existingSnapshot = useLegacyId ? legacyLeadSnapshot : phoneLeadSnapshot;
    const existing = existingSnapshot.data() || {};
    const existingSaved = existingSavedSnapshot.data() || {};
    if (
      (existingSnapshot.exists && isPurchased(existing)) ||
      (existingSavedSnapshot.exists && Boolean(existingSaved.purchasedAt))
    ) {
      transaction.set(useLegacyId ? legacyResultRef : resultRef, {
        status: "already_purchased",
        createdAt: new Date(),
      });
      return { found: Number(jobData.found ?? 0), saved: Number(jobData.saved ?? 0), duplicate: true, newLead: false };
    }
    if (existingSnapshot.exists && existing.status === "pending_review") {
      transaction.set(useLegacyId ? legacyResultRef : resultRef, {
        status: "pending_review",
        createdAt: new Date(),
      });
      return { found: Number(jobData.found ?? 0), saved: Number(jobData.saved ?? 0), duplicate: true, newLead: false };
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
        return { found: Number(jobData.found ?? 0), saved: Number(jobData.saved ?? 0), targetReached: true, newLead: false };
      }
    }

    const isStaleUnpurchasedDiscovery = existingSnapshot.exists
      && !isPurchased(existing)
      && Boolean(existing.discoveredByJob)
      && !existing.importedBy;
    const isNewAvailable = !existingSnapshot.exists
      || isPurchased(existing)
      || isStaleUnpurchasedDiscovery
      || existing.status === "withdrawn"
      || existing.status === "duplicate";
    const autoSaveToUser = (jobData.autoSave === true || job.autoSave === true) && isNewAvailable;
    const found = Number(jobData.found ?? 0) + 1;
    const saved = Number(jobData.saved ?? 0) + (isNewAvailable ? 1 : 0);
    const now = new Date();
    const preserve = (next, previous) => clean(next) || clean(previous) || null;
    const mergedBusinessName = preserve(resolvedLead.businessName, existing.businessName || existing.name);
    const mergedPhone = normalizePhoneToE164(resolvedLead.phone) || normalizePhoneToE164(existing.phone);
    const mergedAddress = preserve(resolvedLead.address, existing.address);
    const mergedWebsite = preserve(resolvedLead.website, existing.website);
    const mergedEmail = preserve(resolvedLead.email, existing.email);
    const mergedInstagram = preserve(resolvedLead.instagram, existing.instagram);
    const mergedCategory = preserve(resolvedLead.category, existing.category);
    const mergedCity = preserve(resolvedLead.city, existing.city);

    const leadDocPayload = {
      ...resolvedLead,
      id: chosenLeadId,
      businessName: mergedBusinessName,
      phone: mergedPhone,
      address: mergedAddress,
      website: mergedWebsite,
      email: mergedEmail,
      instagram: mergedInstagram,
      category: mergedCategory,
      city: mergedCity,
      status: autoSaveToUser ? "purchased" : "available",
      duplicateOf: null,
      buyerUid: autoSaveToUser ? job.userId : null,
      purchasedBy: autoSaveToUser ? job.userId : null,
      buyerId: autoSaveToUser ? job.userId : null,
      isSold: autoSaveToUser,
      ...(autoSaveToUser ? { purchasedAt: now } : {}),
      pricePaise: 100,
      price: 1,
      ...(existing.createdAt ? { createdAt: existing.createdAt } : { createdAt: now }),
      updatedAt: now,
    };
    const savedLeadPayload = autoSaveToUser
      ? {
          id: chosenLeadId,
          name: mergedBusinessName || "Unnamed business",
          phone: mergedPhone,
          work: [mergedCategory, "Direct discovery"].filter(Boolean).join(" · ") || "Business lead",
          location: mergedAddress || mergedCity || "India",
          website: mergedWebsite,
          email: mergedEmail,
          instagram: mergedInstagram,
          category: mergedCategory,
          status: "purchased",
          source: resolvedLead.source || existing.source || "google_maps",
          discoveredByJob: job.id,
          purchasedAt: now,
          createdAt: existing.createdAt || now,
          updatedAt: now,
        }
      : null;
    mongoMirrorDoc = { chosenLeadId, leadDocPayload, savedLeadPayload };

    transaction.set(leadRef, leadDocPayload, { merge: true });
    if (autoSaveToUser && savedLeadPayload) {
      transaction.set(targetSavedRef, savedLeadPayload, { merge: true });
    }
    if (
      !useLegacyId &&
      legacyLeadSnapshot.exists &&
      !isPurchased(legacyLeadSnapshot.data() || {}) &&
      legacyId !== resolvedLead.id
    ) {
      transaction.set(legacyLeadRef, {
        status: "duplicate",
        duplicateOf: resolvedLead.id,
        updatedAt: now,
      }, { merge: true });
    }
    transaction.set(useLegacyId ? legacyResultRef : resultRef, {
      status: autoSaveToUser ? "saved_to_user" : isNewAvailable ? "saved" : "already_available",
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
    return { found, saved, newLead: isNewAvailable, savedToUser: autoSaveToUser, duplicate: false };
  });

  if (mongoMirrorDoc && isMongoConfigured()) {
    const [leadsCol, savedCol] = await Promise.all([
      tryMongoCollection("leads"),
      mongoMirrorDoc.savedLeadPayload ? tryMongoCollection("saved_leads") : Promise.resolve(null),
    ]);
    await Promise.all([
      leadsCol
        ? leadsCol.updateOne(
            { _id: mongoMirrorDoc.chosenLeadId },
            { $set: mongoMirrorDoc.leadDocPayload },
            { upsert: true },
          ).catch(() => undefined)
        : Promise.resolve(),
      savedCol && mongoMirrorDoc.savedLeadPayload
        ? savedCol.updateOne(
            { _id: `${job.userId}:${mongoMirrorDoc.chosenLeadId}` },
            {
              $set: {
                ...mongoMirrorDoc.savedLeadPayload,
                userId: job.userId,
                leadId: mongoMirrorDoc.chosenLeadId,
              },
            },
            { upsert: true },
          ).catch(() => undefined)
        : Promise.resolve(),
    ]);
    invalidateCachePrefix("leads:");
  }

  return txResult;
}

async function ingestCandidateListing(db, job, leaseId, candidate, stats, visitedPhones) {
  const businessName = clean(candidate.businessName);
  if (!businessName || /^(results|google maps)$/i.test(businessName)) {
    stats.skippedInvalidName += 1;
    return { persisted: false, targetReached: false };
  }
  const phoneList = Array.isArray(candidate.phoneCandidates)
    ? candidate.phoneCandidates
    : [candidate.phone];
  const phone = phoneList.map(indianMobileNumber).find(Boolean);
  if (!phone) {
    stats.skippedNoPhone += 1;
    return { persisted: false, targetReached: false };
  }
  if (visitedPhones.has(phone)) {
    stats.alreadyAvailable += 1;
    return { persisted: false, targetReached: false };
  }
  visitedPhones.add(phone);

  const lead = {
    id: leadIdForPhoneAndCity(phone, candidate.city),
    businessName,
    phone,
    address: clean(candidate.address),
    website: clean(candidate.website),
    email: clean(candidate.email) || null,
    instagram: clean(candidate.instagram) || null,
    category: clean(candidate.category),
    city: clean(candidate.city),
    source: clean(candidate.source) || "google_maps",
    discoveredByJob: job.id,
  };
  const result = await persistAvailableLead(db, job, leaseId, lead);
  if (!result.duplicate && result.newLead === false && !result.targetReached && !result.skippedInvalid) {
    stats.alreadyAvailable += 1;
  }
  return {
    persisted: Boolean(result.newLead),
    targetReached: Boolean(result.targetReached),
  };
}

async function runGoogleMapsSearch(db, job, leaseId, browser, search, warnings, state) {
  const page = await browser.newPage();
  page.setDefaultTimeout(15000);
  const stats = {
    candidateCount: 0,
    skippedNoPhone: 0,
    skippedInvalidName: 0,
    alreadyAvailable: 0,
  };
  try {
    const queries = expandSearchQueries(search);
    const linkSelector = 'a[href*="/maps/place/"], a[href*="/maps?cid="]';
    let anyQueryHadResults = false;

    for (const queryText of queries) {
      const progress = await isJobTargetReached(db, job.id, leaseId);
      if (progress.stopped) break;
      const remaining = Math.max(1, progress.target - progress.saved);
      const candidateLimit = Math.min(180, Math.max(remaining * 5, 45));

      await page.goto(`https://www.google.com/maps/search/${encodeURIComponent(queryText)}`, {
        waitUntil: "domcontentloaded",
        timeout: 60000,
      });
      await page.waitForSelector('a[href*="/maps/place/"], [role="feed"]', { timeout: 25000 }).catch(() => null);

      const places = new Map();
      let unchanged = 0;
      for (let attempt = 0; attempt < 60 && places.size < candidateLimit && unchanged < 8; attempt += 1) {
        const links = await page.$$eval(linkSelector, (items) => items.map((item) => ({
          href: item.href,
          label: item.getAttribute("aria-label") || item.textContent || "",
        })));
        const previousSize = places.size;
        for (const link of links) {
          try {
            const url = new URL(link.href);
            if (url.pathname.includes("/maps/place/")) {
              url.search = "";
              if (!state.visitedUrls.has(url.href)) {
                places.set(url.href, clean(link.label));
              }
            } else if (url.searchParams.has("cid")) {
              const cid = url.searchParams.get("cid");
              url.search = cid ? `?cid=${encodeURIComponent(cid)}` : "";
              if (!state.visitedUrls.has(url.href)) {
                places.set(url.href, clean(link.label));
              }
            }
          } catch {
            continue;
          }
        }
        unchanged = previousSize === places.size ? unchanged + 1 : 0;
        if (places.size >= candidateLimit) break;
        await page.evaluate(() => {
          document.querySelector('[role="feed"]')?.scrollBy(0, 950);
          window.scrollBy(0, window.innerHeight);
        });
        await new Promise((resolve) => setTimeout(resolve, 1400));
      }

      if (places.size === 0) continue;
      anyQueryHadResults = true;
      const candidates = [...places.entries()].slice(0, candidateLimit);
      stats.candidateCount += candidates.length;

      for (const [url, label] of candidates) {
        const currentProgress = await isJobTargetReached(db, job.id, leaseId);
        if (currentProgress.stopped) break;
        state.visitedUrls.add(url);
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
              phoneHref: document.querySelector('a[href^="tel:"]')?.getAttribute("href") || "",
              phoneLabel: document.querySelector('button[data-item-id^="phone:"], a[href^="tel:"]')?.getAttribute("aria-label") || "",
              phoneDataId: document.querySelector('button[data-item-id^="phone:"]')?.getAttribute("data-item-id")?.replace(/^phone:(?:tel:)?/i, "") || "",
            };
          });
          const businessName = clean(details.name) || label;
          if (!businessName || /^(results|google maps)$/i.test(businessName)) {
            stats.skippedInvalidName += 1;
            continue;
          }
          const phone = [details.phone, details.phoneLabel, details.phoneHref, details.phoneDataId]
            .map(indianMobileNumber)
            .find(Boolean);
          if (!phone) {
            stats.skippedNoPhone += 1;
            continue;
          }
          if (state.visitedPhones.has(phone)) {
            stats.alreadyAvailable += 1;
            continue;
          }
          const websiteContacts = await findPublicContacts(browser, details.website);
          const instagram = websiteContacts.instagram || instagramProfile(details.instagram) || null;
          await ingestCandidateListing(db, job, leaseId, {
            businessName,
            phone,
            address: details.address,
            website: details.website,
            email: websiteContacts.email,
            instagram,
            category: search.category,
            city: search.city,
            source: "google_maps",
          }, stats, state.visitedPhones);
        } catch (error) {
          warnings.push(error instanceof Error ? error.message : "A business listing could not be read.");
        }
      }
    }

    if (!anyQueryHadResults && stats.candidateCount === 0) {
      throw new Error(`No business listings were returned for "${search.category} in ${search.city}".`);
    }
    return stats;
  } finally {
    await page.close().catch(() => undefined);
  }
}

async function runGooglePlacesProvider(db, job, leaseId, search, { env = process.env, fetchImpl = fetch, state }) {
  const apiKey = env.GOOGLE_PLACES_API_KEY || env.GOOGLE_MAPS_API_KEY;
  const stats = { candidateCount: 0, skippedNoPhone: 0, skippedInvalidName: 0, alreadyAvailable: 0 };
  if (!apiKey) return stats;

  let nextPageToken = "";
  for (let pageIndex = 0; pageIndex < 3; pageIndex += 1) {
    const progress = await isJobTargetReached(db, job.id, leaseId);
    if (progress.stopped) break;

    const searchUrl = new URL("https://maps.googleapis.com/maps/api/place/textsearch/json");
    if (nextPageToken) {
      searchUrl.searchParams.set("pagetoken", nextPageToken);
      await new Promise((resolve) => setTimeout(resolve, 2100));
    } else {
      searchUrl.searchParams.set("query", `${search.category} in ${search.city}`);
      searchUrl.searchParams.set("region", "in");
    }
    searchUrl.searchParams.set("key", apiKey);

    const searchResponse = await fetchImpl(searchUrl.toString(), { signal: AbortSignal.timeout(12000) });
    if (!searchResponse.ok) {
      throw new Error(`Google Places search returned HTTP ${searchResponse.status}.`);
    }
    const payload = await searchResponse.json();
    const results = Array.isArray(payload.results) ? payload.results : [];
    stats.candidateCount += results.length;

    for (const item of results) {
      const currentProgress = await isJobTargetReached(db, job.id, leaseId);
      if (currentProgress.stopped) break;
      if (!item?.place_id) continue;

      const detailUrl = new URL("https://maps.googleapis.com/maps/api/place/details/json");
      detailUrl.searchParams.set("place_id", item.place_id);
      detailUrl.searchParams.set("fields", "name,formatted_address,formatted_phone_number,international_phone_number,website");
      detailUrl.searchParams.set("key", apiKey);
      const detailResponse = await fetchImpl(detailUrl.toString(), { signal: AbortSignal.timeout(10000) });
      if (!detailResponse.ok) continue;
      const detailJson = await detailResponse.json();
      const place = detailJson.result || {};
      await ingestCandidateListing(db, job, leaseId, {
        businessName: place.name || item.name,
        phoneCandidates: [place.international_phone_number, place.formatted_phone_number],
        address: place.formatted_address || item.formatted_address,
        website: place.website || "",
        category: search.category,
        city: search.city,
        source: "google_places",
      }, stats, state.visitedPhones);
    }

    nextPageToken = payload.next_page_token || "";
    if (!nextPageToken) break;
  }
  return stats;
}

async function runSerpApiProvider(db, job, leaseId, search, { env = process.env, fetchImpl = fetch, state }) {
  const apiKey = env.SERPAPI_API_KEY;
  const stats = { candidateCount: 0, skippedNoPhone: 0, skippedInvalidName: 0, alreadyAvailable: 0 };
  if (!apiKey) return stats;

  for (let start = 0; start < 60; start += 20) {
    const progress = await isJobTargetReached(db, job.id, leaseId);
    if (progress.stopped) break;

    const url = new URL("https://serpapi.com/search.json");
    url.searchParams.set("engine", "google_maps");
    url.searchParams.set("q", `${search.category} in ${search.city}`);
    url.searchParams.set("hl", "en");
    url.searchParams.set("gl", "in");
    url.searchParams.set("start", String(start));
    url.searchParams.set("api_key", apiKey);

    const response = await fetchImpl(url.toString(), { signal: AbortSignal.timeout(15000) });
    if (!response.ok) {
      throw new Error(`SerpAPI returned HTTP ${response.status}.`);
    }
    const data = await response.json();
    const results = Array.isArray(data.local_results) ? data.local_results : [];
    if (results.length === 0) break;
    stats.candidateCount += results.length;

    for (const item of results) {
      const currentProgress = await isJobTargetReached(db, job.id, leaseId);
      if (currentProgress.stopped) break;
      await ingestCandidateListing(db, job, leaseId, {
        businessName: item.title,
        phone: item.phone,
        address: item.address,
        website: item.website,
        category: search.category,
        city: search.city,
        source: "serpapi",
      }, stats, state.visitedPhones);
    }
  }
  return stats;
}

async function runOpenStreetMapProvider(db, job, leaseId, search, { fetchImpl = fetch, state }) {
  const stats = { candidateCount: 0, skippedNoPhone: 0, skippedInvalidName: 0, alreadyAvailable: 0 };
  const progress = await isJobTargetReached(db, job.id, leaseId);
  if (progress.stopped) return stats;

  const nominatimUrl = new URL("https://nominatim.openstreetmap.org/search");
  nominatimUrl.searchParams.set("q", search.city);
  nominatimUrl.searchParams.set("countrycodes", "in");
  nominatimUrl.searchParams.set("format", "json");
  nominatimUrl.searchParams.set("limit", "1");

  const geoRes = await fetchImpl(nominatimUrl.toString(), {
    headers: { "User-Agent": "LeadGlutDiscovery/1.0 (https://webglut.in)" },
    signal: AbortSignal.timeout(10000),
  });
  if (!geoRes.ok) {
    throw new Error(`OpenStreetMap geocoder returned HTTP ${geoRes.status}.`);
  }
  const geoResults = await geoRes.json();
  const box = geoResults?.[0]?.boundingbox;
  if (!Array.isArray(box) || box.length !== 4) return stats;
  const [south, north, west, east] = box.map(Number);
  if (![south, north, west, east].every(Number.isFinite)) return stats;

  const keywords = clean(search.category)
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length >= 3 && !["and", "the", "for", "near", "india", "studio", "studios", "center", "centers", "agency", "agencies"].includes(token));
  const pattern = keywords.slice(0, 4).join("|");
  if (!pattern) return stats;

  const overpassQuery = `[out:json][timeout:10];(node["name"~"${pattern}",i]["phone"](${south},${west},${north},${east});node["name"~"${pattern}",i]["contact:phone"](${south},${west},${north},${east});way["name"~"${pattern}",i]["phone"](${south},${west},${north},${east});way["name"~"${pattern}",i]["contact:phone"](${south},${west},${north},${east}););out tags 120;`;
  const overpassRes = await fetchImpl("https://overpass-api.de/api/interpreter", {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "User-Agent": "LeadGlutDiscovery/1.0 (https://webglut.in)",
    },
    body: `data=${encodeURIComponent(overpassQuery)}`,
    signal: AbortSignal.timeout(12000),
  });
  if (!overpassRes.ok) {
    throw new Error(`OpenStreetMap Overpass returned HTTP ${overpassRes.status}.`);
  }
  const overpassData = await overpassRes.json();
  const elements = Array.isArray(overpassData?.elements) ? overpassData.elements : [];
  stats.candidateCount += elements.length;

  for (const element of elements) {
    const currentProgress = await isJobTargetReached(db, job.id, leaseId);
    if (currentProgress.stopped) break;
    const tags = element?.tags || {};
    const address = [tags["addr:housenumber"], tags["addr:street"], tags["addr:suburb"], tags["addr:city"] || search.city]
      .filter(Boolean)
      .join(", ");
    await ingestCandidateListing(db, job, leaseId, {
      businessName: tags.name,
      phoneCandidates: [tags["contact:phone"], tags.phone, tags["contact:mobile"], tags.mobile],
      address,
      website: tags["contact:website"] || tags.website || "",
      email: tags["contact:email"] || tags.email || "",
      instagram: instagramProfile(tags["contact:instagram"] || tags.instagram || ""),
      category: search.category,
      city: search.city,
      source: "openstreetmap",
    }, stats, state.visitedPhones);
  }
  return stats;
}

export async function processDiscoveryJob(db, job, leaseId, deps = {}) {
  let browser;
  const warnings = [];
  const fetchImpl = deps.fetchImpl || fetch;
  const env = deps.env || process.env;
  const providers = Array.isArray(deps.providers) && deps.providers.length
    ? deps.providers
    : resolveConfiguredProviders(job, env);
  const customRunners = deps.providerRunners || {};
  const state = {
    visitedUrls: new Set(),
    visitedPhones: new Set(),
  };

  try {
    const searches = Array.isArray(job.searches) ? job.searches : [];
    const stats = {
      candidateCount: 0,
      skippedNoPhone: 0,
      skippedInvalidName: 0,
      alreadyAvailable: 0,
    };
    const providersUsed = new Set();
    let totalAttempts = 0;
    let failedAttempts = 0;
    let firstError = null;

    const getBrowser = async () => {
      if (!browser) {
        const launch = deps.launchBrowser || launchBrowser;
        browser = await launch();
      }
      return browser;
    };

    for (const search of searches) {
      const progress = await isJobTargetReached(db, job.id, leaseId);
      if (progress.leaseLost) throw new Error("Discovery job lease was lost.");
      if (progress.stopped) break;

      for (const provider of providers) {
        const innerProgress = await isJobTargetReached(db, job.id, leaseId);
        if (innerProgress.leaseLost) throw new Error("Discovery job lease was lost.");
        if (innerProgress.stopped) break;

        totalAttempts += 1;
        try {
          let searchStats = null;
          if (typeof customRunners[provider] === "function") {
            const customLeads = await customRunners[provider](search, innerProgress);
            searchStats = { candidateCount: 0, skippedNoPhone: 0, skippedInvalidName: 0, alreadyAvailable: 0 };
            if (Array.isArray(customLeads)) {
              searchStats.candidateCount = customLeads.length;
              for (const candidate of customLeads) {
                const stepProgress = await isJobTargetReached(db, job.id, leaseId);
                if (stepProgress.stopped) break;
                await ingestCandidateListing(db, job, leaseId, {
                  ...candidate,
                  category: candidate.category || search.category,
                  city: candidate.city || search.city,
                  source: candidate.source || provider,
                }, searchStats, state.visitedPhones);
              }
            }
          } else if (provider === "google_maps") {
            const activeBrowser = await getBrowser();
            searchStats = await runGoogleMapsSearch(db, job, leaseId, activeBrowser, search, warnings, state);
          } else if (provider === "google_places") {
            searchStats = await runGooglePlacesProvider(db, job, leaseId, search, { env, fetchImpl, state });
          } else if (provider === "serpapi") {
            searchStats = await runSerpApiProvider(db, job, leaseId, search, { env, fetchImpl, state });
          } else if (provider === "openstreetmap") {
            searchStats = await runOpenStreetMapProvider(db, job, leaseId, search, { fetchImpl, state });
          }
          if (searchStats) {
            providersUsed.add(provider);
            for (const key of Object.keys(stats)) stats[key] += searchStats[key] || 0;
          }
        } catch (error) {
          failedAttempts += 1;
          firstError ||= error;
          warnings.push(`[${provider}] ${error instanceof Error ? error.message : "Provider search could not be completed."}`);
        }
      }
    }

    let foundCount = 0;
    let savedCount = 0;
    if (isMongoConfigured()) {
      const jobsCol = await tryMongoCollection("discovery_jobs");
      const mongoJob = jobsCol ? await jobsCol.findOne({ _id: job.id }).catch(() => null) : null;
      if (mongoJob) {
        foundCount = Number(mongoJob.found ?? 0);
        savedCount = Number(mongoJob.saved ?? 0);
      } else if (db && !isFirestoreQuotaOpen()) {
        const current = await db.collection("discoveryJobs").doc(job.id).get();
        foundCount = Number(current.get("found") ?? 0);
        savedCount = Number(current.get("saved") ?? 0);
      }
    } else if (db) {
      const current = await db.collection("discoveryJobs").doc(job.id).get();
      foundCount = Number(current.get("found") ?? 0);
      savedCount = Number(current.get("saved") ?? 0);
    }
    if (totalAttempts > 0 && failedAttempts === totalAttempts && foundCount === 0 && savedCount === 0 && firstError) {
      throw firstError;
    }

    const skippedWarnings = [];
    if (stats.skippedNoPhone) {
      skippedWarnings.push(`${stats.skippedNoPhone} listings had no valid Indian mobile number.`);
    }
    if (stats.skippedInvalidName) {
      skippedWarnings.push(`${stats.skippedInvalidName} listings had no usable business name.`);
    }
    if (stats.alreadyAvailable) {
      skippedWarnings.push(`${stats.alreadyAvailable} matching leads were already in the available list.`);
    }
    return {
      found: foundCount,
      saved: savedCount,
      ...stats,
      providersUsed: [...providersUsed],
      warning: [...skippedWarnings, ...warnings.slice(0, 20)].join(" "),
    };
  } finally {
    await browser?.close().catch(() => undefined);
  }
}

export {
  autoSearches,
  expandSearchQueries,
  indianMobileNumber,
  persistAvailableLead,
  resolveConfiguredProviders,
};
