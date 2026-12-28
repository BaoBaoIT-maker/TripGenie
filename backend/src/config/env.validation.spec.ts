import { envValidationSchema } from './env.validation';

describe('envValidationSchema JWT durations', () => {
  const base = {
    BACKEND_BASE_URL: 'http://localhost:3000',
    DATABASE_URL: 'postgresql://x',
    JWT_SECRET: 'a'.repeat(20),
    JWT_REFRESH_SECRET: 'b'.repeat(20),
  };
  const validate = (extra: Record<string, string>) =>
    envValidationSchema.validate({ ...base, ...extra }, { allowUnknown: true });

  it('defaults to 15m access / 7d refresh', () => {
    const { error, value } = validate({});
    expect(error).toBeUndefined();
    expect(value.JWT_EXPIRES_IN).toBe('15m');
    expect(value.JWT_REFRESH_EXPIRES_IN).toBe('7d');
  });

  it('accepts valid durations and rejects unparseable or non-positive ones at boot', () => {
    expect(validate({ JWT_EXPIRES_IN: '30m' }).error).toBeUndefined();
    expect(validate({ JWT_EXPIRES_IN: 'abc' }).error).toBeDefined();
    expect(validate({ JWT_REFRESH_EXPIRES_IN: '0d' }).error).toBeDefined();
  });

  it('accepts single, trailing-slash, and comma-separated http(s) FRONTEND_BASE_URL values and rejects invalid URLs', () => {
    expect(
      validate({ FRONTEND_BASE_URL: 'https://tripgenie-vn.vercel.app/' }).error,
    ).toBeUndefined();
    expect(
      validate({
        FRONTEND_BASE_URL:
          'https://tripgenie-vn.vercel.app, https://staging.tripgenie.vn/',
      }).error,
    ).toBeUndefined();
    expect(
      validate({
        FRONTEND_BASE_URL: 'https://tripgenie-vn.vercel.app,not-a-url',
      }).error,
    ).toBeDefined();
    expect(
      validate({ FRONTEND_BASE_URL: 'javascript:alert(1)' }).error,
    ).toBeDefined();
  });
});
