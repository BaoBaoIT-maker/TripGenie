import { ConfigService } from '@nestjs/config';
import {
  GeminiPlannerService,
  type PlannerPlace,
} from './gemini-planner.service';

describe('GeminiPlannerService', () => {
  const samplePlaces: PlannerPlace[] = [
    {
      id: 'meal-1',
      name: 'Mì Quảng Bà Mua',
      cat: 'Nhà hàng',
      rating: 4.6,
      role: 'MAIN_MEAL',
      isDining: true,
    },
    {
      id: 'meal-2',
      name: 'Bún Chả Cá 109',
      cat: 'Nhà hàng',
      rating: 4.5,
      role: 'MAIN_MEAL',
      isDining: true,
    },
    {
      id: 'meal-3',
      name: 'Hải Sản Bé Mặn',
      cat: 'Nhà hàng',
      rating: 4.7,
      role: 'MAIN_MEAL',
      isDining: true,
    },
    {
      id: 'attr-1',
      name: 'Bảo tàng Chăm',
      cat: 'Điểm tham quan',
      rating: 4.5,
      role: 'ATTRACTION',
      isDining: false,
    },
    {
      id: 'attr-2',
      name: 'Bán đảo Sơn Trà',
      cat: 'Thiên nhiên',
      rating: 4.8,
      role: 'ATTRACTION',
      isDining: false,
    },
    {
      id: 'cafe-1',
      name: 'Cà Phê Cộng',
      cat: 'Cà phê',
      rating: 4.4,
      role: 'CAFE',
      isDining: false,
    },
    {
      id: 'bar-1',
      name: 'Sky 36 Rooftop Bar',
      cat: 'Bar & Pub',
      rating: 4.3,
      role: 'NIGHTLIFE',
      isDining: false,
    },
  ];

  const createService = (model = 'gemini-flash-lite-latest') => {
    const config = {
      get: jest.fn((key: string, def: string) => {
        if (key === 'GEMINI_API_KEY') return 'test-key';
        if (key === 'GEMINI_MODEL') return model;
        return def;
      }),
    } as unknown as ConfigService;
    const svc = new GeminiPlannerService(config);
    const post = jest.fn();
    (svc as unknown as { httpClient: { post: jest.Mock } }).httpClient = {
      post,
    };
    jest.spyOn(svc['logger'], 'error').mockImplementation(() => undefined);
    return { svc, post };
  };

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('parses fenced ```json responses from Gemini and normalizes model URL prefix', async () => {
    const { svc, post } = createService('models/gemini-2.5-flash');
    post.mockResolvedValue({
      data: {
        candidates: [
          {
            content: {
              parts: [
                {
                  text: '```json\n{"title":"Đà Nẵng 2N1Đ","description":"Tuyệt vời","days":[{"dayNumber":1,"activities":[{"placeId":"attr-1","placeName":"Bảo tàng Chăm"}]}]}\n```',
                },
              ],
            },
          },
        ],
      },
    });

    const plan = await svc.plan({
      originCity: 'TP.HCM',
      destCity: 'Đà Nẵng',
      totalDays: 1,
      partySize: 2,
      budgetLevel: 'MEDIUM',
      pace: 'BALANCED',
      travelStyles: ['CULTURE'],
      places: samplePlaces,
    });

    expect(post).toHaveBeenCalledWith(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=test-key',
      expect.objectContaining({
        generationConfig: expect.objectContaining({
          responseMimeType: 'application/json',
        }),
      }),
    );
    expect(plan.title).toBe('Đà Nẵng 2N1Đ');
    expect(plan.days?.[0].activities?.[0].placeId).toBe('attr-1');
  });

  it('builds prompt using clustered dayPools when available without double models/ prefix', async () => {
    const { svc, post } = createService('gemini-flash-lite-latest');
    post.mockResolvedValue({
      data: {
        candidates: [
          { content: { parts: [{ text: '{"title":"Ok","days":[]}' }] } },
        ],
      },
    });

    await svc.plan({
      originCity: 'Hà Nội',
      destCity: 'Đà Nẵng',
      totalDays: 1,
      budgetLevel: 'LOW',
      pace: 'RELAXED',
      travelStyles: ['FOOD'],
      dietaryRestrictions: ['VEGETARIAN'],
      preferredCategories: ['nha-hang'],
      customPrompt: 'Ít đi bộ',
      lodgingName: 'Sala Danang Beach Hotel',
      places: samplePlaces,
      dayPools: [{ dayNumber: 1, places: samplePlaces.slice(0, 4) }],
      locale: 'en',
    });

    const [url, body] = post.mock.calls[0] as [
      string,
      { contents: Array<{ parts: Array<{ text: string }> }> },
    ];
    expect(url).toContain(
      '/v1beta/models/gemini-flash-lite-latest:generateContent',
    );
    const prompt = body.contents[0].parts[0].text;
    expect(prompt).toContain(
      'GEOGRAPHICALLY CLUSTERED CANDIDATE POOLS PER DAY',
    );
    expect(prompt).toContain('Sala Danang Beach Hotel');
    expect(prompt).toContain('VEGETARIAN');
    expect(prompt).toContain('OUTPUT LANGUAGE & TONE (English)');
  });

  it.each([
    [
      'network timeout',
      () => Promise.reject(new Error('timeout of 25000ms exceeded')),
    ],
    [
      'empty candidate text',
      () => Promise.resolve({ data: { candidates: [] } }),
    ],
    [
      'malformed JSON',
      () =>
        Promise.resolve({
          data: {
            candidates: [{ content: { parts: [{ text: '{bad-json' }] } }],
          },
        }),
    ],
  ])(
    'falls back deterministically without throwing when Gemini fails (%s)',
    async (_caseName, mockFactory) => {
      const { svc, post } = createService();
      post.mockImplementation(mockFactory);

      const plan = await svc.plan({
        originCity: 'TP.HCM',
        destCity: 'Đà Nẵng',
        totalDays: 1,
        budgetLevel: 'MEDIUM',
        pace: 'RELAXED',
        travelStyles: ['CULTURE'],
        places: samplePlaces,
        locale: 'vi',
      });

      expect(plan.title).toContain('Đà Nẵng');
      expect(plan.days).toHaveLength(1);
      // RELAXED fallbackSlots has 4 slots
      expect(plan.days![0].activities).toHaveLength(4);

      const activities = plan.days![0].activities!;
      const uniqueIds = new Set(activities.map((a) => a.placeId));
      expect(uniqueIds.size).toBe(4);
      // NIGHTLIFE venue (bar-1) must not be placed into daytime slots
      expect(activities.some((a) => a.placeId === 'bar-1')).toBe(false);
    },
  );
});
