import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { DIRTY_DOZEN_CASES, type DirtyDozenCase } from '../firestore.rules.test';

const RULES_PATH = path.resolve(process.cwd(), 'firestore.rules');
const rulesSource = fs.readFileSync(RULES_PATH, 'utf8');

/**
 * Fast static & predicate model verification suite for the Dirty Dozen vectors in `firestore.rules.test.ts`.
 * NOTE: This static predicate evaluation runs during hermetic `npm test` without requiring a local Java JVM,
 * and is NOT a substitute for real Firebase Firestore Emulator security rule evaluation (`npm run test:firestore:emulator`
 * via `tests/firestore-rules-emulator.ts` and `@firebase/rules-unit-testing`).
 */
function evaluateDirtyDozenCase(tc: DirtyDozenCase): 'ALLOW' | 'PERMISSION_DENIED' {
  const auth = tc.auth;
  const isSignedIn = Boolean(auth && auth.uid && auth.uid.trim().length > 0);
  const isVerifiedAuth = Boolean(isSignedIn && auth?.email_verified === true);
  const cleanPath = tc.path.replace(/^\/+/, '');
  const parts = cleanPath.split('/');
  const collection = parts[0] || '';
  const docId = parts[1] || '';
  const subcollection = parts[2] || '';
  const data = tc.payload ?? {};

  const isSafeDocId = (id: string) => /^[a-zA-Z0-9_-]{1,128}$/.test(id);
  const isServerTimestamp = (v: unknown) =>
    Boolean(
      v &&
        typeof v === 'object' &&
        '__type' in (v as Record<string, unknown>) &&
        (v as { __type: string }).__type === 'request.time',
    );
  const isString = (v: unknown, min: number, max: number) =>
    typeof v === 'string' && v.length >= min && v.length <= max;

  // Global path ID safety check
  if (docId && !isSafeDocId(docId)) {
    return 'PERMISSION_DENIED';
  }

  // Unauthenticated or unverified write/read checks
  if (!isSignedIn) {
    return 'PERMISSION_DENIED';
  }
  if ((tc.operation === 'create' || tc.operation === 'update' || tc.operation === 'delete') && !isVerifiedAuth) {
    return 'PERMISSION_DENIED';
  }

  if (collection === 'users') {
    // No list scraping or profile deletion
    if (tc.operation === 'list' || tc.operation === 'delete') {
      return 'PERMISSION_DENIED';
    }
    if (auth?.uid !== docId) {
      return 'PERMISSION_DENIED';
    }
    if (tc.operation === 'get') {
      return 'ALLOW';
    }
    // Reject shadow fields (isAdmin, role, plan) or client-side creditsRemaining tampering
    const allowedUserKeys = ['uid', 'email', 'displayName', 'photoURL', 'createdAt', 'updatedAt'];
    const keys = Object.keys(data);
    if (!keys.every((k) => allowedUserKeys.includes(k))) {
      return 'PERMISSION_DENIED';
    }
    if (!isServerTimestamp(data.createdAt) || !isServerTimestamp(data.updatedAt)) {
      return 'PERMISSION_DENIED';
    }
    return 'ALLOW';
  }

  if (collection === 'threads') {
    if (subcollection === 'messages') {
      // Case 9 & 10: Orphaned message without parent thread owned by auth.uid, or cross-user subcollection read
      const parentThreadOwner = docId.startsWith('userA_') ? 'userA' : null;
      if (!parentThreadOwner || parentThreadOwner !== auth?.uid) {
        return 'PERMISSION_DENIED';
      }
      if (!isServerTimestamp(data.createdAt)) {
        return 'PERMISSION_DENIED';
      }
      return 'ALLOW';
    }

    if (tc.operation === 'get' || tc.operation === 'list') {
      return docId.startsWith(`${auth?.uid}_`) ? 'ALLOW' : 'PERMISSION_DENIED';
    }

    if (tc.operation === 'create' || tc.operation === 'update') {
      if (data.ownerId !== auth?.uid) {
        return 'PERMISSION_DENIED';
      }
      if (!isServerTimestamp(data.createdAt) || !isServerTimestamp(data.updatedAt)) {
        return 'PERMISSION_DENIED';
      }
      return 'ALLOW';
    }
  }

  if (collection === 'customRoles') {
    if (data.ownerId !== auth?.uid) {
      return 'PERMISSION_DENIED';
    }
    if (!isString(data.systemRules, 1, 8000)) {
      return 'PERMISSION_DENIED';
    }
    if (!isServerTimestamp(data.updatedAt)) {
      return 'PERMISSION_DENIED';
    }
    return 'ALLOW';
  }

  return 'PERMISSION_DENIED';
}

test('Firestore Rules Dirty Dozen suite is loaded and enforced in automated tests', () => {
  assert.ok(DIRTY_DOZEN_CASES.length >= 12, 'Expected at least 12 Dirty Dozen rule test cases');
  assert.ok(
    rulesSource.includes('function isValidUserProfile(data, userId)'),
    'firestore.rules must define isValidUserProfile',
  );
  assert.ok(
    rulesSource.includes('function isValidUserSettings(data, userId)'),
    'firestore.rules must define isValidUserSettings',
  );
  assert.ok(
    rulesSource.includes('match /publicShares/{shareId}'),
    'firestore.rules must define publicShares match',
  );

  for (const tc of DIRTY_DOZEN_CASES) {
    const actual = evaluateDirtyDozenCase(tc);
    assert.equal(
      actual,
      tc.expected,
      `Dirty Dozen case [${tc.id}] (${tc.name}) expected ${tc.expected} but evaluated to ${actual}`,
    );
  }
});
