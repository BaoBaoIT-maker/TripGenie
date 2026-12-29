import { expect, test } from '@playwright/test';
import { MOCK_USER, setupMockAuth, slowType } from '../helpers/mock-auth';

test.describe('Xác thực & Bảo vệ Route', () => {
  test('Trang /login và /register mở Auth Modal và kiểm tra nhập liệu rỗng', async ({ page }) => {
    await page.route('**/api/v1/auth/me', async (route) => {
      await route.fulfill({
        status: 401,
        contentType: 'application/json',
        body: JSON.stringify({ statusCode: 401, success: false, message: 'Unauthorized' }),
      });
    });

    await page.goto('/login', { waitUntil: 'domcontentloaded' });
    const dialog = page.locator('[role="dialog"]').first();
    await expect(dialog).toBeVisible({ timeout: 15000 });

    const submitBtn = dialog.locator('button[type="submit"]').first();
    await expect(submitBtn).toBeVisible();
    await submitBtn.click();
    await expect(dialog.getByText('Vui lòng nhập địa chỉ email hoặc tên đăng nhập')).toBeVisible();
    await expect(dialog.getByText('Vui lòng nhập mật khẩu')).toBeVisible();

    await page.goto('/register', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('[role="dialog"] button[type="submit"]').first()).toBeVisible({
      timeout: 15000,
    });
  });

  test('Truy cập /collections và /planner khi chưa đăng nhập không bị lỗi 500', async ({ page }) => {
    for (const path of ['/collections', '/planner']) {
      const response = await page.goto(path);
      expect(response?.ok()).toBe(true);
      await expect(page.getByRole('main').first()).toBeVisible();
    }
  });

  test('Đăng nhập tài khoản mock và vào trang /planner', async ({ page }) => {
    await setupMockAuth(page, false);

    await page.goto('/login', { waitUntil: 'domcontentloaded' });
    const dialog = page.locator('[role="dialog"]').first();
    await expect(dialog).toBeVisible({ timeout: 10000 });

    await slowType(dialog.locator('input[type="text"], input[type="email"]').first(), MOCK_USER.email);
    await slowType(dialog.locator('input[type="password"]').first(), 'Demo@123456');
    const login = page.waitForRequest('**/auth/login');
    await dialog.locator('button[type="submit"]').first().click();
    expect((await login).postDataJSON()).toMatchObject({ identifier: MOCK_USER.email });

    await expect(dialog).toBeHidden({ timeout: 15000 });
    await page.getByRole('link', { name: /Lịch trình|Planner/i }).first().click();
    await expect(page).toHaveURL(/\/planner/, { timeout: 15000 });
    await expect(page.locator('main, [role="main"]').first()).toBeVisible({ timeout: 15000 });
  });

  test('Luồng Quên mật khẩu (/forgot-password) nhập email và gửi yêu cầu mock', async ({
    page,
  }) => {
    await page.route('**/api/v1/auth/forgot-password', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          statusCode: 200,
          success: true,
          data: { message: 'Đã gửi mã OTP đặt lại mật khẩu qua email.' },
        }),
      });
    });

    await page.goto('/login', { waitUntil: 'domcontentloaded' });
    const dialog = page.locator('[role="dialog"]').first();
    await expect(dialog).toBeVisible({ timeout: 15000 });

    const forgotLink = dialog.getByRole('button', { name: /Quên mật khẩu|Forgot password/i }).first();
    await forgotLink.click();

    const emailInput = dialog.locator('input[type="email"], input[name="email"], input[type="text"]').first();
    await expect(emailInput).toBeVisible({ timeout: 15000 });
    await slowType(emailInput, MOCK_USER.email);

    const submitBtn = dialog.locator('button[type="submit"]').first();
    await expect(submitBtn).toBeEnabled();
    const sent = page.waitForRequest('**/auth/forgot-password');
    await submitBtn.click();
    expect((await sent).postDataJSON()).toMatchObject({ email: MOCK_USER.email });
    await expect(dialog.getByText('Xác thực mã OTP')).toBeVisible();
  });
});
