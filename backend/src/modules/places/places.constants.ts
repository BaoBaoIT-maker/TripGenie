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
