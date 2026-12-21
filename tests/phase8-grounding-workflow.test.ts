import assert from 'node:assert/strict';
import http from 'node:http';
import zlib from 'node:zlib';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { DecodedIdToken } from 'firebase-admin/auth';
import { createApiApp } from '../server.ts';
import { getConfiguredFirebaseProjectId } from '../server/ledger.ts';
import {
  buildAdaptiveSystemInstruction,
  type ChatRequestPayload,
} from '../server/aiEngine.ts';
import {
  buildFinalFormatCheckDirective,
  stripWebGroundingSection,
} from '../server/contextBudget.ts';
import {
  isApprovedV1ChatModel,
  ModelRegistry,
  V1_APPROVED_CHAT_MODEL_KEYS,
} from '../server/providers/modelRegistry.ts';
import {
  IntelligenceOrchestrator,
  type IntelligenceOrchestratorOptions,
  type SSEWriter,
} from '../server/providers/orchestrator.ts';
import { ModelRouter } from '../server/providers/router.ts';
import type {
  LLMProviderAdapter,
  ProviderId,
  ProviderStreamCallbacks,
  ProviderStreamResult,
  UnifiedChatRequest,
} from '../server/providers/types.ts';
import { CommandDock } from '../src/components/CommandDock.tsx';
import {
  buildAttachmentWarningLines,
  GroundedCitationsBar,
} from '../src/components/GroundedCitationsBar.tsx';
import {
  applyDebateSseEvent,
  createInitialDebateStreamState,
} from '../src/lib/debateSse.ts';
import {
  createDefaultEvolutionProfile,
  shouldTriggerMemoryReflection,
} from '../src/lib/evolutionLoop.ts';
import type {
  AttachmentContextReport,
  ResearchGroundingReport,
} from '../src/types/ultron.ts';

interface TestCase {
  suite: string;
  name: string;
  fn: () => void | Promise<void>;
}

const tests: TestCase[] = [];
function test(suite: string, name: string, fn: () => void | Promise<void>) {
  tests.push({ suite, name, fn });
}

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

