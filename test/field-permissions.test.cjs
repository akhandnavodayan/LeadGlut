const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const {
  READABLE_FIELDS,
  WRITABLE_FIELDS,
  assertNoPrivilegedFieldTampering,
  findForbiddenWriteFields,
  projectAvailableLead,
  projectProfileFields,
  projectSavedLeadForRole,
} = require("../lib/field-permissions");
const schemas = require("../lib/validation-schemas-core");

test("field permissions strip private, billing, and internal fields from reads by role", () => {
  const dirtyAvailable = {
    _id: "mongo-internal",
    id: "lead-1",
    name: "Apex Clinic",
    phone: null,
    category: "Dental",
    status: "available",
    work: "Dental · available",
    location: "Lucknow",
    website: null,
    email: null,
    instagram: null,
    contactedAt: null,
    buyerUid: "secret-buyer",
    purchasedBy: "secret-buyer",
    walletBalancePaise: 9000,
    internalNotes: "admin only",
  };
  const availableOut = projectAvailableLead(dirtyAvailable);
  assert.equal(availableOut.id, "lead-1");
  assert.equal(availableOut._id, undefined);
  assert.equal(availableOut.buyerUid, undefined);
  assert.equal(availableOut.internalNotes, undefined);

  const dirtySaved = {
    _id: "u1:lead-1",
    userId: "u1",
    buyerUid: "u1",
    id: "lead-1",
    name: "Apex Clinic",
    phone: "+919876543210",
    crmStage: "qualified",
    purchasedAt: "2026-12-30T00:00:00.000Z",
    leaseId: "worker-lease-xyz",
    smsProvider: "google_messages",
    role: "admin",
  };

  const ownerView = projectSavedLeadForRole(dirtySaved, "owner");
  assert.equal(ownerView.purchasedAt, "2026-12-30T00:00:00.000Z");
  assert.equal(ownerView.smsProvider, "google_messages");
  assert.equal(ownerView._id, undefined);
  assert.equal(ownerView.userId, undefined);
  assert.equal(ownerView.buyerUid, undefined);
  assert.equal(ownerView.leaseId, undefined);
  assert.equal(ownerView.role, undefined);

  const telecallerView = projectSavedLeadForRole(dirtySaved, "telecaller");
  assert.equal(telecallerView.crmStage, "qualified");
  assert.equal(telecallerView.purchasedAt, undefined);
  assert.equal(telecallerView.smsProvider, undefined);

  const profileView = projectProfileFields({
    _id: "u1",
    uid: "u1",
    displayName: "Akhand",
    role: "admin",
    walletBalancePaise: 50000,
  });
  assert.deepEqual(profileView, { displayName: "Akhand" });
  assert.ok(READABLE_FIELDS.profile.includes("displayName"));
  assert.ok(WRITABLE_FIELDS.profile.includes("displayName"));
});

test("field permissions and strict Zod schemas reject role=admin, price, walletBalance, and foreign ownerId tampering", () => {
  // 1. Forbidden privilege/price/owner keys rejected across generic mutation guard
  assert.throws(
    () => assertNoPrivilegedFieldTampering({ action: "invite", email: "t@example.com", role: "admin" }, WRITABLE_FIELDS.teamInvite, { allowRoleKey: true }),
    (err) => err?.status === 403 && err?.code === "FORBIDDEN_FIELD_MODIFICATION",
  );
  assert.throws(
    () => assertNoPrivilegedFieldTampering({ leadId: "lead-1", price: 0 }, WRITABLE_FIELDS.leadCrm),
    /price/,
  );
  assert.throws(
    () => assertNoPrivilegedFieldTampering({ displayName: "A", ownerUid: "victim-uid" }, WRITABLE_FIELDS.profile),
    /ownerUid/,
  );
  assert.deepEqual(
    findForbiddenWriteFields({ action: "invite", email: "t@example.com", role: "telecaller" }, WRITABLE_FIELDS.teamInvite, { allowRoleKey: true }),
    [],
  );

  // 2. Strict route schemas refuse unexpected privilege/price/owner keys
  for (const [schemaName, validBase] of [
    ["ProfileUpdateSchema", { displayName: "Akhand" }],
    ["LeadPurchaseSchema", { leadId: "lead_123" }],
    ["LeadsPatchSchema", { leadId: "lead_123", crmStage: "contacted" }],
    ["AutomationSettingsSchema", { enabled: true, random: true, dailyLimit: 10 }],
    ["OutreachQueuePostSchema", { action: "pause" }],
  ]) {
    for (const attack of [
      { role: "admin" },
      { price: 0 },
      { ownerUid: "victim" },
      { walletBalancePaise: 999999 },
    ]) {
      const res = schemas[schemaName].safeParse({ ...validBase, ...attack });
      assert.equal(res.success, false, `${schemaName} must reject ${Object.keys(attack).join(",")}`);
    }
  }
});

test("integrations GET and API routes wire field redaction and tamper guards", () => {
  const integrationsRoute = fs.readFileSync(
    path.join(__dirname, "../app/api/integrations/route.ts"),
    "utf8",
  );
  assert.match(integrationsRoute, /privateEmail \? redactEmailIntegration\(privateEmail\) : null/);
  assert.match(integrationsRoute, /privateSms \? redactSmsIntegration\(privateSms\) : null/);
  assert.match(integrationsRoute, /assertNoPrivilegedFieldTampering/);

  const leadsRoute = fs.readFileSync(path.join(__dirname, "../app/api/leads/route.ts"), "utf8");
  assert.match(leadsRoute, /projectSavedLeadForRole/);
  assert.match(leadsRoute, /projectAvailableLead/);

  const teamRoute = fs.readFileSync(path.join(__dirname, "../app/api/team/route.ts"), "utf8");
  assert.match(teamRoute, /assertNoPrivilegedFieldTampering/);
  assert.match(teamRoute, /Team role may only be telecaller or manager/);
});
