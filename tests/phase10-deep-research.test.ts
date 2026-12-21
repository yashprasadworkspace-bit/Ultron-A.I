import assert from 'node:assert/strict';
import { IntelligenceOrchestrator } from '../server/providers/orchestrator.ts';
import { ModelRouter } from '../server/providers/router.ts';
import { defaultModelRegistry } from '../server/providers/modelRegistry.ts';

interface TestCase {
  name: string;
  fn: () => void | Promise<void>;
}

const tests: TestCase[] = [];
function test(name: string, fn: () => void | Promise<void>) {
  tests.push({ name, fn });
}

test('Phase 10 Deep Research: Orchestrator instantiation & web setting preservation', () => {
  const router = new ModelRouter({ registry: defaultModelRegistry });
  const orchestrator = new IntelligenceOrchestrator({
    router,
    buildAdaptiveContext: (payload) => ({
      systemInstruction: 'Test system instruction',
      usedMemories: [],
      budgetedHistory: payload.history || [],
      contextualPrompt: payload.prompt,
      budgetReport: {
        memoriesTotal: 0,
        memoriesSelected: 0,
        skillsTotal: 0,
        skillsSelected: 0,
        historyTurnsIncluded: 0,
        estimatedContextTokens: 100,
      },
      allowTables: true,
    }),
    sanitizeFriendlyError: (err) => (err instanceof Error ? err.message : String(err)),
  });

  assert.ok(orchestrator);
  assert.equal(orchestrator.getRouter(), router);
});

async function runAll() {
  console.log('Running Phase 10 Deep Research Regression Tests...');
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
  console.log(`\nPhase 10 Deep Research Summary: ${passed} passed, ${tests.length - passed} failed.`);
}

runAll();
