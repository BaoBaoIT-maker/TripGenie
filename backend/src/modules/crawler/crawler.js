/**
 * Bộ điều phối cào dữ liệu Google Maps ĐA TỈNH THÀNH với cơ chế KIỂM TRA CHẤT LƯỢNG & CÀO BÙ TỰ ĐỘNG
 * Hỗ trợ quy mô 1.000+ địa điểm, dọn dẹp RAM tự động và cuộn feed động
 * Đường dẫn: backend/src/modules/crawler/crawler.js
 */
const { chromium } = require('playwright');
const { getBravePath, getProvinceConfig, getTopicsForProvince, generateBroadQueries } = require('./config');
const { normalizeSlug, mapCategory, getPriceInfo } = require('./category-mapper');
const { generateEditorialContent } = require('./editorial-generator');
const { extractPlaceDetails, extractCoordinates } = require('./extractor');
const { savePlaces } = require('./storage');

function hasSpecificDistrictOrSubArea(query, provinceConfig) {
  const qLower = query.toLowerCase();
  if (/(^|\s)(quận|quan|q\.|huyện|huyen|h\.|thị xã|thi xa|phường|phuong|xã|xa|thị trấn|thi tran)\s*\S+/i.test(qLower)) {
    return true;
  }
  const districts = provinceConfig.districts || [];
  return districts.some((d) => qLower.includes(d.toLowerCase()));
}

function hasProvinceMention(query, provinceConfig) {
  const qLower = query.toLowerCase();
  const candidates = [
    provinceConfig.city,
    provinceConfig.name,
    provinceConfig.areaName,
    ...(provinceConfig.key === 'HCMC' ? ['hcm', 'tphcm', 'sài gòn', 'saigon', 'hồ chí minh'] : []),
    ...(provinceConfig.key === 'LAMDONG' ? ['đà lạt', 'da lat', 'lâm đồng'] : []),
    ...(provinceConfig.key === 'DANANG' ? ['đà nẵng', 'da nang'] : []),
    ...(provinceConfig.key === 'ANGIANG' ? ['an giang', 'long xuyên', 'châu đốc'] : []),
  ].filter(Boolean);
  return candidates.some((c) => qLower.includes(c.toLowerCase()));
}

async function createOptimizedPage(context) {
  const page = await context.newPage();

  // TỐI ƯU HIỆU NĂNG: Chặn tracking, telemetry, fonts, media phụ
  // Giúp Google Maps tải nhanh gấp 2 - 3 lần, tiết kiệm RAM
  await page.route('**/*', (route) => {
    const url = route.request().url();
    const type = route.request().resourceType();

    if (
      url.includes('google-analytics.com') ||
      url.includes('googletagmanager.com') ||
      url.includes('play.google.com/log') ||
      url.includes('stats.g.doubleclick.net') ||
      type === 'font' ||
      type === 'media'
    ) {
      return route.abort();
    }
    return route.continue();
  });

  return page;
}

