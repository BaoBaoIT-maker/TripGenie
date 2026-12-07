import { describe, expect, it } from "vitest";
import { hasNearbyIntent, snapToRadiusKm } from "@/features/map/lib/search-intent";

describe("search-intent preflight (Method A: GPS trigger only)", () => {
  it("snaps numeric distances to valid system RadiusKm", () => {
    expect(snapToRadiusKm(0.8)).toBe(1);
    expect(snapToRadiusKm(2)).toBe(3);
    expect(snapToRadiusKm(6)).toBe(5);
    expect(snapToRadiusKm(12)).toBe(10);
    expect(snapToRadiusKm(25)).toBe(20);
  });

  it("detects Vietnamese and English nearby phrases", () => {
    expect(hasNearbyIntent("quán cafe quanh đây trong khoảng 20km")).toBe(true);
    expect(hasNearbyIntent("coffee shops near me within 5km")).toBe(true);
    expect(hasNearbyIntent("quanh đây")).toBe(true);
    expect(hasNearbyIntent("ăn vặt ở đây")).toBe(true);
  });

  it("applies First-Clause Wins when checking nearby GPS trigger", () => {
    expect(hasNearbyIntent("quán ăn gần tôi và quán ăn gần hội an")).toBe(true);
    expect(hasNearbyIntent("quán ăn gần hội an và quán ăn gần tôi")).toBe(false);
  });

  it("returns false for landmarks, areas, place names, and empty queries", () => {
    expect(hasNearbyIntent("quán ăn gần Chùa Cầu Hội An")).toBe(false);
    expect(hasNearbyIntent("Bà Nà Hills")).toBe(false);
    expect(hasNearbyIntent("quán cafe ở Đà Nẵng")).toBe(false);
    expect(hasNearbyIntent("")).toBe(false);
  });
});
