import crypto from 'node:crypto';
import type { Firestore } from 'firebase-admin/firestore';
import {
  getAdminFirestore,
  hasFirebaseAdminCredentials,
  isVercelRuntime,
} from './ledger.ts';

export class CloudStorageUnavailableError extends Error {
  status = 503 as const;
  httpStatus = 503 as const;
  code = 'STORAGE_UNAVAILABLE' as const;
}

export interface CloudDocSnapshot {
  exists: boolean;
  data(): Record<string, unknown> | undefined;
}

export interface CloudDocRef {
  id: string;
  get(): Promise<CloudDocSnapshot>;
  set(data: Record<string, unknown>, options?: { merge?: boolean }): Promise<unknown>;
  delete(): Promise<unknown>;
  collection(name: string): CloudCollectionRef;
}

export interface CloudCollectionRef {
  doc(id: string): CloudDocRef;
}

export interface CloudTransaction {
  get(ref: CloudDocRef): Promise<CloudDocSnapshot>;
  set(ref: CloudDocRef, data: Record<string, unknown>, options?: { merge?: boolean }): unknown;
  delete(ref: CloudDocRef): unknown;
}

export interface CloudFirestoreLike {
  collection(name: string): CloudCollectionRef;
  runTransaction<T>(fn: (tx: CloudTransaction) => Promise<T>): Promise<T>;
}

const ATTACHMENT_INLINE_CHUNK_SIZE = 500_000;

let testingCloudDb: CloudFirestoreLike | null | undefined = undefined;

export function setCloudFirestoreForTesting(db: CloudFirestoreLike | null): void {
  testingCloudDb = db;
}

export function getActiveCloudDb(): CloudFirestoreLike | null {
  if (testingCloudDb !== undefined) {
    return testingCloudDb;
  }
  if (!hasFirebaseAdminCredentials()) {
    return null;
  }
  const db: Firestore | null = getAdminFirestore();
  return db as unknown as CloudFirestoreLike | null;
}

export function isCloudStoreEnabled(): boolean {
  if (!hasFirebaseAdminCredentials()) {
    return false;
  }
  return getActiveCloudDb() !== null;
}

export function isServerlessLocalDiskProhibited(): boolean {
  return isVercelRuntime();
}

export type BackendStorageMode =
  | 'firestore_admin'
  | 'local_file_store'
  | 'unavailable_missing_admin_credentials';

export function getCloudStorageStatus(): {
  mode: BackendStorageMode;
  durable: boolean;
  persistentAvailable: boolean;
  adminCredentialsConfigured: boolean;
} {
  const adminConfigured = hasFirebaseAdminCredentials();
  const cloudEnabled = isCloudStoreEnabled() && adminConfigured;
  if (cloudEnabled) {
    return {
      mode: 'firestore_admin',
      durable: true,
      persistentAvailable: true,
      adminCredentialsConfigured: true,
    };
  }
  if (isVercelRuntime() || !adminConfigured) {
    return {
      mode: 'unavailable_missing_admin_credentials',
      durable: false,
      persistentAvailable: false,
      adminCredentialsConfigured: false,
    };
  }
  return {
    mode: 'local_file_store',
    durable: true,
    persistentAvailable: true,
    adminCredentialsConfigured: adminConfigured,
  };
}

export function assertPersistentStorageAvailable(): void {
  if (!isCloudStoreEnabled() && isVercelRuntime()) {
    throw new CloudStorageUnavailableError(
      'Durable Firestore storage is not configured for this serverless deployment. Set FIREBASE_SERVICE_ACCOUNT_JSON to a valid service account for this Firebase project; serverless local disk is not persistent.',
    );
  }
}

function encodeCallerDocId(callerKey: string): string {
  const trimmed = String(callerKey || 'anon').trim();
  const safePrefix = trimmed.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48) || 'caller';
  const hash = crypto.createHash('sha256').update(trimmed).digest('hex').slice(0, 24);
  return `${safePrefix}__${hash}`;
}

