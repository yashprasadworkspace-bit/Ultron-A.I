import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import zlib from 'node:zlib';
import type { DecodedIdToken } from 'firebase-admin/auth';
import { createApiApp } from '../server.ts';
import {
  ephemeralAttachmentStore,
  ingestSingleAttachment,
} from '../server/attachmentIngestion.ts';
import { getConfiguredFirebaseProjectId, resetRateLimitStoresForTesting } from '../server/ledger.ts';
import {
  ModelRegistry,
  V1_APPROVED_CHAT_MODEL_KEYS,
} from '../server/providers/modelRegistry.ts';
import { IntelligenceOrchestrator } from '../server/providers/orchestrator.ts';
import { ModelRouter } from '../server/providers/router.ts';
import {
  type LLMProviderAdapter,
  ProviderError,
  type ProviderId,
  type UnifiedChatRequest,
} from '../server/providers/types.ts';
import {
  processAndExtractAttachmentFile,
  serializeAttachmentsForChatRequest,
} from '../src/lib/attachments.ts';
import {
  applyDebateSseEvent,
  createInitialDebateStreamState,
  extractTraceSteps,
  normalizeModelDoneStep,
} from '../src/lib/debateSse.ts';
import {
  clearVoiceAudioCache,
  enqueueStreamingCouncilStep,
  feedStreamingSpeechText,
  finishStreamingSpeechSession,
  getActiveStreamingQueueSnapshot,
  isStreamingSpeechSessionActive,
  startStreamingSpeechSession,
  stopAllSpeech,
} from '../src/lib/voiceEngine.ts';

interface TestCase {
  suite: string;
  name: string;
  fn: () => void | Promise<void>;
}

const tests: TestCase[] = [];
function test(suite: string, name: string, fn: () => void | Promise<void>) {
  tests.push({ suite, name, fn });
}

