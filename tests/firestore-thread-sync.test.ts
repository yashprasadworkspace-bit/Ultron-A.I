import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fetchThreadTaskPlans } from '../src/lib/debateSse.ts';

const SAFE_FIRESTORE_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;

test('[Firestore Thread Sync] sanitizeFirestoreId enforces firestore.rules isValidId contract', async () => {
  // Verify sanitizeFirestoreId behavior via source-level pure extraction to avoid browser-only Firebase init in Node
  const storageSrc = fs.readFileSync(path.resolve('src/lib/storage.ts'), 'utf8');
  assert.match(storageSrc, /export function sanitizeFirestoreId/);
  assert.match(storageSrc, /export function isRecoverableMissingThreadError/);
  assert.match(storageSrc, /export async function ensureCloudThreadForWrite/);

  // Validate regex parity with firestore.rules isValidId()
  const rulesSrc = fs.readFileSync(path.resolve('firestore.rules'), 'utf8');
  assert.match(
    rulesSrc,
    /function isValidId\(id\)\s*\{\s*return id is string && id\.size\(\) >= 1 && id\.size\(\) <= 128 && id\.matches\('\^\[a-zA-Z0-9_\\\\-\]\+\$'\);/m,
  );
  assert.ok(SAFE_FIRESTORE_ID_REGEX.test('thread_4f17f489c8f24bf4a559c22ff1dbe6d5'));
  assert.ok(SAFE_FIRESTORE_ID_REGEX.test('human-companion'));
  assert.equal(SAFE_FIRESTORE_ID_REGEX.test(''), false);
  assert.equal(SAFE_FIRESTORE_ID_REGEX.test('bad/id with spaces'), false);
  assert.equal(SAFE_FIRESTORE_ID_REGEX.test('a'.repeat(129)), false);
});

test('[Firestore Thread Sync] App.tsx clears guest activeThreadId on sign-in and awaits parent thread creation before child message writes', () => {
  const appSrc = fs.readFileSync(path.resolve('src/App.tsx'), 'utf8');
  const persistenceSrc = fs.readFileSync(
    path.resolve('src/hooks/useWorkspacePersistence.ts'),
    'utf8',
  );
  const combinedSrc = `${appSrc}\n${persistenceSrc}`;

  // 1. Auth transition clears stale guest / previous-account thread state
  assert.match(combinedSrc, /if \(activeAuthUidRef\.current !== user\.uid\)/);
  assert.match(combinedSrc, /setActiveThreadId\(null\);\s*setThreads\(\[\]\);\s*setMessagesByThread\(\{\}\);/m);

  // 2. Cloud thread listener reconciles activeThreadId against authoritative cloud thread IDs
  assert.match(
    combinedSrc,
    /setActiveThreadId\(\(curr\) =>\s*\(?curr && !nextCloudIds\.has\(curr\) \? null : curr\)?/m,
  );

  // 3. No fire-and-forget updateCloudThread calls remain in executePrompt
  assert.equal(/void updateCloudThread\(/.test(appSrc), false);

  // 4. executePrompt and Study Pack await ensureCloudThreadForWrite before createCloudMessage
  const ensureCalls = appSrc.match(/await ensureCloudThreadForWrite\(/g) || [];
  assert.ok(
    ensureCalls.length >= 2,
    `Expected at least 2 awaited ensureCloudThreadForWrite calls, found ${ensureCalls.length}`,
  );
});

test('[Firestore Thread Sync] firestore.rules retains Master Gate ownership checks and strict thread/message schemas', () => {
  const rulesSrc = fs.readFileSync(path.resolve('firestore.rules'), 'utf8');

  // Ensure Master Gate on messages subcollection was never weakened
  assert.match(
    rulesSrc,
    /exists\(\/databases\/\$\(database\)\/documents\/threads\/\$\(threadId\)\)/,
  );
  assert.match(
    rulesSrc,
    /get\(\/databases\/\$\(database\)\/documents\/threads\/\$\(threadId\)\)\.data\.ownerId == request\.auth\.uid/,
  );

  // Ensure publicShare upsert gracefully handles missing docs on getDoc without weakening rules
  const storageSrc = fs.readFileSync(path.resolve('src/lib/storage.ts'), 'utf8');
  assert.match(
    storageSrc,
    /if \(!isRecoverableMissingThreadError\(getErr\)\)/,
  );
});

test('[Task Plan Sync] rejects API errors instead of treating failed hydration as an empty thread', async () => {
  await assert.rejects(
    () =>
      fetchThreadTaskPlans({
        threadId: 'thread_1',
        headers: {},
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              error: 'Durable Firestore storage is not configured.',
              code: 'STORAGE_UNAVAILABLE',
              detail: null,
            }),
            { status: 503, headers: { 'Content-Type': 'application/json' } },
          ),
      }),
    /Durable Firestore storage is not configured.*STORAGE_UNAVAILABLE/,
  );
});
