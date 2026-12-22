import type { MetadataRoute } from "next";
import { SEO_CONFIG } from "@/config/seo";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: "*",
        allow: "/",
        disallow: [...SEO_CONFIG.DISALLOWED_PATHS],
      },
    ],
    sitemap: `${SEO_CONFIG.SITE_URL}/sitemap.xml`,
  };
}