// ============================================================================
// SYNTHETIC BINARY FIXTURES (PNG, PDF, DOCX)
// ============================================================================

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function createValidPng(width = 6, height = 6): Buffer {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const rawScanlines = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y++) {
    const rowStart = y * (1 + width * 3);
    rawScanlines[rowStart] = 0;
    for (let x = 0; x < width; x++) {
      rawScanlines[rowStart + 1 + x * 3] = 24;
      rawScanlines[rowStart + 1 + x * 3 + 1] = 144;
      rawScanlines[rowStart + 1 + x * 3 + 2] = 255;
    }
  }
  const idat = zlib.deflateSync(rawScanlines);
  return Buffer.concat([
    sig,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', idat),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function createValidPdfWithText(text: string): Buffer {
  const escaped = text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const streamBody = `BT\n/F1 12 Tf\n72 720 Td\n(${escaped}) Tj\nET`;
  const compressed = zlib.deflateSync(Buffer.from(streamBody, 'latin1'));
  const objects = [
    `1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n`,
    `2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n`,
    `3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>\nendobj\n`,
    null,
  ];

  const chunks: Buffer[] = [Buffer.from('%PDF-1.4\n', 'latin1')];
  const offsets: number[] = [0];
  let cursor = chunks[0].length;

  for (let i = 0; i < 3; i++) {
    offsets.push(cursor);
    const b = Buffer.from(objects[i]!, 'latin1');
    chunks.push(b);
    cursor += b.length;
  }

  offsets.push(cursor);
  const obj4Head = Buffer.from(
    `4 0 obj\n<< /Length ${compressed.length} /Filter /FlateDecode >>\nstream\n`,
    'latin1',
  );
  const obj4Tail = Buffer.from('\nendstream\nendobj\n', 'latin1');
  chunks.push(obj4Head, compressed, obj4Tail);
  cursor += obj4Head.length + compressed.length + obj4Tail.length;

  const xrefPos = cursor;
  const xrefLines = [
    `xref\n0 5\n0000000000 65535 f \n`,
    ...offsets.slice(1).map((o) => `${String(o).padStart(10, '0')} 00000 n \n`),
    `trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`,
  ];
  chunks.push(Buffer.from(xrefLines.join(''), 'latin1'));
  return Buffer.concat(chunks);
}

function createStoredZip(entries: Array<{ name: string; content: Buffer }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const crc = crc32(entry.content);
    const compressed = zlib.deflateRawSync(entry.content);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(8, 8);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(entry.content.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);

    localParts.push(localHeader, nameBuf, compressed);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0, 8);
    centralHeader.writeUInt16LE(8, 10);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(entry.content.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressed.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

function createValidDocx(paragraphs: string[]): Buffer {
  const body = paragraphs
    .map((p) => `<w:p><w:r><w:t>${p}</w:t></w:r></w:p>`)
    .join('');
  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`;
  return createStoredZip([
    { name: 'word/document.xml', content: Buffer.from(documentXml, 'utf8') },
  ]);
}

// ============================================================================
// ORCHESTRATOR & HTTP HARNESS HELPERS
// ============================================================================

function makeScriptedAdapter(
  id: ProviderId,
  supportsImageAttachments: boolean,
  configured: boolean,
  onCall?: (
    req: UnifiedChatRequest,
    attemptCount: number,
  ) => Promise<{
    chunks: string[];
    fullText: string;
  }>,
): LLMProviderAdapter & { calls: UnifiedChatRequest[] } {
  const calls: UnifiedChatRequest[] = [];
  return {
    id,
    displayName: id.toUpperCase(),
    defaultModel: `${id}-default`,
    supportsWebGrounding: id === 'gemini',
    supportsWebSearch: id === 'gemini',
    supportsImageAttachments,
    calls,
    isConfigured: () => configured,
    async streamChat(req, callbacks) {
      calls.push(req);
      if (!onCall) {
        const text = `[${id}:${req.model}] default response`;
        callbacks?.onDelta?.(text, text);
        return {
          provider: id,
          model: req.model,
          requestedModel: req.model,
          actualModel: req.model,
          text,
          citations: [],
          finishReason: 'stop',
          latencyMs: 5,
        };
      }
      const result = await onCall(req, calls.length);
      let running = '';
      for (const chunk of result.chunks) {
        running += chunk;
        callbacks?.onDelta?.(chunk, running);
      }
      return {
        provider: id,
        model: req.model,
        requestedModel: req.model,
        actualModel: req.model,
        text: result.fullText,
        citations: [],
        finishReason: 'stop',
        latencyMs: 5,
      };
    },
  };
}

function buildTestAdapters(
  overrides: Partial<Record<ProviderId, LLMProviderAdapter>>,
): Record<ProviderId, LLMProviderAdapter> {
  return {
    gemini: makeScriptedAdapter('gemini', true, false),
    groq: makeScriptedAdapter('groq', false, false),
    openrouter: makeScriptedAdapter('openrouter', false, false),
    openai: makeScriptedAdapter('openai', false, false),
    anthropic: makeScriptedAdapter('anthropic', false, false),
    deepseek: makeScriptedAdapter('deepseek', false, false),
    grok: makeScriptedAdapter('grok', false, false),
    perplexity: makeScriptedAdapter('perplexity', false, false),
    ...overrides,
  };
}

function buildTestOrchestrator(adapters: Record<ProviderId, LLMProviderAdapter>) {
  const registry = new ModelRegistry();
  for (const model of registry.listModels()) {
    const adapter = adapters[model.providerId];
    const configured = Boolean(adapter && adapter.isConfigured());
    model.enabled = configured;
    model.reachable = configured;
    model.tested = true;
  }
  const router = new ModelRouter({
    registry,
    adapters,
    allowedChatModels: V1_APPROVED_CHAT_MODEL_KEYS,
  });
  const orchestrator = new IntelligenceOrchestrator({
    router,
    debateSeatTimeoutMs: 400,
    debateJudgeTimeoutMs: 600,
  });
  return { orchestrator, router };
}

function createMemoryWriter() {
  const events: Array<{ event: string; data: Record<string, unknown> }> = [];
  return {
    events,
    send: (event: string, data: unknown) => {
      events.push({
        event,
        data: (data && typeof data === 'object' ? data : { value: data }) as Record<
          string,
          unknown
        >,
      });
    },
    isClosed: () => false,
  };
}

function buildTestCallerVerificationOptions() {
  const projectId = getConfiguredFirebaseProjectId() || 'test-firebase-project';
  const nowSec = Math.floor(Date.now() / 1000);
  return {
    expectedProjectId: projectId,
    verifier: async (token: string) => {
      if (token === 'valid.alice.token') {
        return {
          aud: projectId,
          iss: `https://securetoken.google.com/${projectId}`,
          sub: 'user_alice_p7',
          uid: 'user_alice_p7',
          iat: nowSec - 10,
          exp: nowSec + 3600,
        } as DecodedIdToken;
      }
      throw new Error('Invalid token');
    },
  };
}

async function startTestServer(app: ReturnType<typeof createApiApp>) {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  return {
    baseUrl,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      ),
  };
}

// ============================================================================
// SECTION 1: LIVE STRONG DEBATE SSE CONTRACT TESTS
// ============================================================================

