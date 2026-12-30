export const USERS_CONSTANTS = {
  MAX_AVATAR_URL_LENGTH: 500,
  MAX_BIO_LENGTH: 300,
  MIN_FULLNAME_LENGTH: 2,
  MAX_FULLNAME_LENGTH: 70,
  /**
   * Only allows safe relative static avatars (/avatars/...), local uploads (/api/v1/uploads/...),
   * or valid HTTP/HTTPS URLs. Blocks large base64 data URLs (which bloat DB and API payloads)
   * and dangerous pseudo-schemes (javascript:, vbscript:).
   */
  SAFE_AVATAR_URL_REGEX: /^(\/avatars\/|\/api\/v1\/uploads\/|https?:\/\/)/i,
  DELETED_USER_FULL_NAME: 'Người dùng đã xóa',
} as const;
