import assert from 'node:assert/strict';
import type http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { DecodedIdToken } from 'firebase-admin/auth';
import {
  buildAdaptiveSystemInstruction,
  reflectAndEvolveMemory,
} from '../server/aiEngine.ts';
import { getConfiguredFirebaseProjectId } from '../server/ledger.ts';
import {
  IntelligenceOrchestrator,
  shouldRunDebateCrossExamination,
  truncateDebateExcerpt,
} from '../server/providers/orchestrator.ts';
import {
  V1_APPROVED_CHAT_MODEL_KEYS,
  makeModelKey,
} from '../server/providers/modelRegistry.ts';
import { ModelRouter } from '../server/providers/router.ts';
import {
  ProviderError,
  type LLMProviderAdapter,
  type ProviderId,
  type ProviderStreamResult,
  type UnifiedChatRequest,
} from '../server/providers/types.ts';
import { createApiApp } from '../server.ts';

function createFakeAdapter(
  id: ProviderId,
  options: {
    configured?: boolean;
    defaultModel?: string;
    supportsWebSearch?: boolean;
    supportsVision?: boolean;
    handler?: (
      req: UnifiedChatRequest,
      emitDelta: (chunk: string) => void,
    ) => Promise<Partial<ProviderStreamResult> | string>;
  } = {},
): LLMProviderAdapter {
  const defaultModel = options.defaultModel ?? `${id}-default`;
  return {
    id,
    displayName: id.toUpperCase(),
    defaultModel,
    supportsWebSearch: options.supportsWebSearch ?? false,
    supportsWebGrounding: options.supportsWebSearch ?? false,
    isConfigured: () => options.configured ?? true,
    async streamChat(req, callbacks) {
      const model = req.model || defaultModel;
      let text = '';
      let citations: ProviderStreamResult['citations'] = [];

      if (options.handler) {
        const out = await options.handler(req, (chunk) => {
          text += chunk;
          callbacks?.onDelta?.(chunk, text);
        });
        if (typeof out === 'string') {
          if (!text) {
            text = out;
            callbacks?.onDelta?.(out, text);
          }
        } else if (out) {
          if (out.text && !text) {
            text = out.text;
            callbacks?.onDelta?.(out.text, text);
          }
          if (out.citations) {
            citations = out.citations;
            callbacks?.onCitations?.(citations);
          }
        }
      } else {
        text = `[${id}:${model}] concise analytical response`;
        callbacks?.onDelta?.(text, text);
      }

      return {
        text,
        provider: id,
        model,
        requestedModel: model,
        actualModel: model,
        citations,
        ...(options.supportsWebSearch && req.useWebSearch ? { searchExecuted: true } : {}),
        latencyMs: 5,
      };
    },
  };
}

function buildV1Adapters(overrides: Partial<Record<ProviderId, LLMProviderAdapter>> = {}) {
  return {
    gemini: createFakeAdapter('gemini', {
      defaultModel: 'gemini-4-hydrogen',
      supportsWebSearch: true,
      supportsVision: true,
    }),
    groq: createFakeAdapter('groq', {
      defaultModel: 'openai/gpt-oss-20b',
      supportsWebSearch: false,
    }),
    openai: createFakeAdapter('openai', { configured: false }),
    anthropic: createFakeAdapter('anthropic', { configured: false }),
    deepseek: createFakeAdapter('deepseek', { configured: false }),
    grok: createFakeAdapter('grok', { configured: false }),
    perplexity: createFakeAdapter('perplexity', { configured: false }),
    openrouter: createFakeAdapter('openrouter', { configured: false }),
    ...overrides,
  };
}

async function startTestServer(
  customDeps: Parameters<typeof createApiApp>[0] = {},
): Promise<{ server: http.Server; baseUrl: string }> {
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
            sub: 'user_alice_2b',
            uid: 'user_alice_2b',
            iat: nowSec - 10,
            exp: nowSec + 3600,
          } as DecodedIdToken;
        }
        throw new Error('Invalid token');
      },
    },
    ...customDeps,
  });
  const server = await new Promise<http.Server>((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });
  const addr = server.address() as AddressInfo;
  return { server, baseUrl: `http://127.0.0.1:${addr.port}` };
}

