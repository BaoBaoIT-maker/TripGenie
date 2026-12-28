import {
  escapeSqlLike,
  findPlaceIdsBySearchNames,
  toFoldedAscii,
  toFoldedLikePattern,
  toRawLikePattern,
} from './place-search-sql.util';

describe('place-search-sql.util', () => {
  it('escapes SQL LIKE wildcards', () => {
    expect(escapeSqlLike('50% off_now\\here')).toBe('50\\% off\\_now\\\\here');
  });

  it('folds Vietnamese diacritics including đ/Đ to lowercase ASCII', () => {
    expect(toFoldedAscii('  Đà Nẵng   Cầu Rồng  ')).toBe('da nang cau rong');
    expect(toRawLikePattern('Phở Bò')).toBe('%Phở Bò%');
    expect(toFoldedLikePattern('Phở Bò 50%')).toBe('%pho bo 50\\%%');
  });

  it('returns empty array gracefully when $queryRaw is missing or terms fold to empty', async () => {
    await expect(
      findPlaceIdsBySearchNames({}, { anyTerms: ['cau rong'] }),
    ).resolves.toEqual([]);

    const mockQueryRaw = jest.fn();
    await expect(
      findPlaceIdsBySearchNames(
        { $queryRaw: mockQueryRaw },
        { anyTerms: ['   '] },
      ),
    ).resolves.toEqual([]);
    expect(mockQueryRaw).not.toHaveBeenCalled();
  });

  it('queries places using expression index with anyTerms, allTerms, bbox, and excludeIds', async () => {
    const mockQueryRaw = jest
      .fn()
      .mockResolvedValue([{ id: 'place-1' }, { id: 'place-2' }]);

    const ids = await findPlaceIdsBySearchNames(
      { $queryRaw: mockQueryRaw },
      {
        anyTerms: ['Cầu Rồng', 'Dragon Bridge'],
        allTerms: ['Đà Nẵng'],
        bbox: { minLat: 15.8, maxLat: 16.3, minLng: 107.8, maxLng: 108.4 },
        excludeIds: ['00000000-0000-0000-0000-000000000099'],
        limit: 25,
      },
    );

    expect(ids).toEqual(['place-1', 'place-2']);
    expect(mockQueryRaw).toHaveBeenCalledTimes(1);
    const sqlObj = mockQueryRaw.mock.calls[0][0] as {
      strings: string[];
      values: unknown[];
    };
    const combinedSql = sqlObj.strings.join(' ');
    expect(combinedSql).toContain(
      'public.place_search_names(p.name, p.translations) ILIKE',
    );
    expect(sqlObj.values).toContain('%cau rong%');
    expect(sqlObj.values).toContain('%dragon bridge%');
    expect(sqlObj.values).toContain('%da nang%');
    expect(sqlObj.values).toContain(25);
  });
});
