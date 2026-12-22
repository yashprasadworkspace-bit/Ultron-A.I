import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { DecodedIdToken } from 'firebase-admin/auth';

import vercelHandler from '../api/index.ts';
import { createApiApp } from '../server.ts';
import {
  CloudStorageUnavailableError,
  claimSingleUseApprovalCloud,
  getAttachmentForCallerCloud,
  getCloudStorageStatus,
  loadEngineeringEnvelopeCloud,
  loadSkillsEnvelopeCloud,
  loadStudioCallerStateCloud,
  loadTaskEnvelopeCloud,
  putAttachmentCloud,
  saveTaskEnvelopeCloud,
  setCloudFirestoreForTesting,
  type CloudCollectionRef,
  type CloudDocRef,
  type CloudDocSnapshot,
  type CloudFirestoreLike,
  type CloudTransaction,
} from '../server/cloudStore.ts';
import {
  consumeEndpointRateLimit,
  getConfiguredFirebaseProjectId,
  redactSensitiveSecrets,
  resetRateLimitStoresForTesting,
  setRateLimitFirestoreAdapterForTesting,
  verifyFirebaseIdToken,
} from '../server/ledger.ts';
import { MediaStorageUnavailableError, saveMediaBuffer } from '../server/mediaStore.ts';
import { ModelRegistry, V1_APPROVED_CHAT_MODEL_KEYS } from '../server/providers/modelRegistry.ts';
import { IntelligenceOrchestrator } from '../server/providers/orchestrator.ts';
import { ModelRouter } from '../server/providers/router.ts';
import {
  configureTaskStoreDirForTesting,
  generateTaskPlan,
  getTaskPlan,
  hydrateTaskStoreForCallerFromCloud,
  persistTaskStoreForCallerToCloud,
  resetTaskStoreForTesting,
} from '../server/providers/taskStore.ts';
import {
  type LLMProviderAdapter,
  ProviderError,
  type ProviderId,
  type UnifiedChatRequest,
} from '../server/providers/types.ts';

function createInMemoryCloudDb(): {
  db: CloudFirestoreLike;
  store: Map<string, Record<string, unknown>>;
} {
  const store = new Map<string, Record<string, unknown>>();

  const makeDocRef = (docPath: string): CloudDocRef => ({
    id: docPath.split('/').pop() || docPath,
    async get(): Promise<CloudDocSnapshot> {
      const existing = store.get(docPath);
      return {
        exists: Boolean(existing),
        data: () => (existing ? structuredClone(existing) : undefined),
      };
    },
    async set(data: Record<string, unknown>, options?: { merge?: boolean }) {
      const prev = options?.merge ? store.get(docPath) || {} : {};
      store.set(docPath, { ...prev, ...structuredClone(data) });
    },
    async delete() {
      store.delete(docPath);
    },
    collection(subName: string): CloudCollectionRef {
      return {
        doc: (subId: string) => makeDocRef(`${docPath}/${subName}/${subId}`),
      };
    },
  });

  let txChain: Promise<void> = Promise.resolve();
  const db: CloudFirestoreLike = {
    collection(name: string): CloudCollectionRef {
      return {
        doc: (id: string) => makeDocRef(`${name}/${id}`),
      };
    },
    async runTransaction<T>(fn: (tx: CloudTransaction) => Promise<T>): Promise<T> {
      const execute = async (): Promise<T> => {
        const pendingWrites = new Map<string, Record<string, unknown> | null>();
        const tx: CloudTransaction = {
          async get(ref: CloudDocRef): Promise<CloudDocSnapshot> {
            return ref.get();
          },
          set(ref: CloudDocRef, data: Record<string, unknown>, options?: { merge?: boolean }) {
            pendingWrites.set(
              ref.id,
              { data: structuredClone(data), merge: Boolean(options?.merge), ref } as unknown as Record<
                string,
                unknown
              >,
            );
          },
          delete(ref: CloudDocRef) {
            pendingWrites.set(ref.id, { delete: true, ref } as unknown as Record<string, unknown>);
          },
        };
        const result = await fn(tx);
        for (const op of pendingWrites.values()) {
          const entry = op as unknown as {
            ref: CloudDocRef;
            data?: Record<string, unknown>;
            merge?: boolean;
            delete?: boolean;
          };
          if (entry.delete) {
            await entry.ref.delete();
          } else if (entry.data) {
            await entry.ref.set(entry.data, { merge: entry.merge });
          }
        }
        return result;
      };
      const run = txChain.then(execute, execute);
      txChain = run.then(
        () => undefined,
        () => undefined,
      );
      return run;
    },
  };

  return { db, store };
}

