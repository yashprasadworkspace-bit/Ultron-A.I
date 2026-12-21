/**
 * Next-Gen Adaptive requestAnimationFrame Reveal Engine & Streaming Markdown Stabilizer.
 *
 * Keeps backend generation running at full speed while revealing buffered chunks at a
 * natural, content-aware rhythm:
 *  - Normal prose: ~145–200 chars/sec with subtle natural pauses at sentence boundaries (., ?, !)
 *  - Code blocks (```) & Markdown tables (|...|): brisk ~460–600 chars/sec
 *  - Long-response catch-up: smoothly scales speed when large buffers accumulate so 1,000+ word
 *    replies never lag far behind backend completion
 *  - Reduced motion & "Show full": immediate flush with zero dropped characters
 */

export type RevealContentZone = 'prose' | 'code' | 'table';

export interface StreamRevealSnapshot {
  displayedText: string;
  targetText: string;
  revealedLength: number;
  remainingChars: number;
  activeZone: RevealContentZone;
  isRevealing: boolean;
  isStreamComplete: boolean;
  hasSkipped: boolean;
}

export interface StreamRevealOptions {
  /** Base prose reveal speed in chars/sec (default 165, inside 140–200 cps). */
  proseBaseCps?: number;
  /** Minimum prose reveal speed in chars/sec (default 145). */
  proseMinCps?: number;
  /** Standard upper prose reveal speed in chars/sec (default 200). */
  proseMaxCps?: number;
  /** Minimum reveal speed inside code fences & Markdown tables (default 460 cps). */
  codeTableMinCps?: number;
  /** Upper reveal speed inside code fences & Markdown tables (default 600 cps). */
  codeTableMaxCps?: number;
  /** Maximum catch-up speed for very large queued buffers (1,000+ word replies, default 420 cps). */
  longCatchupMaxCps?: number;
  /** Pause duration (ms) at sentence endings in normal prose (default 68ms). */
  sentencePauseMs?: number;
  /** When true (e.g. prefers-reduced-motion), render chunks immediately with no pacing. */
  immediate?: boolean;
  /**
   * When true, eliminate all artificial CPS throttling and sentence pauses:
   * - Very first chunk renders immediately (0ms delay after first backend token)
   * - Subsequent rapid chunks coalesce cleanly on requestAnimationFrame (smooth 60fps)
   * - Stream completion flushes immediately with zero drain delay
   */
  realtime?: boolean;
  /** Callback fired whenever displayed text or reveal status updates. */
  onUpdate: (snapshot: StreamRevealSnapshot) => void;
  /** Optional custom scheduler for deterministic testing in Node. */
  scheduleFrame?: (cb: (now: number) => void) => number;
  cancelFrame?: (id: number) => void;
  now?: () => number;
}

/**
 * Determines whether cursor `index` inside `text` is currently inside a fenced code block,
 * a Markdown table row, or normal prose.
 */
export function detectRevealZone(text: string, index: number): RevealContentZone {
  if (!text || index <= 0) return 'prose';
  const clamped = Math.min(index, text.length);

  // Count triple-backtick fence lines strictly before the current line
  const before = text.slice(0, clamped);
  const fenceMatches = before.match(/(?:^|\n)[ \t]*```/g);
  if (fenceMatches && fenceMatches.length % 2 === 1) {
    return 'code';
  }

  // Detect inside an active :::goal-card or :::clarify-card structured block so it reveals briskly
  const mentorFenceMatches = before.match(/(?:^|\n)[ \t]*:::(?:goal-card|clarify-card)?[ \t]*(?=\n|$)/g);
  if (mentorFenceMatches && mentorFenceMatches.length % 2 === 1) {
    return 'code';
  }

  // Inspect the full line containing `clamped`
  const lineStart = before.lastIndexOf('\n') + 1;
  const nextNewline = text.indexOf('\n', clamped);
  const lineEnd = nextNewline === -1 ? text.length : nextNewline;
  const currentLine = text.slice(lineStart, lineEnd).trim();

  if (currentLine.startsWith('```') || currentLine.startsWith(':::')) {
    return 'code';
  }

  // Markdown table detection: starts with `|` or contains a table separator / multiple pipes
  if (currentLine.startsWith('|')) {
    return 'table';
  }
  const pipeCount = (currentLine.match(/\|/g) || []).length;
  if (pipeCount >= 2) {
    return 'table';
  }

  return 'prose';
}