test('SSE Contract', 'model_delta accumulates chunks instead of overwriting previous draft text', () => {
  let state = createInitialDebateStreamState({
    mode: 'debate',
    initialLabel: 'Council Live Chat · 2 Rounds',
  });

  state = applyDebateSseEvent(state, 'model_start', {
    turnId: 'r1-logic',
    id: 'logic',
    role: 'Logic Checker',
    model: 'OpenAI GPT-OSS / Qwen3 80B',
    round: 1,
  }).nextState;

  state = applyDebateSseEvent(state, 'model_delta', {
    turnId: 'r1-logic',
    id: 'logic',
    round: 1,
    text: 'First chunk. ',
  }).nextState;

  state = applyDebateSseEvent(state, 'model_delta', {
    turnId: 'r1-logic',
    id: 'logic',
    round: 1,
    text: 'Second chunk. ',
  }).nextState;

  state = applyDebateSseEvent(state, 'model_delta', {
    turnId: 'r1-logic',
    id: 'logic',
    round: 1,
    text: 'Third chunk.',
  }).nextState;

  const logicTurn = state.activeTurns.find((t) => t.turnId === 'r1-logic');
  assert.ok(logicTurn);
  assert.equal(logicTurn.draftText, 'First chunk. Second chunk. Third chunk.');
  assert.equal(logicTurn.model, 'OpenAI GPT-OSS / Qwen3 80B');
  assert.equal(logicTurn.role, 'Logic Checker');

  state = applyDebateSseEvent(state, 'model_reset', {
    turnId: 'r1-logic',
    id: 'logic',
    round: 1,
  }).nextState;
  const resetTurn = state.activeTurns.find((t) => t.turnId === 'r1-logic');
  assert.equal(resetTurn?.draftText, '');
});

test('SSE Contract', 'model_done normalizes flat orchestrator payloads and updates finalSteps & activeTurns', () => {
  let state = createInitialDebateStreamState({
    mode: 'debate',
    initialLabel: 'Council Live Chat · 2 Rounds',
  });

  const flatDone = applyDebateSseEvent(
    state,
    'model_done',
    {
      turnId: 'r1-challenger',
      id: 'challenger',
      role: 'Critical Challenger',
      model: 'Grok / Llama 3.3 70B',
      round: 1,
      summary: 'Watch out for cache stampedes under burst traffic.',
      text: 'Watch out for cache stampedes under burst traffic.',
      fallbackUsed: false,
    },
    { mode: 'debate', shouldStreamAutoVoice: true, shouldIncludeDebateStepsInVoice: true },
  );
  state = flatDone.nextState;

  assert.equal(state.thinkingSteps.length, 1);
  assert.equal(state.thinkingSteps[0].turnId, 'r1-challenger');
  assert.equal(
    state.thinkingSteps[0].summary,
    'Watch out for cache stampedes under burst traffic.',
  );
  assert.equal(
    state.activeTurns.some((t) => t.turnId === 'r1-challenger'),
    false,
    'Completed council seat must be removed from activeTurns',
  );
  assert.equal(flatDone.effects.enqueueCouncilStep?.speakerId, 'challenger');
  assert.equal(flatDone.effects.enqueueCouncilStep?.turnId, 'r1-challenger');

  const wrappedStep = normalizeModelDoneStep({
    step: {
      turnId: 'r2-verifier',
      id: 'verifier',
      role: 'Fact & Code Verifier',
      model: 'DeepSeek R1',
      round: 2,
      replyTo: 'Critical Challenger',
      summary: 'Verified atomic lock pattern eliminates stampedes.',
    },
  });
  assert.ok(wrappedStep);
  assert.equal(wrappedStep.round, 2);
  assert.equal(wrappedStep.replyTo, 'Critical Challenger');
});

test('SSE Contract', 'trace event consumes thinkingSteps (and backward-compatible steps)', () => {
  let state = createInitialDebateStreamState({
    mode: 'normal',
    initialLabel: 'Normal',
  });

  const tracePayload = {
    thinkingLabel: '🧠 Adaptive Multi-Model Trace',
    thinkingSteps: [
      {
        role: 'Direct Answer (Normal)',
        model: 'Gemini 4 Hydrogen',
        summary: 'Synthesized direct engineering answer.',
      },
    ],
    usedMemories: ['User prefers concise TypeScript examples'],
  };

  assert.equal(extractTraceSteps(tracePayload).length, 1);
  state = applyDebateSseEvent(state, 'trace', tracePayload, { mode: 'normal' }).nextState;
  assert.equal(state.thinkingSteps.length, 1);
  assert.equal(state.thinkingSteps[0].model, 'Gemini 4 Hydrogen');
  assert.equal(state.thinkingLabel, '🧠 Adaptive Multi-Model Trace');
  assert.deepEqual(state.usedMemories, ['User prefers concise TypeScript examples']);
  assert.deepEqual(state.activeTurns, []);

  assert.equal(
    extractTraceSteps({
      steps: [{ role: 'Legacy', model: 'Gemini', summary: 'Legacy trace step' }],
    }).length,
    1,
  );
});

