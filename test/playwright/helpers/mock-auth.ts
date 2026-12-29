import type { Locator, Page } from '@playwright/test';

export const DEFAULT_TYPING_DELAY_MS = Number(process.env.E2E_SLOW_MO) > 0 ? 75 : 0;

/**
 * Gõ từng ký tự vào ô nhập liệu để người xem dễ quan sát khi chạy chế độ UI/headed.
 */
export async function slowType(
  locator: Locator,
  text: string,
  delay = DEFAULT_TYPING_DELAY_MS,
): Promise<void> {
  if (!delay) return locator.fill(text);
  await locator.click();
  await locator.clear();
  await locator.pressSequentially(text, { delay });
}

export const MOCK_USER = {
  id: '00000000-0000-4000-8000-000000000001',
  email: 'demo.e2e@tripgenie.local',
  username: 'demo_e2e',
  fullName: 'Người Dùng Demo E2E',
  role: 'USER',
  avatarUrl: null,
  isEmailVerified: true,
};

/**
 * Giả lập phiên đăng nhập và các API phụ trợ để chạy kịch bản E2E không cần DB user thật.
 */
export async function setupMockAuth(
  page: Page,
  signedIn = true,
): Promise<void> {
  const activeUser = MOCK_USER;

  await page.route('**/api/v1/auth/me', async (route) => {
    if (!signedIn) return route.fulfill({ status: 401, json: { message: 'Unauthorized' } });
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ statusCode: 200, success: true, data: activeUser }),
    });
  });

  await page.route('**/api/v1/auth/login', async (route) => {
    signedIn = true;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        statusCode: 200,
        success: true,
        data: {
          user: activeUser,
          accessToken: 'mock-access-token',
          refreshToken: 'mock-refresh-token',
        },
      }),
    });
  });

  await page.route('**/api/v1/notifications/unread-count**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        statusCode: 200,
        success: true,
        data: { unreadCount: 0 },
      }),
    });
  });

  await page.route(/\/api\/v1\/notifications(?:\?.*)?$/, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        statusCode: 200,
        success: true,
        data: { items: [], unreadCount: 0 },
      }),
    });
  });

  await page.route('**/api/v1/collections**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ statusCode: 200, success: true, data: [] }),
    });
  });
}