/**
 * Computes content-aware reveal velocity (chars/sec):
 * - Code blocks & tables: 460–600 cps
 * - Normal prose: 145–200 cps, with smooth catch-up up to 420 cps when huge queues (> 1,400 chars) pile up
 */
export function computeContentAwareRate(
  zone: RevealContentZone,
  remainingChars: number,
  config: {
    proseMinCps?: number;
    proseBaseCps?: number;
    proseMaxCps?: number;
    codeTableMinCps?: number;
    codeTableMaxCps?: number;
    longCatchupMaxCps?: number;
  } = {},
): number {
  const proseMin = config.proseMinCps ?? 145;
  const proseBase = config.proseBaseCps ?? 165;
  const proseMax = config.proseMaxCps ?? 200;
  const codeMin = config.codeTableMinCps ?? 460;
  const codeMax = config.codeTableMaxCps ?? 600;
  const catchupMax = config.longCatchupMaxCps ?? 420;

  if (zone === 'code' || zone === 'table') {
    const t = Math.min(1, Math.max(0, (remainingChars - 120) / 1400));
    return codeMin + (codeMax - codeMin) * t;
  }

  // Normal prose cadence (145–200 cps)
  if (remainingChars <= 160) {
    return proseMin;
  }
  if (remainingChars <= 500) {
    const t = (remainingChars - 160) / 340;
    return proseMin + (proseBase - proseMin) * t;
  }
  if (remainingChars <= 1400) {
    const t = (remainingChars - 500) / 900;
    return proseBase + (proseMax - proseBase) * t;
  }

  // Long-response catch-up for 1,000+ word replies (> 1,400 queued chars)
  const overflowT = Math.min(1, (remainingChars - 1400) / 3600);
  return proseMax + (catchupMax - proseMax) * overflowT;
}

/**
 * Checks whether the newly revealed slice ends right at a genuine sentence boundary
 * (`.`, `?`, `!` followed by whitespace or end-of-line), ignoring decimals (`3.14`) and
 * common abbreviations (`e.g.`, `i.e.`, `Dr.`, `Mr.`, `vs.`).
 */
export function detectSentenceBoundaryPause(
  target: string,
  prevIdx: number,
  nextIdx: number,
  basePauseMs = 68,
): number {
  if (nextIdx <= prevIdx || basePauseMs <= 0) return 0;
  const slice = target.slice(prevIdx, nextIdx);
  const punctMatch = /([.!?])(?=\s|$)/.exec(slice);
  if (!punctMatch) return 0;

  const punctChar = punctMatch[1];
  const absolutePos = prevIdx + punctMatch.index;
  const nextChar = target[absolutePos + 1] ?? '';

  // Must be followed by whitespace or end of string (avoids URLs and decimals like 3.14)
  if (nextChar && !/\s/.test(nextChar)) return 0;

  if (punctChar === '.') {
    // Ignore ellipsis `...` until the final dot
    if (target[absolutePos + 1] === '.' || target[absolutePos - 1] === '.') return 0;
    // Ignore numbered list markers like `1.` or `2.`
    const beforeWindow = target.slice(Math.max(0, absolutePos - 6), absolutePos);
    if (/(?:^|\s)\d{1,2}$/.test(beforeWindow)) return 0;
    // Ignore common short abbreviations
    if (/(?:^|\s)(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|vs|etc|e\.g|i\.e)$/i.test(beforeWindow)) return 0;
  }

  return punctChar === '?' || punctChar === '!' ? Math.round(basePauseMs * 1.15) : basePauseMs;
}

/**
 * Advances `proposedEnd` slightly if needed so we never split a UTF-16 surrogate pair
 * (emojis/symbols) or slice right in the middle of a triple-backtick code fence or emphasis pair.
 */
