import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as nodemailer from 'nodemailer';
import { AppLocale, DEFAULT_LOCALE } from '../../../common/i18n/locale.util';
import { t } from '../../../common/i18n/t.util';

const EMAIL_PROVIDER = {
  AUTO: 'auto',
  BREVO: 'brevo',
  SMTP: 'smtp',
} as const;

type EmailProviderMode = (typeof EMAIL_PROVIDER)[keyof typeof EMAIL_PROVIDER];
type ResolvedTransport = 'brevo' | 'smtp';

const DEFAULT_BREVO_API_URL = 'https://api.brevo.com/v3/smtp/email';
const DEFAULT_SMTP_HOST = 'smtp.gmail.com';
const DEFAULT_SMTP_PORT = 465;
const SMTP_IMPLICIT_TLS_PORT = 465;
const DEFAULT_FROM_NAME = 'TripGenie';
const DEFAULT_EMAIL_TIMEOUT_MS = 10_000;
const MOCK_EMAIL_MARKER = 'mock_email';
const MAX_ERROR_BODY_CHARS = 300;

interface DeliverEmailInput {
  toEmail: string;
  subject: string;
  htmlContent: string;
  contextLabel: string;
  devPreview: string;
}

@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);
  private transporter: nodemailer.Transporter | null = null;

  constructor(private readonly configService: ConfigService) {}

  async sendOtpEmail(
    toEmail: string,
    otp: string,
    purpose: 'email-verification' | 'password-reset' = 'email-verification',
    locale: AppLocale = DEFAULT_LOCALE,
  ): Promise<boolean> {
    const isReset = purpose === 'password-reset';
    const subject = t(
      locale,
      isReset ? 'mail.otp.resetSubject' : 'mail.otp.verifySubject',
      { otp },
    );

    return this.deliverEmail({
      toEmail,
      subject,
      htmlContent: this.buildOtpEmailHtml(otp, isReset, locale),
      contextLabel: `OTP (${purpose}, ${locale})`,
      devPreview: `OTP code: ${otp}`,
    });
  }

  async sendVerificationLinkEmail(
    toEmail: string,
    verificationUrl: string,
    locale: AppLocale = DEFAULT_LOCALE,
  ): Promise<boolean> {
    const subject = t(locale, 'mail.verification.subject');

    return this.deliverEmail({
      toEmail,
      subject,
      htmlContent: this.buildVerificationEmailHtml(verificationUrl, locale),
      contextLabel: `verification link (${locale})`,
      devPreview: `Verification URL: ${verificationUrl}`,
    });
  }

  private resolveTransport(): ResolvedTransport {
    const configured = (
      this.configService.get<string>('EMAIL_PROVIDER') ?? EMAIL_PROVIDER.AUTO
    )
      .trim()
      .toLowerCase() as EmailProviderMode;

    if (configured === EMAIL_PROVIDER.BREVO) {
      return 'brevo';
    }
    if (configured === EMAIL_PROVIDER.SMTP) {
      return 'smtp';
    }
    const brevoKey = this.configService.get<string>('BREVO_API_KEY')?.trim();
    return brevoKey ? 'brevo' : 'smtp';
  }

  private resolveSenderEmail(): string {
    const fromEmail = this.configService.get<string>('EMAIL_FROM')?.trim();
    if (fromEmail) {
      return fromEmail;
    }
    return this.configService.get<string>('EMAIL_USER')?.trim() ?? '';
  }

  private resolveTimeoutMs(): number {
    const raw = this.configService.get<number>('EMAIL_TIMEOUT_MS');
    return typeof raw === 'number' && Number.isFinite(raw) && raw > 0
      ? raw
      : DEFAULT_EMAIL_TIMEOUT_MS;
  }

  private getOrCreateSmtpTransporter(): nodemailer.Transporter {
    if (this.transporter) {
      return this.transporter;
    }

    const host =
      this.configService.get<string>('EMAIL_HOST')?.trim() || DEFAULT_SMTP_HOST;
    const rawPort = this.configService.get<number>('EMAIL_PORT');
    const port = Number(rawPort) || DEFAULT_SMTP_PORT;
    const user = this.configService.get<string>('EMAIL_USER')?.trim();
    const pass = this.configService.get<string>('EMAIL_PASS')?.trim();
    const timeoutMs = this.resolveTimeoutMs();

    this.transporter = nodemailer.createTransport({
      host,
      port,
      secure: port === SMTP_IMPLICIT_TLS_PORT,
      connectionTimeout: timeoutMs,
      greetingTimeout: timeoutMs,
      socketTimeout: timeoutMs,
      auth: {
        user,
        pass,
      },
    });
    return this.transporter;
  }

  private async deliverEmail(input: DeliverEmailInput): Promise<boolean> {
    const senderEmail = this.resolveSenderEmail();
    if (!senderEmail || senderEmail.includes(MOCK_EMAIL_MARKER)) {
      this.logger.warn(
        `Mock email configured (${senderEmail || 'empty'}) — ${input.devPreview}`,
      );
      return true;
    }

    const fromName =
      this.configService.get<string>('EMAIL_FROM_NAME')?.trim() ||
      DEFAULT_FROM_NAME;
    const transport = this.resolveTransport();

    try {
      if (transport === 'brevo') {
        await this.sendViaBrevo(
          senderEmail,
          fromName,
          input.toEmail,
          input.subject,
          input.htmlContent,
        );
      } else {
        await this.sendViaSmtp(
          senderEmail,
          fromName,
          input.toEmail,
          input.subject,
          input.htmlContent,
        );
      }

      this.logger.log(
        `Email [${input.contextLabel}] sent via ${transport.toUpperCase()} to ${input.toEmail}`,
      );
      return true;
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        `Failed to send email [${input.contextLabel}] via ${transport.toUpperCase()} to ${input.toEmail}: ${err.message}`,
        err.stack,
      );
      return false;
    }
  }

  private async sendViaBrevo(
    senderEmail: string,
    fromName: string,
    toEmail: string,
    subject: string,
    htmlContent: string,
  ): Promise<void> {
    const apiKey = this.configService.get<string>('BREVO_API_KEY')?.trim();
    if (!apiKey) {
      throw new Error(
        'BREVO_API_KEY is required when using Brevo email provider',
      );
    }

    const apiUrl =
      this.configService.get<string>('BREVO_API_URL')?.trim() ||
      DEFAULT_BREVO_API_URL;
    const timeoutMs = this.resolveTimeoutMs();

    const response = await fetch(apiUrl, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        'api-key': apiKey,
      },
      body: JSON.stringify({
        sender: { name: fromName, email: senderEmail },
        to: [{ email: toEmail }],
        subject,
        htmlContent,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!response.ok) {
      const errorText = (await response.text()).slice(0, MAX_ERROR_BODY_CHARS);
      throw new Error(`Brevo API HTTP ${response.status}: ${errorText}`);
    }
  }

  private async sendViaSmtp(
    senderEmail: string,
    fromName: string,
    toEmail: string,
    subject: string,
    htmlContent: string,
  ): Promise<void> {
    const transporter = this.getOrCreateSmtpTransporter();
    await transporter.sendMail({
      from: `"${fromName}" <${senderEmail}>`,
      to: toEmail,
      subject,
      html: htmlContent,
    });
  }

  private wrapEmailShell(locale: AppLocale, bodyInnerHtml: string): string {
    const footer = t(locale, 'mail.common.footer');

    return `
      <!DOCTYPE html>
      <html lang="${locale}">
      <head>
        <meta charset="utf-8">
        <style>
          body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #f7fafc; margin: 0; padding: 24px; }
          .container { max-width: 560px; margin: 0 auto; background: #ffffff; border-radius: 16px; overflow: hidden; border: 1px solid #e2e8f0; box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.05); }
          .header { background: linear-gradient(135deg, #0d9488 0%, #0f766e 100%); padding: 32px 24px; text-align: center; }
          .header h1 { color: #ffffff; margin: 0; font-size: 24px; font-weight: 700; letter-spacing: -0.5px; }
          .content { padding: 32px 28px; color: #334155; line-height: 1.6; }
          .otp-badge { text-align: center; margin: 28px 0; }
          .otp-code { font-size: 36px; font-weight: 800; letter-spacing: 10px; color: #0d9488; background-color: #f0fdfa; padding: 14px 28px; border-radius: 12px; border: 1px dashed #99f6e4; display: inline-block; font-family: monospace; }
          .btn-box { text-align: center; margin: 32px 0; }
          .btn { background-color: #0d9488; color: #ffffff !important; padding: 14px 32px; border-radius: 12px; font-weight: 700; text-decoration: none; display: inline-block; font-size: 15px; }
          .footer { padding: 20px 28px; background-color: #f8fafc; border-top: 1px solid #e2e8f0; font-size: 12px; color: #94a3b8; text-align: center; }
        </style>
      </head>
      <body>
        <div class="container">
          <div class="header">
            <h1>TripGenie</h1>
          </div>
          <div class="content">
            ${bodyInnerHtml}
          </div>
          <div class="footer">
            <p style="margin: 0;">${footer}</p>
          </div>
        </div>
      </body>
      </html>
    `;
  }

  private buildOtpEmailHtml(
    otp: string,
    isReset: boolean,
    locale: AppLocale,
  ): string {
    const title = t(
      locale,
      isReset ? 'mail.otp.resetTitle' : 'mail.otp.verifyTitle',
    );
    const greeting = t(locale, 'mail.common.greeting');
    const message = t(
      locale,
      isReset ? 'mail.otp.resetMessage' : 'mail.otp.verifyMessage',
    );
    const expiryLine = t(locale, 'mail.otp.expiry');
    const note = t(
      locale,
      isReset ? 'mail.otp.resetNote' : 'mail.otp.verifyNote',
    );

    return this.wrapEmailShell(
      locale,
      `
        <h2 style="color: #0f172a; margin-top: 0; font-size: 20px;">${title}</h2>
        <p>${greeting}</p>
        <p>${message}</p>
        <div class="otp-badge">
          <div class="otp-code">${otp}</div>
        </div>
        <p style="margin-bottom: 8px;">${expiryLine}</p>
        <p style="color: #64748b; font-size: 14px;">${note}</p>
      `,
    );
  }

  private buildVerificationEmailHtml(
    verificationUrl: string,
    locale: AppLocale,
  ): string {
    const heading = t(locale, 'mail.verification.heading');
    const greeting = t(locale, 'mail.common.greeting');
    const intro = t(locale, 'mail.verification.intro');
    const instruction = t(locale, 'mail.verification.instruction');
    const ctaLabel = t(locale, 'mail.verification.cta');
    const expiry = t(locale, 'mail.verification.expiry');
    const fallbackLinkLabel = t(locale, 'mail.verification.fallbackLink');

    return this.wrapEmailShell(
      locale,
      `
        <h2 style="color: #0f172a; margin-top: 0; font-size: 20px;">${heading}</h2>
        <p>${greeting}</p>
        <p>${intro}</p>
        <p>${instruction}</p>
        <div class="btn-box">
          <a href="${verificationUrl}" target="_blank" class="btn">${ctaLabel}</a>
        </div>
        <p style="margin-bottom: 8px;">${expiry}</p>
        <p style="color: #64748b; font-size: 13px;">${fallbackLinkLabel}<br/><a href="${verificationUrl}" style="color: #0d9488; word-break: break-all;">${verificationUrl}</a></p>
      `,
    );
  }
}
