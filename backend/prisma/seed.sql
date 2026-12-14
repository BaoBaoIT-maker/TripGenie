-- =============================================================================
-- TRIPGENIE — BASE SEED DATA (Categories & Root Country)
-- Administrative provinces, real GeoJSON boundaries, bboxes, districts, and
-- tourist zones are seeded in seed_geojson.js (via `npm run seed`).
-- =============================================================================

-- 1. CATEGORIES DU LỊCH CHUẨN (12 danh mục)
INSERT INTO categories (name, translations, slug, icon_url, sort_order) VALUES
  ('Điểm tham quan',        '{"vi": "Điểm tham quan",        "en": "Attraction"}'::jsonb,        'diem-tham-quan', 'landmark',      1),
  ('Di tích lịch sử',       '{"vi": "Di tích lịch sử",       "en": "Historical"}'::jsonb,        'di-tich-lich-su','monument',      2),
  ('Thiên nhiên & Biển',    '{"vi": "Thiên nhiên & Biển",    "en": "Nature & Beach"}'::jsonb,    'thien-nhien',    'mountain-sun',  3),
  ('Nhà hàng ẩm thực',      '{"vi": "Nhà hàng ẩm thực",      "en": "Restaurant"}'::jsonb,        'nha-hang',       'utensils',      4),
  ('Cà phê & Tráng miệng',  '{"vi": "Cà phê & Tráng miệng",  "en": "Cafe & Dessert"}'::jsonb,    'ca-phe',         'coffee',        5),
  ('Ẩm thực đường phố',     '{"vi": "Ẩm thực đường phố",     "en": "Street Food"}'::jsonb,       'an-vat-via-he',  'bowl-food',     6),
  ('Vui chơi giải trí',     '{"vi": "Vui chơi giải trí",     "en": "Entertainment"}'::jsonb,     'vui-choi',       'ticket',        7),
  ('Chợ & Mua sắm',         '{"vi": "Chợ & Mua sắm",         "en": "Shopping & Market"}'::jsonb, 'cho-sieu-thi',   'bag-shopping',  8),
  ('Khách sạn & Resort',    '{"vi": "Khách sạn & Resort",    "en": "Hotel & Resort"}'::jsonb,    'khach-san',      'hotel',         9),
  ('Homestay nghỉ dưỡng',   '{"vi": "Homestay nghỉ dưỡng",   "en": "Homestay"}'::jsonb,          'homestay',       'house',         10),
  ('Bar & Cuộc sống đêm',   '{"vi": "Bar & Cuộc sống đêm",   "en": "Bar & Nightlife"}'::jsonb,   'bar-pub',        'martini-glass', 11),
  ('Spa & Chăm sóc sức khỏe','{"vi": "Spa & Chăm sóc sức khỏe","en": "Spa & Wellness"}'::jsonb,    'spa',            'spa',           12)
ON CONFLICT (slug) DO UPDATE SET
  name = EXCLUDED.name,
  translations = COALESCE(categories.translations, '{}'::jsonb) || EXCLUDED.translations,
  icon_url = EXCLUDED.icon_url,
  sort_order = EXCLUDED.sort_order;

-- 2. QUỐC GIA VIỆT NAM (ROOT COUNTRY)
INSERT INTO travel_areas (name, translations, slug, type, code, parent_id, bbox_min_lat, bbox_max_lat, bbox_min_lng, bbox_max_lng)
VALUES ('Việt Nam', '{"vi": "Việt Nam", "en": "Vietnam"}'::jsonb, 'viet-nam', 'COUNTRY', 'VN', NULL, 8.18, 23.39, 102.14, 109.46)
ON CONFLICT (slug) DO UPDATE SET
  name = EXCLUDED.name,
  translations = COALESCE(travel_areas.translations, '{}'::jsonb) || EXCLUDED.translations,
  code = EXCLUDED.code,
  bbox_min_lat = EXCLUDED.bbox_min_lat,
  bbox_max_lat = EXCLUDED.bbox_max_lat,
  bbox_min_lng = EXCLUDED.bbox_min_lng,
  bbox_max_lng = EXCLUDED.bbox_max_lng;
