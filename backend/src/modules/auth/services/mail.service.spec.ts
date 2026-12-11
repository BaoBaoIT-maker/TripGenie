import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import * as nodemailer from 'nodemailer';
import { MailService } from './mail.service';

jest.mock('nodemailer', () => ({
  createTransport: jest.fn(),
}));

describe('MailService', () => {
  const originalFetch = global.fetch;

  const createService = async (
    env: Record<string, string | number | undefined>,
  ) => {
    const configServiceMock = {
      get: jest.fn((key: string) => env[key]),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        MailService,
        { provide: ConfigService, useValue: configServiceMock },
      ],
    }).compile();

    return module.get<MailService>(MailService);
  };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('sends OTP and verification emails via Brevo HTTP API when BREVO_API_KEY is set', async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 201,
      text: jest.fn().mockResolvedValue('{"messageId":"abc"}'),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const service = await createService({
      EMAIL_PROVIDER: 'auto',
      EMAIL_FROM: 'sender@tripgenie.vn',
      EMAIL_FROM_NAME: 'TripGenie',
      BREVO_API_KEY: 'xkeysib-test-key',
      BREVO_API_URL: 'https://api.brevo.com/v3/smtp/email',
      EMAIL_TIMEOUT_MS: 5000,
    });

    const otpSent = await service.sendOtpEmail(
      'user@example.com',
      '482910',
      'password-reset',
      'vi',
    );
    const verifySent = await service.sendVerificationLinkEmail(
      'user@example.com',
      'https://tripgenie.vn/verify?token=xyz',
      'en',
    );

    expect(otpSent).toBe(true);
    expect(verifySent).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(nodemailer.createTransport).not.toHaveBeenCalled();

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.brevo.com/v3/smtp/email');
    expect(init.method).toBe('POST');
    expect(init.headers['api-key']).toBe('xkeysib-test-key');

    const payload = JSON.parse(init.body);
    expect(payload.sender).toEqual({
      name: 'TripGenie',
      email: 'sender@tripgenie.vn',
    });
    expect(payload.to).toEqual([{ email: 'user@example.com' }]);
    expect(payload.htmlContent).toContain('482910');

    const verifyPayload = JSON.parse(fetchMock.mock.calls[1][1].body);
    expect(verifyPayload.htmlContent).toContain(
      'https://tripgenie.vn/verify?token=xyz',
    );
  });

  it('returns false when Brevo API rejects the request with non-2xx status', async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: false,
      status: 401,
      text: jest.fn().mockResolvedValue('{"message":"Invalid API key"}'),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const service = await createService({
      EMAIL_PROVIDER: 'brevo',
      EMAIL_USER: 'sender@gmail.com',
      BREVO_API_KEY: 'invalid-key',
    });

    const result = await service.sendOtpEmail(
      'user@example.com',
      '123456',
      'password-reset',
    );

    expect(result).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('falls back to SMTP nodemailer transport when BREVO_API_KEY is absent', async () => {
    const sendMailMock = jest.fn().mockResolvedValue({ messageId: 'smtp-1' });
    (nodemailer.createTransport as jest.Mock).mockReturnValue({
      sendMail: sendMailMock,
    });

    const service = await createService({
      EMAIL_PROVIDER: 'auto',
      EMAIL_HOST: 'smtp.gmail.com',
      EMAIL_PORT: 465,
      EMAIL_USER: 'local@gmail.com',
      EMAIL_PASS: 'app-pass',
      EMAIL_TIMEOUT_MS: 8000,
    });

    const result = await service.sendOtpEmail(
      'user@example.com',
      '654321',
      'email-verification',
    );

    expect(result).toBe(true);
    expect(nodemailer.createTransport).toHaveBeenCalledWith(
      expect.objectContaining({
        host: 'smtp.gmail.com',
        port: 465,
        secure: true,
        connectionTimeout: 8000,
      }),
    );
    expect(sendMailMock).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'user@example.com',
        from: '"TripGenie" <local@gmail.com>',
      }),
    );
  });

  it('short-circuits in mock email mode without making network calls', async () => {
    const fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;

    const service = await createService({
      EMAIL_USER: 'mock_email@tripgenie.dev',
      BREVO_API_KEY: 'xkeysib-test-key',
    });

    const sent = await service.sendOtpEmail('user@example.com', '111222');

    expect(sent).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(nodemailer.createTransport).not.toHaveBeenCalled();
  });
});
