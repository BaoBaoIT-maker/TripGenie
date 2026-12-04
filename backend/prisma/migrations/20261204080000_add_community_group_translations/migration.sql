-- Multi-language JSONB translations for community_groups (matching travel_areas/categories shape)
-- Non-breaking: keeps existing name / subtitle columns as canonical default-locale values.

ALTER TABLE "community_groups"
  ADD COLUMN IF NOT EXISTS "translations" JSONB,
  ADD COLUMN IF NOT EXISTS "subtitle_translations" JSONB;

-- Backfill canonical vi/en translations for the 5 seeded community topic groups
UPDATE "community_groups" AS cg
SET
  "translations" = jsonb_strip_nulls(
    COALESCE(cg."translations", '{}'::jsonb) ||
    jsonb_build_object(
      'vi', COALESCE(cg."translations"->>'vi', v.name_vi),
      'en', COALESCE(cg."translations"->>'en', v.name_en)
    )
  ),
  "subtitle_translations" = jsonb_strip_nulls(
    COALESCE(cg."subtitle_translations", '{}'::jsonb) ||
    jsonb_build_object(
      'vi', COALESCE(cg."subtitle_translations"->>'vi', v.subtitle_vi),
      'en', COALESCE(cg."subtitle_translations"->>'en', v.subtitle_en)
    )
  )
FROM (
  VALUES
    ('cong-dong-chung', 'Cộng đồng chung TripGenie', 'TripGenie General Community', 'Sảnh chung • Mọi hành trình & chia sẻ', 'Main Hall • All trips & stories'),
    ('san-may-nui-rung', 'Săn Mây & Núi Rừng', 'Cloud Hunting & Highlands', 'Đà Lạt, Sa Pa, Tà Xùa, Hà Giang', 'Da Lat, Sa Pa, Ta Xua, Ha Giang'),
    ('food-tour-dia-phuong', 'Food Tour Địa Phương', 'Local Food Tours', 'Hải Phòng, Huế, Hội An, Sài Gòn', 'Hai Phong, Hue, Hoi An, Saigon'),
    ('bien-dao-resort', 'Biển Đảo & Resort', 'Islands & Resorts', 'Phú Quốc, Nha Trang, Đà Nẵng, Quy Nhơn', 'Phu Quoc, Nha Trang, Da Nang, Quy Nhon'),
    ('cam-trai-chua-lanh', 'Cắm Trại & Chữa Lành', 'Camping & Wellness', 'Hồ Trị An, Măng Đen, Bảo Lộc', 'Tri An Lake, Mang Den, Bao Loc')
) AS v(slug, name_vi, name_en, subtitle_vi, subtitle_en)
WHERE cg."slug" = v.slug;

-- Backfill default-locale value for any custom groups created by admins
UPDATE "community_groups"
SET "translations" = jsonb_strip_nulls(
  COALESCE("translations", '{}'::jsonb) ||
  jsonb_build_object('vi', COALESCE("translations"->>'vi', "name"))
)
WHERE "translations" IS NULL OR NOT ("translations" ? 'vi');

UPDATE "community_groups"
SET "subtitle_translations" = jsonb_strip_nulls(
  COALESCE("subtitle_translations", '{}'::jsonb) ||
  jsonb_build_object('vi', COALESCE("subtitle_translations"->>'vi', "subtitle"))
)
WHERE "subtitle" IS NOT NULL
  AND BTRIM("subtitle") <> ''
  AND ("subtitle_translations" IS NULL OR NOT ("subtitle_translations" ? 'vi'));