async function stopTestServer(server: http.Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
}

async function runTests() {
  let passed = 0;
  let failed = 0;

  async function test(name: string, fn: () => Promise<void> | void) {
    try {
      await fn();
      passed += 1;
      console.log(`  PASS: ${name}`);
    } catch (err) {
      failed += 1;
      console.error(`  FAIL: ${name}`);
      console.error(err);
    }
  }

  console.log('\n=== ULTRON Phase 2B Strong Debate Improvement Regression Suite ===\n');

  await test('1. Debate system prompt has ZERO Mentor contamination, goal-card, or clarify-card examples while preserving security boundaries and Normal mode', () => {
    const sharedPayload = {
      prompt: 'Compare Postgres vs MongoDB for multi-tenant SaaS',
      history: [],
      roleName: 'Principal Architect',
      roleRules: 'Focus on durability, operational simplicity, and tenant isolation.',
      personalIntelligence: {
        interests: 'Distributed systems',
        preferredTone: 'Direct',
        memories: ['[PINNED] Prefer PostgreSQL over bespoke datastores'],
      },
      skills: [{ name: 'sql-perf', content: 'Always analyze query plans before indexing.' }],
      attachments: [{ name: 'spec.txt', content: 'Tenant SLA: 99.95%', type: 'file' as const }],
    };

    const debateCtx = buildAdaptiveSystemInstruction(
      { ...sharedPayload, mode: 'debate' },
      { isDebateMode: true, enableWebGrounding: true },
    );
    const normalCtx = buildAdaptiveSystemInstruction(
      { ...sharedPayload, mode: 'normal' },
      { enableWebGrounding: true },
    );

    // Zero Mentor few-shot / card contamination in Debate mode
    assert.equal(debateCtx.systemInstruction.includes(':::goal-card'), false);
    assert.equal(debateCtx.systemInstruction.includes(':::clarify-card'), false);
    assert.equal(debateCtx.systemInstruction.includes('<voice_calibration_examples>'), false);
    assert.equal(debateCtx.systemInstruction.includes('Human Mentor voice'), false);
    assert.equal(debateCtx.systemInstruction.includes('natural mentor voice'), false);
    assert.equal(debateCtx.systemInstruction.includes('SAVAGE WIT'), false);

    // Security boundaries & custom role preserved in Debate mode
    assert.ok(debateCtx.systemInstruction.includes('<untrusted_user_memory>'));
    assert.ok(debateCtx.systemInstruction.includes('<untrusted_skill_reference'));
    assert.ok(debateCtx.systemInstruction.includes('SECURITY BOUNDARY FOR EXTERNAL WEBPAGES'));
    assert.ok(debateCtx.systemInstruction.includes('Principal Architect'));

    // Significant token savings vs Normal Mentor prompt (>1,000 tokens saved per call)
    const tokenSavings =
      normalCtx.budgetReport.estimatedContextTokens -
      debateCtx.budgetReport.estimatedContextTokens;
    assert.ok(
      tokenSavings >= 1000,
      `Expected >=1000 input token savings in Debate mode, got ${tokenSavings}`,
    );

    // Normal mode still preserves Mentor voice & structured cards intact
    assert.ok(normalCtx.systemInstruction.includes(':::goal-card'));
    assert.ok(normalCtx.systemInstruction.includes(':::clarify-card'));
    assert.ok(normalCtx.systemInstruction.includes('<voice_calibration_examples>'));
  });

  await test('2. All four distinct approved V1 models take distinct specialist seats in Strong Debate', async () => {
    const seatCalls: Array<{
      taskKind?: string;
      provider: ProviderId;
      model: string;
      historyLen: number;
      maxTokens?: number;
      systemInstruction: string;
      prompt: string;
    }> = [];

    const recordHandler = (provider: ProviderId) => async (req: UnifiedChatRequest) => {
      seatCalls.push({
        taskKind: req.taskKind,
        provider,
        model: req.model || 'unknown',
        historyLen: req.history.length,
        maxTokens: req.maxTokens,
        systemInstruction: req.systemInstruction,
        prompt: req.prompt,
      });
      return `[${provider}:${req.model}] crisp argument for ${req.taskKind}`;
    };

    const router = new ModelRouter({
      adapters: buildV1Adapters({
        gemini: createFakeAdapter('gemini', {
          defaultModel: 'gemini-4-hydrogen',
          supportsWebSearch: true,
          handler: recordHandler('gemini'),
        }),
        groq: createFakeAdapter('groq', {
          defaultModel: 'openai/gpt-oss-20b',
          supportsWebSearch: false,
          handler: recordHandler('groq'),
        }),
      }),
    });

    const orchestrator = new IntelligenceOrchestrator({
      router,
      buildAdaptiveContext: (payload, opts) =>
        buildAdaptiveSystemInstruction(payload, opts),
    });

    const events: Array<{ event: string; data: Record<string, unknown> }> = [];
    await orchestrator.runStrongDebateMode(
      {
        prompt: 'Compare Postgres vs MongoDB for multi-tenant SaaS',
        history: [
          { sender: 'user', content: 'Turn 1' },
          { sender: 'assistant', content: 'Reply 1' },
          { sender: 'user', content: 'Turn 2' },
          { sender: 'assistant', content: 'Reply 2' },
          { sender: 'user', content: 'Turn 3' },
          { sender: 'assistant', content: 'Reply 3' },
        ],
        mode: 'debate',
      },
      { send: (event, data) => events.push({ event, data: data as Record<string, unknown> }) },
    );

    const done = events.find((e) => e.event === 'done')?.data as {
      debateRounds: number;
      thinkingSteps: Array<{
        turnId?: string;
        id?: string;
        provider?: ProviderId;
        actualModel?: string;
      }>;
    };

    assert.ok(done);
    assert.equal(done.debateRounds, 2);
    assert.equal(done.thinkingSteps.length, 7);

    const byTurn = new Map(done.thinkingSteps.map((s) => [s.turnId, s]));
    assert.equal(byTurn.get('r1-logic')?.actualModel, 'openai/gpt-oss-120b');
    assert.equal(byTurn.get('r1-challenger')?.actualModel, 'openai/gpt-oss-20b');
    assert.equal(byTurn.get('r1-verifier')?.actualModel, 'gemini-3.1-flash-lite');
    assert.equal(byTurn.get('judge-verdict')?.actualModel, 'gemini-4-hydrogen');

    // Verify all 4 distinct approved V1 models were used, and zero unapproved models
    const distinctModels = new Set(seatCalls.map((c) => makeModelKey(c.provider, c.model)));
    assert.equal(distinctModels.size, 4);
    for (const key of distinctModels) {
      assert.ok(V1_APPROVED_CHAT_MODEL_KEYS.has(key), `Unapproved model: ${key}`);
    }

    // Verify token optimizations:
    // - R1 history capped to 4 turns; R2 history is 0 (no duplicate history re-sent)
    // - Specialist system instructions omit Mentor cards AND omit Final Format Check bloat
    // - Specialist calls carry bounded maxTokens
    const r1Calls = seatCalls.slice(0, 3);
    const r2Calls = seatCalls.slice(3, 6);
    for (const c of r1Calls) {
      assert.ok(c.historyLen <= 4, `Expected R1 history <= 4, got ${c.historyLen}`);
      assert.equal(c.maxTokens, 700);
      assert.equal(c.systemInstruction.includes(':::goal-card'), false);
      assert.equal(c.systemInstruction.includes('FINAL FORMAT CHECK FOR THIS TURN'), false);
    }
    for (const c of r2Calls) {
      assert.equal(c.historyLen, 0, 'Round 2 must not re-send conversation history');
      assert.equal(c.maxTokens, 480);
      assert.equal(c.systemInstruction.includes(':::clarify-card'), false);
    }
  });

  await test('3. Adaptive Round 2 saves 3 LLM calls on concise single-concept prompts and skips R2 when <2 R1 seats succeed', async () => {
    assert.equal(
      shouldRunDebateCrossExamination({ prompt: 'What is a Bloom filter?' }, 3, 0),
      false,
    );
    assert.equal(
      shouldRunDebateCrossExamination(
        { prompt: 'Compare Postgres vs MongoDB for multi-tenant SaaS' },
        3,
        0,
      ),
      true,
    );
    assert.equal(
      shouldRunDebateCrossExamination(
        { prompt: 'Compare Postgres vs MongoDB for multi-tenant SaaS' },
        1,
        0,
      ),
      false,
    );

    // 3a. Concise single-concept prompt -> 4 LLM calls (3 R1 + 1 Judge), debateRounds === 1
    let conciseCalls = 0;
    const conciseRouter = new ModelRouter({
      adapters: buildV1Adapters({
        gemini: createFakeAdapter('gemini', {
          defaultModel: 'gemini-4-hydrogen',
          supportsWebSearch: true,
          handler: async () => {
            conciseCalls += 1;
            return 'Concise grounded explanation.';
          },
        }),
        groq: createFakeAdapter('groq', {
          defaultModel: 'openai/gpt-oss-20b',
          handler: async () => {
            conciseCalls += 1;
            return 'Concise specialist point.';
          },
        }),
      }),
    });

    const conciseOrch = new IntelligenceOrchestrator({ router: conciseRouter });
    const conciseEvents: Array<{ event: string; data: Record<string, unknown> }> = [];
    await conciseOrch.runStrongDebateMode(
      { prompt: 'What is a Bloom filter?', history: [], mode: 'debate' },
      { send: (e, d) => conciseEvents.push({ event: e, data: d as Record<string, unknown> }) },
    );

    const conciseDone = conciseEvents.find((e) => e.event === 'done')?.data as {
      debateRounds: number;
      thinkingSteps: unknown[];
    };
    assert.equal(conciseCalls, 4);
    assert.equal(conciseDone.debateRounds, 1);
    assert.equal(conciseDone.thinkingSteps.length, 4);

    // 3b. Majority R1 failure (<2 active seats) -> skips Round 2 completely (no wasted R2 calls)
    let r2Attempted = false;
    const degradedRouter = new ModelRouter({
      retryBackoffsMs: [0],
      adapters: buildV1Adapters({
        gemini: createFakeAdapter('gemini', {
          defaultModel: 'gemini-4-hydrogen',
          supportsWebSearch: true,
          handler: async (req) => {
            if (req.prompt.includes('ROUND 1 COUNCIL POSITIONS')) {
              r2Attempted = true;
            }
            if (req.taskKind === 'debate_proposer' || req.taskKind === 'debate_challenger') {
              throw new ProviderError({
                provider: 'gemini',
                code: 'server_error',
                retryable: false,
                message: 'Temporary failure',
              });
            }
            return 'Verified synthesis from remaining healthy seat.';
          },
        }),
        groq: createFakeAdapter('groq', {
          defaultModel: 'openai/gpt-oss-20b',
          handler: async (req) => {
            if (req.prompt.includes('ROUND 1 COUNCIL POSITIONS')) {
              r2Attempted = true;
            }
            if (req.taskKind === 'debate_proposer' || req.taskKind === 'debate_challenger') {
              throw new ProviderError({
                provider: 'groq',
                code: 'server_error',
                retryable: false,
                message: 'Temporary failure',
              });
            }
            return 'Groq fallback output.';
          },
        }),
      }),
    });

    const degradedOrch = new IntelligenceOrchestrator({ router: degradedRouter });
    const degradedEvents: Array<{ event: string; data: Record<string, unknown> }> = [];
    await degradedOrch.runStrongDebateMode(
      { prompt: 'Compare microservices vs modular monolith', history: [], mode: 'debate' },
      { send: (e, d) => degradedEvents.push({ event: e, data: d as Record<string, unknown> }) },
    );

    const degradedDone = degradedEvents.find((e) => e.event === 'done')?.data as {
      debateRounds: number;
      thinkingSteps: unknown[];
    };
    assert.equal(r2Attempted, false, 'Round 2 must be skipped when <2 Round 1 seats succeeded');
    assert.equal(degradedDone.debateRounds, 1);
    assert.equal(degradedDone.thinkingSteps.length, 4);

    // 3c. Excerpt truncation caps overly verbose specialist outputs cleanly
    const longText = 'A'.repeat(2500);
    const truncated = truncateDebateExcerpt(longText, 1200);
    assert.ok(truncated.length <= 1200);
    assert.ok(truncated.endsWith('…[truncated]'));
  });

  await test('4. Judge fallback preserves web grounding on gemini-3.1-flash-lite and explicitly reports ungrounded Groq fallback without poisoning web_search telemetry', async () => {
    // 4a. Primary Judge (gemini-4-hydrogen) hits 429 -> falls back to gemini-3.1-flash-lite WITH useWebSearch: true
    let judgeFallbackSawWebSearch = false;
    const groundedFallbackRouter = new ModelRouter({
      retryBackoffsMs: [0],
      adapters: buildV1Adapters({
        gemini: createFakeAdapter('gemini', {
          defaultModel: 'gemini-4-hydrogen',
          supportsWebSearch: true,
          handler: async (req) => {
            if (req.taskKind === 'debate_judge' && req.model === 'gemini-4-hydrogen') {
              throw new ProviderError({
                provider: 'gemini',
                code: 'rate_limit',
                status: 429,
                retryable: true,
                rateLimited: true,
                message: '429 rate limited on gemini-4-hydrogen',
              });
            }
            if (req.taskKind === 'debate_judge' && req.model === 'gemini-3.1-flash-lite') {
              judgeFallbackSawWebSearch = Boolean(req.useWebSearch);
              return {
                text: 'Grounded fallback verdict from gemini-3.1-flash-lite.',
                citations: [
                  {
                    title: 'Official Docs',
                    uri: 'https://example.com/docs',
                    domain: 'example.com',
                  },
                ],
              };
            }
            return 'Verified grounded check.';
          },
        }),
        groq: createFakeAdapter('groq', {
          defaultModel: 'openai/gpt-oss-20b',
          supportsWebSearch: false,
        }),
      }),
    });

    const groundedOrch = new IntelligenceOrchestrator({ router: groundedFallbackRouter });
    const groundedEvents: Array<{ event: string; data: Record<string, unknown> }> = [];
    await groundedOrch.runStrongDebateMode(
      {
        prompt: 'What is the latest stable Node.js LTS version?',
        history: [],
        mode: 'debate',
        useWebSearch: true,
      },
      { send: (e, d) => groundedEvents.push({ event: e, data: d as Record<string, unknown> }) },
    );

    const groundedDone = groundedEvents.find((e) => e.event === 'done')?.data as {
      actualModel: string;
      groundingRequested: boolean;
      groundingUsed: boolean;
      groundingUnavailable: boolean;
      citations: Array<{ uri: string }>;
    };
    assert.equal(judgeFallbackSawWebSearch, true);
    assert.equal(groundedDone.actualModel, 'gemini-3.1-flash-lite');
    assert.equal(groundedDone.groundingRequested, true);
    assert.equal(groundedDone.groundingUsed, true);
    assert.equal(groundedDone.groundingUnavailable, false);
    assert.equal(groundedDone.citations.length, 1);

    // 4b. Both Gemini models fail across Verifier & Judge -> falls back to Groq ungrounded + explicit grounding_status notice + NO false web_search telemetry on Groq
    let groqReceivedWebSearchFlag = false;
    const ungroundedFallbackRouter = new ModelRouter({
      retryBackoffsMs: [0],
      adapters: buildV1Adapters({
        gemini: createFakeAdapter('gemini', {
          defaultModel: 'gemini-4-hydrogen',
          supportsWebSearch: true,
          handler: async () => {
            throw new ProviderError({
              provider: 'gemini',
              code: 'server_error',
              status: 503,
              retryable: false,
              message: 'Gemini temporarily unavailable',
            });
          },
        }),
        groq: createFakeAdapter('groq', {
          defaultModel: 'openai/gpt-oss-20b',
          supportsWebSearch: false,
          handler: async (req) => {
            if (req.useWebSearch) {
              groqReceivedWebSearchFlag = true;
            }
            return `Ungrounded Groq synthesis (${req.model}).`;
          },
        }),
      }),
    });

    const ungroundedOrch = new IntelligenceOrchestrator({ router: ungroundedFallbackRouter });
    const ungroundedEvents: Array<{ event: string; data: Record<string, unknown> }> = [];
    await ungroundedOrch.runStrongDebateMode(
      {
        prompt: 'What is the latest stable Node.js LTS version?',
        history: [],
        mode: 'debate',
        useWebSearch: true,
      },
      { send: (e, d) => ungroundedEvents.push({ event: e, data: d as Record<string, unknown> }) },
    );

    const groundingEv = ungroundedEvents.find((e) => e.event === 'grounding_status')?.data as {
      requested: boolean;
      used: boolean;
      unavailable: boolean;
      notice?: string;
    };
    const ungroundedDone = ungroundedEvents.find((e) => e.event === 'done')?.data as {
      actualModel: string;
      groundingRequested: boolean;
      groundingUsed: boolean;
      groundingUnavailable: boolean;
      groundingNotice?: string;
    };

    assert.equal(groqReceivedWebSearchFlag, false, 'Ungrounded Groq adapter must never receive useWebSearch: true');
    assert.equal(ungroundedDone.actualModel, 'openai/gpt-oss-120b');
    assert.equal(groundingEv?.requested, true);
    assert.equal(groundingEv?.used, false);
    assert.equal(groundingEv?.unavailable, true);
    assert.ok((groundingEv?.notice || '').toLowerCase().includes('unavailable'));
    assert.equal(ungroundedDone.groundingUnavailable, true);
    assert.ok((ungroundedDone.groundingNotice || '').length > 10);

    // Ensure Groq was NOT falsely verified for web_search in router telemetry
    const groqEntry = ungroundedFallbackRouter
      .getRegistry()
      .getModelById('openai/gpt-oss-120b', 'groq');
    assert.notEqual(groqEntry?.verifiedCapabilities.web_search, 'verified');
  });

  await test('5. Unnecessary automatic memory-evolution LLM calls are prevented during Debate while preserving auth & >30 consolidation', async () => {
    let llmCallCount = 0;
    const router = new ModelRouter({
      adapters: buildV1Adapters({
        gemini: createFakeAdapter('gemini', {
          defaultModel: 'gemini-4-hydrogen',
          handler: async () => {
            llmCallCount += 1;
            return JSON.stringify({
              newMemories: ['Prefers Postgres'],
              blindSpot: '',
              styleRule: '',
              consolidatedMemories: Array.from({ length: 12 }, (_, i) => `Consolidated item ${i + 1}`),
            });
          },
        }),
        groq: createFakeAdapter('groq', {
          defaultModel: 'openai/gpt-oss-20b',
          handler: async () => {
            llmCallCount += 1;
            return JSON.stringify({
              newMemories: ['Prefers Postgres'],
              blindSpot: '',
              styleRule: '',
              consolidatedMemories: [],
            });
          },
        }),
      }),
    });

    // 5a. Direct call with mode='debate' and <=30 memories -> skipped, 0 LLM calls
    const skippedDebate = await reflectAndEvolveMemory({
      mode: 'debate',
      recentTurns: [
        { sender: 'user', content: 'Compare Postgres vs MongoDB' },
        { sender: 'assistant', content: 'Postgres wins for relational multi-tenant workloads.' },
      ],
      existingMemories: ['Uses TypeScript'],
      verdictExcerpt: 'Postgres wins.',
      router,
    });
    assert.equal(skippedDebate.modelUsed, 'skipped');
    assert.deepEqual(skippedDebate.newMemories, []);
    assert.equal(llmCallCount, 0);

    // 5b. HTTP /api/evolve-memory with mode='debate' and <=30 memories -> skipped, 0 handler calls, AND invalid auth still 401
    let depInvocations = 0;
    const srv = await startTestServer({
      reflectAndEvolveMemory: async (params) => {
        depInvocations += 1;
        return reflectAndEvolveMemory({ ...params, router });
      },
    });
    try {
      const badAuthRes = await fetch(`${srv.baseUrl}/api/evolve-memory`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer invalid.forged.token',
        },
        body: JSON.stringify({
          mode: 'debate',
          recentTurns: [{ sender: 'user', content: 'Compare A vs B' }],
          existingMemories: ['Memory 1'],
        }),
      });
      assert.equal(badAuthRes.status, 401, 'Invalid auth must still fail closed with 401 before Debate skip');

      const guestRes = await fetch(`${srv.baseUrl}/api/evolve-memory`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'debate',
          recentTurns: [{ sender: 'user', content: 'Compare A vs B' }],
          existingMemories: ['Memory 1'],
        }),
      });
      assert.equal(guestRes.status, 401, 'Unauthenticated guest must fail closed with 401');

      const debateRes = await fetch(`${srv.baseUrl}/api/evolve-memory`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer valid.alice.token',
        },
        body: JSON.stringify({
          mode: 'debate',
          recentTurns: [{ sender: 'user', content: 'Compare A vs B' }],
          existingMemories: ['Memory 1', 'Memory 2'],
          verdictExcerpt: 'Verdict summary',
        }),
      });
      assert.equal(debateRes.status, 200);
      const debateJson = (await debateRes.json()) as { modelUsed: string; newMemories: string[] };
      assert.equal(debateJson.modelUsed, 'skipped');
      assert.deepEqual(debateJson.newMemories, []);
      assert.equal(depInvocations, 0, 'Debate mode <=30 memories must short-circuit without invoking LLM reflection');

      // 5c. Consolidation (>30 visible memories) STILL executes even if mode='debate'
      const manyMemories = Array.from({ length: 32 }, (_, i) => `User preference note #${i + 1}`);
      const consolidateRes = await fetch(`${srv.baseUrl}/api/evolve-memory`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer valid.alice.token',
        },
        body: JSON.stringify({
          mode: 'debate',
          recentTurns: [{ sender: 'user', content: 'Compare A vs B' }],
          existingMemories: manyMemories,
        }),
      });
      assert.equal(consolidateRes.status, 200);
      const consolidateJson = (await consolidateRes.json()) as {
        didConsolidate: boolean;
        modelUsed: string;
      };
      assert.equal(depInvocations, 1);
      assert.equal(consolidateJson.didConsolidate, true);
      assert.notEqual(consolidateJson.modelUsed, 'skipped');
    } finally {
      await stopTestServer(srv.server);
    }
  });

  await test('6. Per-seat timeout, mid-debate AbortSignal cancellation, abortable retry backoff, and closed SSE writer safety', async () => {
    // 6a. Hanging specialist seat is bounded by debateSeatTimeoutMs while other seats + Judge succeed
    const timeoutRouter = new ModelRouter({
      retryBackoffsMs: [0],
      adapters: buildV1Adapters({
        gemini: createFakeAdapter('gemini', {
          defaultModel: 'gemini-4-hydrogen',
          supportsWebSearch: true,
          handler: async (req) => {
            if (req.taskKind === 'debate_challenger') {
              await new Promise<void>((_, reject) => {
                req.signal?.addEventListener('abort', () => reject(new Error('aborted')), {
                  once: true,
                });
              });
            }
            return `Fast response from ${req.model}`;
          },
        }),
        groq: createFakeAdapter('groq', {
          defaultModel: 'openai/gpt-oss-20b',
          handler: async (req) => {
            if (req.taskKind === 'debate_challenger') {
              await new Promise<void>((_, reject) => {
                req.signal?.addEventListener('abort', () => reject(new Error('aborted')), {
                  once: true,
                });
              });
            }
            return `Fast response from ${req.model}`;
          },
        }),
      }),
    });

    const timeoutOrch = new IntelligenceOrchestrator({
      router: timeoutRouter,
      debateSeatTimeoutMs: 120,
      debateJudgeTimeoutMs: 2_000,
    });

    const timeoutStart = Date.now();
    const timeoutEvents: Array<{ event: string; data: Record<string, unknown> }> = [];
    await timeoutOrch.runStrongDebateMode(
      { prompt: 'What is a Bloom filter?', history: [], mode: 'debate' },
      { send: (e, d) => timeoutEvents.push({ event: e, data: d as Record<string, unknown> }) },
    );
    const elapsedMs = Date.now() - timeoutStart;
    assert.ok(elapsedMs < 1500, `Expected bounded per-seat timeout (<1500ms), took ${elapsedMs}ms`);

    const timeoutDone = timeoutEvents.find((e) => e.event === 'done')?.data as {
      fullText: string;
      thinkingSteps: Array<{ id?: string; model: string; summary: string }>;
    };
    assert.ok(timeoutDone);
    assert.ok(timeoutDone.fullText.length > 0);
    const timedOutSeat = timeoutDone.thinkingSteps.find((s) => s.id === 'challenger');
    assert.equal(timedOutSeat?.model, 'Unavailable');
    assert.ok(timedOutSeat?.summary.toLowerCase().includes('timed out'));

    // 6b. Mid-debate parentSignal abort stops immediately with ZERO post-abort SSE events
    const abortController = new AbortController();
    let eventsAfterAbort = 0;
    const cancelRouter = new ModelRouter({
      adapters: buildV1Adapters({
        gemini: createFakeAdapter('gemini', {
          defaultModel: 'gemini-4-hydrogen',
          handler: async (req) => {
            await new Promise<void>((_, reject) => {
              req.signal?.addEventListener('abort', () => reject(new Error('client aborted')), {
                once: true,
              });
            });
            return '';
          },
        }),
        groq: createFakeAdapter('groq', {
          defaultModel: 'openai/gpt-oss-20b',
          handler: async (req) => {
            await new Promise<void>((_, reject) => {
              req.signal?.addEventListener('abort', () => reject(new Error('client aborted')), {
                once: true,
              });
            });
            return '';
          },
        }),
      }),
    });

    const cancelOrch = new IntelligenceOrchestrator({ router: cancelRouter });
    setTimeout(() => abortController.abort(), 40);
    await cancelOrch.runStrongDebateMode(
      { prompt: 'Compare Postgres vs MongoDB', history: [], mode: 'debate' },
      {
        send: () => {
          if (abortController.signal.aborted) {
            eventsAfterAbort += 1;
          }
        },
        isClosed: () => abortController.signal.aborted,
      },
      undefined,
      abortController.signal,
    );
    assert.equal(eventsAfterAbort, 0, 'Zero SSE events may be emitted after AbortSignal fires');

    // 6c. Abortable retry backoff in ModelRouter.executeTask exits promptly instead of sleeping full backoff
    const retryAbort = new AbortController();
    const retryRouter = new ModelRouter({
      allowedChatModels: null,
      retryBackoffsMs: [5_000],
      adapters: {
        openai: createFakeAdapter('openai', {
          defaultModel: 'gpt-4o-mini',
          handler: async () => {
            setTimeout(() => retryAbort.abort(), 30);
            throw new ProviderError({
              provider: 'openai',
              code: 'server_error',
              status: 503,
              retryable: true,
              message: 'Transient 503',
            });
          },
        }),
        gemini: createFakeAdapter('gemini', { configured: false }),
        groq: createFakeAdapter('groq', { configured: false }),
        anthropic: createFakeAdapter('anthropic', { configured: false }),
        deepseek: createFakeAdapter('deepseek', { configured: false }),
        grok: createFakeAdapter('grok', { configured: false }),
        perplexity: createFakeAdapter('perplexity', { configured: false }),
        openrouter: createFakeAdapter('openrouter', { configured: false }),
      },
    });
    const retryStart = Date.now();
    await assert.rejects(
      () =>
        retryRouter.executeTask(
          'reasoning',
          { systemInstruction: 'Test', history: [], prompt: 'Test abortable backoff' },
          { parentSignal: retryAbort.signal },
        ),
      (err: unknown) => err instanceof ProviderError && err.code === 'aborted',
    );
    const retryElapsed = Date.now() - retryStart;
    assert.ok(retryElapsed < 1_000, `Expected abortable retry backoff (<1000ms), took ${retryElapsed}ms`);
  });

  console.log(`\nPhase 2B Strong Debate Tests: ${passed} passed, ${failed} failed\n`);
  if (failed > 0) {
    process.exit(1);
  }
}

runTests().catch((err) => {
  console.error('Unhandled Phase 2B test error:', err);
  process.exit(1);
});
