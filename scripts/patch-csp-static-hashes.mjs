import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export function collectNextBootstrapHashes(html) {
  const hashes = new Set();
  const scriptPattern = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  const bootstrapPattern = /^(?:\(\s*self\.__next_f\s*=\s*self\.__next_f\s*\|\|\s*\[\]\s*\)\.push|self\.__next_f\.push)\(/;

  for (const match of String(html).matchAll(scriptPattern)) {
    const [, attributes, body] = match;
    if (/\bsrc\s*=/.test(attributes) || !bootstrapPattern.test(body.trim())) continue;
    const digest = createHash("sha256").update(body, "utf8").digest("base64");
    hashes.add(`'sha256-${digest}'`);
  }

  return [...hashes];
}

export function addHashesToReportOnlyCsp(manifest, hashes) {
  const catchAll = manifest.headers?.find((route) => route.source === "/:path*");
  const policy = catchAll?.headers?.find(
    (header) => header.key.toLowerCase() === "content-security-policy-report-only",
  );
  if (!policy) return 0;

  const directives = policy.value.split(";").map((directive) => directive.trim());
  const scriptIndex = directives.findIndex((directive) => directive.startsWith("script-src "));
  if (scriptIndex < 0) throw new Error("Report-only CSP is missing its script-src directive.");

  const scriptDirective = directives[scriptIndex];
  const additions = hashes.filter((hash) => !scriptDirective.includes(hash));
  directives[scriptIndex] = [scriptDirective, ...additions].join(" ");
  policy.value = directives.join("; ");
  return additions.length;
}

function patchBuildOutput() {
  const root = process.cwd();
  const distDir = process.env.NEXT_BUILD_DIST_DIR?.trim() || ".next";
  const distPath = path.resolve(root, distDir);
  if (!distPath.startsWith(`${root}${path.sep}`)) {
    throw new Error("Next build output directory must remain inside the project.");
  }

  const htmlPath = path.join(distPath, "server", "app", "index.html");
  const manifestPath = path.join(distPath, "routes-manifest.json");
  const html = fs.readFileSync(htmlPath, "utf8");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  const hashes = collectNextBootstrapHashes(html);
  if (hashes.length === 0) {
    throw new Error("No static Next.js bootstrap scripts were found in the homepage build output.");
  }

  const added = addHashesToReportOnlyCsp(manifest, hashes);
  if (added > 0) {
    fs.writeFileSync(manifestPath, JSON.stringify(manifest));
  }
  console.log(`[CSP] Added ${added} exact Next.js homepage bootstrap hashes to the report-only policy.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  patchBuildOutput();
}
