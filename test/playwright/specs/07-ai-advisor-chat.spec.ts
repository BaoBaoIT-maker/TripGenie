import { expect, test } from '@playwright/test';
import { setupMockAuth, slowType } from '../helpers/mock-auth';

test('Mở AI Travel Advisor và nhận phản hồi streaming (Mock SSE)', async ({ page }) => {
  await setupMockAuth(page);

  const reply = 'Gợi ý 2 quán cà phê tại Phú Quốc: 1. Chuồn Chuồn Bistro, 2. Sunset Sanato Beach Club.';
  await page.route('**/api/v1/advisor/chat/stream', async (route) => {
    const sessionId = 'mock-conv-1';
    const sseBody = [
      { type: 'session', sessionId },
      { type: 'delta', text: reply },
      { type: 'done', sessionId, reply, places: [] },
    ].map(event => `data: ${JSON.stringify(event)}\n\n`).join('');
    await route.fulfill({
      status: 200,
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
      },
      body: sseBody,
    });
  });

  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await expect(
    page.getByRole('button', { name: /Tài khoản cá nhân|Account/i }).first(),
  ).toBeVisible({ timeout: 15000 });

  const advisorBtn = page
    .getByRole('button', { name: /Mở cố vấn du lịch TripGenie|Open TripGenie|Advisor|AI/i })
    .first();
  await expect(advisorBtn).toBeVisible({ timeout: 10000 });
  await advisorBtn.click();

  const chatInput = page.locator('textarea').last();
  await expect(chatInput).toBeVisible({ timeout: 10000 });
  await slowType(chatInput, 'Gợi ý 2 quán cà phê ngắm hoàng hôn ở Phú Quốc');
  await chatInput.press('Enter');

  await expect(page.getByRole('dialog').getByText(reply)).toBeVisible({
    timeout: 15000,
  });
});
