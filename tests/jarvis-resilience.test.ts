import test from 'node:test';
import assert from 'node:assert/strict';
import { ModelRouter } from '../server/providers/router.ts';
import { IntelligenceOrchestrator } from '../server/providers/orchestrator.ts';
import { ModelRegistry } from '../server/providers/modelRegistry.ts';
import {
  ProviderError,
  type LLMProviderAdapter,
  type ProviderId,
} from '../server/providers/types.ts';
import { buildAdaptiveSystemInstruction, sanitizeFriendlyError } from '../server/aiEngine.ts';
import {
  filterJarvisCommands,
  parseJarvisSlashCommand,
} from '../src/lib/jarvisCommands.ts';
import {
  applyDebateSseEvent,
  createInitialDebateStreamState,
} from '../src/lib/debateSse.ts';

function createStubAdapter(
  id: ProviderId,
  overrides: Partial<LLMProviderAdapter> = {},
): LLMProviderAdapter {
  const configured = overrides.isConfigured ? overrides.isConfigured() : false;
  return {
    id,
    displayName: id,
    defaultModel: id === 'gemini' ? 'gemini-4-hydrogen' : 'openai/gpt-oss-120b',
    supportsWebSearch: id === 'gemini',
    supportsWebGrounding: id === 'gemini',
    supportsImageAttachments: id === 'gemini',
    isConfigured: () => configured,
    streamChat: async () => {
      throw new ProviderError({
        provider: id,
        code: 'auth_error',
        retryable: false,
        message: 'unconfigured',
      });
    },
    ...overrides,
  };
}

function buildTestAdapters(
  geminiStream: LLMProviderAdapter['streamChat'],
  groqStream?: LLMProviderAdapter['streamChat'],
): Record<ProviderId, LLMProviderAdapter> {
  const base: Record<ProviderId, LLMProviderAdapter> = {
    gemini: createStubAdapter('gemini', {
      isConfigured: () => true,
      streamChat: geminiStream,
    }),
    groq: createStubAdapter('groq', {
      isConfigured: () => Boolean(groqStream),
      supportsWebSearch: false,
      supportsWebGrounding: false,
      supportsImageAttachments: false,
      streamChat:
        groqStream ??
        (async (req) => ({
          text: 'Groq reply',
          provider: 'groq',
          model: req.model || 'openai/gpt-oss-120b',
          citations: [],
        })),
    }),
    openrouter: createStubAdapter('openrouter'),
    openai: createStubAdapter('openai'),
    anthropic: createStubAdapter('anthropic'),
    deepseek: createStubAdapter('deepseek'),
    grok: createStubAdapter('grok'),
    perplexity: createStubAdapter('perplexity'),
  };
  return base;
}

test('ModelRouter isolates web_search 429 cooldown without poisoning normal output_text chat', async () => {
  const now = 1_700_000_000_000;
  let normalCallsOnHydrogen = 0;

  const adapters = buildTestAdapters(
    async (req, cb) => {
      if (req.useWebSearch) {
        throw new ProviderError({
          provider: 'gemini',
          code: 'rate_limit',
          statusCode: 429,
          retryable: true,
          rateLimited: true,
          modelId: req.model,
          message: 'RESOURCE_EXHAUSTED: Google Search grounding quota exceeded',
        });
      }
      if (req.model === 'gemini-4-hydrogen') {
        normalCallsOnHydrogen += 1;
      }
      cb?.onDelta?.('Direct answer', 'Direct answer');
      return {
        text: 'Direct answer',
        provider: 'gemini',
        model: req.model || 'gemini-4-hydrogen',
        requestedModel: req.model,
        actualModel: req.model,
        citations: [],
      };
    },
    async (req, cb) => {
      cb?.onDelta?.('Groq fallback', 'Groq fallback');
      return {
        text: 'Groq fallback',
        provider: 'groq',
        model: req.model || 'openai/gpt-oss-120b',
        citations: [],
      };
    },
  );

  const router = new ModelRouter({
    adapters,
    registry: new ModelRegistry(),
    now: () => now,
    retryBackoffsMs: [0],
  });

  // Trigger a grounded web_search failure (429 on googleSearch tool)
  await assert.rejects(
    () =>
      router.executeTask(
        'grounded_search',
        {
          systemInstruction: 'test',
          history: [],
          prompt: 'Latest tech news today',
          useWebSearch: true,
        },
        {
          enableWebGrounding: true,
          requireGroundedSearch: true,
        },
      ),
    /RESOURCE_EXHAUSTED|rate/i,
  );

  // web_search capability is cooled down, NOT normal output_text chat!
  assert.equal(router.isModelWebSearchCoolingDown('gemini', 'gemini-4-hydrogen'), true);
  assert.equal(router.isModelCoolingDown('gemini', 'gemini-4-hydrogen'), false);

  // Normal non-search chat immediately routes to gemini-4-hydrogen without penalty
  const normalExec = await router.executeTask('normal', {
    systemInstruction: 'test',
    history: [],
    prompt: 'Explain closures in JavaScript',
    useWebSearch: false,
  });

  assert.equal(normalExec.provider, 'gemini');
  assert.equal(normalExec.model, 'gemini-4-hydrogen');
  assert.equal(normalCallsOnHydrogen, 1);
});

