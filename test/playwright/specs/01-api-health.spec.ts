import { expect, test } from '@playwright/test';

test('Kiểm tra Backend API health, categories & travel areas trả về 200 OK', async ({ request }) => {
  const health = await request.get('/api/v1/health');
  expect(health.status()).toBe(200);

  const categories = await request.get('/api/v1/places/categories');
  expect(categories.status()).toBe(200);
  const catBody = await categories.json();
  const catList = catBody?.data ?? catBody;
  expect(Array.isArray(catList)).toBe(true);
  expect(catList.length).toBeGreaterThan(0);

  const areas = await request.get('/api/v1/places/travel-areas');
  expect(areas.status()).toBe(200);
  const areaBody = await areas.json();
  const areaList = areaBody?.data ?? areaBody;
  expect(Array.isArray(areaList)).toBe(true);
  expect(areaList.length).toBeGreaterThan(0);
});
