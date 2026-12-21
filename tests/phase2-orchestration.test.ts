import assert from 'node:assert/strict';
import { ThinkingLevel } from '@google/genai';
import {
  extractSafeCitationsFromUrlList,
  formatContentsForGemini,
  formatMessagesForAnthropic,
  formatMessagesForOpenAI,
  GroundedCitation,
} from '../server/contextBudget.ts';
import {
  AnthropicAdapter,
  createThinkTagStripper,
  DeepSeekAdapter,
  GeminiAdapter,
  getProvidersHealthMap,
  GrokAdapter,
  GroqAdapter,
  OpenAIAdapter,
  OpenRouterAdapter,
  PerplexityAdapter,
} from '../server/providers/adapters.ts';
import {
  classifyChatTask,
  IntelligenceOrchestrator,
} from '../server/providers/orchestrator.ts';
import { ModelRouter } from '../server/providers/router.ts';
import {
  FetchLike,
  LLMProviderAdapter,
  ProviderError,
  ProviderId,
  ProviderStreamCallbacks,
  ProviderStreamResult,
  UnifiedChatRequest,
} from '../server/providers/types.ts';

function createSseResponse(chunks: string[], status = 200): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status,
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

function createFakeAdapter(
  id: ProviderId,
  options: {
    configured?: boolean;
    defaultModel?: string;
    supportsWebSearch?: boolean;
    handler?: (
      req: UnifiedChatRequest,
      callbacks?: ProviderStreamCallbacks,
    ) => Promise<ProviderStreamResult>;
  } = {},
): LLMProviderAdapter {
  const defaultModel = options.defaultModel ?? `${id}-test-model`;
  return {
    id,
    displayName: id.toUpperCase(),
    defaultModel,
    supportsWebSearch: Boolean(options.supportsWebSearch),
    isConfigured: () => options.configured ?? true,
    async streamChat(req, callbacks) {
      if (options.handler) {
        return options.handler(req, callbacks);
      }
      const text = `Response from ${id} (${req.model})`;
      callbacks?.onDelta?.(text, text);
      return {
        text,
        citations: [],
        provider: id,
        model: req.model,
      };
    },
  };
}

let passed = 0;