export function computeSafeRevealIndex(target: string, proposedEnd: number): number {
  if (proposedEnd >= target.length) return target.length;
  if (proposedEnd <= 0) return 0;

  let idx = proposedEnd;

  // Never split a UTF-16 surrogate pair
  const prevCode = target.charCodeAt(idx - 1);
  if (prevCode >= 0xd800 && prevCode <= 0xdbff && idx < target.length) {
    idx += 1;
  }

  // Avoid pausing in the middle of a ``` fence marker (` or `` followed by `)
  if (target[idx - 1] === '`' && target[idx] === '`') {
    while (idx < target.length && target[idx] === '`') {
      idx += 1;
    }
  }

  // Avoid pausing in the middle of a ::: directive delimiter
  if (target[idx - 1] === ':' && target[idx] === ':') {
    while (idx < target.length && target[idx] === ':') {
      idx += 1;
    }
  }

  // Avoid splitting a `**` or `__` delimiter pair in half mid-frame
  if (
    (target[idx - 1] === '*' && target[idx] === '*') ||
    (target[idx - 1] === '_' && target[idx] === '_')
  ) {
    idx += 1;
  }

  return Math.min(target.length, idx);
}

/**
 * Stabilizes partial Markdown while streaming so unclosed fenced code blocks (```)
 * or unclosed display math blocks ($$) render cleanly without flashing raw markers
 * or causing abrupt layout jumps mid-stream.
 */
