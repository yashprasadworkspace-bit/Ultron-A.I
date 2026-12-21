import { useCallback, useRef } from 'react';
import { StreamRevealBuffer } from '../lib/streamPacer';

export interface ParsedSseFrame {
  eventName: string;
  data: string;
}

/**
 * Parses an SSE block into an event name and joined multi-line `data:` payload.
 * Per the WHATWG EventSource specification:
 * - Supports `\r\n`, `\n`, and `\r` line endings.
 * - Joins multiple `data:` lines with `\n`.
 * - Strips at most one leading space after the colon.
 */
export function parseSseFrameBlock(rawFrame: string): ParsedSseFrame | null {
  const lines = rawFrame.split('\n');
  let eventName = 'message';
  const dataLines: string[] = [];

  for (const rawLine of lines) {
    if (!rawLine || rawLine.startsWith(':')) continue;
    if (rawLine.startsWith('event:')) {
      eventName = rawLine.slice(6).trim() || 'message';
    } else if (rawLine.startsWith('data:')) {
      const value = rawLine.slice(5);
      dataLines.push(value.startsWith(' ') ? value.slice(1) : value);
    }
  }

  if (dataLines.length === 0) return null;
  return {
    eventName,
    data: dataLines.join('\n'),
  };
}

/**
 * Consumes a Fetch `ReadableStream<Uint8Array>` as Server-Sent Events with:
 * - `\r\n` / `\r` normalization before `\n\n` framing
 * - Multi-line `data:` joining with `\n`
 * - Guaranteed `decoder.decode()` flush and trailing frame dispatch on stream EOF
 * - Guaranteed `reader.cancel()` and `reader.releaseLock()` cleanup in `finally`
 */
export async function consumeSseResponseStream(
  body: ReadableStream<Uint8Array>,
  onFrame: (frame: ParsedSseFrame) => void | Promise<void>,
  options?: {
    shouldAbort?: () => boolean;
  },
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const dispatchBufferedFrames = async (flushRemainder: boolean) => {
    buffer = buffer.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    const frames = buffer.split('\n\n');
    buffer = flushRemainder ? '' : frames.pop() || '';

    for (const rawFrame of frames) {
      if (options?.shouldAbort?.()) return;
      if (!rawFrame.trim()) continue;
      const parsed = parseSseFrameBlock(rawFrame);
      if (parsed) {
        await onFrame(parsed);
      }
    }
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (options?.shouldAbort?.()) {
        break;
      }
      buffer += decoder.decode(value, { stream: true });
      await dispatchBufferedFrames(false);
    }

    // Flush any remaining multi-byte UTF-8 sequence and trailing SSE frame on stream EOF
    const trailing = decoder.decode();
    if (trailing) {
      buffer += trailing;
    }
    if (buffer.trim() && !options?.shouldAbort?.()) {
      await dispatchBufferedFrames(true);
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      // Ignore already-closed stream cancellation errors
    }
    try {
      reader.releaseLock();
    } catch {
      // Ignore already-released lock
    }
  }
}

export function useChatStreamRefs() {
  const abortControllerRef = useRef<AbortController | null>(null);
  const streamPacerRef = useRef<StreamRevealBuffer | null>(null);
  const generationTokenRef = useRef(0);

  const handleSkipReveal = useCallback(() => {
    streamPacerRef.current?.skipToEnd();
  }, []);

  return {
    abortControllerRef,
    streamPacerRef,
    generationTokenRef,
    handleSkipReveal,
  };
}
