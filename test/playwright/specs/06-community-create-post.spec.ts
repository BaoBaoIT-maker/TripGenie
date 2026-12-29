import { expect, test } from '@playwright/test';
import { MOCK_USER, setupMockAuth, slowType } from '../helpers/mock-auth';

test.describe('Cộng đồng du lịch (/community)', () => {
  test('Bảng tin cộng đồng tải sạch không lỗi runtime', async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.goto('/community', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('main, [role="main"]').first()).toBeVisible({ timeout: 15000 });
    expect(pageErrors).toEqual([]);
  });

  test('Đăng bài viết mới lên Cộng đồng với tài khoản mock', async ({ page }) => {
    await setupMockAuth(page);

    let createdPost: Record<string, unknown> | null = null;
    await page.route('**/api/v1/community/posts**', async (route) => {
      if (route.request().method() === 'POST') {
        const payload = route.request().postDataJSON() as { title?: string; caption?: string };
        const now = new Date().toISOString();
        createdPost = {
          id: '00000000-0000-4000-8000-000000000999',
          userId: MOCK_USER.id,
          groupId: null,
          itineraryId: null,
          title: payload?.title || 'Mock Post',
          caption: payload?.caption || '',
          mediaUrls: [],
          tags: [],
          likeCount: 0,
          commentCount: 0,
          cloneCount: 0,
          isLiked: false,
          isBookmarked: false,
          moderationStatus: 'APPROVED',
          editedAt: null,
          createdAt: now,
          updatedAt: now,
          author: {
            id: MOCK_USER.id,
            username: MOCK_USER.username,
            fullName: MOCK_USER.fullName,
            avatarUrl: null,
            bio: null,
            isVerified: true,
          },
          group: null,
          itinerary: null,
        };
        await route.fulfill({
          status: 201,
          contentType: 'application/json',
          body: JSON.stringify({
            statusCode: 201,
            success: true,
            data: { post: createdPost },
          }),
        });
        return;
      }
      if (route.request().method() === 'GET') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            statusCode: 200,
            success: true,
            data: {
              message: 'OK',
              items: createdPost ? [createdPost] : [],
              nextCursor: null,
            },
          }),
        });
        return;
      }
      await route.continue();
    });

    await page.goto('/community', { waitUntil: 'domcontentloaded' });
    await expect(
      page.getByRole('button', { name: /Tài khoản cá nhân|Account/i }).first(),
    ).toBeVisible({ timeout: 15000 });

    const openComposerBtn = page
      .getByRole('button', { name: /Đăng bài|Chia sẻ kinh nghiệm|Post/i })
      .first();
    await expect(openComposerBtn).toBeVisible({ timeout: 10000 });
    await openComposerBtn.click();

    const uniqueTitle = `E2E Mock Post ${Date.now()}`;
    const titleInput = page.locator('#post-title-input');
    await expect(titleInput).toBeVisible({ timeout: 10000 });
    await slowType(titleInput, uniqueTitle);

    const captionInput = page.locator('#post-caption-input');
    await slowType(captionInput, 'Bài viết kiểm thử tự động luồng đăng bài với tài khoản mock.');

    const submitPostBtn = page
      .locator('form')
      .filter({ has: page.locator('#post-title-input') })
      .locator('button[type="submit"]');
    await expect(submitPostBtn).toBeEnabled();
    await submitPostBtn.click();

    await expect(titleInput).toBeHidden({ timeout: 15000 });
    await expect(page.getByText(uniqueTitle).first()).toBeVisible({ timeout: 10000 });

    // Chuyển sang Khám phá rồi quay lại trang Cộng đồng để kiểm tra bài viết mới vẫn hiển thị
    await page.getByRole('link', { name: /Khám phá|Explore/i }).first().click();
    await expect(page).toHaveURL(/\/explore/, { timeout: 10000 });
    await page.getByRole('link', { name: /Cộng đồng|Community/i }).first().click();
    await expect(page).toHaveURL(/\/community/, { timeout: 10000 });

    const createdPostOnFeed = page.getByText(uniqueTitle).first();
    await expect(createdPostOnFeed).toBeVisible({ timeout: 15000 });
    await createdPostOnFeed.scrollIntoViewIfNeeded();
  });
});
