import type { AppLocale } from '../../common/i18n/locale.util';

export type DistanceUnitKind = 'km' | 'm' | 'mile';

export const PLACE_SEARCH_CONFIG = {
  GAZETTEER_TTL_MS: 10 * 60 * 1000,
  MIN_GAZETTEER_LATIN_TOKEN_LEN: 3,
  MIN_KEYWORD_TOKEN_LEN: 2,
  MIN_RADIUS_METERS: 500,
  DEFAULT_LANDMARK_RADIUS_METERS: 3000,
  DEFAULT_SEARCH_RADIUS_METERS: 5000,
  MAX_RADIUS_METERS: 50000,
  MIN_BARE_METER_DISTANCE: 100,
  MAX_ALTERNATIVE_INTENTS: 3,
  MAX_AREA_HIERARCHY_HOPS: 4,
  MAX_COMMA_LOCATION_WORDS: 4,
  METERS_PER_KM: 1000,
  METERS_PER_MILE: 1609.34,
  EMBEDDING_CACHE_MAX_SIZE: 200,
  EMBEDDING_TIMEOUT_MS: 5000,
  NOMINATIM_CACHE_TTL_MS: 10 * 60 * 1000,
  NOMINATIM_CACHE_MAX_ENTRIES: 500,
  DEFAULT_SEMANTIC_LIMIT: 10,
  SEMANTIC_DEFAULT_MIN_SIMILARITY: 0.3,
  SEMANTIC_FALLBACK_MIN_SIMILARITY: 0.25,
  OPEN_NOW_SCAN_LIMIT: 500,
  OPEN_NOW_SEMANTIC_MULTIPLIER: 5,
  OPEN_NOW_SEMANTIC_MIN_SCAN: 100,
  LANDMARK_PRIORITY_CATEGORY_SLUGS: [
    'thien-nhien',
    'diem-tham-quan',
    'di-tich-lich-su',
    'cho-sieu-thi',
    'vui-choi',
  ] as readonly string[],
  MAX_KEYWORD_TOKENS: 5,
} as const;

export const PLACE_ENRICHMENT_CONFIG = {
  TARGET_LOCALES: ['en'] as readonly AppLocale[],
  LOCALE_LABELS: {
    vi: 'Vietnamese',
    en: 'English',
  } as Readonly<Record<AppLocale, string>>,
  DEFAULT_BATCH_SIZE: 20,
  BATCH_CONCURRENCY: 4,
  EMBEDDING_CONCURRENCY: 5,
  EMBEDDING_CHUNK_SIZE: 100,
  EMBEDDING_BATCH_SIZE: 50,
  EMBEDDING_BATCH_DELAY_MS: 600,
  MAX_HTTP_LIMIT: 200,
  DEFAULT_HTTP_LIMIT: 40,
  MAX_SAMPLE_ITEMS: 25,
  REQUEST_TIMEOUT_MS: 45_000,
  BATCH_DELAY_MS: 500,
  MAX_RETRIES: 3,
  RETRY_BASE_DELAY_MS: 1_500,
  GEMINI_BASE_URL: 'https://generativelanguage.googleapis.com/v1beta',
  DEFAULT_GEMINI_MODEL: 'gemini-2.5-flash',
  GEMINI_TEMPERATURE: 0.2,
  TAG_ENRICHMENT_MIN_EXISTING_TAGS: 2,
  TAG_ENRICHMENT_MIN_TAGS_PER_PLACE: 3,
  TAG_ENRICHMENT_MAX_TAGS_PER_PLACE: 8,
  TAG_ENRICHMENT_MAX_TAG_LEN: 40,
  TAG_ENRICHMENT_MAX_REVIEWS_PER_PLACE: 5,
  TAG_ENRICHMENT_MAX_REVIEW_CHARS: 200,
} as const;

