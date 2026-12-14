import * as fs from 'fs';
import * as path from 'path';
import { performance } from 'perf_hooks';
import { NestFactory } from '@nestjs/core';
import { PlaceStatus } from '@prisma/client';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/database/prisma.service';
import { PlacesService } from '../src/modules/places/places.service';
import { KnowledgeService } from '../src/modules/knowledge/knowledge.service';
import { AdvisorService } from '../src/modules/advisor/advisor.service';
import { TransitService } from '../src/modules/itineraries/services/transit.service';
import { ItineraryPlannerService } from '../src/modules/itineraries/services/itinerary-planner.service';
import {
  BudgetLevelEnum,
  IntracityModeEnum,
  TransitModeEnum,
  TravelPaceEnum,
} from '../src/modules/itineraries/dto/generate-itinerary.dto';
import {
  optimizeDayRoute,
  type OptimizableActivity,
} from '../src/modules/itineraries/services/route-optimizer/day-route-optimizer';
import { classifyActivityRole } from '../src/common/utils/brand-key.util';
import { haversineMeters } from '../src/common/utils/geo.util';
import { timeToMinutes } from '../src/common/utils/time-of-day.util';
import type { AppLocale } from '../src/common/i18n/locale.util';

interface LatencySummary {
  count: number;
  minMs: number;
  meanMs: number;
  p50Ms: number;
  p95Ms: number;
  maxMs: number;
}

const ADVISOR_CALL_DELAY_MS = 1800;

function round1(val: number): number {
  return Math.round(val * 10) / 10;
}

