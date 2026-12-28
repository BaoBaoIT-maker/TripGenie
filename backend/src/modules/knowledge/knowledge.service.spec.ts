import { Test, TestingModule } from '@nestjs/testing';
import { KnowledgeService } from './knowledge.service';
import { INJECT_TOKENS } from '../../common/constants/inject-tokens';
import { IEmbeddingService } from '../places/interfaces/embedding-service.interface';
import { IKnowledgeRepository } from './knowledge.repository';
import { parseFrontmatter, createSemanticChunks } from './markdown-chunker';

describe('Knowledge Module (Clean SOLID Architecture)', () => {
  describe('markdown-chunker (Pure Functions)', () => {
    it('should correctly parse YAML frontmatter and body without external libs', () => {
      const rawMarkdown = `---
title: "Cẩm Nang Đà Nẵng"
area_slug: "da-nang"
category_tags: ["beach", "food"]
sources:
  - "https://example.com"
---

# Tiêu đề lớn
Đoạn mở đầu.

## 1. Ẩm thực
Mì Quảng Đà Nẵng rất ngon.
`;
      const parsed = parseFrontmatter(rawMarkdown);
      expect(parsed.frontmatter.title).toBe('Cẩm Nang Đà Nẵng');
      expect(parsed.frontmatter.area_slug).toBe('da-nang');
      expect(parsed.body).toContain('## 1. Ẩm thực');
    });

    it('should fall back to a default title when frontmatter is absent', () => {
      const parsed = parseFrontmatter('# Không có frontmatter');
      expect(parsed.frontmatter.title).toBe('Cẩm nang du lịch');
      expect(parsed.frontmatter.area_slug).toBeUndefined();
    });

    it('should create semantic chunks with breadcrumbs injected', () => {
      const docTitle = 'Cẩm Nang Đà Nẵng';
      const body = `
## 1. Bán đảo Sơn Trà
Rừng nguyên sinh Sơn Trà là khu bảo tồn thiên nhiên đa dạng sinh học bậc nhất miền Trung, giáp biển Đông với hệ động thực vật phong phú, nổi tiếng với loài Voọc chà vá chân nâu quý hiếm và các cung đường uốn lượn tuyệt đẹp hướng ra vịnh Đà Nẵng.

### Quy định xe máy tay ga
Ban quản lý cấm xe máy tay ga từ trạm Vọng Cảnh lên Đỉnh Bàn Cờ để tránh nguy cơ cháy phanh khi xuống dốc.
`;
      const chunks = createSemanticChunks(docTitle, body);

      expect(chunks.length).toBeGreaterThanOrEqual(2);

      const scooterChunk = chunks.find((c) =>
        c.breadcrumbs.endsWith('Quy định xe máy tay ga'),
      );
      expect(scooterChunk).toBeDefined();
      expect(scooterChunk!.breadcrumbs).toBe(
        'Cẩm Nang Đà Nẵng > 1. Bán đảo Sơn Trà > Quy định xe máy tay ga',
      );
      expect(scooterChunk!.content).toContain(
        '[Ngữ cảnh: Cẩm Nang Đà Nẵng > 1. Bán đảo Sơn Trà > Quy định xe máy tay ga]',
      );
    });

    it('should drop a bare ## heading shorter than the min length but keep it in child ### breadcrumbs', () => {
      const body = `
## 3. Cung đường
### Đèo Hải Vân
Chiều dài 21 km uốn lượn nối liền Đà Nẵng và Huế, nhiều khúc cua tay áo nguy hiểm.
`;
      const chunks = createSemanticChunks('Cẩm Nang', body);

      expect(chunks).toHaveLength(1);
      expect(chunks[0].breadcrumbs).toBe(
        'Cẩm Nang > 3. Cung đường > Đèo Hải Vân',
      );
    });

    it('should merge short H2 lead-in intros into the first child H3 chunk', () => {
      const body = `
## 4. Ẩm thực bản địa
Dưới đây là danh sách các quán ăn truyền thống được người dân lựa chọn lâu năm:

### Mì Quảng 1A
Số 01A Hải Phòng, quận Hải Châu. Nước dùng đậm đà, phục vụ kèm bánh tráng mè nướng giòn.
`;
      const chunks = createSemanticChunks('Cẩm Nang Đà Nẵng', body);

      expect(chunks).toHaveLength(1);
      expect(chunks[0].breadcrumbs).toBe(
        'Cẩm Nang Đà Nẵng > 4. Ẩm thực bản địa > Mì Quảng 1A',
      );
      expect(chunks[0].content).toContain(
        'Dưới đây là danh sách các quán ăn truyền thống',
      );
      expect(chunks[0].content).toContain('Số 01A Hải Phòng');
    });

    it('should split oversized sections above MAX_CHUNK_CHAR_LENGTH on paragraph boundaries and preserve breadcrumbs', () => {
      const p1 =
        'Đoạn một mô tả chi tiết hành trình tham quan di sản miền Trung. '
          .repeat(14)
          .trim();
      const p2 =
        'Đoạn hai giới thiệu trải nghiệm ẩm thực cung đình và làng nghề truyền thống. '
          .repeat(14)
          .trim();
      const p3 =
        'Đoạn ba hướng dẫn phương tiện di chuyển và giờ mở cửa các điểm di tích. '
          .repeat(14)
          .trim();
      const body = `
## 2. Di sản miền Trung
### Cố đô Huế
${p1}

${p2}

${p3}
`;
      const chunks = createSemanticChunks('Cẩm Nang Di Sản', body);

      expect(chunks.length).toBeGreaterThanOrEqual(2);
      for (const ch of chunks) {
        expect(ch.breadcrumbs).toBe(
          'Cẩm Nang Di Sản > 2. Di sản miền Trung > Cố đô Huế',
        );
        expect(
          ch.content.startsWith(
            '[Ngữ cảnh: Cẩm Nang Di Sản > 2. Di sản miền Trung > Cố đô Huế]\n\n',
          ),
        ).toBe(true);
      }
    });
  });

  describe('KnowledgeService (Orchestrator)', () => {
    let service: KnowledgeService;
    let mockRepo: jest.Mocked<IKnowledgeRepository>;
    let mockEmbeddingService: jest.Mocked<IEmbeddingService>;

    beforeEach(async () => {
      mockRepo = {
        findDocumentBySourceUrl: jest.fn(),
        upsertDocumentWithChunks: jest.fn(),
        searchSimilarChunks: jest.fn(),
        findAreaIdBySlug: jest.fn(),
      };

      mockEmbeddingService = {
        generateEmbedding: jest
          .fn()
          .mockResolvedValue(new Array(1536).fill(0.01)),
        getModelName: jest.fn().mockReturnValue('models/gemini-embedding-2'),
      };

      const module: TestingModule = await Test.createTestingModule({
        providers: [
          KnowledgeService,
          {
            provide: INJECT_TOKENS.KNOWLEDGE_REPOSITORY,
            useValue: mockRepo,
          },
          {
            provide: INJECT_TOKENS.EMBEDDING_SERVICE,
            useValue: mockEmbeddingService,
          },
        ],
      }).compile();

      service = module.get<KnowledgeService>(KnowledgeService);
    });

    it('should be defined', () => {
      expect(service).toBeDefined();
    });

    describe('searchKnowledge', () => {
      it('should generate embedding for query and delegate to repository', async () => {
        mockRepo.searchSimilarChunks.mockResolvedValue([
          {
            chunk_id: 'c-1',
            document_id: 'd-1',
            chunk_index: 0,
            content: 'Ban quản lý cấm xe máy tay ga...',
            breadcrumbs: 'Đà Nẵng > Sơn Trà',
            document_title: 'Cẩm Nang Đà Nẵng',
            area_id: 48,
            similarity_score: 0.88,
          },
        ]);

        const results = await service.searchKnowledge(
          'Lên Sơn Trà có được đi xe ga?',
          {
            areaId: 48,
            minSimilarity: 0.25,
          },
        );

        expect(mockEmbeddingService.generateEmbedding).toHaveBeenCalledWith(
          'Lên Sơn Trà có được đi xe ga?',
        );
        expect(mockRepo.searchSimilarChunks).toHaveBeenCalledWith(
          expect.any(Array),
          {
            areaId: 48,
            minSimilarity: 0.25,
            queryText: 'Lên Sơn Trà có được đi xe ga?',
          },
        );
        expect(results.length).toBe(1);
        expect(results[0].similarity_score).toBe(0.88);
      });

      it('should degrade gracefully to lexical search when embedding generation fails (e.g. 429 quota)', async () => {
        mockEmbeddingService.generateEmbedding.mockRejectedValueOnce(
          new Error('429 quota exceeded'),
        );
        mockRepo.searchChunksByLexical = jest.fn().mockResolvedValueOnce([
          {
            chunk_id: 'c-lex',
            document_id: 'd-1',
            chunk_index: 2,
            content: 'Quy định xe máy tay ga Sơn Trà...',
            breadcrumbs: 'Cẩm Nang Đà Nẵng > Sơn Trà',
            document_title: 'Cẩm Nang Đà Nẵng',
            area_id: 5,
            similarity_score: 0.72,
          },
        ]);

        const results = await service.searchKnowledge(
          'lệnh cấm xe tay ga Sơn Trà',
          { areaId: 5, minSimilarity: 0.25 },
        );

        expect(mockRepo.searchSimilarChunks).not.toHaveBeenCalled();
        expect(mockRepo.searchChunksByLexical).toHaveBeenCalledWith(
          'lệnh cấm xe tay ga Sơn Trà',
          { areaId: 5, minSimilarity: 0.25 },
        );
        expect(results).toHaveLength(1);
        expect(results[0].chunk_id).toBe('c-lex');
      });
    });

    describe('ingestFile batch embedding', () => {
      it('should use generateEmbeddingsBatch when available on embeddingService', async () => {
        const os = await import('os');
        const fs = await import('fs');
        const path = await import('path');
        const tmpFile = path.join(os.tmpdir(), `tripgenie-kb-${Date.now()}.md`);
        fs.writeFileSync(
          tmpFile,
          `---
title: "Test Guide"
area_slug: "da-nang"
---

## 1. Giới thiệu
Nội dung kiểm thử batch embedding dài hơn năm mươi ký tự để chunker giữ lại đầy đủ.
`,
          'utf-8',
        );

        try {
          const batchFn = jest
            .fn()
            .mockResolvedValue([new Array(1536).fill(0.02)]);
          mockEmbeddingService.generateEmbeddingsBatch = batchFn;
          mockRepo.findDocumentBySourceUrl.mockResolvedValue(null);
          mockRepo.findAreaIdBySlug.mockResolvedValue(5);
          mockRepo.upsertDocumentWithChunks.mockResolvedValue({
            id: 'doc-new',
            title: 'Test Guide',
            chunkCount: 1,
          });

          const res = await service.ingestFile(tmpFile);
          expect(res.status).toBe('ingested');
          expect(batchFn).toHaveBeenCalledTimes(1);
          expect(mockEmbeddingService.generateEmbedding).not.toHaveBeenCalled();
        } finally {
          if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
        }
      });
    });
  });
});
