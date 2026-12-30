const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

test("Instagram follow polling batches jobIds in a single query and honors HTTP 429 Retry-After", () => {
  const routeSrc = fs.readFileSync(
    path.join(__dirname, "../app/api/instagram/follow/route.ts"),
    "utf8",
  );
  const dashboardSrc = fs.readFileSync(
    path.join(__dirname, "../components/DashboardClient.tsx"),
    "utf8",
  );

  assert.match(routeSrc, /searchParams\.get\("jobIds"\)/);
  assert.match(routeSrc, /_id: \{ \$in: idList \}, userId: user\.uid/);
  assert.match(dashboardSrc, /\/api\/instagram\/follow\?jobIds=/);
  assert.match(dashboardSrc, /batchResponse\.status === 429/);
  assert.match(dashboardSrc, /Retry-After/);
});
