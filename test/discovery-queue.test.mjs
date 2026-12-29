import assert from "node:assert/strict";
import test from "node:test";
import {
  claimNextDiscoveryJob,
  discoveryJobId,
  finishDiscoveryJob,
  retryDiscoveryJob,
} from "../workers/discovery-queue.mjs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { FakeFirestore } = require("./fake-firestore.cjs");
const { reserveDiscoverySearch } = require("../lib/wallet-ledger.js");
const {
  indianMobileNumber,
  persistAvailableLead,
  processDiscoveryJob,
  resolveConfiguredProviders,
} = await import("../workers/discovery-runner.mjs");

test("discovery idempotency keys generate stable user-scoped job IDs", () => {
  assert.equal(discoveryJobId("user-a", "request-123"), discoveryJobId("user-a", "request-123"));
  assert.notEqual(discoveryJobId("user-a", "request-123"), discoveryJobId("user-b", "request-123"));
});

test("a new worker reclaims a job with an expired lease after restart", async () => {
  const db = new FakeFirestore();
  db.seed("discoveryJobs/job-1", {
    status: "running",
    userId: "alice",
    attemptCount: 1,
    maxAttempts: 5,
    leaseId: "old-worker-lease",
    leaseExpiresAt: new Date("2020-01-01T00:00:00.000Z"),
  });

  const reclaimed = await claimNextDiscoveryJob(db, "worker-after-restart", new Date());
  assert.equal(reclaimed.id, "job-1");
  assert.equal(reclaimed.attemptCount, 2);
  assert.notEqual(reclaimed.leaseId, "old-worker-lease");
  assert.equal(db.read("discoveryJobs/job-1").status, "running");
});

test("failed discovery jobs retain durable retry status and backoff", async () => {
  const db = new FakeFirestore();
  db.seed("discoveryJobs/job-2", {
    status: "running",
    userId: "alice",
    attemptCount: 1,
    maxAttempts: 5,
    leaseId: "lease-1",
  });
  const now = new Date();
  const job = { id: "job-2", leaseId: "lease-1" };

  await retryDiscoveryJob(db, job, job.leaseId, new Error("temporary scrape failure"), now);
  const stored = db.read("discoveryJobs/job-2");
  assert.equal(stored.status, "retrying");
  assert.equal(stored.error, "temporary scrape failure");
  const delayMs = stored.nextAttemptAt.getTime() - now.getTime();
  assert.ok(delayMs >= 7500 && delayMs <= 12500, `expected jittered backoff in [7500, 12500], got ${delayMs}`);
});

test("discovery normalizes Indian mobiles and rejects invalid numbers", () => {
  assert.equal(indianMobileNumber("+91 98765-43210"), "+919876543210");
  assert.equal(indianMobileNumber("09876543210"), "+919876543210");
  assert.equal(indianMobileNumber("\u202a+91 098765 43210\u202c"), "+919876543210");
  assert.equal(indianMobileNumber("Call phone number +91 98765 43210"), "+919876543210");
  assert.equal(indianMobileNumber("1800 123 4567"), null);
});

test("discovery refresh preserves existing public contacts and distinguishes new from already available", async () => {
  const db = new FakeFirestore();
  const job = { id: "job-contact", userId: "alice" };
  const leaseId = "active-lease";
  const lead = {
    id: "lead-phone-city",
    businessName: "Example Studio",
    phone: "+919876543210",
    address: "Main Road",
    website: "",
    email: null,
    instagram: null,
    category: "Fitness",
    city: "Azamgarh",
  };
  db.seed("discoveryJobs/job-contact", {
    status: "running",
    leaseId,
    target: 10,
    found: 0,
    saved: 0,
  });
  db.seed("leads/lead-phone-city", {
    status: "available",
    businessName: "Example Studio",
    phone: "+919876543210",
    website: "https://example.com",
    email: "hello@example.com",
    instagram: "https://instagram.com/example",
  });

  const result = await persistAvailableLead(db, job, leaseId, lead);
  assert.equal(result.found, 1);
  assert.equal(result.saved, 0);
  assert.equal(result.newLead, false);
  assert.equal(db.read("leads/lead-phone-city").email, "hello@example.com");
  assert.equal(db.read("leads/lead-phone-city").website, "https://example.com");
});

