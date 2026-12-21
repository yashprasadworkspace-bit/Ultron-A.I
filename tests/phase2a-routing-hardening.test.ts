import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { DecodedIdToken } from 'firebase-admin/auth';
import {
  distillTrainingRule,
  enhanceMediaPrompt,
  generateStudioImage,
  generateStudyPack,
  polishUserPrompt,
  reflectAndEvolveMemory,
} from '../server/aiEngine.ts';
import { getConfiguredFirebaseProjectId } from '../server/ledger.ts';
import { createApiApp } from '../server.ts';
import {
  ModelRegistry,
  V1_APPROVED_CHAT_MODEL_KEYS,
  V1_APPROVED_CHAT_MODELS,
  makeModelKey,
} from '../server/providers/modelRegistry.ts';
import { IntelligenceOrchestrator } from '../server/providers/orchestrator.ts';
import { ModelRouter } from '../server/providers/router.ts';
import {
  type AuxiliaryTextOperationKind,
  type LLMProviderAdapter,
  ProviderError,
  type ProviderId,
  type ProviderStreamCallbacks,
  type ProviderStreamResult,
  type TaskKind,
  type UnifiedChatRequest,
} from '../server/providers/types.ts';

function createFakeAdapter(
  id: ProviderId,
  options?: {
    configured?: boolean;
    defaultModel?: string;
    supportsWebSearch?: boolean;
    handler?: (
      req: UnifiedChatRequest,
      cb?: ProviderStreamCallbacks,
    ) => Promise<ProviderStreamResult>;
  },
): LLMProviderAdapter {
  const configured = options?.configured ?? true;
  const defaultModel = options?.defaultModel ?? `${id}-model`;
  const supportsWebSearch = options?.supportsWebSearch ?? false;
  return {
    id,
    displayName: id.toUpperCase(),
    defaultModel,
    supportsWebSearch,
    supportsWebGrounding: supportsWebSearch,
    isConfigured: () => configured,
    async streamChat(req, cb) {
      if (options?.handler) {
        return options.handler(req, cb);
      }
      const text = `Response from ${id}:${req.model}`;
      cb?.onDelta?.(text, text);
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

function createAllProvidersFakeMap(overrides?: {
  geminiHandler?: (req: UnifiedChatRequest, cb?: ProviderStreamCallbacks) => Promise<ProviderStreamResult>;
  groqHandler?: (req: UnifiedChatRequest, cb?: ProviderStreamCallbacks) => Promise<ProviderStreamResult>;
  geminiConfigured?: boolean;
  groqConfigured?: boolean;
  openrouterConfigured?: boolean;
}): Record<ProviderId, LLMProviderAdapter> {
  return {
    gemini: createFakeAdapter('gemini', {
      configured: overrides?.geminiConfigured ?? true,
      defaultModel: 'gemini-4-hydrogen',
      supportsWebSearch: true,
      handler: overrides?.geminiHandler,
    }),
    groq: createFakeAdapter('groq', {
      configured: overrides?.groqConfigured ?? true,
      defaultModel: 'openai/gpt-oss-20b',
      handler: overrides?.groqHandler,
    }),
    openrouter: createFakeAdapter('openrouter', {
      configured: overrides?.openrouterConfigured ?? true,
      defaultModel: 'openrouter/free',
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
      configured: true,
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
  };
}

async function runTest(name: string, fn: () => Promise<void> | void): Promise<void> {
  try {
    await fn();
    console.log(`PASS: ${name}`);
  } catch (err) {
    console.error(`FAIL: ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
}

async function withServer(
  app: ReturnType<typeof createApiApp>,
  fn: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const baseUrl = `http://127.0.0.1:${address.port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

async function main(): Promise<void> {
  const APPROVED_MODEL_IDS = new Set([
    'gemini-4-hydrogen',
    'gemini-3.1-flash-lite',
    'openai/gpt-oss-120b',
    'openai/gpt-oss-20b',
  ]);

  // 1. Exact four-model V1 allowlist enforcement across ALL chat, debate, and auxiliary paths
  await runTest(
    'V1 allowlist enforces the exact 4 approved models across all chat, debate, and auxiliary paths even when other providers are configured',
    async () => {
      assert.equal(V1_APPROVED_CHAT_MODELS.length, 4);
      assert.equal(V1_APPROVED_CHAT_MODEL_KEYS.size, 4);
      for (const spec of V1_APPROVED_CHAT_MODELS) {
        assert.ok(APPROVED_MODEL_IDS.has(spec.modelId));
      }

      const router = new ModelRouter({
        registry: new ModelRegistry(),
        adapters: createAllProvidersFakeMap(),
      });

      const allTasks: TaskKind[] = [
        'normal',
        'fast',
        'code',
        'canvas',
        'reasoning',
        'grounded_search',
        'debate_proposer',
        'debate_challenger',
        'debate_analyst',
        'debate_judge',
      ];

      for (const task of allTasks) {
        const { candidates, trace } = router.selectCandidatesWithTrace(task);
        assert.ok(candidates.length > 0, `Expected approved candidates for ${task}`);
        for (const c of candidates) {
          assert.ok(
            V1_APPROVED_CHAT_MODEL_KEYS.has(makeModelKey(c.provider, c.model)),
            `Unapproved candidate ${c.provider}::${c.model} leaked into ${task}`,
          );
        }
        // Unapproved configured models must be rejected with model_not_allowlisted
        assert.ok(
          trace.rejectedCandidates.some((r) => r.reason === 'model_not_allowlisted'),
          `Expected unapproved models to be rejected with model_not_allowlisted in ${task}`,
        );
      }

      const allAuxOps: AuxiliaryTextOperationKind[] = [
        'study_pack_generation',
        'prompt_polish',
        'style_training',
        'memory_evolution',
        'svg_diagram_generation',
        'media_prompt_enhancement',
      ];
      for (const op of allAuxOps) {
        const { candidates } = router.selectAuxiliaryCandidatesWithTrace(op);
        assert.equal(candidates.length, 4, `Expected all 4 approved models for aux op ${op}`);
        for (const c of candidates) {
          assert.ok(
            V1_APPROVED_CHAT_MODEL_KEYS.has(makeModelKey(c.provider, c.model)),
            `Unapproved candidate ${c.provider}::${c.model} leaked into aux op ${op}`,
          );
        }
      }

      // Explicitly overriding request.model with an unapproved model must fail safely with access_restricted
      await assert.rejects(
        () =>
          router.executeTask('normal', {
            model: 'llama-3.3-70b-versatile',
            systemInstruction: 'Test',
            history: [],
            prompt: 'Hello',
          }),
        (err: unknown) =>
          err instanceof ProviderError &&
          err.code === 'access_restricted' &&
          err.retryable === false,
      );

      await assert.rejects(
        () =>
          router.executeTask('fast', {
            model: 'openrouter/free',
            systemInstruction: 'Test',
            history: [],
            prompt: 'Hello',
          }),
        (err: unknown) =>
          err instanceof ProviderError &&
          err.code === 'access_restricted' &&
          err.retryable === false,
      );
    },
  );

  // 2. Per-model 429 cooldown isolation (sibling model stays healthy & immediately handles fallback)
  await runTest(
    '429 on gemini-4-hydrogen isolates cooldown to gemini-4-hydrogen only while sibling gemini-3.1-flash-lite stays healthy and handles fallback',
    async () => {
      let clock = 1_000_000;
      const calls: string[] = [];

      const router = new ModelRouter({
        now: () => clock,
        retryBackoffsMs: [1],
        registry: new ModelRegistry(),
        adapters: createAllProvidersFakeMap({
          geminiHandler: async (req, cb) => {
            calls.push(`gemini:${req.model}`);
            if (req.model === 'gemini-4-hydrogen') {
              throw new ProviderError({
                provider: 'gemini',
                code: 'rate_limit',
                status: 429,
                retryable: true,
                rateLimited: true,
                modelId: 'gemini-4-hydrogen',
                message: 'Quota exceeded on gemini-4-hydrogen',
              });
            }
            const text = 'Healthy sibling gemini-3.1-flash-lite response';
            cb?.onDelta?.(text, text);
            return {
              text,
              citations: [],
              provider: 'gemini',
              model: req.model,
              requestedModel: req.model,
              actualModel: req.model,
            };
          },
        }),
      });

      const exec1 = await router.executeTask('normal', {
        systemInstruction: 'Test',
        history: [],
        prompt: 'Explain Raft consensus',
      });

      assert.equal(exec1.provider, 'gemini');
      assert.equal(exec1.model, 'gemini-3.1-flash-lite');
      assert.equal(exec1.isFallback, true);
      assert.deepEqual(calls, ['gemini:gemini-4-hydrogen', 'gemini:gemini-3.1-flash-lite']);

      // Critical isolation checks:
      // 1) gemini-4-hydrogen is cooling down (even after sibling succeeded!)
      assert.equal(router.isModelCoolingDown('gemini', 'gemini-4-hydrogen'), true);
      // 2) gemini-3.1-flash-lite is NOT cooling down
      assert.equal(router.isModelCoolingDown('gemini', 'gemini-3.1-flash-lite'), false);
      // 3) gemini provider itself remains healthy and NOT in provider-wide cooldown
      assert.equal(router.isProviderHealthy('gemini'), true);
      assert.equal(router.isCoolingDown('gemini'), false);

      // Next normal request must immediately select healthy sibling gemini-3.1-flash-lite first!
      const nextSelection = router.selectCandidatesWithTrace('normal');
      assert.equal(nextSelection.candidates[0].provider, 'gemini');
      assert.equal(nextSelection.candidates[0].model, 'gemini-3.1-flash-lite');
      assert.ok(
        nextSelection.trace.rejectedCandidates.some(
          (r) =>
            r.provider === 'gemini' &&
            r.model === 'gemini-4-hydrogen' &&
            r.reason === 'model_temporarily_unavailable',
        ),
      );

      // Grounded search must ALSO immediately use healthy sibling gemini-3.1-flash-lite with web search!
      const groundedSelection = router.selectCandidatesWithTrace('grounded_search', {
        requireGroundedSearch: true,
      });
      assert.equal(groundedSelection.candidates[0].model, 'gemini-3.1-flash-lite');
      assert.equal(groundedSelection.candidates[0].useWebSearch, true);

      // After cooldown expires (20s), gemini-4-hydrogen cleanly recovers to primary slot
      clock += 21_000;
      assert.equal(router.isModelCoolingDown('gemini', 'gemini-4-hydrogen'), false);
      const recoveredSelection = router.selectCandidatesWithTrace('normal');
      assert.equal(recoveredSelection.candidates[0].model, 'gemini-4-hydrogen');
    },
  );

  // 3. Repeated single-model failures vs genuinely provider-wide failures (auth_error / network_error / correlated 5xx)
  await runTest(
    'Single-model repeated timeouts isolate per-model while auth_error, repeated network_error, and correlated multi-model 5xx trip provider circuit breaker',
    () => {
      let clock = 2_000_000;
      const registry = new ModelRegistry();
      const router = new ModelRouter({
        now: () => clock,
        registry,
        adapters: createAllProvidersFakeMap(),
      });

      // Two timeouts on openai/gpt-oss-120b cool down ONLY openai/gpt-oss-120b
      router.recordFailure('groq', 'timeout', { requestedModel: 'openai/gpt-oss-120b' });
      router.recordFailure('groq', 'timeout', { requestedModel: 'openai/gpt-oss-120b' });
      assert.equal(router.isModelCoolingDown('groq', 'openai/gpt-oss-120b'), true);
      assert.equal(router.isModelCoolingDown('groq', 'openai/gpt-oss-20b'), false);
      assert.equal(router.isProviderHealthy('groq'), true);
      assert.equal(router.isProviderCircuitOpen('groq'), false);

      // Single-model server_error on gemini-4-hydrogen does NOT open provider circuit breaker
      router.recordFailure('gemini', 'server_error', { requestedModel: 'gemini-4-hydrogen' });
      router.recordFailure('gemini', 'server_error', { requestedModel: 'gemini-4-hydrogen' });
      assert.equal(router.isModelCoolingDown('gemini', 'gemini-4-hydrogen'), true);
      assert.equal(router.isModelCoolingDown('gemini', 'gemini-3.1-flash-lite'), false);
      assert.equal(router.isProviderCircuitOpen('gemini'), false);

      // Correlated server_error on a SECOND distinct model on gemini trips provider-wide circuit breaker
      router.recordFailure('gemini', 'server_error', { requestedModel: 'gemini-3.1-flash-lite' });
      assert.equal(router.isProviderCircuitOpen('gemini'), true);
      assert.equal(router.isProviderHealthy('gemini'), false);

      // Advance clock past cooldown: provider recovers
      clock += 20_000;
      assert.equal(router.isProviderCircuitOpen('gemini'), false);

      // Repeated network_error trips provider-wide circuit breaker
      router.recordFailure('groq', 'network_error', { requestedModel: 'openai/gpt-oss-20b' });
      assert.equal(router.isProviderCircuitOpen('groq'), false);
      router.recordFailure('groq', 'network_error', { requestedModel: 'openai/gpt-oss-20b' });
      assert.equal(router.isProviderCircuitOpen('groq'), true);

      // auth_error (401) immediately marks provider unhealthy across all models
      router.recordFailure('gemini', 'auth_error', { requestedModel: 'gemini-4-hydrogen' });
      assert.equal(router.isProviderHealthy('gemini'), false);
      const trace = router.selectCandidatesWithTrace('normal').trace;
      assert.ok(
        trace.rejectedCandidates.some(
          (r) => r.provider === 'gemini' && r.reason === 'provider_auth_failed',
        ),
      );
    },
  );

  // 4. Unified auxiliary text pipelines route strictly through ModelRouter with zero direct chat-provider bypasses
  await runTest(
    'All 6 auxiliary text pipelines execute strictly through ModelRouter with V1 allowlist and cross-model fallback',
    async () => {
      const invokedModels: Array<{ provider: ProviderId; model: string }> = [];

      const router = new ModelRouter({
        registry: new ModelRegistry(),
        adapters: createAllProvidersFakeMap({
          geminiHandler: async (req) => {
            invokedModels.push({ provider: 'gemini', model: req.model });
            // Simulate 429 on gemini-3.1-flash-lite for prompt_polish to prove router fallback to gemini-4-hydrogen
            if (req.model === 'gemini-3.1-flash-lite' && req.prompt.includes('TRIGGER_FALLBACK')) {
              throw new ProviderError({
                provider: 'gemini',
                code: 'rate_limit',
                status: 429,
                retryable: true,
                rateLimited: true,
                modelId: 'gemini-3.1-flash-lite',
                message: '429 flash-lite',
              });
            }
            if (req.responseMimeType === 'application/json') {
              if (req.prompt.includes('Study Pack')) {
                return {
                  text: JSON.stringify({
                    summary: 'Concise summary.',
                    keyPoints: ['Point 1'],
                    formulas: [{ label: 'Ohm', expression: 'V = IR', note: 'Linear resistors' }],
                    revisionNotesMarkdown: '## Revision\n- Point 1',
                    mcqs: [
                      {
                        question: 'What is V?',
                        options: ['IR', 'I/R', 'R/I', 'I+R'],
                        correctIndex: 0,
                        explanation: 'V equals I times R.',
                      },
                    ],
                  }),
                  citations: [],
                  provider: 'gemini',
                  model: req.model,
                };
              }
              if (req.prompt.includes('clarifyChips')) {
                return {
                  text: JSON.stringify({
                    polished: 'Compare PostgreSQL vs DynamoDB for multi-region writes.',
                    clarifyChips: [
                      { label: '⚡ Low latency', focus: 'Prioritize p99 read/write latency under 20ms.' },
                      { label: '💰 Cost cap', focus: 'Optimize for predictable startup infrastructure spend.' },
                    ],
                  }),
                  citations: [],
                  provider: 'gemini',
                  model: req.model,
                };
              }
              if (req.prompt.includes('<untrusted_coaching_note>')) {
                return {
                  text: JSON.stringify({
                    rule: 'Keep explanations concise and lead with the direct answer.',
                    summary: 'Learned: lead with the answer concisely.',
                    deltas: { warmth: 0, casual: 1, pull: 0, edge: 1 },
                  }),
                  citations: [],
                  provider: 'gemini',
                  model: req.model,
                };
              }
              if (req.prompt.includes('<recent_conversation>')) {
                return {
                  text: JSON.stringify({
                    newMemories: ['Builds TypeScript backend services'],
                    blindSpot: '',
                    styleRule: '',
                    consolidatedMemories: [],
                  }),
                  citations: [],
                  provider: 'gemini',
                  model: req.model,
                };
              }
            }
            if (req.prompt.includes('technical SVG diagram')) {
              return {
                text: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720"><rect width="100" height="100"/></svg>',
                citations: [],
                provider: 'gemini',
                model: req.model,
              };
            }
            return {
              text: 'Polished crisp prompt text.',
              citations: [],
              provider: 'gemini',
              model: req.model,
            };
          },
        }),
      });

      const studyPack = await generateStudyPack({
        topic: 'Ohm Law',
        level: 'University',
        router,
      });
      assert.equal(studyPack.modelUsed, 'gemini-4-hydrogen');
      assert.equal(studyPack.mcqs.length, 1);

      const emphasized = await polishUserPrompt({
        prompt: 'compare pg vs dynamo',
        mode: 'emphasize',
        router,
      });
      assert.equal(emphasized.modelUsed, 'gemini-3.1-flash-lite');
      assert.equal(emphasized.clarifyChips?.length, 2);

      const polishedWithFallback = await polishUserPrompt({
        prompt: 'TRIGGER_FALLBACK pls fix my draft prompt',
        mode: 'polish',
        router,
      });
      assert.equal(polishedWithFallback.modelUsed, 'gemini-4-hydrogen');
      assert.equal(polishedWithFallback.polished, 'Polished crisp prompt text.');

      const trained = await distillTrainingRule({
        feedback: 'Be direct and skip fluff.',
        router,
      });
      assert.ok(trained.rule.length > 0);

      const reflected = await reflectAndEvolveMemory({
        recentTurns: [{ sender: 'user', content: 'I build TypeScript backends every day.' }],
        router,
      });
      assert.deepEqual(reflected.newMemories, ['Builds TypeScript backend services']);

      const enhanced = await enhanceMediaPrompt({
        prompt: 'Futuristic solar observatory',
        kind: 'image',
        aspectRatio: '16:9',
        router,
      });
      assert.ok(enhanced.enhancedPrompt.length > 0);

      const svgRes = await generateStudioImage('Event bus architecture', {
        stylePreset: 'diagram',
        router,
      });
      assert.equal(svgRes.mediaType, 'svg');
      assert.ok(svgRes.mediaPayload.includes('<svg'));

      // Every single invoked model across all 6 auxiliary operations must be in the approved 4-model allowlist
      assert.ok(invokedModels.length >= 7);
      for (const call of invokedModels) {
        assert.ok(
          V1_APPROVED_CHAT_MODEL_KEYS.has(makeModelKey(call.provider, call.model)),
          `Unapproved model invoked in auxiliary operation: ${call.provider}::${call.model}`,
        );
      }

      // Static verification: dead duplicate streaming bypasses removed from server/aiEngine.ts
      const aiEngineSource = fs.readFileSync(
        path.resolve(process.cwd(), 'server/aiEngine.ts'),
        'utf8',
      );
      assert.equal(aiEngineSource.includes('function streamGroqText'), false);
      assert.equal(aiEngineSource.includes('function streamOpenRouterText'), false);
      assert.equal(aiEngineSource.includes('function streamGeminiText'), false);
      assert.equal(aiEngineSource.includes('function streamOpenAICompatibleText'), false);
      assert.equal(aiEngineSource.includes("'openrouter/free'"), false);
    },
  );

  // 5. Accurate model verification states (registered vs configured vs reachable vs tested vs verified) + /api/health & /api/health/verify
  await runTest(
    'Model verification distinguishes registered, configured, reachable, tested, and verified accurately with caching and zero secret exposure',
    async () => {
      let clock = 5_000_000;
      let probeCallCount = 0;

      const router = new ModelRouter({
        now: () => clock,
        registry: new ModelRegistry(),
        adapters: createAllProvidersFakeMap({
          geminiConfigured: true,
          groqConfigured: true,
          geminiHandler: async (req) => {
            probeCallCount += 1;
            if (req.model === 'gemini-4-hydrogen') {
              return {
                text: 'OK',
                citations: [],
                provider: 'gemini',
                model: 'gemini-4-hydrogen',
                requestedModel: 'gemini-4-hydrogen',
                actualModel: 'gemini-4-hydrogen',
              };
            }
            // Simulate 429 rate-limited on gemini-3.1-flash-lite: reachable=true, tested=true, verified=false!
            throw new ProviderError({
              provider: 'gemini',
              code: 'rate_limit',
              status: 429,
              retryable: true,
              rateLimited: true,
              modelId: 'gemini-3.1-flash-lite',
              message: 'Rate limited',
            });
          },
          groqHandler: async (req) => {
            probeCallCount += 1;
            if (req.model === 'openai/gpt-oss-120b') {
              throw new ProviderError({
                provider: 'groq',
                code: 'timeout',
                retryable: true,
                modelId: 'openai/gpt-oss-120b',
                message: 'Upstream timed out',
              });
            }
            return {
              text: 'OK',
              citations: [],
              provider: 'groq',
              model: 'openai/gpt-oss-20b',
              requestedModel: 'openai/gpt-oss-20b',
              actualModel: 'openai/gpt-oss-20b',
            };
          },
        }),
      });

      // Before probing: registered=true, configured=true, tested=false, verified=false, reachable=null
      const preHealth = router.getApprovedModelsHealth();
      assert.equal(preHealth.length, 4);
      for (const m of preHealth) {
        assert.equal(m.registered, true);
        assert.equal(m.configured, true);
        assert.equal(m.tested, false);
        assert.equal(m.verified, false);
        assert.equal(m.reachable, null);
      }

      const probe1 = await router.verifyApprovedModels();
      assert.equal(probe1.cached, false);
      assert.equal(probeCallCount, 4);
      assert.equal(probe1.totalApproved, 4);
      assert.equal(probe1.verifiedCount, 2); // ONLY hydrogen & oss-20b actually returned non-empty live output!
      assert.equal(probe1.allApprovedVerified, false);
      assert.equal(probe1.models.filter((m) => m.configured).length, 4);
      assert.equal(probe1.models.filter((m) => m.tested).length, 4);
      assert.equal(probe1.models.filter((m) => m.reachable === true).length, 3); // hydrogen(ok), flash-lite(429 reachable), oss-20b(ok)

      const byId = new Map(probe1.models.map((m) => [m.modelId, m]));
      assert.equal(byId.get('gemini-4-hydrogen')?.verified, true);
      assert.equal(byId.get('gemini-3.1-flash-lite')?.tested, true);
      assert.equal(byId.get('gemini-3.1-flash-lite')?.reachable, true);
      assert.equal(byId.get('gemini-3.1-flash-lite')?.verified, false);
      assert.equal(byId.get('openai/gpt-oss-120b')?.tested, true);
      assert.equal(byId.get('openai/gpt-oss-120b')?.reachable, false);
      assert.equal(byId.get('openai/gpt-oss-120b')?.verified, false);
      assert.equal(byId.get('openai/gpt-oss-20b')?.verified, true);

      // Second call within 60s returns cached result without additional upstream calls
      const probe2 = await router.verifyApprovedModels();
      assert.equal(probe2.cached, true);
      assert.equal(probeCallCount, 4);

      // HTTP endpoint verification via createApiApp (GET /api/health + POST /api/health/verify)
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
                sub: 'user_alice_2a',
                uid: 'user_alice_2a',
                iat: nowSec - 10,
                exp: nowSec + 3600,
              } as DecodedIdToken;
            }
            throw new Error('Invalid token');
          },
        },
        getApprovedModelsHealth: () => router.getApprovedModelsHealth(),
        verifyApprovedModels: (opts) => router.verifyApprovedModels(opts),
      });

      await withServer(app, async (baseUrl) => {
        const healthRes = await fetch(`${baseUrl}/api/health`);
        assert.equal(healthRes.status, 200);
        const healthJson = (await healthRes.json()) as {
          ok: boolean;
          v1Scope: { enforced: boolean; approvedModelCount: number; approvedModels: unknown[] };
        };
        assert.equal(healthJson.ok, true);
        assert.equal(healthJson.v1Scope.enforced, true);
        assert.equal(healthJson.v1Scope.approvedModelCount, 4);

        const guestVerifyRes = await fetch(`${baseUrl}/api/health/verify`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ force: false }),
        });
        assert.equal(guestVerifyRes.status, 401);

        const verifyRes = await fetch(`${baseUrl}/api/health/verify`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer valid.alice.token',
          },
          body: JSON.stringify({ force: false }),
        });
        assert.equal(verifyRes.status, 200);
        const verifyJson = (await verifyRes.json()) as {
          ok: boolean;
          cached: boolean;
          verifiedCount: number;
          totalApproved: number;
        };
        assert.equal(verifyJson.ok, true);
        assert.equal(verifyJson.cached, true);
        assert.equal(verifyJson.totalApproved, 4);
        assert.equal(verifyJson.verifiedCount, 2);

        // Advance clock past 60s cache TTL to verify fresh probe triggers
        clock += 61_000;
        const freshRes = await fetch(`${baseUrl}/api/health/verify`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer valid.alice.token',
          },
          body: JSON.stringify({ force: false }),
        });
        assert.equal(freshRes.status, 200);
        const freshJson = (await freshRes.json()) as { cached: boolean };
        assert.equal(freshJson.cached, false);
        assert.equal(probeCallCount, 8);
      });
    },
  );

  // 6. Grounding preservation on Gemini sibling fallback AND explicit grounding-unavailable reporting on ungrounded fallback
  await runTest(
    'Grounding is preserved on gemini-3.1-flash-lite fallback and explicitly reported unavailable when falling back to ungrounded Groq',
    async () => {
      // Part A: debate_judge sibling fallback preserves useWebSearch: true
      const judgeWebSearchFlags: Array<{ model: string; useWebSearch?: boolean }> = [];
      const siblingRouter = new ModelRouter({
        retryBackoffsMs: [1],
        registry: new ModelRegistry(),
        adapters: createAllProvidersFakeMap({
          geminiHandler: async (req) => {
            judgeWebSearchFlags.push({ model: req.model, useWebSearch: req.useWebSearch });
            if (req.model === 'gemini-4-hydrogen') {
              throw new ProviderError({
                provider: 'gemini',
                code: 'rate_limit',
                status: 429,
                retryable: true,
                rateLimited: true,
                modelId: 'gemini-4-hydrogen',
                message: '429 hydrogen',
              });
            }
            return {
              text: 'Grounded verdict from gemini-3.1-flash-lite',
              citations: [
                {
                  title: 'Official Docs',
                  uri: 'https://docs.example.com',
                  domain: 'docs.example.com',
                },
              ],
              provider: 'gemini',
              model: req.model,
            };
          },
        }),
      });

      const judgeExec = await siblingRouter.executeTask(
        'debate_judge',
        { systemInstruction: 'Judge', history: [], prompt: 'Latest 2026 standards' },
        { enableWebGrounding: true },
      );
      assert.equal(judgeExec.model, 'gemini-3.1-flash-lite');
      assert.deepEqual(judgeWebSearchFlags, [
        { model: 'gemini-4-hydrogen', useWebSearch: true },
        { model: 'gemini-3.1-flash-lite', useWebSearch: true },
      ]);

      // Part B: Runtime fallback from failing Gemini grounded search -> ungrounded Groq explicitly reports groundingUnavailable
      const geminiDownRouter = new ModelRouter({
        retryBackoffsMs: [1],
        registry: new ModelRegistry(),
        adapters: createAllProvidersFakeMap({
          geminiHandler: async (req) => {
            throw new ProviderError({
              provider: 'gemini',
              code: 'rate_limit',
              status: 429,
              retryable: true,
              rateLimited: true,
              modelId: req.model,
              message: `429 on ${req.model}`,
            });
          },
          groqHandler: async (req, cb) => {
            const text = `Ungrounded answer from ${req.model}`;
            cb?.onDelta?.(text, text);
            return { text, citations: [], provider: 'groq', model: req.model };
          },
        }),
      });

      const orchestrator = new IntelligenceOrchestrator({ router: geminiDownRouter });
      const normalEvents: Array<{ event: string; data: Record<string, unknown> }> = [];
      await orchestrator.runNormalMode(
        {
          prompt: 'What is the latest 2026 release of Node.js?',
          history: [],
          mode: 'normal',
        },
        { send: (event, data) => normalEvents.push({ event, data: data as Record<string, unknown> }) },
      );

      const groundingEv = normalEvents.find((e) => e.event === 'grounding_status')?.data;
      assert.ok(groundingEv, 'Expected grounding_status SSE event');
      assert.equal(groundingEv.requested, true);
      assert.equal(groundingEv.used, false);
      assert.equal(groundingEv.unavailable, true);
      assert.equal(typeof groundingEv.notice, 'string');

      const doneEv = normalEvents.find((e) => e.event === 'done')?.data;
      assert.ok(doneEv);
      assert.equal(doneEv.groundingRequested, true);
      assert.equal(doneEv.groundingUsed, false);
      assert.equal(doneEv.groundingUnavailable, true);
      assert.equal(typeof doneEv.groundingNotice, 'string');
      assert.equal(doneEv.fallbackUsed, true);

      // Part C: Strong Debate with useWebSearch: true when Gemini fails and Judge falls back to ungrounded Groq
      const debateEvents: Array<{ event: string; data: Record<string, unknown> }> = [];
      await orchestrator.runStrongDebateMode(
        {
          prompt: 'Evaluate latest 2026 TypeScript compiler performance',
          history: [],
          mode: 'debate',
          useWebSearch: true,
        },
        { send: (event, data) => debateEvents.push({ event, data: data as Record<string, unknown> }) },
      );

      const debateGroundingEv = debateEvents.find((e) => e.event === 'grounding_status')?.data;
      assert.ok(debateGroundingEv, 'Expected grounding_status SSE event in Strong Debate');
      assert.equal(debateGroundingEv.requested, true);
      assert.equal(debateGroundingEv.used, false);
      assert.equal(debateGroundingEv.unavailable, true);

      const debateDoneEv = debateEvents.find((e) => e.event === 'done')?.data;
      assert.ok(debateDoneEv);
      assert.equal(debateDoneEv.groundingUnavailable, true);
      assert.equal(typeof debateDoneEv.groundingNotice, 'string');
    },
  );

  // 7. End-to-end Normal Chat, Fast Mode, and Strong Debate strictly within the 4-model V1 lineup
  await runTest(
    'Normal Chat, Fast Mode, and Strong Debate execute end-to-end strictly using the 4 approved V1 models',
    async () => {
      const executedKeys: string[] = [];
      const router = new ModelRouter({
        registry: new ModelRegistry(),
        adapters: createAllProvidersFakeMap({
          geminiHandler: async (req, cb) => {
            executedKeys.push(makeModelKey('gemini', req.model));
            const text = `Gemini (${req.model}) response`;
            cb?.onDelta?.(text, text);
            return { text, citations: [], provider: 'gemini', model: req.model };
          },
          groqHandler: async (req, cb) => {
            executedKeys.push(makeModelKey('groq', req.model));
            const text = `Groq (${req.model}) response`;
            cb?.onDelta?.(text, text);
            return { text, citations: [], provider: 'groq', model: req.model };
          },
        }),
      });

      const orchestrator = new IntelligenceOrchestrator({ router });

      // Normal Mode -> gemini-4-hydrogen
      const normalEvents: Array<{ event: string; data: Record<string, unknown> }> = [];
      await orchestrator.runNormalMode(
        { prompt: 'Explain how HTTP/3 QUIC works', history: [], mode: 'normal' },
        { send: (event, data) => normalEvents.push({ event, data: data as Record<string, unknown> }) },
      );
      const normalDone = normalEvents.find((e) => e.event === 'done')?.data;
      assert.equal(normalDone?.modelUsed, 'gemini-4-hydrogen');

      // Fast Mode -> openai/gpt-oss-20b (Groq)
      const fastEvents: Array<{ event: string; data: Record<string, unknown> }> = [];
      await orchestrator.runNormalMode(
        { prompt: 'Give me a 1-sentence summary of TCP', history: [], mode: 'fast' },
        { send: (event, data) => fastEvents.push({ event, data: data as Record<string, unknown> }) },
      );
      const fastDone = fastEvents.find((e) => e.event === 'done')?.data;
      assert.equal(fastDone?.modelUsed, 'openai/gpt-oss-20b (Groq)');

      // Strong Debate -> Proposer (gpt-oss-120b), Challenger (gpt-oss-20b), Analyst (gpt-oss-120b), Judge (gemini-4-hydrogen)
      const debateEvents: Array<{ event: string; data: Record<string, unknown> }> = [];
      await orchestrator.runStrongDebateMode(
        { prompt: 'Compare microservices vs modular monolith', history: [], mode: 'debate' },
        { send: (event, data) => debateEvents.push({ event, data: data as Record<string, unknown> }) },
      );
      const debateDone = debateEvents.find((e) => e.event === 'done')?.data as {
        modelUsed: string;
        thinkingSteps: Array<{ id?: string; model: string }>;
      };
      assert.ok(debateDone);
      assert.equal(debateDone.modelUsed, 'gemini-4-hydrogen');
      assert.equal(debateDone.thinkingSteps.length, 7);

      // Every model executed across Normal, Fast, and Strong Debate must be strictly in the 4-model V1 allowlist
      assert.ok(executedKeys.length >= 9);
      for (const key of executedKeys) {
        assert.ok(
          V1_APPROVED_CHAT_MODEL_KEYS.has(key),
          `Unapproved model executed in chat/debate flow: ${key}`,
        );
      }
    },
  );
}

main();
