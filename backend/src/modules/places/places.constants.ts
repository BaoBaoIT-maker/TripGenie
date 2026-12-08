import type { AppLocale } from '../../common/i18n/locale.util';

export type DistanceUnitKind = 'km' | 'm' | 'mile';

export const PLACE_SEARCH_CONFIG = {
  GAZETTEER_TTL_MS: 10 * 60 * 1000,
  MIN_GAZETTEER_LATIN_TOKEN_LEN: 3,
  MIN_RADIUS_METERS: 500,
  DEFAULT_LANDMARK_RADIUS_METERS: 3000,
  MAX_RADIUS_METERS: 50000,
  MAX_ALTERNATIVE_INTENTS: 3,
  MAX_AREA_HIERARCHY_HOPS: 4,
  MAX_COMMA_LOCATION_WORDS: 4,
  METERS_PER_KM: 1000,
  METERS_PER_MILE: 1609.34,
  EMBEDDING_CACHE_MAX_SIZE: 200,
  EMBEDDING_TIMEOUT_MS: 5000,
  NOMINATIM_CACHE_TTL_MS: 10 * 60 * 1000,
  NOMINATIM_CACHE_MAX_ENTRIES: 500,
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
} as const;

export interface LocaleSearchGrammar {
  readonly wordOrder: 'prepositional';
  readonly nearbyPhrases: readonly string[];
  readonly conjunctions: readonly string[];
  readonly landmarkConnectors: readonly string[];
  readonly areaConnectors: readonly string[];
  readonly stopWords: readonly string[];
  readonly distancePrefixes: readonly string[];
  readonly distanceUnits: Readonly<Record<string, DistanceUnitKind>>;
  readonly areaPrefixes: readonly string[];
  readonly areaSuffixes: readonly string[];
}

// ponytail: declarative SVO/prepositional grammar per AppLocale (normalized lowercase, ASCII-folded).
// Upgrade path: add wordOrder: 'postpositional' + dedicated SOV strategy/tokenizer when officially supporting CJK free-text search.
export const LOCALE_SEARCH_GRAMMAR: Record<AppLocale, LocaleSearchGrammar> = {
  vi: {
    wordOrder: 'prepositional',
    nearbyPhrases: [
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
    areaPrefixes: [
      'thanh pho ',
      'tinh ',
      'quan ',
      'huyen ',
      'thi xa ',
      'thi tran ',
    ],
    areaSuffixes: [],
  },
  en: {
    wordOrder: 'prepositional',
    nearbyPhrases: [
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
    areaPrefixes: [],
    areaSuffixes: [' city', ' province'],
  },
};

export const CATEGORY_EXTRA_ALIASES: ReadonlyArray<{
  readonly slug: string;
  readonly aliases: readonly string[];
}> = [
  {
    slug: 'khach-san',
    aliases: [
      'khach san',
      'nha nghi',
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
  {
    slug: 'homestay',
    aliases: ['homestays', 'homestay'],
  },
  {
    slug: 'ca-phe',
    aliases: [
      'quan ca phe',
      'quan cafe',
      'tiem ca phe',
      'coffee shops',
      'coffee shop',
      'coffees',
      'coffee',
      'ca phe',
      'cafe',
    ],
  },
  {
    slug: 'nha-hang',
    aliases: [
      'nha hang',
      'quan an',
      'quan com',
      'tiem an',
      'restaurants',
      'restaurant',
    ],
  },
  {
    slug: 'an-vat-via-he',
    aliases: ['an vat', 'via he', 'do an nhanh', 'fast food', 'fastfood', 'tra sua'],
  },
  {
    slug: 'bar-pub',
    aliases: ['bar/pub', 'quan bar', 'quan nhau', 'hop dem', 'bars', 'bar', 'pubs', 'pub', 'lounges', 'lounge', 'clubs', 'club'],
  },
  {
    slug: 'di-tich-lich-su',
    aliases: ['di tich lich su', 'di tich'],
  },
  {
    slug: 'diem-tham-quan',
    aliases: [
      'diem tham quan',
      'bao tang',
      'nha tho',
      'attractions',
      'attraction',
      'museums',
      'museum',
      'temples',
      'temple',
      'pagodas',
      'pagoda',
      'chua',
    ],
  },
  {
    slug: 'thien-nhien',
    aliases: [
      'bai bien',
      'bo bien',
      'cong vien',
      'ban dao',
      'beaches',
      'beach',
      'parks',
      'park',
      'mountains',
      'mountain',
      'nui',
      'thac',
      'deo',
    ],
  },
  {
    slug: 'cho-sieu-thi',
    aliases: [
      'trung tam thuong mai',
      'sieu thi',
      'supermarkets',
      'supermarket',
      'markets',
      'market',
      'malls',
      'mall',
      'cho',
    ],
  },
  {
    slug: 'spa',
    aliases: ['xong hoi', 'spas', 'spa', 'massage'],
  },
  {
    slug: 'vui-choi',
    aliases: ['khu vui choi', 'cong vien nuoc', 'theme parks', 'theme park', 'water parks', 'water park'],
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
    message: 'Bạn đã đánh giá địa điểm này rồi. Hãy chỉnh sửa đánh giá hiện tại.',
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