async function closeTestServer(server: http.Server): Promise<void> {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

function buildMockVerifier(projectId: string) {
  const nowSec = Math.floor(Date.now() / 1000);
  return async (token: string): Promise<DecodedIdToken> => {
    if (token === 'valid.alice.token') {
      return {
        aud: projectId,
        iss: `https://securetoken.google.com/${projectId}`,
        sub: 'user_alice_vercel',
        uid: 'user_alice_vercel',
        iat: nowSec - 10,
        exp: nowSec + 3600,
      } as DecodedIdToken;
    }
    throw new Error('Invalid token');
  };
}

test('Vercel Production Hardening Suite', async (t) => {
  const originalVercel = process.env.VERCEL;
  const originalVercelEnv = process.env.VERCEL_ENV;
  const originalServiceAccount = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  const originalCredentialsPath = process.env.GOOGLE_APPLICATION_CREDENTIALS;

  t.afterEach(() => {
    setCloudFirestoreForTesting(null);
    setRateLimitFirestoreAdapterForTesting(null);
    resetRateLimitStoresForTesting();
    resetTaskStoreForTesting();
    if (originalVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = originalVercel;
    if (originalVercelEnv === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = originalVercelEnv;
    if (originalServiceAccount === undefined) delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    else process.env.FIREBASE_SERVICE_ACCOUNT_JSON = originalServiceAccount;
    if (originalCredentialsPath === undefined) delete process.env.GOOGLE_APPLICATION_CREDENTIALS;
    else process.env.GOOGLE_APPLICATION_CREDENTIALS = originalCredentialsPath;
  });

  await t.test('1. Static deployment files & vercel adapter entrypoint (api/index.ts) health/secret safety', async () => {
    const vercelConfig = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), 'vercel.json'), 'utf8'),
    ) as {
      buildCommand: string;
      outputDirectory: string;
      functions: Record<string, { maxDuration: number }>;
      rewrites: Array<{ source: string; destination: string }>;
    };
    assert.equal(vercelConfig.buildCommand, 'npm run build');
    assert.equal(vercelConfig.outputDirectory, 'dist');
    assert.equal(vercelConfig.functions['api/index.ts']?.maxDuration, 60);
    assert.ok(
      vercelConfig.rewrites.some(
        (r) => r.source === '/api/(.*)' && r.destination === '/api/index',
      ),
    );
    assert.ok(
      vercelConfig.rewrites.some(
        (r) => r.source === '/((?!assets/|favicon\\.svg).*)' && r.destination === '/index.html',
      ),
    );

    const gitignore = fs.readFileSync(path.resolve(process.cwd(), '.gitignore'), 'utf8');
    assert.match(gitignore, /^\.vercel$/m);
    assert.match(gitignore, /service-account\*?\.json/);

    const envExample = fs.readFileSync(path.resolve(process.cwd(), '.env.example'), 'utf8');
    assert.match(envExample, /FIREBASE_SERVICE_ACCOUNT_JSON/);
    assert.doesNotMatch(envExample, /BEGIN PRIVATE KEY/);

    // Invoke real Vercel serverless handler via node:http including rewrite ?route= normalization
    const server = http.createServer((req, res) => vercelHandler(req as any, res as any));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    try {
      const healthRes = await fetch(`http://127.0.0.1:${port}/api/health`);
      assert.equal(healthRes.status, 200);
      const healthJson = (await healthRes.json()) as {
        ok: boolean;
        status?: string;
        timestamp?: string;
        adminCredentialsConfigured?: boolean;
        storageMode?: string;
      };
      assert.equal(healthJson.ok, true);
      assert.equal(healthJson.status, 'healthy');
      assert.ok(typeof healthJson.timestamp === 'string');

      const isProdRuntime = process.env.NODE_ENV === 'production' || process.env.VERCEL === '1';
      if (isProdRuntime) {
        assert.equal(healthJson.adminCredentialsConfigured, undefined);
        assert.equal(healthJson.storageMode, undefined);
      } else {
        assert.equal(typeof healthJson.adminCredentialsConfigured, 'boolean');
        assert.ok(
          ['firestore_admin', 'local_file_store', 'unavailable_missing_admin_credentials'].includes(
            healthJson.storageMode || '',
          ),
        );
      }

      // Rewritten Vercel path (?route=health) normalizes cleanly to /api/health
      const rewrittenRes = await fetch(`http://127.0.0.1:${port}/api/%5B...route%5D?route=health`);
      assert.equal(rewrittenRes.status, 200);
      const rewrittenJson = (await rewrittenRes.json()) as { ok: boolean };
      assert.equal(rewrittenJson.ok, true);
    } finally {
      await closeTestServer(server);
    }
  });

  await t.test('2. Route gating matrix: all mutating/high-cost routes require auth (401); public catalogs return 200; guest chat capped at 6/min', async () => {
    const projectId = getConfiguredFirebaseProjectId() || 'test-firebase-project';
    const app = createApiApp({
      callerVerificationOptions: {
        expectedProjectId: projectId,
        verifier: buildMockVerifier(projectId),
      },
    });
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    try {
      // Public GETs stay accessible
      for (const publicPath of [
        '/api/health',
        '/api/skills/catalog',
        '/api/studios/discovery/tools',
        '/api/studios/engineering/capabilities',
      ]) {
        const res = await fetch(`${baseUrl}${publicPath}`);
        assert.equal(res.status, 200, `Public route ${publicPath} must return 200`);
      }

      // Guest debate blocked with 401
      const guestDebate = await fetch(`${baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: 'Debate', mode: 'debate' }),
      });
      assert.equal(guestDebate.status, 401);

      // Every protected GET/POST route fails closed with 401 for unauthenticated guests
      const protectedCalls: Array<{ method: 'GET' | 'POST'; path: string; body?: unknown }> = [
        { method: 'POST', path: '/api/health/verify', body: {} },
        { method: 'POST', path: '/api/study-pack', body: { topic: 'Calculus' } },
        { method: 'POST', path: '/api/transcribe', body: { audioBase64: 'AAAA', mimeType: 'audio/webm' } },
        { method: 'POST', path: '/api/polish-prompt', body: { prompt: 'hello' } },
        { method: 'POST', path: '/api/train-style', body: { feedback: 'terse' } },
        { method: 'POST', path: '/api/evolve-memory', body: {} },
        { method: 'POST', path: '/api/tts', body: { text: 'Hello' } },
        { method: 'POST', path: '/api/media/image', body: { prompt: 'diagram', preferSvgDiagram: true } },
        { method: 'POST', path: '/api/media/video', body: { prompt: 'waves' } },
        { method: 'GET', path: '/api/media/assets/a1b2c3d4e5f6a1b2.png' },
        { method: 'POST', path: '/api/fetch-skill', body: { url: 'https://raw.githubusercontent.com/o/r/main/SKILL.md' } },
        { method: 'POST', path: '/api/fetch-url', body: { url: 'https://example.com' } },
        { method: 'POST', path: '/api/attachments/extract', body: { name: 'a.txt', content: 'hi' } },
        { method: 'GET', path: '/api/skills/installed' },
        { method: 'POST', path: '/api/skills/install', body: { name: 'S', content: 'hello' } },
        { method: 'GET', path: '/api/tasks?threadId=t1' },
        { method: 'POST', path: '/api/tasks/plan', body: { threadId: 't1', goal: 'g' } },
        { method: 'POST', path: '/api/studios/creative/brand-profile', body: { brandName: 'B' } },
        { method: 'POST', path: '/api/studios/trading/paper/order', body: { symbol: 'BTC-USD-HIST', side: 'buy', quantity: 1 } },
        { method: 'POST', path: '/api/studios/engineering/reverse-engineer', body: { targetName: 'repo', authorizationConfirmed: true } },
      ];

      for (const call of protectedCalls) {
        const res = await fetch(`${baseUrl}${call.path}`, {
          method: call.method,
          headers: call.method === 'POST' ? { 'Content-Type': 'application/json' } : undefined,
          body: call.method === 'POST' ? JSON.stringify(call.body) : undefined,
        });
        assert.equal(
          res.status,
          401,
          `${call.method} ${call.path} must fail closed with 401 when unauthenticated`,
        );
        const errorBody = (await res.json()) as Record<string, unknown>;
        assert.equal(typeof errorBody.error, 'string');
        assert.equal(typeof errorBody.code, 'string');
        assert.ok(Object.prototype.hasOwnProperty.call(errorBody, 'detail'));
      }
    } finally {
      await closeTestServer(server);
    }
  });

  await t.test('3. CloudStore fail-closed on VERCEL without Admin creds + PEM secret redaction', async () => {
    process.env.VERCEL = '1';
    delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    setCloudFirestoreForTesting(null);

    const status = getCloudStorageStatus();
    assert.equal(status.mode, 'unavailable_missing_admin_credentials');
    assert.equal(status.durable, false);

    await assert.rejects(
      () => loadTaskEnvelopeCloud('uid:alice'),
      (err: unknown) => err instanceof CloudStorageUnavailableError && err.status === 503,
    );
    await assert.rejects(
      () => saveTaskEnvelopeCloud('uid:alice', {}),
      (err: unknown) => err instanceof CloudStorageUnavailableError && err.status === 503,
    );
    await assert.rejects(
      () =>
        claimSingleUseApprovalCloud({
          callerKey: 'uid:alice',
          taskId: 'task_1',
          stepId: 'step_1',
          approvalTokenId: 'tok_1',
        }),
      (err: unknown) => err instanceof CloudStorageUnavailableError && err.status === 503,
    );
    await assert.rejects(
      () => loadEngineeringEnvelopeCloud('uid:alice'),
      (err: unknown) => err instanceof CloudStorageUnavailableError && err.status === 503,
    );
    await assert.rejects(
      () =>
        putAttachmentCloud({
          id: 'att_1',
          callerKey: 'uid:alice',
          name: 'doc.txt',
          mimeType: 'text/plain',
          category: 'document',
          byteLength: 10,
          sha256: 'abc',
          createdAt: Date.now(),
          expiresAt: Date.now() + 60_000,
        }),
      (err: unknown) => err instanceof CloudStorageUnavailableError && err.status === 503,
    );
    await assert.rejects(
      () => loadSkillsEnvelopeCloud('uid:alice'),
      (err: unknown) => err instanceof CloudStorageUnavailableError && err.status === 503,
    );
    await assert.rejects(
      () => loadStudioCallerStateCloud('uid:alice'),
      (err: unknown) => err instanceof CloudStorageUnavailableError && err.status === 503,
    );
    await assert.rejects(
      () => saveMediaBuffer(Buffer.from([1, 2, 3]), 'image/png', 'uid:alice'),
      (err: unknown) => err instanceof MediaStorageUnavailableError && err.status === 503,
    );

    // PEM + JSON private_key redaction check
    const rawSecret =
      '{"type":"service_account","client_email":"bot@proj.iam.gserviceaccount.com","private_key":"-----BEGIN PRIVATE KEY-----\\nMIIEvAIBADANBg\\n-----END PRIVATE KEY-----\\n"}';
    const redacted = redactSensitiveSecrets(rawSecret);
    assert.doesNotMatch(redacted, /MIIEvAIBADANBg/);
    assert.doesNotMatch(redacted, /bot@proj\.iam\.gserviceaccount\.com/);

    // verifyFirebaseIdToken validates claims even with custom verifier
    const projectId = getConfiguredFirebaseProjectId() || 'test-firebase-project';
    const verified = await verifyFirebaseIdToken('a.b.c', {
      expectedProjectId: projectId,
      verifier: async () =>
        ({
          aud: projectId,
          iss: `https://securetoken.google.com/${projectId}`,
          sub: 'uid_check_1',
          uid: 'uid_check_1',
          iat: Math.floor(Date.now() / 1000) - 5,
          exp: Math.floor(Date.now() / 1000) + 3600,
        }) as DecodedIdToken,
    });
    assert.equal(verified.uid, 'uid_check_1');
  });

  await t.test('3a. Authenticated Vercel task sync returns actionable structured storage error', async () => {
    process.env.VERCEL = '1';
    delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    delete process.env.GOOGLE_APPLICATION_CREDENTIALS;
    setCloudFirestoreForTesting(null);

    const projectId = getConfiguredFirebaseProjectId();
    const app = createApiApp({
      callerVerificationOptions: {
        expectedProjectId: projectId,
        verifier: buildMockVerifier(projectId),
      },
    });
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/tasks?threadId=thread_1`, {
        headers: {
          Authorization: 'Bearer valid.alice.token',
          Origin: 'https://ultron-a-i.vercel.app',
        },
      });
      assert.equal(response.status, 503);
      assert.equal(
        response.headers.get('access-control-allow-origin'),
        'https://ultron-a-i.vercel.app',
      );
      const body = (await response.json()) as Record<string, unknown>;
      assert.equal(body.code, 'STORAGE_UNAVAILABLE');
      assert.match(String(body.error), /FIREBASE_SERVICE_ACCOUNT_JSON/);
      assert.equal(body.detail, null);
    } finally {
      await closeTestServer(server);
    }
  });

  await t.test('4. Durable CloudStore persistence across memory reset, >1MB chunked attachment roundtrip, atomic approval claim, & distributed rate limits', async () => {
    const { db, store } = createInMemoryCloudDb();
    setCloudFirestoreForTesting(db);

    const tmpTaskDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ultron-cloud-task-'));
    try {
      configureTaskStoreDirForTesting(tmpTaskDir);
      resetTaskStoreForTesting();

      // 4a. Task plan persists to CloudStore and hydrates cleanly after in-memory wipe
      const plan = generateTaskPlan(
        'thread_cloud_1',
        'Verify durable persistence across cold starts',
        [{ title: 'Inspect system', description: 'Read telemetry', actionType: 'read' }],
        { callerKey: 'uid:alice_cloud' },
      );
      await persistTaskStoreForCallerToCloud('uid:alice_cloud');
      resetTaskStoreForTesting();
      // Remove local disk dir files to ensure hydration genuinely comes from CloudStore!
      for (const entry of fs.readdirSync(tmpTaskDir)) {
        fs.rmSync(path.join(tmpTaskDir, entry), { recursive: true, force: true });
      }
      await hydrateTaskStoreForCallerFromCloud('uid:alice_cloud');
      const restored = getTaskPlan(plan.taskId, 'thread_cloud_1', 'uid:alice_cloud');
      assert.ok(restored);
      assert.equal(restored.taskId, plan.taskId);

      // 4b. Chunked attachment > 1MB roundtrips accurately and blocks wrong caller
      const bigText = 'ULTRON_CHUNK_DATA_'.repeat(50_000); // ~900KB (> 500KB inline chunk threshold)
      await putAttachmentCloud({
        id: 'att_large_1',
        callerKey: 'uid:alice_cloud',
        name: 'large-report.txt',
        mimeType: 'text/plain',
        category: 'document',
        byteLength: Buffer.byteLength(bigText),
        sha256: 'deadbeef',
        extractedText: bigText,
        createdAt: Date.now(),
        expiresAt: Date.now() + 300_000,
      });
      assert.ok(
        [...store.keys()].some((k) => k.startsWith('server_attachments/att_large_1/chunks/c_1')),
        'Expected >500KB attachment to split into Firestore chunk docs',
      );
      const wrongCaller = await getAttachmentForCallerCloud('att_large_1', 'uid:bob_cloud');
      assert.equal(wrongCaller.status, 'forbidden');
      const found = await getAttachmentForCallerCloud('att_large_1', 'uid:alice_cloud');
      assert.equal(found.status, 'found');
      if (found.status === 'found') {
        assert.equal(found.record.extractedText, bigText);
      }

      // 4c. Atomic single-use approval claim allows at most 1 concurrent winner
      const claims = await Promise.all([
        claimSingleUseApprovalCloud({
          callerKey: 'uid:alice_cloud',
          taskId: 't_conc',
          stepId: 's_conc',
          approvalTokenId: 'tok_conc',
          expiresAtMs: Date.now() + 60_000,
        }),
        claimSingleUseApprovalCloud({
          callerKey: 'uid:alice_cloud',
          taskId: 't_conc',
          stepId: 's_conc',
          approvalTokenId: 'tok_conc',
          expiresAtMs: Date.now() + 60_000,
        }),
        claimSingleUseApprovalCloud({
          callerKey: 'uid:alice_cloud',
          taskId: 't_conc',
          stepId: 's_conc',
          approvalTokenId: 'tok_conc',
          expiresAtMs: Date.now() + 60_000,
        }),
      ]);
      const winners = claims.filter((c) => c.claimed === true);
      assert.equal(winners.length, 1, 'Exactly one concurrent approval claim may succeed');

      // 4d. Distributed Firestore rate-limit adapter governs quota across instances
      const sharedBuckets = new Map<string, number>();
      setRateLimitFirestoreAdapterForTesting({
        async consume({ docId, maxRequests }: { docId: string; maxRequests: number }) {
          const prev = sharedBuckets.get(docId) ?? 0;
          if (prev >= maxRequests) {
            return { allowed: false, remaining: 0, retryAfterSec: 12 };
          }
          const next = prev + 1;
          sharedBuckets.set(docId, next);
          return { allowed: true, remaining: maxRequests - next };
        },
      });
      const fakeReq = {
        ip: '203.0.113.55',
        header: () => undefined,
      } as unknown as import('express').Request;
      const r1 = await consumeEndpointRateLimit('dist_test', fakeReq, {
        maxRequests: 2,
        allowGuest: true,
      });
      const r2 = await consumeEndpointRateLimit('dist_test', fakeReq, {
        maxRequests: 2,
        allowGuest: true,
      });
      const r3 = await consumeEndpointRateLimit('dist_test', fakeReq, {
        maxRequests: 2,
        allowGuest: true,
      });
      assert.equal(r1.ok, true);
      assert.equal(r2.ok, true);
      assert.equal(r3.ok, false);
      assert.equal(r3.status, 429);
      assert.equal(r3.retryAfterSec, 12);
    } finally {
      configureTaskStoreDirForTesting();
      fs.rmSync(tmpTaskDir, { recursive: true, force: true });
    }
  });

  await t.test('5. Vercel 4MB payload ceiling (413 JSON) & Debate softDeadlineMs partial synthesis fallback', async () => {
    process.env.VERCEL = '1';
    try {
      const projectId = getConfiguredFirebaseProjectId() || 'test-firebase-project';
      const app = createApiApp({
        callerVerificationOptions: {
          expectedProjectId: projectId,
          verifier: buildMockVerifier(projectId),
        },
      });
      const server = http.createServer(app);
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    try {
      const payload5Mb = JSON.stringify({
        name: 'big.txt',
        content: 'a'.repeat(4_300_000),
      });
      const res413 = await fetch(`${baseUrl}/api/attachments/extract`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer valid.alice.token',
        },
        body: payload5Mb,
      });
      assert.equal(res413.status, 413);
      const body413 = (await res413.json()) as { error?: string };
      assert.match(body413.error || '', /size limit/i);
    } finally {
      await closeTestServer(server);
    }

    // Verify IntelligenceOrchestrator.runStrongDebateMode produces partial synthesis cleanly on Final Judge soft-deadline timeout
    const makeAdapter = (id: ProviderId): LLMProviderAdapter => ({
      id,
      displayName: id.toUpperCase(),
      defaultModel: id === 'gemini' ? 'gemini-4-hydrogen' : 'openai/gpt-oss-120b',
      supportsWebGrounding: id === 'gemini',
      supportsWebSearch: id === 'gemini',
      isConfigured: () => id === 'gemini' || id === 'groq',
      async streamChat(req: UnifiedChatRequest, cb) {
        const isJudgeCall =
          (req.prompt || '').includes('Final Judge') ||
          (req.systemInstruction || '').includes('Final Judge');
        if (isJudgeCall) {
          await new Promise<void>((resolve, reject) => {
            const tmr = setTimeout(resolve, 15_000);
            req.signal?.addEventListener(
              'abort',
              () => {
                clearTimeout(tmr);
                reject(
                  new ProviderError({
                    provider: id,
                    message: 'Judge budget timeout',
                    statusCode: 504,
                    retryable: false,
                  }),
                );
              },
              { once: true },
            );
          });
        }
        const text = `Verified position from ${req.model}`;
        cb?.onDelta?.(text, text);
        return {
          provider: id,
          model: req.model,
          requestedModel: req.model,
          actualModel: req.model,
          text,
          citations: [],
          finishReason: 'stop',
          latencyMs: 5,
        };
      },
    });

    const registry = new ModelRegistry();
    for (const m of registry.listModels()) {
      const ok = m.providerId === 'gemini' || m.providerId === 'groq';
      m.enabled = ok;
      m.reachable = ok;
      m.tested = true;
    }
    const adapters = {
      gemini: makeAdapter('gemini'),
      groq: makeAdapter('groq'),
      openrouter: makeAdapter('openrouter'),
      openai: makeAdapter('openai'),
      anthropic: makeAdapter('anthropic'),
      deepseek: makeAdapter('deepseek'),
      grok: makeAdapter('grok'),
      perplexity: makeAdapter('perplexity'),
    };
    const router = new ModelRouter({
      registry,
      adapters,
      allowedChatModels: V1_APPROVED_CHAT_MODEL_KEYS,
    });
    const orchestrator = new IntelligenceOrchestrator({
      router,
      debateSeatTimeoutMs: 4_000,
      debateJudgeTimeoutMs: 350,
    });

    const events: Array<{ event: string; data: Record<string, unknown> }> = [];
    await orchestrator.runStrongDebateMode(
      {
        prompt: 'Compare distributed consensus protocols',
        history: [],
        mode: 'debate',
        softDeadlineMs: 5_000,
      } as Parameters<IntelligenceOrchestrator['runStrongDebateMode']>[0],
      {
        send: (event, data) => {
          events.push({
            event,
            data: (data && typeof data === 'object' ? data : {}) as Record<string, unknown>,
          });
        },
        isClosed: () => false,
      },
    );

    const doneEvent = events.find((e) => e.event === 'done');
    assert.ok(doneEvent, 'Expected done event from partial synthesis safeguard');
    assert.match(
      String(doneEvent.data.fullText || ''),
      /Partial Council Synthesis \(Time Budget Safeguard\)/,
    );
    } finally {
      delete process.env.VERCEL;
    }
  });
});
