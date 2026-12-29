import type { MetadataRoute } from "next";
import { headers } from "next/headers";

export const dynamic = "force-dynamic";

function isStagingTarget(host: string) {
  if (process.env.IS_STAGING === "1" || process.env.MONGODB_DB === "leadglut_staging") {
    return true;
  }
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || process.env.APP_BASE_URL || "";
  return /^staging\./i.test(host) || /staging\./i.test(siteUrl);
}

export default async function robots(): Promise<MetadataRoute.Robots> {
  const hdrs = await headers();
  const host = hdrs.get("host") || "";

  if (isStagingTarget(host)) {
    return {
      rules: [
        {
          userAgent: "*",
          disallow: "/",
        },
      ],
    };
  }

  return {
    rules: [
      {
        userAgent: "*",
        allow: "/",
        disallow: ["/admin", "/api/"],
      },
    ],
  };
}