async function scrapePlacesForQuery(page, query, topicKey, maxPlacesForQuery, globalState, options = {}) {
  if (globalState.currentCount >= globalState.targetTotal) return [];
  if (options.isCancelRequested && (await options.isCancelRequested())) return [];

  const searchUrl = `https://www.google.com/maps/search/${encodeURIComponent(query)}/${globalState.province.coords}`;
  const logMsg = `\n🔍 Đang tìm kiếm: "${query}"...`;
  console.log(logMsg);
  if (options.onLog) await options.onLog(logMsg).catch(() => {});

  try {
    await page.goto(searchUrl, { waitUntil: 'domcontentloaded', timeout: 25000 });
    // Chờ kết quả xuất hiện linh hoạt thay vì ngủ cứng
    await page.waitForSelector('a[href*="/maps/place/"], div[role="feed"]', { timeout: 6000 }).catch(() => null);

    // CUỘN DANH SÁCH THẬT BẰNG MOUSE WHEEL (Kích hoạt lazy loading của Google Maps)
    const scrollTimes = globalState.scrollTimes || 3;
    const feed = await page.$('div[role="feed"], div[aria-label*="Kết quả"]');
    if (feed) {
      const box = await feed.boundingBox();
      if (box) {
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        for (let i = 0; i < scrollTimes; i++) {
          if (options.isCancelRequested && (await options.isCancelRequested())) return [];
          await page.mouse.wheel(0, 3500);
          await page.waitForTimeout(1000);
        }
      }
    }
  } catch (err) {
    if (options.isWorker && err.name !== 'TimeoutError') throw err;
    const warnMsg = `  ⚠️ Timeout khi tải trang tìm kiếm: ${err.message}`;
    console.warn(warnMsg);
    if (options.onLog) await options.onLog(warnMsg).catch(() => {});
    return [];
  }

  // Lấy toàn bộ danh sách liên kết địa điểm xuất hiện trong feed
  const placeLinks = await page.evaluate(() => {
    const anchors = Array.from(document.querySelectorAll('a[href*="/maps/place/"]'));
    const unique = [];
    const seen = new Set();
    for (const a of anchors) {
      const name = a.getAttribute('aria-label') || '';
      if (name && !seen.has(name)) {
        seen.add(name);
        unique.push({ name, href: a.href });
      }
    }
    return unique;
  });

  const available = placeLinks.filter(p => !globalState.seenNames.has(p.name.toLowerCase().trim()));
  const statsMsg = `  📋 Tìm thấy ${placeLinks.length} kết quả (${available.length} quán mới). Cần lấy tối đa ${maxPlacesForQuery} quán đạt chuẩn.`;
  console.log(statsMsg);
  if (options.onLog) await options.onLog(statsMsg).catch(() => {});

  const results = [];
  let candidateIndex = 0;

  // VÒNG LẶP CÀO BÙ: Lấy cho đến khi đủ số lượng đạt chuẩn hoặc hết ứng viên
  while (results.length < maxPlacesForQuery && candidateIndex < available.length) {
    if (globalState.currentCount >= globalState.targetTotal) break;
    if (options.isCancelRequested && (await options.isCancelRequested())) break;

    const item = available[candidateIndex];
    candidateIndex++;

    const checkMsg = `  ➡️ [${results.length + 1}/${maxPlacesForQuery}] Đang kiểm tra: "${item.name}"...`;
    console.log(checkMsg);
    if (options.onLog) await options.onLog(checkMsg).catch(() => {});

    let persisting = false;
    try {
      await page.goto(item.href, { waitUntil: 'domcontentloaded', timeout: 25000 });

      // Chờ h1 hoặc tiêu đề địa điểm hiển thị
      let h1Found = await page.waitForSelector('h1.fontHeadlineLarge, h1', { timeout: 6000 }).catch(() => null);

      let currentUrl = page.url();
      // Chỉ kích hoạt fallback khi link thật sự bị redirect sang bản đồ rỗng
      const isBlankMap = currentUrl.includes('/place//@') || (!currentUrl.includes('/maps/place/') && !h1Found);

      if (isBlankMap) {
        console.log(`     ⚠️ Link bị chuyển hướng bản đồ trống. Thử tìm kiếm trực tiếp bằng tên quán...`);
        const fallbackSearchUrl = `https://www.google.com/maps/search/${encodeURIComponent(item.name + ' ' + globalState.province.city)}`;
        await page.goto(fallbackSearchUrl, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await page.waitForTimeout(1000);

        // Nếu Google Maps hiển thị danh sách kết quả, click vào kết quả đầu tiên để mở chi tiết địa điểm
        if (!page.url().includes('/maps/place/')) {
          const firstCard = await page.$('a[href*="/maps/place/"]');
          if (firstCard) {
            await firstCard.click();
            h1Found = await page.waitForSelector('h1.fontHeadlineLarge, h1', { timeout: 5000 }).catch(() => null);
          }
        }
      }

      // Đợi ảnh địa điểm thực sự gắn vào DOM (tránh match nhầm avatar/icon nhỏ)
      await page
        .waitForSelector(
          'button[jsaction*="heroHeaderImage"] img[src*="googleusercontent.com"], button[jsaction*="photo"] img[src*="googleusercontent.com"], div[role="region"] button img[src*="googleusercontent.com"]',
          { timeout: 5500 },
        )
        .catch(() => null);

      // Bóc tách DOM
      const details = await extractPlaceDetails(page);
      const coords = extractCoordinates(page.url());

      // =========================================================================
      // 🛡️ CƠ CHẾ KIỂM TRA CHẤT LƯỢNG (QUALITY GATE)
      // =========================================================================
      const hasRealPhoto = details.photos && details.photos.length > 0;
      const hasValidName = (details.name || item.name).trim().length > 1;

      // LỌC CHẤT LƯỢNG CAO: Loại bỏ nhà riêng, quán ảo 0 review hoặc ảnh tự sướng cá nhân
      const isReputablePlace = (details.reviewCount && details.reviewCount >= 2) || (details.ratingAvg && details.ratingAvg >= 3.0);

      if (!hasRealPhoto || !hasValidName || !isReputablePlace) {
        const reason = !hasRealPhoto ? 'Chưa nạp kịp ảnh HD' : (!isReputablePlace ? '0 review/quán ảo' : 'Tên không hợp lệ');
        const skipMsg = `     ❌ [BỎ QUA & CÀO BÙ] "${item.name}" không đạt chuẩn (${reason}). Đang cào bù quán uy tín khác...`;
        console.log(skipMsg);
        if (options.onLog) await options.onLog(skipMsg).catch(() => {});
        continue;
      }

      // ĐẠT CHUẨN: Chuẩn hóa đối tượng
      const placeName = details.name || item.name;
      const catInfo = mapCategory(details.categoryName, topicKey, placeName);
      const slug = normalizeSlug(placeName);
      const priceInfo = getPriceInfo(catInfo.categorySlug, details.rawPriceText);
      const editorial = generateEditorialContent(
        placeName,
        catInfo.categorySlug,
        details.ratingAvg,
        globalState.province.areaName || globalState.province.name,
      );

      const placeObj = {
        id: `${globalState.province.key.toLowerCase()}-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
        slug: slug,
        name: placeName,
        tagline: editorial.tagline,

        categoryId: catInfo.categoryId,
        categorySlug: catInfo.categorySlug,
        categoryName: catInfo.categoryName,
        category: catInfo.frontendCat,
        categoryLabel: catInfo.categoryName,
        areaId: globalState.province.areaId,
        areaSlug: globalState.province.slug,
        areaName: globalState.province.areaName,
        city: globalState.province.city,

        address: details.address || `${globalState.province.name}, Việt Nam`,
        latitude: coords.lat,
        longitude: coords.lng,
        phone: details.phone,
        website: details.website,
        googleMapsUrl: page.url(),

        rating: details.ratingAvg || 0,
        ratingAvg: details.ratingAvg || 0,
        reviewCount: details.reviewCount || 0,

        priceLevel: priceInfo.priceLevel,
        priceRangeText: priceInfo.priceRangeText,
        openingHoursText: details.openingHoursText,
        openingHours: {
          rawText: details.openingHoursText,
          open: '07:00',
          close: '22:30',
        },

        description: `Địa điểm nổi bật tại ${globalState.province.areaName} thuộc danh mục ${catInfo.categoryName}. Sở hữu điểm đánh giá ${details.ratingAvg ? details.ratingAvg + '⭐' : 'mới'} trên Google Maps với ${details.reviewCount || 0} lượt đánh giá từ du khách.`,
        whyGo: editorial.whyGo,
        tips: editorial.tips,
        suggestedDuration: editorial.suggestedDuration,
        suitableFor: editorial.suitableFor,
        styles: editorial.styles,

        coverImage: details.photos[0],
        photos: details.photos,
        images: details.photos,
        imageCount: details.photos.length,

        tags: [catInfo.categoryName, globalState.province.name, catInfo.frontendCat],
        topic: topicKey,
        approved: true,
      };

      const passMsg = `     ✅ [ĐẠT CHUẨN ${globalState.currentCount}/${globalState.targetTotal}] ${placeObj.name} | ${details.ratingAvg ? details.ratingAvg + '⭐' : 'Mới'} (${details.reviewCount} reviews) | ${details.photos.length} ảnh HD`;
      console.log(passMsg);
      if (options.onLog) await options.onLog(passMsg).catch(() => {});

      // Trích xuất sourceKey ổn định
      let sourceKey = null;
      if (placeObj.googleMapsUrl) {
        const idMatch = placeObj.googleMapsUrl.match(/!1s([^!&]+)/);
        if (idMatch) sourceKey = idMatch[1];
      }
      if (!sourceKey) {
        sourceKey = `${placeObj.slug}-${Math.round(placeObj.latitude * 1000)}-${Math.round(placeObj.longitude * 1000)}`;
      }
      if (globalState.seenSourceKeys.has(sourceKey)) continue;

      // Callback batch candidate đơn lẻ hoặc từng mục
      if (options.onCandidateBatch) {
        persisting = true;
        await options.onCandidateBatch([
          {
            sourceKey,
            rawData: placeObj,
          },
        ]);
      }
      globalState.seenNames.add(item.name.toLowerCase().trim());
      globalState.seenSourceKeys.add(sourceKey);
      globalState.currentCount++;
      results.push(placeObj);

      // Callback cập nhật tiến trình
      if (options.onProgress) {
        persisting = true;
        await options.onProgress({
          processed: globalState.currentCount,
          target: globalState.targetTotal,
          currentQuery: query,
        });
      }
    } catch (err) {
      if (persisting) throw err;
      const errPlaceMsg = `     ⚠️ Lỗi khi bóc tách ${item.name}: ${err.message}. Đang cào bù quán khác...`;
      console.warn(errPlaceMsg);
      if (options.onLog) await options.onLog(errPlaceMsg).catch(() => {});
    }
  }

  return results;
}

async function startCrawler(options = {}) {
  const bravePath = getBravePath();
  if (!bravePath) {
    const errorMsg = '❌ Không tìm thấy trình duyệt Brave trên máy của bạn!';
    console.error(errorMsg);
    if (options.isWorker) {
      throw new Error(errorMsg);
    }
    process.exit(1);
  }

  let targetProvince = options.province;
  // Tự động nhận diện tỉnh/thành từ từ khóa tùy chọn nếu người dùng không gõ --province
  if (!targetProvince && options.query) {
    const q = options.query.toLowerCase();
    if (q.includes('sài gòn') || q.includes('hcm') || q.includes('hồ chí minh') || q.includes('quận 1') || q.includes('quận 3') || q.includes('quận 7') || q.includes('thủ đức')) {
      targetProvince = 'HCMC';
    } else if (q.includes('đà lạt') || q.includes('lâm đồng') || q.includes('bảo lộc')) {
      targetProvince = 'LAMDONG';
    } else if (q.includes('an giang') || q.includes('long xuyên') || q.includes('châu đốc') || q.includes('tri tôn')) {
      targetProvince = 'ANGIANG';
    } else if (q.includes('đà nẵng') || q.includes('hải châu') || q.includes('sơn trà')) {
      targetProvince = 'DANANG';
    }
  }

  const provinceConfig = getProvinceConfig(targetProvince || 'DANANG');
  const topicsConfig = getTopicsForProvince(provinceConfig);

  const targetTotal = options.targetTotal || 200;
  const isHeadless = Boolean(options.headless);
  const isAppendMode = Boolean(options.append);
  const topicFilter = options.topic || 'ALL';

  let selectedTopics = [];
  const upperTopic = (topicFilter || 'ALL').toUpperCase();
  if (upperTopic === 'STAY' || upperTopic === 'HOTEL') selectedTopics = [topicsConfig.STAY];
  else if (upperTopic === 'FOOD') selectedTopics = [topicsConfig.FOOD];
  else if (upperTopic === 'CAFE') selectedTopics = [topicsConfig.CAFE];
  else if (upperTopic === 'SIGHTSEEING' || upperTopic === 'TOURISM') selectedTopics = [topicsConfig.SIGHTSEEING];
  else if (upperTopic === 'NIGHTLIFE') selectedTopics = [topicsConfig.NIGHTLIFE];
  else if (upperTopic === 'SHOPPING') selectedTopics = [topicsConfig.SHOPPING];
  else selectedTopics = Object.values(topicsConfig);

  // Tính số lần cuộn feed theo quy mô mục tiêu (Cuộn chuột sâu để Google nạp hàng trăm quán)
  const scrollTimes = targetTotal <= 200 ? 3 : (targetTotal <= 500 ? 5 : 8);

  const bannerLines = [
    '================================================================',
    `🦁 TRÌNH CÀO GOOGLE MAPS TRIPGENIE (MODULAR) - MỤC TIÊU: ${targetTotal} ĐỊA ĐIỂM`,
    '================================================================',
    `• Khu vực cào       : ${provinceConfig.areaName} (ID: ${provinceConfig.areaId})`,
    `• Tọa độ trung tâm  : ${provinceConfig.coords}`,
    `• Số lượng mục tiêu : ${targetTotal} địa điểm ĐẠT CHUẨN (Cào bù tự động)`,
    `• Chế độ hiển thị   : ${isHeadless ? 'Headless (Chạy ngầm)' : 'Bật cửa sổ Brave'}`,
  ];
  for (const line of bannerLines) {
    console.log(line);
    if (options.onLog) await options.onLog(line).catch(() => {});
  }

  const browser = await chromium.launch({
    executablePath: bravePath,
    headless: isHeadless,
  });

  const allScraped = [];

  try {
    const context = await browser.newContext({
      locale: 'vi-VN',
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      viewport: { width: 1280, height: 800 },
    });

    let page = await createOptimizedPage(context);

    const previousCandidates = options.previousCandidates || [];
    const globalState = {
      currentCount: previousCandidates.length,
      targetTotal: targetTotal,
      seenNames: new Set(previousCandidates.map((candidate) => candidate.rawData.name.toLowerCase().trim())),
      seenSourceKeys: new Set(previousCandidates.map((candidate) => candidate.sourceKey)),
      province: provinceConfig,
      scrollTimes: scrollTimes,
    };

    if (options.query) {
      const customQuery = options.query.trim();
      let customTopic = options.topic && options.topic !== 'ALL' ? options.topic : 'FOOD';
      const hasDistrict = hasSpecificDistrictOrSubArea(customQuery, provinceConfig);
      const hasProv = hasProvinceMention(customQuery, provinceConfig);

      // Cuộn sâu hơn khi cào theo 1 từ khóa để tối đa hóa số ứng viên
      globalState.scrollTimes = Math.max(globalState.scrollTimes, 6);

      // Mặc định gắn tên tỉnh/thành phố nếu người dùng chưa ghi trong từ khóa
      const primaryQuery = hasProv ? customQuery : `${customQuery} ${provinceConfig.city}`;
      const scopeLabel = hasDistrict ? 'Theo quận/huyện chỉ định' : `Toàn tỉnh (${provinceConfig.city})`;
      const initMsg = `\n🎯 CHẾ ĐỘ TỪ KHÓA TÙY CHỌN: "${primaryQuery}" | Phạm vi: ${scopeLabel} | Mục tiêu: ${targetTotal}`;
      console.log(initMsg);
      if (options.onLog) await options.onLog(initMsg).catch(() => {});

      const primaryPlaces = await scrapePlacesForQuery(page, primaryQuery, customTopic, targetTotal, globalState, options);
      allScraped.push(...primaryPlaces);

      // Mở rộng (Backfill) khi chưa đủ số lượng mục tiêu
      if (globalState.currentCount < globalState.targetTotal) {
        const districts = provinceConfig.districts || [];
        const topicFallbackQueries = (topicsConfig[customTopic]?.queries || []).concat(
          generateBroadQueries(customTopic, provinceConfig),
        );

        const expandQueries = hasDistrict
          ? [
              `quán ${primaryQuery}`,
              `tiệm ${primaryQuery}`,
              `${primaryQuery} ngon`,
              `${primaryQuery} nổi tiếng`,
              `${primaryQuery} sáng`,
              `${primaryQuery} tối`,
              `${primaryQuery} gần đây`,
              `${primaryQuery} bình dân`,
            ]
          : [
              ...districts.map((d) =>
                hasProv ? `${customQuery} ${d}` : `${customQuery} ${d} ${provinceConfig.city}`,
              ),
              `quán ${primaryQuery}`,
              `tiệm ${primaryQuery}`,
              `${primaryQuery} ngon`,
              `${primaryQuery} nổi tiếng`,
              `${primaryQuery} sáng`,
              `${primaryQuery} đêm`,
              `${primaryQuery} gần đây`,
              ...districts.map((d) =>
                hasProv ? `quán ${customQuery} ${d}` : `quán ${customQuery} ${d} ${provinceConfig.city}`,
              ),
              ...districts.map((d) =>
                hasProv ? `${customQuery} ngon ${d}` : `${customQuery} ngon ${d} ${provinceConfig.city}`,
              ),
              ...topicFallbackQueries,
            ];

        // Deduplicate danh sách truy vấn mở rộng
        const uniqueExpandQueries = Array.from(
          new Set(expandQueries.map((q) => q.trim()).filter((q) => q && q !== primaryQuery)),
        );

        if (uniqueExpandQueries.length > 0) {
          // Cuộn sâu hơn khi kích hoạt mở rộng để không bỏ sót quán ở cuối feed
          globalState.scrollTimes = Math.max(globalState.scrollTimes, 8);
          const expandMsg = `\n⚡ [KÍCH HOẠT MỞ RỘNG] Mới đạt ${globalState.currentCount}/${globalState.targetTotal}. Tự động cào bổ sung (tối đa ${uniqueExpandQueries.length} truy vấn)...`;
          console.log(expandMsg);
          if (options.onLog) await options.onLog(expandMsg).catch(() => {});

          for (const eQuery of uniqueExpandQueries) {
            if (globalState.currentCount >= globalState.targetTotal) break;
            if (options.isCancelRequested && (await options.isCancelRequested())) break;

            if (!page || page.isClosed()) {
              page = await createOptimizedPage(context);
            }

            const remaining = globalState.targetTotal - globalState.currentCount;
            const places = await scrapePlacesForQuery(page, eQuery, customTopic, remaining, globalState, options);
            allScraped.push(...places);
          }
        }
      }
    } else {
      for (const topic of selectedTopics) {
        if (globalState.currentCount >= globalState.targetTotal) break;
        if (options.isCancelRequested && (await options.isCancelRequested())) break;

        if (page && !page.isClosed()) {
          await page.close().catch(() => {});
        }
        page = await createOptimizedPage(context);

        const topicTarget = selectedTopics.length === 1
          ? targetTotal
          : Math.max(3, Math.round(targetTotal * (topic.targetRatio || (1 / selectedTopics.length))));
        let topicCount = 0;
        const maxPlacesPerQuery = Math.max(25, Math.ceil(topicTarget / Math.max(1, topic.queries.length)) + 5);

        for (const query of topic.queries) {
          if (globalState.currentCount >= globalState.targetTotal) break;
          if (topicCount >= topicTarget && selectedTopics.length > 1) break;
          if (options.isCancelRequested && (await options.isCancelRequested())) break;

          if (!page || page.isClosed()) {
            page = await createOptimizedPage(context);
          }

          const maxForQuery = Math.min(maxPlacesPerQuery, topicTarget - topicCount);
          const places = await scrapePlacesForQuery(page, query, topic.key, maxForQuery, globalState, options);
          topicCount += places.length;
          allScraped.push(...places);
        }

        if (topicCount < topicTarget && globalState.currentCount < globalState.targetTotal) {
          const broadQueries = generateBroadQueries(topic.key, provinceConfig);
          for (const bQuery of broadQueries) {
            if (globalState.currentCount >= globalState.targetTotal) break;
            if (topicCount >= topicTarget && selectedTopics.length > 1) break;
            if (options.isCancelRequested && (await options.isCancelRequested())) break;

            if (!page || page.isClosed()) {
              page = await createOptimizedPage(context);
            }

            const maxForQuery = Math.min(maxPlacesPerQuery, topicTarget - topicCount);
            const places = await scrapePlacesForQuery(page, bQuery, topic.key, maxForQuery, globalState, options);
            topicCount += places.length;
            allScraped.push(...places);
          }
        }
      }
    }
  } finally {
    await browser.close().catch(() => {});
  }

  // Nếu không phải worker chạy độc lập (hoặc muốn lưu file khi có cờ CLI), lưu file
  if (!options.isWorker) {
    const saveResult = savePlaces(allScraped, isAppendMode);
    console.log(`\n🎉 HOÀN THÀNH CÀO! Thu thập được ${saveResult.count} địa điểm.`);
  }

  return {
    count: allScraped.length,
    places: allScraped,
  };
}

module.exports = {
  startCrawler,
};
