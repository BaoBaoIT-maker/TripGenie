import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../../database/prisma.service';
import { PlacesService } from '../places.service';
import { PlaceEnrichmentService } from './place-enrichment.service';

describe('PlaceEnrichmentService', () => {
  let service: PlaceEnrichmentService;
  let prisma: {
    $queryRaw: jest.Mock;
    $transaction: jest.Mock;
    place: { update: jest.Mock };
  };
  let placesService: { syncEmbeddings: jest.Mock };
  let fetchSpy: jest.SpyInstance;

  beforeEach(async () => {
    prisma = {
      $queryRaw: jest.fn(),
      $transaction: jest.fn(async (ops: Promise<unknown>[]) => Promise.all(ops)),
      place: {
        update: jest.fn(async (args) => args),
      },
    };
    placesService = {
      syncEmbeddings: jest.fn().mockResolvedValue({
        processed: 1,
        succeeded: 1,
        failed: 0,
      }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PlaceEnrichmentService,
        { provide: PrismaService, useValue: prisma },
        { provide: PlacesService, useValue: placesService },
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn((key: string, fallback?: string) => {
              if (key === 'GEMINI_API_KEY') return 'test-api-key';
              if (key === 'GEMINI_MODEL') return 'gemini-2.5-flash';
              return fallback;
            }),
          },
        },
      ],
    }).compile();

    service = module.get(PlaceEnrichmentService);
    fetchSpy = jest.spyOn(global, 'fetch');
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('translates batch, preserves existing locales, and persists sanitized updates', async () => {
    prisma.$queryRaw.mockResolvedValue([
      {
        id: 'place-1',
        name: 'Cầu Rồng',
        description: 'Cây cầu biểu tượng tại Đà Nẵng.',
        address: 'Đường Nguyễn Văn Linh, Đà Nẵng',
        translations: { ja: { name: 'ドラゴン橋' } },
        category_name: 'Điểm tham quan',
        area_name: 'Đà Nẵng',
      },
    ]);

    fetchSpy.mockResolvedValue({
      ok: true,
      json: async () => ({
        candidates: [
          {
            content: {
              parts: [
                {
                  text: JSON.stringify([
                    {
                      id: 'place-1',
                      translations: {
                        en: {
                          name: '  Dragon Bridge  ',
                          description: 'Iconic bridge in Da Nang.',
                          address: 'Nguyen Van Linh Street, Da Nang',
                        },
                        vi: { name: 'Should be ignored because not target' },
                      },
                    },
                  ]),
                },
              ],
            },
          },
        ],
      }),
    } as Response);

    const result = await service.enrichMissingTranslations({ limit: 10 });

    expect(result.processed).toBe(1);
    expect(result.enriched).toBe(1);
    expect(result.failed).toBe(0);
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(prisma.place.update).toHaveBeenCalledWith({
      where: { id: 'place-1' },
      data: {
        translations: {
          ja: { name: 'ドラゴン橋' },
          en: {
            name: 'Dragon Bridge',
            description: 'Iconic bridge in Da Nang.',
            address: 'Nguyen Van Linh Street, Da Nang',
          },
        },
      },
    });
  });

  it('handles malformed JSON or partial batch response without crashing', async () => {
    prisma.$queryRaw.mockResolvedValue([
      {
        id: 'place-1',
        name: 'A',
        description: null,
        address: 'Addr A',
        translations: null,
        category_name: null,
        area_name: null,
      },
      {
        id: 'place-2',
        name: 'B',
        description: null,
        address: 'Addr B',
        translations: null,
        category_name: null,
        area_name: null,
      },
    ]);

    fetchSpy.mockResolvedValue({
      ok: true,
      json: async () => ({
        candidates: [{ content: { parts: [{ text: '{not-valid-json' }] } }],
      }),
    } as Response);

    const result = await service.enrichMissingTranslations({ limit: 10 });

    expect(result.processed).toBe(2);
    expect(result.enriched).toBe(0);
    expect(result.failed).toBe(2);
    expect(prisma.place.update).not.toHaveBeenCalled();
  });

  it('returns samples in dryRun mode without persisting to DB', async () => {
    prisma.$queryRaw.mockResolvedValue([
      {
        id: 'place-1',
        name: 'Bãi biển Mỹ Khê',
        description: 'Bãi biển đẹp.',
        address: 'Võ Nguyên Giáp, Đà Nẵng',
        translations: null,
        category_name: 'Thiên nhiên',
        area_name: 'Đà Nẵng',
      },
    ]);

    fetchSpy.mockResolvedValue({
      ok: true,
      json: async () => ({
        candidates: [
          {
            content: {
              parts: [
                {
                  text: JSON.stringify([
                    {
                      id: 'place-1',
                      translations: {
                        en: {
                          name: 'My Khe Beach',
                          description: 'Scenic beach.',
                          address: 'Vo Nguyen Giap, Da Nang',
                        },
                      },
                    },
                  ]),
                },
              ],
            },
          },
        ],
      }),
    } as Response);

    const result = await service.enrichMissingTranslations({
      limit: 10,
      dryRun: true,
      syncEmbeddings: true,
    });

    expect(result.enriched).toBe(1);
    expect(result.samples).toHaveLength(1);
    expect(result.samples?.[0].translations.en?.name).toBe('My Khe Beach');
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.place.update).not.toHaveBeenCalled();
    expect(placesService.syncEmbeddings).not.toHaveBeenCalled();
  });

  it('returns zeroed counts and skips Gemini when no places are missing translations', async () => {
    prisma.$queryRaw.mockResolvedValue([]);

    const result = await service.enrichMissingTranslations({ limit: 20 });

    expect(result).toEqual({
      processed: 0,
      enriched: 0,
      skipped: 0,
      failed: 0,
      samples: [],
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  describe('enrichMissingTags', () => {
    it('extracts grounded tags, merges with existing tags cleanly, and forces re-embed when syncEmbeddings=true', async () => {
      prisma.$queryRaw.mockResolvedValue([
        {
          id: 'place-1',
          name: 'Leaf.tea and Coffee - Trà Sữa Nguyên Lá',
          address: '12 Nguyễn Tri Phương, Đà Nẵng',
          price_level: 'LOW',
          opening_hours: '24/7',
          tags: ['Cà phê & Tráng miệng', 'Thành phố Đà Nẵng'],
          category_name: 'Cà phê & Tráng miệng',
          area_name: 'Đà Nẵng',
          review_comments: ['Quán mát mẻ, trà sữa rất ngon'],
        },
      ]);

      fetchSpy.mockResolvedValue({
        ok: true,
        json: async () => ({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify([
                      {
                        id: 'place-1',
                        tags: [
                          '  trà sữa  ',
                          'cà phê & tráng miệng',
                          'mát mẻ',
                          'giá bình dân',
                          'mở cửa 24/7',
                          '   ',
                          'x'.repeat(55),
                        ],
                      },
                    ]),
                  },
                ],
              },
            },
          ],
        }),
      } as Response);

      const result = await service.enrichMissingTags({
        limit: 10,
        areaId: 5,
        syncEmbeddings: true,
      });

      expect(result.processed).toBe(1);
      expect(result.enriched).toBe(1);
      expect(result.failed).toBe(0);
      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(prisma.place.update).toHaveBeenCalledWith({
        where: { id: 'place-1' },
        data: {
          tags: [
            'Cà phê & Tráng miệng',
            'Thành phố Đà Nẵng',
            'trà sữa',
            'mát mẻ',
            'giá bình dân',
            'mở cửa 24/7',
          ],
        },
      });
      expect(placesService.syncEmbeddings).toHaveBeenCalledWith({
        placeIds: ['place-1'],
        limit: 1,
        areaId: 5,
        force: true,
      });
    });

    it('supports dryRun without persisting tags or syncing embeddings', async () => {
      prisma.$queryRaw.mockResolvedValue([
        {
          id: 'place-1',
          name: 'Hải Sản Biển Đông',
          address: 'Võ Nguyên Giáp, Đà Nẵng',
          price_level: 'MEDIUM',
          opening_hours: '10:00-22:00',
          tags: ['Nhà hàng ẩm thực'],
          category_name: 'Nhà hàng ẩm thực',
          area_name: 'Đà Nẵng',
          review_comments: [],
        },
      ]);

      fetchSpy.mockResolvedValue({
        ok: true,
        json: async () => ({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify([
                      { id: 'place-1', tags: ['hải sản', 'ven biển'] },
                    ]),
                  },
                ],
              },
            },
          ],
        }),
      } as Response);

      const result = await service.enrichMissingTags({
        limit: 10,
        dryRun: true,
        syncEmbeddings: true,
      });

      expect(result.enriched).toBe(1);
      expect(result.samples?.[0].addedTags).toEqual(['hải sản', 'ven biển']);
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(prisma.place.update).not.toHaveBeenCalled();
      expect(placesService.syncEmbeddings).not.toHaveBeenCalled();
    });

    it('returns zeroed counts without calling Gemini when no places need tag enrichment', async () => {
      prisma.$queryRaw.mockResolvedValue([]);

      const result = await service.enrichMissingTags({ limit: 20 });

      expect(result).toEqual({
        processed: 0,
        enriched: 0,
        skipped: 0,
        failed: 0,
        samples: [],
      });
      expect(fetchSpy).not.toHaveBeenCalled();
    });
  });
});
