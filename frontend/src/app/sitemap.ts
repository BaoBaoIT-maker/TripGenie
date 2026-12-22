import type { MetadataRoute } from "next";
import { SEO_CONFIG } from "@/config/seo";
import { API_BASE_URL } from "@/lib/api-client";

export const revalidate = 86400;

interface SitemapPlaceItem {
  id?: unknown;
  updatedAt?: unknown;
}

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const now = new Date();

  const staticRoutes: MetadataRoute.Sitemap = [
    {
      url: SEO_CONFIG.SITE_URL,
      lastModified: now,
      changeFrequency: "daily",
      priority: 1.0,
    },
    {
      url: `${SEO_CONFIG.SITE_URL}/explore`,
      lastModified: now,
      changeFrequency: "daily",
      priority: 0.9,
    },
    {
      url: `${SEO_CONFIG.SITE_URL}/community`,
      lastModified: now,
      changeFrequency: "daily",
      priority: 0.8,
    },
  ];

  // ponytail: single-request sitemap capped at 100 top places (matches SearchPlacesDto @Max(100)) with 3s timeout so backend cold-starts never break builds.
  // Upgrade path: switch to Next.js generateSitemaps() + dedicated cursor endpoint when indexing > 100 places cleanly.
  try {
    const res = await fetch(
      `${API_BASE_URL}/places/search?sortBy=POPULARITY&limit=${SEO_CONFIG.SITEMAP_PLACES_LIMIT}`,
      {
        signal: AbortSignal.timeout(SEO_CONFIG.SITEMAP_FETCH_TIMEOUT_MS),
        next: { revalidate: SEO_CONFIG.SITEMAP_REVALIDATE_SECONDS },
      },
    );

    if (!res.ok) return staticRoutes;

    const json = (await res.json()) as {
      data?: { items?: SitemapPlaceItem[] };
      items?: SitemapPlaceItem[];
    };
    const items = Array.isArray(json.data?.items)
      ? json.data.items
      : Array.isArray(json.items)
        ? json.items
        : [];

    const placeRoutes: MetadataRoute.Sitemap = [];
    for (const item of items) {
      if (typeof item.id !== "string" || !item.id.trim()) continue;
      placeRoutes.push({
        url: `${SEO_CONFIG.SITE_URL}/places/${item.id}`,
        lastModified:
          typeof item.updatedAt === "string" ? new Date(item.updatedAt) : now,
        changeFrequency: "weekly",
        priority: 0.7,
      });
    }

    return [...staticRoutes, ...placeRoutes];
  } catch {
    return staticRoutes;
  }
}
