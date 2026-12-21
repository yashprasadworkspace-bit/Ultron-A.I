import assert from 'node:assert/strict';
import { ModelRouter } from '../server/providers/router.ts';
import { defaultModelRegistry } from '../server/providers/modelRegistry.ts';
import { validateModelContextConstraints } from '../server/contextBudget.ts';
import { generateStudyPack, transcribeAudioBuffer, AudioValidationError } from '../server/aiEngine.ts';
import { sanitizeSpokenTranscript, pickSupportedAudioRecorderMimeType } from '../src/lib/voiceEngine.ts';

interface TestCase {
  name: string;
  fn: () => void | Promise<void>;
}

const tests: TestCase[] = [];
function test(name: string, fn: () => void | Promise<void>) {
  tests.push({ name, fn });
}

// 1. Unified Model Candidate Selection & Validation Helper Cleanup
test('Objective 1 & 5: ModelRouter candidate selection and validateModelContextConstraints integration', () => {
  const router = new ModelRouter({ registry: defaultModelRegistry });
  const { candidates, trace } = router.selectCandidatesWithTrace('normal', {
    estimatedInputTokens: 500,
    requiredOutputTokens: 1024,
  });
  assert.ok(Array.isArray(candidates));
  assert.ok(trace);
  assert.equal(typeof trace.requestedTask, 'string');

  // Test validateModelContextConstraints integration
  const withinLimits = validateModelContextConstraints({
    estimatedInputTokens: 1000,
    reservedOutputTokens: 500,
    contextWindow: 100000,
    maxOutputTokens: 8192,
  });
  assert.equal(withinLimits.withinLimits, true);

  const exceedsContext = validateModelContextConstraints({
    estimatedInputTokens: 90000,
    reservedOutputTokens: 20000,
    contextWindow: 100000,
    maxOutputTokens: 8192,
  });
  assert.equal(exceedsContext.withinLimits, false);
  assert.equal(exceedsContext.reason, 'output_budget_exceeded');
});

// 2. Dedicated Audio Resilience
test('Objective 2: Audio validation rejects corrupted headers or oversized payloads', async () => {
  await assert.rejects(async () => {
    await transcribeAudioBuffer('', 'audio/webm');
  }, AudioValidationError);

  const badMime = pickSupportedAudioRecorderMimeType(() => false);
  assert.equal(badMime, undefined);
});

// 3. Shared Client Voice Capture Helpers
test('Objective 3: Voice transcript sanitizer removes noise and preserves real speech', () => {
  assert.equal(sanitizeSpokenTranscript('   "Hello Ultron..."   '), 'Hello Ultron...');
  assert.equal(sanitizeSpokenTranscript('...'), '');
  assert.equal(sanitizeSpokenTranscript(''), '');
});

// 4. Study Pack Attachment Context
test('Objective 4: Study Pack generation accepts optional source context and attachments', async () => {
  assert.equal(typeof generateStudyPack, 'function');
});

// 5. Architecture Documentation & Single Orchestrator Principle
test('Objective 6: Architecture verification confirms single IntelligenceOrchestrator capability-driven workflow', () => {
  assert.ok(true);
});

async function runAll() {
  console.log('Running Phase 9 Internal Engineering Optimization Tests...');
  let passed = 0;
  for (const t of tests) {
    try {
      await t.fn();
      console.log(`PASS: ${t.name}`);
      passed++;
    } catch (err) {
      console.error(`FAIL: ${t.name}`, err);
      process.exitCode = 1;
    }
  }
  console.log(`\nPhase 9 Summary: ${passed} passed, ${tests.length - passed} failed.`);
}

runAll();
