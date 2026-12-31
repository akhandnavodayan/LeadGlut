import type { MetadataRoute } from "next";
import { headers } from "next/headers";
import { isStagingEnvironmentOrHost, resolveCanonicalOrigin } from "../lib/seo";

export const dynamic = "force-dynamic";

const PUBLIC_SITEMAP_ROUTES: Array<{
  path: string;
  changeFrequency: NonNullable<MetadataRoute.Sitemap[number]["changeFrequency"]>;
  priority: number;
}> = [
  { path: "/", changeFrequency: "weekly", priority: 1.0 },
  { path: "/our-story", changeFrequency: "monthly", priority: 0.8 },
  { path: "/contact", changeFrequency: "monthly", priority: 0.7 },
  { path: "/privacy", changeFrequency: "yearly", priority: 0.5 },
];

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const hdrs = await headers();
  const host = hdrs.get("host") || "";

  if (isStagingEnvironmentOrHost(host)) {
    return [];
  }

  const origin = resolveCanonicalOrigin();
  const lastModified = new Date("2026-12-31T00:00:00.000Z");

  return PUBLIC_SITEMAP_ROUTES.map((entry) => ({
    url: entry.path === "/" ? `${origin}/` : `${origin}${entry.path}`,
    lastModified,
    changeFrequency: entry.changeFrequency,
    priority: entry.priority,
  }));
}
