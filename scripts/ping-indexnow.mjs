#!/usr/bin/env node
import { pathToFileURL } from "node:url";

export const INDEXNOW_KEY = "1b78dd1c651042cc8c951bd5a5c84852";
export const INDEXNOW_HOST = "leadglut.in";
export const INDEXNOW_DEFAULT_URLS = [
  "https://leadglut.in/",
  "https://leadglut.in/our-story",
  "https://leadglut.in/contact",
  "https://leadglut.in/privacy",
];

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
    body,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = await submitIndexNow();
  console.log(JSON.stringify(result, null, 2));
  if (!result.ok) process.exitCode = 1;
}
