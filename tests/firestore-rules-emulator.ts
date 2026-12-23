import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  initializeTestEnvironment,
  assertSucceeds,
  assertFails,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  doc,
  getDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  serverTimestamp,
} from 'firebase/firestore';

const PROJECT_ID = 'demo-ultron-v1-rules';
const RULES_PATH = path.resolve(process.cwd(), 'firestore.rules');

let testEnv: RulesTestEnvironment;

test.before(async () => {
  const rules = fs.readFileSync(RULES_PATH, 'utf8');
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules,
      host: '127.0.0.1',
      port: 8080,
    },
  });
});

test.after(async () => {
  if (testEnv) {
    await testEnv.cleanup();
  }
});

test.beforeEach(async () => {
  await testEnv.clearFirestore();
});

function verifiedUserDb(uid: string) {
  return testEnv.authenticatedContext(uid, { email_verified: true }).firestore();
}

function unverifiedUserDb(uid: string) {
  return testEnv.authenticatedContext(uid, { email_verified: false }).firestore();
}

function unauthDb() {
  return testEnv.unauthenticatedContext().firestore();
}

test('Firestore Emulator Rules: Unauthenticated access is denied across all private collections', async () => {
  const db = unauthDb();

  await assertFails(getDoc(doc(db, 'users', 'userA')));
  await assertFails(
    setDoc(doc(db, 'users', 'userA'), {
      uid: 'userA',
      displayName: 'User A',
      creditsRemaining: 25,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    }),
  );
  await assertFails(getDoc(doc(db, 'userSettings', 'userA')));
  await assertFails(getDoc(doc(db, 'threads', 'thread1')));
  await assertFails(getDoc(doc(db, 'threads', 'thread1', 'messages', 'msg1')));
  await assertFails(getDoc(doc(db, 'customRoles', 'role1')));
  await assertFails(getDoc(doc(db, 'savedSkills', 'skill1')));
});

test('Firestore Emulator Rules: Unverified email tokens cannot write user profiles or threads', async () => {
  const dbUnverified = unverifiedUserDb('userA');

  await assertFails(
    setDoc(doc(dbUnverified, 'users', 'userA'), {
      uid: 'userA',
      displayName: 'User A',
      creditsRemaining: 25,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    }),
  );

  await assertFails(
    setDoc(doc(dbUnverified, 'threads', 'threadA'), {
      ownerId: 'userA',
      title: 'Thread A',
      mode: 'normal',
      outputType: 'chat',
      roleId: 'human-companion',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    }),
  );
});

test('Firestore Emulator Rules: users/{userId} enforces creditsRemaining == 25 invariant, owner isolation, and forbids delete', async () => {
  const dbA = verifiedUserDb('userA');
  const dbB = verifiedUserDb('userB');

  // Attempt to create profile with creditsRemaining != 25
  await assertFails(
    setDoc(doc(dbA, 'users', 'userA'), {
      uid: 'userA',
      displayName: 'User A',
      creditsRemaining: 999999,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    }),
  );

  // Attempt to inject undeclared admin field
  await assertFails(
    setDoc(doc(dbA, 'users', 'userA'), {
      uid: 'userA',
      displayName: 'User A',
      creditsRemaining: 25,
      isAdmin: true,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    }),
  );

  // Valid create with creditsRemaining == 25 succeeds
  await assertSucceeds(
    setDoc(doc(dbA, 'users', 'userA'), {
      uid: 'userA',
      displayName: 'User A',
      photoURL: 'https://example.com/a.png',
      creditsRemaining: 25,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    }),
  );

  // Cross-user read & write denied
  await assertFails(getDoc(doc(dbB, 'users', 'userA')));
  await assertFails(
    updateDoc(doc(dbB, 'users', 'userA'), {
      displayName: 'Hacked by B',
    }),
  );

  // Owner cannot mutate creditsRemaining on update
  await assertFails(
    updateDoc(doc(dbA, 'users', 'userA'), {
      creditsRemaining: 100,
    }),
  );

  // Owner can update displayName/photoURL while preserving creditsRemaining
  await assertSucceeds(
    updateDoc(doc(dbA, 'users', 'userA'), {
      displayName: 'User A Updated',
      updatedAt: serverTimestamp(),
    }),
  );

  // Delete is explicitly forbidden
  await assertFails(deleteDoc(doc(dbA, 'users', 'userA')));
});

test('Firestore Emulator Rules: userSettings/{userId} enforces owner-only access, size limits, and forbids delete', async () => {
  const dbA = verifiedUserDb('userA');
  const dbB = verifiedUserDb('userB');

  await assertSucceeds(
    setDoc(doc(dbA, 'userSettings', 'userA'), {
      uid: 'userA',
      theme: 'ultron-crimson',
      autoVoiceMode: 'off',
      autoLearnEnabled: true,
      customInstructions: 'Be concise and clear.',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    }),
  );

  // Cross-user read/write denied
  await assertFails(getDoc(doc(dbB, 'userSettings', 'userA')));
  await assertFails(
    updateDoc(doc(dbB, 'userSettings', 'userA'), {
      customInstructions: 'Compromised',
    }),
  );

  // Payload explosion (> 4000 chars) denied
  await assertFails(
    updateDoc(doc(dbA, 'userSettings', 'userA'), {
      customInstructions: 'X'.repeat(4001),
    }),
  );

  // Delete denied
  await assertFails(deleteDoc(doc(dbA, 'userSettings', 'userA')));
});

