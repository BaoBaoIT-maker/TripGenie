import { expect, test } from '@playwright/test';
import { setupMockAuth } from '../helpers/mock-auth';

test('Trang chủ hiển thị đúng và chuyển đổi ngôn ngữ VI <-> EN', async ({ page }) => {
  await setupMockAuth(page);
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await expect(page).toHaveTitle(/TripGenie/i);
  await expect(page.getByRole('button', { name: 'Tài khoản cá nhân' }).first()).toBeVisible();

  const langBtn = page
    .getByRole('button', {
      name: /Chọn ngôn ngữ hiển thị|Select display language|Language/i,
    })
    .first();

  for (const [locale, option, label] of [
    ['en', /English/i, 'Explore'],
    ['vi', /Tiếng Việt/i, 'Khám phá'],
  ] as const) {
    await langBtn.click();
    await page.getByRole('menuitem', { name: option }).click();
    await expect(page.locator('html')).toHaveAttribute('lang', locale);
    await expect(page.getByRole('link', { name: label, exact: true }).first()).toBeVisible();
  }
});
