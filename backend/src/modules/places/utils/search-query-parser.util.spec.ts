import {
  detectSearchIntent,
  hasStructuralAddressCue,
  parseVietnamCoordinates,
} from '../../../common/utils/string.util';
import type {
  CategoryWithCount,
  TravelAreaRow,
} from '../interfaces/place-repository.interface';
import {
  analyzeSearchQuery,
  buildSearchEntityGazetteer,
  compileLocaleGrammar,
  parseSearchQuery,
  stripAreaAliasFromLandmark,
} from './search-query-parser.util';

describe('search-query-parser.util', () => {
  it('parses category + landmark anchor ("khách sạn view biển gần Mỹ Khê")', () => {
    const res = parseSearchQuery('khách sạn view biển gần Mỹ Khê');
    expect(res.categorySlug).toBe('khach-san');
    expect(res.landmarkAnchor).toBe('Mỹ Khê');
    expect(res.cleanedKeyword).toBe('view biển');
    expect(res.isNearbyIntent).toBe(false);
  });

  it('parses category + landmark + distance ("quán cafe gần Cầu Rồng trong khoảng 2km")', () => {
    const res = parseSearchQuery('quán cafe gần Cầu Rồng trong khoảng 2km');
    expect(res.categorySlug).toBe('ca-phe');
    expect(res.landmarkAnchor).toBe('Cầu Rồng');
    expect(res.extractedRadiusMeters).toBe(2000);
    expect(res.cleanedKeyword).toBe('');
    expect(res.isNearbyIntent).toBe(false);
  });

  it('parses nearby device query ("quán ăn quanh đây")', () => {
    const res = parseSearchQuery('quán ăn quanh đây');
    expect(res.categorySlug).toBe('nha-hang');
    expect(res.isNearbyIntent).toBe(true);
    expect(res.landmarkAnchor).toBeUndefined();
    expect(res.cleanedKeyword).toBe('');
  });

  it('parses English queries ("hotels near beach within 5km")', () => {
    const res = parseSearchQuery('hotels near beach within 5km');
    expect(res.categorySlug).toBe('khach-san');
    expect(res.landmarkAnchor).toBe('beach');
    expect(res.extractedRadiusMeters).toBe(5000);
    expect(res.isNearbyIntent).toBe(false);
  });

  it('handles raw specific name ("Bà Nà Hills")', () => {
    const res = parseSearchQuery('Bà Nà Hills');
    expect(res.categorySlug).toBeUndefined();
    expect(res.landmarkAnchor).toBeUndefined();
    expect(res.cleanedKeyword).toBe('Bà Nà Hills');
    expect(res.isNearbyIntent).toBe(false);
  });

  it('parses pure category query without extra keywords ("quán cafe", "cafe")', () => {
    const res1 = parseSearchQuery('quán cafe');
    expect(res1.categorySlug).toBe('ca-phe');
    expect(res1.cleanedKeyword).toBe('');

    const res2 = parseSearchQuery('cafe');
    expect(res2.categorySlug).toBe('ca-phe');
    expect(res2.cleanedKeyword).toBe('');
  });

  it('parses category + administrative area ("quán cafe ở Đà Nẵng", "khách sạn tại Hải Châu")', () => {
    const res1 = parseSearchQuery('quán cafe ở Đà Nẵng');
    expect(res1.categorySlug).toBe('ca-phe');
    expect(res1.areaName).toBe('Đà Nẵng');
    expect(res1.cleanedKeyword).toBe('');

    const res2 = parseSearchQuery('khách sạn view biển ở Đà Nẵng');
    expect(res2.categorySlug).toBe('khach-san');
    expect(res2.areaName).toBe('Đà Nẵng');
    expect(res2.cleanedKeyword).toBe('view biển');

    const res3 = parseSearchQuery('hotels in Da Nang');
    expect(res3.categorySlug).toBe('khach-san');
    expect(res3.areaName).toBe('Da Nang');
    expect(res3.cleanedKeyword).toBe('');
  });

  it('fixes JS regex boundary failures on Vietnamese diacritics ("ăn vặt ở đây", "chợ hàn")', () => {
    const res1 = parseSearchQuery('ăn vặt ở đây');
    expect(res1.categorySlugs).toEqual(['an-vat-via-he']);
    expect(res1.isNearbyIntent).toBe(true);
    expect(res1.cleanedKeyword).toBe('');

    const res2 = parseSearchQuery('chợ hàn');
    expect(res2.categorySlugs).toEqual(['cho-sieu-thi']);
    expect(res2.cleanedKeyword).toBe('hàn');
  });

  it('merges composable multi-category queries into categorySlugs[] cleanly without leftover conjunctions', () => {
    const res1 = analyzeSearchQuery('cafe và quán ăn ở Đà Nẵng');
    expect(res1.alternativeIntents).toEqual([]);
    expect(res1.primary.categorySlugs).toEqual(
      expect.arrayContaining(['ca-phe', 'nha-hang']),
    );
    expect(res1.primary.areaName).toBe('Đà Nẵng');
    expect(res1.primary.cleanedKeyword).toBe('');

    const res2 = analyzeSearchQuery('quán ăn, cafe, bar ở Hội An');
    expect(res2.alternativeIntents).toEqual([]);
    expect(res2.primary.categorySlugs).toEqual(
      expect.arrayContaining(['nha-hang', 'ca-phe', 'bar-pub']),
    );
    expect(res2.primary.areaName).toBe('Hội An');
    expect(res2.primary.cleanedKeyword).toBe('');
  });

  it('uses First-Clause Wins & ellipsis inheritance for conflicting spatial intents', () => {
    const res1 = analyzeSearchQuery('quán ăn gần tôi và quán ăn gần hội an');
    expect(res1.primary.categorySlugs).toEqual(['nha-hang']);
    expect(res1.primary.isNearbyIntent).toBe(true);
    expect(res1.primary.cleanedKeyword).toBe('');
    expect(res1.alternativeIntents).toEqual([
      {
        query: 'quán ăn gần hội an',
        label: 'quán ăn gần hội an',
        isNearbyIntent: false,
      },
    ]);

    const resReversed = analyzeSearchQuery(
      'quán ăn gần hội an và quán ăn gần tôi',
    );
    expect(resReversed.primary.isNearbyIntent).toBe(false);
    expect(resReversed.primary.landmarkAnchor).toBe('hội an');
    expect(resReversed.alternativeIntents).toEqual([
      {
        query: 'quán ăn gần tôi',
        label: 'quán ăn gần tôi',
        isNearbyIntent: true,
      },
    ]);

    const resEllipsis = analyzeSearchQuery('quán ăn gần tôi hoặc gần hội an');
    expect(resEllipsis.primary.isNearbyIntent).toBe(true);
    expect(resEllipsis.alternativeIntents[0]?.query).toBe('quán ăn gần hội an');

    const resSemicolon = analyzeSearchQuery('cafe Đà Nẵng; khách sạn Hội An');
    expect(resSemicolon.primary.categorySlugs).toEqual(['ca-phe']);
    expect(resSemicolon.primary.cleanedKeyword).toBe('Đà Nẵng');
  });

  it('handles hierarchical spatial queries without splitting into conflicting intents', () => {
    const areas = [
      {
        id: 10,
        name: 'Tỉnh Quảng Nam',
        translations: { en: 'Quang Nam', vi: 'Quảng Nam' },
        slug: 'quang-nam',
        type: 'PROVINCE',
        parentId: null,
        oldNames: [],
        bboxMinLat: 15.2,
        bboxMaxLat: 16.0,
        bboxMinLng: 107.2,
        bboxMaxLng: 108.7,
        transitHubs: [],
      },
      {
        id: 11,
        name: 'Hội An',
        translations: { en: 'Hoi An', vi: 'Hội An' },
        slug: 'hoi-an',
        type: 'ZONE',
        parentId: 10,
        oldNames: [],
        bboxMinLat: 15.85,
        bboxMaxLat: 15.92,
        bboxMinLng: 108.3,
        bboxMaxLng: 108.38,
        transitHubs: [],
      },
    ] as unknown as TravelAreaRow[];

    const gazetteer = buildSearchEntityGazetteer([], areas);

    const res1 = analyzeSearchQuery('quán ăn gần Cầu Rồng, Đà Nẵng');
    expect(res1.alternativeIntents).toEqual([]);
    expect(res1.primary.landmarkAnchor).toBe('Cầu Rồng');
    expect(res1.primary.areaName).toBe('Đà Nẵng');
    expect(res1.primary.categorySlugs).toEqual(['nha-hang']);

    const res2 = analyzeSearchQuery('cafe ở Hội An, Quảng Nam', gazetteer);
    expect(res2.alternativeIntents).toEqual([]);
    expect(res2.primary.matchedAreaId).toBe(11);
    expect(res2.primary.categorySlugs).toEqual(['ca-phe']);
  });

  it('resolves preposition-less & multilingual queries via DB Gazetteer and guards punctuation safely', () => {
    const categories = [
      {
        id: 1,
        name: 'Cà phê',
        translations: { en: 'Cafe', vi: 'Cà phê', ja: 'カフェ' },
        slug: 'ca-phe',
        iconUrl: null,
        sortOrder: 1,
        _count: { places: 10 },
      },
      {
        id: 2,
        name: 'Nhà hàng',
        translations: { en: 'Restaurant', vi: 'Nhà hàng', ja: 'レストラン' },
        slug: 'nha-hang',
        iconUrl: null,
        sortOrder: 2,
        _count: { places: 10 },
      },
    ] as unknown as CategoryWithCount[];

    const areas = [
      {
        id: 5,
        name: 'Thành phố Đà Nẵng',
        translations: { en: 'Da Nang', vi: 'Đà Nẵng', ja: 'ダナン' },
        slug: 'da-nang',
        type: 'CITY',
        parentId: null,
        oldNames: [],
        bboxMinLat: 15.9,
        bboxMaxLat: 16.2,
        bboxMinLng: 107.9,
        bboxMaxLng: 108.4,
        transitHubs: [],
      },
      {
        id: 11,
        name: 'Hội An',
        translations: { en: 'Hoi An', vi: 'Hội An', ja: 'ホイアン' },
        slug: 'hoi-an',
        type: 'ZONE',
        parentId: null,
        oldNames: [],
        bboxMinLat: 15.85,
        bboxMaxLat: 15.92,
        bboxMinLng: 108.3,
        bboxMaxLng: 108.38,
        transitHubs: [],
      },
    ] as unknown as TravelAreaRow[];

    const gazetteer = buildSearchEntityGazetteer(categories, areas);

    const noPrep = analyzeSearchQuery('cafe đà nẵng', gazetteer);
    expect(noPrep.primary.categorySlugs).toEqual(['ca-phe']);
    expect(noPrep.primary.matchedAreaId).toBe(5);
    expect(noPrep.primary.cleanedKeyword).toBe('');

    const japanese = analyzeSearchQuery(
      'ホイアン カフェ、レストラン',
      gazetteer,
    );
    expect(japanese.primary.categorySlugs).toEqual(
      expect.arrayContaining(['ca-phe', 'nha-hang']),
    );
    expect(japanese.primary.matchedAreaId).toBe(11);

    // Ensure "quán ăn gần Hội An" recognizes Hoi An area while "gần Chùa Cầu Hội An" keeps POI lookup
    const areaLandmark = analyzeSearchQuery('quán ăn gần Hội An', gazetteer);
    expect(areaLandmark.primary.matchedAreaId).toBe(11);
    expect(areaLandmark.primary.matchedAreaFromAreaLandmark).toBe(true);

    const poiLandmark = analyzeSearchQuery(
      'quán ăn gần Chùa Cầu Hội An',
      gazetteer,
    );
    expect(poiLandmark.primary.landmarkAnchor).toBe('Chùa Cầu Hội An');
    expect(poiLandmark.primary.matchedAreaFromAreaLandmark).toBe(false);
    expect(poiLandmark.primary.matchedAreaId).toBe(11);

    // Hyphenated place name must never split on '-'
    const hyphenated = analyzeSearchQuery('Bà Nà - Núi Chúa', gazetteer);
    expect(hyphenated.alternativeIntents).toEqual([]);
    expect(hyphenated.primary.cleanedKeyword).toBe('Bà Nà - Núi Chúa');

    // detectSearchIntent must treat comma-separated categories as keyword, not address
    expect(detectSearchIntent('16.047, 108.206')).toBe('coordinates');
    expect(detectSearchIntent('123 Bạch Đằng, Hải Châu, Đà Nẵng')).toBe(
      'address',
    );
    expect(detectSearchIntent('quán ăn, cafe, bar')).toBe('keyword');
  });

  it('compiles locale-scoped grammar cleanly without cross-language leakage', () => {
    const enGrammar = compileLocaleGrammar(['en']);
    expect(enGrammar.areaConnectors).toEqual(['in', 'at']);
    expect(enGrammar.areaConnectors).not.toContain('tai');

    const enOnly = analyzeSearchQuery(
      'hotels near beach within 5km',
      undefined,
      { locales: ['en'] },
    );
    expect(enOnly.primary.categorySlugs).toEqual(['khach-san']);
    expect(enOnly.primary.landmarkAnchor).toBe('beach');
    expect(enOnly.primary.extractedRadiusMeters).toBe(5000);

    // Ensure Vietnamese connector words are ignored when strictly scoped to 'en'
    const enScopedOnVi = analyzeSearchQuery('hotels tai Da Nang', undefined, {
      locales: ['en'],
    });
    expect(enScopedOnVi.primary.areaName).toBeUndefined();
  });

  it('prevents substring false-positives on area resolution ("Nguyễn Huệ" vs "Huế") & handles global address cues', () => {
    const hueGazetteer = buildSearchEntityGazetteer(
      [],
      [
        {
          id: 3,
          name: 'Thừa Thiên Huế',
          translations: { en: 'Hue', vi: 'Huế' },
          slug: 'hue',
          type: 'PROVINCE',
          parentId: null,
          oldNames: [],
          bboxMinLat: 16.0,
          bboxMaxLat: 16.6,
          bboxMinLng: 107.1,
          bboxMaxLng: 108.1,
          transitHubs: [],
        } as unknown as TravelAreaRow,
      ],
    );

    const nguyenHue = analyzeSearchQuery(
      'khách sạn ở Nguyễn Huệ',
      hueGazetteer,
    );
    expect(nguyenHue.primary.matchedAreaId).toBeUndefined();

    expect(parseVietnamCoordinates('16.047, 108.206')).toEqual({
      lat: 16.047,
      lng: 108.206,
    });
    expect(parseVietnamCoordinates('99.0, 200.0')).toBeNull();
    expect(hasStructuralAddressCue('trà sữa đường đen')).toBe(false);
    expect(hasStructuralAddressCue('123 Bạch Đằng, Hải Châu, Đà Nẵng')).toBe(
      true,
    );
    expect(
      hasStructuralAddressCue('duong bach dang, da nang', {
        allowCommaHierarchy: true,
      }),
    ).toBe(true);
  });

  it('handles multi-category + chained distance + multi-level comma hierarchies + inverted clauses generically', () => {
    const daNangGazetteer = buildSearchEntityGazetteer(
      [],
      [
        {
          id: 5,
          name: 'Thành phố Đà Nẵng',
          translations: { en: 'Da Nang', vi: 'Đà Nẵng' },
          slug: 'da-nang',
          type: 'CITY',
          parentId: null,
          oldNames: [],
          bboxMinLat: 15.9,
          bboxMaxLat: 16.2,
          bboxMinLng: 107.9,
          bboxMaxLng: 108.4,
          transitHubs: [],
        } as unknown as TravelAreaRow,
        {
          id: 10,
          name: 'Tỉnh Quảng Nam',
          translations: { en: 'Quang Nam', vi: 'Quảng Nam' },
          slug: 'quang-nam',
          type: 'PROVINCE',
          parentId: null,
          oldNames: [],
          bboxMinLat: 15.2,
          bboxMaxLat: 16.0,
          bboxMinLng: 107.2,
          bboxMaxLng: 108.7,
          transitHubs: [],
        } as unknown as TravelAreaRow,
        {
          id: 11,
          name: 'Hội An',
          translations: { en: 'Hoi An', vi: 'Hội An' },
          slug: 'hoi-an',
          type: 'ZONE',
          parentId: 10,
          oldNames: [],
          bboxMinLat: 15.85,
          bboxMaxLat: 15.92,
          bboxMinLng: 108.3,
          bboxMaxLng: 108.38,
          transitHubs: [],
        } as unknown as TravelAreaRow,
      ],
    );

    const resFull = analyzeSearchQuery(
      'trong bán kính 2km cafe và nhà hàng gần Cầu Rồng, Đà Nẵng',
      daNangGazetteer,
    );
    expect(resFull.alternativeIntents).toEqual([]);
    expect(resFull.primary.categorySlugs).toEqual(
      expect.arrayContaining(['ca-phe', 'nha-hang']),
    );
    expect(resFull.primary.landmarkAnchor).toBe('Cầu Rồng');
    expect(resFull.primary.matchedAreaId).toBe(5);
    expect(resFull.primary.extractedRadiusMeters).toBe(2000);
    expect(resFull.primary.cleanedKeyword).toBe('');

    const resMultiCat = analyzeSearchQuery(
      'cafe và nhà hàng gần Cầu Rồng, Đà Nẵng',
      daNangGazetteer,
    );
    expect(resMultiCat.alternativeIntents).toEqual([]);
    expect(resMultiCat.primary.categorySlugs).toEqual(
      expect.arrayContaining(['ca-phe', 'nha-hang']),
    );
    expect(resMultiCat.primary.landmarkAnchor).toBe('Cầu Rồng');
    expect(resMultiCat.primary.matchedAreaId).toBe(5);
    expect(resMultiCat.primary.cleanedKeyword).toBe('');

    const resChainedAddress = analyzeSearchQuery(
      'trong bán kính khoảng 1.5km quán ăn, cafe, bar gần Cầu Rồng, Hải Châu, Đà Nẵng',
      daNangGazetteer,
    );
    expect(resChainedAddress.alternativeIntents).toEqual([]);
    expect(resChainedAddress.primary.categorySlugs).toEqual(
      expect.arrayContaining(['nha-hang', 'ca-phe', 'bar-pub']),
    );
    expect(resChainedAddress.primary.extractedRadiusMeters).toBe(1500);
    expect(resChainedAddress.primary.landmarkAnchor).toBe('Cầu Rồng');
    expect(resChainedAddress.primary.matchedAreaId).toBe(5);
    expect(resChainedAddress.primary.cleanedKeyword).toBe('');

    const resAreaThenLandmark = analyzeSearchQuery(
      'quán cafe ở Đà Nẵng, gần Cầu Rồng',
      daNangGazetteer,
    );
    expect(resAreaThenLandmark.alternativeIntents).toEqual([]);
    expect(resAreaThenLandmark.primary.categorySlugs).toEqual(['ca-phe']);
    expect(resAreaThenLandmark.primary.landmarkAnchor).toBe('Cầu Rồng');
    expect(resAreaThenLandmark.primary.matchedAreaId).toBe(5);

    const resLeadingLandmark = analyzeSearchQuery(
      'gần Cầu Rồng',
      daNangGazetteer,
    );
    expect(resLeadingLandmark.primary.landmarkAnchor).toBe('Cầu Rồng');
    expect(resLeadingLandmark.primary.cleanedKeyword).toBe('');

    const resLeadingArea = analyzeSearchQuery(
      'ở Đà Nẵng quán cafe',
      daNangGazetteer,
    );
    expect(resLeadingArea.primary.matchedAreaId).toBe(5);
    expect(resLeadingArea.primary.categorySlugs).toEqual(['ca-phe']);
    expect(resLeadingArea.primary.cleanedKeyword).toBe('');

    const resTwoCleanIntents = analyzeSearchQuery(
      'cafe gần Cầu Rồng, Đà Nẵng hoặc khách sạn ở Hội An, Quảng Nam',
      daNangGazetteer,
    );
    expect(resTwoCleanIntents.primary.landmarkAnchor).toBe('Cầu Rồng');
    expect(resTwoCleanIntents.primary.matchedAreaId).toBe(5);
    expect(resTwoCleanIntents.alternativeIntents).toHaveLength(1);
    expect(resTwoCleanIntents.alternativeIntents[0]?.query).toBe(
      'khách sạn ở Hội An, Quảng Nam',
    );

    const resSharedPrefix = analyzeSearchQuery(
      'cafe và nhà hàng gần Cầu Rồng hoặc gần Chợ Hàn',
      daNangGazetteer,
    );
    expect(resSharedPrefix.primary.categorySlugs).toEqual(
      expect.arrayContaining(['ca-phe', 'nha-hang']),
    );
    expect(resSharedPrefix.primary.landmarkAnchor).toBe('Cầu Rồng');
    expect(resSharedPrefix.alternativeIntents).toHaveLength(1);
    expect(resSharedPrefix.alternativeIntents[0]?.query).toBe(
      'cafe nhà hàng gần Chợ Hàn',
    );
  });

  it('strips trailing enclosing area aliases from compound landmarks cleanly via stripAreaAliasFromLandmark', () => {
    const gazetteer = buildSearchEntityGazetteer(
      [],
      [
        {
          id: 5,
          name: 'Thành phố Đà Nẵng',
          translations: { en: 'Da Nang', vi: 'Đà Nẵng' },
          slug: 'da-nang',
          type: 'CITY',
          parentId: null,
          oldNames: [],
          bboxMinLat: 15.9,
          bboxMaxLat: 16.2,
          bboxMinLng: 107.9,
          bboxMaxLng: 108.4,
          transitHubs: [],
        } as unknown as TravelAreaRow,
        {
          id: 11,
          name: 'Hội An',
          translations: { en: 'Hoi An', vi: 'Hội An' },
          slug: 'hoi-an',
          type: 'ZONE',
          parentId: null,
          oldNames: [],
          bboxMinLat: 15.85,
          bboxMaxLat: 15.92,
          bboxMinLng: 108.3,
          bboxMaxLng: 108.38,
          transitHubs: [],
        } as unknown as TravelAreaRow,
      ],
    );

    expect(stripAreaAliasFromLandmark('Cầu Rồng Đà Nẵng', 5, gazetteer)).toBe(
      'Cầu Rồng',
    );
    expect(stripAreaAliasFromLandmark('Chùa Cầu Hội An', 11, gazetteer)).toBe(
      'Chùa Cầu',
    );
    expect(stripAreaAliasFromLandmark('Cầu Rồng', 5, gazetteer)).toBeNull();
    expect(stripAreaAliasFromLandmark('Đà Nẵng', 5, gazetteer)).toBeNull();
  });

  it('captures full semanticText, strips generic type nouns after category extraction, and preserves unknown objects', () => {
    const milkTea = parseSearchQuery('quán trà sữa mát mẻ gần mỹ khê');
    expect(milkTea.categorySlugs).toEqual(
      expect.arrayContaining(['ca-phe', 'an-vat-via-he']),
    );
    expect(milkTea.cleanedKeyword).toBe('mát mẻ');
    expect(milkTea.semanticText).toBe('quán trà sữa mát mẻ');
    expect(milkTea.landmarkAnchor).toBe('mỹ khê');

    const bubbleTea = parseSearchQuery('bubble tea mát mẻ gần mỹ khê');
    expect(bubbleTea.categorySlugs).toEqual(
      expect.arrayContaining(['ca-phe', 'an-vat-via-he']),
    );
    expect(bubbleTea.cleanedKeyword).toBe('mát mẻ');
    expect(bubbleTea.semanticText).toBe('bubble tea mát mẻ');

    const unknown = parseSearchQuery('glamping gần mỹ khê');
    expect(unknown.categorySlugs).toEqual([]);
    expect(unknown.cleanedKeyword).toBe('glamping');
    expect(unknown.semanticText).toBe('glamping');
  });

  it('prevents Vietnamese tone false-positives on category aliases ("chỗ" vs "chợ", while keeping "chợ" / unaccented "cho")', () => {
    const cafeWithSeat = parseSearchQuery('quán cafe chỗ ngồi mát mẻ');
    expect(cafeWithSeat.categorySlugs).toEqual(['ca-phe']);
    expect(cafeWithSeat.cleanedKeyword).toBe('chỗ ngồi mát mẻ');

    const marketAccented = parseSearchQuery('chợ Hàn');
    expect(marketAccented.categorySlugs).toEqual(['cho-sieu-thi']);

    const marketUnaccented = parseSearchQuery('cho han');
    expect(marketUnaccented.categorySlugs).toEqual(['cho-sieu-thi']);
  });

  it('extracts bare distance tokens only in spatial context and avoids colliding with short brands or counted trees', () => {
    const nearbyBare = parseSearchQuery('quán cafe quanh đây 3km');
    expect(nearbyBare.isNearbyIntent).toBe(true);
    expect(nearbyBare.extractedRadiusMeters).toBe(3000);
    expect(nearbyBare.categorySlugs).toEqual(['ca-phe']);
    expect(nearbyBare.cleanedKeyword).toBe('');

    const landmarkBare = parseSearchQuery('cafe gần Cầu Rồng 2km');
    expect(landmarkBare.landmarkAnchor).toBe('Cầu Rồng');
    expect(landmarkBare.extractedRadiusMeters).toBe(2000);
    expect(landmarkBare.categorySlugs).toEqual(['ca-phe']);

    const brand3M = parseSearchQuery('cửa hàng 3M gần đây');
    expect(brand3M.isNearbyIntent).toBe(true);
    expect(brand3M.extractedRadiusMeters).toBeUndefined();

    const treeCount = parseSearchQuery('quán 3 cây dừa gần đây');
    expect(treeCount.isNearbyIntent).toBe(true);
    expect(treeCount.extractedRadiusMeters).toBeUndefined();
  });

  it('recognizes natural current-location phrases as nearby GPS intent without treating them as landmarks', () => {
    const viRes = parseSearchQuery(
      'Tìm các quán cà phê có không gian yên tĩnh, phù hợp để làm việc, trong bán kính 5 km quanh vị trí hiện tại của tôi.',
    );
    expect(viRes.isNearbyIntent).toBe(true);
    expect(viRes.extractedRadiusMeters).toBe(5000);
    expect(viRes.categorySlugs).toEqual(expect.arrayContaining(['ca-phe']));
    expect(viRes.landmarkAnchor).toBeUndefined();

    const enRes = parseSearchQuery(
      'quiet cafe within 5km around my current location',
    );
    expect(enRes.isNearbyIntent).toBe(true);
    expect(enRes.extractedRadiusMeters).toBe(5000);
    expect(enRes.landmarkAnchor).toBeUndefined();
  });

  it('symmetrically expands multi-locale area prefixes/suffixes without breaking target inheritance or tone guards', () => {
    const gazetteer = buildSearchEntityGazetteer(
      [
        {
          id: 5,
          name: 'Cà phê & Tráng miệng',
          slug: 'ca-phe',
          translations: { vi: 'Cà phê & Tráng miệng', en: 'Coffee Shops' },
          iconUrl: 'coffee',
          sortOrder: 1,
          _count: { places: 10 },
        },
      ],
      [
        {
          id: 7,
          name: 'Đà Nẵng',
          slug: 'da-nang',
          parentId: null,
          type: 'CITY',
          oldNames: [],
          bboxMinLat: 15.9,
          bboxMaxLat: 16.2,
          bboxMinLng: 108.0,
          bboxMaxLng: 108.35,
          translations: { vi: 'Đà Nẵng', en: 'Da Nang' },
          transitHubs: [],
        },
        {
          id: 2,
          name: 'TP. Hồ Chí Minh',
          slug: 'ho-chi-minh',
          parentId: null,
          type: 'CITY',
          oldNames: ['Sài Gòn'],
          bboxMinLat: 10.6,
          bboxMaxLat: 11.0,
          bboxMinLng: 106.5,
          bboxMaxLng: 106.9,
          translations: { vi: 'TP. Hồ Chí Minh', en: 'Ho Chi Minh City' },
          transitHubs: [],
        },
        {
          id: 9,
          name: 'Đà Lạt',
          slug: 'da-lat',
          parentId: null,
          type: 'CITY',
          oldNames: [],
          bboxMinLat: 11.8,
          bboxMaxLat: 12.0,
          bboxMinLng: 108.3,
          bboxMaxLng: 108.55,
          translations: { vi: 'Đà Lạt', en: 'Da Lat' },
          transitHubs: [],
        },
        {
          id: 12,
          name: 'Huế',
          slug: 'hue',
          parentId: null,
          type: 'CITY',
          oldNames: [],
          bboxMinLat: 16.4,
          bboxMaxLat: 16.5,
          bboxMinLng: 107.5,
          bboxMaxLng: 107.65,
          translations: { vi: 'Huế', en: 'Hue' },
          transitHubs: [],
        },
      ],
    );

    // 1. Vietnamese multi-intent with "thành phố" prefix inherits primaryTarget
    const viMulti = analyzeSearchQuery(
      'quán cafe yên tĩnh, ở Đà Nẵng hoặc thành phố hồ chí minh',
      gazetteer,
    );
    expect(viMulti.primary.matchedAreaId).toBe(7);
    expect(viMulti.primary.categorySlugs).toEqual(['ca-phe']);
    expect(viMulti.primary.cleanedKeyword).toBe('yên tĩnh');
    expect(viMulti.alternativeIntents).toEqual([
      {
        query: 'quán cafe yên tĩnh thành phố hồ chí minh',
        label: 'quán cafe yên tĩnh thành phố hồ chí minh',
        isNearbyIntent: false,
      },
    ]);

    // 2. Clicking the generated chip strips "thành phố" cleanly
    const viClick = analyzeSearchQuery(
      viMulti.alternativeIntents[0].query,
      gazetteer,
    );
    expect(viClick.primary.matchedAreaId).toBe(2);
    expect(viClick.primary.categorySlugs).toEqual(['ca-phe']);
    expect(viClick.primary.cleanedKeyword).toBe('yên tĩnh');

    // 3. Leading area with prefix ("ở thành phố đà nẵng quán cafe")
    const viLeading = analyzeSearchQuery(
      'ở thành phố đà nẵng quán cafe',
      gazetteer,
    );
    expect(viLeading.primary.matchedAreaId).toBe(7);
    expect(viLeading.primary.categorySlugs).toEqual(['ca-phe']);
    expect(viLeading.primary.cleanedKeyword).toBe('');

    // 4. English multi-intent with "City" suffix inherits primaryTarget and strips cleanly on click
    const enMulti = analyzeSearchQuery(
      'quiet coffee shops, in Da Nang or Da Lat City',
      gazetteer,
      { locales: ['en', 'vi'] },
    );
    expect(enMulti.primary.matchedAreaId).toBe(7);
    expect(enMulti.alternativeIntents).toEqual([
      {
        query: 'quiet coffee shops Da Lat City',
        label: 'quiet coffee shops Da Lat City',
        isNearbyIntent: false,
      },
    ]);
    const enClick = analyzeSearchQuery(
      enMulti.alternativeIntents[0].query,
      gazetteer,
      { locales: ['en', 'vi'] },
    );
    expect(enClick.primary.matchedAreaId).toBe(9);
    expect(enClick.primary.categorySlugs).toEqual(['ca-phe']);
    expect(enClick.primary.cleanedKeyword).toBe('quiet');

    // 5. Tone guard preserved ("thành phố huệ" must NOT match "Huế")
    const wrongTone = analyzeSearchQuery('quán cafe thành phố huệ', gazetteer);
    expect(wrongTone.primary.matchedAreaId).toBeUndefined();
  });
});
