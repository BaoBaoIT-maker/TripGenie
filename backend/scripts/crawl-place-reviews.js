/**
 * Crawl 2-3 real external reviews (prioritizing reviews with photos) + amenities
 * from existing Google Maps URLs in `place_sources.external_url` and store them
 * in `place_sources.raw_data` (zero DB migration, keeps `place_reviews` strictly UGC).
 *
 * Usage:
 *   node scripts/crawl-place-reviews.js --area=33 --limit=5 --headless
 *   node scripts/crawl-place-reviews.js --area=33 --limit=195 --headless
 */

require('dotenv').config();
const path = require('path');
const { Client } = require('pg');
const { chromium } = require('playwright');
const { getBravePath } = require('../src/modules/crawler/config');

const CRAWL_CONFIG = {
  DEFAULT_AREA_ID: 33, // TP. Hồ Chí Minh
  DEFAULT_LIMIT: 5,
  MAX_REVIEWS_PER_PLACE: 3,
  MAX_IMAGES_PER_REVIEW: 3,
  MAX_AMENITIES_PER_PLACE: 12,
  MIN_MEANINGFUL_COMMENT_CHARS: 15,
  PAGE_TIMEOUT_MS: 25_000,
  TAB_WAIT_MS: 2_200,
  MIN_DELAY_MS: 2_000,
  MAX_DELAY_MS: 3_800,
  LOGIN_WAIT_TIMEOUT_MS: 180_000,
  LOGIN_POLL_INTERVAL_MS: 3_000,
  IMAGE_SIZE_SUFFIX: '=w800-h600-k-no',
  PROFILE_DIR: path.resolve(__dirname, '../.playwright-google-profile'),
};