test('Firestore Emulator Rules: threads and messages enforce parent ownership, immutability, and prevent orphaned messages', async () => {
  const dbA = verifiedUserDb('userA');
  const dbB = verifiedUserDb('userB');

  // Orphaned message creation before parent thread exists must fail
  await assertFails(
    setDoc(doc(dbA, 'threads', 'nonExistentThread', 'messages', 'msg1'), {
      ownerId: 'userA',
      threadId: 'nonExistentThread',
      sender: 'user',
      content: 'Hello',
      mode: 'normal',
      outputType: 'chat',
      createdAt: serverTimestamp(),
    }),
  );

  // Create valid thread owned by userA
  await assertSucceeds(
    setDoc(doc(dbA, 'threads', 'threadA'), {
      ownerId: 'userA',
      title: 'Architecture Review',
      mode: 'normal',
      outputType: 'chat',
      roleId: 'human-companion',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    }),
  );

  // Cross-user thread read & ownership hijacking denied
  await assertFails(getDoc(doc(dbB, 'threads', 'threadA')));
  await assertFails(
    updateDoc(doc(dbA, 'threads', 'threadA'), {
      ownerId: 'userB',
    }),
  );

  // Valid message creation under userA's thread succeeds
  await assertSucceeds(
    setDoc(doc(dbA, 'threads', 'threadA', 'messages', 'msg1'), {
      ownerId: 'userA',
      threadId: 'threadA',
      sender: 'user',
      content: 'Analyze the system architecture.',
      mode: 'normal',
      outputType: 'chat',
      createdAt: serverTimestamp(),
    }),
  );

  // Invalid sender enum denied
  await assertFails(
    setDoc(doc(dbA, 'threads', 'threadA', 'messages', 'msgInvalidSender'), {
      ownerId: 'userA',
      threadId: 'threadA',
      sender: 'system_root',
      content: 'Escalate privileges',
      mode: 'normal',
      outputType: 'chat',
      createdAt: serverTimestamp(),
    }),
  );

  // Cross-user message creation into userA's thread denied
  await assertFails(
    setDoc(doc(dbB, 'threads', 'threadA', 'messages', 'msgByB'), {
      ownerId: 'userB',
      threadId: 'threadA',
      sender: 'user',
      content: 'Injected by userB',
      mode: 'normal',
      outputType: 'chat',
      createdAt: serverTimestamp(),
    }),
  );

  // Message update (audit history rewriting) is denied
  await assertFails(
    updateDoc(doc(dbA, 'threads', 'threadA', 'messages', 'msg1'), {
      content: 'Rewritten history',
    }),
  );

  // Owner can delete message and thread
  await assertSucceeds(deleteDoc(doc(dbA, 'threads', 'threadA', 'messages', 'msg1')));
  await assertSucceeds(deleteDoc(doc(dbA, 'threads', 'threadA')));
});

test('Firestore Emulator Rules: customRoles and savedSkills enforce owner CRUD and field bounds', async () => {
  const dbA = verifiedUserDb('userA');
  const dbB = verifiedUserDb('userB');

  await assertSucceeds(
    setDoc(doc(dbA, 'customRoles', 'roleA'), {
      ownerId: 'userA',
      name: 'Security Auditor',
      description: 'Audits architectures and permissions.',
      systemRules: 'Focus on threat modeling and least privilege.',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    }),
  );

  await assertFails(getDoc(doc(dbB, 'customRoles', 'roleA')));
  await assertFails(
    updateDoc(doc(dbA, 'customRoles', 'roleA'), {
      systemRules: 'P'.repeat(8001),
      updatedAt: serverTimestamp(),
    }),
  );

  await assertSucceeds(
    setDoc(doc(dbA, 'savedSkills', 'skillA'), {
      ownerId: 'userA',
      name: 'API Contract Reviewer',
      description: 'Checks OpenAPI schemas and boundary assertions.',
      content: '# Skill Instructions\nReview input schemas carefully.',
      enabled: true,
      version: '1.0.0',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    }),
  );

  await assertFails(getDoc(doc(dbB, 'savedSkills', 'skillA')));
  await assertFails(
    updateDoc(doc(dbB, 'savedSkills', 'skillA'), {
      enabled: false,
    }),
  );

  await assertSucceeds(
    updateDoc(doc(dbA, 'savedSkills', 'skillA'), {
      enabled: false,
      updatedAt: serverTimestamp(),
    }),
  );
  await assertSucceeds(deleteDoc(doc(dbA, 'savedSkills', 'skillA')));
});

