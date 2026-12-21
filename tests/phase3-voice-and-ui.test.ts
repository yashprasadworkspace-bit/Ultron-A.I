import assert from 'node:assert/strict';
import {
  cleanTextForSpeech,
  enqueueStreamingCouncilStep,
  extractIncrementalSpeechSegments,
  feedStreamingSpeechText,
  finishStreamingSpeechSession,
  getSpeechPlaybackState,
  inferMemberId,
  isSpeechPaused,
  isStreamingSpeechSessionActive,
  pauseSpeech,
  resumeSpeech,
  startStreamingSpeechSession,
  stopAllSpeech,
  subscribeSpeechState,
  togglePauseSpeech,
} from '../src/lib/voiceEngine';
import { BUILTIN_ROLES, BUILTIN_SKILLS, STARTER_CARDS, THEMES } from '../src/types/ultron';

async function runTests() {
  console.log('Running Phase 3 Voice & Original Ultron Interface Evolution Tests...\n');

  // 1. Incremental Streaming Speech Segmentation — Natural Sentence Order & Zero Duplication
  {
    const tokenStream = [
      'Ultron ',
      'is now ',
      'streaming ',
      'live ',
      'conversational ',
      'audio ',
      'with ',
      'zero ',
      'wait. ',
      'Unlike ',
      'traditional ',
      'assistants, ',
      'it begins ',
      'speaking ',
      'as soon ',
      'as the ',
      'first ',
      'natural ',
      'sentence ',
      'completes! ',
      'Finally, ',
      'the closing ',
      'verdict ',
      'is delivered ',
      'cleanly',
    ];

    let cumulative = '';
    let consumed = 0;
    let isFirst = true;
    const spokenSegments: string[] = [];

    for (const chunk of tokenStream) {
      cumulative += chunk;
      const res = extractIncrementalSpeechSegments(cumulative, consumed, isFirst, false);
      if (res.segments.length > 0) {
        spokenSegments.push(...res.segments);
        consumed = res.nextConsumedIndex;
        isFirst = false;
      }
    }

    // Verify first sentence was emitted BEFORE stream completed
    assert.ok(
      spokenSegments.length >= 2,
      `Expected at least 2 sentences emitted during live streaming before stream completion, got ${spokenSegments.length}`,
    );

    // Final flush
    const finalRes = extractIncrementalSpeechSegments(cumulative, consumed, isFirst, true);
    spokenSegments.push(...finalRes.segments);

    assert.equal(spokenSegments.length, 3, 'Expected exactly 3 ordered sentences');
    assert.ok(
      spokenSegments[0].startsWith('Ultron is now streaming live conversational audio'),
      `Unexpected first segment: ${spokenSegments[0]}`,
    );
    assert.ok(
      spokenSegments[1].startsWith('Unlike traditional assistants'),
      `Unexpected second segment: ${spokenSegments[1]}`,
    );
    assert.ok(
      spokenSegments[2].startsWith('Finally, the closing verdict is delivered cleanly'),
      `Unexpected third segment: ${spokenSegments[2]}`,
    );
    console.log('✓ Test 1: Incremental sentence extraction emits early and preserves strict order');
  }

  // 2. Abbreviation Guard — Do not split prematurely on Dr., vs., e.g.
  {
    const sample =
      'In architectural benchmarks, e.g. latency vs. throughput, Dr. Smith recommends streaming pipelines over batching. This keeps p99 low.';
    const midRes = extractIncrementalSpeechSegments(sample.slice(0, 72), 0, true, false);
    assert.equal(
      midRes.segments.length,
      0,
      'Should not split mid-sentence on e.g., vs., or Dr.',
    );

    const fullRes = extractIncrementalSpeechSegments(sample, 0, true, true);
    assert.equal(fullRes.segments.length, 2, 'Should split cleanly into 2 full sentences');
    assert.ok(fullRes.segments[0].includes('Dr. Smith recommends streaming pipelines'));
    console.log('✓ Test 2: Abbreviation guard prevents premature mid-sentence splitting');
  }

  // 3. Unclosed Code Fence & Mentor Block Hold-Back during Live Streaming
  {
    const partialWithUnclosedCode =
      'Here is the explanation of the routing architecture before the code block.\n```typescript\nconst x = 42;\nfunction test() {';
    const res1 = extractIncrementalSpeechSegments(partialWithUnclosedCode, 0, true, false);
    assert.equal(res1.segments.length, 1);
    assert.ok(
      !res1.segments[0].includes('const x') && !res1.segments[0].includes('typescript'),
      'Unclosed code block content must be held back from spoken output',
    );

    const completedWithClosedCode =
      partialWithUnclosedCode + '\n}\n```\nAnd here is the concluding summary after the code.';
    const res2 = extractIncrementalSpeechSegments(
      completedWithClosedCode,
      res1.nextConsumedIndex,
      false,
      true,
    );
    const joinedRemaining = res2.segments.join(' ');
    assert.ok(
      !joinedRemaining.includes('const x'),
      'Closed code block must be stripped from spoken output',
    );
    assert.ok(
      joinedRemaining.includes('And here is the concluding summary after the code'),
      `Expected post-code sentence to be spoken, got: ${joinedRemaining}`,
    );
    console.log('✓ Test 3: Unclosed code blocks are held back and stripped cleanly once closed');
  }

  // 4. Clean Speech Normalizer (Markdown, Links, Shorthands & Mentor Cards)
  {
    const rawMarkdown =
      '### Strategic Verdict\nCheck [Google Drive Docs](https://drive.google.com) for **bold insights**, e.g. real-time sync vs. manual export.\n:::goal-card\nTitle: Orbital Studio\nKeep interfaces fast and authentic.\n:::';
    const cleaned = cleanTextForSpeech(rawMarkdown);
    assert.ok(!cleaned.includes('###'), 'Headings should be stripped');
    assert.ok(!cleaned.includes('https://'), 'Raw URLs should be stripped');
    assert.ok(!cleaned.includes(':::'), 'Mentor directive markers should be stripped');
    assert.ok(cleaned.includes('Google Drive Docs'), 'Link anchor label should be preserved');
    assert.ok(
      cleaned.includes('for example') && cleaned.includes('versus'),
      `Shorthands e.g. and vs. should expand into natural speech, got: ${cleaned}`,
    );
    console.log('✓ Test 4: Markdown, links, shorthands & mentor directives normalize into natural spoken text');
  }

  // 5. Streaming Session Lifecycle, Pause/Resume/Stop State Machine
  {
    const observedStates: string[] = [];
    const unsubscribe = subscribeSpeechState((st) => observedStates.push(st));

    stopAllSpeech();
    assert.equal(getSpeechPlaybackState(), 'idle');
    assert.equal(isSpeechPaused(), false);

    startStreamingSpeechSession({
      messageId: 'msg-test-stream-1',
      speakerId: 'judge',
      tuning: { playbackSpeed: 1 },
    });
    assert.equal(isStreamingSpeechSessionActive('msg-test-stream-1'), true);

    // Enqueue council step and streaming text in headless Node environment (gracefully no-ops audio hardware while managing queue & state)
    enqueueStreamingCouncilStep({
      speakerId: 'logic',
      role: 'Logic Checker',
      round: 1,
      turnId: 'r1-logic',
      summary: 'Round 1 opening analysis complete.',
    });
    feedStreamingSpeechText(
      'Final verdict sentence one is ready now. Final verdict sentence two follows immediately.',
      false,
    );

    pauseSpeech();
    resumeSpeech();
    togglePauseSpeech();
    stopAllSpeech();

    assert.equal(isStreamingSpeechSessionActive('msg-test-stream-1'), false);
    assert.equal(getSpeechPlaybackState(), 'idle');
    assert.equal(isSpeechPaused(), false);
    finishStreamingSpeechSession('Final verdict sentence one is ready now.');
    unsubscribe();
    console.log('✓ Test 5: Streaming session lifecycle and stop/cancel preemption verified');
  }

  // 6. Theme & Studio Identity Preservation Check
  {
    assert.equal(THEMES.length, 5, 'All 5 themes must be preserved');
    const themeIds = THEMES.map((t) => t.id);
    assert.deepEqual(themeIds, [
      'ultron-crimson',
      'gemini-nebula',
      'emerald-matrix',
      'solar-obsidian',
      'pure-daylight',
    ]);
    assert.ok(STARTER_CARDS.length >= 4, 'Starter blueprints must be preserved');
    assert.ok(BUILTIN_ROLES.length >= 3, 'Built-in roles must be preserved');
    assert.ok(BUILTIN_SKILLS.length >= 2, 'Built-in skills must be preserved');
    assert.equal(inferMemberId('Logic Checker'), 'logic');
    assert.equal(inferMemberId('Critical Challenger'), 'challenger');
    assert.equal(inferMemberId('Fact Verifier'), 'verifier');
    assert.equal(inferMemberId('Final Analyzer'), 'judge');
    console.log('✓ Test 6: All 5 Ultron themes, council member voice profiles, and starter blueprints preserved');
  }

  console.log('\nALL PHASE 3 VOICE & INTERFACE EVOLUTION TESTS PASSED.');
}

runTests().catch((err) => {
  console.error('Phase 3 test suite failed:', err);
  process.exit(1);
});
