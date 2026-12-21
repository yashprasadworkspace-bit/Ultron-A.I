import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import type { DecodedIdToken } from 'firebase-admin/auth';
import { createApiApp, type ApiAppDeps } from '../server.ts';
import { sanitizeFriendlyError } from '../server/aiEngine.ts';
import {
  consumeEndpointRateLimit,
  getConfiguredFirebaseProjectId,
  redactSensitiveSecrets,
  resetRateLimitStoresForTesting,
} from '../server/ledger.ts';
import {
  isBlockedBinaryContentType,
  normalizeGitHubRawUrl,
  resolveAndValidatePublicUrl,
  safeFetchText,
} from '../server/urlSafety.ts';

interface TestCase {
  suite: string;
  name: string;
  fn: () => void | Promise<void>;
}

const tests: TestCase[] = [];

function test(suite: string, name: string, fn: () => void | Promise<void>) {
  tests.push({ suite, name, fn });
}

interface RunningServer {
  baseUrl: string;
  close: () => Promise<void>;
}

async function startTestServer(deps: Partial<ApiAppDeps> = {}): Promise<RunningServer> {
  const projectId = getConfiguredFirebaseProjectId() || 'test-firebase-project';
  const nowSec = Math.floor(Date.now() / 1000);

  const mockVerifier = async (token: string): Promise<DecodedIdToken> => {
    if (token === 'valid.alice.token') {
      return {
        aud: projectId,
        iss: `https://securetoken.google.com/${projectId}`,
        sub: 'user_alice_1001',
        uid: 'user_alice_1001',
        iat: nowSec - 10,
        exp: nowSec + 3600,
        auth_time: nowSec - 10,
        firebase: { identities: {}, sign_in_provider: 'google.com' },
      } as DecodedIdToken;
    }
    if (token === 'valid.bob.token') {
      return {
        aud: projectId,
        iss: `https://securetoken.google.com/${projectId}`,
        sub: 'user_bob_2002',
        uid: 'user_bob_2002',
        iat: nowSec - 10,
        exp: nowSec + 3600,
        auth_time: nowSec - 10,
        firebase: { identities: {}, sign_in_provider: 'google.com' },
      } as DecodedIdToken;
    }
    throw new Error('Firebase ID token verification failed.');
  };

  const app = createApiApp({
    callerVerificationOptions: {
      expectedProjectId: projectId,
      verifier: mockVerifier,
    },
    runNormalMode: async (_payload, writer) => {
      writer.send('chunk', { text: 'Hello from mocked normal mode.' });
      writer.send('done', {
        fullText: 'Hello from mocked normal mode.',
        thinkingLabel: 'Mock',
        thinkingSteps: [],
        modelUsed: 'mock-model',
        fallbackUsed: false,
      });
    },
    runStrongDebateMode: async (_payload, writer) => {
      writer.send('done', {
        fullText: 'Hello from mocked debate mode.',
        thinkingLabel: 'Mock Debate',
        thinkingSteps: [],
        modelUsed: 'mock-debate',
        fallbackUsed: false,
      });
    },
    transcribeAudioBuffer: async () => ({
      transcript: 'mocked transcript',
      modelUsed: 'mock-transcribe',
    }),
    generateStudyPack: async ({ topic, level }) => ({
      topic,
      level,
      summary: 'Mock summary',
      keyPoints: ['Point 1'],
      formulas: [],
      revisionNotesMarkdown: '# Notes',
      mcqs: [
        {
          question: 'Q1?',
          options: ['A', 'B', 'C', 'D'],
          correctIndex: 0,
          explanation: 'Because A.',
        },
      ],
      modelUsed: 'mock-study',
      fallbackUsed: false,
    }),
    polishUserPrompt: async ({ prompt }) => ({
      original: prompt,
      polished: prompt,
      changed: false,
      modelUsed: 'mock-polish',
    }),
    distillTrainingRule: async () => ({
      rule: 'Be concise.',
      summary: 'Concise answers.',
      deltas: { warmth: 0, casual: 0, pull: 0, edge: 0 },
      modelUsed: 'mock-train',
    }),
    reflectAndEvolveMemory: async () => ({
      newMemories: [],
      didConsolidate: false,
      modelUsed: 'mock-evolve',
    }),
    synthesizeHumanSpeech: async () => ({
      wavBuffer: Buffer.alloc(64, 1),
      mimeType: 'audio/wav',
      voiceName: 'Zephyr',
      modelUsed: 'mock-tts',
    }),
    safeFetchText: async (url) => ({
      text: '<html><head><title>Example Page</title></head><body><p>Hello world content</p></body></html>',
      finalUrl: url,
      contentType: 'text/html; charset=utf-8',
    }),
    ...deps,
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

// =============================================================================
// SUITE 1: FIRESTORE RULES — CREDIT BALANCE & PROTECTED FIELD IMMUTABILITY
// =============================================================================

test('Firestore Rules', 'enforces initial creditsRemaining == 25, immutable creditsRemaining on update, no client profile deletion, and strict field allowlist', () => {
  const rulesText = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf8');
  const draftExists = fs.existsSync(path.resolve(process.cwd(), 'DRAFT_firestore.rules'));
  const blueprint = JSON.parse(
    fs.readFileSync(path.resolve(process.cwd(), 'firebase-blueprint.json'), 'utf8'),
  ) as {
    entities: {
      ChatThread: { properties: { mode: { enum: string[] } } };
      ChatMessage: { properties: { mode: { enum: string[] } } };
    };
  };

  assert.equal(draftExists, false, 'Duplicate DRAFT_firestore.rules should be removed');

  // Extract /users/{userId} match block
  const usersBlockMatch = rulesText.match(/match \/users\/\{userId\}\s*\{[\s\S]*?\n\s{4}\}/);
  assert.ok(usersBlockMatch, 'Expected match /users/{userId} block in firestore.rules');
  const usersBlock = usersBlockMatch[0];

  // Create must enforce exact initial creditsRemaining == 25
  assert.match(usersBlock, /allow create:[\s\S]*incoming\(\)\.creditsRemaining == 25/);

  // Update must pin creditsRemaining to existing value and exclude creditsRemaining from affectedKeys
  assert.match(usersBlock, /allow update:[\s\S]*incoming\(\)\.creditsRemaining == existing\(\)\.creditsRemaining/);
  assert.match(
    usersBlock,
    /affectedKeys\(\)\.hasOnly\(\['displayName', 'photoURL', 'updatedAt'\]\)/,
  );
  assert.doesNotMatch(usersBlock, /affectedKeys\(\)\.hasOnly\([^\)]*creditsRemaining/);

  // Client deletion of /users/{userId} must be denied to block delete-and-recreate credit reset
  assert.match(usersBlock, /allow delete:\s*if false;/);

  // Privilege escalation fields (role, plan, isAdmin) blocked by hasOnly allowlist in isValidUserProfile
  assert.match(
    rulesText,
    /function isValidUserProfile\(data, userId\)[\s\S]*data\.keys\(\)\.hasOnly\(\['uid', 'displayName', 'photoURL', 'creditsRemaining', 'createdAt', 'updatedAt'\]\)/,
  );

  // Fast mode aligned across rules and blueprint
  assert.match(rulesText, /function isValidMode\(val\)[\s\S]*val == 'fast'/);
  assert.ok(blueprint.entities.ChatThread.properties.mode.enum.includes('fast'));
  assert.ok(blueprint.entities.ChatMessage.properties.mode.enum.includes('fast'));
});

// =============================================================================
// SUITE 2: GUEST SESSION ROTATION & RATE-LIMIT BYPASS PROTECTION
// =============================================================================

test('Guest Rate Limit', 'guest /api/chat enforces 6/min normal limit, blocks guest debate with 401, and authed /api/chat enforces 30/min limit', async () => {
  resetRateLimitStoresForTesting();
  const srv = await startTestServer();
  try {
    // Guest debate mode is blocked with 401
    const guestDebate = await fetch(`${srv.baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: 'Debate this', mode: 'debate' }),
    });
    await guestDebate.text();
    assert.equal(guestDebate.status, 401, 'Guest debate mode must return 401');

    // Guest normal mode enforces 6/min even when rotating X-Ultron-Session
    let guestHit429At = -1;
    let guestRetryAfter = '';
    for (let i = 1; i <= 10; i++) {
      const res = await fetch(`${srv.baseUrl}/api/chat`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Ultron-Session': `rotated_session_${i}_${Date.now()}`,
        },
        body: JSON.stringify({ prompt: `Hello #${i}`, mode: 'normal' }),
      });
      await res.text();
      if (res.status === 429) {
        guestHit429At = i;
        guestRetryAfter = res.headers.get('retry-after') || '';
        assert.equal(res.headers.get('x-ratelimit-remaining'), '0');
        assert.equal(res.headers.get('x-ratelimit-limit'), '6');
        break;
      }
      assert.equal(res.status, 200, `Guest normal request ${i} should succeed before 6/min limit`);
    }
    assert.equal(guestHit429At, 7, '7th guest request from same IP with rotated X-Ultron-Session must return 429');
    assert.ok(Number(guestRetryAfter) >= 1, '429 response must include positive Retry-After header');

    // Authenticated user gets 30/min on /api/chat
    let authedHit429At = -1;
    for (let i = 1; i <= 35; i++) {
      const res = await fetch(`${srv.baseUrl}/api/chat`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer valid.alice.token',
        },
        body: JSON.stringify({ prompt: `Authed #${i}`, mode: 'normal' }),
      });
      await res.text();
      if (res.status === 429) {
        authedHit429At = i;
        assert.equal(res.headers.get('x-ratelimit-remaining'), '0');
        assert.equal(res.headers.get('x-ratelimit-limit'), '30');
        break;
      }
      assert.equal(res.status, 200, `Authed request ${i} should succeed before 30/min limit`);
    }
    assert.equal(authedHit429At, 31, '31st authed request must return 429');
  } finally {
    await srv.close();
  }
});

