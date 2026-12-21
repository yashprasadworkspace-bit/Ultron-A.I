import assert from 'node:assert/strict';
import http from 'node:http';
import type { DecodedIdToken } from 'firebase-admin/auth';
import { getConfiguredFirebaseProjectId } from '../server/ledger.ts';
import {
  ALLOWED_AUDIO_MIMES,
  AudioValidationError,
  MAX_AUDIO_BYTES,
  MAX_WAV_DURATION_SEC,
  MIN_AUDIO_BYTES,
  validateAudioPayload,
} from '../server/aiEngine.ts';
import {
  classifyVoiceCaptureError,
  clearVoiceAudioCache,
  clearVoiceDiagnostic,
  enqueueStreamingCouncilStep,
  feedStreamingSpeechText,
  finishStreamingSpeechSession,
  getActiveStreamingQueueSnapshot,
  getLastVoiceDiagnostic,
  isSpeechPaused,
  isStreamingSpeechSessionActive,
  pauseSpeech,
  pickSupportedAudioRecorderMimeType,
  resumeSpeech,
  speakCouncilSequence,
  speakSingleSegment,
  startStreamingSpeechSession,
  stopAllSpeech,
  subscribeSpeechState,
  subscribeVoiceDiagnostic,
} from '../src/lib/voiceEngine.ts';

function buildValidWavBuffer(durationSeconds = 1, sampleRate = 8000): Buffer {
  const numChannels = 1;
  const bitsPerSample = 16;
  const byteRate = sampleRate * numChannels * (bitsPerSample / 8);
  const blockAlign = numChannels * (bitsPerSample / 8);
  const dataBytes = Math.max(64, Math.floor(durationSeconds * byteRate));
  const buffer = Buffer.alloc(44 + dataBytes);

  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(36 + dataBytes, 4);
  buffer.write('WAVE', 8, 'ascii');
  buffer.write('fmt ', 12, 'ascii');
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20); // PCM
  buffer.writeUInt16LE(numChannels, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(byteRate, 28);
  buffer.writeUInt16LE(blockAlign, 32);
  buffer.writeUInt16LE(bitsPerSample, 34);
  buffer.write('data', 36, 'ascii');
  buffer.writeUInt32LE(dataBytes, 40);
  return buffer;
}

function buildValidWebmBuffer(payloadBytes = 128): Buffer {
  const buf = Buffer.alloc(Math.max(64, payloadBytes), 0x11);
  // EBML magic header: 1A 45 DF A3
  buf[0] = 0x1a;
  buf[1] = 0x45;
  buf[2] = 0xdf;
  buf[3] = 0xa3;
  return buf;
}

function buildValidOggBuffer(payloadBytes = 128): Buffer {
  const buf = Buffer.alloc(Math.max(64, payloadBytes), 0x22);
  buf.write('OggS', 0, 'ascii');
  return buf;
}

function buildValidMp4Buffer(payloadBytes = 128): Buffer {
  const buf = Buffer.alloc(Math.max(64, payloadBytes), 0x33);
  buf.writeUInt32BE(24, 0);
  buf.write('ftyp', 4, 'ascii');
  buf.write('M4A ', 8, 'ascii');
  return buf;
}

function buildValidMp3Buffer(payloadBytes = 128): Buffer {
  const buf = Buffer.alloc(Math.max(64, payloadBytes), 0x44);
  buf.write('ID3', 0, 'ascii');
  return buf;
}