export interface LocaleSearchGrammar {
  readonly wordOrder: 'prepositional';
  readonly nearbyPhrases: readonly string[];
  readonly conjunctions: readonly string[];
  readonly landmarkConnectors: readonly string[];
  readonly areaConnectors: readonly string[];
  readonly stopWords: readonly string[];
  readonly categoryGenericNouns: readonly string[];
  readonly distancePrefixes: readonly string[];
  readonly distanceUnits: Readonly<Record<string, DistanceUnitKind>>;
  readonly bareDistanceUnits: readonly string[];
  readonly areaPrefixes: readonly string[];
  readonly areaSuffixes: readonly string[];
}

// ponytail: declarative SVO/prepositional grammar per AppLocale (normalized lowercase, ASCII-folded).
// Upgrade path: add wordOrder: 'postpositional' + dedicated SOV strategy/tokenizer when officially supporting CJK free-text search.
export const LOCALE_SEARCH_GRAMMAR: Record<AppLocale, LocaleSearchGrammar> = {
  vi: {
    wordOrder: 'prepositional',
    nearbyPhrases: [
      'xung quanh vi tri hien tai cua toi',
      'quanh vi tri hien tai cua toi',
      'gan vi tri hien tai cua toi',
      'xung quanh vi tri hien tai',
      'quanh vi tri hien tai',
      'gan vi tri hien tai',
      'vi tri hien tai cua toi',
      'vi tri hien tai',
      'quanh vi tri cua toi',
      'gan vi tri cua toi',
      'vi tri cua toi',
      'xung quanh day',
      'quanh day',
      'gan toi',
      'gan day',
      'quanh minh',
      'o day',
    ],
    conjunctions: ['cung voi', 'hoac', 'hay', 'va'],
    landmarkConnectors: ['ke ben', 'gan', 'quanh', 'sat', 'canh'],
    areaConnectors: ['tai', 'o'],
    stopWords: [
      'tai day',
      'cung voi',
      'va',
      'hoac',
      'hay',
      'voi',
      'cung',
      'tai',
      'o',
      'gan',
      'quanh',
    ],
    categoryGenericNouns: ['quan', 'tiem', 'noi'],
    distancePrefixes: [
      'trong khoang',
      'trong vong',
      'trong ban kinh',
      'ban kinh',
      'cach day',
      'cach',
      'khoang',
      'duoi',
      'trong',
    ],
    distanceUnits: { km: 'km', cay: 'km', m: 'm' },
    bareDistanceUnits: ['km', 'm'],
    areaPrefixes: [
      'thành phố',
      'tp.',
      'tp',
      'tỉnh',
      'quận',
      'huyện',
      'thị xã',
      'thị trấn',
    ],
    areaSuffixes: [],
  },
  en: {
    wordOrder: 'prepositional',
    nearbyPhrases: [
      'around my current location',
      'near my current location',
      'my current location',
      'current location',
      'around here',
      'around me',
      'close by',
      'near me',
      'nearby',
    ],
    conjunctions: ['and', 'or'],
    landmarkConnectors: ['close to', 'next to', 'near', 'around', 'by'],
    areaConnectors: ['in', 'at'],
    // Omit English articles ('a', 'an', 'the') so ASCII-folded Vietnamese words like 'ăn' ('an') are never stripped.
    stopWords: ['and', 'or', 'with', 'in', 'at', 'near'],
    categoryGenericNouns: ['places', 'place', 'spots', 'spot', 'shops', 'shop'],
    distancePrefixes: [
      'within a radius of',
      'radius of',
      'radius',
      'within',
      'around',
      'under',
      'less than',
    ],
    distanceUnits: { km: 'km', m: 'm', miles: 'mile', mile: 'mile' },
    bareDistanceUnits: ['km', 'm', 'miles', 'mile'],
    areaPrefixes: ['city of', 'province of'],
    areaSuffixes: ['city', 'province'],
  },
};

export interface CategoryAliasRule {
  readonly slugs: readonly string[];
  readonly aliasesByLocale: Readonly<Record<AppLocale, readonly string[]>>;
}