function createValidPngDataUrl(width = 4, height = 4): string {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const rawScanlines = Buffer.alloc(height * (1 + width * 3));
  const idat = zlib.deflateSync(rawScanlines);
  const buf = Buffer.concat([
    sig,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', idat),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
  return `data:image/png;base64,${buf.toString('base64')}`;
}

function makeStubAdapter(
  id: ProviderId,
  configured: boolean,
  handler?: (
    provider: ProviderId,
    req: UnifiedChatRequest,
    callbacks?: ProviderStreamCallbacks,
  ) => Promise<ProviderStreamResult>,
): LLMProviderAdapter {
  const isGemini = id === 'gemini';
  return {
    id,
    displayName: id.toUpperCase(),
    defaultModel: isGemini
      ? 'gemini-3.1-flash-lite'
      : id === 'groq'
        ? 'openai/gpt-oss-20b'
        : `${id}-stub`,
    supportsWebSearch: isGemini,
    supportsWebGrounding: isGemini,
    supportsImageAttachments: isGemini,
    isConfigured: () => configured,
    async streamChat(req, callbacks) {
      if (handler) {
        return handler(id, req, callbacks);
      }
      const txt = `Stub reply from ${id}`;
      callbacks?.onDelta?.(txt, txt);
      return {
        provider: id,
        model: req.model,
        requestedModel: req.model,
        actualModel: req.model,
        text: txt,
        citations: [],
      };
    },
  };
}

function createTestOrchestrator(
  handler: (
    provider: ProviderId,
    req: UnifiedChatRequest,
    callbacks?: ProviderStreamCallbacks,
  ) => Promise<ProviderStreamResult>,
  options?: {
    geminiConfigured?: boolean;
    groqConfigured?: boolean;
    buildAdaptiveContext?: IntelligenceOrchestratorOptions['buildAdaptiveContext'];
  },
) {
  const adapters: Record<ProviderId, LLMProviderAdapter> = {
    gemini: makeStubAdapter('gemini', options?.geminiConfigured ?? true, handler),
    groq: makeStubAdapter('groq', options?.groqConfigured ?? true, handler),
    openrouter: makeStubAdapter('openrouter', false, handler),
    openai: makeStubAdapter('openai', false, handler),
    anthropic: makeStubAdapter('anthropic', false, handler),
    deepseek: makeStubAdapter('deepseek', false, handler),
    grok: makeStubAdapter('grok', false, handler),
    perplexity: makeStubAdapter('perplexity', false, handler),
  };

  const registry = new ModelRegistry();
  for (const model of registry.listModels()) {
    const adapter = adapters[model.providerId];
    const configured = Boolean(adapter && adapter.isConfigured());
    model.enabled = configured;
    model.reachable = configured;
    model.tested = true;
  }

  const router = new ModelRouter({
    adapters,
    registry,
    allowedChatModels: V1_APPROVED_CHAT_MODEL_KEYS,
  });

  return new IntelligenceOrchestrator({
    router,
    debateSeatTimeoutMs: 500,
    debateJudgeTimeoutMs: 800,
    buildAdaptiveContext:
      options?.buildAdaptiveContext ??
      ((payload, opts) =>
        buildAdaptiveSystemInstruction(payload as ChatRequestPayload, opts)),
  });
}

function createEventCollector(): {
  events: Array<{ event: string; data: unknown }>;
  writer: SSEWriter;
} {
  const events: Array<{ event: string; data: unknown }> = [];
  const writer: SSEWriter = {
    send: (event: string, data: unknown) => {
      events.push({ event, data });
    },
    isClosed: () => false,
  };
  return { events, writer };
}

// ============================================================================
// OBJECTIVE 1 — GROUNDING VISIBILITY (SSE + UI RENDERING)
// ============================================================================

test('Objective 1', 'debateSse reducer consumes grounding_status, notice, researchReport and unverifiedUrlsInText', () => {
  let state = createInitialDebateStreamState({
    mode: 'normal',
    initialLabel: 'Normal',
  });

  const researchReport: ResearchGroundingReport = {
    status: 'grounded_no_sources',
    searchExecuted: true,
    searchQueries: ['latest quantum chips 2026'],
    verifiedSourceCount: 0,
    duplicateSourcesFiltered: 0,
    unsafeSourcesRejected: 1,
    supportedClaimCount: 0,
    unverifiedUrlsInText: ['https://unverified.example.org/rumor'],
    retrievedEvidenceDomains: [],
    attachedUrlSources: [],
  };

  const notice =
    'Live web search executed, but no verifiable public sources were returned after URL safety filtering.';

  const r1 = applyDebateSseEvent(
    state,
    'grounding_status',
    {
      requested: true,
      used: false,
      unavailable: false,
      notice,
      researchReport,
    },
    { mode: 'normal' },
  );
  state = r1.nextState;

  assert.equal(state.groundingRequested, true);
  assert.equal(state.groundingUsed, false);
  assert.equal(state.groundingUnavailable, false);
  assert.equal(state.groundingNotice, notice);
  assert.equal(state.researchReport?.status, 'grounded_no_sources');
  assert.deepEqual(state.researchReport?.unverifiedUrlsInText, [
    'https://unverified.example.org/rumor',
  ]);

  const r2 = applyDebateSseEvent(
    state,
    'done',
    {
      fullText: 'Summary mentioning https://unverified.example.org/rumor',
      citations: [],
      groundingRequested: true,
      groundingUsed: false,
      groundingUnavailable: false,
      groundingNotice: notice,
      researchReport,
    },
    { mode: 'normal' },
  );
  state = r2.nextState;
  assert.equal(state.citations.length, 0);
  assert.equal(state.groundingNotice, notice);
  assert.equal(state.researchReport?.unsafeSourcesRejected, 1);
});

test('Objective 1', 'GroundedCitationsBar displays groundingNotice, research status, and surfaces unverifiedUrlsInText distinctly without turning them into confirmed citation links', () => {
  const html = renderToStaticMarkup(
    React.createElement(GroundedCitationsBar, {
      citations: [
        {
          title: 'Official Docs',
          uri: 'https://docs.example.com/release',
          domain: 'docs.example.com',
        },
      ],
      groundingRequested: true,
      groundingUsed: true,
      groundingNotice: 'Partial web verification applied; double check draft URLs.',
      researchReport: {
        status: 'partial',
        searchExecuted: true,
        searchQueries: ['release notes 2026'],
        verifiedSourceCount: 1,
        duplicateSourcesFiltered: 0,
        unsafeSourcesRejected: 0,
        supportedClaimCount: 2,
        unverifiedUrlsInText: ['https://hallucinated-blog.invalid/post'],
        retrievedEvidenceDomains: ['docs.example.com'],
        attachedUrlSources: [],
      },
    }),
  );

  assert.match(html, /docs\.example\.com/);
  assert.match(html, /Partial Web Grounding/);
  assert.match(html, /2 cited claims/);
  assert.match(html, /release notes 2026/);
  assert.match(html, /data-testid="grounding-notice-text"/);
  assert.match(html, /Partial web verification applied; double check draft URLs\./);
  assert.match(html, /data-testid="unverified-urls-warning"/);
  assert.match(html, /<code>https:\/\/hallucinated-blog\.invalid\/post<\/code>/);
  // Must NOT turn unverified URLs into confirmed <a href="..."> citation links
  assert.equal(html.includes('href="https://hallucinated-blog.invalid/post"'), false);
});

// ============================================================================
// OBJECTIVE 2 — ATTACHMENT VERIFICATION FEEDBACK
// ============================================================================

test('Objective 2', 'buildAttachmentWarningLines and GroundedCitationsBar report placeholders, uninspected images, truncation, omission, and warnings', () => {
  const attachmentReport: AttachmentContextReport = {
    totalAttachments: 3,
    validatedImagesCount: 1,
    placeholderImagesCount: 1,
    documentsCount: 1,
    urlsCount: 0,
    truncatedCount: 1,
    omittedCount: 1,
    imageUnderstandingUsed: false,
    warnings: ['PDF extraction truncated to fit prompt budget.'],
    items: [
      {
        name: 'spec.pdf',
        type: 'file',
        kind: 'pdf',
        pageCount: 14,
        originalChars: 20_000,
        includedChars: 8_000,
        omittedChars: 12_000,
        truncated: true,
        omittedCompletely: false,
        warnings: ['spec.pdf skipped low-signal appendix'],
      },
      {
        name: 'notes.txt',
        type: 'file',
        kind: 'text',
        originalChars: 5_000,
        includedChars: 0,
        omittedChars: 5_000,
        truncated: false,
        omittedCompletely: true,
      },
    ],
  };

  const lines = buildAttachmentWarningLines(attachmentReport);
  assert.ok(lines.some((l) => l.includes('text placeholder without raw pixels')));
  assert.ok(lines.some((l) => l.includes('fallback model did not support visual inspection')));
  assert.ok(lines.some((l) => l.includes('spec.pdf (40% included)')));
  assert.ok(lines.some((l) => l.includes('Omitted due to context budget limit: notes.txt')));
  assert.ok(lines.some((l) => l.includes('PDF extraction truncated to fit prompt budget.')));
  assert.ok(lines.some((l) => l.includes('spec.pdf skipped low-signal appendix')));

  const html = renderToStaticMarkup(
    React.createElement(GroundedCitationsBar, {
      attachmentReport,
    }),
  );
  assert.match(html, /data-testid="attachment-verification-warnings"/);
  assert.match(html, /Attachment Coverage Notice/);
  assert.match(html, /spec\.pdf \(40% included\)/);
  assert.match(html, /Omitted due to context budget limit: notes\.txt/);
});

test('Objective 2', 'trace and done SSE events carry attachmentReport through orchestrator into reducer state', async () => {
  const orchestrator = createTestOrchestrator(async (provider, req, callbacks) => {
    callbacks?.onDelta?.('Reviewed document.', 'Reviewed document.');
    return {
      text: 'Reviewed document.',
      citations: [],
      provider,
      model: req.model,
      requestedModel: req.model,
      actualModel: req.model,
    };
  });

  const { events, writer } = createEventCollector();
  const giantDocText = 'Quarter metrics summary line. '.repeat(2000);
  await orchestrator.runNormalMode(
    {
      prompt: 'Summarize this document',
      history: [],
      mode: 'normal',
      attachments: [
        {
          name: 'quarterly.txt',
          type: 'file',
          mimeType: 'text/plain',
          content: giantDocText,
        },
        {
          name: 'broken-image.png',
          type: 'file',
          isImage: false,
          mimeType: 'text/plain',
          content: '[Attached image: broken-image.png]',
        },
      ],
    },
    writer,
  );

  let state = createInitialDebateStreamState({ mode: 'normal', initialLabel: 'Normal' });
  for (const frame of events) {
    state = applyDebateSseEvent(state, frame.event, frame.data as Record<string, unknown>, {
      mode: 'normal',
    }).nextState;
  }

  assert.ok(state.attachmentReport, 'Expected attachmentReport in stream state');
  assert.equal(state.attachmentReport.truncatedCount, 1);
  assert.equal(state.attachmentReport.placeholderImagesCount, 1);
});

// ============================================================================
// OBJECTIVE 3 — EXPLICIT WEB SEARCH CONTROL (FRONTEND & BACKEND)
// ============================================================================

test('Objective 3', 'Explicit useWebSearch=false disables automatic search heuristics while useWebSearch=true enables search honestly and never fabricates sources when 0 retrieved', async () => {
  const seenRequests: Array<{ model: string; useWebSearch?: boolean }> = [];
  const orchestrator = createTestOrchestrator(async (provider, req, callbacks) => {
    seenRequests.push({ model: req.model, useWebSearch: req.useWebSearch });
    callbacks?.onDelta?.('Verified response.', 'Verified response.');
    return {
      text: 'Verified response with https://unverified-claim.example.net/article',
      citations: [],
      searchExecuted: true,
      searchQueries: ['test query'],
      provider,
      model: req.model,
      requestedModel: req.model,
      actualModel: req.model,
    };
  });

  // Case A: Explicit false overrides freshness keywords
  const offCollector = createEventCollector();
  await orchestrator.runNormalMode(
    {
      prompt: 'What happened in today news 2026 latest breaking update?',
      history: [],
      mode: 'normal',
      useWebSearch: false,
    },
    offCollector.writer,
  );
  assert.equal(seenRequests[0]?.useWebSearch, false);
  const offDone = offCollector.events.find((e) => e.event === 'done')?.data as Record<
    string,
    unknown
  >;
  assert.equal(offDone.groundingRequested, false);
  assert.equal(offDone.groundingUsed, false);

  // Case B: Explicit true on evergreen prompt triggers web search, and 0 citations => grounded_no_sources + honest notice
  seenRequests.length = 0;
  const onCollector = createEventCollector();
  await orchestrator.runNormalMode(
    {
      prompt: 'Explain binary search cleanly.',
      history: [],
      mode: 'normal',
      useWebSearch: true,
    },
    onCollector.writer,
  );
  assert.equal(seenRequests[0]?.useWebSearch, true);
  const statusEv = onCollector.events.find((e) => e.event === 'grounding_status')
    ?.data as Record<string, unknown>;
  const onDone = onCollector.events.find((e) => e.event === 'done')?.data as Record<
    string,
    unknown
  >;
  assert.ok(statusEv, 'Expected grounding_status SSE event');
  assert.equal(statusEv.used, false);
  assert.equal(onDone.groundingRequested, true);
  assert.equal(onDone.groundingUsed, false);
  assert.equal(
    (onDone.researchReport as ResearchGroundingReport).status,
    'grounded_no_sources',
  );
  assert.ok(typeof onDone.groundingNotice === 'string' && onDone.groundingNotice.length > 0);
  assert.deepEqual((onDone.researchReport as ResearchGroundingReport).unverifiedUrlsInText, [
    'https://unverified-claim.example.net/article',
  ]);
});

test('Objective 3', 'Fast Mode with explicit useWebSearch=true reports search unavailable without falsely claiming verification', async () => {
  const orchestrator = createTestOrchestrator(async (provider, req, callbacks) => {
    callbacks?.onDelta?.('Fast direct answer.', 'Fast direct answer.');
    return {
      text: 'Fast direct answer.',
      citations: [],
      provider,
      model: req.model,
      requestedModel: req.model,
      actualModel: req.model,
    };
  });

  const { events, writer } = createEventCollector();
  await orchestrator.runNormalMode(
    {
      prompt: 'Latest tech headlines',
      history: [],
      mode: 'fast',
      useWebSearch: true,
    },
    writer,
  );

  const statusEv = events.find((e) => e.event === 'grounding_status')?.data as Record<
    string,
    unknown
  >;
  const doneEv = events.find((e) => e.event === 'done')?.data as Record<string, unknown>;
  assert.ok(statusEv);
  assert.equal(statusEv.unavailable, true);
  assert.equal(doneEv.groundingUsed, false);
  assert.equal((doneEv.researchReport as ResearchGroundingReport).status, 'unavailable');
  assert.match(String(doneEv.groundingNotice || ''), /Fast Mode/i);
});

test('Objective 3', 'CommandDock renders explicit Web search control for chat mode and hides it for image studio mode', () => {
  const baseProps = {
    input: 'hello',
    onInputChange: () => {},
    mode: 'normal' as const,
    onModeChange: () => {},
    outputType: 'chat' as const,
    onOutputTypeChange: () => {},
    imageStyle: 'photorealistic' as const,
    onImageStyleChange: () => {},
    imageAspectRatio: '16:9' as const,
    onImageAspectRatioChange: () => {},
    videoMotion: 'cinematic-pan' as const,
    onVideoMotionChange: () => {},
    videoAspectRatio: '16:9' as const,
    onVideoAspectRatioChange: () => {},
    autoEnhancePrompt: true,
    onToggleAutoEnhancePrompt: () => {},
    activeRoleName: 'General Expert',
    enabledSkillsCount: 0,
    attachments: [],
    onRemoveAttachment: () => {},
    onOpenDrawer: () => {},
    isGenerating: false,
    onSend: () => {},
    onStop: () => {},
    autoVoiceMode: 'off' as const,
    onChangeAutoVoiceMode: () => {},
    webSearchMode: 'on' as const,
    onChangeWebSearchMode: () => {},
    isSpeaking: false,
    onStopSpeaking: () => {},
    onOpenLiveVoiceOrb: () => {},
  };

  const chatHtml = renderToStaticMarkup(React.createElement(CommandDock, baseProps));
  assert.match(chatHtml, /data-testid="web-search-toggle"/);
  assert.match(chatHtml, /Web: On/);

  const imageHtml = renderToStaticMarkup(
    React.createElement(CommandDock, {
      ...baseProps,
      outputType: 'image',
    }),
  );
  assert.equal(imageHtml.includes('data-testid="web-search-toggle"'), false);
});

// ============================================================================
// OBJECTIVE 4 — LIGHTWEIGHT FAST MODE
// ============================================================================

test('Objective 4', 'Fast Mode builds a lean instruction excluding Mentor manifesto, few-shot examples, goal/clarify cards, and normal evolution summary while preserving Normal Mode', () => {
  const sharedPayload: Omit<ChatRequestPayload, 'mode'> = {
    prompt: 'Give me 3 deployment steps for Node.js.',
    history: [],
    roleName: 'General Expert',
    roleRules: '',
    personalIntelligence: {
      interests: 'Distributed systems',
      preferredTone: 'Direct',
      memories: [
        '[EVOLVE_V1]{"v":1,"days":["2026-12-01"],"turns":12,"sharp":4,"missed":0,"edge":3,"warmth":3,"casual":3,"pull":4,"topics":{},"style":{"conciseness":2,"technical":3,"humor":0,"directness":2,"depth":1},"wins":[],"misses":[],"trainedRules":["Be crisp"],"lastDay":"2026-12-01"}',
        'Prefers concise terminal commands.',
      ],
    },
  };

  const fastRes = buildAdaptiveSystemInstruction({ ...sharedPayload, mode: 'fast' });
  const normalRes = buildAdaptiveSystemInstruction({ ...sharedPayload, mode: 'normal' });
  const fastInst = fastRes.systemInstruction;
  const normalInst = normalRes.systemInstruction;

  // Fast Mode exclusions
  assert.equal(fastInst.includes('voice_calibration_examples'), false);
  assert.equal(fastInst.includes('ULTRON HUMAN-MENTOR INTERACTION CONSTITUTION'), false);
  assert.equal(fastInst.includes(':::goal-card'), false);
  assert.equal(fastInst.includes(':::clarify-card'), false);
  assert.equal(fastInst.includes('DAILY SELF-EVOLUTION & STYLE CALIBRATION'), false);

  // Fast Mode essentials & substantial shrinkage
  assert.ok(fastInst.includes('Fast Mode'));
  assert.ok(fastInst.includes('FINAL FORMAT CHECK FOR THIS TURN'));
  assert.ok(
    fastInst.length < normalInst.length * 0.45,
    `Expected Fast instruction (${fastInst.length} chars) to be less than 45% of Normal instruction (${normalInst.length} chars)`,
  );

  // Normal Mode remains rich and preserves all Mentor/Evolution capabilities
  assert.ok(normalInst.includes('voice_calibration_examples'));
  assert.ok(normalInst.includes(':::goal-card'));
  assert.ok(normalInst.includes(':::clarify-card'));
  assert.ok(normalInst.includes('DAILY SELF-EVOLUTION & STYLE CALIBRATION'));
});

test('Objective 4', 'Fast Mode routing stays within approved V1 fast models', async () => {
  const routedCalls: Array<{ provider: ProviderId; model: string }> = [];
  const orchestrator = createTestOrchestrator(async (provider, req, callbacks) => {
    routedCalls.push({ provider, model: req.model });
    callbacks?.onDelta?.('Fast reply.', 'Fast reply.');
    return {
      text: 'Fast reply.',
      citations: [],
      provider,
      model: req.model,
      requestedModel: req.model,
      actualModel: req.model,
    };
  });

  const { writer } = createEventCollector();
  await orchestrator.runNormalMode(
    {
      prompt: 'What is HTTP 204?',
      history: [],
      mode: 'fast',
    },
    writer,
  );

  assert.equal(routedCalls.length, 1);
  assert.ok(isApprovedV1ChatModel(routedCalls[0]!.provider, routedCalls[0]!.model));
  assert.equal(routedCalls[0]!.model, 'openai/gpt-oss-20b');
});

// ============================================================================
// OBJECTIVE 5 — DEBATE ROUND 2 VISION CONTINUITY
// ============================================================================

test('Objective 5', 'Strong Debate passes real validated image pixels to both r1-verifier and r2-verifier', async () => {
  const pngDataUrl = createValidPngDataUrl(6, 6);
  const recordedCalls: Array<{
    model: string;
    attachmentImagesCount: number;
    isR2Verifier: boolean;
  }> = [];

  const orchestrator = createTestOrchestrator(async (provider, req, callbacks) => {
    const imgAttachments = (req.attachments || []).filter(
      (a) =>
        a.isImage &&
        typeof a.content === 'string' &&
        a.content.startsWith('data:image/png;base64,'),
    );
    const isR2Verifier =
      req.systemInstruction.includes('FACT & CODE VERIFIER (ROUND 2 VERIFICATION)');
    recordedCalls.push({
      model: req.model,
      attachmentImagesCount: imgAttachments.length,
      isR2Verifier,
    });
    const txt = `Turn text from ${req.model} (images=${imgAttachments.length})`;
    callbacks?.onDelta?.(txt, txt);
    return {
      text: txt,
      citations: [],
      provider,
      model: req.model,
      requestedModel: req.model,
      actualModel: req.model,
    };
  });

  const { events, writer } = createEventCollector();
  await orchestrator.runStrongDebateMode(
    {
      prompt:
        'Inspect this architecture diagram carefully and debate the trade-offs, scalability risks, and failure modes across components.',
      history: [],
      mode: 'debate',
      attachments: [
        {
          name: 'architecture.png',
          type: 'file',
          isImage: true,
          mimeType: 'image/png',
          content: pngDataUrl,
        },
      ],
    },
    writer,
  );

  const geminiVisionCalls = recordedCalls.filter((c) => c.attachmentImagesCount === 1);
  assert.ok(
    geminiVisionCalls.length >= 2,
    `Expected at least 2 vision-capable verifier calls (R1 + R2), got ${geminiVisionCalls.length}`,
  );
  assert.ok(
    geminiVisionCalls.some((c) => c.isR2Verifier),
    'Expected Round 2 Fact & Code Verifier to receive validated image attachment pixels',
  );
  const doneEv = events.find((e) => e.event === 'done')?.data as Record<string, unknown>;
  assert.ok(doneEv && typeof doneEv.fullText === 'string' && doneEv.fullText.length > 0);
  const attReport = doneEv.attachmentReport as AttachmentContextReport;
  assert.equal(attReport.validatedImagesCount, 1);
  assert.equal(attReport.placeholderImagesCount, 0);
  assert.equal(attReport.imageUnderstandingUsed, true);
});

// ============================================================================
// OBJECTIVE 6 — ELIMINATE DUPLICATE CONTEXT CONSTRUCTION
// ============================================================================

test('Objective 6', 'runStrongDebateMode invokes buildAdaptiveContext once with includeFormatCheck=false and only Judge receives FINAL FORMAT CHECK', async () => {
  let contextBuildCount = 0;
  let capturedIncludeFormatCheck: boolean | undefined;
  const specialistSystemInstructions: string[] = [];
  let judgeSystemInstruction = '';

  const orchestrator = createTestOrchestrator(
    async (provider, req, callbacks) => {
      const isJudge = !req.systemInstruction.includes('COUNCIL TURN BREVITY');
      if (isJudge) {
        judgeSystemInstruction = req.systemInstruction;
      } else {
        specialistSystemInstructions.push(req.systemInstruction);
      }
      const text = isJudge ? 'Final verdict synthesis.' : 'Specialist point.';
      callbacks?.onDelta?.(text, text);
      return {
        text,
        citations: [],
        provider,
        model: req.model,
        requestedModel: req.model,
        actualModel: req.model,
      };
    },
    {
      buildAdaptiveContext: (payload, opts) => {
        contextBuildCount += 1;
        capturedIncludeFormatCheck = opts?.includeFormatCheck;
        return buildAdaptiveSystemInstruction(payload as ChatRequestPayload, opts);
      },
    },
  );

  const { writer } = createEventCollector();
  await orchestrator.runStrongDebateMode(
    {
      prompt: 'Should we use PostgreSQL or SQLite for a single-node appliance?',
      history: [],
      mode: 'debate',
      useWebSearch: false,
    },
    writer,
  );

  assert.equal(contextBuildCount, 1, 'Expected exactly 1 buildAdaptiveContext call in Debate');
  assert.equal(capturedIncludeFormatCheck, false);
  assert.ok(specialistSystemInstructions.length >= 3);
  for (const inst of specialistSystemInstructions) {
    assert.equal(
      inst.includes('FINAL FORMAT CHECK FOR THIS TURN'),
      false,
      'Specialist instruction should not receive FINAL FORMAT CHECK',
    );
  }
  assert.ok(
    judgeSystemInstruction.includes('FINAL FORMAT CHECK FOR THIS TURN'),
    'Judge instruction must receive explicit FINAL FORMAT CHECK directive',
  );
  assert.ok(
    judgeSystemInstruction.includes(buildFinalFormatCheckDirective(false).trim().slice(0, 30)),
  );
});

test('Objective 6', 'runNormalMode grounded fallback reuses single buildAdaptiveContext and strips web grounding section cleanly', async () => {
  let contextBuildCount = 0;
  let attemptCount = 0;
  let fallbackInstruction = '';

  const orchestrator = createTestOrchestrator(
    async (provider, req, callbacks) => {
      attemptCount += 1;
      if (req.useWebSearch) {
        throw new Error('Synthetic search outage');
      }
      fallbackInstruction = req.systemInstruction;
      callbacks?.onDelta?.('Fallback answer.', 'Fallback answer.');
      return {
        text: 'Fallback answer.',
        citations: [],
        provider,
        model: req.model,
        requestedModel: req.model,
        actualModel: req.model,
      };
    },
    {
      buildAdaptiveContext: (payload, opts) => {
        contextBuildCount += 1;
        return buildAdaptiveSystemInstruction(payload as ChatRequestPayload, opts);
      },
    },
  );

  const { writer } = createEventCollector();
  await orchestrator.runNormalMode(
    {
      prompt: 'What are the latest Rust 2026 release highlights?',
      history: [],
      mode: 'normal',
    },
    writer,
  );

  assert.equal(
    contextBuildCount,
    1,
    'Expected buildAdaptiveContext to be called once even after fallback',
  );
  assert.ok(attemptCount >= 2);
  assert.equal(fallbackInstruction.includes('Use live Google Search results'), false);
  assert.ok(fallbackInstruction.includes('LIVE WEB GROUNDING UNAVAILABLE'));

  // Direct unit check on helper
  const groundedRes = buildAdaptiveSystemInstruction(
    {
      prompt: 'latest news',
      history: [],
      mode: 'normal',
    },
    {
      enableWebGrounding: true,
      includeFormatCheck: false,
    },
  );
  const stripped = stripWebGroundingSection(groundedRes.systemInstruction);
  assert.equal(stripped.includes('LIVE WEB GROUNDING & RESEARCH QUALITY PROTOCOL'), false);
});

// ============================================================================
// OBJECTIVE 7 — PREVENT UNNECESSARY DEBATE MEMORY EVOLUTION
// ============================================================================

test('Objective 7', 'shouldTriggerMemoryReflection skips Debate memory reflection unless visibleMemoryCount exceeds 30 threshold', () => {
  const baseProfile = createDefaultEvolutionProfile();

  // Debate mode with <= 30 visible memories must NOT trigger /api/evolve-memory even on turn 5/10/15
  for (const turns of [1, 5, 10, 15, 20]) {
    for (const visibleCount of [0, 10, 30]) {
      assert.equal(
        shouldTriggerMemoryReflection({ ...baseProfile, turns }, 'debate', visibleCount),
        false,
        `Expected false for debate turns=${turns}, visible=${visibleCount}`,
      );
    }
  }

  // Debate mode SHOULD consolidate when visible memories exceed threshold (> 30)
  assert.equal(
    shouldTriggerMemoryReflection({ ...baseProfile, turns: 1 }, 'debate', 31),
    true,
  );

  // Normal and Fast modes preserve 5-turn reflection cadence
  assert.equal(
    shouldTriggerMemoryReflection({ ...baseProfile, turns: 5 }, 'normal', 10),
    true,
  );
  assert.equal(
    shouldTriggerMemoryReflection({ ...baseProfile, turns: 4 }, 'normal', 10),
    false,
  );
  assert.equal(
    shouldTriggerMemoryReflection({ ...baseProfile, turns: 5 }, 'fast', 10),
    true,
  );
});

// ============================================================================
// PHASE 8.1 — VERIFICATION REGRESSION COVERAGE
// ============================================================================

test('Phase 8.1', 'Normal mode SSE reset clears stale citations and transient grounding state while Debate reset preserves verifier citations', () => {
  let normalState = createInitialDebateStreamState({ mode: 'normal', initialLabel: 'Normal' });
  normalState = applyDebateSseEvent(
    normalState,
    'citations',
    {
      citations: [
        {
          title: 'Failed Attempt Source',
          uri: 'https://stale-attempt.example.org/item',
          domain: 'stale-attempt.example.org',
        },
      ],
    },
    { mode: 'normal' },
  ).nextState;
  normalState = applyDebateSseEvent(
    normalState,
    'delta',
    { text: 'Partial draft from failed attempt' },
    { mode: 'normal' },
  ).nextState;
  assert.equal(normalState.citations.length, 1);

  normalState = applyDebateSseEvent(normalState, 'reset', {}, { mode: 'normal' }).nextState;
  assert.equal(normalState.accumulatedText, '');
  assert.equal(normalState.citations.length, 0);
  assert.equal(normalState.groundingUsed, undefined);
  assert.equal(normalState.researchReport, undefined);

  let debateState = createInitialDebateStreamState({
    mode: 'debate',
    initialLabel: 'Council Live Chat · 2 Rounds',
  });
  debateState = applyDebateSseEvent(
    debateState,
    'citations',
    {
      citations: [
        {
          title: 'Verifier Source',
          uri: 'https://verifier.example.org/spec',
          domain: 'verifier.example.org',
        },
      ],
    },
    { mode: 'debate' },
  ).nextState;
  debateState = applyDebateSseEvent(debateState, 'reset', {}, { mode: 'debate' }).nextState;
  assert.equal(debateState.accumulatedText, '');
  assert.equal(debateState.citations.length, 1);
});

test('Phase 8.1', 'Strong Debate preserves Judge citations in thinkingSteps and reports partial grounding when Verifier searches and Judge falls back to ungrounded model', async () => {
  // Case 1: Judge-only citations appear on Judge thinkingStep in trace & done
  const orchJudgeCite = createTestOrchestrator(async (provider, req, callbacks) => {
    const isJudge = !req.systemInstruction.includes('COUNCIL TURN BREVITY');
    callbacks?.onDelta?.('Synthesized answer.', 'Synthesized answer.');
    return {
      provider,
      model: req.model,
      requestedModel: req.model,
      actualModel: req.model,
      text: isJudge ? 'Verdict from https://judge-cite.example.org/paper' : 'Specialist note.',
      citations: isJudge
        ? [
            {
              title: 'Judge Paper',
              uri: 'https://judge-cite.example.org/paper',
              domain: 'judge-cite.example.org',
            },
          ]
        : [],
      searchExecuted: isJudge,
      searchQueries: isJudge ? ['judge query'] : [],
    };
  });

  const judgeCollector = createEventCollector();
  await orchJudgeCite.runStrongDebateMode(
    {
      prompt: 'What are the latest 2026 consensus findings on memory models?',
      history: [],
      mode: 'debate',
      useWebSearch: true,
    },
    judgeCollector.writer,
  );
  const doneJudge = judgeCollector.events.find((e) => e.event === 'done')?.data as Record<
    string,
    unknown
  >;
  const judgeSteps = (doneJudge.thinkingSteps as Array<Record<string, unknown>>) || [];
  const judgeStep = judgeSteps.find((s) => s.id === 'judge');
  assert.ok(judgeStep && Array.isArray(judgeStep.citations) && judgeStep.citations.length === 1);

  // Case 2: Verifier uses Gemini search while Judge falls back to ungrounded Groq -> status='partial'
  const orchPartial = createTestOrchestrator(async (provider, req, callbacks) => {
    const isJudge = !req.systemInstruction.includes('COUNCIL TURN BREVITY');
    if (provider === 'gemini' && isJudge) {
      throw new Error('Synthetic Gemini judge outage');
    }
    const text = isJudge ? 'Fallback judge synthesis.' : 'Verifier checked external docs.';
    callbacks?.onDelta?.(text, text);
    return {
      provider,
      model: req.model,
      requestedModel: req.model,
      actualModel: req.model,
      text,
      citations:
        provider === 'gemini' && req.useWebSearch
          ? [
              {
                title: 'Official Release Notes',
                uri: 'https://releases.example.org/v2',
                domain: 'releases.example.org',
              },
            ]
          : [],
      searchExecuted: provider === 'gemini' && Boolean(req.useWebSearch),
      searchQueries: provider === 'gemini' && req.useWebSearch ? ['official release notes v2'] : [],
    };
  });

  const partialCollector = createEventCollector();
  await orchPartial.runStrongDebateMode(
    {
      prompt: 'Evaluate latest v2 release risks and architecture choices.',
      history: [],
      mode: 'debate',
      useWebSearch: true,
    },
    partialCollector.writer,
  );
  const donePartial = partialCollector.events.find((e) => e.event === 'done')?.data as Record<
    string,
    unknown
  >;
  const reportPartial = donePartial.researchReport as ResearchGroundingReport;
  assert.equal(reportPartial.status, 'partial');
  assert.equal(donePartial.judgeGroundingUnavailable, true);
  assert.equal(donePartial.groundingUsed, true);
  assert.match(String(donePartial.groundingNotice || ''), /Final Judge fell back/i);
});

test('Phase 8.1', 'Web Search Auto heuristic, Web Search Off across fallback, and grounded stripping retain full surrounding prompt instructions', async () => {
  const fullPayload: ChatRequestPayload = {
    prompt: 'What changed in TypeScript 2026 today?',
    history: [{ sender: 'user', content: 'Context turn' }],
    mode: 'normal',
    roleName: 'Staff Compiler Engineer',
    roleRules: 'Check soundness and incremental build latency.',
    skills: [{ name: 'PerfAudit', content: 'Measure allocations.' }],
    attachments: [{ name: 'bench.txt', type: 'file', content: 'tsc latency 420ms' }],
    personalIntelligence: {
      interests: 'Compilers',
      preferredTone: 'Direct',
      memories: ['Prefers reproducible benchmarks.'],
    },
  };
  const builtGrounded = buildAdaptiveSystemInstruction(fullPayload, {
    enableWebGrounding: true,
    allowTables: false,
    includeFormatCheck: true,
  });
  const stripped = stripWebGroundingSection(builtGrounded.systemInstruction);
  assert.equal(stripped.includes('LIVE WEB GROUNDING & RESEARCH QUALITY PROTOCOL'), false);
  assert.ok(stripped.includes('PERSONAL INTELLIGENCE PROFILE:'));
  assert.ok(stripped.includes('CUSTOM ROLE DOMAIN SPECIALIZATION (Staff Compiler Engineer):'));
  assert.ok(stripped.includes('SECURITY BOUNDARY FOR IMPORTED EXTERNAL SKILLS:'));
  assert.ok(stripped.includes('SECURITY BOUNDARY FOR EXTERNAL WEBPAGES & UPLOADED FILES:'));
  assert.ok(stripped.includes('TURN EXECUTION CHECKLIST'));
  assert.ok(stripped.includes('FINAL FORMAT CHECK FOR THIS TURN'));

  const seenCalls: Array<{ model: string; useWebSearch: boolean }> = [];
  const orchestrator = createTestOrchestrator(async (provider, req, callbacks) => {
    seenCalls.push({ model: req.model, useWebSearch: Boolean(req.useWebSearch) });
    if (req.prompt.includes('FORCE_PRIMARY_FAIL') && req.model === 'gemini-3.1-flash-lite') {
      throw new Error('Synthetic primary outage');
    }
    callbacks?.onDelta?.('Done.', 'Done.');
    return {
      provider,
      model: req.model,
      requestedModel: req.model,
      actualModel: req.model,
      text: 'Done.',
      citations: req.useWebSearch
        ? [
            {
              title: 'TypeScript Notes',
              uri: 'https://typescriptlang.org/docs',
              domain: 'typescriptlang.org',
            },
          ]
        : [],
      searchExecuted: Boolean(req.useWebSearch),
    };
  });

  // Auto mode enables grounding on fresh prompt
  const autoCollector = createEventCollector();
  await orchestrator.runNormalMode(
    {
      prompt: 'What is the latest breaking update today in 2026?',
      history: [],
      mode: 'normal',
    },
    autoCollector.writer,
  );
  assert.equal(seenCalls[0]?.useWebSearch, true);
  assert.equal(
    (autoCollector.events.find((e) => e.event === 'done')?.data as Record<string, unknown>)
      .groundingUsed,
    true,
  );

  // Off mode blocks web search on both primary attempt AND fallback attempt
  seenCalls.length = 0;
  const offCollector = createEventCollector();
  await orchestrator.runNormalMode(
    {
      prompt: 'Latest breaking update today 2026 FORCE_PRIMARY_FAIL',
      history: [],
      mode: 'normal',
      useWebSearch: false,
    },
    offCollector.writer,
  );
  assert.ok(seenCalls.length >= 2);
  assert.ok(seenCalls.every((c) => c.useWebSearch === false));
});

test('Phase 8.1', 'HTTP /api/attachments/extract and /api/chat return readable errors for corrupted PDF and expired attachmentId', async () => {
  const orchestrator = createTestOrchestrator(async (provider, req, callbacks) => {
    callbacks?.onDelta?.('ok', 'ok');
    return {
      provider,
      model: req.model,
      requestedModel: req.model,
      actualModel: req.model,
      text: 'ok',
      citations: [],
    };
  });
  const projectId = getConfiguredFirebaseProjectId() || 'test-firebase-project';
  const nowSec = Math.floor(Date.now() / 1000);
  const app = createApiApp({
    callerVerificationOptions: {
      expectedProjectId: projectId,
      verifier: async (token: string) => {
        if (token === 'valid.alice.token') {
          return {
            aud: projectId,
            iss: `https://securetoken.google.com/${projectId}`,
            sub: 'user_alice_p8',
            uid: 'user_alice_p8',
            iat: nowSec - 10,
            exp: nowSec + 3600,
          } as DecodedIdToken;
        }
        throw new Error('Invalid token');
      },
    },
    runNormalMode: (p, w, ok, sig) => orchestrator.runNormalMode(p, w, ok, sig),
    runStrongDebateMode: (p, w, ok, sig) => orchestrator.runStrongDebateMode(p, w, ok, sig),
  });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const guestExtractRes = await fetch(`${baseUrl}/api/attachments/extract`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'corrupted.pdf',
        type: 'file',
        encoding: 'base64',
        mimeType: 'application/pdf',
        data: Buffer.from('not-a-valid-pdf-stream').toString('base64'),
      }),
    });
    assert.equal(guestExtractRes.status, 401);

    const badPdfRes = await fetch(`${baseUrl}/api/attachments/extract`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer valid.alice.token',
      },
      body: JSON.stringify({
        name: 'corrupted.pdf',
        type: 'file',
        encoding: 'base64',
        mimeType: 'application/pdf',
        data: Buffer.from('not-a-valid-pdf-stream').toString('base64'),
      }),
    });
    assert.equal(badPdfRes.status, 400);
    const badPdfPayload = (await badPdfRes.json()) as { error?: string; code?: string };
    assert.equal(badPdfPayload.code, 'corrupted_file');
    assert.ok(typeof badPdfPayload.error === 'string' && badPdfPayload.error.length > 0);

    const emptyPdfRes = await fetch(`${baseUrl}/api/attachments/extract`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer valid.alice.token',
      },
      body: JSON.stringify({
        name: 'scanned-only.pdf',
        type: 'file',
        encoding: 'base64',
        mimeType: 'application/pdf',
        data: Buffer.from('%PDF-1.4\n1 0 obj <<>> endobj\n%%EOF').toString('base64'),
      }),
    });
    assert.equal(emptyPdfRes.status, 422);
    const emptyPdfPayload = (await emptyPdfRes.json()) as { error?: string };
    assert.ok(typeof emptyPdfPayload.error === 'string' && emptyPdfPayload.error.length > 0);

    const expiredRes = await fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer valid.alice.token',
      },
      body: JSON.stringify({
        prompt: 'Analyze attached document',
        history: [],
        mode: 'normal',
        attachments: [
          {
            name: 'expired-doc.pdf',
            type: 'file',
            attachmentId: 'att_expired_nonexistent_8_1',
            content: '',
          },
        ],
      }),
    });
    assert.equal(expiredRes.status, 404);
    const expiredPayload = (await expiredRes.json()) as { error?: string; code?: string };
    assert.equal(expiredPayload.code, 'invalid_attachment');
    assert.match(String(expiredPayload.error || ''), /expired/i);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

// ============================================================================
// RUNNER
// ============================================================================

async function run() {
  let passed = 0;
  let failed = 0;

  for (const tc of tests) {
    try {
      await tc.fn();
      console.log(`  PASS  [${tc.suite}] ${tc.name}`);
      passed += 1;
    } catch (err) {
      console.error(`  FAIL  [${tc.suite}] ${tc.name}`);
      console.error(err);
      failed += 1;
    }
  }

  console.log(`\nPhase 8 regression summary: ${passed} passed, ${failed} failed.`);
  if (failed > 0) {
    process.exitCode = 1;
  }
}

await run();
