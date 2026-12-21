import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { DecodedIdToken } from 'firebase-admin/auth';
import { createApiApp } from '../server.ts';
import { buildAdaptiveSystemInstruction } from '../server/aiEngine.ts';
import { getConfiguredFirebaseProjectId } from '../server/ledger.ts';
import {
  auditGroundedResponseUrls,
  extractGroundingDetailsFromGeminiMetadata,
  extractSafeCitationsFromUrlListWithStats,
  type GroundedCitation,
  mergeUniqueCitations,
  type ResearchGroundingReport,
  validateAndCanonicalizeCitationUrl,
} from '../server/contextBudget.ts';
import { GeminiAdapter } from '../server/providers/adapters.ts';
import { IntelligenceOrchestrator, type SSEWriter } from '../server/providers/orchestrator.ts';
import { ModelRouter } from '../server/providers/router.ts';
import type {
  LLMProviderAdapter,
  ProviderId,
  ProviderStreamCallbacks,
  ProviderStreamResult,
  UnifiedChatRequest,
} from '../server/providers/types.ts';
import { stripHtmlToCleanText, UrlFetchError } from '../server/urlSafety.ts';

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => Promise<void> | void) {
  try {
    await fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  FAIL  ${name}`);
    console.error('       ', err instanceof Error ? err.stack || err.message : err);
  }
}

interface CapturedEvent {
  event: string;
  data: Record<string, unknown>;
}

function createMemoryWriter(): { writer: SSEWriter; events: CapturedEvent[]; close: () => void } {
  const events: CapturedEvent[] = [];
  let closed = false;
  return {
    events,
    close: () => {
      closed = true;
    },
    writer: {
      send: (event, data) => {
        events.push({ event, data: (data ?? {}) as Record<string, unknown> });
      },
      isClosed: () => closed,
    },
  };
}

function makeFakeAdapter(
  id: ProviderId,
  opts: {
    configured?: boolean;
    defaultModel?: string;
    supportsWebSearch?: boolean;
    onStream?: (
      req: UnifiedChatRequest,
      callbacks?: ProviderStreamCallbacks,
    ) => Promise<Partial<ProviderStreamResult> & { text: string; citations: GroundedCitation[] }>;
  } = {},
): LLMProviderAdapter {
  const supports = opts.supportsWebSearch ?? id === 'gemini';
  const defaultModel =
    opts.defaultModel ??
    (id === 'gemini'
      ? 'gemini-4-hydrogen'
      : id === 'groq'
        ? 'openai/gpt-oss-20b'
        : `${id}-default`);
  return {
    id,
    displayName: id === 'gemini' ? 'Google Gemini' : id === 'groq' ? 'Groq' : id,
    defaultModel,
    supportsWebSearch: supports,
    supportsWebGrounding: supports,
    supportsImageAttachments: id === 'gemini',
    isConfigured: () => opts.configured ?? false,
    streamChat: async (req, callbacks) => {
      const model = req.model || defaultModel;
      const out = opts.onStream
        ? await opts.onStream(req, callbacks)
        : { text: `[${id}:${model}] reply`, citations: [] };
      return {
        provider: id,
        model,
        requestedModel: model,
        actualModel: model,
        latencyMs: 5,
        ...out,
      };
    },
  };
}

function buildV1Adapters(
  overrides: Partial<Record<ProviderId, LLMProviderAdapter>> = {},
): Record<ProviderId, LLMProviderAdapter> {
  return {
    gemini: makeFakeAdapter('gemini', { configured: true, defaultModel: 'gemini-4-hydrogen', supportsWebSearch: true }),
    groq: makeFakeAdapter('groq', { configured: true, defaultModel: 'openai/gpt-oss-20b', supportsWebSearch: false }),
    openai: makeFakeAdapter('openai', { configured: false }),
    anthropic: makeFakeAdapter('anthropic', { configured: false }),
    deepseek: makeFakeAdapter('deepseek', { configured: false }),
    grok: makeFakeAdapter('grok', { configured: false }),
    perplexity: makeFakeAdapter('perplexity', { configured: false }),
    openrouter: makeFakeAdapter('openrouter', { configured: false }),
    ...overrides,
  };
}

async function startTestServer(safeFetchImpl: NonNullable<Parameters<typeof createApiApp>[0]>['safeFetchText']) {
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
            sub: 'user_alice_p3',
            uid: 'user_alice_p3',
            iat: nowSec - 10,
            exp: nowSec + 3600,
          } as DecodedIdToken;
        }
        throw new Error('Invalid token');
      },
    },
    safeFetchText: safeFetchImpl,
  });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve()))),
  };
}

async function main() {
  console.log('\n=== ULTRON V1 — Phase 3 Research & Web Grounding Regression Suite ===\n');

  // 1. Citation URL safety validation & canonical deduplication
  await test('1. Citation URL safety rejects private/internal/unsafe URLs and canonicalizes tracking duplicates', () => {
    const unsafeUrls = [
      'javascript:alert(1)',
      'file:///etc/passwd',
      'data:text/html,<h1>hi</h1>',
      'http://localhost/admin',
      'http://sub.localhost:443/x',
      'http://127.0.0.1/secret',
      'http://169.254.169.254/latest/meta-data/',
      'http://10.0.0.5/internal',
      'http://[::1]/secret',
      'https://service.internal/docs',
      'https://printer.local/status',
      'https://user:pass@example.com/page',
      'https://example.com:8080/nonstandard',
    ];
    for (const u of unsafeUrls) {
      assert.equal(validateAndCanonicalizeCitationUrl(u), null, `Must reject unsafe URL: ${u}`);
    }

    const v1 = validateAndCanonicalizeCitationUrl(
      'https://www.NodeJS.org:443/en/blog/release/v22.14.0/?utm_source=x&ref_src=tw&b=2&a=1#notes',
    );
    const v2 = validateAndCanonicalizeCitationUrl(
      'https://nodejs.org/en/blog/release/v22.14.0?a=1&b=2&fbclid=abc123',
    );
    assert.ok(v1 && v2);
    assert.equal(v1.canonicalUri, v2.canonicalUri);
    assert.equal(v1.domain, 'nodejs.org');

    const urlListStats = extractSafeCitationsFromUrlListWithStats([
      { url: 'https://www.example.org/docs/?utm_medium=social#top', title: 'Example Docs' },
      { url: 'https://example.org/docs', title: 'Duplicate Example Docs' },
      { url: 'http://127.0.0.1/private', title: 'Loopback' },
      { url: 'javascript:void(0)', title: 'XSS' },
    ]);
    assert.equal(urlListStats.citations.length, 1);
    assert.equal(urlListStats.duplicateCount, 1);
    assert.equal(urlListStats.unsafeCount, 2);
  });

  // 2. GeminiAdapter groundingMetadata claim-to-source extraction & searchExecuted accuracy
  await test('2. GeminiAdapter extracts webSearchQueries, claim-backed citations, stats, and searchExecuted=false truthfully', async () => {
    const metadataExtraction = extractGroundingDetailsFromGeminiMetadata({
      webSearchQueries: ['Node.js latest LTS version', 'Node.js 22 release notes'],
      groundingChunks: [
        { web: { uri: 'https://blog.example.com/overview?utm_source=search', title: 'Overview Blog' } },
        { web: { uri: 'https://nodejs.org/en/about/previous-releases', title: 'Node.js Releases' } },
        { web: { uri: 'https://www.nodejs.org/en/about/previous-releases/#lts', title: 'Node.js Releases Dup' } },
        { web: { uri: 'http://169.254.169.254/latest/meta-data', title: 'AWS Metadata' } },
      ],
      groundingSupports: [
        {
          segment: { text: 'Node.js 22 entered Active LTS in October 2024.' },
          groundingChunkIndices: [1, 2],
          confidenceScores: [0.96, 0.91],
        },
        {
          segment: { text: 'Node.js 22 receives maintenance updates through April 2027.' },
          groundingChunkIndices: [1],
          confidenceScores: [0.94],
        },
        {
          segment: { text: 'Claim referencing only blocked metadata IP should not map to unsafe citation.' },
          groundingChunkIndices: [3],
          confidenceScores: [0.5],
        },
      ],
    });

    assert.equal(metadataExtraction.searchExecuted, true);
    assert.deepEqual(metadataExtraction.searchQueries, [
      'Node.js latest LTS version',
      'Node.js 22 release notes',
    ]);
    assert.equal(metadataExtraction.citations.length, 2);
    assert.equal(metadataExtraction.duplicateCount, 1);
    assert.equal(metadataExtraction.unsafeCount, 1);
    assert.equal(metadataExtraction.claimSupports.length, 2);
    // nodejs.org has 2 supported claims -> must rank before blog.example.com (0 supported claims)
    const ranked = mergeUniqueCitations([], metadataExtraction.citations);
    assert.equal(ranked[0]?.domain, 'nodejs.org');
    assert.equal(ranked[0]?.supportedClaimCount, 2);

    // Test real GeminiAdapter.streamChat with injected fake SDK client (Case A: grounded with metadata)
    const adapterWithSearch = new GeminiAdapter({
      env: { GEMINI_API_KEY: 'test-gemini-key' },
      geminiClientFactory: () =>
        ({
          models: {
            generateContentStream: async () =>
              (async function* () {
                yield {
                  text: 'Node.js 22 is Active LTS.',
                  candidates: [
                    {
                      groundingMetadata: {
                        webSearchQueries: ['Node.js 22 Active LTS'],
                        groundingChunks: [
                          {
                            web: {
                              uri: 'https://nodejs.org/en/about/previous-releases',
                              title: 'nodejs.org',
                            },
                          },
                        ],
                        groundingSupports: [
                          {
                            segment: { text: 'Node.js 22 is Active LTS.' },
                            groundingChunkIndices: [0],
                            confidenceScores: [0.95],
                          },
                        ],
                      },
                    },
                  ],
                };
              })(),
          },
        }) as unknown as import('@google/genai').GoogleGenAI,
    });

    const resA = await adapterWithSearch.streamChat({
      model: 'gemini-4-hydrogen',
      systemInstruction: 'Be concise.',
      history: [],
      prompt: 'What is Node.js LTS?',
      useWebSearch: true,
      signal: new AbortController().signal,
    });
    assert.equal(resA.searchExecuted, true);
    assert.deepEqual(resA.searchQueries, ['Node.js 22 Active LTS']);
    assert.equal(resA.citations.length, 1);
    assert.equal(resA.claimSupports?.length, 1);
    assert.equal(resA.citations[0]?.supportedClaimCount, 1);

    // Case B: useWebSearch=true, but model returns ZERO grounding metadata (answered from memory)
    const adapterNoSearch = new GeminiAdapter({
      env: { GEMINI_API_KEY: 'test-gemini-key' },
      geminiClientFactory: () =>
        ({
          models: {
            generateContentStream: async () =>
              (async function* () {
                yield {
                  text: 'Answer from parametric memory without running search.',
                  candidates: [{}],
                };
              })(),
          },
        }) as unknown as import('@google/genai').GoogleGenAI,
    });

    const resB = await adapterNoSearch.streamChat({
      model: 'gemini-4-hydrogen',
      systemInstruction: 'Be concise.',
      history: [],
      prompt: 'What is the latest update?',
      useWebSearch: true,
      signal: new AbortController().signal,
    });
    assert.equal(resB.searchExecuted, false);
    assert.equal(resB.citations.length, 0);
    assert.equal(resB.searchQueries?.length, 0);
  });

  // 3. Fabricated/unverified URL audit
  await test('3. auditGroundedResponseUrls flags fabricated inline URLs while permitting verified, Vertex publisher, and attached URLs', () => {
    const verified: GroundedCitation[] = [
      {
        title: 'nodejs.org',
        uri: 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/abc123',
        domain: 'vertexaisearch.cloud.google.com',
      },
      {
        title: 'TypeScript 5.8 Release',
        uri: 'https://devblogs.microsoft.com/typescript/announcing-typescript-5-8/',
        domain: 'devblogs.microsoft.com',
      },
    ];
    const responseText = [
      'According to https://nodejs.org/en/about/previous-releases and https://devblogs.microsoft.com/typescript/announcing-typescript-5-8/?utm_source=rss,',
      'and the attached spec at https://docs.example.org/spec,',
      'see also https://fabricated-benchmark.example.net/fake-2026-report for details.',
    ].join(' ');

    const audit = auditGroundedResponseUrls(responseText, verified, [
      'https://docs.example.org/spec',
    ]);

    assert.equal(audit.unverifiedUrlsInText.length, 1);
    assert.equal(
      audit.unverifiedUrlsInText[0],
      'https://fabricated-benchmark.example.net/fake-2026-report',
    );
    assert.equal(audit.matchedVerifiedUrls.length, 3);
  });

  // 4. Normal Mode propagates enableWebGrounding into buildAdaptiveContext with research quality rules
  await test('4. Normal Mode passes enableWebGrounding=true into buildAdaptiveContext and injects date anchor, conflict handling, and evidence rules', async () => {
    let observedEnableWebGrounding: boolean | undefined;
    let observedSystemInstruction = '';

    const gemini = makeFakeAdapter('gemini', {
      configured: true,
      onStream: async (req) => {
        observedSystemInstruction = req.systemInstruction;
        return {
          text: 'Verified grounded synthesis.',
          citations: [
            {
              title: 'Official Docs',
              uri: 'https://docs.python.org/3/whatsnew/3.13.html',
              domain: 'docs.python.org',
            },
          ],
          searchExecuted: true,
          searchQueries: ['Python 3.13 official release'],
          claimSupports: [
            {
              claimText: 'Verified grounded synthesis.',
              citationIndices: [0],
              citationUris: ['https://docs.python.org/3/whatsnew/3.13.html'],
            },
          ],
        };
      },
    });
    const groq = makeFakeAdapter('groq', {
      configured: true,
      supportsWebSearch: false,
      onStream: async () => ({ text: 'Groq reply', citations: [] }),
    });

    const router = new ModelRouter({ adapters: buildV1Adapters({ gemini, groq }) });
    const orchestrator = new IntelligenceOrchestrator({
      router,
      buildAdaptiveContext: (payload, opts) => {
        observedEnableWebGrounding = opts?.enableWebGrounding;
        return buildAdaptiveSystemInstruction(payload, opts);
      },
    });

    const cap = createMemoryWriter();
    await orchestrator.runNormalMode(
      {
        prompt: 'What is the latest Python release in 2026?',
        history: [],
        mode: 'normal',
        useWebSearch: true,
        attachments: [
          {
            name: 'https://docs.python.org/3/whatsnew/3.13.html',
            type: 'url',
            content: 'Python 3.13 release summary.',
          },
        ],
      },
      cap.writer,
    );

    assert.equal(observedEnableWebGrounding, true);
    assert.match(observedSystemInstruction, /LIVE WEB GROUNDING & RESEARCH QUALITY PROTOCOL \(Reference Date: \d{4}-\d{2}-\d{2} UTC\)/);
    assert.match(observedSystemInstruction, /CONFLICT HANDLING:/);
    assert.match(observedSystemInstruction, /EVIDENCE VS\. INFERENCE:/);
    assert.match(observedSystemInstruction, /ZERO FABRICATION/);
    assert.match(observedSystemInstruction, /RETRIEVED WEBPAGE EVIDENCE:/);

    const done = cap.events.find((e) => e.event === 'done')?.data;
    assert.equal(done?.thinkingLabel, '🌐 Grounded Research');
    assert.equal(done?.groundingUsed, true);
    const report = done?.researchReport as ResearchGroundingReport;
    assert.equal(report.status, 'grounded');
    assert.equal(report.searchExecuted, true);
    assert.equal(report.verifiedSourceCount, 1);
    assert.equal(report.supportedClaimCount, 1);
    assert.deepEqual(report.attachedUrlSources, ['https://docs.python.org/3/whatsnew/3.13.html']);
  });

  // 5. Grounded fallback preservation, honest grounded_no_sources, and explicit web-search failure
  await test('5. Preserves grounding across Gemini fallback, reports grounded_no_sources honestly, and fails explicit search truthfully', async () => {
    // 5a. gemini-4-hydrogen 429 -> gemini-3.1-flash-lite preserves useWebSearch=true
    const calledModels: Array<{ model: string; useWebSearch?: boolean }> = [];
    const geminiFallback = makeFakeAdapter('gemini', {
      configured: true,
      onStream: async (req) => {
        calledModels.push({ model: req.model || 'unknown', useWebSearch: req.useWebSearch });
        if (req.model === 'gemini-4-hydrogen') {
          throw Object.assign(new Error('429 Resource Exhausted'), { status: 429 });
        }
        return {
          text: 'Verified fallback answer.',
          citations: [
            { title: 'W3C Spec', uri: 'https://www.w3.org/TR/', domain: 'w3.org' },
          ],
          searchExecuted: true,
          searchQueries: ['W3C latest spec'],
        };
      },
    });
    const groqHealthy = makeFakeAdapter('groq', {
      configured: true,
      supportsWebSearch: false,
      onStream: async () => ({ text: 'Groq ungrounded fallback.', citations: [] }),
    });

    const orch5a = new IntelligenceOrchestrator({
      router: new ModelRouter({ adapters: buildV1Adapters({ gemini: geminiFallback, groq: groqHealthy }) }),
    });
    const cap5a = createMemoryWriter();
    await orch5a.runNormalMode(
      { prompt: 'Latest W3C spec updates?', history: [], mode: 'normal', useWebSearch: true },
      cap5a.writer,
    );
    assert.deepEqual(calledModels, [
      { model: 'gemini-4-hydrogen', useWebSearch: true },
      { model: 'gemini-3.1-flash-lite', useWebSearch: true },
    ]);
    const done5a = cap5a.events.find((e) => e.event === 'done')?.data;
    assert.equal(done5a?.actualModel, 'gemini-3.1-flash-lite');
    assert.equal(done5a?.groundingUsed, true);
    assert.equal(done5a?.thinkingLabel, '🌐 Grounded Research');
    assert.equal((done5a?.researchReport as ResearchGroundingReport)?.status, 'grounded');

    // 5b. Gemini responds with searchExecuted=false & 0 citations -> NEVER claims Grounded Research
    const geminiZeroSources = makeFakeAdapter('gemini', {
      configured: true,
      onStream: async () => ({
        text: 'Answered without executing external search.',
        citations: [],
        searchExecuted: false,
        searchQueries: [],
      }),
    });
    const orch5b = new IntelligenceOrchestrator({
      router: new ModelRouter({ adapters: buildV1Adapters({ gemini: geminiZeroSources, groq: groqHealthy }) }),
    });
    const cap5b = createMemoryWriter();
    await orch5b.runNormalMode(
      { prompt: 'Check latest news today', history: [], mode: 'normal', useWebSearch: true },
      cap5b.writer,
    );
    const done5b = cap5b.events.find((e) => e.event === 'done')?.data;
    const gs5b = cap5b.events.find((e) => e.event === 'grounding_status')?.data;
    assert.equal(done5b?.groundingUsed, false);
    assert.notEqual(done5b?.thinkingLabel, '🌐 Grounded Research');
    assert.equal((done5b?.researchReport as ResearchGroundingReport)?.status, 'grounded_no_sources');
    assert.equal(gs5b?.status, 'grounded_no_sources');
    assert.match(String(done5b?.groundingNotice || ''), /no external web search results/i);

    // 5c. Heuristic research prompt falls back to Groq when Gemini fails AND strips Google Search prompt directive
    const geminiHeuristicFails = makeFakeAdapter('gemini', {
      configured: true,
      onStream: async () => {
        throw Object.assign(new Error('429 Google Search quota exhausted'), { status: 429 });
      },
    });
    let observedFallbackSystemInstruction = '';
    const groqFallbackSpy = makeFakeAdapter('groq', {
      configured: true,
      supportsWebSearch: false,
      onStream: async (req) => {
        observedFallbackSystemInstruction = req.systemInstruction;
        return { text: 'Plain-prose ungrounded fallback answer.', citations: [] };
      },
    });
    const orch5cHeuristic = new IntelligenceOrchestrator({
      router: new ModelRouter({
        adapters: buildV1Adapters({ gemini: geminiHeuristicFails, groq: groqFallbackSpy }),
      }),
      buildAdaptiveContext: (payload, opts) => buildAdaptiveSystemInstruction(payload, opts),
    });
    const cap5cHeuristic = createMemoryWriter();
    await orch5cHeuristic.runNormalMode(
      { prompt: 'What is the latest Node.js release today?', history: [], mode: 'normal' },
      cap5cHeuristic.writer,
    );
    const done5cHeuristic = cap5cHeuristic.events.find((e) => e.event === 'done')?.data;
    assert.equal(done5cHeuristic?.groundingUnavailable, true);
    assert.equal(
      (done5cHeuristic?.researchReport as ResearchGroundingReport)?.status,
      'unavailable',
    );
    assert.equal(
      observedFallbackSystemInstruction.includes('Use live Google Search results'),
      false,
      'Ungrounded fallback model must never receive Google Search tool instructions',
    );
    assert.match(observedFallbackSystemInstruction, /LIVE WEB GROUNDING UNAVAILABLE/);

    // 5d. Explicit useWebSearch=true when all Gemini models fail -> honest error, no silent Groq fabrication
    const geminiAlwaysFails = makeFakeAdapter('gemini', {
      configured: true,
      onStream: async () => {
        throw Object.assign(new Error('503 Gemini outage'), { status: 503 });
      },
    });
    let groqCalledOnExplicitSearch = false;
    const groqSpy = makeFakeAdapter('groq', {
      configured: true,
      supportsWebSearch: false,
      onStream: async () => {
        groqCalledOnExplicitSearch = true;
        return { text: 'Should never run on explicit useWebSearch=true', citations: [] };
      },
    });
    const orch5c = new IntelligenceOrchestrator({
      router: new ModelRouter({ adapters: buildV1Adapters({ gemini: geminiAlwaysFails, groq: groqSpy }) }),
    });
    const cap5c = createMemoryWriter();
    await orch5c.runNormalMode(
      { prompt: 'Verify current exchange rate', history: [], mode: 'normal', useWebSearch: true },
      cap5c.writer,
    );
    assert.equal(groqCalledOnExplicitSearch, false);
    assert.ok(cap5c.events.some((e) => e.event === 'error'), 'Expected truthful SSE error');
    assert.equal(cap5c.events.some((e) => e.event === 'done'), false);
  });

  // 6. Cross-mode grounding honesty (Normal chat, Fast mode, Fast+useWebSearch, Strong Debate)
  await test('6. Normal Chat, Fast Mode, and Strong Debate never falsely claim research grounding', async () => {
    const gemini = makeFakeAdapter('gemini', {
      configured: true,
      onStream: async (req) => ({
        text: `Gemini reply (${req.model})`,
        citations: req.useWebSearch
          ? [{ title: 'RFC 9110', uri: 'https://www.rfc-editor.org/rfc/rfc9110', domain: 'rfc-editor.org' }]
          : [],
        searchExecuted: Boolean(req.useWebSearch),
      }),
    });
    const groq = makeFakeAdapter('groq', {
      configured: true,
      supportsWebSearch: false,
      onStream: async (req) => ({ text: `Groq reply (${req.model})`, citations: [] }),
    });

    const orch = new IntelligenceOrchestrator({
      router: new ModelRouter({ adapters: buildV1Adapters({ gemini, groq }) }),
    });

    // 6a. Normal non-research chat
    const capNormal = createMemoryWriter();
    await orch.runNormalMode(
      { prompt: 'Explain binary search tree invariants simply.', history: [], mode: 'normal' },
      capNormal.writer,
    );
    const doneNormal = capNormal.events.find((e) => e.event === 'done')?.data;
    assert.equal(doneNormal?.groundingRequested, false);
    assert.equal(doneNormal?.groundingUsed, false);
    assert.equal((doneNormal?.researchReport as ResearchGroundingReport)?.status, 'not_requested');
    assert.equal(capNormal.events.some((e) => e.event === 'grounding_status'), false);
    assert.deepEqual(doneNormal?.citations, []);

    // 6b. Fast mode standard
    const capFast = createMemoryWriter();
    await orch.runNormalMode(
      { prompt: 'Give me 3 TypeScript utility types.', history: [], mode: 'fast' },
      capFast.writer,
    );
    const doneFast = capFast.events.find((e) => e.event === 'done')?.data;
    assert.equal(doneFast?.thinkingLabel, '⚡ Fast Mode');
    assert.equal(doneFast?.groundingRequested, false);
    assert.equal(doneFast?.groundingUsed, false);
    assert.equal((doneFast?.researchReport as ResearchGroundingReport)?.status, 'not_requested');

    // 6c. Fast mode with explicit useWebSearch: true -> stays fast ungrounded & explicitly reports unavailable
    const capFastWeb = createMemoryWriter();
    await orch.runNormalMode(
      { prompt: 'Latest React release?', history: [], mode: 'fast', useWebSearch: true },
      capFastWeb.writer,
    );
    const doneFastWeb = capFastWeb.events.find((e) => e.event === 'done')?.data;
    const gsFastWeb = capFastWeb.events.find((e) => e.event === 'grounding_status')?.data;
    assert.equal(doneFastWeb?.thinkingLabel, '⚡ Fast Mode');
    assert.equal(doneFastWeb?.groundingRequested, true);
    assert.equal(doneFastWeb?.groundingUsed, false);
    assert.equal(doneFastWeb?.groundingUnavailable, true);
    assert.equal((doneFastWeb?.researchReport as ResearchGroundingReport)?.status, 'unavailable');
    assert.equal(gsFastWeb?.unavailable, true);
    assert.match(String(doneFastWeb?.groundingNotice || ''), /Fast Mode/i);
    assert.deepEqual(doneFastWeb?.citations, []);

    // 6d. Strong Debate non-research prompt -> not_requested, 0 citations
    const capDebateNoWeb = createMemoryWriter();
    await orch.runStrongDebateMode(
      { prompt: 'Explain TCP three-way handshake.', history: [], mode: 'debate' },
      capDebateNoWeb.writer,
    );
    const doneDebateNoWeb = capDebateNoWeb.events.find((e) => e.event === 'done')?.data;
    assert.equal(doneDebateNoWeb?.groundingRequested, false);
    assert.equal(doneDebateNoWeb?.groundingUsed, false);
    assert.equal((doneDebateNoWeb?.researchReport as ResearchGroundingReport)?.status, 'not_requested');
    assert.deepEqual(doneDebateNoWeb?.citations, []);

    // 6e. Strong Debate partial grounding (Verifier gets Gemini citations, Judge falls back to ungrounded Groq)
    const geminiPartial = makeFakeAdapter('gemini', {
      configured: true,
      onStream: async (req) => {
        if (req.prompt.includes('--- END COUNCIL TRANSCRIPT ---')) {
          throw Object.assign(new Error('503 Judge Gemini unavailable'), { status: 503 });
        }
        return {
          text: 'Verified benchmark from RFC 9110.',
          citations: req.useWebSearch
            ? [{ title: 'RFC 9110', uri: 'https://www.rfc-editor.org/rfc/rfc9110', domain: 'rfc-editor.org' }]
            : [],
          searchExecuted: Boolean(req.useWebSearch),
          searchQueries: req.useWebSearch ? ['HTTP RFC 9110'] : [],
        };
      },
    });
    const orchPartial = new IntelligenceOrchestrator({
      router: new ModelRouter({ adapters: buildV1Adapters({ gemini: geminiPartial, groq }) }),
    });
    const capPartial = createMemoryWriter();
    await orchPartial.runStrongDebateMode(
      { prompt: 'Latest HTTP/3 caching rules?', history: [], mode: 'debate', useWebSearch: true },
      capPartial.writer,
    );
    const donePartial = capPartial.events.find((e) => e.event === 'done')?.data;
    const reportPartial = donePartial?.researchReport as ResearchGroundingReport;
    assert.equal(reportPartial?.status, 'partial');
    assert.equal(donePartial?.groundingUsed, true);
    assert.equal(donePartial?.judgeGroundingUnavailable, true);
    assert.equal(reportPartial?.verifiedSourceCount, 1);
    assert.match(String(donePartial?.groundingNotice || ''), /Final Judge fell back/i);

    // 6f. Strong Debate grounded_no_sources (Gemini runs with useWebSearch=true but returns 0 sources)
    const geminiEmptyDebate = makeFakeAdapter('gemini', {
      configured: true,
      onStream: async () => ({
        text: 'Gemini debate response with zero search results.',
        citations: [],
        searchExecuted: false,
        searchQueries: [],
      }),
    });
    const orchEmptyDebate = new IntelligenceOrchestrator({
      router: new ModelRouter({ adapters: buildV1Adapters({ gemini: geminiEmptyDebate, groq }) }),
    });
    const capEmptyDebate = createMemoryWriter();
    await orchEmptyDebate.runStrongDebateMode(
      { prompt: 'Latest quantum update?', history: [], mode: 'debate', useWebSearch: true },
      capEmptyDebate.writer,
    );
    const doneEmptyDebate = capEmptyDebate.events.find((e) => e.event === 'done')?.data;
    assert.equal(doneEmptyDebate?.groundingUsed, false);
    assert.equal(
      (doneEmptyDebate?.researchReport as ResearchGroundingReport)?.status,
      'grounded_no_sources',
    );
  });

  // 7. /api/fetch-url unreachable page handling, SSRF 400 preservation, and HTML freshness metadata
  await test('7. /api/fetch-url classifies unreachable pages as 502, binary as 422, timeouts as 504, preserves 400 SSRF, and extracts HTML freshness metadata', async () => {
    const htmlParsed = stripHtmlToCleanText(`
      <!doctype html>
      <html>
        <head>
          <title>Node.js 22 LTS Release</title>
          <meta name="description" content="Official Node.js 22 release announcement." />
          <meta property="article:published_time" content="2025-02-11T12:00:00Z" />
          <link rel="canonical" href="https://nodejs.org/en/blog/release/v22.14.0" />
        </head>
        <body><article><p>Node.js 22.14.0 is now available.</p></article></body>
      </html>
    `);
    assert.equal(htmlParsed.title, 'Node.js 22 LTS Release');
    assert.equal(htmlParsed.description, 'Official Node.js 22 release announcement.');
    assert.equal(htmlParsed.publishedDate, '2025-02-11T12:00:00Z');
    assert.equal(htmlParsed.canonicalUrl, 'https://nodejs.org/en/blog/release/v22.14.0');

    const srv = await startTestServer(async (rawUrl) => {
      if (rawUrl.includes('not-found.example.org')) {
        throw new UrlFetchError('upstream_http_error', 'Remote server responded with HTTP 404.', 404);
      }
      if (rawUrl.includes('missing-dns.example.invalid')) {
        throw new UrlFetchError('dns_error', 'Could not resolve hostname: missing-dns.example.invalid');
      }
      if (rawUrl.includes('binary.example.org')) {
        throw new UrlFetchError(
          'unsupported_content',
          'Unsupported binary content type. Only text, HTML, Markdown, and JSON pages can be read.',
        );
      }
      if (rawUrl.includes('slow.example.org')) {
        throw new UrlFetchError('timeout', 'Request timed out while fetching URL.');
      }
      if (rawUrl.includes('127.0.0.1')) {
        throw new UrlFetchError('ssrf_blocked', 'Private or loopback IP addresses are not permitted.');
      }
      return {
        text: `<html><head><title>Release Notes</title><meta property="article:published_time" content="2026-01-15" /><meta name="description" content="Fresh summary" /></head><body><p>Verified fetched text.</p></body></html>`,
        finalUrl: 'https://docs.example.org/release',
        contentType: 'text/html; charset=utf-8',
      };
    });

    try {
      const guestRes = await fetch(`${srv.baseUrl}/api/fetch-url`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: 'https://docs.example.org/release' }),
      });
      assert.equal(guestRes.status, 401);

      const post = (url: string) =>
        fetch(`${srv.baseUrl}/api/fetch-url`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer valid.alice.token',
          },
          body: JSON.stringify({ url }),
        });

      const r404 = await post('https://not-found.example.org/missing');
      assert.equal(r404.status, 502);
      const b404 = (await r404.json()) as Record<string, unknown>;
      assert.equal(b404.unreachable, true);
      assert.equal(b404.reason, 'upstream_http_error');
      assert.equal(b404.upstreamStatus, 404);

      const rDns = await post('https://missing-dns.example.invalid/page');
      assert.equal(rDns.status, 502);
      const bDns = (await rDns.json()) as Record<string, unknown>;
      assert.equal(bDns.unreachable, true);
      assert.equal(bDns.reason, 'dns_error');

      const rBin = await post('https://binary.example.org/doc.pdf');
      assert.equal(rBin.status, 422);
      const bBin = (await rBin.json()) as Record<string, unknown>;
      assert.equal(bBin.reason, 'unsupported_content');

      const rTimeout = await post('https://slow.example.org/hang');
      assert.equal(rTimeout.status, 504);
      const bTimeout = (await rTimeout.json()) as Record<string, unknown>;
      assert.equal(bTimeout.unreachable, true);
      assert.equal(bTimeout.reason, 'timeout');

      const rSsrf = await post('http://127.0.0.1/secret');
      assert.equal(rSsrf.status, 400);

      const rOk = await post('https://docs.example.org/release');
      assert.equal(rOk.status, 200);
      const bOk = (await rOk.json()) as Record<string, unknown>;
      assert.equal(bOk.title, 'Release Notes');
      assert.equal(bOk.publishedDate, '2026-01-15');
      assert.equal(bOk.description, 'Fresh summary');
      assert.equal(bOk.sourceType, 'fetched_url');
      assert.equal(typeof bOk.retrievedAt, 'string');
    } finally {
      await srv.close();
    }
  });

  // 8. Normal Mode cancellation & timeout resilience
  await test('8. Normal Mode halts SSE emission immediately on client abort and reports bounded timeouts cleanly', async () => {
    // 8a. Mid-stream abort emits zero post-abort events
    const abortCtrl = new AbortController();
    const geminiSlow = makeFakeAdapter('gemini', {
      configured: true,
      onStream: async (req, cb) => {
        cb?.onDelta?.('First chunk ', 'First chunk ');
        abortCtrl.abort();
        // Provider attempts to emit after abort — orchestrator must suppress it
        cb?.onDelta?.('Leaked post-abort chunk', 'First chunk Leaked post-abort chunk');
        if (req.signal?.aborted) {
          throw new Error('Aborted');
        }
        return { text: 'Should not finish', citations: [] };
      },
    });
    const orchAbort = new IntelligenceOrchestrator({
      router: new ModelRouter({ adapters: buildV1Adapters({ gemini: geminiSlow }) }),
    });
    const capAbort = createMemoryWriter();
    await orchAbort.runNormalMode(
      { prompt: 'Latest benchmark?', history: [], mode: 'normal', useWebSearch: true },
      capAbort.writer,
      undefined,
      abortCtrl.signal,
    );
    const deltaTexts = capAbort.events
      .filter((e) => e.event === 'delta')
      .map((e) => String(e.data.text || ''));
    assert.deepEqual(deltaTexts, ['First chunk ']);
    assert.equal(capAbort.events.some((e) => e.event === 'done' || e.event === 'error'), false);

    // 8b. Hung provider triggers bounded normalRequestTimeoutMs and emits clean error
    const geminiHung = makeFakeAdapter('gemini', {
      configured: true,
      onStream: (req) =>
        new Promise<ProviderStreamResult>((_resolve, reject) => {
          const onAbort = () => reject(new Error('Request aborted due to timeout'));
          if (req.signal?.aborted) {
            onAbort();
            return;
          }
          req.signal?.addEventListener('abort', onAbort, { once: true });
        }),
    });
    const orchTimeout = new IntelligenceOrchestrator({
      router: new ModelRouter({ adapters: buildV1Adapters({ gemini: geminiHung }) }),
      normalRequestTimeoutMs: 90,
    });
    const capTimeout = createMemoryWriter();
    await orchTimeout.runNormalMode(
      { prompt: 'Latest market update?', history: [], mode: 'normal', useWebSearch: true },
      capTimeout.writer,
    );
    const errEv = capTimeout.events.find((e) => e.event === 'error');
    assert.ok(errEv, 'Expected clean timeout SSE error event');
    assert.match(String(errEv.data.message || ''), /timed out/i);
  });

  // 9. Explicit searchExecuted=false with present citations keeps facts separate and preserves citations
  await test('9. Citations with searchExecuted=false never claim live search executed or grounded status while preserving legitimate citations', async () => {
    const referenceCitations: GroundedCitation[] = [
      {
        title: 'Node.js Release Schedule',
        uri: 'https://nodejs.org/en/about/previous-releases',
        domain: 'nodejs.org',
      },
      {
        title: 'TypeScript 5.8 Notes',
        uri: 'https://devblogs.microsoft.com/typescript/announcing-typescript-5-8/',
        domain: 'devblogs.microsoft.com',
      },
    ];

    const geminiCitationsWithoutSearch = makeFakeAdapter('gemini', {
      configured: true,
      supportsWebSearch: true,
      onStream: async (req, cb) => {
        if (req.useWebSearch) {
          cb?.onCitations?.(referenceCitations);
        }
        return {
          text: 'Summary accompanied by provider-supplied citations, without confirmed live search execution.',
          citations: req.useWebSearch ? referenceCitations : [],
          searchExecuted: false,
          searchQueries: [],
        };
      },
    });
    const groq = makeFakeAdapter('groq', {
      configured: true,
      supportsWebSearch: false,
      onStream: async (req) => ({ text: `Groq reply (${req.model})`, citations: [] }),
    });

    const orch = new IntelligenceOrchestrator({
      router: new ModelRouter({
        adapters: buildV1Adapters({ gemini: geminiCitationsWithoutSearch, groq }),
      }),
    });

    // 9a. Normal Mode: citations present, searchExecuted === false
    const capNormal = createMemoryWriter();
    await orch.runNormalMode(
      {
        prompt: 'What is the latest Node.js LTS release?',
        history: [],
        mode: 'normal',
        useWebSearch: true,
      },
      capNormal.writer,
    );

    const normalDone = capNormal.events.find((e) => e.event === 'done')?.data;
    const normalGs = capNormal.events.find((e) => e.event === 'grounding_status')?.data;
    const normalCiteEvents = capNormal.events.filter((e) => e.event === 'citations');
    const normalReport = normalDone?.researchReport as ResearchGroundingReport;
    const normalSteps = (normalDone?.thinkingSteps ?? []) as Array<{
      role?: string;
      citations?: GroundedCitation[];
    }>;

    assert.equal(normalReport.searchExecuted, false, 'Must NOT infer searchExecuted=true from citations');
    assert.equal(normalDone?.groundingUsed, false, 'Must NOT claim answer is web-grounded');
    assert.equal(normalDone?.groundingUnavailable, true);
    assert.equal(normalReport.status, 'unavailable');
    assert.notEqual(normalReport.status, 'grounded');
    assert.notEqual(normalDone?.thinkingLabel, '🌐 Grounded Research');
    assert.equal(normalDone?.thinkingLabel, '⚡ Quick Answer');
    assert.equal(normalGs?.searchExecuted, false);
    assert.equal(normalGs?.used, false);
    assert.equal(normalGs?.status, 'unavailable');
    assert.match(String(normalDone?.groundingNotice || ''), /did not execute/i);

    // Legitimate citations MUST remain available and not be silently discarded
    const normalDoneCitations = (normalDone?.citations ?? []) as GroundedCitation[];
    assert.equal(normalDoneCitations.length, 2);
    assert.equal(normalReport.verifiedSourceCount, 2);
    assert.deepEqual(normalReport.retrievedEvidenceDomains, [
      'nodejs.org',
      'devblogs.microsoft.com',
    ]);
    assert.ok(normalCiteEvents.length >= 1, 'Expected citations SSE event to preserve returned citations');
    assert.equal(normalSteps[0]?.citations?.length, 2);

    // 9b. Strong Debate: citations present, searchExecuted === false
    const capDebate = createMemoryWriter();
    await orch.runStrongDebateMode(
      {
        prompt: 'What is the latest Node.js LTS release?',
        history: [],
        mode: 'debate',
        useWebSearch: true,
      },
      capDebate.writer,
    );

    const debateDone = capDebate.events.find((e) => e.event === 'done')?.data;
    const debateGs = capDebate.events.find((e) => e.event === 'grounding_status')?.data;
    const debateReport = debateDone?.researchReport as ResearchGroundingReport;
    const debateDoneCitations = (debateDone?.citations ?? []) as GroundedCitation[];

    assert.equal(debateReport.searchExecuted, false, 'Debate must NOT infer searchExecuted=true from citations');
    assert.equal(debateDone?.groundingUsed, false, 'Debate must NOT claim verdict is web-grounded');
    assert.equal(debateDone?.groundingUnavailable, true);
    assert.equal(debateReport.status, 'unavailable');
    assert.equal(debateGs?.searchExecuted, false);
    assert.equal(debateGs?.used, false);
    assert.equal(debateGs?.status, 'unavailable');
    assert.match(String(debateDone?.groundingNotice || ''), /did not execute/i);

    // Legitimate citations MUST remain available in Strong Debate as well
    assert.equal(debateDoneCitations.length, 2);
    assert.equal(debateReport.verifiedSourceCount, 2);
    assert.ok(
      capDebate.events.some((e) => e.event === 'citations'),
      'Expected Debate citations SSE event to preserve returned citations',
    );
  });

  console.log(`\nPhase 3 Results: ${passed} passed, ${failed} failed\n`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
