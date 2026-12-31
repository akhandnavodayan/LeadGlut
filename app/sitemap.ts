import type { MetadataRoute } from "next";
import { headers } from "next/headers";
import { listAllSitemapPaths } from "../lib/growth-catalog";
import { isStagingEnvironmentOrHost, resolveCanonicalOrigin } from "../lib/seo";

export const dynamic = "force-dynamic";

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const hdrs = await headers();
  const host = hdrs.get("host") || "";
  if (isStagingEnvironmentOrHost(host)) {
    return [];
  }
  const origin = resolveCanonicalOrigin();
  const lastModified = new Date("2026-12-31T00:00:00.000Z");
  return listAllSitemapPaths().map((entry) => ({
    url: entry.path === "/" ? `${origin}/` : `${origin}${entry.path}`,
    lastModified,
    changeFrequency: entry.changeFrequency,
    priority: entry.priority,
  }));
}
