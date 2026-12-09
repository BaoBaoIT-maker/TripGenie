'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { advisorService } from '@/services/advisor.service';
import { useI18n } from '@/i18n';
import {
  ADVISOR_UI_CONSTANTS,
  AdvisorMessageItem,
  AdvisorStreamEvent,
  AdvisorStreamStatus,
} from '@/types/advisor';

export function useAdvisorChat(isOpen: boolean) {
  const { t } = useI18n();
  const [messages, setMessages] = useState<AdvisorMessageItem[]>([]);
  const [sessionId, setSessionId] = useState<string | undefined>(undefined);
  const [isLoading, setIsLoading] = useState(false);
  const [streamStatus, setStreamStatus] = useState<AdvisorStreamStatus | null>(
    null,
  );
  const [isRestoring, setIsRestoring] = useState(false);
  const hasRestoredRef = useRef(false);
  const abortControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
    };
  }, []);

  const stopStreaming = useCallback(() => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
  }, []);

  // Restore saved session ID and message history when drawer opens for the first time
  useEffect(() => {
    if (!isOpen || hasRestoredRef.current) return;
    hasRestoredRef.current = true;

    const savedSessionId =
      typeof window !== 'undefined'
        ? window.localStorage.getItem(ADVISOR_UI_CONSTANTS.STORAGE_SESSION_KEY)
        : null;

    if (!savedSessionId) return;

    let cancelled = false;
    void (async () => {
      await Promise.resolve();
      if (cancelled) return;
      setSessionId(savedSessionId);
      setIsRestoring(true);
      try {
        const history = await advisorService.getSessionMessages(savedSessionId);
        if (!cancelled && Array.isArray(history) && history.length > 0) {
          setMessages(history);
        }
      } catch {
        // Session expired or deleted on server -> clear stale localStorage key
        if (typeof window !== 'undefined') {
          window.localStorage.removeItem(
            ADVISOR_UI_CONSTANTS.STORAGE_SESSION_KEY,
          );
        }
        if (!cancelled) {
          setSessionId(undefined);
        }
      } finally {
        if (!cancelled) {
          setIsRestoring(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [isOpen]);

  const sendMessage = useCallback(
    async (rawText: string) => {
      const trimmed = rawText.trim();
      if (!trimmed || isLoading) return;

      const now = Date.now();
      const tempUserMsgId = `user-${now}`;
      const tempAgentMsgId = `agent-${now}`;
      const optimisticUserMessage: AdvisorMessageItem = {
        id: tempUserMsgId,
        sender: 'user',
        content: trimmed,
        createdAt: new Date().toISOString(),
      };
      const streamingPlaceholder: AdvisorMessageItem = {
        id: tempAgentMsgId,
        sender: 'agent',
        content: '',
        createdAt: new Date().toISOString(),
        isStreaming: true,
      };

      const controller = new AbortController();
      abortControllerRef.current = controller;

      setMessages((prev) => [
        ...prev,
        optimisticUserMessage,
        streamingPlaceholder,
      ]);
      setIsLoading(true);
      setStreamStatus({ step: 'thinking' });

      const updateAgentMessage = (
        updater: (prevMsg: AdvisorMessageItem) => AdvisorMessageItem,
      ) => {
        setMessages((prev) =>
          prev.map((m) => (m.id === tempAgentMsgId ? updater(m) : m)),
        );
      };

      const persistSessionId = (nextId?: string) => {
        if (!nextId || nextId === sessionId) return;
        setSessionId(nextId);
        if (typeof window !== 'undefined') {
          window.localStorage.setItem(
            ADVISOR_UI_CONSTANTS.STORAGE_SESSION_KEY,
            nextId,
          );
        }
      };

      let receivedTerminalEvent = false;

      try {
        await advisorService.streamMessage(
          { message: trimmed, sessionId },
          {
            signal: controller.signal,
            onEvent: (event: AdvisorStreamEvent) => {
              switch (event.type) {
                case 'session':
                  persistSessionId(event.sessionId);
                  break;
                case 'status':
                  setStreamStatus({ step: event.step, toolName: event.toolName });
                  break;
                case 'places':
                  updateAgentMessage((m) => ({
                    ...m,
                    places: event.places,
                  }));
                  break;
                case 'delta':
                  setStreamStatus(null);
                  updateAgentMessage((m) => ({
                    ...m,
                    content: `${m.content}${event.text}`,
                  }));
                  break;
                case 'done':
                  receivedTerminalEvent = true;
                  setStreamStatus(null);
                  persistSessionId(event.sessionId);
                  updateAgentMessage((m) => ({
                    ...m,
                    content: event.reply || m.content,
                    places:
                      event.places.length > 0 ? event.places : m.places,
                    isStreaming: false,
                  }));
                  break;
                case 'error':
                  receivedTerminalEvent = true;
                  setStreamStatus(null);
                  updateAgentMessage((m) => ({
                    ...m,
                    // Preserve buffered streamed content when error happens mid-stream
                    content: m.content.trim() ? m.content : event.message,
                    isError: true,
                    isStreaming: false,
                  }));
                  break;
              }
            },
          },
        );

        // Guard against unexpected proxy/network EOF closing the stream without a terminal done/error frame
        if (!receivedTerminalEvent && !controller.signal.aborted) {
          updateAgentMessage((m) => ({
            ...m,
            content: m.content.trim() ? m.content : t('advisor.fallbackError'),
            isError: true,
            isStreaming: false,
          }));
        }
      } catch (err) {
        const isAbort =
          controller.signal.aborted ||
          (err instanceof Error && err.name === 'AbortError');
        if (isAbort) {
          setMessages((prev) =>
            prev
              .map((m) =>
                m.id === tempAgentMsgId ? { ...m, isStreaming: false } : m,
              )
              .filter(
                (m) =>
                  m.id !== tempAgentMsgId ||
                  Boolean(m.content.trim()) ||
                  Boolean(m.places?.length),
              ),
          );
        } else {
          const errorMessage =
            err instanceof Error && err.message
              ? err.message
              : t('advisor.fallbackError');
          updateAgentMessage((m) => ({
            ...m,
            // Preserve buffered streamed content if network drops mid-response
            content: m.content.trim() ? m.content : errorMessage,
            isError: true,
            isStreaming: false,
          }));
        }
      } finally {
        if (abortControllerRef.current === controller) {
          abortControllerRef.current = null;
        }
        setStreamStatus(null);
        setIsLoading(false);
      }
    },
    [isLoading, sessionId, t],
  );

  const startNewSession = useCallback(async () => {
    stopStreaming();
    const oldSessionId = sessionId;
    setMessages([]);
    setSessionId(undefined);
    setStreamStatus(null);

    if (typeof window !== 'undefined') {
      window.localStorage.removeItem(ADVISOR_UI_CONSTANTS.STORAGE_SESSION_KEY);
    }

    if (oldSessionId) {
      advisorService.deleteSession(oldSessionId).catch(() => {
        // Ignore non-critical cleanup error
      });
    }
  }, [sessionId, stopStreaming]);

  return {
    messages,
    sessionId,
    isLoading,
    streamStatus,
    isRestoring,
    sendMessage,
    stopStreaming,
    startNewSession,
  };
}
