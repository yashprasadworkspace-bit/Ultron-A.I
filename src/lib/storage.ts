import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
} from 'firebase/firestore';
import type { User } from 'firebase/auth';
import {
  db,
  handleFirestoreError,
  OperationType,
  reportFirestoreSnapshotError,
} from './firebase';
import {
  ChatMessage,
  ChatMode,
  ChatThread,
  consolidateMemories,
  DEFAULT_USER_SETTINGS,
  GroundedCitation,
  isValidThreadLabelId,
  OutputType,
  PublicShareMessage,
  PublicShareSnapshot,
  RoleItem,
  SkillItem,
  ThemeId,
  ThinkingStep,
  ThreadLabelId,
  UserSettings,
} from '../types/ultron';

const GUEST_STORAGE_KEY = 'ultron_ai_guest_workspace_v2';
const GUEST_SHARES_KEY = 'ultron_ai_guest_shares_v1';
const GUEST_SESSION_KEY = 'ultron_ai_session_id_v1';

export function getOrCreateGuestSessionId(): string {
  try {
    const existing = sessionStorage.getItem(GUEST_SESSION_KEY);
    if (existing && existing.length >= 8) return existing;
    const created = `sess_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
    sessionStorage.setItem(GUEST_SESSION_KEY, created);
    return created;
  } catch {
    return 'sess_fallback_guest';
  }
}

export async function buildAuthApiHeaders(user: User | null): Promise<Record<string, string>> {
  const headers: Record<string, string> = {
    'X-Ultron-Session': getOrCreateGuestSessionId(),
  };
  if (user) {
    try {
      const token = await user.getIdToken();
      if (token) {
        headers.Authorization = `Bearer ${token}`;
      }
    } catch {
      // Fall back to session header if ID token refresh fails transiently
    }
  }
  return headers;
}

export interface GuestWorkspaceData {
  threads: ChatThread[];
  messagesByThread: Record<string, ChatMessage[]>;
  customRoles: RoleItem[];
  savedSkills: SkillItem[];
  builtInSkillStates: Record<string, boolean>;
  settings: UserSettings;
}

export function generateSafeId(prefix: string): string {
  const rand =
    typeof crypto !== 'undefined' && crypto.randomUUID
      ? crypto.randomUUID().replace(/-/g, '')
      : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}_${rand}`.slice(0, 64);
}

function toEpochMs(val: unknown): number {
  if (val instanceof Timestamp) return val.toMillis();
  if (typeof val === 'number') return val;
  if (
    val &&
    typeof val === 'object' &&
    'toMillis' in val &&
    typeof (val as { toMillis: unknown }).toMillis === 'function'
  ) {
    return (val as { toMillis: () => number }).toMillis();
  }
  return Date.now();
}

const SAFE_FIRESTORE_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;
const VALID_MEDIA_TYPES = new Set<ChatMessage['mediaType']>([
  'none',
  'image',
  'svg',
  'video',
  'canvas',
]);

function clampString(val: string | undefined, max: number): string {
  return (val ?? '').slice(0, max);
}

export function sanitizeFirestoreId(val: string | undefined, fallback: string): string {
  const trimmed = (val ?? '').trim();
  if (SAFE_FIRESTORE_ID_REGEX.test(trimmed)) return trimmed;
  return fallback;
}

export function isRecoverableMissingThreadError(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    const msg = String(error ?? '').toLowerCase();
    return (
      msg.includes('missing or insufficient permissions') ||
      msg.includes('permission-denied') ||
      msg.includes('no document to update') ||
      msg.includes('not-found')
    );
  }
  const rec = error as { code?: unknown; message?: unknown };
  const code = typeof rec.code === 'string' ? rec.code.toLowerCase() : '';
  if (code === 'permission-denied' || code === 'not-found') return true;
  const msg = typeof rec.message === 'string' ? rec.message.toLowerCase() : '';
  return (
    msg.includes('missing or insufficient permissions') ||
    msg.includes('permission-denied') ||
    msg.includes('no document to update') ||
    msg.includes('not-found')
  );
}

const VALID_THEMES = new Set<ThemeId>([
  'ultron-crimson',
  'gemini-nebula',
  'emerald-matrix',
  'solar-obsidian',
  'pure-daylight',
]);

export function sanitizeUserSettings(raw: Partial<UserSettings> | undefined): UserSettings {
  const theme = raw?.theme && VALID_THEMES.has(raw.theme) ? raw.theme : DEFAULT_USER_SETTINGS.theme;
  const autoVoiceMode =
    raw?.autoVoiceMode === 'judge-only' || raw?.autoVoiceMode === 'debate-and-judge'
      ? raw.autoVoiceMode
      : 'off';

  return {
    theme,
    avatarId: clampString(raw?.avatarId || DEFAULT_USER_SETTINGS.avatarId, 64),
    customAvatarData: clampString(raw?.customAvatarData || '', 175_000),
    coreGlowColor: clampString(raw?.coreGlowColor || DEFAULT_USER_SETTINGS.coreGlowColor, 32),
    voiceRateOffset:
      typeof raw?.voiceRateOffset === 'number'
        ? Math.max(-0.4, Math.min(0.4, Number(raw.voiceRateOffset.toFixed(2))))
        : 0,
    voicePitchOffset:
      typeof raw?.voicePitchOffset === 'number'
        ? Math.max(-0.4, Math.min(0.4, Number(raw.voicePitchOffset.toFixed(2))))
        : 0,
    autoVoiceMode,
    interests: clampString(raw?.interests || '', 1000),
    learningStyle: clampString(raw?.learningStyle || DEFAULT_USER_SETTINGS.learningStyle, 200),
    preferredTone: clampString(raw?.preferredTone || DEFAULT_USER_SETTINGS.preferredTone, 200),
    customInstructions: clampString(raw?.customInstructions || '', 4000),
    autoLearnEnabled:
      typeof raw?.autoLearnEnabled === 'boolean' ? raw.autoLearnEnabled : true,
    memories: consolidateMemories(raw?.memories, null, 40),
  };
}