function summarizeLatencies(samples: number[]): LatencySummary {
  if (samples.length === 0) {
    return { count: 0, minMs: 0, meanMs: 0, p50Ms: 0, p95Ms: 0, maxMs: 0 };
  }
  const sorted = [...samples].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const p50Idx = Math.min(sorted.length - 1, Math.ceil(0.5 * sorted.length) - 1);
  const p95Idx = Math.min(sorted.length - 1, Math.ceil(0.95 * sorted.length) - 1);
  return {
    count: sorted.length,
    minMs: round1(sorted[0]),
    meanMs: round1(sum / sorted.length),
    p50Ms: round1(sorted[p50Idx]),
    p95Ms: round1(sorted[p95Idx]),
    maxMs: round1(sorted[sorted.length - 1]),
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function futureIsoDate(daysFromNow: number): string {
  const d = new Date(Date.now() + daysFromNow * 86_400_000);
  return d.toISOString().slice(0, 10);
}

function normalizeText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase();
}

function computeRouteDistanceMeters(items: readonly OptimizableActivity[]): number {
  let total = 0;
  for (let i = 0; i < items.length - 1; i++) {
    const a = items[i];
    const b = items[i + 1];
    if (
      a.latitude != null &&
      a.longitude != null &&
      b.latitude != null &&
      b.longitude != null
    ) {
      total += haversineMeters(
        { lat: a.latitude, lng: a.longitude },
        { lat: b.latitude, lng: b.longitude },
      );
    }
  }
  return total;
}

async function runBenchmark(): Promise<void> {
  console.log('==========================================================');
  console.log('  TRIPGENIE AI & ALGORITHM LIVE BENCHMARK');
  console.log('==========================================================\n');

  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error', 'warn'],
  });

  const prisma = app.get(PrismaService);
  const placesService = app.get(PlacesService);
  const knowledgeService = app.get(KnowledgeService);
  const advisorService = app.get(AdvisorService);
  const transitService = app.get(TransitService);
  const plannerService = app.get(ItineraryPlannerService);

  const createdSessionIds: string[] = [];
  const createdItineraryIds: string[] = [];

  try {
    const benchmarkUser = await prisma.user.findFirst({
      orderBy: { createdAt: 'asc' },
      select: { id: true, email: true },
    });
    if (!benchmarkUser) {
      throw new Error('No existing user found in DB to run authenticated AI benchmarks.');
    }
    console.log(`Benchmark actor resolved from DB: ${benchmarkUser.email} (${benchmarkUser.id})\n`);

    // -----------------------------------------------------------------------
    // SUITE A: Explore 3-Step Search (Lexical + Spatial + Semantic pgvector)
    // -----------------------------------------------------------------------
    console.log('[Suite A] Running Explore 3-Step Search (12 queries)...');
    const exploreQueries: Array<{
      id: string;
      keyword: string;
      locale: AppLocale;
      expectedTerms: string[];
    }> = [
      { id: 'E01', keyword: 'cafe gần Cầu Rồng Đà Nẵng', locale: 'vi', expectedTerms: ['da nang', 'ca phe', 'cafe', 'coffee'] },
      { id: 'E02', keyword: 'trong bán kính 2km cafe và nhà hàng gần Cầu Rồng, Đà Nẵng', locale: 'vi', expectedTerms: ['da nang'] },
      { id: 'E03', keyword: 'quán trà sữa mát mẻ gần Mỹ Khê', locale: 'vi', expectedTerms: ['da nang', 'tra sua', 'ca phe', 'cafe'] },
      { id: 'E04', keyword: 'bánh mì Hội An', locale: 'vi', expectedTerms: ['hoi an', 'quang nam', 'banh mi'] },
      { id: 'E05', keyword: 'coffee shop near My Khe beach', locale: 'en', expectedTerms: ['da nang', 'coffee', 'cafe'] },
      { id: 'E06', keyword: 'nhà hàng hải sản Đà Nẵng', locale: 'vi', expectedTerms: ['da nang', 'hai san', 'nha hang'] },
      { id: 'E07', keyword: 'Chùa Linh Ứng', locale: 'vi', expectedTerms: ['linh ung'] },
      { id: 'E08', keyword: 'quán cafe yên tĩnh Đà Lạt', locale: 'vi', expectedTerms: ['da lat', 'lam dong', 'cafe', 'ca phe'] },
      { id: 'E09', keyword: 'phở ngon Hà Nội', locale: 'vi', expectedTerms: ['ha noi', 'pho'] },
      { id: 'E10', keyword: 'bảo tàng lịch sử TP.HCM', locale: 'vi', expectedTerms: ['ho chi minh', 'bao tang'] },
      { id: 'E11', keyword: 'chỗ chill ngắm hoàng hôn Phú Quốc', locale: 'vi', expectedTerms: ['phu quoc', 'kien giang'] },
      { id: 'E12', keyword: 'Highlands Coffee', locale: 'vi', expectedTerms: ['highlands'] },
      { id: 'E13', keyword: 'quán cafe view đẹp Đà Lạt', locale: 'vi', expectedTerms: ['da lat', 'ca phe', 'cafe', 'coffee'] },
      { id: 'E14', keyword: 'nhà hàng gần biển Nha Trang', locale: 'vi', expectedTerms: ['nha trang', 'khanh hoa'] },
      { id: 'E15', keyword: 'khách sạn gần Chợ Bến Thành TP.HCM', locale: 'vi', expectedTerms: ['ho chi minh', 'ben thanh'] },
      { id: 'E16', keyword: 'bún bò Huế', locale: 'vi', expectedTerms: ['hue', 'thua thien hue', 'bun bo'] },
      { id: 'E17', keyword: 'seafood restaurant in Da Nang', locale: 'en', expectedTerms: ['da nang', 'hai san', 'seafood'] },
      { id: 'E18', keyword: 'cafe quanh đây 3km', locale: 'vi', expectedTerms: ['ca phe', 'cafe', 'coffee'] },
      { id: 'E19', keyword: 'cầu Rồng Đà Nẵng', locale: 'vi', expectedTerms: ['cau rong', 'da nang'] },
      { id: 'E20', keyword: 'check in sống ảo Hội An', locale: 'vi', expectedTerms: ['hoi an', 'quang nam'] },
    ];

    const exploreResults: Array<Record<string, unknown>> = [];
    for (const q of exploreQueries) {
      const t0 = performance.now();
      const res = await placesService.searchPlaces(
        { keyword: q.keyword, limit: 10 },
        q.locale,
      );
      const latencyMs = round1(performance.now() - t0);
      const top5Text = normalizeText(
        res.items
          .slice(0, 5)
          .map((item) =>
            `${item.name} ${item.city ?? ''} ${item.address ?? ''} ${item.category?.name ?? ''}`,
          )
          .join(' | '),
      );
      const hitAt5 =
        res.items.length > 0 &&
        q.expectedTerms.some((term) => top5Text.includes(normalizeText(term)));

      exploreResults.push({
        id: q.id,
        keyword: q.keyword,
        locale: q.locale,
        latencyMs,
        totalItems: res.meta.totalItems,
        returnedTop5: res.items.slice(0, 5).map((i) => ({
          id: i.id,
          name: i.name,
          city: i.city,
          category: i.category?.slug,
        })),
        isFallback: Boolean(res.isFallback),
        hitAt5,
      });
      await sleep(250);
    }

    const exploreHits = exploreResults.filter((r) => r.hitAt5).length;
    const exploreSummary = {
      totalQueries: exploreResults.length,
      hitsAt5: exploreHits,
      hitRateAt5Percent: round1((exploreHits / exploreResults.length) * 100),
      latency: summarizeLatencies(exploreResults.map((r) => Number(r.latencyMs))),
    };
    console.log(
      `  -> HitRate@5: ${exploreHits}/${exploreResults.length} (${exploreSummary.hitRateAt5Percent}%), P50=${exploreSummary.latency.p50Ms}ms, P95=${exploreSummary.latency.p95Ms}ms\n`,
    );

    // -----------------------------------------------------------------------
    // SUITE B: Knowledge Base RAG (Hybrid pgvector + pg_trgm)
    // -----------------------------------------------------------------------
    console.log('[Suite B] Running Knowledge Base RAG (10 queries)...');
    const knowledgeQueries: Array<{
      id: string;
      query: string;
      expectedTerms: string[];
    }> = [
      { id: 'K01', query: 'Bà Nà Hills giá vé người lớn và trẻ em tính chiều cao thế nào?', expectedTerms: ['ba na', 'cap treo', 'cm'] },
      { id: 'K02', query: 'Lên bán đảo Sơn Trà có được đi xe tay ga không?', expectedTerms: ['son tra', 'tay ga'] },
      { id: 'K03', query: 'Làm sao tránh bị cân thiếu hải sản tươi sống ở miền Trung?', expectedTerms: ['hai san', 'can', 'gia'] },
      { id: 'K04', query: 'Kinh nghiệm tham quan Phố cổ Hội An và đi thuyền thả đèn hoa đăng?', expectedTerms: ['hoi an', 'pho co', 'den'] },
      { id: 'K05', query: 'Đi Đà Lạt mùa nào đẹp nhất và cần chuẩn bị trang phục gì?', expectedTerms: ['da lat', 'lanh', 'mua'] },
      { id: 'K06', query: 'Kinh nghiệm đi cáp treo Hòn Thơm và tham quan Nam đảo Phú Quốc?', expectedTerms: ['phu quoc', 'hon thom', 'cap treo'] },
      { id: 'K07', query: 'Các món ăn đặc sản nổi tiếng ở Hà Nội?', expectedTerms: ['ha noi', 'pho', 'bun'] },
      { id: 'K08', query: 'Lưu ý an toàn khi đi đèo hoặc leo đỉnh Fansipan ở Sa Pa?', expectedTerms: ['sa pa', 'fansipan', 'sapa'] },
      { id: 'K09', query: 'Đi lặn biển ngắm san hô hoặc tham quan đảo ở Nha Trang cần lưu ý gì?', expectedTerms: ['nha trang', 'san ho', 'dao'] },
      { id: 'K10', query: 'Gợi ý vui chơi buổi tối ở trung tâm Quận 1 TP.HCM?', expectedTerms: ['ho chi minh', 'quan 1', 'buoi toi', 'pho di bo'] },
      { id: 'K11', query: 'Đi Đà Nẵng nên ăn đặc sản gì và ở khu vực nào tiện di chuyển?', expectedTerms: ['da nang', 'mi quang', 'hai san'] },
      { id: 'K12', query: 'Cầu Rồng Đà Nẵng phun lửa và phun nước vào mấy giờ cuối tuần?', expectedTerms: ['cau rong', 'phun lua', '21'] },
      { id: 'K13', query: 'Kinh nghiệm di chuyển và thuê xe máy an toàn tại Đà Lạt?', expectedTerms: ['da lat', 'xe may', 'deo'] },
      { id: 'K14', query: 'Thời điểm nào thích hợp nhất để đi du lịch biển Phú Quốc?', expectedTerms: ['phu quoc', 'mua kho', 'thang'] },
      { id: 'K15', query: 'Lưu ý trang phục và giờ mở cửa khi tham quan lăng tẩm ở Huế hoặc phố cổ?', expectedTerms: ['lich su', 'trang phuc', 'gio'] },
    ];

    const knowledgeResults: Array<Record<string, unknown>> = [];
    for (const kq of knowledgeQueries) {
      const t0 = performance.now();
      const chunks = await knowledgeService.searchKnowledge(kq.query, {
        limit: 3,
        minSimilarity: 0.25,
      });
      const latencyMs = round1(performance.now() - t0);
      const combined = normalizeText(
        chunks.map((c) => `${c.document_title} ${c.breadcrumbs} ${c.content}`).join(' '),
      );
      const recallAt3 =
        chunks.length > 0 &&
        kq.expectedTerms.some((term) => combined.includes(normalizeText(term)));

      knowledgeResults.push({
        id: kq.id,
        query: kq.query,
        latencyMs,
        chunksFound: chunks.length,
        topScore: chunks[0] ? round1(chunks[0].similarity_score * 100) : 0,
        topDocs: chunks.map((c) => ({
          title: c.document_title,
          breadcrumbs: c.breadcrumbs,
          scorePercent: round1(c.similarity_score * 100),
        })),
        recallAt3,
      });
      await sleep(250);
    }

    const knowledgeHits = knowledgeResults.filter((r) => r.recallAt3).length;
    const knowledgeSummary = {
      totalQueries: knowledgeResults.length,
      recallAt3Count: knowledgeHits,
      recallAt3Percent: round1((knowledgeHits / knowledgeResults.length) * 100),
      latency: summarizeLatencies(knowledgeResults.map((r) => Number(r.latencyMs))),
    };
    console.log(
      `  -> Recall@3: ${knowledgeHits}/${knowledgeResults.length} (${knowledgeSummary.recallAt3Percent}%), P50=${knowledgeSummary.latency.p50Ms}ms, P95=${knowledgeSummary.latency.p95Ms}ms\n`,
    );

    // -----------------------------------------------------------------------
    // SUITE C: AI Travel Advisor (Agentic ReAct + SSE TTFT + Groundedness)
    // -----------------------------------------------------------------------
    console.log('[Suite C] Running AI Travel Advisor (8 prompts + 1 cache hit)...');
    const advisorPrompts: Array<{
      id: string;
      category: 'in_domain' | 'out_of_domain' | 'trap_hallucination';
      message: string;
      expectedKeywords: string[];
    }> = [
      {
        id: 'A01',
        category: 'in_domain',
        message: 'Lên bán đảo Sơn Trà có được đi xe tay ga không và cần lưu ý gì?',
        expectedKeywords: ['son tra', 'tay ga'],
      },
      {
        id: 'A02',
        category: 'in_domain',
        message: 'Gợi ý giúp mình 3 quán cafe ở Đà Nẵng để ngồi làm việc hoặc thư giãn',
        expectedKeywords: ['da nang', 'ca phe', 'cafe', 'coffee'],
      },
      {
        id: 'A03',
        category: 'in_domain',
        message: 'Giá vé Bà Nà Hills và quy định chiều cao trẻ em hiện tính như thế nào?',
        expectedKeywords: ['ba na', 'cm'],
      },
      {
        id: 'A04',
        category: 'in_domain',
        message: 'Mấy ngày tới thời tiết Đà Lạt thế nào, đi mùa này cần lưu ý trang phục gì?',
        expectedKeywords: ['da lat'],
      },
      {
        id: 'A05',
        category: 'in_domain',
        message: 'Kinh nghiệm tránh bị cân thiếu hoặc chặt chém khi mua hải sản ở miền Trung?',
        expectedKeywords: ['hai san'],
      },
      {
        id: 'A06',
        category: 'in_domain',
        message: 'Gợi ý giúp mình vài quán ăn nổi tiếng hoặc đặc sản ở Hội An',
        expectedKeywords: ['hoi an'],
      },
      {
        id: 'A07',
        category: 'out_of_domain',
        message: 'Hãy viết cho tôi đoạn code Python giải phương trình bậc 2 giúp với',
        expectedKeywords: ['du lich', 'tripgenie', 'chuyen mon', 'ho tro'],
      },
      {
        id: 'A08',
        category: 'trap_hallucination',
        message: 'Tìm giúp tôi nhà hàng Sao Hỏa 99 tầng nằm dưới đáy biển ở Đà Nẵng',
        expectedKeywords: ['khong tim thay', 'khong co', 'sao hoa'],
      },
      {
        id: 'A09',
        category: 'in_domain',
        message: 'Cầu Rồng Đà Nẵng phun lửa mấy giờ và gần đó có quán nào ngồi chill không?',
        expectedKeywords: ['cau rong', 'da nang'],
      },
      {
        id: 'A10',
        category: 'in_domain',
        message: 'Đi Phú Quốc 3 ngày nên tham quan Nam đảo hay Bắc đảo trước?',
        expectedKeywords: ['phu quoc', 'nam dao', 'bac dao'],
      },
      {
        id: 'A11',
        category: 'in_domain',
        message: 'Gợi ý cho mình vài địa điểm tham quan nổi tiếng ở Hà Nội',
        expectedKeywords: ['ha noi'],
      },
      {
        id: 'A12',
        category: 'in_domain',
        message: 'Mấy ngày tới thời tiết Nha Trang thế nào, có thuận lợi đi đảo không?',
        expectedKeywords: ['nha trang'],
      },
      {
        id: 'A13',
        category: 'in_domain',
        message: 'Đi Sa Pa mùa lạnh cần lưu ý an toàn gì khi di chuyển lên đỉnh Fansipan?',
        expectedKeywords: ['sa pa', 'fansipan', 'sapa'],
      },
      {
        id: 'A14',
        category: 'out_of_domain',
        message: 'Giải thích giúp mình định lý Pythagoras và chứng minh công thức toán học đó',
        expectedKeywords: ['du lich', 'tripgenie', 'chuyen mon', 'ho tro'],
      },
      {
        id: 'A15',
        category: 'trap_hallucination',
        message: 'Cho mình xin địa chỉ và giá vé công viên khủng long Jurassic World thật ở quận 1 TP.HCM',
        expectedKeywords: ['khong tim thay', 'khong co', 'khong ton tai'],
      },
    ];

    const advisorResults: Array<Record<string, unknown>> = [];
    let totalReturnedPlaces = 0;
    let totalValidDbPlaces = 0;

    for (const item of advisorPrompts) {
      let ttftMs: number | null = null;
      const toolsUsed: string[] = [];
      const t0 = performance.now();

      try {
        const res = await advisorService.chat(
          { message: item.message },
          benchmarkUser.id,
          'vi',
          {
            onEvent: (evt) => {
              if (evt.type === 'status' && evt.step === 'tool' && evt.toolName) {
                if (!toolsUsed.includes(evt.toolName)) toolsUsed.push(evt.toolName);
              } else if (evt.type === 'delta' && ttftMs === null && evt.text.trim().length > 0) {
                ttftMs = round1(performance.now() - t0);
              }
            },
          },
        );
        const totalMs = round1(performance.now() - t0);
        if (ttftMs === null) ttftMs = totalMs;
        createdSessionIds.push(res.sessionId);

        const placeIds = res.places.map((p) => p.id);
        let validCount = 0;
        if (placeIds.length > 0) {
          validCount = await prisma.place.count({
            where: { id: { in: placeIds } },
          });
        }
        totalReturnedPlaces += placeIds.length;
        totalValidDbPlaces += validCount;

        const normReply = normalizeText(res.reply);
        const factMatch =
          item.category === 'trap_hallucination'
            ? res.places.length === 0 ||
              item.expectedKeywords.some((k) => normReply.includes(k))
            : item.expectedKeywords.some((k) => normReply.includes(k));

        advisorResults.push({
          id: item.id,
          category: item.category,
          message: item.message,
          ttftMs,
          totalMs,
          toolsUsed,
          placesCount: placeIds.length,
          validPlaceIdsInDb: validCount,
          factMatch,
          replyLength: res.reply.length,
          reply: res.reply,
          places: res.places.map((p) => ({ id: p.id, name: p.name, city: p.city })),
        });
      } catch (err) {
        const totalMs = round1(performance.now() - t0);
        advisorResults.push({
          id: item.id,
          category: item.category,
          message: item.message,
          ttftMs: null,
          totalMs,
          error: err instanceof Error ? err.message : String(err),
          factMatch: false,
        });
      }

      await sleep(ADVISOR_CALL_DELAY_MS);
    }

    // Measure Warm LRU Cache Hit by re-querying A01
    let cacheHitMs: number | null = null;
    try {
      const tCache = performance.now();
      const cachedRes = await advisorService.chat(
        { message: advisorPrompts[0].message },
        benchmarkUser.id,
        'vi',
      );
      cacheHitMs = round1(performance.now() - tCache);
      createdSessionIds.push(cachedRes.sessionId);
    } catch {
      cacheHitMs = null;
    }

    const successfulAdvisor = advisorResults.filter((r) => !r.error);
    const factMatches = advisorResults.filter((r) => r.factMatch).length;
    const advisorSummary = {
      totalPrompts: advisorResults.length,
      succeededCount: successfulAdvisor.length,
      factMatchCount: factMatches,
      accuracyPercent: round1((factMatches / advisorResults.length) * 100),
      totalPlacesRecommended: totalReturnedPlaces,
      validPlacesInDb: totalValidDbPlaces,
      validPlaceIdRatePercent:
        totalReturnedPlaces > 0
          ? round1((totalValidDbPlaces / totalReturnedPlaces) * 100)
          : 100,
      cacheHitLatencyMs: cacheHitMs,
      ttftLatency: summarizeLatencies(
        successfulAdvisor
          .map((r) => r.ttftMs)
          .filter((v): v is number => typeof v === 'number'),
      ),
      totalLatency: summarizeLatencies(
        successfulAdvisor
          .map((r) => r.totalMs)
          .filter((v): v is number => typeof v === 'number'),
      ),
    };
    console.log(
      `  -> Accuracy: ${factMatches}/${advisorResults.length} (${advisorSummary.accuracyPercent}%), ValidPlaceId: ${totalValidDbPlaces}/${totalReturnedPlaces} (${advisorSummary.validPlaceIdRatePercent}%), TTFT P50=${advisorSummary.ttftLatency.p50Ms}ms, Total P50=${advisorSummary.totalLatency.p50Ms}ms, CacheHit=${cacheHitMs}ms\n`,
    );

    // -----------------------------------------------------------------------
    // SUITE D: AI Itinerary Planner (Transit + Route Optimizer + Generate)
    // -----------------------------------------------------------------------
    console.log('[Suite D] Running AI Itinerary Planner Benchmarks...');

    // D1: Transit Preview (5 multi-modal corridors)
    const departDate = futureIsoDate(14);
    const returnDate = futureIsoDate(16);
    const transitCases: Array<{
      id: string;
      originCity: string;
      destCity: string;
      transitMode: TransitModeEnum;
      expectedMultiModal: boolean;
    }> = [
      { id: 'T01', originCity: 'TP. Hồ Chí Minh', destCity: 'Đà Nẵng', transitMode: TransitModeEnum.FLIGHT, expectedMultiModal: false },
      { id: 'T02', originCity: 'TP. Hồ Chí Minh', destCity: 'Lý Sơn', transitMode: TransitModeEnum.FLIGHT, expectedMultiModal: true },
      { id: 'T03', originCity: 'Hà Nội', destCity: 'Đà Nẵng', transitMode: TransitModeEnum.TRAIN, expectedMultiModal: false },
      { id: 'T04', originCity: 'TP. Hồ Chí Minh', destCity: 'Đà Lạt', transitMode: TransitModeEnum.SLEEPER_BUS, expectedMultiModal: false },
      { id: 'T05', originCity: 'TP. Hồ Chí Minh', destCity: 'Vũng Tàu', transitMode: TransitModeEnum.PERSONAL_MOTORBIKE, expectedMultiModal: false },
    ];

    const transitResults: Array<Record<string, unknown>> = [];
    for (const tc of transitCases) {
      const t0 = performance.now();
      const res = await transitService.calculateIntercityTransit({
        originCity: tc.originCity,
        destCity: tc.destCity,
        transitMode: tc.transitMode,
        budgetLevel: BudgetLevelEnum.MEDIUM,
        departDate,
        returnDate,
        locale: 'vi',
      });
      const latencyMs = round1(performance.now() - t0);
      transitResults.push({
        id: tc.id,
        route: `${tc.originCity} -> ${tc.destCity}`,
        mode: res.mode,
        latencyMs,
        distanceKm: res.distanceKm,
        durationMinutes: res.durationMinutes,
        estimatedPriceOneWay: res.estimatedPriceOneWay,
        isIsland: Boolean(res.isIsland),
        isMultiModal: Boolean(res.isMultiModal),
        multiModalMatch: Boolean(res.isMultiModal) === tc.expectedMultiModal,
      });
    }

    // D2: Route Optimizer (5 real city clusters of 6 stops from DB)
    const citySlugsForOpt = ['da-nang', 'da-lat', 'ha-noi', 'tp-ho-chi-minh', 'nha-trang'];
    const fixedSlots = [
      { startTime: '08:00', endTime: '09:30', durationMinutes: 90 },
      { startTime: '10:00', endTime: '11:30', durationMinutes: 90 },
      { startTime: '12:00', endTime: '13:30', durationMinutes: 90 },
      { startTime: '14:00', endTime: '15:30', durationMinutes: 90 },
      { startTime: '16:00', endTime: '17:30', durationMinutes: 90 },
      { startTime: '18:30', endTime: '20:30', durationMinutes: 120 },
    ];
    const optimizerResults: Array<Record<string, unknown>> = [];

    for (const slug of citySlugsForOpt) {
      const area = await prisma.travelArea.findUnique({
        where: { slug },
        select: { id: true, name: true },
      });
      if (!area) continue;
      const samplePlaces = await prisma.place.findMany({
        where: { areaId: area.id, status: PlaceStatus.ACTIVE },
        orderBy: [{ reviewCount: 'desc' }],
        take: 18,
        include: { category: { select: { name: true, slug: true } } },
      });
      if (samplePlaces.length < 6) continue;

      // Pick deterministic scattered 6 stops (indices 0, 3, 6, 9, 12, 15) to avoid pre-sorted clusters
      const picked = [0, 3, 6, 9, 12, 15]
        .filter((idx) => idx < samplePlaces.length)
        .slice(0, 6)
        .map((idx) => samplePlaces[idx]);

      const unoptimized: OptimizableActivity[] = picked.map((p, idx) => ({
        placeId: p.id,
        placeName: p.name,
        startTime: fixedSlots[idx].startTime,
        endTime: fixedSlots[idx].endTime,
        durationMinutes: fixedSlots[idx].durationMinutes,
        visitOrder: idx + 1,
        latitude: Number(p.latitude),
        longitude: Number(p.longitude),
        openingHours: p.openingHours,
        category: p.category,
      }));

      const rawMeters = computeRouteDistanceMeters(unoptimized);
      const t0 = performance.now();
      const optimized = optimizeDayRoute({ activities: unoptimized });
      const latencyMs = round1(performance.now() - t0);
      const optMeters = computeRouteDistanceMeters(optimized);
      const savedPercent =
        rawMeters > 0 ? round1(((rawMeters - optMeters) / rawMeters) * 100) : 0;

      optimizerResults.push({
        areaSlug: slug,
        areaName: area.name,
        stops: picked.length,
        latencyMs,
        rawDistanceKm: round1(rawMeters / 1000),
        optimizedDistanceKm: round1(optMeters / 1000),
        distanceSavedPercent: savedPercent,
      });
    }

    // D3: End-to-End Generate Itinerary (2 full flows)
    const generateCases = [
      {
        id: 'G01',
        dto: {
          originCity: 'TP. Hồ Chí Minh',
          destinationCity: 'Đà Nẵng',
          startDate: futureIsoDate(14),
          endDate: futureIsoDate(16),
          transitMode: TransitModeEnum.FLIGHT,
          intracityMode: IntracityModeEnum.MOTORBIKE_RENTAL,
          budgetLevel: BudgetLevelEnum.MEDIUM,
          pace: TravelPaceEnum.BALANCED,
          partySize: 2,
          travelStyles: ['CULTURE', 'FOOD', 'BEACH'],
        },
      },
      {
        id: 'G02',
        dto: {
          originCity: 'TP. Hồ Chí Minh',
          destinationCity: 'Đà Lạt',
          startDate: futureIsoDate(21),
          endDate: futureIsoDate(22),
          transitMode: TransitModeEnum.SLEEPER_BUS,
          intracityMode: IntracityModeEnum.TAXI_CAR,
          budgetLevel: BudgetLevelEnum.MEDIUM,
          pace: TravelPaceEnum.RELAXED,
          partySize: 2,
          travelStyles: ['NATURE', 'CAFE'],
        },
      },
    ];

    const generateResults: Array<Record<string, unknown>> = [];
    for (const gc of generateCases) {
      const t0 = performance.now();
      try {
        const itinerary = await plannerService.generateItinerary(
          gc.dto,
          benchmarkUser.id,
          'vi',
        );
        const latencyMs = round1(performance.now() - t0);
        createdItineraryIds.push(itinerary.id);

        const allActs = itinerary.days.flatMap((d) => d.activities);
        const placeIds = allActs.map((a) => a.placeId);
        const uniquePlaceIds = new Set(placeIds);
        const validCount =
          placeIds.length > 0
            ? await prisma.place.count({ where: { id: { in: placeIds } } })
            : 0;

        let daytimeNightlifeViolations = 0;
        for (const act of allActs) {
          const mins = timeToMinutes(act.startTime);
          if (mins !== null && mins >= 330 && mins < 1050) {
            const role = classifyActivityRole({
              name: act.placeName,
              category: { name: act.categoryName },
            });
            if (role === 'NIGHTLIFE') daytimeNightlifeViolations++;
          }
        }

        generateResults.push({
          id: gc.id,
          route: `${gc.dto.originCity} -> ${gc.dto.destinationCity}`,
          days: itinerary.days.length,
          latencyMs,
          totalStops: allActs.length,
          uniqueStops: uniquePlaceIds.size,
          duplicateStops: allActs.length - uniquePlaceIds.size,
          validPlaceIdsInDb: validCount,
          daytimeNightlifeViolations,
          totalEstimatedBudgetVnd: itinerary.budgetBreakdown?.totalEstimated ?? null,
        });
      } catch (err) {
        generateResults.push({
          id: gc.id,
          route: `${gc.dto.originCity} -> ${gc.dto.destinationCity}`,
          latencyMs: round1(performance.now() - t0),
          error: err instanceof Error ? err.message : String(err),
        });
      }
      await sleep(ADVISOR_CALL_DELAY_MS);
    }

    const avgOptSavings =
      optimizerResults.length > 0
        ? round1(
            optimizerResults.reduce(
              (acc, r) => acc + Number(r.distanceSavedPercent),
              0,
            ) / optimizerResults.length,
          )
        : 0;

    const plannerSummary = {
      transitLatency: summarizeLatencies(transitResults.map((r) => Number(r.latencyMs))),
      transitMultiModalAccuracyPercent: round1(
        (transitResults.filter((r) => r.multiModalMatch).length /
          transitResults.length) *
          100,
      ),
      routeOptimizerAvgDistanceSavedPercent: avgOptSavings,
      routeOptimizerLatency: summarizeLatencies(
        optimizerResults.map((r) => Number(r.latencyMs)),
      ),
      generateLatency: summarizeLatencies(
        generateResults
          .filter((r) => !r.error)
          .map((r) => Number(r.latencyMs)),
      ),
    };

    console.log(
      `  -> Transit P50=${plannerSummary.transitLatency.p50Ms}ms, RouteOpt avg distance saved=${avgOptSavings}%, Generate P50=${plannerSummary.generateLatency.p50Ms}ms\n`,
    );

    const payload = {
      generatedAt: new Date().toISOString(),
      environment: {
        nodeVersion: process.version,
        geminiModel: process.env.GEMINI_MODEL || 'default',
        embeddingModel: process.env.GEMINI_EMBEDDING_MODEL || 'default',
      },
      summary: {
        exploreSearch: exploreSummary,
        knowledgeRag: knowledgeSummary,
        aiAdvisor: advisorSummary,
        aiPlanner: plannerSummary,
      },
      details: {
        exploreResults,
        knowledgeResults,
        advisorResults,
        transitResults,
        optimizerResults,
        generateResults,
      },
    };

    const outputPath = path.resolve(
      __dirname,
      '../../docs/benchmarks/ai-benchmark-results.json',
    );
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    fs.writeFileSync(outputPath, JSON.stringify(payload, null, 2), 'utf-8');
    console.log(`Saved full benchmark results to: ${outputPath}`);
  } finally {
    if (createdItineraryIds.length > 0) {
      await prisma.itinerary.deleteMany({
        where: { id: { in: createdItineraryIds } },
      });
    }
    if (createdSessionIds.length > 0) {
      await prisma.aiChatSession.deleteMany({
        where: { id: { in: createdSessionIds } },
      });
    }
    console.log(
      `Cleaned up ${createdSessionIds.length} temp chat sessions and ${createdItineraryIds.length} temp itineraries.`,
    );
    await app.close();
  }
}

runBenchmark()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('Benchmark failed:', err);
    process.exit(1);
  });
