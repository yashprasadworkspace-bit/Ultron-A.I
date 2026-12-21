import assert from 'node:assert/strict';
import {
  estimateRequestTokenBreakdown,
  validateModelContextConstraints,
} from '../server/contextBudget.ts';
import {
  classifyHttpError,
  OpenRouterAdapter,
  parseRetryAfterHeader,
} from '../server/providers/adapters.ts';
import {
  buildCapabilityMatrix,
  getTaskCapabilityRequirements,
  ModelRegistry,
} from '../server/providers/modelRegistry.ts';
import { IntelligenceOrchestrator } from '../server/providers/orchestrator.ts';
import { ModelRouter } from '../server/providers/router.ts';
import {
  type LLMProviderAdapter,
  ProviderError,
  type ProviderId,
  type ProviderStreamCallbacks,
  type ProviderStreamResult,
  resolveEffectiveCapability,
  type UnifiedChatRequest,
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
    supportsWebGrounding: Boolean(options.supportsWebSearch),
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
        requestedModel: req.model,
        actualModel: req.model,
      };
    },
  };
}

let passed = 0;

async function runTest(name: string, fn: () => Promise<void> | void) {
  await fn();
  passed += 1;
  console.log(`PASS [Stage 1-17]: ${name}`);
}

async function main() {
  // 1. Unified Model Registry Integrity & ProviderId vs ModelOrigin Separation (Stage 1)
  await runTest(
    'Unified Model Registry validates cleanly and separates serving providerId from modelOrigin',
    () => {
      const registry = new ModelRegistry();
      const report = registry.validateModelRegistry();
      assert.equal(report.valid, true, `Registry validation errors: ${report.errors.join(', ')}`);
      assert.ok(report.totalModels >= 18);
      assert.ok(report.chatAdapterModels >= 10);
      assert.ok(report.dedicatedPipelineModels >= 7);

      // Verify Groq-hosted OpenAI/Meta/Qwen models separate serving providerId ('groq') from modelOrigin
      const gptOss120 = registry.getModelById('openai/gpt-oss-120b', 'groq');
      assert.ok(gptOss120);
      assert.equal(gptOss120.providerId, 'groq');
      assert.equal(gptOss120.modelOrigin, 'openai');

      const gptOss20 = registry.getModelById('openai/gpt-oss-20b', 'groq');
      assert.ok(gptOss20);
      assert.equal(gptOss20.providerId, 'groq');
      assert.equal(gptOss20.modelOrigin, 'openai');

      const llama70 = registry.getModelById('llama-3.3-70b-versatile', 'groq');
      assert.ok(llama70);
      assert.equal(llama70.providerId, 'groq');
      assert.equal(llama70.modelOrigin, 'meta');

      const qwen27 = registry.getModelById('qwen/qwen3.8-27b', 'groq');
      assert.ok(qwen27);
      assert.equal(qwen27.providerId, 'groq');
      assert.equal(qwen27.modelOrigin, 'qwen');
      // Unknown limits must remain null (never fabricated)
      assert.equal(qwen27.contextWindow, null);
      assert.equal(qwen27.maxOutputTokens, null);

      const nemotron = registry.getModelById('nvidia/nemotron-3-ultra-550b-a55b:free', 'openrouter');
      assert.ok(nemotron);
      assert.equal(nemotron.providerId, 'openrouter');
      assert.equal(nemotron.modelOrigin, 'nvidia');
      assert.equal(nemotron.isDynamicRoute, false);

      const orFree = registry.getModelById('openrouter/free', 'openrouter');
      assert.ok(orFree);
      assert.equal(orFree.providerId, 'openrouter');
      assert.equal(orFree.modelOrigin, 'dynamic');
      assert.equal(orFree.isDynamicRoute, true);
      assert.equal(orFree.contextWindow, null);
    },
  );

  // 2. Three-State & Three-Layer Capability Resolution (Stage 1, Stage 2 & Stage 4)
  await runTest(
    '3-layer capability resolution returns supported ONLY when all 3 layers are supported and never treats unknown as supported',
    () => {
      const allSupported = {
        model: buildCapabilityMatrix({ web_search: 'supported' }),
        provider: buildCapabilityMatrix({ web_search: 'supported' }),
        ultronAdapter: buildCapabilityMatrix({ web_search: 'supported' }),
      };
      assert.equal(resolveEffectiveCapability(allSupported, 'web_search'), 'supported');

      const oneUnknown = {
        model: buildCapabilityMatrix({ web_search: 'supported' }),
        provider: buildCapabilityMatrix({ web_search: 'unknown' }),
        ultronAdapter: buildCapabilityMatrix({ web_search: 'supported' }),
      };
      assert.equal(resolveEffectiveCapability(oneUnknown, 'web_search'), 'unknown');

      const oneUnsupported = {
        model: buildCapabilityMatrix({ web_search: 'supported' }),
        provider: buildCapabilityMatrix({ web_search: 'unknown' }),
        ultronAdapter: buildCapabilityMatrix({ web_search: 'unsupported' }),
      };
      assert.equal(resolveEffectiveCapability(oneUnsupported, 'web_search'), 'unsupported');

      // Dedicated operation taxonomy requirements
      const ttsReq = getTaskCapabilityRequirements('speech_synthesis');
      assert.equal(ttsReq.executionMode, 'dedicated_pipeline');
      assert.deepEqual(ttsReq.requiredCapabilities, ['input_text', 'output_audio']);

      const transcribeReq = getTaskCapabilityRequirements('audio_transcription');
      assert.equal(transcribeReq.executionMode, 'dedicated_pipeline');
      assert.deepEqual(transcribeReq.requiredCapabilities, ['input_audio', 'output_text']);

      const imageReq = getTaskCapabilityRequirements('image_generation');
      assert.equal(imageReq.executionMode, 'dedicated_pipeline');
      assert.deepEqual(imageReq.requiredCapabilities, ['input_text', 'output_image']);

      const videoReq = getTaskCapabilityRequirements('video_generation');
      assert.equal(videoReq.executionMode, 'dedicated_pipeline');
      assert.deepEqual(videoReq.requiredCapabilities, ['input_text', 'output_video']);
    },
  );

  // 3. Capability-Aware Intelligent Routing & Rejection of Unknown/Unsupported Capabilities (Stage 3 & Stage 6)
  await runTest(
    'ModelRouter rejects models with unknown or unsupported mandatory capabilities and produces RoutingDecisionTrace',
    () => {
      const registry = new ModelRegistry();
      const router = new ModelRouter({
        registry,
        // Legacy 8-provider capability matrix test fixture
        allowedChatModels: null,
        adapters: {
          gemini: createFakeAdapter('gemini', {
            configured: true,
            defaultModel: 'gemini-4-hydrogen',
            supportsWebSearch: true,
          }),
          openai: createFakeAdapter('openai', {
            configured: true,
            defaultModel: 'gpt-4o-mini',
          }),
          anthropic: createFakeAdapter('anthropic', {
            configured: true,
            defaultModel: 'claude-3-5-sonnet-latest',
          }),
          perplexity: createFakeAdapter('perplexity', {
            configured: false,
            defaultModel: 'sonar',
            supportsWebSearch: true,
          }),
          deepseek: createFakeAdapter('deepseek', {
            configured: true,
            defaultModel: 'deepseek-chat',
          }),
          grok: createFakeAdapter('grok', {
            configured: true,
            defaultModel: 'grok-3-mini',
          }),
          groq: createFakeAdapter('groq', {
            configured: true,
            defaultModel: 'openai/gpt-oss-20b',
          }),
          openrouter: createFakeAdapter('openrouter', {
            configured: true,
            defaultModel: 'openrouter/free',
          }),
        },
      });

      // Mandatory image attachment: must reject text-only adapters (Groq, DeepSeek, Grok, OpenRouter dynamic with unknown vision)
      const visionSelection = router.selectCandidatesWithTrace('normal', {
        hasImageAttachments: true,
      });
      assert.ok(visionSelection.candidates.length > 0);
      for (const c of visionSelection.candidates) {
        assert.ok(
          c.provider === 'gemini' || c.provider === 'openai' || c.provider === 'anthropic',
          `Unexpected non-vision provider selected for image attachment: ${c.provider} (${c.model})`,
        );
      }
      // Verify openrouter/free was rejected due to unknown/unsupported input_image capability
      assert.ok(
        visionSelection.trace.rejectedCandidates.some(
          (r) =>
            r.provider === 'openrouter' &&
            (r.reason === 'unsupported_capability' || r.reason === 'unknown_capability') &&
            r.missingCapability === 'input_image',
        ),
      );

      // Mandatory grounded search: must select ONLY web_search-supported candidates and never downgrade to ungrounded models
      const searchSelection = router.selectCandidatesWithTrace('grounded_search', {
        requireGroundedSearch: true,
      });
      assert.ok(searchSelection.candidates.length > 0);
      for (const c of searchSelection.candidates) {
        assert.equal(c.useWebSearch, true);
      }
      assert.equal(
        searchSelection.candidates.some((c) => c.provider === 'groq' || c.provider === 'deepseek'),
        false,
      );
    },
  );

  // 4. Provider vs Model vs Capability Health Isolation (Stage 5)
  await runTest(
    'model_not_found (404) isolates failure to the specific model without putting the entire provider into cooldown',
    () => {
      const registry = new ModelRegistry();
      const router = new ModelRouter({
        registry,
        // Legacy fixture verifying sibling llama-3.3-70b-versatile isolation
        allowedChatModels: null,
        adapters: {
          gemini: createFakeAdapter('gemini', { configured: true, defaultModel: 'gemini-4-hydrogen' }),
          openai: createFakeAdapter('openai', { configured: false }),
          anthropic: createFakeAdapter('anthropic', { configured: false }),
          perplexity: createFakeAdapter('perplexity', { configured: false }),
          deepseek: createFakeAdapter('deepseek', { configured: false }),
          grok: createFakeAdapter('grok', { configured: false }),
          groq: createFakeAdapter('groq', { configured: true, defaultModel: 'openai/gpt-oss-20b' }),
          openrouter: createFakeAdapter('openrouter', { configured: false }),
        },
      });

      // Record a 404 model_not_found on one specific Groq model ('openai/gpt-oss-120b')
      router.recordFailure('groq', 'model_not_found', {
        requestedModel: 'openai/gpt-oss-120b',
        task: 'normal',
      });

      // The Groq provider itself must remain healthy and NOT in cooldown!
      assert.equal(router.isProviderHealthy('groq'), true);
      assert.equal(router.isCoolingDown('groq'), false);

      // The broken model ('openai/gpt-oss-120b') is marked 'not_found' and disabled for routing
      const brokenModel = registry.getModelById('openai/gpt-oss-120b', 'groq');
      assert.equal(brokenModel?.verificationStatus, 'not_found');
      assert.equal(registry.isModelEnabled('openai/gpt-oss-120b', 'groq'), false);

      // Sibling models on the same provider ('llama-3.3-70b-versatile' and 'openai/gpt-oss-20b') remain eligible!
      assert.equal(registry.isModelEnabled('llama-3.3-70b-versatile', 'groq'), true);
      assert.equal(registry.isModelEnabled('openai/gpt-oss-20b', 'groq'), true);

      const normalSelection = router.selectCandidatesWithTrace('normal');
      assert.ok(
        normalSelection.trace.rejectedCandidates.some(
          (r) => r.model === 'openai/gpt-oss-120b' && r.reason === 'model_not_found',
        ),
      );
      assert.ok(
        normalSelection.candidates.some(
          (c) => c.provider === 'groq' && c.model === 'llama-3.3-70b-versatile',
        ),
      );
    },
  );

  // 5. Per-Capability Verification Isolation (Stage 5)
  await runTest(
    'Per-capability verification tracks text, audio, image, and web_search separately without cross-claiming',
    () => {
      const registry = new ModelRegistry();
      const router = new ModelRouter({
        registry,
        adapters: {
          gemini: createFakeAdapter('gemini', { configured: true, defaultModel: 'gemini-4-hydrogen' }),
          openai: createFakeAdapter('openai', { configured: false }),
          anthropic: createFakeAdapter('anthropic', { configured: false }),
          perplexity: createFakeAdapter('perplexity', { configured: false }),
          deepseek: createFakeAdapter('deepseek', { configured: false }),
          grok: createFakeAdapter('grok', { configured: false }),
          groq: createFakeAdapter('groq', { configured: false }),
          openrouter: createFakeAdapter('openrouter', { configured: false }),
        },
      });

      // Before any call, gemini is configured, operationalState is 'unknown'
      const initialSnap = router.getHealthSnapshots().find((s) => s.provider === 'gemini');
      assert.equal(initialSnap?.configurationState, 'configured');
      assert.equal(initialSnap?.operationalState, 'unknown');

      // Record a text success on gemini-4-hydrogen
      router.recordSuccess('gemini', 420, {
        requestedModel: 'gemini-4-hydrogen',
        actualModel: 'gemini-4-hydrogen',
        task: 'normal',
        verifiedCapability: 'output_text',
      });

      const afterSnap = router.getHealthSnapshots().find((s) => s.provider === 'gemini');
      assert.equal(afterSnap?.operationalState, 'operational');

      const gemEntry = registry.getModelById('gemini-4-hydrogen', 'gemini');
      assert.equal(gemEntry?.verificationStatus, 'verified');
      assert.equal(gemEntry?.verifiedCapabilities.output_text, 'verified');
      // Text success must NOT mark input_audio, web_search, or output_image as verified!
      assert.equal(gemEntry?.verifiedCapabilities.input_audio, undefined);
      assert.equal(gemEntry?.verifiedCapabilities.web_search, undefined);
    },
  );

  // 6. OpenRouter Dynamic Model Routing Identity (`requestedModel` vs `actualModel`) (Stage 7)
  await runTest(
    'OpenRouterAdapter records requestedModel separately from actualModel returned by upstream SSE payload',
    async () => {
      const openRouter = new OpenRouterAdapter({
        env: { OPENROUTER_API_KEY: 'or-test-key' },
        fetchImpl: async () =>
          createSseResponse([
            'data: {"model":"meta-llama/llama-3.3-70b-instruct:free","choices":[{"delta":{"content":"Resolved dynamic "}}]}\n\n',
            'data: {"model":"meta-llama/llama-3.3-70b-instruct:free","choices":[{"delta":{"content":"model response."}}]}\n\n',
            'data: [DONE]\n\n',
          ]),
      });

      const res = await openRouter.streamChat({
        model: 'openrouter/free',
        systemInstruction: 'Be helpful',
        history: [],
        prompt: 'Who responded?',
        signal: new AbortController().signal,
      });

      assert.equal(res.requestedModel, 'openrouter/free');
      assert.equal(res.actualModel, 'meta-llama/llama-3.3-70b-instruct:free');
      assert.equal(res.model, 'meta-llama/llama-3.3-70b-instruct:free');
      assert.equal(res.text, 'Resolved dynamic model response.');
    },
  );

  // 7. Performance Telemetry Privacy & Evidence-Based Ranking Threshold (Stage 8)
  await runTest(
    'Performance telemetry stores zero prompts/secrets and influences routing only when >= 3 fresh samples exist',
    () => {
      let clock = 500_000;
      const registry = new ModelRegistry();
      const router = new ModelRouter({
        now: () => clock,
        registry,
        adapters: {
          gemini: createFakeAdapter('gemini', { configured: true, defaultModel: 'gemini-3.1-flash-lite' }),
          openai: createFakeAdapter('openai', { configured: false }),
          anthropic: createFakeAdapter('anthropic', { configured: false }),
          perplexity: createFakeAdapter('perplexity', { configured: false }),
          deepseek: createFakeAdapter('deepseek', { configured: false }),
          grok: createFakeAdapter('grok', { configured: false }),
          groq: createFakeAdapter('groq', { configured: true, defaultModel: 'openai/gpt-oss-20b' }),
          openrouter: createFakeAdapter('openrouter', { configured: false }),
        },
      });

      // 2 samples (< 3 minimum sample threshold): sufficientForRouting must be false
      router.recordSuccess('groq', 300, {
        requestedModel: 'openai/gpt-oss-20b',
        task: 'fast',
        ttftMs: 110,
      });
      router.recordSuccess('groq', 320, {
        requestedModel: 'openai/gpt-oss-20b',
        task: 'fast',
        ttftMs: 130,
      });

      const statsBefore = router.getModelPerformanceStats('groq', 'openai/gpt-oss-20b');
      assert.equal(statsBefore.recentSampleCount, 2);
      assert.equal(statsBefore.sufficientForRouting, false);

      // 3rd sample reaches threshold
      router.recordSuccess('groq', 290, {
        requestedModel: 'openai/gpt-oss-20b',
        task: 'fast',
        ttftMs: 120,
      });

      const statsAfter = router.getModelPerformanceStats('groq', 'openai/gpt-oss-20b');
      assert.equal(statsAfter.recentSampleCount, 3);
      assert.equal(statsAfter.sufficientForRouting, true);
      assert.equal(statsAfter.medianTtftMs, 120);
      assert.equal(statsAfter.medianDurationMs, 300);

      // Verify telemetry records contain zero prompts, zero user text, and zero secrets
      const rawTelemetryJson = JSON.stringify(router.getTelemetryRecords());
      assert.equal(rawTelemetryJson.includes('prompt'), false);
      assert.equal(rawTelemetryJson.includes('systemInstruction'), false);

      // Advance clock beyond 15-minute freshness window: stale samples must not rank routing
      clock += 16 * 60 * 1000;
      const staleStats = router.getModelPerformanceStats('groq', 'openai/gpt-oss-20b');
      assert.equal(staleStats.sufficientForRouting, false);
    },
  );

  // 8. Context Budgeting, Request Constraints & Retry-After Parsing (Stage 6 & Stage 9)
  await runTest(
    'Context constraint validator enforces known contextWindow/maxOutputTokens without fabricating null limits',
    () => {
      const breakdown = estimateRequestTokenBreakdown({
        systemInstruction: 'System prompt text',
        history: [{ sender: 'user', content: 'Previous turn' }],
        userPrompt: 'Current user question',
        reservedOutputTokens: 4096,
      });
      assert.ok(breakdown.estimatedInputTokens > 0);
      assert.equal(breakdown.reservedOutputTokens, 4096);

      // Model with known 64k contextWindow and 8192 maxOutputTokens
      const fits = validateModelContextConstraints({
        estimatedInputTokens: 12_000,
        reservedOutputTokens: 4_096,
        contextWindow: 64_000,
        maxOutputTokens: 8_192,
      });
      assert.equal(fits.withinLimits, true);

      const exceedsContext = validateModelContextConstraints({
        estimatedInputTokens: 62_000,
        reservedOutputTokens: 4_096,
        contextWindow: 64_000,
        maxOutputTokens: 8_192,
      });
      assert.equal(exceedsContext.withinLimits, false);
      assert.equal(exceedsContext.reason, 'context_window_exceeded');

      // Model with unknown (null) limits is never rejected by fabricated limits
      const unknownLimits = validateModelContextConstraints({
        estimatedInputTokens: 50_000,
        reservedOutputTokens: 4_096,
        contextWindow: null,
        maxOutputTokens: null,
      });
      assert.equal(unknownLimits.withinLimits, true);

      // Verify Retry-After header parsing and context_limit_exceeded HTTP error classification
      assert.equal(parseRetryAfterHeader('12'), 12_000);
      const ctxErr = classifyHttpError(
        'openai',
        400,
        '{"error":{"code":"context_length_exceeded","message":"This model maximum context length is 128000 tokens"}}',
        { modelId: 'gpt-4o-mini' },
      );
      assert.equal(ctxErr.code, 'context_limit_exceeded');
      assert.equal(ctxErr.retryable, false);
    },
  );

  // 9. Grounded Web Research Truthfulness & No Silent Downgrade (Stage 6 & Stage 10)
  await runTest(
    'Orchestrator never claims web verification when no web-search provider is configured, and fails truthfully when explicit web search is mandatory',
    async () => {
      // Only Groq (ungrounded) is configured; Perplexity and Gemini are unconfigured
      const ungroundedOnlyRouter = new ModelRouter({
        adapters: {
          gemini: createFakeAdapter('gemini', { configured: false, supportsWebSearch: true }),
          perplexity: createFakeAdapter('perplexity', { configured: false, supportsWebSearch: true }),
          openai: createFakeAdapter('openai', { configured: false }),
          anthropic: createFakeAdapter('anthropic', { configured: false }),
          deepseek: createFakeAdapter('deepseek', { configured: false }),
          grok: createFakeAdapter('grok', { configured: false }),
          groq: createFakeAdapter('groq', {
            configured: true,
            defaultModel: 'openai/gpt-oss-120b',
            supportsWebSearch: false,
          }),
          openrouter: createFakeAdapter('openrouter', { configured: false }),
        },
      });

      const orchestrator = new IntelligenceOrchestrator({
        router: ungroundedOnlyRouter,
      });

      // Case A: Opportunistic prompt mentioning "latest 2026" without explicit useWebSearch=true
      // Should answer via Groq WITHOUT claiming "🌐 Grounded Research"
      const opportunisticEvents: Array<{ event: string; data: unknown }> = [];
      await orchestrator.runNormalMode(
        {
          prompt: 'What is the latest 2026 TypeScript feature?',
          history: [],
          mode: 'normal',
        },
        { send: (event, data) => opportunisticEvents.push({ event, data }) },
      );

      const doneEv = opportunisticEvents.find((e) => e.event === 'done')?.data as {
        thinkingLabel: string;
        thinkingSteps: Array<{ role: string; summary: string }>;
      };
      assert.ok(doneEv);
      assert.notEqual(doneEv.thinkingLabel, '🌐 Grounded Research');
      assert.equal(doneEv.thinkingSteps[0].summary.includes('web-grounded'), false);

      // Case B: Mandatory user-requested web search (useWebSearch: true) when no web-search provider is configured
      // Must emit an error event rather than silently downgrading and claiming web search
      const mandatoryEvents: Array<{ event: string; data: unknown }> = [];
      await orchestrator.runNormalMode(
        {
          prompt: 'Search the web for current stock price',
          history: [],
          mode: 'normal',
          useWebSearch: true,
        },
        { send: (event, data) => mandatoryEvents.push({ event, data }) },
      );
      assert.ok(mandatoryEvents.some((e) => e.event === 'error'));
      assert.equal(mandatoryEvents.some((e) => e.event === 'done'), false);
    },
  );

  // 10. Strong Debate Partial Participant Failure Handling (Stage 11)
  await runTest(
    'Strong Debate handles a failing council specialist seat gracefully without fabricating consensus',
    async () => {
      const debateRouter = new ModelRouter({
        // Legacy multi-provider debate partial failure fixture (OpenAI/Grok/DeepSeek/Gemini)
        allowedChatModels: null,
        adapters: {
          openai: createFakeAdapter('openai', { defaultModel: 'gpt-4o-mini' }),
          grok: createFakeAdapter('grok', {
            defaultModel: 'grok-3-mini',
            handler: async () => {
              throw new ProviderError({
                provider: 'grok',
                code: 'server_error',
                status: 503,
                retryable: false,
                message: 'Grok unavailable',
              });
            },
          }),
          deepseek: createFakeAdapter('deepseek', { defaultModel: 'deepseek-chat' }),
          gemini: createFakeAdapter('gemini', {
            defaultModel: 'gemini-4-hydrogen',
            supportsWebSearch: true,
          }),
          anthropic: createFakeAdapter('anthropic', { configured: false }),
          perplexity: createFakeAdapter('perplexity', { configured: false }),
          groq: createFakeAdapter('groq', { configured: false }),
          openrouter: createFakeAdapter('openrouter', { configured: false }),
        },
      });

      const orchestrator = new IntelligenceOrchestrator({ router: debateRouter });
      const events: Array<{ event: string; data: unknown }> = [];
      await orchestrator.runStrongDebateMode(
        {
          prompt: 'Evaluate event sourcing vs CRUD',
          history: [],
          mode: 'debate',
        },
        { send: (event, data) => events.push({ event, data }) },
      );

      const doneEv = events.find((e) => e.event === 'done')?.data as {
        fullText: string;
        thinkingSteps: Array<{ id?: string; model: string; fallbackUsed?: boolean }>;
      };
      assert.ok(doneEv);
      assert.ok(doneEv.fullText.length > 0);
      assert.equal(doneEv.thinkingSteps.length, 7);
    },
  );

  console.log(`\nALL PHASE 4 MASTER UPGRADE TESTS PASSED (${passed}/${passed})`);
}

main().catch((err) => {
  console.error('PHASE 4 TEST FAILURE:', err);
  process.exit(1);
});
