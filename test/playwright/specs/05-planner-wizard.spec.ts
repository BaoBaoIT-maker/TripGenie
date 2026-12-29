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
  totalDays: 2,
  partySize: 2,
  pace: 'RELAXED',
  budgetLevel: 'HIGH',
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
          notes: 'Dạo bộ ven hồ và thưởng thức cà phê sáng trong không khí se lạnh',
          latitude: 11.9416,
          longitude: 108.4423,
          address: 'Phường 1, Thành phố Đà Lạt, Lâm Đồng',
          imageUrl: null,
          categoryName: 'Tham quan & Cảnh đẹp',
          distanceToNextKm: 1.5,
          durationToNextMinutes: 8,
          travelModeToNext: 'CAR',
          ratingAvg: 4.8,
          reviewCount: 410,
          estimatedCost: 150_000,
        },
        {
          id: 'act-2',
          placeId: '00000000-0000-4000-8000-000000000202',
          placeName: 'Quảng trường Lâm Viên',
          startTime: '16:30',
          endTime: '18:30',
          durationMinutes: 120,
          visitOrder: 2,
          notes: 'Check-in nụ hoa Atiso và ngắm hoàng hôn trung tâm Đà Lạt',
          latitude: 11.9403,
          longitude: 108.4452,
          address: 'Đường Trần Quốc Toản, Phường 10, Đà Lạt',
          imageUrl: null,
          categoryName: 'Biểu tượng thành phố',
          distanceToNextKm: null,
          durationToNextMinutes: null,
          travelModeToNext: null,
          ratingAvg: 4.9,
          reviewCount: 520,
          estimatedCost: 200_000,
        },
      ],
    },
    {
      dayNumber: 2,
      lodging: null,
      activities: [
        {
          id: 'act-3',
          placeId: '00000000-0000-4000-8000-000000000203',
          placeName: 'Đồi chè Cầu Đất',
          startTime: '06:30',
          endTime: '09:30',
          durationMinutes: 180,
          visitOrder: 1,
          notes: 'Săn mây sáng sớm và ngắm đồi chè xanh mướt',
          latitude: 11.8327,
          longitude: 108.5453,
          address: 'Xuân Trường, Thành phố Đà Lạt, Lâm Đồng',
          imageUrl: null,
          categoryName: 'Thiên nhiên & Săn mây',
          distanceToNextKm: null,
          durationToNextMinutes: null,
          travelModeToNext: null,
          ratingAvg: 4.8,
          reviewCount: 380,
          estimatedCost: 180_000,
        },
      ],
    },
  ],
  members: [],
  memberCount: 1,
};