export function stabilizeStreamingMarkdown(raw: string): string {
  if (!raw) return '';

  let result = raw;

  // Count triple-backtick fence lines to detect an open code block mid-stream
  const fenceMatches = result.match(/(?:^|\n)[ \t]*```/g);
  const hasOpenCodeFence = Boolean(fenceMatches && fenceMatches.length % 2 === 1);

  if (hasOpenCodeFence) {
    result = result.endsWith('\n') ? `${result}\`\`\`` : `${result}\n\`\`\``;
    return result;
  }

  // Outside fenced code blocks, close an unclosed display-math $$ block while streaming
  const withoutCode = result.replace(/```[\s\S]*?```/g, '');
  const displayMathDelims = withoutCode.match(/\$\$/g);
  if (displayMathDelims && displayMathDelims.length % 2 === 1) {
    result = `${result}\n$$`;
    return result;
  }

  // Close a lone unclosed inline code backtick on the active trailing line so partial tokens don't flicker
  const lastNewline = withoutCode.lastIndexOf('\n');
  const trailingLine = withoutCode.slice(lastNewline + 1);
  if (trailingLine && !trailingLine.trimStart().startsWith('`')) {
    const singleTicks = trailingLine.match(/(?<!`)`(?!`)/g);
    if (singleTicks && singleTicks.length % 2 === 1) {
      result = `${result}\``;
    }
  }

  return result;
}

/**
 * Returns whether the user currently prefers reduced motion.
 */
export function getPrefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export class StreamRevealBuffer {
  private targetText = '';
  private revealedLength = 0;
  private charBudget = 0;
  private pauseRemainingMs = 0;
  private rafId: number | null = null;
  private lastTimestamp: number | null = null;
  private streamComplete = false;
  private skipped = false;
  private cancelled = false;
  private immediate: boolean;
  private readonly realtime: boolean;

  private readonly proseMinCps: number;
  private readonly proseBaseCps: number;
  private readonly proseMaxCps: number;
  private readonly codeTableMinCps: number;
  private readonly codeTableMaxCps: number;
  private readonly longCatchupMaxCps: number;
  private readonly sentencePauseMs: number;
  private readonly onUpdate: (snapshot: StreamRevealSnapshot) => void;
  private readonly scheduleFrame: (cb: (now: number) => void) => number;
  private readonly cancelFrame: (id: number) => void;
  private readonly now: () => number;

  private drainResolvers: Array<() => void> = [];

  constructor(options: StreamRevealOptions) {
    this.proseMinCps = options.proseMinCps ?? 150;
    this.proseBaseCps = options.proseBaseCps ?? 175;
    this.proseMaxCps = options.proseMaxCps ?? 200;
    this.codeTableMinCps = options.codeTableMinCps ?? 470;
    this.codeTableMaxCps = options.codeTableMaxCps ?? 600;
    this.longCatchupMaxCps = options.longCatchupMaxCps ?? 440;
    this.sentencePauseMs = options.sentencePauseMs ?? 42;
    this.immediate = Boolean(options.immediate);
    this.realtime = Boolean(options.realtime);
    this.onUpdate = options.onUpdate;
    this.scheduleFrame =
      options.scheduleFrame ??
      ((cb) =>
        typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function'
          ? window.requestAnimationFrame(cb)
          : (setTimeout(() => cb(this.now()), 16) as unknown as number));
    this.cancelFrame =
      options.cancelFrame ??
      ((id) => {
        if (typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
          window.cancelAnimationFrame(id);
        } else {
          clearTimeout(id as unknown as ReturnType<typeof setTimeout>);
        }
      });
    this.now =
      options.now ??
      (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
  }

  /** Toggle immediate mode dynamically (e.g. if OS reduced-motion setting changes). */
  setImmediate(immediate: boolean): void {
    this.immediate = immediate;
    if (immediate && !this.cancelled) {
      this.flushImmediately(false);
    }
  }

  /** Append an incoming streamed delta chunk from SSE. */
  push(chunk: string): void {
    if (!chunk || this.cancelled) return;
    const wasEmpty = this.revealedLength === 0;
    this.targetText += chunk;

    if (this.immediate || this.skipped || (this.realtime && wasEmpty)) {
      this.revealedLength = this.targetText.length;
      this.emit();
      return;
    }

    this.ensureLoopRunning();
  }

  /**
   * Synchronize target text with a cleaned/finalized version (e.g. from SSE `done.fullText`)
   * without resetting the already-revealed progress back to zero.
   */
  setTarget(fullText: string): void {
    if (this.cancelled) return;
    this.targetText = fullText;
    if (this.revealedLength > this.targetText.length) {
      this.revealedLength = this.targetText.length;
    }

    if (this.immediate || this.skipped || this.realtime) {
      this.stopLoop();
      this.revealedLength = this.targetText.length;
      this.emit();
      return;
    }

    if (this.revealedLength < this.targetText.length) {
      this.ensureLoopRunning();
    } else {
      this.emit();
    }
  }

  /** Reset buffered content (e.g. on provider failover `reset` SSE event). */
  reset(): void {
    if (this.cancelled) return;
    this.stopLoop();
    this.targetText = '';
    this.revealedLength = 0;
    this.charBudget = 0;
    this.pauseRemainingMs = 0;
    this.emit();
  }

  /**
   * Immediately reveal all buffered text and disable throttling for any subsequent
   * tokens in the same response without aborting backend generation.
   */
  skipToEnd(): void {
    if (this.cancelled) return;
    this.skipped = true;
    this.flushImmediately(true);
  }

  /** Signal that the backend SSE stream has finished delivering tokens. */
  markStreamComplete(finalFullText?: string): void {
    if (this.cancelled) return;
    if (typeof finalFullText === 'string' && finalFullText.length > 0) {
      this.targetText = finalFullText;
      if (this.revealedLength > this.targetText.length) {
        this.revealedLength = this.targetText.length;
      }
    }
    this.streamComplete = true;

    if (
      this.immediate ||
      this.skipped ||
      this.realtime ||
      this.revealedLength >= this.targetText.length
    ) {
      this.revealedLength = this.targetText.length;
      this.stopLoop();
      this.emit();
      this.resolveDrainWaiters();
      return;
    }

    this.ensureLoopRunning();
    this.emit();
  }

  /** Resolves once the backend stream is complete AND every buffered character has been revealed. */
  waitUntilDrained(): Promise<void> {
    if (
      this.cancelled ||
      (this.streamComplete && this.revealedLength >= this.targetText.length)
    ) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      this.drainResolvers.push(resolve);
    });
  }

  /** Cancel the animation loop immediately (on unmount or user Stop). */
  cancel(): void {
    this.cancelled = true;
    this.stopLoop();
    this.resolveDrainWaiters();
  }

  getSnapshot(): StreamRevealSnapshot {
    const remainingChars = Math.max(0, this.targetText.length - this.revealedLength);
    return {
      displayedText: this.targetText.slice(0, this.revealedLength),
      targetText: this.targetText,
      revealedLength: this.revealedLength,
      remainingChars,
      activeZone: detectRevealZone(this.targetText, this.revealedLength),
      isRevealing: !this.cancelled && (remainingChars > 0 || !this.streamComplete),
      isStreamComplete: this.streamComplete,
      hasSkipped: this.skipped,
    };
  }

  private flushImmediately(markSkipped: boolean): void {
    if (markSkipped) {
      this.skipped = true;
    }
    this.stopLoop();
    this.revealedLength = this.targetText.length;
    this.charBudget = 0;
    this.pauseRemainingMs = 0;
    this.emit();
    if (this.streamComplete) {
      this.resolveDrainWaiters();
    }
  }

  private ensureLoopRunning(): void {
    if (this.rafId !== null || this.cancelled) return;
    this.lastTimestamp = null;
    this.rafId = this.scheduleFrame(this.tick);
  }

  private stopLoop(): void {
    if (this.rafId !== null) {
      this.cancelFrame(this.rafId);
      this.rafId = null;
    }
    this.lastTimestamp = null;
  }

  private tick = (timestamp: number): void => {
    this.rafId = null;
    if (this.cancelled) return;

    if (this.realtime) {
      if (this.revealedLength < this.targetText.length) {
        this.revealedLength = this.targetText.length;
        this.emit();
      }
      if (this.streamComplete) {
        this.resolveDrainWaiters();
      }
      return;
    }

    let activeZone: RevealContentZone = detectRevealZone(this.targetText, this.revealedLength);

    if (this.lastTimestamp === null) {
      // Seed the first frame with 3 chars so text starts immediately without stutter
      this.lastTimestamp = timestamp;
      this.charBudget += 3;
    } else {
      const elapsedMs = Math.max(0, Math.min(timestamp - this.lastTimestamp, 64));
      this.lastTimestamp = timestamp;

      // Consume any gentle sentence-end pause first (skipped in code/tables or large catch-up)
      const remaining = Math.max(0, this.targetText.length - this.revealedLength);
      let effectiveElapsedMs = elapsedMs;
      if (this.pauseRemainingMs > 0) {
        if (activeZone !== 'prose' || remaining > 1600) {
          this.pauseRemainingMs = 0;
        } else if (effectiveElapsedMs <= this.pauseRemainingMs) {
          this.pauseRemainingMs -= effectiveElapsedMs;
          effectiveElapsedMs = 0;
        } else {
          effectiveElapsedMs -= this.pauseRemainingMs;
          this.pauseRemainingMs = 0;
        }
      }

      if (effectiveElapsedMs > 0) {
        const cps = computeContentAwareRate(activeZone, remaining, {
          proseMinCps: this.proseMinCps,
          proseBaseCps: this.proseBaseCps,
          proseMaxCps: this.proseMaxCps,
          codeTableMinCps: this.codeTableMinCps,
          codeTableMaxCps: this.codeTableMaxCps,
          longCatchupMaxCps: this.longCatchupMaxCps,
        });
        this.charBudget += (cps * effectiveElapsedMs) / 1000;
      }
    }

    const wholeChars = Math.floor(this.charBudget);
    if (wholeChars > 0 && this.revealedLength < this.targetText.length) {
      const prevIdx = this.revealedLength;
      const nextIdx = computeSafeRevealIndex(
        this.targetText,
        this.revealedLength + wholeChars,
      );
      const consumed = nextIdx - prevIdx;
      this.revealedLength = nextIdx;
      this.charBudget = Math.max(0, this.charBudget - consumed);

      // Add a slight natural reading pause at genuine sentence endings in normal prose
      activeZone = detectRevealZone(this.targetText, this.revealedLength);
      const remainingAfter = Math.max(0, this.targetText.length - this.revealedLength);
      if (activeZone === 'prose' && remainingAfter > 0 && remainingAfter < 1600) {
        const pause = detectSentenceBoundaryPause(
          this.targetText,
          prevIdx,
          nextIdx,
          this.sentencePauseMs,
        );
        if (pause > 0) {
          this.pauseRemainingMs = pause;
          // Prevent carried-over fractional budget from skipping past the pause
          this.charBudget = Math.min(this.charBudget, 0.5);
        }
      }

      this.emit();
    }

    if (this.revealedLength < this.targetText.length) {
      this.rafId = this.scheduleFrame(this.tick);
    } else if (this.streamComplete) {
      this.emit();
      this.resolveDrainWaiters();
    }
  };

  private emit(): void {
    this.onUpdate(this.getSnapshot());
  }

  private resolveDrainWaiters(): void {
    if (this.drainResolvers.length === 0) return;
    const waiters = this.drainResolvers.splice(0, this.drainResolvers.length);
    for (const resolve of waiters) {
      resolve();
    }
  }
}