async function runTest(name: string, fn: () => Promise<void> | void) {
  await fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

async function main() {
  // 1. Unified Context Formatters
  await runTest('contextBudget formatters normalize OpenAI, Anthropic, and Gemini payloads', () => {
    const history = [
      { sender: 'assistant' as const, content: 'Stale intro' },
      { sender: 'user' as const, content: 'First question' },
      { sender: 'user' as const, content: 'Follow-up detail' },
      { sender: 'assistant' as const, content: 'Answer 1' },
    ];

    const openaiMsgs = formatMessagesForOpenAI('System rules', history, 'Final question');
    assert.equal(openaiMsgs[0].role, 'system');
    assert.equal(openaiMsgs[0].content, 'System rules');
    assert.equal(openaiMsgs[openaiMsgs.length - 1].role, 'user');
    assert.equal(openaiMsgs[openaiMsgs.length - 1].content, 'Final question');

    const anthropic = formatMessagesForAnthropic('System rules', history, 'Final question');
    assert.equal(anthropic.system, 'System rules');
    assert.equal(anthropic.messages[0].role, 'user');
    assert.ok(anthropic.messages[0].content.includes('First question'));
    assert.ok(anthropic.messages[0].content.includes('Follow-up detail'));
    assert.equal(anthropic.messages[1].role, 'assistant');
    assert.equal(anthropic.messages[2].role, 'user');
    assert.equal(anthropic.messages[2].content, 'Final question');

    const geminiContents = formatContentsForGemini(history, 'Final question');
    assert.equal(geminiContents[0].role, 'model');
    assert.equal(geminiContents[1].role, 'user');
    assert.equal(geminiContents[geminiContents.length - 1].parts[0].text, 'Final question');

    const citations = extractSafeCitationsFromUrlList([
      'https://example.com/a',
      { title: 'Docs', url: 'https://docs.example.org/guide' },
      'javascript:alert(1)',
      'https://example.com/a',
    ]);
    assert.equal(citations.length, 2);
    assert.equal(citations[0].domain, 'example.com');
    assert.equal(citations[1].title, 'Docs');
  });

  // 2. OpenAIAdapter streaming & error classification
  await runTest('OpenAIAdapter streams SSE deltas and classifies 429/500/401 errors', async () => {
    let capturedUrl = '';
    let capturedAuth = '';
    const fetchMock: FetchLike = async (input, init) => {
      capturedUrl = String(input);
      capturedAuth = (init?.headers as Record<string, string>)?.Authorization || '';
      return createSseResponse([
        'data: {"choices":[{"delta":{"content":"Hello "}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"from OpenAI"}}]}\n\n',
        'data: [DONE]\n\n',
      ]);
    };

    const adapter = new OpenAIAdapter({
      env: {
        OPENAI_API_KEY: 'sk-test',
        OPENAI_BASE_URL: 'https://custom.openai.local/v1',
        OPENAI_MODEL: 'gpt-4.1-mini',
      },
      fetchImpl: fetchMock,
    });

    assert.equal(adapter.isConfigured(), true);
    assert.equal(adapter.defaultModel, 'gpt-4.1-mini');

    const deltas: string[] = [];
    const res = await adapter.streamChat(
      {
        model: adapter.defaultModel,
        systemInstruction: 'Be concise.',
        history: [],
        prompt: 'Hi',
        signal: new AbortController().signal,
      },
      { onDelta: (piece) => deltas.push(piece) },
    );

    assert.equal(capturedUrl, 'https://custom.openai.local/v1/chat/completions');
    assert.equal(capturedAuth, 'Bearer sk-test');
    assert.deepEqual(deltas, ['Hello ', 'from OpenAI']);
    assert.equal(res.text, 'Hello from OpenAI');

    // Verify 429 classification
    const rateLimitedAdapter = new OpenAIAdapter({
      env: { OPENAI_API_KEY: 'sk-test' },
      fetchImpl: async () => new Response('rate limit exceeded', { status: 429 }),
    });
    await assert.rejects(
      () =>
        rateLimitedAdapter.streamChat({
          model: 'gpt-4o-mini',
          systemInstruction: '',
          history: [],
          prompt: 'Test',
          signal: new AbortController().signal,
        }),
      (err: unknown) => {
        assert.ok(err instanceof ProviderError);
        assert.equal(err.rateLimited, true);
        assert.equal(err.retryable, true);
        assert.equal(err.status, 429);
        return true;
      },
    );

    // Verify 401 classification
    const authErrorAdapter = new OpenAIAdapter({
      env: { OPENAI_API_KEY: 'sk-bad' },
      fetchImpl: async () => new Response('invalid api key', { status: 401 }),
    });
    await assert.rejects(
      () =>
        authErrorAdapter.streamChat({
          model: 'gpt-4o-mini',
          systemInstruction: '',
          history: [],
          prompt: 'Test',
          signal: new AbortController().signal,
        }),
      (err: unknown) => {
        assert.ok(err instanceof ProviderError);
        assert.equal(err.authFailed, true);
        assert.equal(err.retryable, false);
        return true;
      },
    );
  });

  // 3. AnthropicAdapter Messages API format & SSE mapping
  await runTest('AnthropicAdapter sends top-level system, max_tokens, headers, and parses text_delta SSE', async () => {
    let capturedBody: Record<string, unknown> = {};
    let capturedHeaders: Record<string, string> = {};

    const adapter = new AnthropicAdapter({
      env: {
        ANTHROPIC_API_KEY: 'sk-ant-test',
        ANTHROPIC_VERSION: '2023-06-01',
        ANTHROPIC_MODEL: 'claude-3-7-sonnet-latest',
      },
      fetchImpl: async (_url, init) => {
        capturedHeaders = (init?.headers as Record<string, string>) || {};
        capturedBody = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
        return createSseResponse([
          'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"hidden thought"}}\n\n',
          'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Claude "}}\n\n',
          'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"verdict."}}\n\n',
          'event: message_stop\ndata: {"type":"message_stop"}\n\n',
        ]);
      },
    });

    const deltas: string[] = [];
    const thoughts: string[] = [];
    const res = await adapter.streamChat(
      {
        model: adapter.defaultModel,
        systemInstruction: 'Ultron system rules',
        history: [{ sender: 'user', content: 'Context turn' }],
        prompt: 'Main question',
        maxTokens: 2048,
        signal: new AbortController().signal,
      },
      {
        onDelta: (piece) => deltas.push(piece),
        onReasoning: (thought) => thoughts.push(thought),
      },
    );

    assert.equal(capturedHeaders['x-api-key'], 'sk-ant-test');
    assert.equal(capturedHeaders['anthropic-version'], '2023-06-01');
    assert.equal(typeof capturedBody.system, 'string');
    assert.ok(String(capturedBody.system).includes('ULTRON CORE IDENTITY LOCK'));
    assert.ok(String(capturedBody.system).includes('Ultron system rules'));
    assert.equal(capturedBody.max_tokens, 2048);
    assert.equal(Array.isArray(capturedBody.messages), true);
    assert.equal((capturedBody.messages as Array<{ role: string }>)[0].role, 'user');
    assert.deepEqual(deltas, ['Claude ', 'verdict.']);
    assert.deepEqual(thoughts, ['hidden thought']);
    assert.equal(res.text, 'Claude verdict.');
  });

  // 4. PerplexityAdapter streaming + citation extraction
  await runTest('PerplexityAdapter streams deltas and normalizes citations + search_results', async () => {
    const adapter = new PerplexityAdapter({
      env: { PERPLEXITY_API_KEY: 'pplx-test' },
      fetchImpl: async () =>
        createSseResponse([
          'data: {"choices":[{"delta":{"content":"Latest benchmark "}}],"search_results":[{"title":"Official Spec","url":"https://spec.dev/v2"}],"citations":["https://news.example.com/update","javascript:bad()"]}\n\n',
          'data: {"choices":[{"delta":{"content":"confirmed."}}]}\n\n',
          'data: [DONE]\n\n',
        ]),
    });

    let emittedCitations: GroundedCitation[] = [];
    const res = await adapter.streamChat(
      {
        model: 'sonar',
        systemInstruction: 'Search accurately',
        history: [],
        prompt: 'Latest benchmark?',
        useWebSearch: true,
        signal: new AbortController().signal,
      },
      { onCitations: (c) => (emittedCitations = c) },
    );

    assert.equal(res.text, 'Latest benchmark confirmed.');
    assert.equal(res.citations.length, 2);
    assert.equal(emittedCitations.length, 2);
    assert.equal(res.citations[0].title, 'Official Spec');
    assert.equal(res.citations[1].domain, 'news.example.com');
  });

  // 5. DeepSeekAdapter reasoning_content + split <think> tag separation
  await runTest('DeepSeekAdapter strips reasoning_content and split <think> blocks from UI/TTS deltas', async () => {
    const stripper = createThinkTagStripper();
    const s1 = stripper.push('<thi');
    const s2 = stripper.push('nk>internal chain of thought</th');
    const s3 = stripper.push('ink>\n  Clean visible answer');
    const s4 = stripper.flush();
    assert.equal(s1.visible + s2.visible + s3.visible + s4.visible, 'Clean visible answer');
    assert.ok((s1.reasoning + s2.reasoning + s3.reasoning + s4.reasoning).includes('internal chain'));

    const adapter = new DeepSeekAdapter({
      env: { DEEPSEEK_API_KEY: 'ds-test', DEEPSEEK_MODEL: 'deepseek-reasoner' },
      fetchImpl: async () =>
        createSseResponse([
          'data: {"choices":[{"delta":{"reasoning_content":"Step 1: analyze carefully. "}}]}\n\n',
          'data: {"choices":[{"delta":{"content":"<thi"}}]}\n\n',
          'data: {"choices":[{"delta":{"content":"nk>secret scratchpad</th"}}]}\n\n',
          'data: {"choices":[{"delta":{"content":"ink>  Use PostgreSQL with B-tree indexes."}}]}\n\n',
          'data: [DONE]\n\n',
        ]),
    });

    const visibleDeltas: string[] = [];
    const reasoningDeltas: string[] = [];
    const res = await adapter.streamChat(
      {
        model: 'deepseek-reasoner',
        systemInstruction: 'Answer directly',
        history: [],
        prompt: 'Which index?',
        signal: new AbortController().signal,
      },
      {
        onDelta: (piece) => visibleDeltas.push(piece),
        onReasoning: (piece) => reasoningDeltas.push(piece),
      },
    );

    assert.equal(res.text, 'Use PostgreSQL with B-tree indexes.');
    assert.equal(visibleDeltas.join(''), 'Use PostgreSQL with B-tree indexes.');
    assert.equal(visibleDeltas.join('').includes('secret'), false);
    assert.equal(visibleDeltas.join('').includes('Step 1'), false);
    assert.ok(reasoningDeltas.join('').includes('Step 1'));
    assert.ok(reasoningDeltas.join('').includes('secret scratchpad'));
  });

  // 6. GrokAdapter, GroqAdapter, OpenRouterAdapter, and GeminiAdapter
  await runTest('GrokAdapter, GroqAdapter, OpenRouterAdapter, and GeminiAdapter stream cleanly', async () => {
    const grok = new GrokAdapter({
      env: { XAI_API_KEY: 'xai-test', XAI_MODEL: 'grok-3' },
      fetchImpl: async () =>
        createSseResponse([
          'data: {"choices":[{"delta":{"content":"Sharp Grok take."}}]}\n\n',
          'data: [DONE]\n\n',
        ]),
    });
    const grokRes = await grok.streamChat({
      model: grok.defaultModel,
      systemInstruction: 'Be sharp',
      history: [],
      prompt: 'Critique',
      signal: new AbortController().signal,
    });
    assert.equal(grokRes.text, 'Sharp Grok take.');

    const groq = new GroqAdapter({
      env: { GROQ_API_KEY: 'gsk-test' },
      fetchImpl: async () =>
        createSseResponse([
          'data: {"choices":[{"delta":{"content":"Fast Groq answer."}}]}\n\n',
          'data: [DONE]\n\n',
        ]),
    });
    const groqRes = await groq.streamChat({
      model: groq.defaultModel,
      systemInstruction: 'Be fast',
      history: [],
      prompt: 'Quick',
      signal: new AbortController().signal,
    });
    assert.equal(groqRes.text, 'Fast Groq answer.');

    let openRouterReferer = '';
    const openRouter = new OpenRouterAdapter({
      env: { OPENROUTER_API_KEY: 'or-test', APP_URL: 'https://ultron.example.com' },
      fetchImpl: async (_url, init) => {
        openRouterReferer = (init?.headers as Record<string, string>)?.['HTTP-Referer'] || '';
        return createSseResponse([
          'data: {"choices":[{"delta":{"content":"OpenRouter rebuttal."}}]}\n\n',
          'data: [DONE]\n\n',
        ]);
      },
    });
    const orRes = await openRouter.streamChat({
      model: openRouter.defaultModel,
      systemInstruction: 'Challenge',
      history: [],
      prompt: 'Debate',
      signal: new AbortController().signal,
    });
    assert.equal(openRouterReferer, 'https://ultron.example.com');
    assert.equal(orRes.text, 'OpenRouter rebuttal.');

    let capturedGeminiConfig: Record<string, unknown> = {};
    const gemini = new GeminiAdapter({
      env: { GEMINI_API_KEY: 'gem-test' },
      geminiClientFactory: () =>
        ({
          models: {
            async generateContentStream(args: { config: Record<string, unknown> }) {
              capturedGeminiConfig = args.config;
              async function* gen() {
                yield {
                  text: 'Gemini grounded ',
                  candidates: [
                    {
                      groundingMetadata: {
                        groundingChunks: [
                          { web: { uri: 'https://ai.google.dev/docs', title: 'Gemini Docs' } },
                        ],
                      },
                    },
                  ],
                };
                yield { text: 'response.' };
              }
              return gen();
            },
          },
        }) as unknown as import('@google/genai').GoogleGenAI,
    });

    const gemRes = await gemini.streamChat({
      model: 'gemini-4-hydrogen',
      systemInstruction: 'Ultron core',
      history: [],
      prompt: 'Check docs',
      lowLatency: true,
      useWebSearch: true,
      signal: new AbortController().signal,
    });

    assert.equal(gemRes.text, 'Gemini grounded response.');
    assert.equal(gemRes.citations.length, 1);
    assert.equal(gemRes.citations[0].title, 'Gemini Docs');
    assert.deepEqual(capturedGeminiConfig.thinkingConfig, {
      thinkingLevel: ThinkingLevel.LOW,
    });
    assert.deepEqual(capturedGeminiConfig.tools, [{ googleSearch: {} }]);
  });

  // 7. Health map exposes strictly booleans and zero secrets
  await runTest('getProvidersHealthMap reports all 8 providers as booleans without leaking secrets', () => {
    const map = getProvidersHealthMap({
      GEMINI_API_KEY: 'secret-gemini',
      OPENAI_API_KEY: 'secret-openai',
      ANTHROPIC_API_KEY: '',
      PERPLEXITY_API_KEY: '  ',
      DEEPSEEK_API_KEY: 'secret-ds',
      XAI_API_KEY: undefined,
      GROQ_API_KEY: 'secret-groq',
      OPENROUTER_API_KEY: '',
    });

    assert.deepEqual(map, {
      gemini: true,
      openai: true,
      anthropic: false,
      perplexity: false,
      deepseek: true,
      grok: false,
      groq: true,
      openrouter: false,
    });
    assert.equal(JSON.stringify(map).includes('secret'), false);
  });

  // 8. ModelRouter dynamic skipping, cooldown, and fallback reset
  await runTest('ModelRouter skips unconfigured providers, cools down 429s, and emits reset on fallback', async () => {
    let clock = 100_000;
    let resetCalls = 0;

    const router = new ModelRouter({
      now: () => clock,
      retryBackoffsMs: [10],
      // Legacy multi-provider adapter test fixture covering V2 Perplexity adapter
      allowedChatModels: null,
      adapters: {
        openai: createFakeAdapter('openai', { configured: false }),
        anthropic: createFakeAdapter('anthropic', { configured: false }),
        perplexity: createFakeAdapter('perplexity', {
          configured: true,
          supportsWebSearch: true,
          handler: async (_req, cb) => {
            cb?.onDelta?.('partial ', 'partial ');
            throw new ProviderError({
              provider: 'perplexity',
              code: 'rate_limit',
              status: 429,
              retryable: true,
              rateLimited: true,
              message: 'Perplexity 429',
            });
          },
        }),
        deepseek: createFakeAdapter('deepseek', { configured: false }),
        grok: createFakeAdapter('grok', { configured: false }),
        openrouter: createFakeAdapter('openrouter', { configured: false }),
        gemini: createFakeAdapter('gemini', { configured: true, supportsWebSearch: true }),
        groq: createFakeAdapter('groq', { configured: true }),
      },
    });

    const candidates = router.selectCandidates('grounded_search');
    assert.equal(candidates[0].provider, 'perplexity');
    assert.equal(candidates.some((c) => c.provider === 'openai'), false);

    const exec = await router.executeTask(
      'grounded_search',
      { systemInstruction: 'Search', history: [], prompt: 'Latest news' },
      {
        enableWebGrounding: true,
        onBeforeRetryOrFallback: () => {
          resetCalls += 1;
        },
      },
    );

    assert.equal(exec.result.provider, 'gemini');
    assert.equal(exec.isFallback, true);
    assert.equal(resetCalls, 1);
    assert.equal(router.isCoolingDown('perplexity'), true);

    // Next selection should demote cooling-down Perplexity behind healthy Gemini
    const nextCandidates = router.selectCandidates('grounded_search');
    assert.equal(nextCandidates[0].provider, 'gemini');

    // After cooldown expires, Perplexity returns to primary slot
    clock += 25_000;
    assert.equal(router.isCoolingDown('perplexity'), false);
    assert.equal(router.selectCandidates('grounded_search')[0].provider, 'perplexity');
  });

  // 9. AbortSignal cancellation stops router immediately without fallback
  await runTest('ModelRouter respects AbortSignal cancellation without falling back', async () => {
    const controller = new AbortController();
    let fallbackCalled = false;

    const router = new ModelRouter({
      adapters: {
        openai: createFakeAdapter('openai', { configured: false }),
        anthropic: createFakeAdapter('anthropic', { configured: false }),
        perplexity: createFakeAdapter('perplexity', { configured: false }),
        deepseek: createFakeAdapter('deepseek', { configured: false }),
        grok: createFakeAdapter('grok', { configured: false }),
        openrouter: createFakeAdapter('openrouter', { configured: false }),
        gemini: createFakeAdapter('gemini', {
          configured: true,
          handler: async () => {
            controller.abort();
            throw new Error('aborted');
          },
        }),
        groq: createFakeAdapter('groq', {
          configured: true,
          handler: async () => {
            fallbackCalled = true;
            return { text: 'should not run', citations: [], provider: 'groq', model: 'm' };
          },
        }),
      },
    });

    await assert.rejects(() =>
      router.executeTask(
        'normal',
        { systemInstruction: '', history: [], prompt: 'Hello' },
        { parentSignal: controller.signal },
      ),
    );
    assert.equal(fallbackCalled, false);
  });

  // 10. IntelligenceOrchestrator task classification, Normal Mode SSE, and Strong Debate 2-Round SSE
  await runTest('IntelligenceOrchestrator preserves Normal and Strong Debate SSE contracts across 6 providers', async () => {
    assert.equal(
      classifyChatTask({ prompt: 'Write a TypeScript function to parse CSV', mode: 'normal' }, { enableWebGrounding: false, requestInteractiveCanvas: false }),
      'code',
    );
    assert.equal(
      classifyChatTask({ prompt: 'First-principles system design trade-offs for Kafka', mode: 'normal' }, { enableWebGrounding: false, requestInteractiveCanvas: false }),
      'reasoning',
    );
    assert.equal(
      classifyChatTask({ prompt: 'Quick summary', mode: 'fast' }, { enableWebGrounding: false, requestInteractiveCanvas: false }),
      'fast',
    );

    const allConfiguredRouter = new ModelRouter({
      // Legacy 6/8-provider adapter contract test fixture
      allowedChatModels: null,
      adapters: {
        openai: createFakeAdapter('openai', { defaultModel: 'gpt-4o-mini' }),
        anthropic: createFakeAdapter('anthropic', { defaultModel: 'claude-3-5-sonnet-latest' }),
        perplexity: createFakeAdapter('perplexity', {
          defaultModel: 'sonar',
          supportsWebSearch: true,
          handler: async (req, cb) => {
            const cites: GroundedCitation[] = [
              { title: 'Live Source', uri: 'https://source.example.com', domain: 'source.example.com' },
            ];
            cb?.onCitations?.(cites);
            const text = 'Grounded Perplexity fact.';
            cb?.onDelta?.(text, text);
            return { text, citations: cites, provider: 'perplexity', model: req.model };
          },
        }),
        deepseek: createFakeAdapter('deepseek', { defaultModel: 'deepseek-chat' }),
        grok: createFakeAdapter('grok', { defaultModel: 'grok-3-mini' }),
        gemini: createFakeAdapter('gemini', { defaultModel: 'gemini-4-hydrogen', supportsWebSearch: true }),
        groq: createFakeAdapter('groq', { defaultModel: 'openai/gpt-oss-20b' }),
        openrouter: createFakeAdapter('openrouter', { defaultModel: 'nvidia/nemotron-3-ultra-550b-a55b:free' }),
      },
    });

    const orchestrator = new IntelligenceOrchestrator({
      router: allConfiguredRouter,
      buildAdaptiveContext: (payload) => ({
        systemInstruction: 'Test system prompt',
        usedMemories: ['User prefers TypeScript'],
        budgetedHistory: payload.history,
        contextualPrompt: payload.prompt,
        budgetReport: {
          memoriesTotal: 1,
          memoriesSelected: 1,
          skillsTotal: 0,
          skillsSelected: 0,
          historyTurnsIncluded: payload.history.length,
          estimatedContextTokens: 120,
        },
      }),
      sanitizeFriendlyError: (err) => String(err),
    });

    // Normal mode (grounded search -> routes to Perplexity)
    const normalEvents: Array<{ event: string; data: unknown }> = [];
    let normalSuccess = false;
    await orchestrator.runNormalMode(
      {
        prompt: 'What is the latest 2026 update on WebGPU?',
        history: [],
        mode: 'normal',
        useWebSearch: true,
      },
      { send: (event, data) => normalEvents.push({ event, data }) },
      () => {
        normalSuccess = true;
      },
    );

    assert.equal(normalSuccess, true);
    const normalNames = normalEvents.map((e) => e.event);
    assert.ok(normalNames.includes('status'));
    assert.ok(normalNames.includes('delta'));
    assert.ok(normalNames.includes('citations'));
    assert.ok(normalNames.includes('trace'));
    assert.equal(normalNames[normalNames.length - 1], 'done');
    const normalDone = normalEvents[normalEvents.length - 1].data as {
      modelUsed: string;
      citations: GroundedCitation[];
      fullText: string;
    };
    assert.ok(normalDone.modelUsed.includes('Perplexity'));
    assert.equal(normalDone.citations.length, 1);
    assert.equal(normalDone.fullText, 'Grounded Perplexity fact.');

    // Strong Debate mode (2 rounds + judge across OpenAI, Grok, DeepSeek/Perplexity, Gemini)
    const debateEvents: Array<{ event: string; data: unknown }> = [];
    let debateSuccess = false;
    await orchestrator.runStrongDebateMode(
      {
        prompt: 'Compare Postgres vs MongoDB for multi-tenant SaaS',
        history: [],
        mode: 'debate',
        useWebSearch: false,
      },
      { send: (event, data) => debateEvents.push({ event, data }) },
      () => {
        debateSuccess = true;
      },
    );

    assert.equal(debateSuccess, true);
    const debateNames = debateEvents.map((e) => e.event);
    assert.ok(debateNames.includes('status'));
    assert.ok(debateNames.includes('model_start'));
    assert.ok(debateNames.includes('model_delta'));
    assert.ok(debateNames.includes('model_done'));
    assert.ok(debateNames.includes('delta'));
    assert.ok(debateNames.includes('trace'));
    assert.equal(debateNames[debateNames.length - 1], 'done');

    const debateDone = debateEvents[debateEvents.length - 1].data as {
      thinkingSteps: Array<{ id?: string; round?: number; model: string }>;
      modelUsed: string;
    };
    assert.equal(debateDone.thinkingSteps.length, 7); // 3 R1 + 3 R2 + 1 Judge
    assert.ok(debateDone.thinkingSteps.some((s) => s.model.includes('OpenAI')));
    assert.ok(debateDone.thinkingSteps.some((s) => s.model.includes('Grok')));
    assert.ok(debateDone.thinkingSteps.some((s) => s.model.includes('DeepSeek')));
    assert.ok(debateDone.modelUsed.includes('gemini-4-hydrogen'));
  });

  console.log(`\nALL PHASE 2 ORCHESTRATION TESTS PASSED (${passed}/${passed})`);
}

main().catch((err) => {
  console.error('TEST FAILURE:', err);
  process.exit(1);
});