function parseArgs(argv) {
  let areaId = CRAWL_CONFIG.DEFAULT_AREA_ID;
  let limit = CRAWL_CONFIG.DEFAULT_LIMIT;
  const headless = argv.includes('--headless');
  const dryRun = argv.includes('--dry-run');

  for (const arg of argv) {
    if (arg.startsWith('--area=')) {
      const n = Number(arg.slice('--area='.length));
      if (Number.isInteger(n) && n > 0) areaId = n;
    } else if (arg.startsWith('--limit=')) {
      const n = Number(arg.slice('--limit='.length));
      if (Number.isInteger(n) && n > 0) limit = n;
    }
  }
  return { areaId, limit, headless, dryRun };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function randomDelay() {
  const span = CRAWL_CONFIG.MAX_DELAY_MS - CRAWL_CONFIG.MIN_DELAY_MS;
  return CRAWL_CONFIG.MIN_DELAY_MS + Math.floor(Math.random() * span);
}

function normalizeGoogleImageUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const cleaned = rawUrl.replace(/^url\(["']?/, '').replace(/["']?\)$/, '').trim();
  if (!cleaned.startsWith('http')) return null;
  if (!cleaned.includes('googleusercontent.com')) return null;
  if (cleaned.includes('=s') || cleaned.includes('=w')) {
    return cleaned.replace(/=[a-zA-Z0-9_-]+$/, CRAWL_CONFIG.IMAGE_SIZE_SUFFIX);
  }
  return `${cleaned}${CRAWL_CONFIG.IMAGE_SIZE_SUFFIX}`;
}

async function clickTabByPattern(page, regex) {
  const tabs = page.locator('button[role="tab"]');
  const count = await tabs.count();
  for (let i = 0; i < count; i++) {
    const tab = tabs.nth(i);
    const label = (
      (await tab.innerText().catch(() => '')) ||
      (await tab.getAttribute('aria-label').catch(() => '')) ||
      ''
    ).trim();
    if (regex.test(label)) {
      await tab.evaluate((el) => el.click());
      return true;
    }
  }
  return false;
}

async function hasReviewsTab(page) {
  const tabs = page.locator('button[role="tab"]');
  const count = await tabs.count();
  for (let i = 0; i < count; i++) {
    const tab = tabs.nth(i);
    const label = (
      (await tab.innerText().catch(() => '')) ||
      (await tab.getAttribute('aria-label').catch(() => '')) ||
      ''
    ).trim();
    if (/đánh giá|reviews/i.test(label)) return true;
  }
  return false;
}

async function ensureSignedInReviewsVisible(page, placeUrl) {
  if (await hasReviewsTab(page)) return true;

  console.log(
    '\n[LOGIN REQUIRED] Google Maps dang an tab Danh gia. Vui long dang nhap tai khoan Google trong cua so trinh duyet vua mo (cho toi da 3 phut)...',
  );
  const deadline = Date.now() + CRAWL_CONFIG.LOGIN_WAIT_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await sleep(CRAWL_CONFIG.LOGIN_POLL_INTERVAL_MS);
    const currentUrl = page.url();
    if (currentUrl.includes('google.com/maps/place') && (await hasReviewsTab(page))) {
      console.log('[LOGIN OK] Da thay tab Danh gia, tiep tuc cao du lieu!');
      return true;
    }
    if (
      !currentUrl.includes('accounts.google.com') &&
      !currentUrl.includes('google.com/maps/place')
    ) {
      await page
        .goto(placeUrl, { waitUntil: 'domcontentloaded', timeout: CRAWL_CONFIG.PAGE_TIMEOUT_MS })
        .catch(() => null);
      await sleep(CRAWL_CONFIG.TAB_WAIT_MS);
      if (await hasReviewsTab(page)) {
        console.log('[LOGIN OK] Da dang nhap xong, tiep tuc cao du lieu!');
        return true;
      }
    }
  }
  return false;
}

async function extractReviewsFromPage(page) {
  const clicked = await clickTabByPattern(page, /đánh giá|reviews/i);
  if (!clicked) return [];

  await page.waitForSelector('div[data-review-id]', { timeout: 6000 }).catch(() => null);
  await sleep(1000);

  // Light scroll inside review container to load ~8-10 reviews
  await page.evaluate(() => {
    const scrollable =
      document.querySelector('div.m6QErb.DxyBCb.kA9KIf.dS8AEf') ||
      document.querySelector('div[role="main"] div.m6QErb[tabindex="-1"]');
    if (scrollable) {
      scrollable.scrollTop = scrollable.scrollHeight * 0.6;
    }
  });
  await sleep(900);

  // Expand truncated review text ("Thêm" / "See more")
  await page.evaluate(() => {
    const moreBtns = Array.from(
      document.querySelectorAll(
        'button.w8nwRe, button[aria-label*="Xem thêm" i], button[aria-label*="See more" i]',
      ),
    );
    for (const btn of moreBtns.slice(0, 12)) {
      try {
        btn.click();
      } catch {}
    }
  });
  await sleep(400);

  const rawReviews = await page.evaluate((maxImagesPerReview) => {
    const cards = Array.from(document.querySelectorAll('div[data-review-id]'));
    const seenIds = new Set();
    const results = [];

    for (const card of cards) {
      const reviewId = card.getAttribute('data-review-id');
      if (!reviewId || seenIds.has(reviewId)) continue;
      seenIds.add(reviewId);

      const authorEl = card.querySelector('.d4r55, button[data-href*="/maps/contrib/"] div');
      const authorName = (authorEl?.textContent || '').trim();

      const starEl = card.querySelector('[aria-label*="sao" i], [aria-label*="star" i]');
      const starAria = starEl?.getAttribute('aria-label') || '';
      const starMatch = starAria.match(/(\d+(?:[.,]\d+)?)/);
      const rating = starMatch
        ? Math.min(5, Math.max(1, Math.round(parseFloat(starMatch[1].replace(',', '.')))))
        : 0;

      const timeEl = card.querySelector('.rsqaWe');
      const relativeTime = (timeEl?.textContent || '').trim();

      const textEl = card.querySelector('.wiI7pd');
      const comment = (textEl?.textContent || '').trim();

      const photoBtns = Array.from(
        card.querySelectorAll('button.Tya61d, button[data-photo-index]'),
      );
      const images = [];
      for (const btn of photoBtns) {
        if (images.length >= maxImagesPerReview) break;
        const bg =
          btn.style?.backgroundImage || window.getComputedStyle(btn).backgroundImage || '';
        if (bg && bg !== 'none') {
          images.push(bg);
        }
      }

      if (!authorName || !rating) continue;
      results.push({ authorName, rating, comment, relativeTime, images });
    }
    return results;
  }, CRAWL_CONFIG.MAX_IMAGES_PER_REVIEW);

  const normalized = rawReviews.map((r) => ({
    authorName: r.authorName,
    rating: r.rating,
    comment: r.comment,
    relativeTime: r.relativeTime || null,
    images: r.images.map(normalizeGoogleImageUrl).filter(Boolean),
    source: 'google_maps',
  }));

  // Prioritize: has images + meaningful text -> has images -> meaningful text -> rating
  normalized.sort((a, b) => {
    const aHasImg = a.images.length > 0 ? 1 : 0;
    const bHasImg = b.images.length > 0 ? 1 : 0;
    if (bHasImg !== aHasImg) return bHasImg - aHasImg;

    const aHasText = a.comment.length >= CRAWL_CONFIG.MIN_MEANINGFUL_COMMENT_CHARS ? 1 : 0;
    const bHasText = b.comment.length >= CRAWL_CONFIG.MIN_MEANINGFUL_COMMENT_CHARS ? 1 : 0;
    if (bHasText !== aHasText) return bHasText - aHasText;

    return b.rating - a.rating || b.comment.length - a.comment.length;
  });

  return normalized
    .filter((r) => r.comment.length > 0 || r.images.length > 0)
    .slice(0, CRAWL_CONFIG.MAX_REVIEWS_PER_PLACE);
}

async function extractAmenitiesFromPage(page) {
  const clicked = await clickTabByPattern(page, /giới thiệu|about/i);
  if (!clicked) return [];
  await page.waitForSelector('div[role="region"] li, div.iP2t7d li', { timeout: 3500 }).catch(() => null);
  await sleep(600);

  const items = await page.evaluate((maxAmenities) => {
    const results = [];
    const seen = new Set();
    const nodes = Array.from(document.querySelectorAll('div[role="region"] li, div.iP2t7d li'));
    for (const li of nodes) {
      if (results.length >= maxAmenities) break;
      const aria = (
        li.getAttribute('aria-label') ||
        li.querySelector('[aria-label]')?.getAttribute('aria-label') ||
        ''
      ).trim();
      const text = (li.textContent || '').replace(/\s+/g, ' ').trim();
      const label = text || aria;
      if (!label || label.length < 2 || label.length > 50) continue;
      if (/^(không có|không |no )/i.test(aria) || /^(không có|không |no )/i.test(label)) continue;
      const clean = label.replace(/^[^\p{L}\p{N}]+/u, '').trim();
      if (!clean || seen.has(clean.toLowerCase())) continue;
      seen.add(clean.toLowerCase());
      results.push(clean);
    }
    return results;
  }, CRAWL_CONFIG.MAX_AMENITIES_PER_PLACE);

  return items;
}

async function main() {
  const { areaId, limit, headless, dryRun } = parseArgs(process.argv.slice(2));
  console.log(
    `[CRAWL-REVIEWS] areaId=${areaId}, limit=${limit}, headless=${headless}, dryRun=${dryRun}`,
  );

  const db = new Client({
    connectionString: process.env.DATABASE_URL,
    ssl: { rejectUnauthorized: false },
  });
  await db.connect();

  const { rows: targets } = await db.query(
    `
    SELECT ps.id AS source_id, p.id AS place_id, p.name, p.review_count, ps.external_url
    FROM places p
    JOIN place_sources ps ON ps.place_id = p.id
    WHERE p.area_id = $1
      AND p.status = 'ACTIVE'
      AND p.deleted_at IS NULL
      AND ps.provider = 'google_maps'
      AND ps.external_url IS NOT NULL
      AND (
        ps.raw_data IS NULL
        OR jsonb_array_length(COALESCE(ps.raw_data->'externalReviews', '[]'::jsonb)) = 0
      )
    ORDER BY p.review_count DESC NULLS LAST, p.rating_avg DESC NULLS LAST
    LIMIT $2
    `,
    [areaId, limit],
  );

  console.log(`[CRAWL-REVIEWS] Found ${targets.length} places to crawl.`);
  if (targets.length === 0) {
    await db.end();
    return;
  }

  const bravePath = typeof getBravePath === 'function' ? getBravePath() : undefined;
  const context = await chromium.launchPersistentContext(CRAWL_CONFIG.PROFILE_DIR, {
    ...(bravePath ? { executablePath: bravePath } : {}),
    headless,
    locale: 'vi-VN',
    viewport: { width: 1280, height: 900 },
  });
  const page = context.pages()[0] || (await context.newPage());

  // Block heavy fonts/media to speed up navigation
  await page.route('**/*', (route) => {
    const type = route.request().resourceType();
    if (type === 'font' || type === 'media') return route.abort();
    return route.continue();
  });

  let succeeded = 0;
  let withPhotoReviews = 0;
  let failed = 0;

  try {
    for (let i = 0; i < targets.length; i++) {
      const target = targets[i];
      const url = target.external_url.includes('hl=')
        ? target.external_url
        : `${target.external_url}${target.external_url.includes('?') ? '&' : '?'}hl=vi`;

      try {
        await page.goto(url, {
          waitUntil: 'domcontentloaded',
          timeout: CRAWL_CONFIG.PAGE_TIMEOUT_MS,
        });
        await sleep(CRAWL_CONFIG.TAB_WAIT_MS);

        const currentUrl = page.url();
        if (currentUrl.includes('/sorry/') || currentUrl.includes('consent.google.com')) {
          console.error(
            `[BLOCKED] Google gate/CAPTCHA detected at ${currentUrl}. Stopping immediately.`,
          );
          break;
        }

        if (i === 0 && !headless) {
          const ok = await ensureSignedInReviewsVisible(page, url);
          if (!ok) {
            console.error('[TIMEOUT] Het thoi gian cho dang nhap Google (3 phut). Dung script.');
            break;
          }
        }

        const externalReviews = await extractReviewsFromPage(page);
        const amenities = await extractAmenitiesFromPage(page);

        const hasPhoto = externalReviews.some((r) => r.images.length > 0);
        if (hasPhoto) withPhotoReviews++;

        const payload = {
          externalReviews,
          amenities,
          crawledAt: new Date().toISOString(),
        };

        if (!dryRun) {
          await db.query(
            `UPDATE place_sources SET raw_data = $1::jsonb, last_synced_at = NOW() WHERE id = $2`,
            [JSON.stringify(payload), target.source_id],
          );
        }

        succeeded++;
        console.log(
          `[${i + 1}/${targets.length}] OK "${target.name}" | reviews=${externalReviews.length} (withImg=${externalReviews.filter((r) => r.images.length > 0).length}) | amenities=${amenities.length}`,
        );
      } catch (err) {
        failed++;
        console.warn(`[${i + 1}/${targets.length}] FAIL "${target.name}": ${err.message}`);
      }

      if (i < targets.length - 1) {
        await sleep(randomDelay());
      }
    }
  } finally {
    await context.close();
    await db.end();
  }

  console.log(
    `[CRAWL-REVIEWS] DONE: succeeded=${succeeded}, withPhotoReviews=${withPhotoReviews}, failed=${failed}`,
  );
}

main().catch((err) => {
  console.error('[CRAWL-REVIEWS] Fatal error:', err);
  process.exit(1);
});
