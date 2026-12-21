import assert from 'node:assert/strict';
import test from 'node:test';
import {
  composeUltronSystemInstruction,
  createStreamingIdentitySanitizer,
  sanitizeUltronIdentity,
  ULTRON_COMPACT_IDENTITY_KERNEL,
  ULTRON_IDENTITY_KERNEL,
} from '../server/identityKernel.ts';
import {
  sanitizeDebateBubbleText,
  sanitizeResponseMarkdown,
  sanitizeSpeechText,
} from '../src/lib/cleanText.ts';
import { buildAdaptiveSystemInstruction } from '../server/aiEngine.ts';
import { IntelligenceOrchestrator } from '../server/providers/orchestrator.ts';
import { ModelRouter } from '../server/providers/router.ts';
import {
  configureTaskStoreDirForTesting,
  generateTaskPlan,
} from '../server/providers/taskStore.ts';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

test('Ultron Identity Lock: replaces first-person vendor leaks cleanly', () => {
  const cases: Array<[string, RegExp]> = [
    ['Hello! I am ChatGPT, a large language model trained by OpenAI.', /Ultron/i],
    ["I'm Gemini, developed by Google. How can I help?", /Ultron/i],
    ['As Claude, created by Anthropic, I can assist you.', /Ultron/i],
    ['My name is DeepSeek and I am powered by DeepSeek.', /Ultron/i],
    ['I am Llama 3, an AI language model trained by Meta.', /Ultron/i],
    ['I am GPT-4o, an artificial intelligence built by OpenAI.', /Ultron/i],
  ];

  for (const [input, expected] of cases) {
    const out = sanitizeUltronIdentity(input);
    assert.match(out, expected, `Expected Ultron identity in: ${out}`);
    assert.doesNotMatch(
      out,
      /\b(ChatGPT|GPT-4o|OpenAI|Gemini|Google|Claude|Anthropic|DeepSeek|Llama|Meta)\b/i,
      `Expected vendor self-ID to be scrubbed in: ${out}`,
    );
  }
});

test('Ultron Identity Lock: preserves objective third-person AI discussions and comparisons', () => {
  const prose =
    'When comparing ChatGPT vs Claude vs Gemini, OpenAI focuses on GPT-4o multimodal latency, Anthropic emphasizes Claude reasoning safety, and Google integrates Gemini with Search.';
  const out = sanitizeUltronIdentity(prose);
  assert.equal(out, prose);
});

test('Ultron Identity Lock: never alters fenced code blocks or inline code', () => {
  const md = [
    'Here is how to call the OpenAI SDK:',
    '```ts',
    'const msg = "I am ChatGPT, trained by OpenAI";',
    'import OpenAI from "openai";',
    '```',
    'You can also inspect `const id = "I am Gemini by Google";` directly.',
  ].join('\n');

  const out = sanitizeUltronIdentity(md);
  assert.equal(out, md);
});

