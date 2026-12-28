import * as fs from 'fs';
import * as path from 'path';
import { ForbiddenException } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { INJECT_TOKENS } from '../../common/constants/inject-tokens';
import {
  aiConfig,
  appConfig,
  databaseConfig,
  jwtConfig,
  redisConfig,
} from '../../config';
import { PrismaModule } from '../../database/prisma.module';
import { PrismaService } from '../../database/prisma.service';
import { CopilotAgentService } from '../itineraries/copilot/copilot-agent.service';
import { KnowledgeModule } from '../knowledge/knowledge.module';
import { KnowledgeService } from '../knowledge/knowledge.service';
import { PlacesModule } from '../places/places.module';
import { PlacesService } from '../places/places.service';
import { WeatherCondition, WeatherSource } from '../weather/weather.constants';
import { WeatherModule } from '../weather/weather.module';
import { WeatherService } from '../weather/weather.service';
import { AdvisorToolsService } from './advisor-tools.service';
import {
  ADVISOR_CONSTANTS,
  ADVISOR_FALLBACK_MESSAGES,
  ADVISOR_TOOL_NAMES,
} from './advisor.constants';
import { AdvisorService } from './advisor.service';

describe('AdvisorService & AdvisorToolsService (Unit + Integration)', () => {
  // =========================================================================
  // PART 1: UNIT TESTS — ReAct Loop, Tool Dispatch, Circuit Breaker,
  // Score-Gap Filtering, LRU Cache & Summarization Reuse
  // =========================================================================
  describe('Unit Tests: ReAct Multi-Turn Orchestration & Token Optimization', () => {
    let advisorService: AdvisorService;
    let advisorTools: AdvisorToolsService;
    let mockPrisma: {
      aiChatSession: {
        findFirst: jest.Mock;
        create: jest.Mock;
        update: jest.Mock;
        findMany: jest.Mock;
        delete: jest.Mock;
      };
      aiChatMessage: {
        findMany: jest.Mock;
        create: jest.Mock;
      };
      user: {
        findFirst: jest.Mock;
      };
      $transaction: jest.Mock;
    };
    let mockKnowledgeService: { searchKnowledge: jest.Mock };
    let mockKnowledgeRepo: {
      findAreaIdBySlug: jest.Mock;
      findAreaBySlug: jest.Mock;
    };
    let mockPlaceRepo: { searchPlaces: jest.Mock; findById: jest.Mock };
    let mockPlacesService: { searchPlaces: jest.Mock };
    let mockWeatherService: { getTripWeather: jest.Mock };
    let mockCopilotAgent: { enqueueSessionSummarization: jest.Mock };
    let httpPostSpy: jest.SpyInstance;

    const MOCK_SESSION_ID = '11111111-2222-4333-8444-555555555555';
    const MOCK_USER_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

    beforeEach(async () => {
      mockPrisma = {
        aiChatSession: {
          findFirst: jest.fn().mockResolvedValue({
            id: MOCK_SESSION_ID,
            userId: MOCK_USER_ID,
            linkedItineraryId: null,
            title: 'Test Session',
            summary: null,
            messageCount: 0,
            createdAt: new Date(),
          }),
          create: jest.fn(),
          update: jest.fn().mockResolvedValue({}),
          findMany: jest.fn().mockResolvedValue([]),
          delete: jest.fn().mockResolvedValue({}),
        },
        aiChatMessage: {
          findMany: jest.fn().mockResolvedValue([]),
          create: jest.fn().mockResolvedValue({ id: 'msg-1' }),
        },
        user: {
          findFirst: jest.fn().mockResolvedValue({ id: MOCK_USER_ID }),
        },
        $transaction: jest
          .fn()
          .mockImplementation((ops: Promise<unknown>[]) => Promise.all(ops)),
      };

      mockKnowledgeService = {
        searchKnowledge: jest.fn(),
      };

      mockKnowledgeRepo = {
        findAreaIdBySlug: jest.fn(),
        findAreaBySlug: jest.fn(),
      };

      mockPlaceRepo = {
        searchPlaces: jest.fn(),
        findById: jest.fn(),
      };

      mockPlacesService = {
        searchPlaces: jest.fn(),
      };

      mockWeatherService = {
        getTripWeather: jest.fn(),
      };

      mockCopilotAgent = {
        enqueueSessionSummarization: jest.fn().mockResolvedValue(undefined),
      };

      const moduleRef: TestingModule = await Test.createTestingModule({
        providers: [
          AdvisorService,
          AdvisorToolsService,
          { provide: PrismaService, useValue: mockPrisma },
          {
            provide: ConfigService,
            useValue: {
              get: jest.fn((key: string, defaultVal?: string) => {
                if (key === 'GEMINI_API_KEY') return 'test-gemini-api-key';
                if (key === 'GEMINI_MODEL') return 'gemini-2.5-flash';
                return defaultVal;
              }),
            },
          },
          { provide: KnowledgeService, useValue: mockKnowledgeService },
          {
            provide: INJECT_TOKENS.KNOWLEDGE_REPOSITORY,
            useValue: mockKnowledgeRepo,
          },
          {
            provide: INJECT_TOKENS.PLACE_REPOSITORY,
            useValue: mockPlaceRepo,
          },
          { provide: PlacesService, useValue: mockPlacesService },
          { provide: WeatherService, useValue: mockWeatherService },
          {
            provide: CopilotAgentService,
            useValue: mockCopilotAgent,
          },
        ],
      }).compile();

      advisorService = moduleRef.get<AdvisorService>(AdvisorService);
      advisorTools = moduleRef.get<AdvisorToolsService>(AdvisorToolsService);

      // Spy on internal axios httpClient
      httpPostSpy = jest.spyOn(
        (advisorService as unknown as { httpClient: { post: jest.Mock } })
          .httpClient,
        'post',
      );
    });

    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('1. Direct Answer + Initial Turn LRU Cache: answers directly on 1st call and serves 2nd identical initial query from RAM with 0 Gemini HTTP calls', async () => {
      httpPostSpy.mockResolvedValueOnce({
        data: {
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: 'Bạn có thể tạo lịch trình chi tiết kèm bản đồ GPS tại trang Lập Lịch Trình (/planner).',
                  },
                ],
              },
            },
          ],
        },
      });

      const executeToolSpy = jest.spyOn(advisorTools, 'executeTool');

      // 1st call: hits Gemini API
      const firstResult = await advisorService.chat(
        {
          message: 'Làm sao để tạo lịch trình tự động trên web?',
          sessionId: MOCK_SESSION_ID,
        },
        MOCK_USER_ID,
      );

      expect(httpPostSpy).toHaveBeenCalledTimes(1);
      expect(executeToolSpy).not.toHaveBeenCalled();
      expect(firstResult.reply).toContain('/planner');

      // 2nd call (new user / initial session turn with same question, different punctuation): hits RAM LRU cache -> 0 new Gemini HTTP calls!
      const secondResult = await advisorService.chat(
        {
          message: '  làm sao để tạo lịch trình tự động trên web?! ',
          sessionId: MOCK_SESSION_ID,
        },
        MOCK_USER_ID,
      );

      expect(httpPostSpy).toHaveBeenCalledTimes(1);
      expect(secondResult.reply).toBe(firstResult.reply);
    });

    it('2. RAG Tool Call + Score-Gap Filtering + areaSlug Cache: prunes noisy tail chunks when top chunk is HIGH confidence', async () => {
      mockKnowledgeRepo.findAreaIdBySlug.mockResolvedValueOnce(5);
      mockKnowledgeService.searchKnowledge.mockResolvedValueOnce([
        {
          chunk_id: 'chunk-1',
          document_id: 'doc-1',
          chunk_index: 2,
          content: 'Giá vé cáp treo Bà Nà Hills khứ hồi người lớn: 900.000đ.',
          metadata: {
            sectionTitle: 'Giá vé tham quan',
            breadcrumbs: 'Cẩm nang Đà Nẵng > Giá vé tham quan > Bà Nà Hills',
            categoryTags: ['ticket'],
          },
          document_title: 'Cẩm nang Du lịch Đà Nẵng - Hội An',
          source_type: 'curated_guide',
          source_url: 'data/knowledge/01-da-nang-hoi-an.md',
          area_id: 5,
          similarity_score: 0.7842,
        },
        {
          chunk_id: 'chunk-noise',
          document_id: 'doc-1',
          chunk_index: 9,
          content: 'Thông tin không liên quan về lịch sử cầu cổ.',
          metadata: {
            sectionTitle: 'Lịch sử',
            breadcrumbs: 'Cẩm nang Đà Nẵng > Lịch sử',
            categoryTags: ['history'],
          },
          document_title: 'Cẩm nang Du lịch Đà Nẵng - Hội An',
          source_type: 'curated_guide',
          source_url: 'data/knowledge/01-da-nang-hoi-an.md',
          area_id: 5,
          similarity_score: 0.291, // Low similarity noise chunk -> should be pruned by Score-Gap Filter
        },
      ]);

      // Turn 1: Gemini requests query_travel_knowledge
      httpPostSpy.mockResolvedValueOnce({
        data: {
          candidates: [
            {
              content: {
                parts: [
                  {
                    functionCall: {
                      name: ADVISOR_TOOL_NAMES.QUERY_TRAVEL_KNOWLEDGE,
                      args: {
                        query: 'giá vé cáp treo Bà Nà Hills',
                        areaSlug: 'da-nang',
                      },
                    },
                  },
                ],
              },
            },
          ],
        },
      });

      // Turn 2: Gemini synthesizes final grounded answer from functionResponse
      httpPostSpy.mockResolvedValueOnce({
        data: {
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: 'Giá vé cáp treo Bà Nà Hills khứ hồi dành cho người lớn ngoại tỉnh là **900.000 VNĐ/người**.\n> Nguồn tham khảo: Cẩm nang Du lịch Đà Nẵng - Hội An > Giá vé tham quan > Bà Nà Hills',
                  },
                ],
              },
            },
          ],
        },
      });

      await advisorService.chat(
        {
          message: 'Giá vé Bà Nà Hills hiện tại bao nhiêu?',
          sessionId: MOCK_SESSION_ID,
        },
        MOCK_USER_ID,
      );

      expect(httpPostSpy).toHaveBeenCalledTimes(2);
      expect(mockKnowledgeRepo.findAreaIdBySlug).toHaveBeenCalledTimes(1);
      // Score-Gap Filter must retain only the high-confidence chunk (0.7842) and drop the noisy 0.291 chunk
      const secondCallContents = httpPostSpy.mock.calls[1][1].contents;
      const toolRespChunks =
        secondCallContents[secondCallContents.length - 1].parts[0]
          .functionResponse.response.chunks;
      expect(toolRespChunks).toHaveLength(1);
      expect(toolRespChunks[0]).toMatchObject({
        documentTitle: 'Cẩm nang Du lịch Đà Nẵng - Hội An',
        similarityScore: 0.784,
      });

      // Verify in-memory areaSlugCache hits on subsequent tool call for the same slug without hitting DB again
      mockKnowledgeService.searchKnowledge.mockResolvedValueOnce([]);
      await advisorTools.executeTool(
        ADVISOR_TOOL_NAMES.QUERY_TRAVEL_KNOWLEDGE,
        { query: 'cầu Rồng phun lửa', areaSlug: 'da-nang' },
      );
      expect(mockKnowledgeRepo.findAreaIdBySlug).toHaveBeenCalledTimes(1);
    });

    it('3. Multi-Hop Tool Execution & History PlaceId Bridging + Summarization Delegation', async () => {
      const PLACE_ID = '99999999-8888-4777-8666-555555555555';

      // Simulate session reaching SUMMARIZATION_THRESHOLD (8 existing messages + 2 new = 10)
      mockPrisma.aiChatSession.findFirst.mockResolvedValueOnce({
        id: MOCK_SESSION_ID,
        userId: MOCK_USER_ID,
        linkedItineraryId: null,
        title: 'Test Session',
        summary: 'Khách thích ăn hải sản bình dân tại Đà Nẵng.',
        messageCount: 8,
        createdAt: new Date(),
      });

      // Simulate historical AGENT message containing discovered places in toolResults
      mockPrisma.aiChatMessage.findMany.mockResolvedValueOnce([
        {
          id: 'hist-1',
          sender: 'AGENT',
          content: 'Mình gợi ý quán Hải Sản Năm Đảnh.',
          toolResults: {
            places: [
              {
                id: PLACE_ID,
                name: 'Hải Sản Năm Đảnh',
              },
            ],
          },
          createdAt: new Date(),
        },
        {
          id: 'hist-0',
          sender: 'USER',
          content: 'Gợi ý quán hải sản bình dân ở Đà Nẵng',
          toolResults: null,
          createdAt: new Date(Date.now() - 5000),
        },
      ]);

      mockPlaceRepo.findById.mockResolvedValueOnce({
        id: PLACE_ID,
        name: 'Hải Sản Năm Đảnh',
        address: '139/59/38 Trần Quang Khải, Sơn Trà',
        ratingAvg: 4.5,
        reviewCount: 1200,
        priceLevel: 'LOW',
        phone: '0905123456',
        website: null,
        openingHours: { mon_sun: '10:00 - 20:30' },
        description: 'Hải sản tươi sống đồng giá bình dân.',
        latitude: 16.091,
        longitude: 108.241,
        category: { name: 'Nhà hàng' },
        area: { name: 'Đà Nẵng' },
        images: [
          { isPrimary: true, imageUrl: 'https://example.com/nam-danh.jpg' },
        ],
        sources: [],
      });

      // Turn 1: Gemini sees placeId in history and calls get_place_detail directly
      httpPostSpy.mockResolvedValueOnce({
        data: {
          candidates: [
            {
              content: {
                parts: [
                  {
                    functionCall: {
                      name: ADVISOR_TOOL_NAMES.GET_PLACE_DETAIL,
                      args: { placeId: PLACE_ID },
                    },
                  },
                ],
              },
            },
          ],
        },
      });

      // Turn 2: Gemini returns final text
      httpPostSpy.mockResolvedValueOnce({
        data: {
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: 'Hải Sản Năm Đảnh mở cửa từ 10:00 - 20:30 hàng ngày, hotline 0905123456.',
                  },
                ],
              },
            },
          ],
        },
      });

      const result = await advisorService.chat(
        {
          message: 'Quán đó mở cửa mấy giờ và số điện thoại bao nhiêu?',
          sessionId: MOCK_SESSION_ID,
        },
        MOCK_USER_ID,
      );

      // Verify history bridging injected placeId into Gemini contents
      const firstRequestPayload = httpPostSpy.mock.calls[0][1];
      expect(firstRequestPayload.contents[1].parts[0].text).toContain(
        `Hải Sản Năm Đảnh (placeId: ${PLACE_ID})`,
      );
      // Verify session.summary was injected into systemInstruction
      expect(firstRequestPayload.systemInstruction.parts[0].text).toContain(
        'Khách thích ăn hải sản bình dân tại Đà Nẵng.',
      );
      // Verify CopilotAgentService.enqueueSessionSummarization was triggered when messageCount + 2 >= 10
      expect(mockCopilotAgent.enqueueSessionSummarization).toHaveBeenCalledWith(
        MOCK_SESSION_ID,
      );
      expect(result.places).toHaveLength(1);
      expect(result.places[0].id).toBe(PLACE_ID);
    });

    it('4. Circuit Breaker (MAX_TOOL_TURNS = 3): breaks infinite tool loop after 3 turns and forces synthesis without tools', async () => {
      mockKnowledgeService.searchKnowledge.mockResolvedValue([]);

      for (let i = 0; i < ADVISOR_CONSTANTS.MAX_TOOL_TURNS; i++) {
        httpPostSpy.mockResolvedValueOnce({
          data: {
            candidates: [
              {
                content: {
                  parts: [
                    {
                      functionCall: {
                        name: ADVISOR_TOOL_NAMES.QUERY_TRAVEL_KNOWLEDGE,
                        args: { query: `loop query ${i}` },
                      },
                    },
                  ],
                },
              },
            ],
          },
        });
      }

      // 4th call is the forced synthesis call (without tools)
      httpPostSpy.mockResolvedValueOnce({
        data: {
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: 'Tổng hợp sau khi ngắt mạch an toàn Circuit Breaker.',
                  },
                ],
              },
            },
          ],
        },
      });

      const result = await advisorService.chat(
        { message: 'Câu hỏi phức tạp', sessionId: MOCK_SESSION_ID },
        MOCK_USER_ID,
      );

      expect(httpPostSpy).toHaveBeenCalledTimes(
        ADVISOR_CONSTANTS.MAX_TOOL_TURNS + 1,
      );
      const fourthCallBody = httpPostSpy.mock.calls[3][1];
      expect(fourthCallBody.tools).toBeUndefined();
      expect(result.reply).toBe(
        'Tổng hợp sau khi ngắt mạch an toàn Circuit Breaker.',
      );
    });

    it('5. Network Failure Resilience: catches HTTP errors and returns user-friendly fallback message without caching failed responses', async () => {
      httpPostSpy.mockRejectedValueOnce(
        new Error('Request timeout of 30000ms exceeded'),
      );

      const result = await advisorService.chat(
        { message: 'Tư vấn Đà Lạt', sessionId: MOCK_SESSION_ID },
        MOCK_USER_ID,
      );

      expect(result.reply).toBe(ADVISOR_FALLBACK_MESSAGES.NETWORK_ERROR);
      expect(result.places).toEqual([]);
      expect(mockPrisma.aiChatMessage.create).toHaveBeenCalledTimes(2);
    });

    it('5b. Session Ownership Protection (IDOR prevention): forbids reading or deleting another user session', async () => {
      await expect(
        advisorService.getSessionMessages(MOCK_SESSION_ID, 'stranger-user-id'),
      ).rejects.toThrow(ForbiddenException);

      await expect(
        advisorService.deleteSession(MOCK_SESSION_ID, undefined),
      ).rejects.toThrow(ForbiddenException);
    });

    it('5c. Tool search_places delegates to PlacesService 3-step search with landmark and openNow', async () => {
      mockKnowledgeRepo.findAreaIdBySlug.mockResolvedValueOnce(5);
      mockPlacesService.searchPlaces.mockResolvedValueOnce({
        items: [
          {
            id: 'place-mt-1',
            name: 'Trà sữa Biển Xanh',
            description: 'Không gian thoáng mát view biển Mỹ Khê',
            address: '12 Võ Nguyên Giáp',
            district: 'Sơn Trà',
            city: 'Đà Nẵng',
            latitude: 16.057,
            longitude: 108.248,
            distanceMeters: 420,
            ratingAvg: 4.7,
            reviewCount: 85,
            imageCount: 4,
            priceLevel: 'MEDIUM',
            phone: null,
            website: null,
            openingHours: null,
            isOpenNow: true,
            primaryImage: 'https://cdn.example.com/tea.jpg',
            category: { id: 2, name: 'Cà phê', slug: 'ca-phe', iconUrl: null },
            area: { id: 5, name: 'Đà Nẵng', slug: 'da-nang' },
          },
        ],
        meta: { totalItems: 1, page: 1, limit: 5, totalPages: 1 },
        isFallback: true,
      });

      const outcome = await advisorTools.executeTool(
        ADVISOR_TOOL_NAMES.SEARCH_PLACES,
        {
          keyword: 'trà sữa mát mẻ',
          landmark: 'Mỹ Khê',
          areaSlug: 'da-nang',
          categorySlug: 'ca-phe',
          openNow: true,
          radiusMeters: 3000,
        },
      );

      expect(mockPlacesService.searchPlaces).toHaveBeenCalledWith(
        expect.objectContaining({
          keyword: 'trà sữa mát mẻ gần Mỹ Khê',
          areaId: 5,
          areaSlug: 'da-nang',
          categorySlugs: ['ca-phe'],
          openNow: true,
          radiusMeters: 3000,
        }),
      );
      expect(mockPlaceRepo.searchPlaces).not.toHaveBeenCalled();
      expect(outcome.toolResponsePayload).toMatchObject({
        status: 'SUCCESS',
        isSemanticFallback: true,
      });
      expect(outcome.discoveredPlaces[0].id).toBe('place-mt-1');
    });

    it('5d. Tool get_weather_forecast resolves area coordinates and returns WeatherService forecast', async () => {
      mockKnowledgeRepo.findAreaBySlug.mockResolvedValueOnce({
        id: 86,
        slug: 'da-lat',
        name: 'Đà Lạt',
        bboxMinLat: 11.88,
        bboxMaxLat: 12.0,
        bboxMinLng: 108.38,
        bboxMaxLng: 108.52,
      });
      mockWeatherService.getTripWeather.mockResolvedValueOnce({
        destination: 'Đà Lạt',
        coordinates: { lat: 11.94, lng: 108.45 },
        timezone: 'Asia/Ho_Chi_Minh',
        hasForecastDays: true,
        days: [
          {
            dayNumber: 1,
            date: '2026-12-10',
            source: WeatherSource.FORECAST,
            isForecast: true,
            condition: WeatherCondition.COLD,
            labelVi: 'Nhiều mây, dịu mát',
            tempMinC: 13,
            tempMaxC: 21,
            tempAvgC: 17,
            precipitationProbabilityMax: 15,
            uvIndexMax: 6,
            weatherCode: 3,
          },
        ],
        guidance: 'Mang áo khoác ấm vào sáng sớm và tối.',
      });

      const outcome = await advisorTools.executeTool(
        ADVISOR_TOOL_NAMES.GET_WEATHER_FORECAST,
        { areaSlug: 'da-lat', startDate: '2026-12-10', days: 2 },
      );

      expect(mockWeatherService.getTripWeather).toHaveBeenCalledWith(
        expect.objectContaining({
          lat: 11.94,
          lng: 108.45,
          destination: 'Đà Lạt',
          startDate: '2026-12-10',
          totalDays: 2,
        }),
      );
      expect(outcome.toolResponsePayload).toMatchObject({
        status: 'SUCCESS',
        destination: 'Đà Lạt',
        hasForecastDays: true,
      });
    });

    it('5e. Gemini Retry Resilience: retries transient 503 error and succeeds without returning fallback error', async () => {
      const transientErr = Object.assign(new Error('Service Unavailable'), {
        response: { status: 503 },
      });
      httpPostSpy.mockRejectedValueOnce(transientErr).mockResolvedValueOnce({
        data: {
          candidates: [
            {
              content: {
                parts: [
                  { text: 'Đà Nẵng mùa khô rất đẹp từ tháng 2 đến tháng 8.' },
                ],
              },
            },
          ],
        },
      });

      const result = await advisorService.chat(
        {
          message: 'Thời tiết Đà Nẵng tháng 3 thế nào?',
          sessionId: MOCK_SESSION_ID,
        },
        MOCK_USER_ID,
      );

      expect(httpPostSpy).toHaveBeenCalledTimes(2);
      expect(result.reply).toBe(
        'Đà Nẵng mùa khô rất đẹp từ tháng 2 đến tháng 8.',
      );
    }, 10000);

    it('5f. SSE Streaming: emits session, status, delta chunks, and done events from Readable SSE stream & LRU cache', async () => {
      const { Readable } = await import('stream');
      const ssePayload = [
        `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: 'Xin chào ' }] } }] })}\n\n`,
        `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: 'Đà Lạt!' }] } }] })}\n\n`,
        'data: [DONE]\n\n',
      ];
      httpPostSpy.mockResolvedValueOnce({
        data: Readable.from(ssePayload),
      });

      const events: Array<{ type: string; [key: string]: unknown }> = [];
      const streamRes = await advisorService.chat(
        { message: 'Chào Đà Lạt stream', sessionId: MOCK_SESSION_ID },
        MOCK_USER_ID,
        'vi',
        {
          onEvent: (ev) => events.push(ev),
        },
      );

      expect(streamRes.reply).toBe('Xin chào Đà Lạt!');
      expect(events).toEqual([
        { type: 'session', sessionId: MOCK_SESSION_ID },
        { type: 'status', step: 'thinking' },
        { type: 'delta', text: 'Xin chào ' },
        { type: 'delta', text: 'Đà Lạt!' },
        {
          type: 'done',
          sessionId: MOCK_SESSION_ID,
          reply: 'Xin chào Đà Lạt!',
          places: [],
        },
      ]);

      // Subsequent identical initial query serves full streamed events from LRU cache with 0 Gemini calls
      const cachedEvents: Array<{ type: string; [key: string]: unknown }> = [];
      await advisorService.chat(
        { message: 'Chào Đà Lạt stream', sessionId: MOCK_SESSION_ID },
        MOCK_USER_ID,
        'vi',
        {
          onEvent: (ev) => cachedEvents.push(ev),
        },
      );

      expect(httpPostSpy).toHaveBeenCalledTimes(1);
      expect(cachedEvents.map((e) => e.type)).toEqual([
        'session',
        'delta',
        'done',
      ]);
      expect(cachedEvents[1]).toEqual({
        type: 'delta',
        text: 'Xin chào Đà Lạt!',
      });
    });

    it('5g. Partial-Buffer Preservation: retains streamed text on mid-stream network failure without emitting duplicate done or caching truncated reply', async () => {
      const { Readable } = await import('stream');
      async function* failingStream() {
        yield `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: 'Đà Lạt tháng 12 se lạnh, ' }] } }] })}\n\n`;
        await Promise.resolve();
        throw new Error('ECONNRESET');
      }
      httpPostSpy.mockResolvedValueOnce({
        data: Readable.from(failingStream()),
      });

      const events: Array<{ type: string; [key: string]: unknown }> = [];
      const res = await advisorService.chat(
        {
          message: 'Hỏi thời tiết Đà Lạt rớt mạng',
          sessionId: MOCK_SESSION_ID,
        },
        MOCK_USER_ID,
        'vi',
        {
          onEvent: (ev) => events.push(ev),
        },
      );

      expect(res.reply).toBe('Đà Lạt tháng 12 se lạnh,');
      expect(events.map((e) => e.type)).toEqual([
        'session',
        'status',
        'delta',
        'error',
      ]);
      expect(events.some((e) => e.type === 'done')).toBe(false);
      // Persists partial reply to DB
      expect(mockPrisma.aiChatMessage.create).toHaveBeenLastCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            sender: 'AGENT',
            content: 'Đà Lạt tháng 12 se lạnh,',
          }),
        }),
      );

      // Must NOT cache truncated answer in LRU cache -> 2nd call hits Gemini again
      httpPostSpy.mockResolvedValueOnce({
        data: Readable.from([
          `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: 'Đầy đủ.' }] } }] })}\n\n`,
        ]),
      });
      await advisorService.chat(
        {
          message: 'Hỏi thời tiết Đà Lạt rớt mạng',
          sessionId: MOCK_SESSION_ID,
        },
        MOCK_USER_ID,
        'vi',
        { onEvent: () => {} },
      );
      expect(httpPostSpy).toHaveBeenCalledTimes(2);
    });
  });

  // =========================================================================
  // PART 2: INTEGRATION TESTS — Real NestJS DI + Live PostgreSQL / pgvector
  // =========================================================================
  const hasDbConfig = Boolean(
    process.env.DATABASE_URL ||
    fs.existsSync(path.resolve(__dirname, '../../../.env')),
  );
  const describeIfDb = hasDbConfig ? describe : describe.skip;

  describeIfDb(
    'Integration Tests: Live PostgreSQL (pgvector Knowledge + PostGIS Places)',
    () => {
      let moduleRef: TestingModule;
      let advisorTools: AdvisorToolsService;

      beforeAll(async () => {
        moduleRef = await Test.createTestingModule({
          imports: [
            ConfigModule.forRoot({
              isGlobal: true,
              load: [
                appConfig,
                databaseConfig,
                jwtConfig,
                redisConfig,
                aiConfig,
              ],
            }),
            PrismaModule,
            KnowledgeModule,
            PlacesModule,
            WeatherModule,
          ],
          providers: [AdvisorToolsService, AdvisorService],
        }).compile();

        await moduleRef.init();
        advisorTools = moduleRef.get<AdvisorToolsService>(AdvisorToolsService);
      });

      afterAll(async () => {
        if (moduleRef) {
          await moduleRef.close();
        }
      });

      it('6. [Integration] query_travel_knowledge retrieves Platform Handbook chunk from live pgvector DB', async () => {
        const outcome = await advisorTools.executeTool(
          ADVISOR_TOOL_NAMES.QUERY_TRAVEL_KNOWLEDGE,
          {
            query:
              'phân quyền thành viên nhóm Owner Editor Viewer và biểu quyết đề xuất',
            areaSlug: 'viet-nam',
          },
        );

        expect(outcome.toolResponsePayload.status).toBe('SUCCESS');
        const chunks = outcome.toolResponsePayload.chunks as Array<{
          documentTitle: string;
          similarityScore: number;
        }>;
        expect(chunks.length).toBeGreaterThan(0);
        expect(chunks[0].documentTitle).toContain('TripGenie');
        expect(chunks[0].similarityScore).toBeGreaterThanOrEqual(
          ADVISOR_CONSTANTS.MIN_KNOWLEDGE_SIMILARITY,
        );
      }, 25000);

      it('7. [Integration] query_travel_knowledge resolves areaSlug="da-nang" and retrieves Da Nang handbook chunk', async () => {
        const outcome = await advisorTools.executeTool(
          ADVISOR_TOOL_NAMES.QUERY_TRAVEL_KNOWLEDGE,
          {
            query:
              'giá vé cáp treo Bà Nà Hills và lệnh cấm xe tay ga bán đảo Sơn Trà',
            areaSlug: 'da-nang',
          },
        );

        expect(outcome.toolResponsePayload.status).toBe('SUCCESS');
        const chunks = outcome.toolResponsePayload.chunks as Array<{
          documentTitle: string;
        }>;
        expect(chunks.length).toBeGreaterThan(0);
        expect(chunks.some((ch) => ch.documentTitle.includes('Đà Nẵng'))).toBe(
          true,
        );
      }, 25000);

      it('8. [Integration] search_places & get_place_detail execute against live PostGIS places table', async () => {
        const searchOutcome = await advisorTools.executeTool(
          ADVISOR_TOOL_NAMES.SEARCH_PLACES,
          {
            areaSlug: 'da-nang',
            limit: 3,
          },
        );

        expect(searchOutcome.toolResponsePayload.status).toBe('SUCCESS');
        expect(searchOutcome.discoveredPlaces.length).toBeGreaterThan(0);
        expect(searchOutcome.discoveredPlaces.length).toBeLessThanOrEqual(3);

        const samplePlace = searchOutcome.discoveredPlaces[0];
        expect(samplePlace.id).toBeDefined();
        expect(samplePlace.name).toBeTruthy();

        const detailOutcome = await advisorTools.executeTool(
          ADVISOR_TOOL_NAMES.GET_PLACE_DETAIL,
          {
            placeId: samplePlace.id,
          },
        );

        expect(detailOutcome.toolResponsePayload.status).toBe('SUCCESS');
        expect(detailOutcome.discoveredPlaces).toHaveLength(1);
        expect(detailOutcome.discoveredPlaces[0].id).toBe(samplePlace.id);
      }, 20000);
    },
  );
});
