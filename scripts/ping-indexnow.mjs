#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const INDEXNOW_KEY = "1b78dd1c651042cc8c951bd5a5c84852";
export const INDEXNOW_HOST = "leadglut.in";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const slugManifest = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, "../lib/growth-slugs.json"), "utf8"),
);

function buildDefaultUrls() {
  const origin = `https://${INDEXNOW_HOST}`;
  const urls = [];
  for (const entry of slugManifest.corePaths || []) {
    urls.push(entry.path === "/" ? `${origin}/` : `${origin}${entry.path}`);
  }
  for (const slug of slugManifest.toolSlugs || []) {
    urls.push(`${origin}/tools/${slug}`);
  }
  for (const slug of slugManifest.solutionSlugs || []) {
    urls.push(`${origin}/solutions/${slug}`);
  }
  for (const industry of slugManifest.industrySlugs || []) {
    for (const city of slugManifest.citySlugs || []) {
      urls.push(`${origin}/leads/${industry}-in-${city}`);
    }
  }
  return urls;
}

export const INDEXNOW_DEFAULT_URLS = buildDefaultUrls();

export async function submitIndexNow({
  host = INDEXNOW_HOST,
  key = INDEXNOW_KEY,
  keyLocation = `https://${host}/${key}.txt`,
  urlList = INDEXNOW_DEFAULT_URLS,
  fetchImpl = fetch,
} = {}) {
  const res = await fetchImpl("https://api.indexnow.org/IndexNow", {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify({
      host,
      key,
      keyLocation,
      urlList,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  const body = await res.text().catch(() => "");
  return {
    ok: res.status === 200 || res.status === 202,
    status: res.status,
    submittedCount: urlList.length,
    body,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = await submitIndexNow();
  console.log(JSON.stringify(result, null, 2));
  if (!result.ok) process.exitCode = 1;
}