function sanitizeCitationsList(raw: unknown): GroundedCitation[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: GroundedCitation[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const uri = typeof rec.uri === 'string' ? rec.uri.trim() : '';
    if (!uri) continue;
    let parsed: URL;
    try {
      parsed = new URL(uri);
    } catch {
      continue;
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') continue;
    const normalizedUri = parsed.toString();
    if (seen.has(normalizedUri)) continue;
    seen.add(normalizedUri);
    const domain =
      typeof rec.domain === 'string' && rec.domain.trim()
        ? clampString(rec.domain.trim(), 80)
        : clampString(parsed.hostname.replace(/^www\./i, ''), 80);
    const title =
      typeof rec.title === 'string' && rec.title.trim()
        ? clampString(rec.title.trim(), 120)
        : domain;
    out.push({ title, uri: clampString(normalizedUri, 500), domain });
    if (out.length >= 8) break;
  }
  return out;
}

// --- Guest IndexedDB + LocalStorage Persistence with One-Time Migration & Quota Recovery ---
const GUEST_IDB_NAME = 'ultron_ai_workspace_db';
const GUEST_IDB_VERSION = 1;
const GUEST_IDB_STORE = 'workspace';
const GUEST_IDB_KEY = 'guest_workspace_v2';
const GUEST_IDB_MIGRATED_FLAG = 'ultron_ai_idb_migrated_v1';

const storageWarningListeners = new Set<(message: string | null) => void>();
let lastStorageWarning: string | null = null;

function emitStorageWarning(message: string | null): void {
  lastStorageWarning = message;
  for (const listener of storageWarningListeners) {
    try {
      listener(message);
    } catch {
      // Ignore subscriber errors
    }
  }
}

export function subscribeStorageWarning(
  listener: (message: string | null) => void,
): () => void {
  storageWarningListeners.add(listener);
  listener(lastStorageWarning);
  return () => {
    storageWarningListeners.delete(listener);
  };
}

function emptyGuestWorkspace(): GuestWorkspaceData {
  return {
    threads: [],
    messagesByThread: {},
    customRoles: [],
    savedSkills: [],
    builtInSkillStates: {},
    settings: { ...DEFAULT_USER_SETTINGS },
  };
}

function normalizeGuestWorkspace(parsed: Partial<GuestWorkspaceData> | null | undefined): GuestWorkspaceData {
  if (!parsed || typeof parsed !== 'object') return emptyGuestWorkspace();
  return {
    threads: Array.isArray(parsed.threads) ? parsed.threads : [],
    messagesByThread:
      parsed.messagesByThread && typeof parsed.messagesByThread === 'object'
        ? parsed.messagesByThread
        : {},
    customRoles: Array.isArray(parsed.customRoles) ? parsed.customRoles : [],
    savedSkills: Array.isArray(parsed.savedSkills) ? parsed.savedSkills : [],
    builtInSkillStates:
      parsed.builtInSkillStates && typeof parsed.builtInSkillStates === 'object'
        ? parsed.builtInSkillStates
        : {},
    settings: sanitizeUserSettings(parsed.settings),
  };
}

function openGuestWorkspaceDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(GUEST_IDB_NAME, GUEST_IDB_VERSION);
      req.onupgradeneeded = () => {
        const database = req.result;
        if (!database.objectStoreNames.contains(GUEST_IDB_STORE)) {
          database.createObjectStore(GUEST_IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbGetWorkspace(): Promise<GuestWorkspaceData | null> {
  const database = await openGuestWorkspaceDb();
  if (!database) return null;
  return new Promise((resolve) => {
    try {
      const tx = database.transaction(GUEST_IDB_STORE, 'readonly');
      const store = tx.objectStore(GUEST_IDB_STORE);
      const req = store.get(GUEST_IDB_KEY);
      req.onsuccess = () => {
        database.close();
        resolve(req.result ? normalizeGuestWorkspace(req.result as Partial<GuestWorkspaceData>) : null);
      };
      req.onerror = () => {
        database.close();
        resolve(null);
      };
    } catch {
      database.close();
      resolve(null);
    }
  });
}

async function idbPutWorkspace(payload: GuestWorkspaceData): Promise<void> {
  const database = await openGuestWorkspaceDb();
  if (!database) {
    throw new Error('IndexedDB unavailable');
  }
  return new Promise((resolve, reject) => {
    try {
      const tx = database.transaction(GUEST_IDB_STORE, 'readwrite');
      const store = tx.objectStore(GUEST_IDB_STORE);
      store.put(payload, GUEST_IDB_KEY);
      tx.oncomplete = () => {
        database.close();
        resolve();
      };
      tx.onerror = () => {
        const err = tx.error || new Error('IndexedDB write failed');
        database.close();
        reject(err);
      };
      tx.onabort = () => {
        const err = tx.error || new Error('IndexedDB write aborted');
        database.close();
        reject(err);
      };
    } catch (err) {
      database.close();
      reject(err);
    }
  });
}

function isQuotaError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const name = 'name' in err ? String((err as { name?: unknown }).name) : '';
  const code = 'code' in err ? Number((err as { code?: unknown }).code) : 0;
  return (
    name === 'QuotaExceededError' ||
    name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    code === 22 ||
    code === 1014
  );
}

function pruneOldestLargeMediaPayloads(
  data: GuestWorkspaceData,
  maxPayloadChars = 4096,
): { pruned: GuestWorkspaceData; removedCount: number } {
  const candidates: Array<{ tid: string; idx: number; createdAt: number }> = [];
  for (const [tid, msgs] of Object.entries(data.messagesByThread)) {
    msgs.forEach((m, idx) => {
      if (m.mediaPayload && m.mediaPayload.length > maxPayloadChars) {
        candidates.push({ tid, idx, createdAt: m.createdAt || 0 });
      }
    });
  }
  candidates.sort((a, b) => a.createdAt - b.createdAt);

  const clonedMessages: Record<string, ChatMessage[]> = {};
  for (const [tid, msgs] of Object.entries(data.messagesByThread)) {
    clonedMessages[tid] = msgs.map((m) => ({ ...m }));
  }

  let removedCount = 0;
  for (const c of candidates) {
    const target = clonedMessages[c.tid]?.[c.idx];
    if (target) {
      target.mediaPayload = '';
      removedCount += 1;
    }
  }

  return {
    pruned: { ...data, messagesByThread: clonedMessages },
    removedCount,
  };
}

function readLegacyLocalStorageWorkspace(): GuestWorkspaceData | null {
  try {
    const raw =
      localStorage.getItem(GUEST_STORAGE_KEY) ||
      localStorage.getItem('ultron_ai_guest_workspace_v1');
    if (raw) {
      return normalizeGuestWorkspace(JSON.parse(raw) as Partial<GuestWorkspaceData>);
    }
  } catch {
    // Ignore corrupt localStorage
  }
  return null;
}

export function loadGuestWorkspace(): GuestWorkspaceData {
  return readLegacyLocalStorageWorkspace() ?? emptyGuestWorkspace();
}

/**
 * Loads guest workspace from IndexedDB (performing a one-time migration from localStorage
 * if needed) so large chats and media thumbnails aren't constrained by the 5MB localStorage ceiling.
 */
export async function loadGuestWorkspaceAsync(): Promise<GuestWorkspaceData> {
  const idbData = await idbGetWorkspace();
  if (idbData) {
    return idbData;
  }

  const legacy = readLegacyLocalStorageWorkspace();
  if (legacy) {
    try {
      await idbPutWorkspace(legacy);
      try {
        localStorage.setItem(GUEST_IDB_MIGRATED_FLAG, '1');
      } catch {
        // Ignore flag write failure
      }
    } catch {
      // Keep working cleanly from legacy localStorage
    }
    return legacy;
  }

  return emptyGuestWorkspace();
}

export function saveGuestWorkspace(data: GuestWorkspaceData): void {
  const trimmedMessages: Record<string, ChatMessage[]> = {};
  for (const [tid, msgs] of Object.entries(data.messagesByThread)) {
    trimmedMessages[tid] = msgs.map((m) =>
      m.mediaPayload && m.mediaPayload.length > 350_000 ? { ...m, mediaPayload: '' } : m,
    );
  }
  const normalizedPayload: GuestWorkspaceData = { ...data, messagesByThread: trimmedMessages };

  // Persist primary copy asynchronously to IndexedDB
  void (async () => {
    try {
      await idbPutWorkspace(normalizedPayload);
      if (lastStorageWarning) emitStorageWarning(null);
    } catch (err) {
      if (isQuotaError(err)) {
        const { pruned, removedCount } = pruneOldestLargeMediaPayloads(normalizedPayload, 4096);
        if (removedCount > 0) {
          try {
            await idbPutWorkspace(pruned);
            emitStorageWarning(
              'Local browser storage ran low, so older inline media previews were pruned to keep your chats saved.',
            );
            return;
          } catch {
            // Fall through to calm storage notice
          }
        }
        emitStorageWarning(
          'Local browser storage is full. Sign in with Google to sync chats to the cloud or clear old threads.',
        );
      }
    }
  })();

  // Keep lightweight localStorage mirror for fast synchronous initial paint
  try {
    localStorage.setItem(GUEST_STORAGE_KEY, JSON.stringify(normalizedPayload));
  } catch (err) {
    if (isQuotaError(err)) {
      const { pruned, removedCount } = pruneOldestLargeMediaPayloads(normalizedPayload, 4096);
      if (removedCount > 0) {
        try {
          localStorage.setItem(GUEST_STORAGE_KEY, JSON.stringify(pruned));
          return;
        } catch {
          // IndexedDB holds the primary copy; only surface warning if IDB is unavailable
        }
      }
      if (typeof indexedDB === 'undefined') {
        emitStorageWarning(
          'Local browser storage is full. Sign in with Google to keep saving conversations safely.',
        );
      }
    }
  }
}

export function loadGuestShares(): PublicShareSnapshot[] {
  try {
    const raw = localStorage.getItem(GUEST_SHARES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as PublicShareSnapshot[]) : [];
  } catch {
    return [];
  }
}

export function saveGuestShares(shares: PublicShareSnapshot[]): void {
  try {
    localStorage.setItem(GUEST_SHARES_KEY, JSON.stringify(shares.slice(0, 50)));
  } catch {
    // Ignore storage errors
  }
}

// --- Cloud Firestore Persistence (Signed-In Google Users) ---

export async function ensureUserProfile(user: User): Promise<void> {
  const path = `users/${user.uid}`;
  const ref = doc(db, 'users', user.uid);
  try {
    const snap = await getDoc(ref);
    if (snap.exists()) {
      return;
    }
    await setDoc(ref, {
      uid: user.uid,
      displayName: clampString(user.displayName || 'Ultron User', 120),
      photoURL: clampString(user.photoURL || '', 500),
      // Kept strictly for existing Firestore security rule schema compatibility
      creditsRemaining: 25,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function loadCloudUserSettings(uid: string): Promise<UserSettings> {
  const path = `userSettings/${uid}`;
  try {
    const snap = await getDoc(doc(db, 'userSettings', uid));
    if (!snap.exists()) return { ...DEFAULT_USER_SETTINGS };
    return sanitizeUserSettings(snap.data() as Partial<UserSettings>);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function saveCloudUserSettings(uid: string, settings: UserSettings): Promise<void> {
  const path = `userSettings/${uid}`;
  const clean = sanitizeUserSettings(settings);
  const ref = doc(db, 'userSettings', uid);
  try {
    // Atomic update first avoids read-then-write races while respecting createdAt immutability rules
    await updateDoc(ref, {
      ...clean,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    if (isRecoverableMissingThreadError(error)) {
      try {
        await setDoc(
          ref,
          {
            uid,
            ...clean,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          },
          { merge: true },
        );
        return;
      } catch (createError) {
        handleFirestoreError(createError, OperationType.WRITE, path);
      }
    }
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

function normalizeChatMode(raw: unknown): ChatMode {
  if (raw === 'debate') return 'debate';
  if (raw === 'fast') return 'fast';
  return 'normal';
}

export function subscribeUserThreads(
  uid: string,
  onUpdate: (threads: ChatThread[]) => void,
): () => void {
  const path = 'threads';
  const q = query(collection(db, path), where('ownerId', '==', uid));
  return onSnapshot(
    q,
    (snapshot) => {
      const list: ChatThread[] = snapshot.docs.map((d) => {
        const data = d.data();
        return {
          id: d.id,
          ownerId: String(data.ownerId || uid),
          title: String(data.title || 'New Chat'),
          mode: normalizeChatMode(data.mode),
          outputType:
            data.outputType === 'image' || data.outputType === 'video' ? data.outputType : 'chat',
          roleId: String(data.roleId || 'human-companion'),
          label: isValidThreadLabelId(data.label) ? data.label : '',
          createdAt: toEpochMs(data.createdAt),
          updatedAt: toEpochMs(data.updatedAt),
        };
      });
      list.sort((a, b) => b.updatedAt - a.updatedAt);
      onUpdate(list);
    },
    (error) => {
      reportFirestoreSnapshotError(error, OperationType.LIST, path);
    },
  );
}

function mapCloudMessageDoc(
  id: string,
  threadId: string,
  uid: string,
  data: Record<string, unknown>,
): ChatMessage {
  const thinkingSteps = Array.isArray(data.thinkingSteps)
    ? (data.thinkingSteps as ThinkingStep[])
    : undefined;

  // Hydrate grounded citations from thinkingSteps maps (keeps Firestore document schema 100% rules-compatible)
  const hydratedCitations: GroundedCitation[] = [];
  if (thinkingSteps) {
    const seenUris = new Set<string>();
    for (const step of thinkingSteps) {
      for (const c of sanitizeCitationsList(step?.citations)) {
        if (!seenUris.has(c.uri)) {
          seenUris.add(c.uri);
          hydratedCitations.push(c);
        }
      }
    }
  }

  return {
    id,
    threadId,
    ownerId: String(data.ownerId || uid),
    sender: data.sender === 'user' ? 'user' : 'assistant',
    content: String(data.content || ''),
    mode: normalizeChatMode(data.mode),
    outputType:
      data.outputType === 'image' || data.outputType === 'video' ? data.outputType : 'chat',
    thinkingLabel: typeof data.thinkingLabel === 'string' ? data.thinkingLabel : undefined,
    thinkingSteps,
    citations: hydratedCitations.length > 0 ? hydratedCitations.slice(0, 8) : undefined,
    mediaType: (data.mediaType as ChatMessage['mediaType']) || 'none',
    mediaBadge: typeof data.mediaBadge === 'string' ? data.mediaBadge : undefined,
    mediaPayload: typeof data.mediaPayload === 'string' ? data.mediaPayload : undefined,
    attachmentsMeta: Array.isArray(data.attachmentsMeta) ? data.attachmentsMeta : undefined,
    pdfRequested: Boolean(data.pdfRequested),
    usedMemories: Array.isArray(data.memoriesUsed)
      ? data.memoriesUsed.filter((m): m is string => typeof m === 'string')
      : undefined,
    createdAt: toEpochMs(data.createdAt),
  };
}

export function subscribeThreadMessages(
  uid: string,
  threadId: string,
  onUpdate: (messages: ChatMessage[]) => void,
): () => void {
  const path = `threads/${threadId}/messages`;
  const q = query(collection(db, 'threads', threadId, 'messages'), where('ownerId', '==', uid));
  return onSnapshot(
    q,
    (snapshot) => {
      const list: ChatMessage[] = snapshot.docs.map((d) =>
        mapCloudMessageDoc(d.id, threadId, uid, d.data() as Record<string, unknown>),
      );
      list.sort((a, b) => a.createdAt - b.createdAt);
      onUpdate(list);
    },
    (error) => {
      reportFirestoreSnapshotError(error, OperationType.LIST, path);
    },
  );
}

export async function fetchThreadMessagesOnce(
  uid: string,
  threadId: string,
): Promise<ChatMessage[]> {
  const path = `threads/${threadId}/messages`;
  try {
    const q = query(collection(db, 'threads', threadId, 'messages'), where('ownerId', '==', uid));
    const snapshot = await getDocs(q);
    const list: ChatMessage[] = snapshot.docs.map((d) =>
      mapCloudMessageDoc(d.id, threadId, uid, d.data() as Record<string, unknown>),
    );
    list.sort((a, b) => a.createdAt - b.createdAt);
    return list;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
    return [];
  }
}

export async function createCloudThread(params: {
  id: string;
  ownerId: string;
  title: string;
  mode: ChatMode;
  outputType: OutputType;
  roleId: string;
}): Promise<void> {
  const safeId = sanitizeFirestoreId(params.id, generateSafeId('thread'));
  const path = `threads/${safeId}`;
  const safeMode: ChatMode = normalizeChatMode(params.mode);
  const safeOutputType: OutputType =
    params.outputType === 'image' || params.outputType === 'video' ? params.outputType : 'chat';
  try {
    await setDoc(doc(db, 'threads', safeId), {
      ownerId: params.ownerId,
      title: clampString(params.title.trim() || 'New Conversation', 160),
      mode: safeMode,
      outputType: safeOutputType,
      roleId: sanitizeFirestoreId(params.roleId, 'human-companion'),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateCloudThread(
  threadId: string,
  updates: Partial<{
    title: string;
    mode: ChatMode;
    outputType: OutputType;
    roleId: string;
    label: ThreadLabelId | '';
  }>,
): Promise<void> {
  const path = `threads/${threadId}`;
  const payload: Record<string, unknown> = {
    updatedAt: serverTimestamp(),
  };
  if (updates.title !== undefined) {
    payload.title = clampString(updates.title.trim() || 'New Conversation', 160);
  }
  if (updates.mode !== undefined) {
    payload.mode = normalizeChatMode(updates.mode);
  }
  if (updates.outputType !== undefined) {
    payload.outputType =
      updates.outputType === 'image' || updates.outputType === 'video'
        ? updates.outputType
        : 'chat';
  }
  if (updates.roleId !== undefined) {
    payload.roleId = sanitizeFirestoreId(updates.roleId, 'human-companion');
  }
  if (updates.label !== undefined) {
    payload.label = isValidThreadLabelId(updates.label) ? updates.label : '';
  }

  try {
    await updateDoc(doc(db, 'threads', threadId), payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export interface EnsureCloudThreadParams {
  id: string | null;
  ownerId: string;
  title: string;
  mode: ChatMode;
  outputType: OutputType;
  roleId: string;
  existsInCloud: boolean;
}

/**
 * Guarantees that a parent thread document owned by `ownerId` exists in Firestore
 * BEFORE any child message writes occur (satisfying Firestore's Master Gate rules).
 *
 * - If `existsInCloud` is true, updates the thread metadata and transparently
 *   recovers with a fresh cloud thread if the document was deleted remotely.
 * - If `existsInCloud` is false (new chat or stale local/guest thread ID), skips
 *   `updateDoc` completely and creates a valid cloud thread document directly.
 */
export async function ensureCloudThreadForWrite(
  params: EnsureCloudThreadParams,
): Promise<{ threadId: string; created: boolean }> {
  const safeMode: ChatMode = normalizeChatMode(params.mode);
  const safeOutputType: OutputType =
    params.outputType === 'image' || params.outputType === 'video' ? params.outputType : 'chat';
  const safeRoleId = sanitizeFirestoreId(params.roleId, 'human-companion');
  const safeTitle = clampString(params.title.trim() || 'New Conversation', 160);

  if (params.id && params.existsInCloud && SAFE_FIRESTORE_ID_REGEX.test(params.id)) {
    try {
      await updateDoc(doc(db, 'threads', params.id), {
        mode: safeMode,
        outputType: safeOutputType,
        roleId: safeRoleId,
        updatedAt: serverTimestamp(),
      });
      return { threadId: params.id, created: false };
    } catch (error) {
      if (!isRecoverableMissingThreadError(error)) {
        handleFirestoreError(error, OperationType.UPDATE, `threads/${params.id}`);
      }
      // Parent thread was deleted remotely or never existed in Firestore; recover with a fresh thread below.
    }
  }

  const candidateId =
    params.id && !params.existsInCloud && SAFE_FIRESTORE_ID_REGEX.test(params.id)
      ? params.id
      : generateSafeId('thread');

  try {
    await setDoc(doc(db, 'threads', candidateId), {
      ownerId: params.ownerId,
      title: safeTitle,
      mode: safeMode,
      outputType: safeOutputType,
      roleId: safeRoleId,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return { threadId: candidateId, created: true };
  } catch (error) {
    // If candidateId collided with an existing doc (e.g. from another account), allocate a fresh thread ID once.
    if (candidateId === params.id && isRecoverableMissingThreadError(error)) {
      const freshId = generateSafeId('thread');
      await createCloudThread({
        id: freshId,
        ownerId: params.ownerId,
        title: safeTitle,
        mode: safeMode,
        outputType: safeOutputType,
        roleId: safeRoleId,
      });
      return { threadId: freshId, created: true };
    }
    handleFirestoreError(error, OperationType.CREATE, `threads/${candidateId}`);
  }
}

export async function deleteCloudThread(uid: string, threadId: string): Promise<void> {
  const msgsPath = `threads/${threadId}/messages`;
  try {
    const q = query(collection(db, 'threads', threadId, 'messages'), where('ownerId', '==', uid));
    const snap = await getDocs(q);
    for (const d of snap.docs) {
      await deleteDoc(d.ref);
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, msgsPath);
  }

  const threadPath = `threads/${threadId}`;
  try {
    await deleteDoc(doc(db, 'threads', threadId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, threadPath);
  }
}

export async function createCloudMessage(msg: ChatMessage): Promise<void> {
  const path = `threads/${msg.threadId}/messages/${msg.id}`;
  const safeMediaPayload =
    msg.mediaPayload && msg.mediaPayload.length <= 420_000 ? msg.mediaPayload : '';

  const docData: Record<string, unknown> = {
    ownerId: msg.ownerId,
    threadId: msg.threadId,
    sender: msg.sender === 'user' ? 'user' : 'assistant',
    content: clampString(msg.content, 100_000),
    mode: normalizeChatMode(msg.mode),
    outputType:
      msg.outputType === 'image' || msg.outputType === 'video' ? msg.outputType : 'chat',
    createdAt: serverTimestamp(),
  };

  if (msg.thinkingLabel) {
    docData.thinkingLabel = clampString(msg.thinkingLabel, 200);
  }
  const safeCitations = sanitizeCitationsList(msg.citations);
  const rawSteps =
    msg.thinkingSteps && msg.thinkingSteps.length > 0
      ? msg.thinkingSteps.slice(0, 8)
      : safeCitations.length > 0
        ? [
            {
              id: 'fast' as const,
              role: 'Grounded Responder',
              model: 'gemini-4-hydrogen',
              summary: `Grounded answer using ${safeCitations.length} verified web sources.`,
              fallbackUsed: false,
            },
          ]
        : [];

  if (rawSteps.length > 0) {
    docData.thinkingSteps = rawSteps.map((s, idx) => {
      const item: Record<string, unknown> = {
        id: clampString(s.id || 'fast', 32),
        role: clampString(s.role, 80),
        model: clampString(s.model, 120),
        summary: clampString(s.summary, 800),
        fallbackUsed: Boolean(s.fallbackUsed),
      };
      if (s.turnId) item.turnId = clampString(s.turnId, 48);
      if (s.round === 1 || s.round === 2) item.round = s.round;
      if (s.replyTo) item.replyTo = clampString(s.replyTo, 64);
      const stepCitations = sanitizeCitationsList(s.citations);
      if (stepCitations.length > 0) {
        item.citations = stepCitations;
      } else if (idx === rawSteps.length - 1 && safeCitations.length > 0) {
        item.citations = safeCitations;
      }
      return item;
    });
  }
  if (msg.mediaType && msg.mediaType !== 'none' && VALID_MEDIA_TYPES.has(msg.mediaType)) {
    docData.mediaType = msg.mediaType;
  }
  if (msg.mediaBadge) {
    docData.mediaBadge = clampString(msg.mediaBadge, 100);
  }
  if (safeMediaPayload) {
    docData.mediaPayload = safeMediaPayload;
  }
  if (msg.attachmentsMeta && msg.attachmentsMeta.length > 0) {
    docData.attachmentsMeta = msg.attachmentsMeta.slice(0, 10).map((s) => clampString(s, 160));
  }
  if (msg.pdfRequested) {
    docData.pdfRequested = true;
  }
  if (msg.usedMemories && msg.usedMemories.length > 0) {
    docData.memoriesUsed = msg.usedMemories.slice(0, 12).map((s) => clampString(s, 240));
  }

  try {
    await setDoc(doc(db, 'threads', msg.threadId, 'messages', msg.id), docData);
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export function subscribeCustomRoles(
  uid: string,
  onUpdate: (roles: RoleItem[]) => void,
): () => void {
  const path = 'customRoles';
  const q = query(collection(db, path), where('ownerId', '==', uid));
  return onSnapshot(
    q,
    (snapshot) => {
      const list: RoleItem[] = snapshot.docs.map((d) => {
        const data = d.data();
        return {
          id: d.id,
          name: String(data.name || 'Custom Role'),
          description: String(data.description || ''),
          systemRules: String(data.systemRules || ''),
          isBuiltIn: false,
          createdAt: toEpochMs(data.createdAt),
          updatedAt: toEpochMs(data.updatedAt),
        };
      });
      list.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
      onUpdate(list);
    },
    (error) => {
      reportFirestoreSnapshotError(error, OperationType.LIST, path);
    },
  );
}

export async function saveCloudCustomRole(
  uid: string,
  role: { id?: string; name: string; description: string; systemRules: string },
): Promise<string> {
  const isEdit = Boolean(role.id);
  const id = role.id || generateSafeId('role');
  const path = `customRoles/${id}`;

  try {
    if (isEdit) {
      await updateDoc(doc(db, 'customRoles', id), {
        name: clampString(role.name.trim(), 80),
        description: clampString(role.description.trim(), 240),
        systemRules: clampString(role.systemRules.trim(), 8000),
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(doc(db, 'customRoles', id), {
        ownerId: uid,
        name: clampString(role.name.trim(), 80),
        description: clampString(role.description.trim(), 240),
        systemRules: clampString(role.systemRules.trim(), 8000),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    return id;
  } catch (error) {
    handleFirestoreError(error, isEdit ? OperationType.UPDATE : OperationType.CREATE, path);
  }
}

export async function deleteCloudCustomRole(roleId: string): Promise<void> {
  const path = `customRoles/${roleId}`;
  try {
    await deleteDoc(doc(db, 'customRoles', roleId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export function subscribeSavedSkills(
  uid: string,
  onUpdate: (skills: SkillItem[]) => void,
): () => void {
  const path = 'savedSkills';
  const q = query(collection(db, path), where('ownerId', '==', uid));
  return onSnapshot(
    q,
    (snapshot) => {
      const list: SkillItem[] = snapshot.docs.map((d) => {
        const data = d.data();
        return {
          id: d.id,
          name: String(data.name || 'GitHub Skill'),
          sourceUrl: String(data.sourceUrl || ''),
          content: String(data.content || ''),
          enabled: Boolean(data.enabled),
          isBuiltIn: false,
          createdAt: toEpochMs(data.createdAt),
          updatedAt: toEpochMs(data.updatedAt),
        };
      });
      list.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
      onUpdate(list);
    },
    (error) => {
      reportFirestoreSnapshotError(error, OperationType.LIST, path);
    },
  );
}

export async function createCloudSkill(
  uid: string,
  skill: { name: string; sourceUrl: string; content: string; enabled: boolean },
): Promise<string> {
  const id = generateSafeId('skill');
  const path = `savedSkills/${id}`;
  try {
    await setDoc(doc(db, 'savedSkills', id), {
      ownerId: uid,
      name: clampString(skill.name.trim(), 100),
      sourceUrl: clampString(skill.sourceUrl.trim(), 500),
      content: clampString(skill.content.trim(), 24_000),
      enabled: Boolean(skill.enabled),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function toggleCloudSkill(skillId: string, enabled: boolean): Promise<void> {
  const path = `savedSkills/${skillId}`;
  try {
    await updateDoc(doc(db, 'savedSkills', skillId), {
      enabled,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteCloudSkill(skillId: string): Promise<void> {
  const path = `savedSkills/${skillId}`;
  try {
    await deleteDoc(doc(db, 'savedSkills', skillId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

// --- Public Links Manager (/publicShares/{shareId}) ---
export function subscribeUserPublicShares(
  uid: string,
  onUpdate: (shares: PublicShareSnapshot[]) => void,
): () => void {
  const path = 'publicShares';
  const q = query(collection(db, path), where('ownerId', '==', uid));
  return onSnapshot(
    q,
    (snapshot) => {
      const list: PublicShareSnapshot[] = snapshot.docs.map((d) => {
        const data = d.data();
        const messages = Array.isArray(data.messages) ? (data.messages as PublicShareMessage[]) : [];
        const topLevelExpiry = data.expiresAt ? toEpochMs(data.expiresAt) : undefined;
        const rawExpiry = topLevelExpiry || messages[0]?.shareExpiresAt;
        return {
          id: d.id,
          ownerId: String(data.ownerId || uid),
          threadId: String(data.threadId || d.id),
          title: String(data.title || 'Shared Conversation'),
          authorName: String(data.authorName || 'Ultron User'),
          messages,
          active: Boolean(data.active),
          expiresAt: typeof rawExpiry === 'number' && rawExpiry > 0 ? rawExpiry : undefined,
          createdAt: toEpochMs(data.createdAt),
          updatedAt: toEpochMs(data.updatedAt),
        };
      });
      list.sort((a, b) => b.updatedAt - a.updatedAt);
      onUpdate(list);
    },
    (error) => {
      reportFirestoreSnapshotError(error, OperationType.LIST, path);
    },
  );
}

export async function upsertCloudPublicShare(params: {
  uid: string;
  threadId: string;
  title: string;
  authorName: string;
  messages: ChatMessage[];
  active?: boolean;
  expiresAt?: number;
}): Promise<void> {
  const path = `publicShares/${params.threadId}`;
  const ref = doc(db, 'publicShares', params.threadId);
  const sanitizedMessages: PublicShareMessage[] = params.messages.slice(-60).map((m, idx) => {
    const base: PublicShareMessage = {
      sender: m.sender,
      content: clampString(m.content, 12_000),
      mode: m.mode,
      createdAt: m.createdAt,
    };
    if (m.thinkingLabel) {
      base.thinkingLabel = clampString(m.thinkingLabel, 120);
    }
    if (Array.isArray(m.thinkingSteps) && m.thinkingSteps.length > 0) {
      base.thinkingSteps = m.thinkingSteps.slice(0, 8).map((s) => {
        const step: ThinkingStep = {
          id: s.id,
          role: clampString(s.role, 80),
          model: clampString(s.model, 120),
          summary: clampString(s.summary, 600),
          fallbackUsed: Boolean(s.fallbackUsed),
        };
        if (s.turnId) step.turnId = clampString(s.turnId, 48);
        if (typeof s.round === 'number') step.round = s.round;
        if (s.replyTo) step.replyTo = clampString(s.replyTo, 64);
        return step;
      });
    }
    if (idx === 0 && typeof params.expiresAt === 'number' && params.expiresAt > 0) {
      base.shareExpiresAt = params.expiresAt;
    }
    return base;
  });

  const expiresAtValue =
    typeof params.expiresAt === 'number' && params.expiresAt > 0
      ? Timestamp.fromMillis(params.expiresAt)
      : null;

  try {
    let docExists = false;
    try {
      const snap = await getDoc(ref);
      docExists = snap.exists();
    } catch (getErr) {
      // Firestore `publicShares` get rule inspects existing().ownerId/active, so a missing
      // document yields permission-denied on getDoc; treat that as non-existent and create it.
      if (!isRecoverableMissingThreadError(getErr)) {
        throw getErr;
      }
      docExists = false;
    }

    if (docExists) {
      await updateDoc(ref, {
        title: clampString(params.title || 'Shared Conversation', 160),
        authorName: clampString(params.authorName || 'Ultron User', 80),
        messages: sanitizedMessages,
        active: params.active ?? true,
        expiresAt: expiresAtValue,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        ownerId: params.uid,
        threadId: params.threadId,
        title: clampString(params.title || 'Shared Conversation', 160),
        authorName: clampString(params.authorName || 'Ultron User', 80),
        messages: sanitizedMessages,
        active: params.active ?? true,
        expiresAt: expiresAtValue,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function toggleCloudPublicShare(shareId: string, active: boolean): Promise<void> {
  const path = `publicShares/${shareId}`;
  try {
    await updateDoc(doc(db, 'publicShares', shareId), {
      active,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteCloudPublicShare(shareId: string): Promise<void> {
  const path = `publicShares/${shareId}`;
  try {
    await deleteDoc(doc(db, 'publicShares', shareId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function fetchPublicShareSnapshot(
  shareId: string,
): Promise<PublicShareSnapshot | null> {
  const now = Date.now();
  // Check Cloud Firestore first
  try {
    const snap = await getDoc(doc(db, 'publicShares', shareId));
    if (snap.exists()) {
      const data = snap.data();
      if (data.active) {
        const messages = Array.isArray(data.messages) ? (data.messages as PublicShareMessage[]) : [];
        const topLevelExpiry = data.expiresAt ? toEpochMs(data.expiresAt) : undefined;
        const rawExpiry = topLevelExpiry || messages[0]?.shareExpiresAt;
        const expiresAt = typeof rawExpiry === 'number' && rawExpiry > 0 ? rawExpiry : undefined;
        if (expiresAt && expiresAt < now) {
          return null;
        }
        return {
          id: snap.id,
          ownerId: String(data.ownerId || ''),
          threadId: String(data.threadId || snap.id),
          title: String(data.title || 'Shared Conversation'),
          authorName: String(data.authorName || 'Ultron User'),
          messages,
          active: true,
          expiresAt,
          createdAt: toEpochMs(data.createdAt),
          updatedAt: toEpochMs(data.updatedAt),
        };
      }
    }
  } catch {
    // Fall back to local guest shares if unauthenticated/local share
  }

  const localShares = loadGuestShares();
  const found = localShares.find((s) => s.threadId === shareId && s.active);
  if (!found) return null;
  if (found.expiresAt && found.expiresAt < now) return null;
  return found;
}