export const CATEGORY_EXTRA_ALIASES: readonly CategoryAliasRule[] = [
  {
    slugs: ['khach-san'],
    aliasesByLocale: {
      vi: ['khách sạn', 'nhà nghỉ'],
      en: [
        'hotels',
        'hotel',
        'resorts',
        'resort',
        'motels',
        'motel',
        'villas',
        'villa',
      ],
    },
  },
  {
    slugs: ['homestay'],
    aliasesByLocale: {
      vi: ['homestay'],
      en: ['homestays', 'homestay'],
    },
  },
  {
    slugs: ['ca-phe'],
    aliasesByLocale: {
      vi: ['quán cà phê', 'quán cafe', 'tiệm cà phê', 'cà phê', 'cafe'],
      en: ['coffee shops', 'coffee shop', 'coffees', 'coffee'],
    },
  },
  {
    slugs: ['ca-phe', 'an-vat-via-he'],
    aliasesByLocale: {
      vi: ['quán trà sữa', 'tiệm trà sữa', 'trà sữa'],
      en: ['bubble tea', 'milk tea', 'boba'],
    },
  },
  {
    slugs: ['nha-hang'],
    aliasesByLocale: {
      vi: ['nhà hàng', 'quán ăn', 'quán cơm', 'tiệm ăn'],
      en: ['restaurants', 'restaurant'],
    },
  },
  {
    slugs: ['an-vat-via-he'],
    aliasesByLocale: {
      vi: ['ăn vặt', 'vỉa hè', 'đồ ăn nhanh'],
      en: ['fast food', 'fastfood', 'street food'],
    },
  },
  {
    slugs: ['bar-pub'],
    aliasesByLocale: {
      vi: ['quán bar', 'quán nhậu', 'hộp đêm'],
      en: [
        'bar/pub',
        'bars',
        'bar',
        'pubs',
        'pub',
        'lounges',
        'lounge',
        'clubs',
        'club',
      ],
    },
  },
  {
    slugs: ['di-tich-lich-su'],
    aliasesByLocale: {
      vi: ['di tích lịch sử', 'di tích'],
      en: [],
    },
  },
  {
    slugs: ['diem-tham-quan'],
    aliasesByLocale: {
      vi: ['điểm tham quan', 'bảo tàng', 'nhà thờ', 'chùa'],
      en: [
        'attractions',
        'attraction',
        'museums',
        'museum',
        'temples',
        'temple',
        'pagodas',
        'pagoda',
      ],
    },
  },
  {
    slugs: ['thien-nhien'],
    aliasesByLocale: {
      vi: ['bãi biển', 'bờ biển', 'công viên', 'bán đảo', 'núi', 'thác', 'đèo'],
      en: ['beaches', 'beach', 'parks', 'park', 'mountains', 'mountain'],
    },
  },
  {
    slugs: ['cho-sieu-thi'],
    aliasesByLocale: {
      vi: ['trung tâm thương mại', 'siêu thị', 'chợ'],
      en: ['supermarkets', 'supermarket', 'markets', 'market', 'malls', 'mall'],
    },
  },
  {
    slugs: ['spa'],
    aliasesByLocale: {
      vi: ['xông hơi'],
      en: ['spas', 'spa', 'massage'],
    },
  },
  {
    slugs: ['vui-choi'],
    aliasesByLocale: {
      vi: ['khu vui chơi', 'công viên nước'],
      en: ['theme parks', 'theme park', 'water parks', 'water park'],
    },
  },
];

export const PLACE_PHOTO_CONTRIBUTION_CONFIG = {
  CLOUDINARY_FOLDER: 'tripgenie/places/contributions',
  SOURCE_TAG: 'user_contribution',
  MAX_FILE_SIZE_BYTES: 10 * 1024 * 1024, // 10MB
  MAX_CAPTION_LENGTH: 200,
  ALLOWED_IMAGE_MIME_TYPES: [
    'image/jpeg',
    'image/jpg',
    'image/png',
    'image/webp',
  ] as const,
  MESSAGES: {
    SUCCESS:
      'Đã gửi ảnh đóng góp thành công! Ảnh sẽ hiển thị sau khi Quản trị viên phê duyệt.',
    FILE_REQUIRED: 'Vui lòng chọn 1 tệp hình ảnh để đóng góp.',
    VIDEO_REJECTED:
      'Không hỗ trợ tải lên video. Vui lòng chỉ chọn hình ảnh (JPG, PNG, WebP).',
    INVALID_MIME:
      'Định dạng tệp không hợp lệ. Chỉ chấp nhận hình ảnh JPG, PNG hoặc WebP.',
    FILE_TOO_LARGE: 'Kích thước ảnh vượt quá giới hạn tối đa 10MB.',
    PLACE_NOT_FOUND: 'Không tìm thấy địa điểm du lịch hoặc địa điểm đã bị ẩn.',
    STORAGE_UNAVAILABLE: 'Dịch vụ lưu trữ ảnh hiện chưa sẵn sàng.',
  },
} as const;

