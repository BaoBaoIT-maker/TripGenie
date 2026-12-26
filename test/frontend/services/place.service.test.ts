import { describe, expect, it, vi, beforeEach } from "vitest";
import { mapBackendPlaceToPlace, placeService } from "@/services/place.service";
import { buildPlaceJsonLd, buildWebsiteJsonLd, serializeJsonLd } from "@/config/seo";
import { hasNearbyIntent } from "@/features/map/lib/search-intent";
import { apiClient } from "@/lib/api-client";

vi.mock("@/lib/api-client", () => ({
  apiClient: vi.fn(),
}));

describe("placeService.searchPlaces", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns backend mapped places when API call succeeds", async () => {
    vi.mocked(apiClient).mockResolvedValueOnce({
      items: [
        {
          id: "place-123",
          name: "Bà Nà Hills",
          slug: "ba-na-hills",
          latitude: 15.99,
          longitude: 107.98,
          category: { slug: "diem-tham-quan", name: "Điểm tham quan" },
          coverImage: "https://example.com/bana.jpg",
          rating: 4.8,
          reviewCount: 1500,
        },
      ],
      meta: { totalItems: 1, page: 1, limit: 10, totalPages: 1 },
    });

    const result = await placeService.searchPlaces({ limit: 10 });
    expect(result.places).toHaveLength(1);
    expect(result.places[0].name).toBe("Bà Nà Hills");
    expect(result.total).toBe(1);
  });

  it("returns empty places without falling back to mock when backend returns empty items", async () => {
    vi.mocked(apiClient).mockResolvedValueOnce({
      items: [],
      meta: { totalItems: 0, page: 1, limit: 9, totalPages: 0 },
    });

    const result = await placeService.searchPlaces({ limit: 9 });
    expect(result.places).toHaveLength(0);
    expect(result.total).toBe(0);
  });

  it("propagates backend error by default instead of fabricating mock places", async () => {
    vi.mocked(apiClient).mockRejectedValueOnce(new Error("Network Error"));

    await expect(placeService.searchPlaces({ limit: 8 })).rejects.toThrow("Network Error");
  });

  it("throws error without mock fallback when allowMockFallback is false", async () => {
    vi.mocked(apiClient).mockRejectedValueOnce(new Error("Database connection down"));

    await expect(
      placeService.searchPlaces({ limit: 7 })
    ).rejects.toThrow("Database connection down");
  });

  it("sends sortOrder=ASC when sortBy is name", async () => {
    vi.mocked(apiClient).mockResolvedValueOnce({
      items: [],
      meta: { totalItems: 0, page: 1, limit: 24, totalPages: 0 },
    });

    await placeService.searchPlaces({ sortBy: "name", limit: 24 });
    expect(apiClient).toHaveBeenCalledWith(
      expect.stringContaining("sortBy=NAME&sortOrder=ASC")
    );
  });

  it("maps openingHoursText cleanly, prefers priceRange.text, and preserves amenities & externalReviews", () => {
    const mapped = mapBackendPlaceToPlace({
      id: "place-999",
      name: "Quán Nướng Sài Gòn",
      address: "123 Lê Lợi",
      latitude: 10.77,
      longitude: 106.69,
      openingHours: { rawText: "Đang mở cửa · Đóng cửa vào 22:00·Xem thêm giờ" },
      priceRange: { text: "150.000đ - 300.000đ", currency: "VND" },
      sources: [
        { provider: "google_maps", externalUrl: "https://maps.google.com/?cid=999" },
      ],
      amenities: ["Thanh toán QR", "  "],
      externalReviews: [
        {
          authorName: "Lan",
          rating: 5,
          comment: "Đồ ăn ngon",
          relativeTime: "1 tháng trước",
          images: ["https://lh3.googleusercontent.com/p/test=w800-h600-k-no"],
          provider: "google_maps",
        },
      ],
    });

    expect(mapped.openingHoursText).toBe("Đang mở cửa · Đóng cửa vào 22:00");
    expect(mapped.priceRangeText).toBe("150.000đ - 300.000đ");
    expect(mapped.googleMapsUrl).toBe("https://maps.google.com/?cid=999");
    expect(mapped.amenities).toEqual(["Thanh toán QR"]);
    expect(mapped.externalReviews).toHaveLength(1);
  });
});

describe("SEO JSON-LD helpers", () => {
  it("builds FoodEstablishment JSON-LD with aggregateRating only when reviewCount > 0 and escapes XSS", () => {
    const place = mapBackendPlaceToPlace({
      id: "place-1",
      name: "Bánh Đa Cua </script><script>alert(1)</script>",
      address: "10 Nguyễn Huệ",
      city: "TP. Hồ Chí Minh",
      latitude: 10.77,
      longitude: 106.7,
      ratingAvg: 4.8,
      reviewCount: 412,
      category: { slug: "nha-hang", name: "Nhà hàng" },
    });

    const jsonLd = buildPlaceJsonLd(place);
    expect(jsonLd["@type"]).toBe("FoodEstablishment");
    expect(jsonLd.aggregateRating).toEqual({
      "@type": "AggregateRating",
      ratingValue: 4.8,
      reviewCount: 412,
      bestRating: 5,
    });

    const serialized = serializeJsonLd(jsonLd);
    expect(serialized).not.toContain("</script>");
    expect(serialized).toContain("\\u003c/script>");
  });

  it("omits aggregateRating when place has zero reviews", () => {
    const place = mapBackendPlaceToPlace({
      id: "place-2",
      name: "Công viên Gia Định",
      address: "Hoàng Minh Giám",
      latitude: 10.81,
      longitude: 106.67,
      ratingAvg: 0,
      reviewCount: 0,
      category: { slug: "thien-nhien", name: "Thiên nhiên" },
    });

    const jsonLd = buildPlaceJsonLd(place);
    expect(jsonLd["@type"]).toBe("TouristAttraction");
    expect(jsonLd.aggregateRating).toBeUndefined();
  });

  it("builds WebSite JSON-LD declaring TripGenie as the Google Search site name", () => {
    const schema = buildWebsiteJsonLd();
    expect(schema["@type"]).toBe("WebSite");
    expect(schema.name).toBe("TripGenie");
    expect(schema.alternateName).toContain("TripGenie Vietnam");
    expect(schema.url).toMatch(/^https?:\/\/.+\/$/);
  });
});

describe("hasNearbyIntent", () => {
  it("detects nearby intent in trailing clause after descriptive comma-separated clauses", () => {
    expect(
      hasNearbyIntent(
        "Tìm các quán cà phê có không gian yên tĩnh, phù hợp để làm việc, trong bán kính 5 km quanh vị trí hiện tại của tôi."
      )
    ).toBe(true);
  });

  it("respects First-Clause Wins when an earlier comma-separated clause specifies another area", () => {
    expect(hasNearbyIntent("quán cafe ở Đà Nẵng, quán ăn gần tôi")).toBe(false);
    expect(hasNearbyIntent("quán ăn gần tôi, quán cafe ở Đà Nẵng")).toBe(true);
  });
});
