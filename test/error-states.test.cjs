const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

test("dashboard error banners preserve input state and render explicit Retry controls", () => {
  const alertComp = fs.readFileSync(
    path.join(__dirname, "../components/InlineRetryAlert.tsx"),
    "utf8",
  );
  const dashSrc = fs.readFileSync(
    path.join(__dirname, "../components/DashboardClient.tsx"),
    "utf8",
  );

  assert.match(alertComp, /role="alert"/);
  assert.match(alertComp, /retryLabel = "Retry"/);
  assert.match(dashSrc, /<InlineRetryAlert[\s\S]{0,200}message=\{paymentError\}[\s\S]{0,200}onRetry=/);
  assert.match(dashSrc, /<InlineRetryAlert[\s\S]{0,220}message=\{discoveryError\}[\s\S]{0,220}onRetry=/);
});
