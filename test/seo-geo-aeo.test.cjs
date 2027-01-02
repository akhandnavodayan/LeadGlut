"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
const Module = require("node:module");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { NextRequest } = require("next/server");

const ROOT = path.resolve(__dirname, "..");

function createTsHarness(stubs = {}) {
  const cache = new Map();
  const resolveFile = (specifier, parentDir) => {
    if (stubs[specifier]) return { stub: stubs[specifier] };
    if (!specifier.startsWith(".")) return null;
    const base = path.resolve(parentDir, specifier);
    for (const candidate of [
      base,
      `${base}.ts`,
      `${base}.tsx`,
      `${base}.js`,
      path.join(base, "index.ts"),
      path.join(base, "index.tsx"),
    ]) {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return { file: candidate };
      }
    }
    return null;
  };

  function loadModule(relOrAbsPath) {
    const absPath = path.isAbsolute(relOrAbsPath)
      ? relOrAbsPath
      : path.join(ROOT, relOrAbsPath);
    if (cache.has(absPath)) return cache.get(absPath).exports;

    const src = fs.readFileSync(absPath, "utf8");
    const compiled = ts.transpileModule(src, {
      fileName: absPath,
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        esModuleInterop: true,
        jsx: ts.JsxEmit.ReactJSX,
      },
    });
    const mod = { exports: {} };
    cache.set(absPath, mod);
    const parentDir = path.dirname(absPath);
    const localRequire = (spec) => {
      const resolved = resolveFile(spec, parentDir);
      if (resolved?.stub) return resolved.stub;
      if (resolved?.file) {
        if (resolved.file.endsWith(".ts") || resolved.file.endsWith(".tsx")) {
          return loadModule(resolved.file);
        }
        return Module.createRequire(absPath)(resolved.file);
      }
      return Module.createRequire(absPath)(spec);
    };
    const fn = new Function("exports", "require", "module", "__filename", "__dirname", compiled.outputText);
    fn(mod.exports, localRequire, mod, absPath, parentDir);
    return mod.exports;
  }

  return { loadModule };
}