test('Mở trang /planner, đổi sang tuyến Đà Nẵng → Đà Lạt và hiển thị lịch trình hoàn chỉnh', async ({
  page,
}) => {
  await setupMockAuth(page);
  const futureDate = (days: number) => {
    const date = new Date();
    date.setUTCDate(date.getUTCDate() + days);
    return date.toISOString().slice(0, 10);
  };
  const startDate = futureDate(7);
  const endDate = futureDate(8);
  const itinerary = { ...MOCK_ITINERARY, startDate, endDate };

  await page.route('**/api/v1/itineraries**', async (route) => {
    const url = route.request().url();
    const method = route.request().method();

    if (method === 'POST' && url.includes('/itineraries/generate')) {
      await route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({ statusCode: 201, success: true, data: itinerary }),
      });
      return;
    }

    if (url.includes(`/itineraries/${MOCK_ITINERARY_ID}`)) {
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
        body: JSON.stringify({ statusCode: 200, success: true, data: itinerary }),
      });
      return;
    }

    if (method === 'GET') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ statusCode: 200, success: true, data: [] }),
      });
      return;
    }

    await route.continue();
  });

  await page.goto('/planner', { waitUntil: 'domcontentloaded' });
  await expect(
    page.getByRole('button', { name: /Tài khoản cá nhân|Account/i }).first(),
  ).toBeVisible({ timeout: 15000 });

  const createBtn = page
    .getByRole('button', { name: /Tạo chuyến đi mới|Tạo lịch trình|Lập kế hoạch|Create/i })
    .first();
  await expect(createBtn).toBeVisible({ timeout: 10000 });
  await createBtn.click();

  const dialog = page.locator('[role="dialog"]').first();
  await expect(dialog).toBeVisible({ timeout: 10000 });

  // Đổi điểm đi mặc định (TP. Hồ Chí Minh) -> Đà Nẵng
  const originInput = dialog.getByPlaceholder(/Điểm đi|Origin/i).first();
  await slowType(originInput, 'Đà Nẵng');

  // Đổi điểm đến mặc định (Đà Nẵng) -> Đà Lạt
  const destInput = dialog.getByPlaceholder(/Điểm đến|Destination/i).first();
  await slowType(destInput, 'Đà Lạt');

  // Đóng dropdown gợi ý bằng cách bấm vào tiêu đề modal
  await dialog.getByRole('heading').first().click();

  const startDateInput = dialog.locator('#wizard-start-date');
  await startDateInput.fill(startDate);
  const endDateInput = dialog.locator('#wizard-end-date');
  await endDateInput.fill(endDate);

  // Đổi số người: 1 người -> 2 người
  const increasePartyBtn = dialog.getByRole('button', { name: 'Tăng số người' }).first();
  await increasePartyBtn.click();

  // Đổi phương tiện di chuyển mặc định (Máy bay) -> Xe khách
  const busBtn = dialog.getByRole('button', { name: /Xe khách|Bus/i }).first();
  await busBtn.click();

  // Đổi di chuyển nội thành mặc định (Thuê xe máy) -> Taxi / Xe du lịch
  const taxiBtn = dialog.getByRole('button', { name: /Taxi/i }).first();
  await taxiBtn.scrollIntoViewIfNeeded();
  await taxiBtn.click();

  // Đổi ngân sách mặc định (Tiêu chuẩn) -> Sang trọng
  const luxuryBtn = dialog.getByRole('button', { name: /Sang trọng|Luxury/i }).first();
  await luxuryBtn.scrollIntoViewIfNeeded();
  await luxuryBtn.click();

  // Đổi nhịp độ mặc định (Cân bằng) -> Thư thả
  const relaxedRadio = dialog.getByRole('radio', { name: /Thư thả|Relaxed/i }).first();
  await relaxedRadio.click();

  // Chọn thêm phong cách trải nghiệm mới (Chữa lành & Chill)
  const chillStyleBtn = dialog.getByRole('button', { name: /Chữa lành & Chill|Chill/i }).first();
  await chillStyleBtn.scrollIntoViewIfNeeded();
  await chillStyleBtn.click();

  const customNoteInput = dialog.getByPlaceholder(/Yêu cầu riêng/);
  await customNoteInput.scrollIntoViewIfNeeded();
  await slowType(customNoteInput, 'Ưu tiên săn mây đồi chè Cầu Đất và quán cà phê view rừng thông');

  const submitBtn = dialog.locator('button[type="submit"]').first();
  await expect(submitBtn).toBeVisible({ timeout: 5000 });
  const generated = page.waitForRequest('**/itineraries/generate');
  await submitBtn.click();
  expect((await generated).postDataJSON()).toMatchObject({
    originCity: 'Đà Nẵng', destinationCity: 'Đà Lạt', startDate, endDate,
    transitMode: 'SLEEPER_BUS', intracityMode: 'TAXI_CAR', partySize: 2,
    pace: 'RELAXED', budgetLevel: 'HIGH', travelStyles: expect.arrayContaining(['Chữa lành & Chill']),
    customPrompt: expect.stringContaining('Cầu Đất'),
  });

  await expect(page).toHaveURL(new RegExp(`/itineraries/${MOCK_ITINERARY_ID}`), {
    timeout: 15000,
  });

  await expect(page.getByText('Khám phá Đà Lạt 2N1Đ').first()).toBeVisible({ timeout: 15000 });
  await expect(page.getByText('Hồ Xuân Hương').first()).toBeVisible({ timeout: 10000 });
  await expect(page.getByText('Quảng trường Lâm Viên').first()).toBeVisible({ timeout: 10000 });

  const day2Tab = page.getByRole('button', { name: /Ngày 2|Day 2/i }).first();
  await day2Tab.click();
  await expect(page.getByText('Đồi chè Cầu Đất').first()).toBeVisible({ timeout: 10000 });
});