export const PLACE_REVIEW_CONFIG = {
  MIN_RATING: 1,
  MAX_RATING: 5,
  MAX_COMMENT_LENGTH: 1500,
  MAX_IMAGES: 4,
  DEFAULT_LIMIT: 10,
  MAX_LIMIT: 50,
} as const;

export const PLACE_REVIEW_VALIDATION_MESSAGES = {
  INVALID_RATING: `Số sao đánh giá phải là số nguyên từ ${PLACE_REVIEW_CONFIG.MIN_RATING} đến ${PLACE_REVIEW_CONFIG.MAX_RATING}`,
  COMMENT_TOO_LONG: `Nhận xét không được vượt quá ${PLACE_REVIEW_CONFIG.MAX_COMMENT_LENGTH} ký tự`,
  TOO_MANY_IMAGES: `Chỉ được đính kèm tối đa ${PLACE_REVIEW_CONFIG.MAX_IMAGES} hình ảnh`,
} as const;

export const PLACE_REVIEW_ERROR_CODES = {
  PLACE_NOT_FOUND: 'PLACE_NOT_FOUND',
  REVIEW_NOT_FOUND: 'PLACE_REVIEW_NOT_FOUND',
  ALREADY_REVIEWED: 'PLACE_REVIEW_ALREADY_EXISTS',
  FORBIDDEN_REVIEW_ACTION: 'PLACE_REVIEW_FORBIDDEN',
  INVALID_IMAGE_URL: 'PLACE_REVIEW_INVALID_IMAGE',
} as const;

export const PLACE_REVIEW_ERRORS = {
  PLACE_NOT_FOUND: {
    code: PLACE_REVIEW_ERROR_CODES.PLACE_NOT_FOUND,
    message: 'Không tìm thấy địa điểm du lịch hoặc địa điểm đã bị ẩn.',
  },
  REVIEW_NOT_FOUND: {
    code: PLACE_REVIEW_ERROR_CODES.REVIEW_NOT_FOUND,
    message: 'Không tìm thấy đánh giá yêu cầu.',
  },
  ALREADY_REVIEWED: {
    code: PLACE_REVIEW_ERROR_CODES.ALREADY_REVIEWED,
    message:
      'Bạn đã đánh giá địa điểm này rồi. Hãy chỉnh sửa đánh giá hiện tại.',
  },
  FORBIDDEN_REVIEW_ACTION: {
    code: PLACE_REVIEW_ERROR_CODES.FORBIDDEN_REVIEW_ACTION,
    message: 'Bạn không có quyền thao tác trên đánh giá này.',
  },
  INVALID_IMAGE_URL: {
    code: PLACE_REVIEW_ERROR_CODES.INVALID_IMAGE_URL,
    message: 'Đường dẫn hình ảnh đính kèm không hợp lệ.',
  },
} as const;

export const PLACE_EXTERNAL_CONTENT_CONFIG = {
  MAX_EXTERNAL_REVIEWS: 3,
  MAX_IMAGES_PER_EXTERNAL_REVIEW: 3,
  MAX_AMENITIES: 12,
  MAX_COMMENT_LENGTH: 1500,
  MAX_AUTHOR_NAME_LENGTH: 120,
  MAX_RELATIVE_TIME_LENGTH: 60,
  MAX_AMENITY_LENGTH: 80,
  MIN_RATING: 1,
  MAX_RATING: 5,
  ALLOWED_IMAGE_HOST_SUFFIX: '.googleusercontent.com',
  GOOGLE_MAPS_PROVIDER: 'google_maps',
} as const;