test("SEO canonical domain strategy, metadata builders, and JSON-LD schemas are complete and XSS-safe", async () => {
  const harness = createTsHarness();
  const seo = harness.loadModule("lib/seo.ts");
  const { StructuredData } = harness.loadModule("components/seo/StructuredData.tsx");

  assert.equal(seo.resolveCanonicalOrigin("https://www.leadglut.in"), "https://leadglut.in");
  assert.equal(seo.resolveCanonicalOrigin("https://webglut.me"), "https://leadglut.in");
  assert.equal(seo.resolveCanonicalOrigin("https://leadglut.in"), "https://leadglut.in");

  // Secondary domain GET/HEAD redirects 301 to leadglut.in on public routes, never on APIs or staging
  assert.equal(
    seo.resolveSecondaryDomainRedirect({ method: "GET", host: "webglut.me", pathname: "/" }),
    "https://leadglut.in/",
  );
  assert.equal(
    seo.resolveSecondaryDomainRedirect({ method: "GET", host: "www.leadglut.in", pathname: "/our-story" }),
    "https://leadglut.in/our-story",
  );
  assert.equal(
    seo.resolveSecondaryDomainRedirect({ method: "POST", host: "webglut.me", pathname: "/" }),
    null,
  );
  assert.equal(
    seo.resolveSecondaryDomainRedirect({ method: "GET", host: "staging.leadglut.in", pathname: "/" }),
    null,
  );

  // JSON-LD schema verification + script-break safety + homepage meta length + hreflang + social profiles
  assert.ok(
    seo.HOME_PAGE_DESCRIPTION.length >= 100 && seo.HOME_PAGE_DESCRIPTION.length <= 130,
    `Expected homepage meta description between 100 and 130 chars, got ${seo.HOME_PAGE_DESCRIPTION.length}`,
  );
  const homeMeta = seo.buildPageMetadata({
    title: seo.HOME_PAGE_TITLE,
    absoluteTitle: true,
    description: seo.HOME_PAGE_DESCRIPTION,
    path: "/",
  });
  assert.equal(homeMeta.alternates.languages["en-IN"], "https://leadglut.in/");
  assert.equal(homeMeta.alternates.languages["x-default"], "https://leadglut.in/");
  assert.ok(fs.existsSync(path.join(ROOT, "public/logo.png")), "Missing raster public/logo.png");

  const graphDoc = seo.buildHomeJsonLd();
  const types = new Set(graphDoc["@graph"].map((node) => node["@type"]));
  for (const requiredType of ["Organization", "WebSite", "WebPage", "WebApplication", "FAQPage"]) {
    assert.ok(types.has(requiredType), `Missing JSON-LD schema type: ${requiredType}`);
  }
  const orgNode = graphDoc["@graph"].find((n) => n["@type"] === "Organization");
  assert.equal(orgNode.logo.url, "https://leadglut.in/logo.png");
  assert.deepEqual(orgNode.sameAs, [
    "https://www.instagram.com/leadglut/",
    "https://www.instagram.com/webglut_agency/",
    "https://peerlist.io/leadglut",
    "https://www.linkedin.com/in/leadglut/",
    "https://www.producthunt.com/@leadglut",
    "https://x.com/LeadGlut",
  ]);
  const faqNode = graphDoc["@graph"].find((n) => n["@type"] === "FAQPage");
  assert.ok(faqNode.mainEntity.length >= 4);
  const softNode = graphDoc["@graph"].find((n) => n["@type"] === "WebApplication");
  assert.equal(softNode.applicationCategory, "BusinessApplication");
  assert.equal(typeof softNode.featureList, "string");
  assert.ok(softNode.offers.every((offer) => offer.priceCurrency === "INR"));

  // AEO answer blocks stay concise (35–75 words)
  for (const block of seo.AEO_ANSWER_BLOCKS) {
    const words = block.answer.trim().split(/\s+/).length;
    assert.ok(words >= 35 && words <= 75, `Expected concise AEO answer (~40-60 words), got ${words} for ${block.id}`);
  }

  // React renders StructuredData as clean application/ld+json without HTML entity corruption or </script> breakouts
  const markup = renderToStaticMarkup(
    React.createElement(StructuredData, { data: { name: "Test</script><script>alert(1)" } }),
  );
  assert.match(markup, /^<script type="application\/ld\+json">.*<\/script>$/);
  assert.equal(markup.includes("</script><script>"), false);
  assert.ok(markup.includes("\\u003c/script>"));
});

test("middleware issues 301 canonical redirects on secondary public domains without disrupting API routes", () => {
  const harness = createTsHarness();
  const { middleware } = harness.loadModule("middleware.ts");

  const webglutReq = new NextRequest("https://webglut.me/our-story?ref=legacy", {
    headers: { host: "webglut.me" },
  });
  const webglutRes = middleware(webglutReq);
  assert.equal(webglutRes.status, 301);
  assert.equal(webglutRes.headers.get("location"), "https://leadglut.in/our-story?ref=legacy");

  const wwwReq = new NextRequest("https://www.leadglut.in/", {
    headers: { host: "www.leadglut.in" },
  });
  const wwwRes = middleware(wwwReq);
  assert.equal(wwwRes.status, 301);
  assert.equal(wwwRes.headers.get("location"), "https://leadglut.in/");

  const primaryReq = new NextRequest("https://leadglut.in/contact", {
    headers: { host: "leadglut.in" },
  });
  const primaryRes = middleware(primaryReq);
  assert.equal(primaryRes.status, 200);
  assert.equal(primaryRes.headers.get("link"), '<https://leadglut.in/contact>; rel="canonical"');

  const leadMarketRedirect = middleware(
    new NextRequest("https://webglut.me/leads/dentists-in-mumbai", {
      headers: { host: "webglut.me" },
    }),
  );
  assert.equal(leadMarketRedirect.status, 301);
  assert.equal(leadMarketRedirect.headers.get("location"), "https://leadglut.in/leads/dentists-in-mumbai");

  const canonicalToolRes = middleware(
    new NextRequest("https://leadglut.in/tools/roi-calculator", {
      headers: { host: "leadglut.in" },
    }),
  );
  assert.equal(canonicalToolRes.status, 200);
  assert.equal(
    canonicalToolRes.headers.get("link"),
    '<https://leadglut.in/tools/roi-calculator>; rel="canonical"',
  );
});