test("reviving a duplicate lead clears duplicateOf and normalizes its phone", async () => {
  const db = new FakeFirestore();
  const job = { id: "job-revive", userId: "alice" };
  const leaseId = "active-lease";
  const lead = {
    id: "lead-revive",
    businessName: "Revived Dental",
    phone: "+919876543210",
    address: "Civil Lines",
    website: "",
    email: null,
    instagram: null,
    category: "Dental",
    city: "Delhi",
  };
  db.seed("discoveryJobs/job-revive", {
    status: "running",
    leaseId,
    target: 10,
    found: 0,
    saved: 0,
  });
  db.seed("leads/lead-revive", {
    status: "duplicate",
    duplicateOf: "old-id",
    businessName: "Revived Dental",
    phone: "09876543210",
  });

  const result = await persistAvailableLead(db, job, leaseId, lead);
  assert.equal(result.found, 1);
  assert.equal(result.saved, 1);
  assert.equal(result.newLead, true);
  assert.equal(db.read("leads/lead-revive").status, "available");
  assert.equal(db.read("leads/lead-revive").duplicateOf, null);
  assert.equal(db.read("leads/lead-revive").phone, "+919876543210");
});

test("empty discovery results finish as failed with actionable phone-number context", async () => {
  const db = new FakeFirestore();
  db.seed("discoveryJobs/job-empty", {
    status: "running",
    leaseId: "lease-empty",
    found: 0,
    saved: 0,
  });

  assert.equal(await finishDiscoveryJob(db, "job-empty", "lease-empty", {
    found: 0,
    saved: 0,
    skippedNoPhone: 4,
  }), true);
  const result = db.read("discoveryJobs/job-empty");
  assert.equal(result.status, "failed");
  assert.match(result.error, /4 listings had no valid number/);
});

test("resolveConfiguredProviders activates configured API providers alongside default sources", () => {
  const defaultProviders = resolveConfiguredProviders({}, {});
  assert.deepEqual(defaultProviders, ["google_maps", "openstreetmap"]);

  const enrichedProviders = resolveConfiguredProviders(
    {},
    { GOOGLE_PLACES_API_KEY: "test-key", SERPAPI_API_KEY: "serp-key" },
  );
  assert.deepEqual(enrichedProviders, [
    "google_maps",
    "google_places",
    "serpapi",
    "openstreetmap",
  ]);
});

test("processDiscoveryJob pulls across multiple providers, skips invalid/duplicate listings, and delivers N new leads without auto-saving", async () => {
  const db = new FakeFirestore();
  const leaseId = "lease-exact-n";
  db.seed("users/alice", { walletBalancePaise: 100, walletBalance: 1 });
  db.seed("discoveryJobs/job-exact-n", {
    id: "job-exact-n",
    userId: "alice",
    status: "running",
    leaseId,
    target: 4,
    reservedPaise: 400,
    leadPricePaise: 100,
    found: 0,
    saved: 0,
    searches: [{ category: "dental clinics", city: "Delhi", limit: 4 }],
  });
  // Pre-seed one existing available lead that should NOT satisfy new-lead quota
  const existingLeadId = "existing-available-clinic";
  db.seed(`leads/${existingLeadId}`, {
    status: "available",
    businessName: "Existing Clinic",
    phone: "+919999911111",
    city: "Delhi",
  });

  const job = db.read("discoveryJobs/job-exact-n");
  const summary = await processDiscoveryJob(db, job, leaseId, {
    providers: ["google_maps", "openstreetmap"],
    providerRunners: {
      google_maps: async () => [
        { businessName: "Existing Clinic", phone: "9999911111" }, // duplicate in pool
        { businessName: "Landline Only", phone: "011-23456789" }, // invalid landline -> skipped
        { businessName: "Missing Phone", phone: "" }, // skipped
        { businessName: "Google Maps", phone: "9876543211" }, // invalid name -> skipped
        { businessName: "Smile Dental 1", phone: "9876543211" },
        { businessName: "Smile Dental 2", phone: "+91 98765 43212" },
      ],
      openstreetmap: async () => [
        { businessName: "Duplicate Phone", phone: "9876543211" }, // duplicate across providers
        { businessName: "Smile Dental 3", phone: "09876543213" },
        { businessName: "Smile Dental 4", phone: "919876543214" },
        { businessName: "Smile Dental 5 Extra", phone: "9876543215" }, // should stop after N=4 new
      ],
    },
  });

  assert.equal(summary.saved, 4);
  assert.deepEqual(summary.providersUsed, ["google_maps", "openstreetmap"]);
  assert.equal(summary.skippedNoPhone, 2);
  assert.equal(summary.skippedInvalidName, 1);
  // Raw discovery should NOT auto-add leads into Saved leads
  assert.equal((await db.collection("users/alice/savedLeads").get()).size, 0);
  // Wallet balance untouched during raw discovery run (already reserved on queue)
  assert.equal(db.read("users/alice").walletBalancePaise, 100);
});

