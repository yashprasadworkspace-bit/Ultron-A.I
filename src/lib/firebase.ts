import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut as firebaseSignOut,
  type User,
} from 'firebase/auth';
import { getFirestore } from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';

// Least-privilege Google Drive scopes (requested only when the user opts into Connect Google Drive):
// - drive.readonly: browse, search, and read existing files/Docs/Sheets/Slides to attach into chat
// - drive.file: create/upload/edit/manage files created or opened by Ultron without broad account-wide write/delete access
export const SCOPES = [
  'https://www.googleapis.com/auth/drive.readonly',
  'https://www.googleapis.com/auth/drive.file',
] as const;

const DRIVE_TOKEN_TTL_MS = 55 * 60 * 1000; // 55 minutes (safely before Google's 60-minute OAuth token expiry)

const app = initializeApp(firebaseConfig);
const firestoreDatabaseId =
  (firebaseConfig as { firestoreDatabaseId?: string }).firestoreDatabaseId || '(default)';
export const db = getFirestore(app, firestoreDatabaseId);
export const auth = getAuth(app);

// Basic Google Sign-In provider (no Drive permissions requested during standard login)
const basicGoogleProvider = new GoogleAuthProvider();
basicGoogleProvider.setCustomParameters({ prompt: 'select_account' });

// Opt-in Google Drive provider (least-privilege Drive scopes requested only when connecting Drive)
const driveGoogleProvider = new GoogleAuthProvider();
for (const scope of SCOPES) {
  driveGoogleProvider.addScope(scope);
}
driveGoogleProvider.setCustomParameters({ prompt: 'select_account' });

// In-memory-only OAuth access token cache with explicit TTL & account-switch isolation
let cachedDriveAccessToken: string | null = null;
let driveTokenExpiresAt = 0;
let cachedDriveTokenUid: string | null = null;
let lastObservedAuthUid: string | null = null;
let isSigningInWithGoogle = false;
const driveTokenListeners = new Set<(token: string | null) => void>();

function notifyDriveTokenListeners(token: string | null): void {
  for (const listener of driveTokenListeners) {
    try {
      listener(token);
    } catch {
      // Ignore subscriber errors
    }
  }
}

function setCachedDriveAccessToken(token: string | null, ownerUid?: string | null): void {
  if (token) {
    cachedDriveAccessToken = token;
    driveTokenExpiresAt = Date.now() + DRIVE_TOKEN_TTL_MS;
    cachedDriveTokenUid = ownerUid ?? auth.currentUser?.uid ?? null;
  } else {
    cachedDriveAccessToken = null;
    driveTokenExpiresAt = 0;
    cachedDriveTokenUid = null;
  }
  notifyDriveTokenListeners(cachedDriveAccessToken);
}

onAuthStateChanged(auth, (user) => {
  const nextUid = user?.uid ?? null;
  const uidChanged = lastObservedAuthUid !== null && lastObservedAuthUid !== nextUid;
  const tokenBelongsToDifferentUser =
    cachedDriveTokenUid !== null && nextUid !== cachedDriveTokenUid;

  if ((!user && !isSigningInWithGoogle) || uidChanged || tokenBelongsToDifferentUser) {
    setCachedDriveAccessToken(null);
  }
  lastObservedAuthUid = nextUid;
});

export function getGoogleDriveAccessToken(): string | null {
  if (!cachedDriveAccessToken) return null;
  if (driveTokenExpiresAt > 0 && Date.now() >= driveTokenExpiresAt) {
    setCachedDriveAccessToken(null);
    return null;
  }
  return cachedDriveAccessToken;
}

export function clearGoogleDriveAccessToken(): void {
  setCachedDriveAccessToken(null);
}

export function subscribeGoogleDriveToken(
  listener: (token: string | null) => void,
): () => void {
  driveTokenListeners.add(listener);
  listener(getGoogleDriveAccessToken());
  return () => {
    driveTokenListeners.delete(listener);
  };
}

export async function connectGoogleDrive(): Promise<{ user: User; accessToken: string }> {
  isSigningInWithGoogle = true;
  try {
    const result = await signInWithPopup(auth, driveGoogleProvider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error('Could not obtain a Google Drive access token. Please try signing in again.');
    }
    setCachedDriveAccessToken(credential.accessToken, result.user.uid);
    return { user: result.user, accessToken: credential.accessToken };
  } finally {
    isSigningInWithGoogle = false;
  }
}

export async function signInWithGoogle(): Promise<User> {
  isSigningInWithGoogle = true;
  try {
    const result = await signInWithPopup(auth, basicGoogleProvider);
    if (cachedDriveTokenUid && cachedDriveTokenUid !== result.user.uid) {
      setCachedDriveAccessToken(null);
    }
    return result.user;
  } finally {
    isSigningInWithGoogle = false;
  }
}

export async function signOutUser(): Promise<void> {
  setCachedDriveAccessToken(null);
  await firebaseSignOut(auth);
}

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface SanitizedFirestoreErrorInfo {
  error: string;
  code?: string;
  operationType: OperationType;
  path: string | null;
  authenticated: boolean;
}

function buildSanitizedFirestoreErrorInfo(
  error: unknown,
  operationType: OperationType,
  path: string | null,
): SanitizedFirestoreErrorInfo {
  const code =
    error && typeof error === 'object' && 'code' in error
      ? String((error as { code?: unknown }).code || '')
      : undefined;
  return {
    error: error instanceof Error ? error.message : String(error),
    ...(code ? { code } : {}),
    operationType,
    path,
    authenticated: Boolean(auth.currentUser),
  };
}

/**
 * Throws a sanitized Firestore error without leaking user PII (no email, UID, tenantId, or providerData).
 */
export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null,
): never {
  const errInfo = buildSanitizedFirestoreErrorInfo(error, operationType, path);
  if (import.meta.env.DEV) {
    console.warn('[Firestore]', errInfo);
  }
  throw new Error(errInfo.error || `Cloud sync ${operationType} error`);
}

/**
 * Safe non-throwing error reporter for Firestore `onSnapshot` error callbacks.
 */
export function reportFirestoreSnapshotError(
  error: unknown,
  operationType: OperationType,
  path: string | null,
): SanitizedFirestoreErrorInfo {
  const errInfo = buildSanitizedFirestoreErrorInfo(error, operationType, path);
  if (import.meta.env.DEV) {
    console.warn('[Firestore snapshot]', errInfo);
  }
  return errInfo;
}
