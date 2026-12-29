import { expect, test } from '@playwright/test';
import { setupMockAuth, slowType } from '../helpers/mock-auth';

const MOCK_ITINERARY_ID = '00000000-0000-4000-8000-000000000501';

const MOCK_ITINERARY = {
  id: MOCK_ITINERARY_ID,
  isOwner: true,
  viewerRole: 'OWNER',
  canEdit: true,
  canManageMembers: true,
  title: 'Khám phá Đà Lạt 2N1Đ',
  description: 'Lịch trình săn mây, nghỉ dưỡng thông reo và thưởng thức ẩm thực Đà Lạt.',
  destination: 'Đà Lạt',
  areaName: 'Đà Lạt',
  coverPhoto: null,
  startDate: '2026-12-28',
  endDate: '2026-12-29',
  totalDays: 2,
  partySize: 2,
  pace: 'RELAXED',
  budgetLevel: 'LUXURY',
  intercityTransit: null,
  budgetBreakdown: {
    intercity: 1_800_000,
    lodging: 2_400_000,
    food: 1_200_000,
    activities: 600_000,
    localTransit: 500_000,
    totalEstimated: 6_500_000,
    perPersonEstimated: 3_250_000,
    partySize: 2,
  },
  days: [
    {
      dayNumber: 1,
      lodging: null,
      activities: [
        {
          id: 'act-1',
          placeId: '00000000-0000-4000-8000-000000000201',
          placeName: 'Hồ Xuân Hương',
          startTime: '08:30',
          endTime: '10:30',
          durationMinutes: 120,
          visitOrder: 1,
          notes: 'Dạo bộ ven hồ và thưởng thức cà phê sáng',
          latitude: 11.9416,
          longitude: 108.4423,
          address: 'Phường 1, Thành phố Đà Lạt, Lâm Đồng',
          imageUrl: null,
          categoryName: 'Tham quan & Cảnh đẹp',
          distanceToNextKm: null,
          durationToNextMinutes: null,
          travelModeToNext: null,
          ratingAvg: 4.8,
          reviewCount: 410,
          estimatedCost: 150_000,
        },
      ],
    },
  ],
  members: [],
  memberCount: 1,
};

test.describe('Cộng tác & Thông báo', () => {
  test('Mở chi tiết lịch trình, mời bạn đồng hành và xem trang /notifications', async ({
    page,
  }) => {
    await setupMockAuth(page);

    await page.route(`**/api/v1/itineraries/${MOCK_ITINERARY_ID}**`, async (route) => {
      const url = route.request().url();
      const method = route.request().method();

      if (url.includes('/invitations') && method === 'POST') {
        await route.fulfill({
          status: 201,
          contentType: 'application/json',
          body: JSON.stringify({
            statusCode: 201,
            success: true,
            data: {
              invitationId: 'inv-1',
              status: 'PENDING',
              expiresAt: new Date(Date.now() + 86400_000).toISOString(),
            },
          }),
        });
        return;
      }

      if (url.includes('/companions')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            statusCode: 200,
            success: true,
            data: { members: [], pendingInvitations: [] },
          }),
        });
        return;
      }

      if (url.includes('/proposals') || url.includes('/comments')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ statusCode: 200, success: true, data: [] }),
        });
        return;
      }

      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ statusCode: 200, success: true, data: MOCK_ITINERARY }),
      });
    });

    await page.goto(`/itineraries/${MOCK_ITINERARY_ID}`, { waitUntil: 'domcontentloaded' });
    await expect(page.getByText('Khám phá Đà Lạt 2N1Đ').first()).toBeVisible({ timeout: 15000 });

    await page.getByRole('button', { name: '1 thành viên' }).click();
    await page.getByRole('button', { name: 'Mời thêm' }).click();
    const email = 'ban.dong.hanh@tripgenie.local';
    const form = page.locator('form').filter({ has: page.locator('input[type="email"]') });
    await slowType(form.locator('input[type="email"]'), email);
    const invitation = page.waitForRequest(req => req.method() === 'POST' &&
      req.url().endsWith(`/itineraries/${MOCK_ITINERARY_ID}/invitations`));
    await form.locator('button[type="submit"]').click();
    expect((await invitation).postDataJSON()).toEqual({ email });
    await expect(page.getByText('Đã gửi lời mời thành công!')).toBeVisible();

    await page.goto('/notifications', { waitUntil: 'domcontentloaded' });
    await expect(page.getByText('Bạn chưa có thông báo nào')).toBeVisible();
  });
});