test('Guest Rate Limit', 'distinct verified Firebase users behind the same IP get independent rate-limit buckets', async () => {
  resetRateLimitStoresForTesting();
  const srv = await startTestServer();
  try {
    // Exhaust Alice's /api/fetch-skill bucket (15/min)
    for (let i = 1; i <= 15; i++) {
      const res = await fetch(`${srv.baseUrl}/api/fetch-skill`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer valid.alice.token',
        },
        body: JSON.stringify({ url: 'https://raw.githubusercontent.com/org/repo/main/SKILL.md' }),
      });
      await res.text();
      assert.equal(res.status, 200);
    }

    const alice16 = await fetch(`${srv.baseUrl}/api/fetch-skill`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer valid.alice.token',
      },
      body: JSON.stringify({ url: 'https://raw.githubusercontent.com/org/repo/main/SKILL.md' }),
    });
    assert.equal(alice16.status, 429, 'Alice 16th request must be rate limited');

    // Bob on the exact same IP still has his full quota
    const bob1 = await fetch(`${srv.baseUrl}/api/fetch-skill`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer valid.bob.token',
      },
      body: JSON.stringify({ url: 'https://raw.githubusercontent.com/org/repo/main/SKILL.md' }),
    });
    assert.equal(bob1.status, 200, 'Bob on same IP must have an independent authenticated bucket');
  } finally {
    await srv.close();
  }
});

