import {
  API_BASE_URL,
  AUTH_PROBE_ENDPOINT,
  ApiClientError,
  apiClient,
} from '@/lib/api-client';
import { ACCEPT_LANGUAGE_HEADER, getActiveClientLocale } from '@/i18n/config';
import {
  AdvisorChatRequest,
  AdvisorChatResponse,
  AdvisorMessageItem,
  AdvisorSessionSummary,
  AdvisorStreamEvent,
} from '@/types/advisor';

const ADVISOR_ENDPOINTS = {
  CHAT: '/advisor/chat',
  CHAT_STREAM: '/advisor/chat/stream',
  SESSIONS: '/advisor/sessions',
  SESSION_MESSAGES: (sessionId: string) =>
    `/advisor/sessions/${sessionId}/messages`,
  DELETE_SESSION: (sessionId: string) => `/advisor/sessions/${sessionId}`,
} as const;

export const advisorService = {
  async sendMessage(payload: AdvisorChatRequest): Promise<AdvisorChatResponse> {
    return apiClient<AdvisorChatResponse>(ADVISOR_ENDPOINTS.CHAT, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async streamMessage(
    payload: AdvisorChatRequest,
    options: {
      onEvent: (event: AdvisorStreamEvent) => void;
      signal?: AbortSignal;
    },
  ): Promise<void> {
    const openStream = () =>
      fetch(`${API_BASE_URL}${ADVISOR_ENDPOINTS.CHAT_STREAM}`, {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
          [ACCEPT_LANGUAGE_HEADER]: getActiveClientLocale(),
        },
        body: JSON.stringify(payload),
        signal: options.signal,
      });

    let response = await openStream();
    if (response.status === 401) {
      // Trigger centralized cookie refresh via apiClient before retrying once
      await apiClient(AUTH_PROBE_ENDPOINT);
      response = await openStream();
    }

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      const msg =
        (errorData as { message?: string })?.message ||
        `Stream request failed (${response.status})`;
      throw new ApiClientError(msg, response.status);
    }

    if (!response.body) {
      throw new Error('ReadableStream is not supported by this browser.');
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    const emitFrame = (rawFrame: string) => {
      const dataLines: string[] = [];
      for (const line of rawFrame.split(/\r?\n/)) {
        if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).trimStart());
        }
      }
      if (dataLines.length === 0) return;
      try {
        const parsed = JSON.parse(dataLines.join('\n')) as AdvisorStreamEvent;
        options.onEvent(parsed);
      } catch {
        // Ignore malformed/keepalive SSE frame
      }
    };

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const frames = buffer.split(/\r?\n\r?\n/);
        buffer = frames.pop() ?? '';
        for (const frame of frames) {
          if (frame.trim()) emitFrame(frame);
        }
      }
      if (buffer.trim()) {
        emitFrame(buffer);
      }
    } finally {
      reader.releaseLock();
    }
  },

  async getSessions(): Promise<AdvisorSessionSummary[]> {
    return apiClient<AdvisorSessionSummary[]>(ADVISOR_ENDPOINTS.SESSIONS, {
      method: 'GET',
    });
  },

  async getSessionMessages(sessionId: string): Promise<AdvisorMessageItem[]> {
    return apiClient<AdvisorMessageItem[]>(
      ADVISOR_ENDPOINTS.SESSION_MESSAGES(sessionId),
      {
        method: 'GET',
      },
    );
  },

  async deleteSession(sessionId: string): Promise<{ deleted: boolean }> {
    return apiClient<{ deleted: boolean }>(
      ADVISOR_ENDPOINTS.DELETE_SESSION(sessionId),
      {
        method: 'DELETE',
      },
    );
  },
};
