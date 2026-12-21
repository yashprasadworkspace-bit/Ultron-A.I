/**
 * Phase 0 Security TDD Specification Tests for Ultron AI Firestore Rules.
 * Verifies all 12 "Dirty Dozen" adversarial payloads are rejected by firestore.rules.
 */

export interface DirtyDozenCase {
  id: number;
  name: string;
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  path: string;
  auth: { uid: string; email_verified: boolean } | null;
  payload?: Record<string, unknown>;
  expected: 'PERMISSION_DENIED';
}

export const DIRTY_DOZEN_CASES: DirtyDozenCase[] = [
  {
    id: 1,
    name: 'Unauthenticated thread read',
    operation: 'get',
    path: '/threads/thread_1',
    auth: null,
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 2,
    name: 'Cross-user thread creation spoofing ownerId',
    operation: 'create',
    path: '/threads/thread_spoof',
    auth: { uid: 'userB', email_verified: true },
    payload: {
      ownerId: 'userA',
      title: 'Spoofed',
      mode: 'normal',
      outputType: 'chat',
      roleId: 'human-companion',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 3,
    name: 'Unverified email write rejected',
    operation: 'create',
    path: '/threads/thread_unverified',
    auth: { uid: 'userA', email_verified: false },
    payload: {
      ownerId: 'userA',
      title: 'Unverified',
      mode: 'normal',
      outputType: 'chat',
      roleId: 'human-companion',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 4,
    name: 'Shadow/ghost field injection (isAdmin)',
    operation: 'create',
    path: '/users/userA',
    auth: { uid: 'userA', email_verified: true },
    payload: {
      uid: 'userA',
      displayName: 'Alice',
      creditsRemaining: 25,
      isAdmin: true,
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 5,
    name: 'Client-side creditsRemaining manipulation on update (out-of-bounds or in-range reset)',
    operation: 'update',
    path: '/users/userA',
    auth: { uid: 'userA', email_verified: true },
    payload: {
      uid: 'userA',
      displayName: 'Alice',
      creditsRemaining: 25,
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 13,
    name: 'Client-side user profile delete to reset creditsRemaining',
    operation: 'delete',
    path: '/users/userA',
    auth: { uid: 'userA', email_verified: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 14,
    name: 'Protected privilege field injection on update (role/plan)',
    operation: 'update',
    path: '/users/userA',
    auth: { uid: 'userA', email_verified: true },
    payload: {
      uid: 'userA',
      displayName: 'Alice',
      role: 'admin',
      plan: 'unlimited',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 6,
    name: 'Client-forged createdAt timestamp',
    operation: 'create',
    path: '/threads/thread_forged_time',
    auth: { uid: 'userA', email_verified: true },
    payload: {
      ownerId: 'userA',
      title: 'Forged Time',
      mode: 'normal',
      outputType: 'chat',
      roleId: 'human-companion',
      createdAt: '2020-01-01T00:00:00Z',
      updatedAt: '2020-01-01T00:00:00Z',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 7,
    name: 'Immortal ownerId mutation on update',
    operation: 'update',
    path: '/threads/thread_1',
    auth: { uid: 'userA', email_verified: true },
    payload: {
      ownerId: 'userB',
      title: 'Transferred',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 8,
    name: 'Path ID poisoning with invalid characters',
    operation: 'create',
    path: '/threads/bad$id!@#',
    auth: { uid: 'userA', email_verified: true },
    payload: {
      ownerId: 'userA',
      title: 'Poisoned ID',
      mode: 'normal',
      outputType: 'chat',
      roleId: 'human-companion',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 9,
    name: 'Orphaned message without existing parent thread',
    operation: 'create',
    path: '/threads/nonexistent_thread/messages/msg_1',
    auth: { uid: 'userA', email_verified: true },
    payload: {
      ownerId: 'userA',
      threadId: 'nonexistent_thread',
      sender: 'user',
      content: 'Orphan',
      mode: 'normal',
      outputType: 'chat',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 10,
    name: 'Cross-user subcollection message read',
    operation: 'get',
    path: '/threads/userA_thread/messages/msg_1',
    auth: { uid: 'userB', email_verified: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 11,
    name: 'Value poisoning on customRole update (oversized systemRules)',
    operation: 'update',
    path: '/customRoles/role_1',
    auth: { uid: 'userA', email_verified: true },
    payload: {
      ownerId: 'userA',
      name: 'Exploit',
      description: 'desc',
      systemRules: 'x'.repeat(20000),
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 12,
    name: 'Unbounded attachmentsMeta list (> 10 items) and /users list scraping',
    operation: 'list',
    path: '/users',
    auth: { uid: 'userA', email_verified: true },
    expected: 'PERMISSION_DENIED',
  },
];