test('IntelligenceOrchestrator emits actionable canRetryWithoutWebSearch on explicit web search 429 without invoking Groq', async () => {
  let groqInvoked = false;

  const adapters = buildTestAdapters(
    async (req) => {
      throw new ProviderError({
        provider: 'gemini',
        code: 'rate_limit',
        statusCode: 429,
        retryable: true,
        rateLimited: true,
        modelId: req.model,
        message: '429 RESOURCE_EXHAUSTED on Google Search grounding',
      });
    },
    async () => {
      groqInvoked = true;
      return {
        text: 'Should never run',
        provider: 'groq',
        model: 'openai/gpt-oss-120b',
        citations: [],
      };
    },
  );

  const router = new ModelRouter({
    adapters,
    registry: new ModelRegistry(),
    retryBackoffsMs: [0],
  });

  const orchestrator = new IntelligenceOrchestrator({
    router,
    buildAdaptiveContext: (payload, opts) =>
      buildAdaptiveSystemInstruction(payload, opts),
    sanitizeFriendlyError,
  });

  const events: Array<{ event: string; data: Record<string, unknown> }> = [];
  await orchestrator.runNormalMode(
    {
      prompt: 'Search the web for today headlines',
      history: [],
      mode: 'normal',
      useWebSearch: true,
    },
    {
      send: (event, data) => {
        events.push({ event, data: (data ?? {}) as Record<string, unknown> });
      },
    },
  );

  assert.equal(groqInvoked, false, 'Ungrounded Groq must never run when explicit web search fails');
  const errEvent = events.find((e) => e.event === 'error');
  assert.ok(errEvent, 'Expected SSE error event');
  assert.equal(errEvent.data.code, 'GROUNDED_SEARCH_RATE_LIMITED');
  assert.equal(errEvent.data.canRetryWithoutWebSearch, true);

  // Verify client SSE reducer preserves canRetryWithoutWebSearch
  const initialState = createInitialDebateStreamState({
    mode: 'normal',
    initialLabel: 'Normal',
  });
  const { effects } = applyDebateSseEvent(initialState, 'error', errEvent.data, {
    mode: 'normal',
  });
  assert.equal(effects.errorCode, 'GROUNDED_SEARCH_RATE_LIMITED');
  assert.equal(effects.canRetryWithoutWebSearch, true);
});

test('ModelRouter preferModel safely prioritizes compatible V1 models and skips incompatible ones', () => {
  const adapters = buildTestAdapters(
    async (req) => ({
      text: 'Gemini ok',
      provider: 'gemini',
      model: req.model || 'gemini-4-hydrogen',
      citations: [],
    }),
    async (req) => ({
      text: 'Groq ok',
      provider: 'groq',
      model: req.model || 'openai/gpt-oss-120b',
      citations: [],
    }),
  );

  const router = new ModelRouter({
    adapters,
    registry: new ModelRegistry(),
  });

  // For normal text chat, preferring openai/gpt-oss-120b puts it first
  const textSelection = router.selectCandidatesWithTrace('normal', {
    preferModel: 'openai/gpt-oss-120b',
  });
  assert.equal(textSelection.candidates[0]?.model, 'openai/gpt-oss-120b');

  // For image vision chat, preferring openai/gpt-oss-120b must NOT fail — Gemini vision takes over
  const visionSelection = router.selectCandidatesWithTrace('normal', {
    hasImageAttachments: true,
    preferModel: 'openai/gpt-oss-120b',
  });
  assert.equal(visionSelection.candidates[0]?.provider, 'gemini');
});

test('parseJarvisSlashCommand handles executive slash commands without hijacking normal text or paths', () => {
  assert.deepEqual(parseJarvisSlashCommand('/voice'), { type: 'open_voice' });
  assert.deepEqual(parseJarvisSlashCommand('/clear'), { type: 'new_session' });
  assert.deepEqual(parseJarvisSlashCommand('/debate Is microservices worth it?'), {
    type: 'switch_mode',
    mode: 'debate',
    prompt: 'Is microservices worth it?',
  });
  assert.deepEqual(parseJarvisSlashCommand('/studio engineering'), {
    type: 'switch_studio',
    section: 'development',
  });
  assert.deepEqual(parseJarvisSlashCommand('/search off'), {
    type: 'set_web_search',
    preference: 'off',
  });

  const brief = parseJarvisSlashCommand('/brief Q3 launch readiness');
  assert.equal(brief.type, 'dispatch_prompt');
  if (brief.type === 'dispatch_prompt') {
    assert.equal(brief.mode, 'normal');
    assert.match(brief.prompt, /Q3 launch readiness/);
  }

  // Unrecognized paths and normal prompts must not be hijacked
  assert.deepEqual(parseJarvisSlashCommand('/usr/local/bin/node'), { type: 'none' });
  assert.deepEqual(parseJarvisSlashCommand('Explain TCP congestion control'), { type: 'none' });
});

test('filterJarvisCommands ranks prefix matches ahead of substring matches', () => {
  const items = [
    {
      id: '1',
      label: 'Strong Debate Council',
      description: 'Multi-model council',
      category: 'Mode' as const,
      keywords: ['voice'],
    },
    {
      id: '2',
      label: 'Voice Orb',
      description: 'Hands-free speech',
      category: 'Command' as const,
      keywords: ['jarvis'],
    },
  ];
  const ranked = filterJarvisCommands(items, 'voice');
  assert.equal(ranked.length, 2);
  assert.equal(ranked[0].id, '2');
});