// =============================================================================
// SUITE 3: ENDPOINT RATE LIMITING ON PREVIOUSLY UNPROTECTED ENDPOINTS
// =============================================================================

test('Endpoint Rate Limits', 'requires auth (401 for guests) and enforces 15/min on /api/transcribe, 20/min on /api/fetch-url, and 15/min on /api/fetch-skill', async () => {
  resetRateLimitStoresForTesting();
  const srv = await startTestServer();
  try {
    const guestTranscribe = await fetch(`${srv.baseUrl}/api/transcribe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ audioBase64: 'AAAA', mimeType: 'audio/webm' }),
    });
    assert.equal(guestTranscribe.status, 401);

    // 1. /api/transcribe (15/min for authenticated user)
    for (let i = 1; i <= 15; i++) {
      const res = await fetch(`${srv.baseUrl}/api/transcribe`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer valid.alice.token',
          'X-Ultron-Session': `transcribe_rot_${i}`,
        },
        body: JSON.stringify({ audioBase64: 'AAAA', mimeType: 'audio/webm' }),
      });
      assert.equal(res.status, 200);
    }
    const transcribe16 = await fetch(`${srv.baseUrl}/api/transcribe`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer valid.alice.token',
        'X-Ultron-Session': 'transcribe_rot_16',
      },
      body: JSON.stringify({ audioBase64: 'AAAA', mimeType: 'audio/webm' }),
    });
    assert.equal(transcribe16.status, 429);
    assert.ok(transcribe16.headers.get('retry-after'));

    // 2. /api/fetch-url (20/min)
    for (let i = 1; i <= 20; i++) {
      const res = await fetch(`${srv.baseUrl}/api/fetch-url`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer valid.alice.token',
          'X-Ultron-Session': `fetch_url_rot_${i}`,
        },
        body: JSON.stringify({ url: 'https://example.com/article' }),
      });
      assert.equal(res.status, 200);
    }
    const fetchUrl21 = await fetch(`${srv.baseUrl}/api/fetch-url`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer valid.alice.token',
        'X-Ultron-Session': 'fetch_url_rot_21',
      },
      body: JSON.stringify({ url: 'https://example.com/article' }),
    });
    assert.equal(fetchUrl21.status, 429);
    assert.ok(fetchUrl21.headers.get('retry-after'));

    // 3. /api/fetch-skill (15/min)
    for (let i = 1; i <= 15; i++) {
      const res = await fetch(`${srv.baseUrl}/api/fetch-skill`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer valid.alice.token',
          'X-Ultron-Session': `fetch_skill_rot_${i}`,
        },
        body: JSON.stringify({ url: 'https://raw.githubusercontent.com/org/repo/main/SKILL.md' }),
      });
      assert.equal(res.status, 200);
    }
    const fetchSkill16 = await fetch(`${srv.baseUrl}/api/fetch-skill`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer valid.alice.token',
        'X-Ultron-Session': 'fetch_skill_rot_16',
      },
      body: JSON.stringify({ url: 'https://raw.githubusercontent.com/org/repo/main/SKILL.md' }),
    });
    assert.equal(fetchSkill16.status, 429);
  } finally {
    await srv.close();
  }
});

// =============================================================================
// SUITE 4: UNAUTHORIZED ACCESS — FAIL CLOSED 401 ACROSS ALL SENSITIVE ENDPOINTS
// =============================================================================

test('Auth Boundaries', 'fails closed with 401 on invalid/forged Bearer tokens across every sensitive endpoint (including empty /api/evolve-memory)', async () => {
  resetRateLimitStoresForTesting();
  const srv = await startTestServer();
  try {
    const forgedHeaders = {
      'Content-Type': 'application/json',
      Authorization: 'Bearer forged.invalid.jwt',
    };

    const postEndpoints: Array<{ path: string; body: Record<string, unknown> }> = [
      { path: '/api/chat', body: { prompt: 'hello', mode: 'normal' } },
      { path: '/api/study-pack', body: { topic: 'Thermodynamics', level: 'University' } },
      { path: '/api/transcribe', body: { audioBase64: 'AAAA', mimeType: 'audio/webm' } },
      { path: '/api/polish-prompt', body: { prompt: 'fix this', mode: 'polish' } },
      { path: '/api/train-style', body: { feedback: 'Be direct' } },
      // Empty payload on /api/evolve-memory MUST STILL fail closed with 401 (never early-return 200)
      { path: '/api/evolve-memory', body: {} },
      { path: '/api/tts', body: { text: 'Hello world' } },
      { path: '/api/media/image', body: { prompt: 'system diagram', preferSvgDiagram: true } },
      { path: '/api/media/video', body: { prompt: 'ocean waves' } },
      { path: '/api/fetch-skill', body: { url: 'https://raw.githubusercontent.com/org/repo/main/SKILL.md' } },
      { path: '/api/fetch-url', body: { url: 'https://example.com' } },
    ];

    for (const ep of postEndpoints) {
      const res = await fetch(`${srv.baseUrl}${ep.path}`, {
        method: 'POST',
        headers: forgedHeaders,
        body: JSON.stringify(ep.body),
      });
      assert.equal(res.status, 401, `POST ${ep.path} must fail closed with 401 on invalid Bearer token`);
    }

    // Media asset GET also fails closed on forged Bearer token
    const mediaRes = await fetch(`${srv.baseUrl}/api/media/assets/nonexistent123`, {
      headers: { Authorization: 'Bearer forged.invalid.jwt' },
    });
    assert.equal(mediaRes.status, 401, 'GET /api/media/assets/:assetId must fail closed with 401 on invalid Bearer');

    // Unauthenticated guest fails closed with 401 on /api/evolve-memory; authenticated user succeeds
    const guestEvolve = await fetch(`${srv.baseUrl}/api/evolve-memory`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(guestEvolve.status, 401);

    const authedEvolve = await fetch(`${srv.baseUrl}/api/evolve-memory`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer valid.bob.token',
      },
      body: JSON.stringify({}),
    });
    assert.equal(authedEvolve.status, 200);
    const authedEvolveJson = (await authedEvolve.json()) as { modelUsed?: string };
    assert.equal(authedEvolveJson.modelUsed, 'skipped');

    // Legitimate verified Firebase user succeeds
    const authedTranscribe = await fetch(`${srv.baseUrl}/api/transcribe`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer valid.alice.token',
      },
      body: JSON.stringify({ audioBase64: 'AAAA', mimeType: 'audio/webm' }),
    });
    assert.equal(authedTranscribe.status, 200);
  } finally {
    await srv.close();
  }
});

// =============================================================================
// SUITE 5: SSRF, PORT RESTRICTION, DNS TIMEOUT, BINARY MIME & ABORT HARDENING
// =============================================================================

test('SSRF Hardening', 'blocks non-standard ports, binary MIME payloads, DNS timeouts, and honors AbortSignal', async () => {
  const publicDns = async () => [{ address: '93.184.216.34', family: 4 }];

  // Non-standard ports blocked for general URLs
  await assert.rejects(
    () => resolveAndValidatePublicUrl('http://example.com:8080/internal', false, publicDns),
    /standard HTTP \(80\) and HTTPS \(443\) ports/i,
  );
  await assert.rejects(
    () => resolveAndValidatePublicUrl('https://example.com:6379/', false, publicDns),
    /standard HTTP \(80\) and HTTPS \(443\) ports/i,
  );

  // Non-443 port blocked for GitHub skill URLs
  await assert.rejects(
    () =>
      resolveAndValidatePublicUrl(
        'https://raw.githubusercontent.com:8443/org/repo/main/SKILL.md',
        true,
        publicDns,
      ),
    /standard HTTPS port 443/i,
  );

  // Standard 80/443 allowed
  const ok80 = await resolveAndValidatePublicUrl('http://example.com:80/docs', false, publicDns);
  assert.equal(ok80.pinnedAddress.address, '93.184.216.34');
  const ok443 = await resolveAndValidatePublicUrl('https://example.com:443/docs', false, publicDns);
  assert.equal(ok443.pinnedAddress.address, '93.184.216.34');

  // DNS timeout rejects deterministically
  const hungDns = () => new Promise<Array<{ address: string; family: number }>>(() => {});
  await assert.rejects(
    () => resolveAndValidatePublicUrl('https://slow-dns.example.com', false, hungDns, undefined, 40),
    /DNS lookup timed out/i,
  );

  // AbortSignal rejects immediately
  const preAborted = new AbortController();
  preAborted.abort();
  await assert.rejects(
    () => safeFetchText('https://example.com/page', { lookupAll: publicDns, signal: preAborted.signal }),
    /aborted/i,
  );

  // Binary Content-Type detection & rejection in safeFetchText
  assert.equal(isBlockedBinaryContentType('application/octet-stream'), true);
  assert.equal(isBlockedBinaryContentType('image/png; charset=binary'), true);
  assert.equal(isBlockedBinaryContentType('application/pdf'), true);
  assert.equal(isBlockedBinaryContentType('text/html; charset=utf-8'), false);
  assert.equal(isBlockedBinaryContentType('application/json'), false);

  await assert.rejects(
    () =>
      safeFetchText('https://example.com/archive.bin', {
        lookupAll: publicDns,
        requestImpl: async () => ({
          statusCode: 200,
          headers: { 'content-type': 'application/octet-stream' },
          body: Buffer.from([0x00, 0x01, 0x02, 0x03]),
        }),
      }),
    /Unsupported binary content type/i,
  );

  // Malformed GitHub URL throws clean validation error
  assert.throws(() => normalizeGitHubRawUrl('not a valid url'), /valid http\(s\) URL/i);
});

test('SSRF Hardening', 'real /api/fetch-url and /api/fetch-skill reject localhost, metadata IP, and non-standard ports over HTTP', async () => {
  resetRateLimitStoresForTesting();
  // Use real safeFetchText (do not mock it)
  const srv = await startTestServer({ safeFetchText });
  try {
    const blockedUrls = [
      'http://127.0.0.1/secret',
      'http://169.254.169.254/latest/meta-data/',
      'http://localhost:3000/api/health',
      'https://example.com:8443/admin',
    ];
    for (const url of blockedUrls) {
      const res = await fetch(`${srv.baseUrl}/api/fetch-url`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer valid.alice.token',
        },
        body: JSON.stringify({ url }),
      });
      assert.equal(res.status, 400, `/api/fetch-url must reject ${url}`);
    }

    const nonGithubRes = await fetch(`${srv.baseUrl}/api/fetch-skill`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer valid.alice.token',
      },
      body: JSON.stringify({ url: 'https://evil.example.com/skill.md' }),
    });
    assert.equal(nonGithubRes.status, 400, '/api/fetch-skill must reject non-GitHub hosts');
  } finally {
    await srv.close();
  }
});

// =============================================================================
// SUITE 6: REQUEST SIZE LIMITS, MALFORMED JSON, TIMEOUTS & SECURITY HEADERS
// =============================================================================

test('Reliability & Boundaries', 'enforces per-route JSON size limits (413 JSON), clean 400 on malformed JSON, 504 on timeout, and security headers', async () => {
  resetRateLimitStoresForTesting();
  let abortedInHandler = false;

  const srv = await startTestServer({
    timeouts: {
      transcribeMs: 60,
      fetchUrlMs: 60,
    },
    transcribeAudioBuffer: async (_audio, _mime, signal) => {
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(resolve, 5_000);
        signal?.addEventListener(
          'abort',
          () => {
            clearTimeout(t);
            abortedInHandler = true;
            reject(new Error('Request aborted'));
          },
          { once: true },
        );
      });
      return { transcript: 'never', modelUsed: 'mock' };
    },
  });

  try {
    // 1. Security headers present and X-Powered-By removed; X-Frame-Options not DENY
    const healthRes = await fetch(`${srv.baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    assert.equal(healthRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(healthRes.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
    assert.equal(healthRes.headers.get('x-permitted-cross-domain-policies'), 'none');
    assert.equal(healthRes.headers.get('x-powered-by'), null);
    assert.notEqual((healthRes.headers.get('x-frame-options') || '').toUpperCase(), 'DENY');

    // Health payload leaks no API key values
    const healthText = await healthRes.text();
    assert.doesNotMatch(healthText, /\bAIza[0-9A-Za-z_-]{20,}\b/);
    assert.doesNotMatch(healthText, /\bsk-[0-9A-Za-z_-]{16,}\b/);

    // 1b. Unmatched /api/* returns JSON 404 (never SPA HTML 200)
    const missingApiRes = await fetch(`${srv.baseUrl}/api/nonexistent-route-xyz`);
    assert.equal(missingApiRes.status, 404);
    assert.match(missingApiRes.headers.get('content-type') || '', /application\/json/i);
    const missingApiJson = (await missingApiRes.json()) as { error?: string };
    assert.match(missingApiJson.error || '', /not found/i);

    // 2. Oversized >128KB payload to /api/fetch-url returns clean JSON 413
    const oversizedSmall = JSON.stringify({ url: 'https://example.com', pad: 'x'.repeat(200_000) });
    const res413Small = await fetch(`${srv.baseUrl}/api/fetch-url`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer valid.alice.token',
      },
      body: oversizedSmall,
    });
    assert.equal(res413Small.status, 413);
    const json413 = (await res413Small.json()) as { error?: string };
    assert.match(json413.error || '', /size limit/i);

    // 3. Oversized >1MB payload to /api/chat returns clean JSON 413
    const oversizedChat = JSON.stringify({ prompt: 'hi', pad: 'x'.repeat(1_200_000) });
    const res413Chat = await fetch(`${srv.baseUrl}/api/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer valid.alice.token',
      },
      body: oversizedChat,
    });
    assert.equal(res413Chat.status, 413);

    // 4. Malformed JSON returns clean JSON 400
    const res400 = await fetch(`${srv.baseUrl}/api/tts`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer valid.alice.token',
      },
      body: '{"text": "unterminated',
    });
    assert.equal(res400.status, 400);
    const json400 = (await res400.json()) as { error?: string };
    assert.match(json400.error || '', /malformed json/i);

    // 5. Route wall-clock timeout returns 504 and aborts downstream AbortSignal
    const res504 = await fetch(`${srv.baseUrl}/api/transcribe`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer valid.alice.token',
      },
      body: JSON.stringify({ audioBase64: 'AAAA', mimeType: 'audio/webm' }),
    });
    assert.equal(res504.status, 504);
    assert.equal(abortedInHandler, true, 'Downstream handler AbortSignal must be aborted on timeout');
  } finally {
    await srv.close();
  }
});

// =============================================================================
// SUITE 7: SECRET REDACTION & LEAST-PRIVILEGE GOOGLE DRIVE OAUTH
// =============================================================================

test('Secrets & OAuth', 'redacts provider keys and tokens from errors/logs and enforces least-privilege Drive scopes in src/lib/firebase.ts', () => {
  const sampleLeak =
    'Upstream error for https://api.example.com?key=AIzaSyTestFakeKey1234567890ABCDEFG with Authorization: Bearer eyJhbGciOiJSUzI1NiJ9.secret.sig and sk-or-v1-1234567890abcdef123456 and gsk_abcdefghijklmnop1234';
  const redacted = redactSensitiveSecrets(sampleLeak);
  assert.doesNotMatch(redacted, /AIzaSyTestFakeKey/);
  assert.doesNotMatch(redacted, /eyJhbGciOiJSUzI1NiJ9/);
  assert.doesNotMatch(redacted, /sk-or-v1-123456/);
  assert.doesNotMatch(redacted, /gsk_abcdefgh/);

  const friendly = sanitizeFriendlyError(new Error(sampleLeak));
  assert.doesNotMatch(friendly, /AIzaSyTestFakeKey/);
  assert.doesNotMatch(friendly, /sk-or-v1-/);

  // Verify least-privilege Drive scopes and decoupled basic sign-in in src/lib/firebase.ts
  const firebaseSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/lib/firebase.ts'), 'utf8');
  const scopesBlock = firebaseSrc.match(/export const SCOPES = \[([\s\S]*?)\] as const;/);
  assert.ok(scopesBlock, 'Expected SCOPES declaration in src/lib/firebase.ts');
  const declaredScopes = [...scopesBlock[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
  assert.deepEqual(
    declaredScopes,
    [
      'https://www.googleapis.com/auth/drive.readonly',
      'https://www.googleapis.com/auth/drive.file',
    ],
    'SCOPES must contain only least-privilege drive.readonly and drive.file',
  );
  assert.match(firebaseSrc, /signInWithPopup\(auth,\s*basicGoogleProvider\)/);
  assert.match(firebaseSrc, /signInWithPopup\(auth,\s*driveGoogleProvider\)/);

  // Confirm no server-side provider API key env vars are referenced anywhere in client src/
  const srcDir = path.resolve(process.cwd(), 'src');
  const walk = (dir: string): string[] => {
    const out: string[] = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) out.push(...walk(full));
      else if (/\.(ts|tsx|js|jsx)$/.test(entry.name)) out.push(full);
    }
    return out;
  };
  for (const file of walk(srcDir)) {
    const content = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(
      content,
      /\b(GEMINI_API_KEY|GROQ_API_KEY|OPENROUTER_API_KEY|HUGGINGFACE_API_KEY|OPENAI_API_KEY)\b/,
      `Client file ${file} must never reference provider secret env vars`,
    );
  }
});

test('Bounded Rate Store', 'consumeEndpointRateLimit enforces sliding window recovery cleanly and NEVER silently evicts active records under bucket saturation', async () => {
  resetRateLimitStoresForTesting();
  const makeReq = (ip: string) =>
    ({
      ip,
      header: () => undefined,
    }) as unknown as import('express').Request;

  const t0 = 1_700_000_000_000;
  const reqA = makeReq('198.51.100.77');
  const reqB = makeReq('198.51.100.78');
  const reqC = makeReq('198.51.100.79');

  const unauthedGuestBlocked = await consumeEndpointRateLimit('unit-window-closed', reqA, {
    maxRequests: 2,
    windowMs: 10_000,
    nowMs: t0,
    maxBuckets: 2,
  });
  assert.equal(unauthedGuestBlocked.ok, false);
  assert.equal(unauthedGuestBlocked.status, 401);

  // Caller A exhausts its 2-request quota in a store capped at maxBuckets: 2
  const a1 = await consumeEndpointRateLimit('unit-window', reqA, {
    maxRequests: 2,
    windowMs: 10_000,
    nowMs: t0,
    maxBuckets: 2,
    allowGuest: true,
  });
  const a2 = await consumeEndpointRateLimit('unit-window', reqA, {
    maxRequests: 2,
    windowMs: 10_000,
    nowMs: t0 + 1000,
    maxBuckets: 2,
    allowGuest: true,
  });
  const a3 = await consumeEndpointRateLimit('unit-window', reqA, {
    maxRequests: 2,
    windowMs: 10_000,
    nowMs: t0 + 2000,
    maxBuckets: 2,
    allowGuest: true,
  });
  assert.equal(a1.ok, true);
  assert.equal(a2.ok, true);
  assert.equal(a3.ok, false);
  assert.equal(a3.status, 429);
  assert.equal(a3.retryAfterSec, 8);

  // Caller B fills the 2nd bucket slot while Caller A is still active
  const b1 = await consumeEndpointRateLimit('unit-window', reqB, {
    maxRequests: 2,
    windowMs: 10_000,
    nowMs: t0 + 2500,
    maxBuckets: 2,
    allowGuest: true,
  });
  assert.equal(b1.ok, true);

  // Caller C arrives while both A and B are active at maxBuckets=2:
  // Store MUST fail closed with 429 and MUST NOT evict Caller A's active quota record!
  const c1 = await consumeEndpointRateLimit('unit-window', reqC, {
    maxRequests: 2,
    windowMs: 10_000,
    nowMs: t0 + 3000,
    maxBuckets: 2,
    allowGuest: true,
  });
  assert.equal(c1.ok, false);
  assert.equal(c1.status, 429, 'Saturated active bucket store must fail closed with 429');

  // Verify Caller A was NOT evicted and remains rate-limited at t0 + 3500
  const a4StillBlocked = await consumeEndpointRateLimit('unit-window', reqA, {
    maxRequests: 2,
    windowMs: 10_000,
    nowMs: t0 + 3500,
    maxBuckets: 2,
    allowGuest: true,
  });
  assert.equal(a4StillBlocked.ok, false, 'Active record for Caller A must never be evicted early');
  assert.equal(a4StillBlocked.status, 429);

  // Once both A's window (t0+1000) and B's window (t0+2500) expire (> t0+12_500), expired buckets are pruned and both A and C succeed
  const a5Recovered = await consumeEndpointRateLimit('unit-window', reqA, {
    maxRequests: 2,
    windowMs: 10_000,
    nowMs: t0 + 11_000,
    maxBuckets: 2,
    allowGuest: true,
  });
  const c2Recovered = await consumeEndpointRateLimit('unit-window', reqC, {
    maxRequests: 2,
    windowMs: 10_000,
    nowMs: t0 + 13_000,
    maxBuckets: 2,
    allowGuest: true,
  });
  assert.equal(a5Recovered.ok, true);
  assert.equal(c2Recovered.ok, true);
});

test('Media Stream & Async Error Handling', 'handles createReadStream errors before and after headers are sent on both full and Range paths, and routes pre-try async rejections to error middleware', async () => {
  resetRateLimitStoresForTesting();
  const { Readable } = await import('node:stream');

  let streamMode: 'pre-header-error' | 'mid-stream-error' | 'pre-try-throw' = 'pre-header-error';

  const srv = await startTestServer({
    resolveMediaAssetPath: (assetId: string) => {
      if (streamMode === 'pre-try-throw') {
        throw new Error('Simulated unexpected pre-try failure in resolveMediaAssetPath');
      }
      return {
        assetId,
        filePath: '/tmp/fake-asset.mp4',
        mimeType: 'video/mp4',
        ext: 'mp4',
        size: 100,
        metadataStatus: 'valid' as const,
        ownerKey: 'uid:user_alice_1001',
      };
    },
    createReadStream: ((_filePath: fs.PathLike, options?: unknown) => {
      const isRange = Boolean(options && typeof options === 'object' && 'start' in options);
      if (streamMode === 'pre-header-error') {
        const s = new Readable({
          read() {
            // Do nothing; error emitted on next tick before any data chunk flushes headers
          },
        });
        process.nextTick(() => {
          s.emit('error', new Error(isRange ? 'Range disk read failure' : 'Full disk read failure'));
        });
        return s as unknown as fs.ReadStream;
      }

      // mid-stream-error: push first chunk so headers + partial body flush, then emit stream error
      let pushed = false;
      const s = new Readable({
        read() {
          if (!pushed) {
            pushed = true;
            this.push(Buffer.from('PARTIAL_MEDIA_BYTES'));
            setTimeout(() => {
              this.emit('error', new Error(isRange ? 'Mid-stream range I/O error' : 'Mid-stream full I/O error'));
            }, 15);
          }
        },
      });
      return s as unknown as fs.ReadStream;
    }) as typeof fs.createReadStream,
  });

  try {
    // 0. Unauthenticated request fails closed with 401
    const unauthMedia = await fetch(`${srv.baseUrl}/api/media/assets/a1b2c3d4e5f6a1b2`);
    assert.equal(unauthMedia.status, 401);

    // 1. Pre-header stream error on full asset path -> returns clean HTTP 500 JSON
    streamMode = 'pre-header-error';
    const fullPreErr = await fetch(`${srv.baseUrl}/api/media/assets/a1b2c3d4e5f6a1b2`, {
      headers: { Authorization: 'Bearer valid.alice.token' },
    });
    assert.equal(fullPreErr.status, 500);
    const fullPreJson = (await fullPreErr.json()) as { error?: string };
    assert.match(fullPreJson.error || '', /Error streaming media asset/i);

    // 2. Pre-header stream error on Range (206) path -> returns clean HTTP 500 JSON
    const rangePreErr = await fetch(`${srv.baseUrl}/api/media/assets/a1b2c3d4e5f6a1b2`, {
      headers: { Range: 'bytes=0-49', Authorization: 'Bearer valid.alice.token' },
    });
    assert.equal(rangePreErr.status, 500);
    const rangePreJson = (await rangePreErr.json()) as { error?: string };
    assert.match(rangePreJson.error || '', /Error streaming media asset/i);

    // 3. Mid-stream error AFTER headers/chunk sent on full asset path -> terminates stream cleanly without crashing server
    streamMode = 'mid-stream-error';
    try {
      const fullMidRes = await fetch(`${srv.baseUrl}/api/media/assets/a1b2c3d4e5f6a1b2`, {
        headers: { Authorization: 'Bearer valid.alice.token' },
      });
      await fullMidRes.text();
    } catch {
      // Expected premature socket/chunk close after headers were already flushed
    }

    // 4. Mid-stream error AFTER headers/chunk sent on Range (206) path -> terminates stream cleanly without crashing server
    try {
      const rangeMidRes = await fetch(`${srv.baseUrl}/api/media/assets/a1b2c3d4e5f6a1b2`, {
        headers: { Range: 'bytes=0-49', Authorization: 'Bearer valid.alice.token' },
      });
      await rangeMidRes.text();
    } catch {
      // Expected premature socket/chunk close after 206 headers were already flushed
    }

    // 5. Pre-try synchronous/async rejection inside asyncHandler route reaches central Express error middleware (HTTP 500 JSON)
    streamMode = 'pre-try-throw';
    const asyncErrRes = await fetch(`${srv.baseUrl}/api/media/assets/a1b2c3d4e5f6a1b2`, {
      headers: { Authorization: 'Bearer valid.alice.token' },
    });
    assert.equal(asyncErrRes.status, 500);
    assert.match(asyncErrRes.headers.get('content-type') || '', /application\/json/i);
    const asyncErrJson = (await asyncErrRes.json()) as { error?: string };
    assert.match(asyncErrJson.error || '', /unexpected server error/i);
  } finally {
    await srv.close();
  }
});

async function runAll() {
  let passed = 0;
  let failed = 0;

  for (const t of tests) {
    try {
      await t.fn();
      passed++;
      console.log(`  PASS  [${t.suite}] ${t.name}`);
    } catch (err) {
      failed++;
      console.error(`  FAIL  [${t.suite}] ${t.name}`);
      console.error('       ', err instanceof Error ? err.stack || err.message : err);
    }
  }

  console.log(`\nPhase 1 Security Hardening Tests: ${passed} passed, ${failed} failed.`);
  if (failed > 0) {
    process.exit(1);
  }
}

void runAll();