test("finishDiscoveryJob and terminal retries refund unused discovery search charges cleanly", async () => {
  const db = new FakeFirestore();
  db.seed("users/alice", { walletBalancePaise: 100, walletBalance: 1 });
  db.seed("discoveryJobs/job-partial", {
    id: "job-partial",
    userId: "alice",
    status: "running",
    leaseId: "lease-partial",
    target: 5,
    reservedPaise: 500,
    leadPricePaise: 100,
    found: 3,
    saved: 3,
    category: "Clinics",
    city: "Delhi",
  });

  await finishDiscoveryJob(db, "job-partial", "lease-partial", {
    found: 3,
    saved: 3,
  });
  // 5 reserved - 3 delivered = 2 refunded -> 100 + 200 = 300 paise
  assert.equal(db.read("users/alice").walletBalancePaise, 300);
  assert.equal(db.read("discoveryJobs/job-partial").billingSettled, true);
  assert.equal(db.read("discoveryJobs/job-partial").refundedPaise, 200);
  // Repeated finish call must not double refund
  await finishDiscoveryJob(db, "job-partial", "lease-partial", { found: 3, saved: 3 });
  assert.equal(db.read("users/alice").walletBalancePaise, 300);

  db.seed("discoveryJobs/job-failed", {
    id: "job-failed",
    userId: "alice",
    status: "running",
    leaseId: "lease-fail",
    attemptCount: 5,
    maxAttempts: 5,
    target: 4,
    reservedPaise: 400,
    leadPricePaise: 100,
    found: 0,
    saved: 0,
    category: "Clinics",
    city: "Mumbai",
  });
  await retryDiscoveryJob(db, { id: "job-failed" }, "lease-fail", new Error("Network down"));
  assert.equal(db.read("discoveryJobs/job-failed").status, "failed");
  assert.equal(db.read("users/alice").walletBalancePaise, 700);
});

test("autoSave discovery deducts wallet balance and saves found leads directly into Saved leads", async () => {
  const db = new FakeFirestore();
  db.seed("users/alice", { walletBalancePaise: 500, walletBalance: 5 });

  await reserveDiscoverySearch(db, {
    uid: "alice",
    jobId: "job-direct-save",
    requestedLeads: 3,
    payloadHash: "hash-direct-3",
    idempotencyKey: "idem-direct-3",
    jobPayload: {
      mode: "manual",
      category: "Gyms",
      city: "Delhi",
      autoSave: true,
      searches: [{ category: "Gyms", city: "Delhi", limit: 3 }],
    },
  });
  // ₹5 wallet - 3 requested = ₹2 remaining immediately
  assert.equal(db.read("users/alice").walletBalancePaise, 200);

  const claimed = await claimNextDiscoveryJob(db, "worker-direct");
  assert.equal(claimed.autoSave, true);

  const summary = await processDiscoveryJob(db, claimed, claimed.leaseId, {
    providers: ["google_maps"],
    providerRunners: {
      google_maps: async () => [
        { businessName: "Iron Gym 1", phone: "9876543221", email: "gym1@example.com" },
        { businessName: "Iron Gym 2", phone: "+91 98765 43222" },
      ],
    },
  });

  assert.equal(summary.saved, 2);
  await finishDiscoveryJob(db, claimed.id, claimed.leaseId, summary);

  // Only 2 delivered out of 3 -> ₹1 unused refunded -> balance = ₹3
  assert.equal(db.read("users/alice").walletBalancePaise, 300);

  const savedSnapshot = await db.collection("users/alice/savedLeads").get();
  assert.equal(savedSnapshot.size, 2);
  const savedDocs = savedSnapshot.docs.map((doc) => doc.data());
  assert.equal(savedDocs.every((lead) => lead.status === "purchased" && Boolean(lead.purchasedAt)), true);
  assert.deepEqual(
    savedDocs.map((lead) => lead.phone).sort(),
    ["+919876543221", "+919876543222"],
  );

  // Underlying lead docs are marked sold/purchased by alice (not left unpurchased in Available leads)
  const leadDocs = (await db.collection("leads").get()).docs.map((doc) => doc.data());
  assert.equal(leadDocs.every((lead) => lead.buyerUid === "alice" && lead.isSold === true && lead.status === "purchased"), true);
});