test('SSE Contract', 'end-to-end Strong Debate orchestrator SSE events drive incremental seats, partial failure & final trace cleanly', async () => {
  let challengerFailed = false;
  const gemini = makeScriptedAdapter('gemini', true, true, async (req) => {
    const sys = req.systemInstruction || '';
    if (sys.includes('CRITICAL CHALLENGER')) {
      throw new ProviderError({
        provider: 'gemini',
        modelId: req.model,
        code: 'server_error',
        message: 'Simulated challenger fallback exhaustion',
        retryable: false,
      });
    }
    if (sys.includes('FACT & CODE VERIFIER')) {
      return {
        chunks: ['Verified ', 'real-world API constraints.'],
        fullText: 'Verified real-world API constraints.',
      };
    }
    return {
      chunks: ['Final ', 'synthesized verdict across verified council seats.'],
      fullText: 'Final synthesized verdict across verified council seats.',
    };
  });

  const groq = makeScriptedAdapter('groq', false, true, async () => {
    challengerFailed = true;
    throw new ProviderError({
      provider: 'groq',
      modelId: 'llama-3.3-70b-versatile',
      code: 'server_error',
      message: 'Simulated seat outage',
      retryable: false,
    });
  });

  const openrouter = makeScriptedAdapter('openrouter', false, true, async (req) => {
    const sys = req.systemInstruction || '';
    if (sys.includes('CRITICAL CHALLENGER')) {
      throw new ProviderError({
        provider: 'openrouter',
        modelId: req.model,
        code: 'server_error',
        message: 'Simulated challenger fallback exhaustion',
        retryable: false,
      });
    }
    if (req.model.includes('qwen')) {
      return {
        chunks: ['Opening ', 'architecture ', 'proposal.'],
        fullText: 'Opening architecture proposal.',
      };
    }
    return {
      chunks: ['DeepSeek ', 'verification.'],
      fullText: 'DeepSeek verification.',
    };
  });

  const adapters = buildTestAdapters({ gemini, groq, openrouter });
  const { orchestrator } = buildTestOrchestrator(adapters);
  const writer = createMemoryWriter();

  await orchestrator.runStrongDebateMode(
    {
      prompt: 'Compare PostgreSQL vs SQLite for a multi-region distributed architecture',
      mode: 'debate',
      history: [],
    },
    writer,
  );

  assert.equal(challengerFailed, true);

  let state = createInitialDebateStreamState({
    mode: 'debate',
    initialLabel: 'Council Live Chat · 2 Rounds',
  });

  let sawIncrementalMultiChunkDraft = false;
  let completedStepCountMidStream = 0;
  let unavailableSeatObserved = false;

  for (const ev of writer.events) {
    const res = applyDebateSseEvent(state, ev.event, ev.data, {
      mode: 'debate',
      shouldStreamAutoVoice: true,
      shouldIncludeDebateStepsInVoice: true,
    });
    state = res.nextState;

    if (ev.event === 'model_delta') {
      const turn = state.activeTurns.find((t) => t.turnId === ev.data.turnId);
      if (turn && (turn.draftText?.length || 0) > String(ev.data.text || '').length) {
        sawIncrementalMultiChunkDraft = true;
      }
    }
    if (ev.event === 'model_done') {
      completedStepCountMidStream = Math.max(
        completedStepCountMidStream,
        state.thinkingSteps.length,
      );
      if (ev.data.model === 'Unavailable') {
        unavailableSeatObserved = true;
      }
      assert.ok(
        ev.data.step && typeof ev.data.step === 'object',
        'orchestrator model_done should include canonical step object alongside flat fields',
      );
    }
  }

  assert.equal(
    sawIncrementalMultiChunkDraft,
    true,
    'Expected model_delta chunks to accumulate across chunks during live debate',
  );
  assert.equal(
    unavailableSeatObserved,
    true,
    'Expected failed/unavailable challenger seat to be reported truthfully via model_done',
  );
  assert.ok(
    completedStepCountMidStream >= 4,
    `Expected incremental completed steps during stream, got ${completedStepCountMidStream}`,
  );
  assert.ok(
    state.thinkingSteps.length >= 4,
    `Expected full trace steps after partial debate, got ${state.thinkingSteps.length}`,
  );
  assert.equal(state.activeTurns.length, 0);
  assert.ok(
    state.accumulatedText.includes('synthesized verdict'),
    'Expected judge verdict deltas to accumulate into accumulatedText',
  );
});

