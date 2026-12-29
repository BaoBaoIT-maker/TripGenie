import { expect, test } from '@playwright/test';
import { MOCK_USER, setupMockAuth, slowType } from '../helpers/mock-auth';

const MOCK_PLACE = {
  id: '00000000-0000-4000-8000-000000000101',
  slug: 'quang-truong-lam-vien-da-lat',
  name: 'Quảng trường Lâm Viên Đà Lạt',
  tagline: 'Biểu tượng hoa Dã Quỳ và nụ hoa Atiso bên hồ Xuân Hương, Lâm Đồng',
  address: 'Đường Trần Quốc Toản, Phường 10, Thành phố Đà Lạt, Lâm Đồng',
  city: 'Lâm Đồng',
  latitude: 11.9403,
  longitude: 108.4452,
  ratingAvg: 4.8,
  reviewCount: 520,
  priceLevel: 'LOW',
  coverImage: null,
  photos: [],
  category: { id: 4, name: 'Tham quan & Di tích', slug: 'tham-quan-di-tich' },
  area: { id: 20, name: 'Lâm Đồng', slug: 'lam-dong' },
};

test.describe('Khám phá & Chi tiết địa điểm', () => {
  test('Tìm kiếm địa điểm Lâm Đồng, lọc danh mục, mở chi tiết & viết đánh giá', async ({
    page,
  }) => {
    await setupMockAuth(page);
    await page.route('**/api/v1/places/search**', route => route.fulfill({
      json: { success: true, data: {
        items: [MOCK_PLACE], meta: { totalItems: 1, page: 1, limit: 12, totalPages: 1 },
      } },
    }));
    await page.route(`**/api/v1/places/${MOCK_PLACE.id}`, route =>
      route.fulfill({ json: { success: true, data: MOCK_PLACE } }));

    let createdReview: Record<string, unknown> | null = null;
    await page.route('**/api/v1/places/*/reviews**', async (route) => {
      if (route.request().method() === 'POST') {
        const payload = route.request().postDataJSON() as {
          rating?: number;
          comment?: string;
        };
        createdReview = {
          id: 'rev-e2e-1',
          rating: payload?.rating ?? 5,
          comment: payload?.comment || 'Rất đẹp!',
          images: [],
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          user: {
            id: MOCK_USER.id,
            fullName: MOCK_USER.fullName,
            avatarUrl: null,
          },
          placeId: MOCK_PLACE.id,
          userId: MOCK_USER.id,
        };
        await route.fulfill({
          status: 201,
          contentType: 'application/json',
          body: JSON.stringify({
            statusCode: 201,
            success: true,
            data: {
              review: createdReview,
              placeRatingAvg: 4.9,
              placeReviewCount: 521,
            },
          }),
        });
        return;
      }

      const items = createdReview ? [createdReview] : [];
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          statusCode: 200,
          success: true,
          data: {
            items,
            myReview: createdReview,
            summary: {
              placeRatingAvg: createdReview ? 4.9 : MOCK_PLACE.ratingAvg,
              placeReviewCount: MOCK_PLACE.reviewCount + items.length,
              communityReviewCount: items.length,
              communityRatingAvg: createdReview ? 5 : 0,
              breakdown: { 1: 0, 2: 0, 3: 0, 4: 0, 5: items.length },
            },
            meta: { total: items.length, page: 1, limit: 10, totalPages: 1 },
          },
        }),
      });
    });

    await page.goto('/explore', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('a[href^="/places/"]').first()).toBeVisible({ timeout: 15000 });

    // Thử lọc danh mục rồi quay lại Tất cả
    const sightseeingTab = page.getByRole('button', { name: /Tham quan & Di tích/i }).first();
    const filtered = page.waitForRequest(req =>
      new URL(req.url()).searchParams.get('categorySlugs')?.includes('diem-tham-quan') === true);
    await sightseeingTab.click();
    await filtered;
    const allTab = page.getByRole('button', { name: /^Tất cả/i }).first();
    await allTab.click();

    const searchInput = page.getByRole('textbox').first();
    await expect(searchInput).toBeVisible();
    const searched = page.waitForRequest(req =>
      new URL(req.url()).searchParams.get('keyword') === 'Lâm Đồng');
    await slowType(searchInput, 'Lâm Đồng');
    await searchInput.press('Enter');
    await searched;
    const detailLink = page.getByRole('link', { name: MOCK_PLACE.name }).first();
    await detailLink.click();
    await detailLink.click();
    await expect(page).toHaveURL(/\/places\/.+/);
    await expect(page.locator('h1').first()).toHaveText(MOCK_PLACE.name);

    // Cuộn xuống viết đánh giá địa điểm
    const writeReviewBtn = page
      .getByRole('button', { name: /Viết đánh giá|Write a review/i })
      .first();
    await writeReviewBtn.scrollIntoViewIfNeeded();
    await writeReviewBtn.click();

    const reviewInput = page.locator('#place-review-comment');
    const comment = 'Không khí mát mẻ, cảnh quan rất đẹp và đáng trải nghiệm!';
    await slowType(reviewInput, comment);
    const submitReviewBtn = page
      .locator('form')
      .filter({ has: reviewInput })
      .locator('button[type="submit"]')
      .first();
    const review = page.waitForRequest(req =>
      req.method() === 'POST' && req.url().endsWith(`/places/${MOCK_PLACE.id}/reviews`));
    await submitReviewBtn.click();
    expect((await review).postDataJSON()).toMatchObject({ comment, rating: 5 });
    await expect(page.getByText(comment, { exact: true }).first()).toBeVisible();

  });
});