test('Firestore Emulator Rules: publicShares enforces active/expiry gates for public read and owner-only write', async () => {
  const dbA = verifiedUserDb('userA');
  const dbB = verifiedUserDb('userB');
  const dbAnon = unauthDb();
  const futureExpiry = new Date(Date.now() + 3600_000);
  const pastExpiry = new Date(Date.now() - 3600_000);

  // Active, non-expired share created by userA
  await assertSucceeds(
    setDoc(doc(dbA, 'publicShares', 'activeShare'), {
      ownerId: 'userA',
      threadId: 'activeShare',
      title: 'Shared Debate',
      authorName: 'User A',
      messages: [],
      active: true,
      expiresAt: futureExpiry,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    }),
  );

  // Public unauthenticated reader can read active, non-expired share
  await assertSucceeds(getDoc(doc(dbAnon, 'publicShares', 'activeShare')));

  // Non-owner cannot overwrite or deactivate userA's share
  await assertFails(
    updateDoc(doc(dbB, 'publicShares', 'activeShare'), {
      active: false,
      updatedAt: serverTimestamp(),
    }),
  );

  // Inactive share seeded via admin bypass so we can test read denial
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const adminDb = context.firestore();
    await setDoc(doc(adminDb, 'publicShares', 'revokedShare'), {
      ownerId: 'userA',
      threadId: 'revokedShare',
      title: 'Revoked Share',
      authorName: 'User A',
      messages: [],
      active: false,
      expiresAt: futureExpiry,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    await setDoc(doc(adminDb, 'publicShares', 'expiredShare'), {
      ownerId: 'userA',
      threadId: 'expiredShare',
      title: 'Expired Share',
      authorName: 'User A',
      messages: [],
      active: true,
      expiresAt: pastExpiry,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  });

  // Unauthenticated or non-owner cannot read revoked or expired share
  await assertFails(getDoc(doc(dbAnon, 'publicShares', 'revokedShare')));
  await assertFails(getDoc(doc(dbB, 'publicShares', 'revokedShare')));
  await assertFails(getDoc(doc(dbAnon, 'publicShares', 'expiredShare')));
  await assertFails(getDoc(doc(dbB, 'publicShares', 'expiredShare')));

  // Owner can still read their own revoked share and delete it
  await assertSucceeds(getDoc(doc(dbA, 'publicShares', 'revokedShare')));
  await assertSucceeds(deleteDoc(doc(dbA, 'publicShares', 'revokedShare')));
});

test('Firestore Emulator Rules: Studio collections enforce owner isolation, review/vote validation, and paperTradingAccounts liveTradingAllowed == false', async () => {
  const dbA = verifiedUserDb('userA');
  const dbB = verifiedUserDb('userB');

  // aiToolVotes: owner read/write, valid tier S/A/B/C/D
  await assertSucceeds(
    setDoc(doc(dbA, 'aiToolVotes', 'vote1'), {
      ownerId: 'userA',
      toolId: 'ollama',
      tier: 'S',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    }),
  );
  await assertFails(getDoc(doc(dbB, 'aiToolVotes', 'vote1')));
  await assertFails(
    updateDoc(doc(dbB, 'aiToolVotes', 'vote1'), {
      tier: 'D',
      updatedAt: serverTimestamp(),
    }),
  );
  await assertFails(
    setDoc(doc(dbA, 'aiToolVotes', 'voteInvalid'), {
      ownerId: 'userA',
      toolId: 'ollama',
      tier: 'Z',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    }),
  );

  // creativeProjects: owner-only read/write
  await assertSucceeds(
    setDoc(doc(dbA, 'creativeProjects', 'proj1'), {
      ownerId: 'userA',
      title: 'SaaS Landing Page',
      studioKind: 'development',
      payloadJson: '{"html":"<h1>Hello</h1>"}',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    }),
  );
  await assertFails(getDoc(doc(dbB, 'creativeProjects', 'proj1')));

  // paperTradingAccounts: liveTradingAllowed == false is mandatory
  await assertFails(
    setDoc(doc(dbA, 'paperTradingAccounts', 'userA'), {
      ownerId: 'userA',
      cashBalanceUsd: 100000,
      liveTradingAllowed: true,
      payloadJson: '{"positions":{}}',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    }),
  );
  await assertSucceeds(
    setDoc(doc(dbA, 'paperTradingAccounts', 'userA'), {
      ownerId: 'userA',
      cashBalanceUsd: 100000,
      liveTradingAllowed: false,
      payloadJson: '{"positions":{}}',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    }),
  );
  await assertFails(getDoc(doc(dbB, 'paperTradingAccounts', 'userA')));
});

test('Firestore Emulator Rules: Default-deny rejects access to undeclared collections', async () => {
  const dbA = verifiedUserDb('userA');
  await assertFails(getDoc(doc(dbA, 'unknownCollection', 'doc1')));
  await assertFails(
    setDoc(doc(dbA, 'unknownCollection', 'doc1'), {
      ownerId: 'userA',
    }),
  );
});