test('Voiceover Integration', 'streaming council voiceover enqueues council seats in order ahead of judge verdict without speaking judge twice', async () => {
  const globalAny = globalThis as unknown as {
    window?: Record<string, unknown>;
    SpeechSynthesisUtterance?: new (text: string) => {
      text: string;
      rate: number;
      pitch: number;
      onstart?: () => void;
      onend?: () => void;
      onerror?: (e: unknown) => void;
    };
  };
  const origWindow = globalAny.window;
  const origUtterance = globalAny.SpeechSynthesisUtterance;
  const origFetch = globalThis.fetch;

  class MockUtterance {
    text: string;
    rate = 1;
    pitch = 1;
    onstart?: () => void;
    onend?: () => void;
    onerror?: () => void;
    constructor(text: string) {
      this.text = text;
    }
  }

  const spokenOrder: Array<{ speakerId: string; text: string }> = [];
  globalAny.SpeechSynthesisUtterance = MockUtterance;
  globalAny.window = {
    SpeechSynthesisUtterance: MockUtterance,
    localStorage: {
      getItem: () => JSON.stringify({ engine: 'browser', voiceName: 'Orion' }),
      setItem: () => {},
    },
    speechSynthesis: {
      speaking: false,
      paused: false,
      cancel: () => {},
      pause: () => {},
      resume: () => {},
      getVoices: () => [],
      speak: (u: MockUtterance) => {
        setTimeout(() => {
          u.onstart?.();
          spokenOrder.push({ speakerId: 'browser', text: u.text });
          setTimeout(() => u.onend?.(), 5);
        }, 2);
      },
    },
  };

  try {
    stopAllSpeech();
    clearVoiceAudioCache();

    const speakerTransitions: Array<{ memberId: string | null; turnId?: string | null }> = [];
    startStreamingSpeechSession({
      messageId: 'debate-msg-1',
      speakerId: 'judge',
      tuning: { playbackSpeed: 1, rateOffset: 0, pitchOffset: 0, engine: 'browser' },
      onSpeakerChange: (memberId, turnId) => {
        speakerTransitions.push({ memberId, turnId });
      },
    });

    let state = createInitialDebateStreamState({
      mode: 'debate',
      initialLabel: 'Council Live Chat · 2 Rounds',
    });

    const sseSequence: Array<{ event: string; data: Record<string, unknown> }> = [
      {
        event: 'model_done',
        data: {
          turnId: 'r1-logic',
          id: 'logic',
          role: 'Logic Checker',
          model: 'Qwen3',
          round: 1,
          summary: 'Logic analysis confirms deterministic state transitions.',
          text: 'Logic analysis confirms deterministic state transitions.',
        },
      },
      {
        event: 'model_done',
        data: {
          turnId: 'r2-challenger',
          id: 'challenger',
          role: 'Critical Challenger',
          model: 'Llama 3.3',
          round: 2,
          replyTo: 'Logic Checker',
          summary: 'Edge cases require strict concurrency guards.',
          text: 'Edge cases require strict concurrency guards.',
        },
      },
      {
        event: 'delta',
        data: {
          text: 'Judge final consensus summary sentence.',
        },
      },
      {
        event: 'model_done',
        data: {
          turnId: 'judge-verdict',
          id: 'judge',
          role: 'Final Judge (Ultron)',
          model: 'Gemini 4 Hydrogen',
          round: 2,
          summary: 'Synthesized final verdict across verified council turns.',
          text: 'Judge final consensus summary sentence.',
        },
      },
      {
        event: 'trace',
        data: {
          thinkingLabel: '🧠 4-AI Strong Debate',
          thinkingSteps: [
            {
              turnId: 'r1-logic',
              id: 'logic',
              role: 'Logic Checker',
              model: 'Qwen3',
              round: 1,
              summary: 'Logic analysis confirms deterministic state transitions.',
            },
            {
              turnId: 'r2-challenger',
              id: 'challenger',
              role: 'Critical Challenger',
              model: 'Llama 3.3',
              round: 2,
              replyTo: 'Logic Checker',
              summary: 'Edge cases require strict concurrency guards.',
            },
            {
              turnId: 'judge-verdict',
              id: 'judge',
              role: 'Final Judge (Ultron)',
              model: 'Gemini 4 Hydrogen',
              round: 2,
              summary: 'Synthesized final verdict across verified council turns.',
            },
          ],
        },
      },
      {
        event: 'done',
        data: {
          fullText: 'Judge final consensus summary sentence.',
        },
      },
    ];

    for (const item of sseSequence) {
      const { nextState, effects } = applyDebateSseEvent(state, item.event, item.data, {
        mode: 'debate',
        shouldStreamAutoVoice: true,
        shouldIncludeDebateStepsInVoice: true,
      });
      state = nextState;

      if (effects.enqueueCouncilStep) {
        enqueueStreamingCouncilStep(effects.enqueueCouncilStep);
      }
      if (effects.streamVoiceCumulativeText) {
        feedStreamingSpeechText(effects.streamVoiceCumulativeText, false);
      }
      if (effects.finishVoiceWithText) {
        finishStreamingSpeechSession(effects.finishVoiceWithText);
      }
    }

    const snap = getActiveStreamingQueueSnapshot();
    assert.ok(snap, 'Expected active streaming speech snapshot before drain');
    assert.equal(snap.councilQueued, 2, 'Judge model_done must NOT enqueue into councilQueue');
    assert.ok(snap.orderedTexts[0].includes('Logic Checker:'));
    assert.ok(snap.orderedTexts[1].includes('Critical Challenger, replying to Logic Checker:'));
    assert.ok(snap.orderedTexts[2].includes('Judge final consensus summary sentence.'));

    for (let i = 0; i < 50 && isStreamingSpeechSessionActive(); i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
    stopAllSpeech();
    assert.ok(
      speakerTransitions.some((t) => t.memberId === 'logic' && t.turnId === 'r1-logic'),
      `Missing r1-logic speaker transition; got ${JSON.stringify(speakerTransitions)}`,
    );
    assert.ok(
      speakerTransitions.some((t) => t.memberId === 'challenger' && t.turnId === 'r2-challenger'),
      `Missing r2-challenger speaker transition; got ${JSON.stringify(speakerTransitions)}`,
    );
    assert.ok(
      speakerTransitions.some((t) => t.memberId === 'judge'),
      `Missing judge verdict speaker transition; got ${JSON.stringify(speakerTransitions)}`,
    );
    assert.ok(
      spokenOrder.length >= 3,
      `Expected >= 3 spoken chunks (2 council turns + judge verdict), got ${JSON.stringify(spokenOrder)}`,
    );
  } finally {
    stopAllSpeech();
    globalAny.window = origWindow;
    globalAny.SpeechSynthesisUtterance = origUtterance;
    globalThis.fetch = origFetch;
  }
});

// ============================================================================
// SECTION 2: END-TO-END MULTIMODAL ATTACHMENT INGESTION TESTS
// ============================================================================

test('Multimodal Attachments', 'real PNG upload extracts attachmentId, preserves metadata & delivers actual bytes to Gemini (not Groq)', async () => {
  resetRateLimitStoresForTesting();
  ephemeralAttachmentStore.clearForTesting();

  const capturedChatRequests: Array<{
    prompt: string;
    attachments: Array<{
      name: string;
      isImage?: boolean;
      validatedImage?: { mimeType: string; base64Data: string; width: number; height: number };
      content: string;
    }>;
  }> = [];

  const gemini = makeScriptedAdapter('gemini', true, true, async () => ({
    chunks: ['I can inspect the blue image cleanly.'],
    fullText: 'I can inspect the blue image cleanly.',
  }));
  const groq = makeScriptedAdapter('groq', false, true, async () => {
    throw new Error('Text-only Groq must NOT be called as primary for vision requests');
  });
  const { orchestrator } = buildTestOrchestrator(buildTestAdapters({ gemini, groq }));

  const app = createApiApp({
    callerVerificationOptions: buildTestCallerVerificationOptions(),
    runNormalMode: async (payload, writer, onSuccess, signal) => {
      capturedChatRequests.push({
        prompt: payload.prompt,
        attachments: (payload.attachments || []).map((a) => ({
          name: a.name,
          isImage: a.isImage,
          validatedImage: a.validatedImage,
          content: a.content,
        })),
      });
      await orchestrator.runNormalMode(payload, writer, onSuccess, signal);
    },
  });

  const srv = await startTestServer(app);
  try {
    const pngBuf = createValidPng(8, 6);
    const pngFile = new File([new Uint8Array(pngBuf)], 'diagram.png', { type: 'image/png' });

    const guestPng = await fetch(`${srv.baseUrl}/api/attachments/extract`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'diagram.png',
        content: `data:image/png;base64,${pngBuf.toString('base64')}`,
        isImage: true,
      }),
    });
    assert.equal(guestPng.status, 401);

    const item = await processAndExtractAttachmentFile(pngFile, {
      modeHint: 'image',
      endpointUrl: `${srv.baseUrl}/api/attachments/extract`,
      headersProvider: async () => ({ Authorization: 'Bearer valid.alice.token' }),
    });

    assert.ok(item.attachmentId, 'Expected caller-scoped attachmentId from /api/attachments/extract');
    assert.equal(item.kind, 'image');
    assert.equal(item.mimeType, 'image/png');
    assert.equal(item.isImage, true);
    assert.equal(item.width, 8);
    assert.equal(item.height, 6);
    assert.equal(
      item.content.includes('[Attached image:'),
      false,
      'Must NOT store fake text placeholder as image content',
    );
    assert.ok(item.previewUrl?.startsWith('data:image/png;base64,'));

    const serialized = serializeAttachmentsForChatRequest([item]);
    assert.equal(serialized[0].attachmentId, item.attachmentId);
    assert.equal(serialized[0].mimeType, 'image/png');
    assert.equal(serialized[0].isImage, true);
    assert.equal(
      serialized[0].content,
      '',
      'Serialized chat payload should reference attachmentId instead of duplicating large base64 or text placeholder',
    );

    const chatRes = await fetch(`${srv.baseUrl}/api/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer valid.alice.token',
      },
      body: JSON.stringify({
        prompt: 'Describe the colors in this diagram',
        mode: 'normal',
        attachments: serialized,
      }),
    });
    assert.equal(chatRes.status, 200);
    const sseText = await chatRes.text();
    assert.ok(sseText.includes('I can inspect the blue image cleanly.'));

    assert.equal(capturedChatRequests.length, 1);
    const forwarded = capturedChatRequests[0].attachments[0];
    assert.equal(forwarded.isImage, true);
    assert.equal(forwarded.validatedImage?.width, 8);
    assert.equal(forwarded.validatedImage?.height, 6);
    assert.equal(forwarded.validatedImage?.mimeType, 'image/png');
    assert.equal(
      Buffer.from(forwarded.validatedImage!.base64Data, 'base64').equals(pngBuf),
      true,
      'Validated image bytes delivered to Gemini must equal uploaded PNG bytes',
    );
    assert.equal(groq.calls.length, 0, 'Text-only Groq must not handle image attachment request');
    assert.equal(gemini.calls.length, 1);
    assert.equal(
      gemini.calls[0].attachments?.[0]?.validatedImage?.base64Data,
      pngBuf.toString('base64'),
    );
  } finally {
    await srv.close();
  }
});

test('Multimodal Attachments', 'PDF and DOCX files upload via binary base64 extraction (never corrupted by file.text()) and reach /api/chat', async () => {
  resetRateLimitStoresForTesting();
  ephemeralAttachmentStore.clearForTesting();

  let capturedAttachmentContents: string[] = [];
  const gemini = makeScriptedAdapter('gemini', true, true, async () => ({
    chunks: ['Analyzed PDF and DOCX contents.'],
    fullText: 'Analyzed PDF and DOCX contents.',
  }));
  const { orchestrator } = buildTestOrchestrator(buildTestAdapters({ gemini }));

  const app = createApiApp({
    callerVerificationOptions: buildTestCallerVerificationOptions(),
    runNormalMode: async (payload, writer, onSuccess, signal) => {
      capturedAttachmentContents = (payload.attachments || []).map((a) => a.content);
      await orchestrator.runNormalMode(payload, writer, onSuccess, signal);
    },
  });

  const srv = await startTestServer(app);
  try {
    const pdfBytes = createValidPdfWithText('Quarterly revenue grew 42 percent year over year.');
    const docxBytes = createValidDocx([
      'Architecture Decision Record 007',
      'Adopt unified attachment extraction pipeline.',
    ]);

    const pdfFile = new File([new Uint8Array(pdfBytes)], 'q4-report.pdf', {
      type: 'application/pdf',
    });
    const docxFile = new File([new Uint8Array(docxBytes)], 'adr-007.docx', { type: '' });

    const pdfItem = await processAndExtractAttachmentFile(pdfFile, {
      endpointUrl: `${srv.baseUrl}/api/attachments/extract`,
      headersProvider: async () => ({ Authorization: 'Bearer valid.alice.token' }),
    });
    const docxItem = await processAndExtractAttachmentFile(docxFile, {
      endpointUrl: `${srv.baseUrl}/api/attachments/extract`,
      headersProvider: async () => ({ Authorization: 'Bearer valid.alice.token' }),
    });

    assert.equal(pdfItem.kind, 'pdf');
    assert.equal(pdfItem.mimeType, 'application/pdf');
    assert.equal(pdfItem.pageCount, 1);
    assert.ok(pdfItem.attachmentId);
    assert.ok(pdfItem.content.includes('Quarterly revenue grew 42 percent'));

    assert.equal(docxItem.kind, 'docx');
    assert.ok(docxItem.attachmentId);
    assert.ok(docxItem.content.includes('Architecture Decision Record 007'));

    const serialized = serializeAttachmentsForChatRequest([pdfItem, docxItem]);
    const chatRes = await fetch(`${srv.baseUrl}/api/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer valid.alice.token',
      },
      body: JSON.stringify({
        prompt: 'Summarize both attached documents',
        mode: 'normal',
        attachments: serialized,
      }),
    });
    assert.equal(chatRes.status, 200);
    await chatRes.text();

    assert.equal(capturedAttachmentContents.length, 2);
    assert.ok(capturedAttachmentContents[0].includes('Quarterly revenue grew 42 percent'));
    assert.ok(capturedAttachmentContents[1].includes('Adopt unified attachment extraction pipeline.'));

    const emptyMimeDocx = ingestSingleAttachment(
      {
        name: 'adr-007.docx',
        type: 'file',
        content: `data:;base64,${docxBytes.toString('base64')}`,
      },
      { callerKey: 'guest:ip:127.0.0.1' },
    );
    assert.equal(emptyMimeDocx.summary.kind, 'docx');
    assert.ok(emptyMimeDocx.normalized.content.includes('Architecture Decision Record 007'));
  } finally {
    await srv.close();
  }
});

