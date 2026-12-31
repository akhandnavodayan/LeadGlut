const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const SITE_DIR = path.resolve(__dirname, "..");

function walkRouteFiles(dir) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkRouteFiles(full));
    } else if (entry.name === "route.ts") {
      results.push(full);
    }
  }
  return results;
}

test("Zod schemas validate server API payloads and reject bad types / unknown keys", () => {
  const schemaMod = require("../lib/validation-schemas-core");

  const validMinOrder = schemaMod.RazorpayOrderSchema.safeParse({ amount: 1 });
  assert.equal(validMinOrder.success, true);

  const belowMinOrder = schemaMod.RazorpayOrderSchema.safeParse({ amount: 0 });
  assert.equal(belowMinOrder.success, false);

  const validOrder = schemaMod.RazorpayOrderSchema.safeParse({ amount: 500, couponCode: "SAVE10" });
  assert.equal(validOrder.success, true);

  const invalidOrder = schemaMod.RazorpayOrderSchema.safeParse({ amount: "500", unexpected: true });
  assert.equal(invalidOrder.success, false);

  const badEmail = schemaMod.ContactFormSchema.safeParse({
    name: "Asha",
    email: "not-an-email",
    subject: "Hi",
    message: "Need help with leads",
  });
  assert.equal(badEmail.success, false);

  const badPurchase = schemaMod.LeadPurchaseSchema.safeParse({ leadId: "", extra: 1 });
  assert.equal(badPurchase.success, false);

  const validatedBad = schemaMod.validatePayloadWithSchema(
    { code: 123 },
    schemaMod.CouponRedeemSchema,
  );
  assert.equal(validatedBad.ok, false);
  assert.ok(validatedBad.fieldErrors.code);
});

test("every JSON mutation API route validates through parseJsonWithSchema (except raw webhook & CSP report collectors)", () => {
  const exempt = new Set([
    "app/api/razorpay/webhook/route.ts",
    "app/api/csp-report/route.ts",
  ]);
  for (const fullPath of walkRouteFiles(path.join(SITE_DIR, "app/api"))) {
    const rel = path.relative(SITE_DIR, fullPath).replace(/\\/g, "/");
    if (exempt.has(rel)) continue;
    const src = fs.readFileSync(fullPath, "utf8");
    if (src.includes("request.json(")) {
      assert.fail(`${rel} calls raw request.json() directly instead of parseJsonWithSchema`);
    }
  }
});