test("app/sitemap.ts, llms.txt, llms-full.txt, OG image, unified BrandMark, and growth routes match accurately", async () => {
  let hostHeader = "leadglut.in";
  const harness = createTsHarness({
    "next/headers": {
      async headers() {
        return new Headers({ host: hostHeader });
      },
    },
  });
  const sitemapMod = harness.loadModule("app/sitemap.ts");
  const growthCatalog = harness.loadModule("lib/growth-catalog.ts");
  const slugManifest = JSON.parse(
    fs.readFileSync(path.join(ROOT, "lib/growth-slugs.json"), "utf8"),
  );

  // No non-absolute metadata title should embed trailing '— LeadGlut' (template already adds it)
  for (const sol of growthCatalog.SOLUTION_PAGES) {
    assert.equal(sol.metaTitle.endsWith("— LeadGlut"), false, `Duplicate suffix in solution ${sol.slug}`);
  }
  for (const rel of [
    "app/tools/page.tsx",
    "app/tools/website-audit-checklist/page.tsx",
    "app/tools/roi-calculator/page.tsx",
    "app/tools/outreach-templates/page.tsx",
    "app/tools/whatsapp-link-generator/page.tsx",
    "app/tools/cold-call-opener-generator/page.tsx",
    "app/tools/agency-proposal-maker/page.tsx",
  ]) {
    const src = fs.readFileSync(path.join(ROOT, rel), "utf8");
    const m = src.match(/buildPageMetadata\(\{\s*title:\s*"([^"]+)"/);
    assert.ok(m, `Expected static metadata title in ${rel}`);
    assert.equal(m[1].endsWith("— LeadGlut"), false, `Duplicate suffix in ${rel}`);
  }

  // Verify shared slug manifest matches TypeScript catalog 1-to-1 (so sitemap & IndexNow stay in sync)
  assert.deepEqual(
    growthCatalog.GROWTH_INDUSTRIES.map((i) => i.slug),
    slugManifest.industrySlugs,
  );
  assert.deepEqual(
    growthCatalog.GROWTH_CITIES.map((c) => c.slug),
    slugManifest.citySlugs,
  );
  assert.deepEqual(
    growthCatalog.SOLUTION_PAGES.map((s) => s.slug),
    slugManifest.solutionSlugs,
  );
  assert.deepEqual(
    growthCatalog.FREE_GROWTH_TOOLS.map((t) => t.slug),
    slugManifest.toolSlugs,
  );

  const prevStaging = process.env.IS_STAGING;
  const prevDb = process.env.MONGODB_DB;
  delete process.env.IS_STAGING;
  process.env.MONGODB_DB = "leadglut";

  try {
    const entries = await sitemapMod.default();
    const urls = entries.map((e) => e.url);
    assert.equal(urls.length, 245);
    for (const expectedUrl of [
      "https://leadglut.in/",
      "https://leadglut.in/leads",
      "https://leadglut.in/tools",
      "https://leadglut.in/tools/whatsapp-link-generator",
      "https://leadglut.in/tools/website-audit-checklist",
      "https://leadglut.in/tools/outreach-templates",
      "https://leadglut.in/tools/roi-calculator",
      "https://leadglut.in/tools/cold-call-opener-generator",
      "https://leadglut.in/tools/agency-proposal-maker",
      "https://leadglut.in/solutions/google-maps-lead-finder-india",
      "https://leadglut.in/solutions/justdial-google-maps-leads-alternative",
      "https://leadglut.in/solutions/hindi-hinglish-whatsapp-lead-outreach",
      "https://leadglut.in/leads/dentists-in-mumbai",
      "https://leadglut.in/leads/salons-spas-in-surat",
      "https://leadglut.in/leads/wedding-planners-in-lucknow",
      "https://leadglut.in/leads/hotels-resorts-in-kochi",
      "https://leadglut.in/leads/ca-legal-firms-in-chandigarh",
      "https://leadglut.in/our-story",
      "https://leadglut.in/contact",
      "https://leadglut.in/privacy",
    ]) {
      assert.ok(urls.includes(expectedUrl), `Missing sitemap URL: ${expectedUrl}`);
    }

    process.env.IS_STAGING = "1";
    hostHeader = "staging.leadglut.in";
    const stagingEntries = await sitemapMod.default();
    assert.deepEqual(stagingEntries, []);
  } finally {
    if (prevStaging !== undefined) process.env.IS_STAGING = prevStaging;
    else delete process.env.IS_STAGING;
    if (prevDb !== undefined) process.env.MONGODB_DB = prevDb;
    else delete process.env.MONGODB_DB;
  }

  const llms = fs.readFileSync(path.join(ROOT, "public/llms.txt"), "utf8");
  const llmsFull = fs.readFileSync(path.join(ROOT, "public/llms-full.txt"), "utf8");
  for (const txt of [llms, llmsFull]) {
    assert.match(txt, /LeadGlut/);
    assert.match(txt, /https:\/\/leadglut\.in\/tools/);
    assert.match(txt, /Akhand Pratap Singh/);
    assert.match(txt, /₹1/);
  }

  // Verify unified BrandMark (exact icon.svg visual) across all shells and no stale logo-mark L boxes
  const iconSvg = fs.readFileSync(path.join(ROOT, "public/icon.svg"), "utf8");
  assert.match(iconSvg, /#0f172a/i);
  assert.match(iconSvg, /#22c55e/i);
  const brandGlyphsSrc = fs.readFileSync(path.join(ROOT, "components/BrandGlyphs.tsx"), "utf8");
  assert.match(brandGlyphsSrc, /export function BrandMark/);
  assert.match(brandGlyphsSrc, /#0f172a/i);
  assert.match(brandGlyphsSrc, /#22c55e/i);

  for (const rel of [
    "app/apple-icon.tsx",
    "app/opengraph-image.tsx",
    "app/twitter-image.tsx",
    "app/admin/layout.tsx",
    "app/reset-password/layout.tsx",
    "app/team/invite/layout.tsx",
    "public/logo.png",
    "public/icon-512.png",
    "public/icon-192.png",
    "public/icon-96.png",
    "public/icon-48.png",
    "public/favicon.ico",
    "app/leads/page.tsx",
    "app/leads/[slug]/page.tsx",
    "app/solutions/[slug]/page.tsx",
    "app/tools/page.tsx",
    "app/tools/whatsapp-link-generator/page.tsx",
    "app/tools/website-audit-checklist/page.tsx",
    "app/tools/outreach-templates/page.tsx",
    "app/tools/roi-calculator/page.tsx",
    "app/tools/cold-call-opener-generator/page.tsx",
    "app/tools/agency-proposal-maker/page.tsx",
  ]) {
    assert.ok(fs.existsSync(path.join(ROOT, rel)), `Missing expected SEO/growth file: ${rel}`);
  }

  const adminSrc = fs.readFileSync(path.join(ROOT, "app/admin/page.tsx"), "utf8");
  const resetSrc = fs.readFileSync(path.join(ROOT, "app/reset-password/page.tsx"), "utf8");
  assert.equal(adminSrc.includes('className="logo-mark"'), false);
  assert.equal(resetSrc.includes('styles.brandMark'), false);
  assert.match(adminSrc, /<BrandMark/);
  assert.match(resetSrc, /<BrandMark/);

  // Ensure HomePage stays statically prerendered (no dynamic cookies() blocking <head> metadata / TTFB)
  // while HomeClient renders landing SSR when no client session hint exists.
  const layoutSrc = fs.readFileSync(path.join(ROOT, "app/layout.tsx"), "utf8");
  const homePageSrc = fs.readFileSync(path.join(ROOT, "app/page.tsx"), "utf8");
  const homeClientSrc = fs.readFileSync(path.join(ROOT, "components/pages/HomeClient.tsx"), "utf8");
  assert.match(layoutSrc, /GOOGLE_SITE_VERIFICATION/);
  assert.match(layoutSrc, /BING_SITE_VERIFICATION/);
  assert.match(layoutSrc, /msvalidate\.01/);
  assert.match(layoutSrc, /apple:\s*"\/apple-icon"/);
  assert.doesNotMatch(homePageSrc, /^"use client";/m);
  assert.doesNotMatch(homePageSrc, /cookies\(/);
  assert.match(homePageSrc, /buildHomeJsonLd/);
  assert.match(homeClientSrc, /if \(!authReady && \(initialSessionHint \|\| clientSessionHint\)\)/);
  assert.match(homeClientSrc, /AEO_ANSWER_BLOCKS/);
  assert.match(homeClientSrc, /LANDING_FAQS/);
  assert.match(homeClientSrc, /OFFICIAL_SOCIAL_PROFILES/);
  assert.match(homeClientSrc, /LandingQuickFinder/);
  const cssSrc = fs.readFileSync(path.join(ROOT, "app/globals.css"), "utf8");
  assert.match(cssSrc, /\.landing-page \.landing-footer \.footer-social-link[\s\S]*color:\s*#14142b/);
  assert.match(cssSrc, /\[data-theme="dark"\] \.landing-page \.landing-footer \.footer-social-link/);

  // Ensure IndexNow key file & 115-URL submission helper match cleanly
  const indexNowKey = "1b78dd1c651042cc8c951bd5a5c84852";
  const indexNowFile = fs.readFileSync(path.join(ROOT, `public/${indexNowKey}.txt`), "utf8").trim();
  assert.equal(indexNowFile, indexNowKey);

  const { submitIndexNow } = await import(
    require("node:url").pathToFileURL(path.join(ROOT, "scripts/ping-indexnow.mjs")).href
  );
  let postedBody = null;
  const pingRes = await submitIndexNow({
    fetchImpl: async (_url, opts) => {
      postedBody = JSON.parse(opts.body);
      return new Response("", { status: 200 });
    },
  });
  assert.equal(pingRes.ok, true);
  assert.equal(pingRes.submittedCount, 245);
  assert.equal(postedBody.host, "leadglut.in");
  assert.equal(postedBody.keyLocation, `https://leadglut.in/${indexNowKey}.txt`);
  assert.equal(postedBody.urlList.length, 245);
  assert.ok(postedBody.urlList.includes("https://leadglut.in/"));
  assert.ok(postedBody.urlList.includes("https://leadglut.in/leads/dentists-in-mumbai"));
  assert.ok(postedBody.urlList.includes("https://leadglut.in/leads/salons-spas-in-surat"));
  assert.ok(postedBody.urlList.includes("https://leadglut.in/tools/whatsapp-link-generator"));
  assert.ok(postedBody.urlList.includes("https://leadglut.in/tools/cold-call-opener-generator"));
  assert.ok(postedBody.urlList.includes("https://leadglut.in/tools/agency-proposal-maker"));
});