function sanitizeForFirestore<T>(value: T): T {
  if (value === null || value === undefined) {
    return null as unknown as T;
  }
  if (Array.isArray(value)) {
    return value
      .filter((item) => item !== undefined)
      .map((item) => sanitizeForFirestore(item)) as unknown as T;
  }
  if (typeof value === 'object') {
    if (value instanceof Date) {
      return value.toISOString() as unknown as T;
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = sanitizeForFirestore(v);
      }
    }
    return out as T;
  }
  return value;
}

async function loadCloudEnvelope<T>(collectionName: string, callerKey: string): Promise<T | null> {
  const db = getActiveCloudDb();
  if (!db) {
    assertPersistentStorageAvailable();
    return null;
  }
  const snap = await db.collection(collectionName).doc(encodeCallerDocId(callerKey)).get();
  if (!snap.exists) return null;
  const raw = snap.data();
  if (!raw || typeof raw.payloadJson !== 'string') {
    return (raw as unknown as T) ?? null;
  }
  return JSON.parse(raw.payloadJson) as T;
}

async function saveCloudEnvelope<T>(
  collectionName: string,
  callerKey: string,
  envelope: T,
): Promise<void> {
  const db = getActiveCloudDb();
  if (!db) {
    assertPersistentStorageAvailable();
    return;
  }
  const docId = encodeCallerDocId(callerKey);
  const serialized = JSON.stringify(sanitizeForFirestore(envelope));
  await db.collection(collectionName).doc(docId).set({
    callerKey,
    payloadJson: serialized,
    updatedAtMs: Date.now(),
  });
}

// --- Tasks, Approvals & Ledger ---

export async function loadTaskEnvelopeCloud<T>(callerKey: string): Promise<T | null> {
  return loadCloudEnvelope<T>('server_tasks', callerKey);
}

export async function saveTaskEnvelopeCloud<T>(callerKey: string, envelope: T): Promise<void> {
  return saveCloudEnvelope('server_tasks', callerKey, envelope);
}

export async function recordTaskLedgerEventCloud(
  callerKey: string,
  entry: Record<string, unknown> & { entryId?: string },
): Promise<void> {
  const db = getActiveCloudDb();
  if (!db) {
    assertPersistentStorageAvailable();
    return;
  }
  const docId =
    typeof entry.entryId === 'string' && entry.entryId.trim()
      ? entry.entryId.trim().slice(0, 120)
      : `ledger_${crypto.randomUUID()}`;
  await db
    .collection('server_task_ledger')
    .doc(docId)
    .set(
      sanitizeForFirestore({
        callerKey,
        ...entry,
        recordedAtMs: Date.now(),
      }),
    );
}

/**
 * Atomically claims a single-use approval token in `server_task_approvals` using a Firestore transaction
 * so replay attacks or concurrent HTTP requests across serverless instances cannot approve or consume twice.
 */
export async function claimSingleUseApprovalCloud(params: {
  callerKey: string;
  taskId: string;
  stepId: string;
  approvalTokenId: string;
  expiresAtMs?: number;
}): Promise<{ claimed: true } | { claimed: false; reason: string }> {
  const db = getActiveCloudDb();
  if (!db) {
    assertPersistentStorageAvailable();
    return { claimed: true };
  }
  const docId = encodeCallerDocId(
    `${params.callerKey}:${params.taskId}:${params.stepId}:${params.approvalTokenId}`,
  );
  const ref = db.collection('server_task_approvals').doc(docId);

  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (snap.exists) {
      const existing = snap.data();
      if (existing?.consumed === true) {
        return { claimed: false as const, reason: 'Approval token was already consumed.' };
      }
      if (
        typeof existing?.expiresAtMs === 'number' &&
        Date.now() > existing.expiresAtMs
      ) {
        return { claimed: false as const, reason: 'Approval token has expired.' };
      }
    }
    if (typeof params.expiresAtMs === 'number' && Date.now() > params.expiresAtMs) {
      return { claimed: false as const, reason: 'Approval token has expired.' };
    }

    tx.set(
      ref,
      sanitizeForFirestore({
        callerKey: params.callerKey,
        taskId: params.taskId,
        stepId: params.stepId,
        approvalTokenId: params.approvalTokenId,
        consumed: true,
        consumedAtMs: Date.now(),
      }),
    );
    return { claimed: true as const };
  });
}

