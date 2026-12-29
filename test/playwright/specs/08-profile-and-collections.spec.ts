import { expect, test } from '@playwright/test';
import { MOCK_USER, setupMockAuth, slowType } from '../helpers/mock-auth';

test.describe('Hồ sơ cá nhân & Bộ sưu tập', () => {
  test('Trang /profile cập nhật sở thích du lịch với tài khoản mock', async ({ page }) => {
    await setupMockAuth(page);

    let savedBudget = 'MEDIUM';
    await page.route('**/api/v1/users/me/preferences**', async (route) => {
      if (route.request().method() === 'GET') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            statusCode: 200,
            success: true,
            data: {
              preferences: {
                budgetLevel: savedBudget,
                travelStyle: ['NATURE'],
                preferredClimate: 'COOL',
              },
            },
          }),
        });
        return;
      }
      const payload = route.request().postDataJSON() as { budgetLevel?: string };
      savedBudget = payload.budgetLevel ?? savedBudget;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          statusCode: 200,
          success: true,
          data: {
            preferences: {
              budgetLevel: savedBudget,
              travelStyle: ['NATURE', 'FOOD'],
              preferredClimate: 'COOL',
            },
          },
        }),
      });
    });

    await page.route('**/api/v1/users/me/profile**', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          statusCode: 200,
          success: true,
          data: { message: 'OK', user: MOCK_USER },
        }),
      });
    });

    await page.goto('/profile?tab=preferences', { waitUntil: 'domcontentloaded' });
    await expect(
      page.getByRole('button', { name: /Tài khoản cá nhân|Account/i }).first(),
    ).toBeVisible({ timeout: 15000 });

    await page.getByRole('button', { name: /Thoải mái/ }).click();
    const saved = page.waitForRequest(req =>
      req.method() === 'PUT' && req.url().endsWith('/users/me/preferences'));
    const savePrefBtn = page.getByRole('button', { name: /Lưu sở thích|Save preferences/i }).first();
    await savePrefBtn.scrollIntoViewIfNeeded();
    await savePrefBtn.click();
    expect((await saved).postDataJSON()).toMatchObject({ budgetLevel: 'HIGH' });
    await expect(page.getByText('Đã lưu sở thích du lịch AI thành công')).toBeVisible();
  });

  test('Trang /collections tạo bộ sưu tập mới và hiển thị trong danh sách', async ({ page }) => {
    await setupMockAuth(page);

    const collections: Array<Record<string, unknown>> = [
      {
        id: '00000000-0000-4000-8000-000000000301',
        title: 'Địa điểm yêu thích',
        description: 'Bộ sưu tập mặc định',
        isPublic: false,
        placeCount: 0,
        places: [],
        createdAt: new Date().toISOString(),
      },
    ];

    await page.route('**/api/v1/collections**', async (route) => {
      const method = route.request().method();
      const url = route.request().url();

      if (method === 'POST') {
        const payload = route.request().postDataJSON() as {
          title?: string;
          description?: string;
        };
        const created = {
          id: '00000000-0000-4000-8000-000000000302',
          title: payload.title ?? '',
          description: payload?.description || '',
          isPublic: false,
          placeCount: 0,
          places: [],
          createdAt: new Date().toISOString(),
        };
        collections.push(created);
        await route.fulfill({
          status: 201,
          contentType: 'application/json',
          body: JSON.stringify({ statusCode: 201, success: true, data: { collection: created } }),
        });
        return;
      }

      if (url.includes('/saved-place-ids')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ statusCode: 200, success: true, data: { savedPlaceIds: [] } }),
        });
        return;
      }

      if (url.includes('00000000-0000-4000-8000-000000000302')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            statusCode: 200,
            success: true,
            data: { collection: collections[1] },
          }),
        });
        return;
      }

      if (url.includes('00000000-0000-4000-8000-000000000301')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            statusCode: 200,
            success: true,
            data: { collection: collections[0] },
          }),
        });
        return;
      }

      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ statusCode: 200, success: true, data: { collections } }),
      });
    });

    await page.goto('/collections', { waitUntil: 'domcontentloaded' });
    await expect(
      page.getByRole('button', { name: /Tài khoản cá nhân|Account/i }).first(),
    ).toBeVisible({ timeout: 15000 });

    const createBtn = page
      .getByRole('button', { name: /Tạo bộ sưu tập|Create collection/i })
      .first();
    await expect(createBtn).toBeVisible({ timeout: 10000 });
    await createBtn.click();

    const dialog = page.locator('[role="dialog"]').first();
    await expect(dialog).toBeVisible({ timeout: 10000 });

    const titleInput = dialog.locator('input').first();
    await slowType(titleInput, 'Đà Lạt Mơ Mộng');

    const descInput = dialog.locator('textarea, input').nth(1);
    await slowType(descInput, 'Những quán cà phê view đồi thông và điểm săn mây Đà Lạt');

    const submitBtn = dialog.locator('button[type="submit"]').first();
    await expect(submitBtn).toBeEnabled();
    await submitBtn.click();

    await expect(page.getByText('Đà Lạt Mơ Mộng').first()).toBeVisible({ timeout: 15000 });
  });
});
