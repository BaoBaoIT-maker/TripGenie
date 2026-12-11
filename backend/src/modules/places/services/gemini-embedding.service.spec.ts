import { InternalServerErrorException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PLACE_SEARCH_CONFIG } from '../places.constants';
import { GeminiEmbeddingService } from './gemini-embedding.service';

describe('GeminiEmbeddingService', () => {
  let service: GeminiEmbeddingService;
  let postMock: jest.Mock;

  const createService = (model = 'models/gemini-embedding-2') => {
    const config = {
      get: jest.fn((key: string, def: string) => {
        if (key === 'GEMINI_API_KEY') return 'test-gemini-key';
        if (key === 'GEMINI_EMBEDDING_MODEL') return model;
        return def;
      }),
    } as unknown as ConfigService;

    const svc = new GeminiEmbeddingService(config);
    const post = jest.fn();
    (svc as unknown as { httpClient: { post: jest.Mock } }).httpClient = {
      post,
    };
    jest.spyOn(svc['logger'], 'error').mockImplementation(() => undefined);
    jest.spyOn(svc['logger'], 'warn').mockImplementation(() => undefined);
    return { svc, post };
  };

  beforeEach(() => {
    const created = createService();
    service = created.svc;
    postMock = created.post;
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('exposes configured model name via getModelName()', () => {
    expect(service.getModelName()).toBe('models/gemini-embedding-2');
    const custom = createService('models/text-embedding-004');
    expect(custom.svc.getModelName()).toBe('models/text-embedding-004');
  });

  describe('generateEmbedding', () => {
    it('rejects empty or whitespace-only text before making HTTP calls', async () => {
      await expect(service.generateEmbedding('')).rejects.toThrow(
        'Input text for embedding cannot be empty',
      );
      await expect(service.generateEmbedding('   \n ')).rejects.toThrow(
        'Input text for embedding cannot be empty',
      );
      expect(postMock).not.toHaveBeenCalled();
    });

    it('requests 1536-dim embedding and caches case-insensitively with LRU eviction', async () => {
      const vec = [0.1, 0.2, 0.3];
      postMock.mockResolvedValue({ data: { embedding: { values: vec } } });

      const first = await service.generateEmbedding('  Cafe gần Cầu Rồng  ');
      const second = await service.generateEmbedding('cafe gần cầu rồng');

      expect(first).toEqual(vec);
      expect(second).toEqual(vec);
      expect(postMock).toHaveBeenCalledTimes(1);
      expect(postMock).toHaveBeenCalledWith(
        expect.stringContaining(':embedContent?key=test-gemini-key'),
        expect.objectContaining({
          model: 'models/gemini-embedding-2',
          outputDimensionality: 1536,
          content: { parts: [{ text: 'Cafe gần Cầu Rồng' }] },
        }),
      );
    });

    it('evicts the oldest cached query when reaching EMBEDDING_CACHE_MAX_SIZE', async () => {
      postMock.mockImplementation(
        (_url: string, body: { content: { parts: Array<{ text: string }> } }) =>
          Promise.resolve({
            data: {
              embedding: { values: [body.content.parts[0].text.length] },
            },
          }),
      );

      const maxSize = PLACE_SEARCH_CONFIG.EMBEDDING_CACHE_MAX_SIZE;
      for (let i = 0; i < maxSize; i++) {
        await service.generateEmbedding(`query-${i}`);
      }
      // Refresh query-0 recency so query-1 becomes oldest
      await service.generateEmbedding('query-0');
      await service.generateEmbedding('overflow-query');

      const cache = (
        service as unknown as { queryCache: Map<string, number[]> }
      ).queryCache;
      expect(cache.size).toBe(maxSize);
      expect(cache.has('query-0')).toBe(true);
      expect(cache.has('query-1')).toBe(false);
      expect(cache.has('overflow-query')).toBe(true);
    });

    it('throws InternalServerErrorException on empty vector or network failure', async () => {
      postMock.mockResolvedValueOnce({ data: { embedding: { values: [] } } });
      await expect(service.generateEmbedding('test empty')).rejects.toThrow(
        InternalServerErrorException,
      );

      postMock.mockRejectedValueOnce({
        response: { status: 400, data: { error: { message: 'Bad key' } } },
        message: 'Bad Request',
      });
      await expect(service.generateEmbedding('test err')).rejects.toThrow(
        'Gemini Embedding error: Bad key',
      );
    });
  });

  describe('generateEmbeddingsBatch', () => {
    it('returns empty array for empty input and rejects blank elements', async () => {
      await expect(service.generateEmbeddingsBatch([])).resolves.toEqual([]);
      await expect(
        service.generateEmbeddingsBatch(['valid', '  ']),
      ).rejects.toThrow('Input text for embedding cannot be empty');
      expect(postMock).not.toHaveBeenCalled();
    });

    it('maps batchEmbedContents vectors in order', async () => {
      postMock.mockResolvedValue({
        data: {
          embeddings: [{ values: [0.1, 0.2] }, { values: [0.3, 0.4] }],
        },
      });

      const res = await service.generateEmbeddingsBatch(['  A ', ' B  ']);
      expect(res).toEqual([
        [0.1, 0.2],
        [0.3, 0.4],
      ]);
      expect(postMock).toHaveBeenCalledWith(
        expect.stringContaining(':batchEmbedContents?key=test-gemini-key'),
        expect.objectContaining({
          requests: [
            expect.objectContaining({ content: { parts: [{ text: 'A' }] } }),
            expect.objectContaining({ content: { parts: [{ text: 'B' }] } }),
          ],
        }),
        expect.any(Object),
      );
    });

    it('retries on 429 rate-limit with retry-in hint and succeeds', async () => {
      jest.useFakeTimers();
      postMock
        .mockRejectedValueOnce({
          response: {
            status: 429,
            data: { error: { message: 'Quota exceeded, retry in 1.5s' } },
          },
        })
        .mockResolvedValueOnce({
          data: { embeddings: [{ values: [0.9, 0.8] }] },
        });

      const promise = service.generateEmbeddingsBatch(['Đà Nẵng']);
      await jest.advanceTimersByTimeAsync(3000);
      await expect(promise).resolves.toEqual([[0.9, 0.8]]);
      expect(postMock).toHaveBeenCalledTimes(2);
    });

    it('throws InternalServerErrorException immediately on non-retryable 4xx or mismatched vector count', async () => {
      postMock.mockResolvedValueOnce({
        data: { embeddings: [{ values: [0.1] }] },
      });
      await expect(
        service.generateEmbeddingsBatch(['one', 'two']),
      ).rejects.toThrow(InternalServerErrorException);

      postMock.mockRejectedValueOnce({
        response: { status: 403, data: { error: { message: 'Forbidden' } } },
      });
      await expect(service.generateEmbeddingsBatch(['one'])).rejects.toThrow(
        'Gemini Embedding batch error: Forbidden',
      );
    });
  });
});