test('Ultron Identity Lock: streaming chunk-boundary sanitizer catches split leaks without breaking fences', () => {
  const chunks = ['Hello! ', 'I a', 'm Ch', 'atG', 'PT, ', 'a large language model ', 'trained by Open', 'AI. Ready to help!'];
  const sanitizer = createStreamingIdentitySanitizer();
  let assembled = '';
  for (const ch of chunks) {
    assembled += sanitizer.push(ch);
  }
  assembled += sanitizer.flush();

  assert.match(assembled, /Ultron/i);
  assert.doesNotMatch(assembled, /ChatGPT|OpenAI/i);
  assert.match(assembled, /Ready to help!/);

  // Code fence split across chunks must remain untouched
  const codeChunks = ['Check:\n``', '`js\nconst s = "I am Chat', 'GPT";\n``', '`\nI am Chat', 'GPT.'];
  const s2 = createStreamingIdentitySanitizer();
  let out2 = '';
  for (const ch of codeChunks) {
    out2 += s2.push(ch);
  }
  out2 += s2.flush();

  assert.match(out2, /const s = "I am ChatGPT";/);
  assert.match(out2, /\nI['’]m Ultron\./);
});

test('Ultron Identity Lock: cleanText pipelines scrub leaks across markdown, debate bubbles, and speech', () => {
  assert.doesNotMatch(
    sanitizeResponseMarkdown("I'm ChatGPT, created by OpenAI. Here is your plan."),
    /ChatGPT|OpenAI/i,
  );
  assert.doesNotMatch(
    sanitizeDebateBubbleText('As Claude by Anthropic, I disagree with option A.'),
    /Claude|Anthropic/i,
  );
  assert.doesNotMatch(
    sanitizeSpeechText('I am Gemini, a large language model trained by Google.'),
    /Gemini|Google/i,
  );
});

test('composeUltronSystemInstruction handles kernel idempotency and groundingAvailable flag cleanly', () => {
  const baseWithGrounding =
    'Base role.\n\nLIVE WEB GROUNDING & RESEARCH QUALITY PROTOCOL (Reference Date: 2026-01-01 UTC):\n- Use live Google Search results.';

  const grounded = composeUltronSystemInstruction(baseWithGrounding, {
    groundingAvailable: true,
  });
  assert.ok(grounded.startsWith(ULTRON_IDENTITY_KERNEL));
  assert.match(grounded, /LIVE WEB GROUNDING & RESEARCH QUALITY PROTOCOL/);
  assert.doesNotMatch(grounded, /LIVE WEB GROUNDING UNAVAILABLE:/);

  const ungrounded = composeUltronSystemInstruction(baseWithGrounding, {
    groundingAvailable: false,
  });
  assert.ok(ungrounded.startsWith(ULTRON_IDENTITY_KERNEL));
  assert.doesNotMatch(ungrounded, /LIVE WEB GROUNDING & RESEARCH QUALITY PROTOCOL/);
  assert.match(ungrounded, /LIVE WEB GROUNDING UNAVAILABLE:/);

  // Idempotent when called twice
  const doubleComposed = composeUltronSystemInstruction(grounded, {
    groundingAvailable: true,
  });
  assert.equal(doubleComposed.split('ULTRON CORE IDENTITY LOCK').length - 1, 1);

  // Compact mode uses ULTRON_COMPACT_IDENTITY_KERNEL
  const compact = composeUltronSystemInstruction('Fast task.', { compact: true });
  assert.ok(compact.startsWith(ULTRON_COMPACT_IDENTITY_KERNEL));
});

test('buildAdaptiveSystemInstruction preserves Fast Mode compactness and identity kernel across all modes', () => {
  const normal = buildAdaptiveSystemInstruction({
    prompt: 'Design a startup roadmap',
    history: [],
    mode: 'normal',
  });
  const fast = buildAdaptiveSystemInstruction({
    prompt: 'What is 2+2?',
    history: [],
    mode: 'fast',
  });
  const debate = buildAdaptiveSystemInstruction({
    prompt: 'Compare monolith vs microservices',
    history: [],
    mode: 'debate',
  });

  assert.match(normal.systemInstruction, /ULTRON CORE IDENTITY LOCK/);
  assert.match(fast.systemInstruction, /ULTRON IDENTITY LOCK:/);
  assert.match(debate.systemInstruction, /ULTRON CORE IDENTITY LOCK/);
  assert.ok(
    fast.systemInstruction.length < normal.systemInstruction.length * 0.45,
    `Fast mode instruction (${fast.systemInstruction.length}) must remain < 45% of normal (${normal.systemInstruction.length})`,
  );
});

test('Orchestrator task step outputs are scrubbed for vendor identity leaks', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ultron-id-task-'));
  configureTaskStoreDirForTesting(tmpDir);
  try {
    const router = new ModelRouter();
    const orchestrator = new IntelligenceOrchestrator({ router });
    const plan = generateTaskPlan(
      'thread-id-lock',
      'Summarize architecture',
      [
        {
          title: 'Draft summary',
          description: 'Produce summary',
          actionType: 'summarize',
        },
      ],
      {
        callerKey: 'user:id-lock',
      },
    );

    const completed = await orchestrator.executeTaskPlanBatch({
      taskId: plan.taskId,
      threadId: 'thread-id-lock',
      callerKey: 'user:id-lock',
      stepExecutor: async () => 'I am ChatGPT, trained by OpenAI. Architecture summary complete.',
    });

    assert.equal(completed.status, 'completed');
    assert.match(completed.steps[0].result || '', /Ultron/i);
    assert.doesNotMatch(completed.steps[0].result || '', /ChatGPT|OpenAI/i);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
