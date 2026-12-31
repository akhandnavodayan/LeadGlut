import type { MetadataRoute } from "next";
import { headers } from "next/headers";
import {
  AI_GEO_CRAWLER_USER_AGENTS,
  PRIVATE_DISALLOW_PATHS,
  isStagingEnvironmentOrHost,
  resolveCanonicalOrigin,
} from "../lib/seo";

export const dynamic = "force-dynamic";

export default async function robots(): Promise<MetadataRoute.Robots> {
  const hdrs = await headers();
  const host = hdrs.get("host") || "";

  if (isStagingEnvironmentOrHost(host)) {
    return {
      rules: [
        {
          userAgent: "*",
          disallow: "/",
        },
      ],
    };
  }

  const origin = resolveCanonicalOrigin();

  return {
    rules: [
      {
        userAgent: "*",
        allow: "/",
        disallow: PRIVATE_DISALLOW_PATHS,
      },
      ...AI_GEO_CRAWLER_USER_AGENTS.map((userAgent) => ({
        userAgent,
        allow: "/",
        disallow: PRIVATE_DISALLOW_PATHS,
      })),
    ],
    sitemap: `${origin}/sitemap.xml`,
    host: origin,
  };
}