// --- Engineering Intelligence (Atomic Proposal Approval/Consumption) ---

export async function loadEngineeringEnvelopeCloud<T>(callerKey: string): Promise<T | null> {
  return loadCloudEnvelope<T>('server_engineering', callerKey);
}

export async function saveEngineeringEnvelopeCloud<T>(
  callerKey: string,
  envelope: T,
): Promise<void> {
  return saveCloudEnvelope('server_engineering', callerKey, envelope);
}

export async function runEngineeringTransactionCloud<TResult>(
  callerKey: string,
  mutateFn: (currentJson: string | null) => { nextEnvelope: unknown; result: TResult; shouldWrite: boolean },
): Promise<TResult> {
  const db = getActiveCloudDb();
  if (!db) {
    assertPersistentStorageAvailable();
    const fallback = mutateFn(null);
    return fallback.result;
  }

  const docId = encodeCallerDocId(callerKey);
  const ref = db.collection('server_engineering').doc(docId);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const raw = snap.exists ? snap.data() : undefined;
    const payloadJson = raw && typeof raw.payloadJson === 'string' ? raw.payloadJson : null;
    const outcome = mutateFn(payloadJson);
    if (outcome.shouldWrite) {
      tx.set(ref, {
        callerKey,
        payloadJson: JSON.stringify(sanitizeForFirestore(outcome.nextEnvelope)),
        updatedAtMs: Date.now(),
      });
    }
    return outcome.result;
  });
}

// --- Skills ---

export async function loadSkillsEnvelopeCloud<T>(callerKey: string): Promise<T | null> {
  return loadCloudEnvelope<T>('server_skills', callerKey);
}

export async function saveSkillsEnvelopeCloud<T>(callerKey: string, state: T): Promise<void> {
  return saveCloudEnvelope('server_skills', callerKey, state);
}

// --- Unified Studios ---

export async function loadStudioCallerStateCloud<T>(callerKey: string): Promise<T | null> {
  return loadCloudEnvelope<T>('server_studios', callerKey);
}

export async function saveStudioCallerStateCloud<T>(
  callerKey: string,
  state: T,
): Promise<void> {
  return saveCloudEnvelope('server_studios', callerKey, state);
}

// --- Attachments (Chunk-safe for Firestore 1 MiB document ceiling) ---

export interface CloudStoredAttachmentRecord {
  id: string;
  callerKey: string;
  name: string;
  mimeType: string;
  category: 'image' | 'pdf' | 'document' | 'code';
  byteLength: number;
  sha256: string;
  extractedText?: string;
  inlineBytesBase64?: string;
  truncated?: boolean;
  pageCount?: number;
  lineCount?: number;
  createdAt: number;
  expiresAt: number;
}

function splitChunks(value: string, chunkSize: number): string[] {
  if (!value) return [];
  const chunks: string[] = [];
  for (let i = 0; i < value.length; i += chunkSize) {
    chunks.push(value.slice(i, i + chunkSize));
  }
  return chunks;
}

