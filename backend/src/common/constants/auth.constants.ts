export const AUTH_CONSTANTS = {
  PASSWORD_MIN_LENGTH: 8,
  PASSWORD_MAX_BYTES: 72,
  EMAIL_VERIFICATION_TTL_SECONDS: 1800, // 30 minutes
  EMAIL_VERIFICATION_COOLDOWN_SECONDS: 60, // 60 seconds
  PASSWORD_RESET_OTP_TTL_SECONDS: 600, // 10 minutes
  PASSWORD_RESET_TICKET_TTL_SECONDS: 300, // 5 minutes
  MAIL_QUEUE: 'auth-mail-queue',
  REGISTRATION_COMPLETION_TTL_SECONDS: 120, // 2 minutes window to claim session across tabs/devices
  DEFAULT_ACCESS_TOKEN_EXPIRES_IN: '15m',
  DEFAULT_REFRESH_TOKEN_EXPIRES_IN: '7d',
  ACCESS_TOKEN_COOKIE_NAME: 'accessToken',
  REFRESH_TOKEN_COOKIE_NAME: 'refreshToken',
  COOKIE_PATH: '/',
  REFRESH_COOKIE_PATH: '/api/v1/auth',
  COOKIE_SAME_SITE: 'lax' as const,
  TOKEN_BLACKLIST_PREFIX: 'blacklist:token:',
  REFRESH_SESSION_PREFIX: 'auth:refresh:',
  OAUTH_EXCHANGE_PREFIX: 'oauth_exchange:',
  OAUTH_EXCHANGE_TTL_SECONDS: 60,
  OAUTH_EXCHANGE_CODE_BYTES: 32,
  REFRESH_SESSION_ROTATE_STATUS: {
    OK: 'OK',
    MISSING: 'MISSING',
    REUSED: 'REUSED',
  } as const,
};

export type RefreshSessionRotateStatus =
  (typeof AUTH_CONSTANTS.REFRESH_SESSION_ROTATE_STATUS)[keyof typeof AUTH_CONSTANTS.REFRESH_SESSION_ROTATE_STATUS];

const DURATION_UNIT_MS = {
  ms: 1,
  s: 1_000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
  w: 604_800_000,
} as const;

type DurationUnit = keyof typeof DURATION_UNIT_MS;

const DURATION_PATTERN = /^(\d+(?:\.\d+)?)\s*(ms|s|m|h|d|w)$/i;
const NUMERIC_SECONDS_PATTERN = /^\d+(?:\.\d+)?$/;

/**
 * Parses a JWT-style duration string (e.g. '15m', '7d') or numeric seconds into positive milliseconds.
 */
export function parseDurationToMs(value: string | number): number {
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) {
      throw new Error(`Invalid duration number: ${value}`);
    }
    return value * DURATION_UNIT_MS.s;
  }

  const trimmed = value.trim();
  if (NUMERIC_SECONDS_PATTERN.test(trimmed)) {
    const seconds = Number(trimmed);
    if (!Number.isFinite(seconds) || seconds <= 0) {
      throw new Error(`Invalid duration seconds: ${value}`);
    }
    return seconds * DURATION_UNIT_MS.s;
  }

  const match = DURATION_PATTERN.exec(trimmed);
  if (!match) {
    throw new Error(`Invalid duration format: ${value}`);
  }

  const amount = Number(match[1]);
  const unit = match[2].toLowerCase() as DurationUnit;
  const result = amount * DURATION_UNIT_MS[unit];

  if (!Number.isFinite(result) || result <= 0) {
    throw new Error(`Invalid duration result for: ${value}`);
  }

  return result;
}
