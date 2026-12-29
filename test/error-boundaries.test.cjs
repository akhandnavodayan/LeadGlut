const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const SITE_DIR = path.resolve(__dirname, "..");

test("section, route, and global React Error Boundaries exist, report errors, and offer retry controls", () => {
  const sectionSrc = fs.readFileSync(
    path.join(SITE_DIR, "components/SectionErrorBoundary.tsx"),
    "utf8",
  );
  const routeSrc = fs.readFileSync(path.join(SITE_DIR, "app/error.tsx"), "utf8");
  const globalSrc = fs.readFileSync(path.join(SITE_DIR, "app/global-error.tsx"), "utf8");
  const dashSrc = fs.readFileSync(path.join(SITE_DIR, "components/DashboardClient.tsx"), "utf8");

  assert.match(sectionSrc, /static getDerivedStateFromError/);
  assert.match(sectionSrc, /componentDidCatch/);
  assert.match(sectionSrc, /\/api\/errors/);
  assert.match(sectionSrc, /Retry section/);
  assert.match(routeSrc, /\/api\/errors/);
  assert.match(globalSrc, /\/api\/errors/);
  assert.match(dashSrc, /<SectionErrorBoundary\s+sectionName="Overview Analytics"/);
  assert.match(dashSrc, /<SectionErrorBoundary\s+sectionName="Team Seats"/);
});
