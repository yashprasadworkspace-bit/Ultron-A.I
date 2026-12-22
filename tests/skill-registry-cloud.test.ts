import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  CloudStorageUnavailableError,
  setCloudFirestoreForTesting,
  type CloudCollectionRef,
  type CloudDocRef,
  type CloudDocSnapshot,
  type CloudFirestoreLike,
  type CloudTransaction,
} from '../server/cloudStore.ts';
import {
  configureSkillStoreDirForTesting,
  getCallerSkillRegistry,
  getCallerSkillRegistryAsync,
} from '../server/skillRegistry.ts';

function createInMemoryCloudDb(): CloudFirestoreLike {
  const store = new Map<string, Record<string, unknown>>();

  const makeDocRef = (docPath: string): CloudDocRef => ({
    id: docPath,
    async get(): Promise<CloudDocSnapshot> {
      const value = store.get(docPath);
      return {
        exists: Boolean(value),
        data: () => (value ? structuredClone(value) : undefined),
      };
    },
    async set(data, options) {
      const previous = options?.merge ? store.get(docPath) || {} : {};
      store.set(docPath, { ...previous, ...structuredClone(data) });
    },
    async delete() {
      store.delete(docPath);
    },
    collection(name: string): CloudCollectionRef {
      return { doc: (id: string) => makeDocRef(`${docPath}/${name}/${id}`) };
    },
  });

  return {
    collection(name: string): CloudCollectionRef {
      return { doc: (id: string) => makeDocRef(`${name}/${id}`) };
    },
    async runTransaction<T>(callback: (transaction: CloudTransaction) => Promise<T>): Promise<T> {
      const writes: Array<() => Promise<unknown>> = [];
      const transaction: CloudTransaction = {
        get: (ref) => ref.get(),
        set(ref, data, options) {
          writes.push(() => ref.set(data, options));
        },
        delete(ref) {
          writes.push(() => ref.delete());
        },
      };
      const result = await callback(transaction);
      for (const write of writes) await write();
      return result;
    },
  };
}

test('Skill registry uses durable Firestore persistence on Vercel', async () => {
  const previousVercel = process.env.VERCEL;
  const previousServiceAccount = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  const previousCredentialsPath = process.env.GOOGLE_APPLICATION_CREDENTIALS;
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ultron-vercel-skills-'));

  try {
    process.env.VERCEL = '1';
    delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    delete process.env.GOOGLE_APPLICATION_CREDENTIALS;
    configureSkillStoreDirForTesting(tempDir);
    setCloudFirestoreForTesting(createInMemoryCloudDb());

    const registry = getCallerSkillRegistry('uid:skills_cloud');
    registry.install({
      id: 'skill-cloud-persistence',
      name: 'Cloud Persistence Skill',
      version: '1.0.0',
      sourceUrl: 'https://example.com/skills/cloud-persistence',
      content: '# Cloud Persistence Skill\nReturn concise validation checklists.',
    });
    await registry.persistToCloud();
    assert.deepEqual(fs.readdirSync(tempDir), []);

    configureSkillStoreDirForTesting(tempDir);
    const hydrated = await getCallerSkillRegistryAsync('uid:skills_cloud');
    assert.equal(hydrated.getSkill('skill-cloud-persistence')?.ownerKey, 'uid:skills_cloud');

    configureSkillStoreDirForTesting(tempDir);
    setCloudFirestoreForTesting(null);
    await assert.rejects(
      () => getCallerSkillRegistryAsync('uid:skills_without_cloud'),
      (error: unknown) =>
        error instanceof CloudStorageUnavailableError && error.status === 503,
    );
  } finally {
    setCloudFirestoreForTesting(null);
    configureSkillStoreDirForTesting();
    fs.rmSync(tempDir, { recursive: true, force: true });
    if (previousVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = previousVercel;
    if (previousServiceAccount === undefined) delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    else process.env.FIREBASE_SERVICE_ACCOUNT_JSON = previousServiceAccount;
    if (previousCredentialsPath === undefined) delete process.env.GOOGLE_APPLICATION_CREDENTIALS;
    else process.env.GOOGLE_APPLICATION_CREDENTIALS = previousCredentialsPath;
  }
});
