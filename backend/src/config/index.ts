import { registerAs } from '@nestjs/config';
import { AUTH_CONSTANTS } from '../common/constants/auth.constants';

export const appConfig = registerAs('app', () => ({
  env: process.env.NODE_ENV || 'development',
  port: parseInt(process.env.PORT || '3000', 10),
  baseUrl: process.env.BACKEND_BASE_URL || 'http://localhost:3000',
  uploadStorage: process.env.UPLOAD_STORAGE || 'local',
}));

export const databaseConfig = registerAs('database', () => ({
  url: process.env.DATABASE_URL,
}));

export const jwtConfig = registerAs('jwt', () => ({
  secret: process.env.JWT_SECRET,
  expiresIn:
    process.env.JWT_EXPIRES_IN ||
    AUTH_CONSTANTS.DEFAULT_ACCESS_TOKEN_EXPIRES_IN,
  refreshSecret: process.env.JWT_REFRESH_SECRET,
  refreshExpiresIn:
    process.env.JWT_REFRESH_EXPIRES_IN ||
    AUTH_CONSTANTS.DEFAULT_REFRESH_TOKEN_EXPIRES_IN,
}));

export const redisConfig = registerAs('redis', () => ({
  host: process.env.REDIS_HOST || 'localhost',
  port: parseInt(process.env.REDIS_PORT || '6379', 10),
  url: process.env.REDIS_URL,
}));

export const aiConfig = registerAs('ai', () => ({
  provider: process.env.AI_PROVIDER || 'GEMINI',
  geminiApiKey: process.env.GEMINI_API_KEY,
  geminiModel: process.env.GEMINI_MODEL || 'gemini-2.5-flash',
}));

export { weatherConfig } from './weather.config';
export {
  rateLimitConfig,
  RateLimitTier,
  RATE_LIMIT_DEFAULT_TIERS,
} from './rate-limit.config';
export type {
  RateLimitConfig,
  RateLimitTierConfig,
  RateLimitKeyBy,
} from './rate-limit.config';