export async function putAttachmentCloud(record: CloudStoredAttachmentRecord): Promise<void> {
  const db = getActiveCloudDb();
  if (!db) {
    assertPersistentStorageAvailable();
    return;
  }

  const docRef = db.collection('server_attachments').doc(record.id);
  const inlineStr = record.inlineBytesBase64 ?? '';
  const textStr = record.extractedText ?? '';
  const needsChunking =
    inlineStr.length + textStr.length > ATTACHMENT_INLINE_CHUNK_SIZE;

  if (!needsChunking) {
    await docRef.set(
      sanitizeForFirestore({
        ...record,
        chunkCount: 0,
      }),
    );
    return;
  }

  const serializedPayload = JSON.stringify({
    inlineBytesBase64: record.inlineBytesBase64 ?? null,
    extractedText: record.extractedText ?? null,
  });
  const chunks = splitChunks(serializedPayload, ATTACHMENT_INLINE_CHUNK_SIZE);

  await docRef.set(
    sanitizeForFirestore({
      id: record.id,
      callerKey: record.callerKey,
      name: record.name,
      mimeType: record.mimeType,
      category: record.category,
      byteLength: record.byteLength,
      sha256: record.sha256,
      truncated: record.truncated,
      pageCount: record.pageCount,
      lineCount: record.lineCount,
      createdAt: record.createdAt,
      expiresAt: record.expiresAt,
      chunkCount: chunks.length,
    }),
  );

  for (let i = 0; i < chunks.length; i += 1) {
    await docRef.collection('chunks').doc(`c_${i}`).set({
      index: i,
      data: chunks[i],
      expiresAt: record.expiresAt,
    });
  }
}

export async function getAttachmentForCallerCloud(
  id: string,
  callerKey: string,
  nowMs = Date.now(),
): Promise<{ status: 'found'; record: CloudStoredAttachmentRecord } | { status: 'missing' } | { status: 'forbidden' }> {
  const db = getActiveCloudDb();
  if (!db) {
    assertPersistentStorageAvailable();
    return { status: 'missing' };
  }

  const docRef = db.collection('server_attachments').doc(id);
  const snap = await docRef.get();
  if (!snap.exists) {
    return { status: 'missing' };
  }

  const data = snap.data();
  if (!data || typeof data.callerKey !== 'string') {
    return { status: 'missing' };
  }
  if (typeof data.expiresAt === 'number' && data.expiresAt <= nowMs) {
    await docRef.delete().catch(() => undefined);
    return { status: 'missing' };
  }
  if (data.callerKey !== callerKey) {
    return { status: 'forbidden' };
  }

  const chunkCount = typeof data.chunkCount === 'number' ? data.chunkCount : 0;
  let inlineBytesBase64 =
    typeof data.inlineBytesBase64 === 'string' ? data.inlineBytesBase64 : undefined;
  let extractedText =
    typeof data.extractedText === 'string' ? data.extractedText : undefined;

  if (chunkCount > 0) {
    const parts: string[] = [];
    for (let i = 0; i < chunkCount; i += 1) {
      const chunkSnap = await docRef.collection('chunks').doc(`c_${i}`).get();
      if (!chunkSnap.exists) {
        return { status: 'missing' };
      }
      const chunkData = chunkSnap.data();
      if (!chunkData || typeof chunkData.data !== 'string') {
        return { status: 'missing' };
      }
      parts.push(chunkData.data);
    }
    const reassembled = JSON.parse(parts.join('')) as {
      inlineBytesBase64?: string | null;
      extractedText?: string | null;
    };
    inlineBytesBase64 = reassembled.inlineBytesBase64 ?? undefined;
    extractedText = reassembled.extractedText ?? undefined;
  }

  return {
    status: 'found',
    record: {
      id: String(data.id),
      callerKey: data.callerKey,
      name: String(data.name || ''),
      mimeType: String(data.mimeType || 'application/octet-stream'),
      category: (data.category as CloudStoredAttachmentRecord['category']) || 'document',
      byteLength: Number(data.byteLength || 0),
      sha256: String(data.sha256 || ''),
      createdAt: Number(data.createdAt || nowMs),
      expiresAt: Number(data.expiresAt || nowMs),
      ...(inlineBytesBase64 ? { inlineBytesBase64 } : {}),
      ...(extractedText ? { extractedText } : {}),
      ...(typeof data.truncated === 'boolean' ? { truncated: data.truncated } : {}),
      ...(typeof data.pageCount === 'number' ? { pageCount: data.pageCount } : {}),
      ...(typeof data.lineCount === 'number' ? { lineCount: data.lineCount } : {}),
    },
  };
}
