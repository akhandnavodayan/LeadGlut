"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

test("privileged workspace routes enforce owner/manager RBAC and block telecaller escalation", () => {
  const mustHaveRbac = [
    ["app/api/integrations/route.ts", "assertWorkspaceRole(workspace, [\"owner\"]"],
    ["app/api/whatsapp/disconnect/route.ts", "assertWorkspaceRole(workspace, [\"owner\"]"],
    ["app/api/sms/google-messages/auth/route.ts", "assertWorkspaceRole(workspace, [\"owner\"]"],
    ["app/api/sms/google-messages/disconnect/route.ts", "assertWorkspaceRole(workspace, [\"owner\"]"],
    ["app/api/wallet/invoice/route.ts", "assertWorkspaceRole(workspace, [\"owner\"]"],
    ["app/api/wallet/coupon/route.ts", "assertWorkspaceRole(workspace, [\"owner\"]"],
    ["app/api/wallet/referral/route.ts", "assertWorkspaceRole(workspace, [\"owner\"]"],
    ["app/api/razorpay/order/route.ts", "assertWorkspaceRole(workspace, [\"owner\"]"],
    ["app/api/profile/route.ts", "assertWorkspaceRole(workspace, [\"owner\"]"],
    ["app/api/leads/discover/route.ts", "assertWorkspaceRole(workspace, [\"owner\", \"manager\"]"],
    ["app/api/leads/purchase/route.ts", "assertWorkspaceRole(workspace, [\"owner\", \"manager\"]"],
    ["app/api/leads/automation/route.ts", "assertWorkspaceRole(workspace, [\"owner\", \"manager\"]"],
    ["app/api/instagram/follow/route.ts", "assertWorkspaceRole(workspace, [\"owner\", \"manager\"]"],
  ];

  const root = path.resolve(__dirname, "..");
  for (const [relPath, expectedCall] of mustHaveRbac) {
    const src = fs.readFileSync(path.join(root, relPath), "utf8");
    assert.ok(src.includes(expectedCall), `Missing RBAC guard in ${relPath}`);
  }

  // Ensure telecaller integration GET strips private host/sid/handle fields
  const integrationsSrc = fs.readFileSync(path.join(root, "app/api/integrations/route.ts"), "utf8");
  assert.match(integrationsSrc, /workspace\.isSubAccount && workspace\.role === "telecaller"/);

  // Ensure every admin API checks requireAdmin
  for (const adminRoute of ["app/api/admin/route.ts", "app/api/errors/route.ts"]) {
    const src = fs.readFileSync(path.join(root, adminRoute), "utf8");
    assert.match(src, /requireAdmin\(/, `Missing requireAdmin in ${adminRoute}`);
  }
});

test("team-store assertWorkspaceRole source implements default-deny ForbiddenRoleError (403)", () => {
  const root = path.resolve(__dirname, "..");
  const src = fs.readFileSync(path.join(root, "lib/team-store.ts"), "utf8");
  assert.match(src, /export class ForbiddenRoleError extends Error[\s\S]*status = 403/);
  assert.match(src, /!workspace \|\| !allowedRoles\.includes\(workspace\.role\)/);
});