async function run() {
  console.log('=== ULTRON V1 Phase 5: Voice & Audio Reliability Regression Tests ===\n');

  // -------------------------------------------------------------------------
  // 1. Live Voice: Microphone Permission Denial & Device Availability Classification
  // -------------------------------------------------------------------------
  console.log('1. Testing microphone permission denial & device availability classification...');
  {
    const permDenied = classifyVoiceCaptureError({ name: 'NotAllowedError', message: 'Permission denied' });
    assert.equal(permDenied.category, 'permission_denied');
    assert.equal(permDenied.canFallbackToRecorder, false);
    assert.ok(permDenied.userMessage.toLowerCase().includes('permission denied'));

    const securityErr = classifyVoiceCaptureError({ name: 'SecurityError', message: 'Blocked in iframe' });
    assert.equal(securityErr.category, 'permission_denied');
    assert.equal(securityErr.canFallbackToRecorder, false);

    const speechNotAllowed = classifyVoiceCaptureError({ error: 'not-allowed' });
    assert.equal(speechNotAllowed.category, 'permission_denied');
    assert.equal(speechNotAllowed.canFallbackToRecorder, false);

    const noDevice = classifyVoiceCaptureError({ name: 'NotFoundError', message: 'Requested device not found' });
    assert.equal(noDevice.category, 'device_not_found');
    assert.equal(noDevice.canFallbackToRecorder, false);
    assert.ok(
      !noDevice.userMessage.toLowerCase().includes('permission denied'),
      'Missing device must not falsely blame microphone permissions',
    );

    const devicesNotFound = classifyVoiceCaptureError({ name: 'DevicesNotFoundError' });
    assert.equal(devicesNotFound.category, 'device_not_found');

    const deviceBusy = classifyVoiceCaptureError({ name: 'NotReadableError', message: 'Could not start audio source' });
    assert.equal(deviceBusy.category, 'device_busy');
    assert.equal(deviceBusy.canFallbackToRecorder, false);
    assert.ok(
      deviceBusy.userMessage.toLowerCase().includes('in use') ||
        deviceBusy.userMessage.toLowerCase().includes('unavailable'),
    );

    const audioCaptureErr = classifyVoiceCaptureError({ error: 'audio-capture' });
    assert.equal(audioCaptureErr.category, 'device_busy');
    assert.equal(audioCaptureErr.canFallbackToRecorder, true);

    const unsupportedErr = classifyVoiceCaptureError({ name: 'NotSupportedError' });
    assert.equal(unsupportedErr.category, 'unsupported_browser');
    assert.equal(unsupportedErr.canFallbackToRecorder, false);

    const netErr = classifyVoiceCaptureError({ error: 'network' });
    assert.equal(netErr.category, 'network_error');
    assert.equal(netErr.canFallbackToRecorder, true);

    const noSpeechErr = classifyVoiceCaptureError({ error: 'no-speech' });
    assert.equal(noSpeechErr.category, 'no_speech');
    assert.equal(noSpeechErr.canFallbackToRecorder, true);

    const abortedErr = classifyVoiceCaptureError({ error: 'aborted' });
    assert.equal(abortedErr.category, 'aborted');
  }

  // -------------------------------------------------------------------------
  // 2. MediaRecorder MIME Discovery Safety
  // -------------------------------------------------------------------------
  console.log('2. Testing MediaRecorder MIME negotiation safety...');
  {
    const origMediaRecorder = (globalThis as Record<string, unknown>).MediaRecorder;
    try {
      delete (globalThis as Record<string, unknown>).MediaRecorder;
      assert.equal(pickSupportedAudioRecorderMimeType(), undefined);

      (globalThis as Record<string, unknown>).MediaRecorder = {
        isTypeSupported: (mime: string) => mime === 'audio/mp4',
      };
      assert.equal(pickSupportedAudioRecorderMimeType(), 'audio/mp4');
    } finally {
      if (origMediaRecorder !== undefined) {
        (globalThis as Record<string, unknown>).MediaRecorder = origMediaRecorder;
      } else {
        delete (globalThis as Record<string, unknown>).MediaRecorder;
      }
    }
  }

  // -------------------------------------------------------------------------
  // 3. Security & Malformed Audio Validation (validateAudioPayload)
  // -------------------------------------------------------------------------
  console.log('3. Testing audio input validation, magic byte checks, size & WAV duration limits...');
  {
    assert.ok(ALLOWED_AUDIO_MIMES.has('audio/webm'));
    assert.ok(ALLOWED_AUDIO_MIMES.has('audio/wav'));
    assert.ok(ALLOWED_AUDIO_MIMES.has('audio/mp4'));
    assert.ok(ALLOWED_AUDIO_MIMES.has('audio/ogg'));
    assert.ok(ALLOWED_AUDIO_MIMES.has('audio/mpeg'));

    // Empty payload rejected
    assert.throws(
      () => validateAudioPayload('', 'audio/webm'),
      (err: unknown) => err instanceof AudioValidationError && err.code === 'empty_audio' && err.httpStatus === 400,
    );

    // Unsupported MIME type rejected
    const validWebmB64 = buildValidWebmBuffer(128).toString('base64');
    assert.throws(
      () => validateAudioPayload(validWebmB64, 'application/javascript'),
      (err: unknown) => err instanceof AudioValidationError && err.code === 'unsupported_mime',
    );

    // Malformed base64 characters rejected
    assert.throws(
      () => validateAudioPayload('$$$not_valid_base64$$$'.repeat(10), 'audio/webm'),
      (err: unknown) => err instanceof AudioValidationError && err.code === 'invalid_base64',
    );

    // Under minimum size (< 64 bytes) rejected
    const tinyWebm = buildValidWebmBuffer(64).subarray(0, 32).toString('base64');
    assert.throws(
      () => validateAudioPayload(tinyWebm, 'audio/webm'),
      (err: unknown) => err instanceof AudioValidationError && err.code === 'empty_audio',
    );
    assert.equal(MIN_AUDIO_BYTES, 64);

    // Oversized payload (> 5MB) rejected before decoding full buffer
    const oversizedFakeB64 = 'A'.repeat(7_000_000);
    assert.throws(
      () => validateAudioPayload(oversizedFakeB64, 'audio/webm'),
      (err: unknown) => err instanceof AudioValidationError && err.code === 'oversized_audio',
    );
    assert.equal(MAX_AUDIO_BYTES, 5 * 1024 * 1024);

    // Disguised HTML/script, JSON, PNG, PDF, ZIP rejected even with valid audio MIME
    const disguisedPayloads = [
      Buffer.from('<html><script>alert("xss")</script></html>'.padEnd(128, ' ')),
      Buffer.from(JSON.stringify({ secret: 'spoofed_json_payload_'.repeat(6) })),
      Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(100)]), // PNG
      Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(100)]), // PDF
      Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(100)]), // ZIP/DOCX
    ];
    for (const badBuf of disguisedPayloads) {
      assert.throws(
        () => validateAudioPayload(badBuf.toString('base64'), 'audio/webm'),
        (err: unknown) => err instanceof AudioValidationError && err.code === 'malformed_audio',
      );
    }

    // Corrupted WAV header (zero sampleRate or byteRate) rejected
    const corruptedWav = buildValidWavBuffer(1, 8000);
    corruptedWav.writeUInt32LE(0, 24); // sampleRate = 0
    assert.throws(
      () => validateAudioPayload(corruptedWav.toString('base64'), 'audio/wav'),
      (err: unknown) => err instanceof AudioValidationError && err.code === 'malformed_audio',
    );

    // WAV duration exceeding 180s limit rejected
    const longWav = buildValidWavBuffer(1, 8000);
    // Artificially set data chunk size in header to represent 240 seconds at 16000 bytes/sec
    longWav.writeUInt32LE(240 * 16000, 40);
    assert.throws(
      () => validateAudioPayload(longWav.toString('base64'), 'audio/wav'),
      (err: unknown) => err instanceof AudioValidationError && err.code === 'duration_exceeded',
    );
    assert.equal(MAX_WAV_DURATION_SEC, 180);

    // Valid binary containers pass and normalize MIME accurately
    const webmRes = validateAudioPayload(
      `data:audio/webm;codecs=opus;base64,${buildValidWebmBuffer(160).toString('base64')}`,
      'audio/webm;codecs=opus',
    );
    assert.equal(webmRes.normalizedMime, 'audio/webm');
    assert.equal(webmRes.byteSize, 160);

    const oggRes = validateAudioPayload(buildValidOggBuffer(140).toString('base64'), 'audio/ogg;codecs=opus');
    assert.equal(oggRes.normalizedMime, 'audio/ogg');

    const wavRes = validateAudioPayload(buildValidWavBuffer(2, 8000).toString('base64'), 'audio/x-wav');
    assert.equal(wavRes.normalizedMime, 'audio/wav');

    const mp4Res = validateAudioPayload(buildValidMp4Buffer(150).toString('base64'), 'audio/x-m4a');
    assert.equal(mp4Res.normalizedMime, 'audio/mp4');

    const mp3Res = validateAudioPayload(buildValidMp3Buffer(150).toString('base64'), 'audio/mp3');
    assert.equal(mp3Res.normalizedMime, 'audio/mpeg');
  }

  // -------------------------------------------------------------------------
  // 4. Streaming Speech Session: Council vs. Verdict Ordering, Dedup, Buffering & Reset
  // -------------------------------------------------------------------------
  console.log('4. Testing streaming council/verdict ordering, deduplication, buffering & stream reset...');
  {
    const win = globalThis as Record<string, unknown>;
    const origWindow = win.window;
    const origAudio = win.Audio;
    const origFetch = globalThis.fetch;

    // Install deterministic browser mocks so streaming pump can run in Node
    const spokenNeuralTexts: Array<{ text: string; voiceName: string }> = [];
    const speakerEvents: Array<{ memberId: string | null; turnId?: string | null }> = [];

    win.window = globalThis;
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body || '{}'));
      spokenNeuralTexts.push({ text: body.text, voiceName: body.voiceName });
      const wav = buildValidWavBuffer(0.1, 8000);
      return new Response(new Uint8Array(wav), {
        status: 200,
        headers: { 'Content-Type': 'audio/wav' },
      });
    }) as typeof fetch;

    class MockHtmlAudio {
      src = '';
      playbackRate = 1;
      onended: (() => void) | null = null;
      onerror: (() => void) | null = null;
      pause() {}
      removeAttribute() {}
      load() {}
      play() {
        setTimeout(() => {
          this.onended?.();
        }, 5);
        return Promise.resolve();
      }
    }
    win.Audio = MockHtmlAudio;

    try {
      stopAllSpeech();
      clearVoiceAudioCache();

      startStreamingSpeechSession({
        messageId: 'msg-order-test',
        speakerId: 'judge',
        onSpeakerChange: (memberId, turnId) => {
          speakerEvents.push({ memberId, turnId });
        },
      });
      assert.equal(isStreamingSpeechSessionActive('msg-order-test'), true);

      // Feed verdict delta FIRST while a council step arrives immediately after:
      // Plus include an unclosed code fence that must be held back until closed
      feedStreamingSpeechText(
        'Final consensus opening sentence is ready now.\n```ts\nconst heldBack = 1;',
      );

      // Enqueue two council steps + a duplicate of step 1
      enqueueStreamingCouncilStep({
        turnId: 'turn-1',
        speakerId: 'logic',
        role: 'Strategist',
        round: 1,
        summary: 'Strategist opening analysis on architecture.',
      });
      // Duplicate step with same turnId must be ignored
      enqueueStreamingCouncilStep({
        turnId: 'turn-1',
        speakerId: 'logic',
        role: 'Strategist',
        round: 1,
        summary: 'Strategist opening analysis on architecture.',
      });
      enqueueStreamingCouncilStep({
        turnId: 'turn-2',
        speakerId: 'challenger',
        role: 'Critic',
        round: 1,
        summary: 'Critic rebuttal examining edge cases.',
      });

      const snapBeforeDrain = getActiveStreamingQueueSnapshot();
      assert.ok(snapBeforeDrain);
      // Verify duplicate turn-1 was not enqueued twice (only 2 unique council steps enqueued)
      assert.equal(
        snapBeforeDrain.councilQueued,
        2,
        `Duplicate council step must be deduplicated (got councilQueued=${snapBeforeDrain.councilQueued})`,
      );
      // Verify council texts precede verdict texts in orderedTexts snapshot
      assert.ok(
        snapBeforeDrain.orderedTexts[0]?.startsWith('Strategist:'),
        'Council steps must be ordered ahead of verdict segments in streaming queue snapshot',
      );
      assert.ok(
        snapBeforeDrain.orderedTexts[1]?.startsWith('Critic:'),
        'Second council step must precede verdict segments',
      );

      // Close code fence and finalize session
      finishStreamingSpeechSession(
        'Final consensus opening sentence is ready now.\n```ts\nconst heldBack = 1;\n```\nSecond verdict sentence completed.',
      );

      // Wait for queue to drain completely
      await new Promise((r) => setTimeout(r, 120));

      assert.equal(isStreamingSpeechSessionActive(), false, 'Streaming session must finalize and clear when drained');
      assert.ok(spokenNeuralTexts.length >= 3, `Expected >= 3 spoken chunks, got ${spokenNeuralTexts.length}`);

      // Verify none of the spoken chunks leaked raw code inside ```ts ... ```
      for (const item of spokenNeuralTexts) {
        assert.ok(!item.text.includes('heldBack'), 'Code block content must not be spoken aloud');
      }

      // Test stream reset handling (cumulativeRawText shorter than consumedIndex)
      startStreamingSpeechSession({
        messageId: 'msg-reset-test',
        speakerId: 'fast',
      });
      feedStreamingSpeechText(
        'Initial stream attempt sentence one that gets reset by retry. Another unplayed sentence in queue that makes consumedIndex large. Trailing',
      );
      // Now simulate retry where cumulative text starts over from a shorter string
      feedStreamingSpeechText('Retried stream sentence after reset. Next');
      const resetSnap = getActiveStreamingQueueSnapshot();
      assert.ok(resetSnap);
      assert.ok(
        resetSnap.orderedTexts.some((t) => t.includes('Retried stream sentence')),
        'Verdict queue must recover and enqueue new text after stream reset',
      );
      stopAllSpeech();
      assert.equal(isStreamingSpeechSessionActive(), false);
    } finally {
      stopAllSpeech();
      clearVoiceAudioCache();
      globalThis.fetch = origFetch;
      if (origWindow !== undefined) win.window = origWindow;
      else delete win.window;
      if (origAudio !== undefined) win.Audio = origAudio;
      else delete win.Audio;
    }
  }

  // -------------------------------------------------------------------------
  // 5. TTS Fallback & Truthful Error State When Both Neural & Browser TTS Fail
  // -------------------------------------------------------------------------
  console.log('5. Testing TTS fallback to browser speechSynthesis and truthful error on total failure...');
  {
    const win = globalThis as Record<string, unknown>;
    const origWindow = win.window;
    const origAudio = win.Audio;
    const origFetch = globalThis.fetch;

    win.window = globalThis;

    try {
      // Case A: Neural /api/tts fails (HTTP 503), browser speechSynthesis succeeds
      let browserSpokenCount = 0;
      class MockUtterance {
        text: string;
        lang = 'en-US';
        rate = 1;
        pitch = 1;
        voice: unknown = null;
        onend: (() => void) | null = null;
        onerror: ((e?: { error?: string }) => void) | null = null;
        constructor(t: string) {
          this.text = t;
        }
      }
      (globalThis as Record<string, unknown>).SpeechSynthesisUtterance = MockUtterance;
      (globalThis as Record<string, unknown>).speechSynthesis = {
        speaking: false,
        pending: false,
        paused: false,
        getVoices: () => [{ name: 'Google US English', lang: 'en-US', default: true }],
        cancel() {},
        pause() {},
        resume() {},
        speak(utt: MockUtterance) {
          browserSpokenCount += 1;
          setTimeout(() => utt.onend?.(), 5);
        },
      };

      globalThis.fetch = (async () =>
        new Response(JSON.stringify({ error: 'Neural TTS upstream unavailable' }), {
          status: 503,
          headers: { 'Content-Type': 'application/json' },
        })) as typeof fetch;

      clearVoiceDiagnostic();
      clearVoiceAudioCache();

      let singleEnded = false;
      let singleError: string | null = null;
      speakSingleSegment(
        'Fallback verification sentence for browser speech synthesis.',
        'judge',
        { playbackSpeed: 1, rateOffset: 0, pitchOffset: 0 },
        {
          onEnd: () => {
            singleEnded = true;
          },
          onError: (err) => {
            singleError = err.message;
          },
        },
      );

      await new Promise((r) => setTimeout(r, 80));
      assert.equal(browserSpokenCount, 1, 'Must fall back to browser speechSynthesis when /api/tts returns 503');
      assert.equal(singleEnded, true, 'onEnd must fire after fallback completes');
      assert.equal(singleError, null, 'onError must not fire when browser fallback succeeds');
      const fallbackDiag = getLastVoiceDiagnostic();
      assert.ok(fallbackDiag);
      assert.equal(fallbackDiag.kind, 'tts_fallback_to_browser');

      // Case B: Lookahead prefetch failure on chunk 2 must NOT produce empty Blob or skip fallback
      let fetchCallIdx = 0;
      let browserFallbackForChunk2 = 0;
      (globalThis as Record<string, unknown>).speechSynthesis = {
        speaking: false,
        pending: false,
        paused: false,
        getVoices: () => [{ name: 'Google US English', lang: 'en-US', default: true }],
        cancel() {},
        pause() {},
        resume() {},
        speak(utt: MockUtterance) {
          browserFallbackForChunk2 += 1;
          setTimeout(() => utt.onend?.(), 5);
        },
      };

      class MockHtmlAudio2 {
        src = '';
        playbackRate = 1;
        onended: (() => void) | null = null;
        onerror: (() => void) | null = null;
        pause() {}
        removeAttribute() {}
        load() {}
        play() {
          setTimeout(() => this.onended?.(), 5);
          return Promise.resolve();
        }
      }
      win.Audio = MockHtmlAudio2;

      globalThis.fetch = (async () => {
        fetchCallIdx += 1;
        if (fetchCallIdx === 1) {
          return new Response(new Uint8Array(buildValidWavBuffer(0.1, 8000)), {
            status: 200,
            headers: { 'Content-Type': 'audio/wav' },
          });
        }
        // Chunk 2 (prefetched while chunk 1 plays) fails with 504
        return new Response(JSON.stringify({ error: 'Neural TTS timed out' }), {
          status: 504,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as typeof fetch;

      clearVoiceAudioCache();
      speakCouncilSequence({
        steps: [
          {
            id: 'logic',
            turnId: 's1',
            role: 'Strategist',
            model: 'groq/llama-3.3-70b-versatile',
            round: 1,
            summary: 'Chunk one plays via neural TTS.',
          },
        ],
        verdictText: 'Chunk two fails prefetch and must fall back cleanly to browser TTS.',
        includeDebate: true,
        isDebateMode: true,
      });

      await new Promise((r) => setTimeout(r, 120));
      assert.ok(
        browserFallbackForChunk2 >= 1,
        'Prefetched chunk failure must trigger browser speechSynthesis fallback instead of silently failing',
      );

      // Case C: Both Neural TTS AND Browser speechSynthesis unavailable -> truthful onError + diagnostic
      delete (globalThis as Record<string, unknown>).speechSynthesis;
      delete (globalThis as Record<string, unknown>).SpeechSynthesisUtterance;

      clearVoiceDiagnostic();
      clearVoiceAudioCache();

      let reportedError: string | null = null;
      const diagEvents: string[] = [];
      const unsubDiag = subscribeVoiceDiagnostic((diag) => {
        if (diag) diagEvents.push(diag.kind);
      });

      speakSingleSegment(
        'This speech request has neither neural nor browser TTS available.',
        'judge',
        { playbackSpeed: 1, rateOffset: 0, pitchOffset: 0 },
        {
          onError: (err) => {
            reportedError = err.message;
          },
        },
      );

      await new Promise((r) => setTimeout(r, 80));
      unsubDiag();

      assert.ok(reportedError, 'onError must be called truthfully when all TTS engines fail');
      assert.ok(diagEvents.includes('tts_unavailable'), 'Must emit tts_unavailable diagnostic on total TTS failure');
    } finally {
      stopAllSpeech();
      clearVoiceAudioCache();
      clearVoiceDiagnostic();
      globalThis.fetch = origFetch;
      delete (globalThis as Record<string, unknown>).speechSynthesis;
      delete (globalThis as Record<string, unknown>).SpeechSynthesisUtterance;
      if (origWindow !== undefined) win.window = origWindow;
      else delete win.window;
      if (origAudio !== undefined) win.Audio = origAudio;
      else delete win.Audio;
    }
  }

  // -------------------------------------------------------------------------
  // 6. Cancellation, Interruption, Pause/Resume & Resource Cleanup
  // -------------------------------------------------------------------------
  console.log('6. Testing in-flight TTS abort on cancellation, speaker reset & listener cleanup...');
  {
    const win = globalThis as Record<string, unknown>;
    const origWindow = win.window;
    const origFetch = globalThis.fetch;
    win.window = globalThis;

    let fetchAborted = false;
    globalThis.fetch = ((_url: unknown, init?: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          fetchAborted = true;
          reject(new DOMException('Aborted', 'AbortError'));
        });
      });
    }) as typeof fetch;

    try {
      const stateTransitions: string[] = [];
      const unsubState = subscribeSpeechState((state) => {
        stateTransitions.push(state);
      });

      let lastSpeaker: string | null = 'initial';
      speakCouncilSequence({
        steps: [],
        verdictText: 'Long speech that will be cancelled while neural TTS fetch is in flight.',
        includeDebate: false,
        isDebateMode: false,
        onSpeakerChange: (memberId) => {
          lastSpeaker = memberId;
        },
      });

      await new Promise((r) => setTimeout(r, 20));
      pauseSpeech();
      assert.equal(isSpeechPaused(), true);
      resumeSpeech();
      assert.equal(isSpeechPaused(), false);

      stopAllSpeech();
      await new Promise((r) => setTimeout(r, 20));
      unsubState();

      assert.equal(fetchAborted, true, 'stopAllSpeech() must abort in-flight /api/tts fetch immediately');
      assert.equal(lastSpeaker, null, 'stopAllSpeech() must reset active speaker via onSpeakerChange(null, null)');
      assert.equal(isSpeechPaused(), false);
      const finalState = stateTransitions[stateTransitions.length - 1];
      assert.equal(finalState, 'idle');
    } finally {
      stopAllSpeech();
      clearVoiceAudioCache();
      globalThis.fetch = origFetch;
      if (origWindow !== undefined) win.window = origWindow;
      else delete win.window;
    }
  }

  // -------------------------------------------------------------------------
  // 7. HTTP Endpoint Integration: /api/transcribe and /api/tts Security & Validation
  // -------------------------------------------------------------------------
  console.log('7. Testing real createApiApp /api/transcribe and /api/tts validation, timeouts & credential safety...');
  {
    const { createApiApp } = await import('../server.ts');
    const projectId = getConfiguredFirebaseProjectId() || 'test-firebase-project';
    const nowSec = Math.floor(Date.now() / 1000);
    const callerVerificationOptions = {
      expectedProjectId: projectId,
      verifier: async (token: string) => {
        if (token === 'valid.alice.token') {
          return {
            aud: projectId,
            iss: `https://securetoken.google.com/${projectId}`,
            sub: 'user_alice_p5',
            uid: 'user_alice_p5',
            iat: nowSec - 10,
            exp: nowSec + 3600,
          } as DecodedIdToken;
        }
        throw new Error('Invalid token');
      },
    };
    const app = createApiApp({
      callerVerificationOptions,
      timeouts: {
        transcribeMs: 80,
        ttsMs: 80,
      },
    });

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      const guestTranscribeRes = await fetch(`${baseUrl}/api/transcribe`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          audioBase64: buildValidWebmBuffer(256).toString('base64'),
          mimeType: 'audio/webm',
        }),
      });
      assert.equal(guestTranscribeRes.status, 401);

      // 7a. Malformed / disguised audio rejected by real /api/transcribe + transcribeAudioBuffer with HTTP 400
      const badRes = await fetch(`${baseUrl}/api/transcribe`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer valid.alice.token',
        },
        body: JSON.stringify({
          audioBase64: Buffer.from('not-an-audio-container'.repeat(10)).toString('base64'),
          mimeType: 'audio/webm',
        }),
      });
      assert.equal(badRes.status, 400);
      const badBody = (await badRes.json()) as { error?: string; code?: string };
      assert.equal(badBody.code, 'malformed_audio');
      assert.ok(!JSON.stringify(badBody).includes('AIza'), 'Error payload must never leak API keys');

      // 7b. Unsupported MIME rejected with HTTP 400
      const badMimeRes = await fetch(`${baseUrl}/api/transcribe`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer valid.alice.token',
        },
        body: JSON.stringify({
          audioBase64: buildValidWebmBuffer(256).toString('base64'),
          mimeType: 'text/html',
        }),
      });
      assert.equal(badMimeRes.status, 400);

      // 7c. Non-speakable / punctuation-only text rejected on /api/tts with HTTP 400
      const emptyTtsRes = await fetch(`${baseUrl}/api/tts`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer valid.alice.token',
        },
        body: JSON.stringify({
          text: '... --- !!! ???',
          voiceName: 'Zephyr',
        }),
      });
      assert.equal(emptyTtsRes.status, 400);

      // 7d. Malformed upstream WAV buffer rejected on /api/tts with HTTP 503 (never returns broken 0-byte audio as 200)
      const brokenTtsApp = createApiApp({
        callerVerificationOptions,
        synthesizeHumanSpeech: async () => ({
          wavBuffer: Buffer.alloc(12), // invalid < 44 byte WAV header
          mimeType: 'audio/wav',
          voiceName: 'Zephyr',
          modelUsed: 'mock-broken',
        }),
      });
      const brokenServer = http.createServer(brokenTtsApp);
      await new Promise<void>((resolve) => brokenServer.listen(0, '127.0.0.1', resolve));
      const brokenPort = (brokenServer.address() as { port: number }).port;
      try {
        const brokenRes = await fetch(`http://127.0.0.1:${brokenPort}/api/tts`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer valid.alice.token',
          },
          body: JSON.stringify({ text: 'Hello world', voiceName: 'Zephyr' }),
        });
        assert.equal(brokenRes.status, 503);
      } finally {
        await new Promise<void>((resolve) => brokenServer.close(() => resolve()));
      }
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }

  console.log('\n✅ All Phase 5 Voice & Audio Reliability regression tests passed!');
}

run().catch((err) => {
  console.error('❌ Phase 5 regression test failed:', err);
  process.exit(1);
});