test('Attachment Security', 'rejects invalid files, oversized files, SVG uploads, and blocks cross-caller attachmentId reuse (HTTP 404)', async () => {
  resetRateLimitStoresForTesting();
  ephemeralAttachmentStore.clearForTesting();

  const tokenA = 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJjYWxsZXJBIn0.sigA';
  const tokenB = 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJjYWxsZXJCIn0.sigB';

  const app = createApiApp({
    callerVerificationOptions: {
      expectedProjectId: 'test-project',
      verifier: async (token) => {
        if (token === tokenA) {
          return {
            uid: 'callerA_uid_123',
            sub: 'callerA_uid_123',
            aud: 'test-project',
            iss: 'https://securetoken.google.com/test-project',
            exp: Math.floor(Date.now() / 1000) + 3600,
            iat: Math.floor(Date.now() / 1000) - 10,
          } as unknown as DecodedIdToken;
        }
        if (token === tokenB) {
          return {
            uid: 'callerB_uid_456',
            sub: 'callerB_uid_456',
            aud: 'test-project',
            iss: 'https://securetoken.google.com/test-project',
            exp: Math.floor(Date.now() / 1000) + 3600,
            iat: Math.floor(Date.now() / 1000) - 10,
          } as unknown as DecodedIdToken;
        }
        throw new Error('Invalid token');
      },
    },
  });

  const srv = await startTestServer(app);
  try {
    const svgFile = new File(['<svg xmlns="http://www.w3.org/2000/svg"></svg>'], 'icon.svg', {
      type: 'image/svg+xml',
    });
    await assert.rejects(
      () =>
        processAndExtractAttachmentFile(svgFile, {
          modeHint: 'image',
          endpointUrl: `${srv.baseUrl}/api/attachments/extract`,
        }),
      /SVG image/i,
    );

    const oversizedImg = new File(
      [new Uint8Array(4 * 1024 * 1024 + 64)],
      'huge.png',
      { type: 'image/png' },
    );
    await assert.rejects(
      () =>
        processAndExtractAttachmentFile(oversizedImg, {
          modeHint: 'image',
          endpointUrl: `${srv.baseUrl}/api/attachments/extract`,
        }),
      /4 MB image limit/i,
    );

    const oversizedPdf = new File(
      [new Uint8Array(5 * 1024 * 1024 + 64)],
      'huge.pdf',
      { type: 'application/pdf' },
    );
    await assert.rejects(
      () =>
        processAndExtractAttachmentFile(oversizedPdf, {
          endpointUrl: `${srv.baseUrl}/api/attachments/extract`,
        }),
      /5 MB PDF\/DOCX document limit/i,
    );

    const fakePng = new File(['not actually png bytes'], 'spoof.png', {
      type: 'image/png',
    });
    await assert.rejects(
      () =>
        processAndExtractAttachmentFile(fakePng, {
          modeHint: 'image',
          endpointUrl: `${srv.baseUrl}/api/attachments/extract`,
          headersProvider: async () => ({ Authorization: `Bearer ${tokenA}` }),
        }),
      /valid|supported image|signature|corrupt/i,
    );

    const validPng = createValidPng(4, 4);
    const pngFile = new File([new Uint8Array(validPng)], 'secret.png', { type: 'image/png' });
    const callerAItem = await processAndExtractAttachmentFile(pngFile, {
      modeHint: 'image',
      endpointUrl: `${srv.baseUrl}/api/attachments/extract`,
      headersProvider: async () => ({ Authorization: `Bearer ${tokenA}` }),
    });
    assert.ok(callerAItem.attachmentId);

    const stolenAttempt = await fetch(`${srv.baseUrl}/api/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenB}`,
      },
      body: JSON.stringify({
        prompt: 'Inspect stolen attachment',
        mode: 'normal',
        attachments: serializeAttachmentsForChatRequest([callerAItem]),
      }),
    });
    assert.equal(
      stolenAttempt.status,
      404,
      'Cross-caller attachmentId must be rejected with HTTP 404',
    );
    const errJson = (await stolenAttempt.json()) as { error?: string };
    assert.ok(errJson.error?.includes('not found'));
  } finally {
    await srv.close();
  }
});

// ============================================================================
// RUNNER
// ============================================================================

async function main() {
  let passed = 0;
  let failed = 0;

  for (const tc of tests) {
    try {
      await tc.fn();
      passed += 1;
      console.log(`PASS [${tc.suite}] ${tc.name}`);
    } catch (err) {
      failed += 1;
      console.error(`FAIL [${tc.suite}] ${tc.name}`);
      console.error(err);
    }
  }

  console.log(`\nPhase 7 Critical Integration Summary: ${passed} passed, ${failed} failed.`);
  if (failed > 0) {
    process.exit(1);
  }
}

void main();
