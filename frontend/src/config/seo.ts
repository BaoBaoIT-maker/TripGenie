import type { Place } from "@/types/place";

export const SEO_CONFIG = {
  SITE_URL: (
    process.env.NEXT_PUBLIC_APP_URL || "https://tripgenie-vn.vercel.app"
  ).replace(/\/+$/, ""),
  SITE_NAME: "TripGenie",
  SITE_ALTERNATE_NAMES: ["TripGenie Vietnam", "TripGenie VN"] as const,
  DEFAULT_OG_IMAGE: "/images/curated/da-nang.jpg",
  GOOGLE_SITE_VERIFICATION:
    process.env.NEXT_PUBLIC_GOOGLE_SITE_VERIFICATION ||
    "uycMDs0b1MCXCCn8eEuQRKMypnbsmjceHX3F3QsPGk4",
  DISALLOWED_PATHS: [
    "/admin/",
    "/api/",
    "/planner/",
    "/profile/",
    "/notifications/",
    "/collections/",
    "/trip-invitations/",
    "/auth/",
    "/login",
    "/register",
    "/forgot-password",
    "/reset-password",
    "/verify-email",
    "/verify-otp",
  ] as const,
  SITEMAP_PLACES_LIMIT: 100,
  SITEMAP_REVALIDATE_SECONDS: 86_400,
  SITEMAP_FETCH_TIMEOUT_MS: 3_000,
} as const;

const SCHEMA_BEST_RATING = 5;
const SCHEMA_DESCRIPTION_MAX_LEN = 160;

function resolveSchemaPlaceType(category: Place["category"]): string {
  switch (category) {
    case "restaurant":
    case "cafe":
      return "FoodEstablishment";
    case "relaxation":
      return "LodgingBusiness";
    default:
      return "TouristAttraction";
  }
}

export function buildPlaceJsonLd(place: Place): Record<string, unknown> {
  const images =
    place.images && place.images.length > 0
      ? place.images
      : place.coverImage
        ? [place.coverImage]
        : [];

  const description =
    place.tagline ||
    (place.description
      ? place.description.slice(0, SCHEMA_DESCRIPTION_MAX_LEN)
      : undefined);

  const schema: Record<string, unknown> = {
    "@context": "https://schema.org",
    "@type": resolveSchemaPlaceType(place.category),
    name: place.name,
    url: `${SEO_CONFIG.SITE_URL}/places/${place.id}`,
    address: {
      "@type": "PostalAddress",
      streetAddress: place.address,
      addressLocality: place.city,
      addressCountry: "VN",
    },
  };

  if (description) schema.description = description;
  if (images.length > 0) schema.image = images;

  if (Number.isFinite(place.latitude) && Number.isFinite(place.longitude)) {
    schema.geo = {
      "@type": "GeoCoordinates",
      latitude: place.latitude,
      longitude: place.longitude,
    };
  }

  if (place.phone) schema.telephone = place.phone;
  if (place.priceRangeText) schema.priceRange = place.priceRangeText;
  if (place.openingHoursText) schema.openingHours = place.openingHoursText;

  if (place.rating > 0 && place.reviewCount > 0) {
    schema.aggregateRating = {
      "@type": "AggregateRating",
      ratingValue: Number(place.rating.toFixed(1)),
      reviewCount: place.reviewCount,
      bestRating: SCHEMA_BEST_RATING,
    };
  }

  return schema;
}

export function buildWebsiteJsonLd(): Record<string, unknown> {
  return {
    "@context": "https://schema.org",
    "@type": "WebSite",
    name: SEO_CONFIG.SITE_NAME,
    alternateName: [...SEO_CONFIG.SITE_ALTERNATE_NAMES],
    url: `${SEO_CONFIG.SITE_URL}/`,
  };
}

export function serializeJsonLd(data: unknown): string {
  return JSON.stringify(data).replace(/</g, "\\u003c");
}
