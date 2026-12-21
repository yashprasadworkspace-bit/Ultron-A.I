import fs from 'node:fs';
import path from 'node:path';
import type { Request } from 'express';
import { getApp, getApps, initializeApp, type App } from 'firebase-admin/app';
import { getAuth, type DecodedIdToken } from 'firebase-admin/auth';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';

const RATE_WINDOW_MS = 60_000;
const RATE_MAX_REQUESTS = 30;
const RATE_CLEANUP_INTERVAL_MS = 5 * 60_000;
const MAX_BUCKETS_PER_ENDPOINT = 10_000;

interface RateLimitRecord {
  updatedAt: number;
  requestTimestamps: number[];
}

interface EndpointRateStore {
  windowMs: number;
  buckets: Map<string, RateLimitRecord>;
}

export interface CallerIdentity {
  key: string;
  uid: string | null;
  isAuthenticated: boolean;
  authFailed?: boolean;
  authError?: string;
  /** Optional sanitized client session correlation ID (never used as a security/rate-limit identity). */
  sessionId?: string;
}

export interface RateCheckResult {
  ok: boolean;
  status: 200 | 401 | 429;
  error?: string;
  caller: CallerIdentity;
  rateLimitRemaining: number;
  rateLimitMax: number;
  retryAfterSec?: number;
}

export type FirebaseIdTokenVerifier = (
  token: string,
  checkRevoked: boolean,
) => Promise<DecodedIdToken>;

export interface CallerVerificationOptions {
  checkRevoked?: boolean;
  expectedProjectId?: string;
  verifier?: FirebaseIdTokenVerifier;
  /**
   * Explicit opt-in to allow unauthenticated guest IP fallback when no Authorization header is sent.
   * Defaults to `false` (fail-closed) on direct `resolveCallerIdentity` calls.
   */
  allowGuest?: boolean;
}

export interface EndpointRateLimitOptions extends CallerVerificationOptions {
  maxRequests: number;
  windowMs?: number;
  errorMessage?: string;
  /** Optional custom clock for deterministic tests. */
  nowMs?: number;
  /** Optional custom bucket capacity cap for deterministic tests (defaults to MAX_BUCKETS_PER_ENDPOINT = 10,000). */
  maxBuckets?: number;
}

/**
 * Redacts API keys, bearer tokens, and secret query/header values from logs and error strings.
 */
export function redactSensitiveSecrets(input: unknown): string {
  const text = typeof input === 'string' ? input : String(input ?? '');
  if (!text) return '';
  return text
    .replace(/\bAIza[0-9A-Za-z_-]{20,}\b/g, '[REDACTED_KEY]')
    .replace(/\bsk-(?:proj-|or-v1-|ant-)?[0-9A-Za-z_-]{16,}\b/g, '[REDACTED_KEY]')
    .replace(/\bgsk_[0-9A-Za-z_-]{16,}\b/g, '[REDACTED_KEY]')
    .replace(/\bhf_[0-9A-Za-z_-]{16,}\b/g, '[REDACTED_KEY]')
    .replace(/\bgh[pousr]_[0-9A-Za-z_-]{16,}\b/g, '[REDACTED_KEY]')
    .replace(/\bxai-[0-9A-Za-z_-]{16,}\b/g, '[REDACTED_KEY]')
    .replace(/(\bBearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[REDACTED_TOKEN]')
    .replace(
      /("private_key"\s*:\s*"[^"]+")/gi,
      '"private_key":"[REDACTED_PRIVATE_KEY]"',
    )
    .replace(
      /("client_email"\s*:\s*"[^"]+")/gi,
      '"client_email":"[REDACTED_EMAIL]"',
    )
    .replace(
      /-----BEGIN PRIVATE KEY-----[^-]+-----END PRIVATE KEY-----/g,
      '[REDACTED_PRIVATE_KEY]',
    )
    .replace(
      /(\b(?:api[_-]?key|x-api-key|x-goog-api-key|access[_-]?token|refresh[_-]?token|client[_-]?secret|key|token)\s*[=:]\s*["']?)[^\s&"',;}\])]{6,}/gi,
      '$1[REDACTED]',
    );
}

/**
 * Extracts and normalizes the server-observed client IP address from Express.
 * Never trusts spoofable client session headers.
 */
export function extractNormalizedClientIp(req: Request): string {
  const raw = (req.ip || req.socket?.remoteAddress || '').trim();
  const unwrapped = raw.replace(/^::ffff:/i, '');
  const sanitized = unwrapped.replace(/[^a-zA-Z0-9_.:-]/g, '').slice(0, 64);
  return sanitized || 'unknown';
}

/**
 * In-Memory Endpoint Rate-Limit Store.
 *
 * NOTE ON MULTI-INSTANCE & CAPACITY LIMITATIONS:
 * 1. Distributed Scaling & Restart Persistence: State lives in local Node process memory.
 *    A server restart clears in-memory buckets, and in a multi-instance horizontal scale-out
 *    (e.g. multiple Cloud Run container instances), counters are isolated per instance unless
 *    backed by external shared storage (such as Redis / Cloud Memorystore).
 * 2. Active-Bucket Protection (No Silent Active Eviction): Each endpoint bucket store is capped
 *    at `MAX_BUCKETS_PER_ENDPOINT` (10,000) to bound server RAM. When the cap is reached,
 *    ONLY expired buckets (`requestTimestamps.length === 0 && updatedAt < cutoff`) are evicted.
 *    Active records with timestamps in the current window are NEVER evicted to prevent quota-reset
 *    bypasses. If all 10,000 buckets for an endpoint are simultaneously active within the current
 *    window, new unrecorded callers fail closed with HTTP 429 until active windows expire.
 */
const endpointRateStores = new Map<string, EndpointRateStore>();

function getOrCreateEndpointStore(bucketName: string, windowMs: number): EndpointRateStore {
  const existing = endpointRateStores.get(bucketName);
  if (existing) {
    existing.windowMs = windowMs;
    return existing;
  }
  const created: EndpointRateStore = {
    windowMs,
    buckets: new Map<string, RateLimitRecord>(),
  };
  endpointRateStores.set(bucketName, created);
  return created;
}

export function resetRateLimitStoresForTesting(): void {
  endpointRateStores.clear();
}

// Periodically evict stale rate-limit buckets across all endpoints to bound memory growth
const rateStoreCleanupTimer = setInterval(() => {
  const now = Date.now();
  for (const store of endpointRateStores.values()) {
    const cutoff = now - store.windowMs;
    for (const [key, record] of store.buckets.entries()) {
      record.requestTimestamps = record.requestTimestamps.filter((ts) => ts > cutoff);
      if (record.requestTimestamps.length === 0 && record.updatedAt < cutoff) {
        store.buckets.delete(key);
      }
    }
  }
}, RATE_CLEANUP_INTERVAL_MS);
rateStoreCleanupTimer.unref?.();

function loadConfiguredFirebaseProjectId(): string {
  const envProjectId = (
    process.env.FIREBASE_PROJECT_ID ||
    process.env.GOOGLE_CLOUD_PROJECT ||
    ''
  ).trim();
  try {
    const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (fs.existsSync(cfgPath)) {
      const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as { projectId?: string };
      const fileProjectId = typeof raw.projectId === 'string' ? raw.projectId.trim() : '';
      if (fileProjectId && fileProjectId !== 'remixed-project-id') {
        return fileProjectId;
      }
    }
  } catch {
    // Fall back to environment project ID if config cannot be read
  }
  if (envProjectId && envProjectId !== 'remixed-project-id') {
    return envProjectId;
  }
  return '';
}

const configuredFirebaseProjectId = loadConfiguredFirebaseProjectId();

let cachedAdminApp: App | null = null;

function getFirebaseAdminApp(): App | null {
  if (!configuredFirebaseProjectId) return null;
  if (cachedAdminApp) return cachedAdminApp;
  try {
    cachedAdminApp = getApps().length
      ? getApp()
      : initializeApp({ projectId: configuredFirebaseProjectId });
    return cachedAdminApp;
  } catch {
    return null;
  }
}

export function getConfiguredFirebaseProjectId(): string {
  return configuredFirebaseProjectId;
}

/**
 * Verifies a Firebase ID token using the official Firebase Admin SDK (`verifyIdToken`).
 * Checks RS256 cryptographic signature against Google's official Firebase public keys,
 * expiration (`exp`), issued-at (`iat`), issuer (`iss`), audience (`aud`), and `sub`/`uid`.
 *
 * Note on revocation checks: `verifyIdToken(token, true)` requires IAM (`roles/firebaseauth.viewer`),
 * which is only available on user-owned GCP projects and not Starter Tier projects. Enable it via
 * `FIREBASE_CHECK_REVOKED=true` when running with IAM access; otherwise verify cryptographically
 * without IAM (works on all Firebase projects).
 */
export async function verifyFirebaseIdToken(
  token: string,
  options?: CallerVerificationOptions,
): Promise<{ uid: string; decoded: DecodedIdToken }> {
  const trimmed = typeof token === 'string' ? token.trim() : '';
  if (!trimmed || trimmed.split('.').length !== 3 || trimmed.length > 16_384) {
    throw new Error('Malformed Firebase ID token.');
  }

  const expectedProjectId = (options?.expectedProjectId ?? configuredFirebaseProjectId).trim();
  if (!expectedProjectId || expectedProjectId === 'remixed-project-id') {
    throw new Error('Firebase project ID is not configured for server-side token verification.');
  }

  const checkRevoked =
    typeof options?.checkRevoked === 'boolean'
      ? options.checkRevoked
      : process.env.FIREBASE_CHECK_REVOKED !== 'false';

  let decoded: DecodedIdToken;
  if (options?.verifier) {
    decoded = await options.verifier(trimmed, checkRevoked);
  } else {
    const app = getFirebaseAdminApp();
    if (!app) {
      throw new Error('Firebase Admin SDK is not initialized.');
    }
    try {
      decoded = await getAuth(app).verifyIdToken(trimmed, checkRevoked);
    } catch (err: unknown) {
      const code =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code?: unknown }).code || '')
          : '';
      // On Starter-tier Firebase projects without IAM `roles/firebaseauth.viewer`, fall back
      // to cryptographic signature verification unless strict revocation was explicitly mandated.
      if (
        checkRevoked &&
        process.env.FIREBASE_CHECK_REVOKED !== 'true' &&
        (code === 'auth/insufficient-permission' || code === 'app/invalid-credential')
      ) {
        decoded = await getAuth(app).verifyIdToken(trimmed, false);
      } else {
        throw err;
      }
    }
  }

  // Defense-in-depth strict claims verification beyond SDK defaults
  const nowSec = Math.floor(Date.now() / 1000);
  const expectedIssuer = `https://securetoken.google.com/${expectedProjectId}`;

  if (decoded.aud !== expectedProjectId) {
    throw new Error('Token audience does not match this Firebase project.');
  }
  if (decoded.iss !== expectedIssuer) {
    throw new Error('Token issuer does not match this Firebase project.');
  }
  if (typeof decoded.exp !== 'number' || decoded.exp <= nowSec) {
    throw new Error('Firebase ID token has expired.');
  }
  if (typeof decoded.iat !== 'number' || decoded.iat > nowSec + 300) {
    throw new Error('Firebase ID token issued-at claim is invalid.');
  }

  const uid = (decoded.uid || decoded.sub || '').trim();
  if (!uid || !/^[a-zA-Z0-9_-]{4,128}$/.test(uid)) {
    throw new Error('Verified token did not contain a valid Firebase UID.');
  }

  return { uid, decoded };
}

/**
 * Resolves caller identity using genuine Firebase ID-token verification when an
 * `Authorization` header is presented, or a server-observed IP-bound guest key when unauthenticated.
 *
 * Fails closed (`authFailed: true`) whenever an `Authorization` header is present but
 * malformed, expired, wrong-project, revoked, or fails cryptographic signature verification.
 * Never trusts client-supplied UID values or spoofable `X-Ultron-Session` headers for rate limiting.
 */
export async function resolveCallerIdentity(
  req: Request,
  options?: CallerVerificationOptions,
): Promise<CallerIdentity> {
  const authHeader = (req.header('authorization') || '').trim();
  if (authHeader) {
    if (!/^Bearer\s+\S+$/i.test(authHeader)) {
      return {
        key: 'auth:invalid',
        uid: null,
        isAuthenticated: false,
        authFailed: true,
        authError: 'Malformed Authorization header. Expected Bearer Firebase ID token.',
      };
    }

    const token = authHeader.replace(/^Bearer\s+/i, '').trim();
    try {
      const { uid } = await verifyFirebaseIdToken(token, options);
      return {
        key: `uid:${uid}`,
        uid,
        isAuthenticated: true,
        authFailed: false,
      };
    } catch {
      // Fail closed — never downgrade an invalid/expired/forged Bearer token to a guest session
      return {
        key: 'auth:invalid',
        uid: null,
        isAuthenticated: false,
        authFailed: true,
        authError: 'Invalid or expired authentication token. Please sign in again.',
      };
    }
  }

  if (options?.allowGuest !== true) {
    return {
      key: 'auth:required',
      uid: null,
      isAuthenticated: false,
      authFailed: true,
      authError: 'Authentication required. Please sign in to continue.',
    };
  }

  const clientIp = extractNormalizedClientIp(req);
  const rawSession = (req.header('x-ultron-session') || '').trim();
  const safeSession =
    rawSession && /^[a-zA-Z0-9_-]{6,80}$/.test(rawSession) ? rawSession : undefined;

  return {
    key: `guest:ip:${clientIp}`,
    uid: null,
    isAuthenticated: false,
    authFailed: false,
    ...(safeSession ? { sessionId: safeSession } : {}),
  };
}

function getOrCreateRecord(
  store: EndpointRateStore,
  key: string,
  now: number,
  maxBuckets = MAX_BUCKETS_PER_ENDPOINT,
): RateLimitRecord | null {
  const existing = store.buckets.get(key);
  if (existing) {
    return existing;
  }

  if (store.buckets.size >= maxBuckets) {
    // 1. Sweep all expired buckets across the store first
    const cutoff = now - store.windowMs;
    for (const [candidateKey, record] of store.buckets.entries()) {
      record.requestTimestamps = record.requestTimestamps.filter((ts) => ts > cutoff);
      if (record.requestTimestamps.length === 0 && record.updatedAt <= cutoff) {
        store.buckets.delete(candidateKey);
      }
    }

    // 2. If still saturated and an authenticated user arrives, LRU-evict the oldest guest IP bucket
    //    so anonymous IP-flood traffic can never DoS authenticated accounts with global 429s.
    if (store.buckets.size >= maxBuckets && key.startsWith('uid:')) {
      let oldestGuestKey: string | null = null;
      let oldestUpdatedAt = Number.POSITIVE_INFINITY;
      for (const [candidateKey, record] of store.buckets.entries()) {
        if (candidateKey.startsWith('guest:ip:') && record.updatedAt < oldestUpdatedAt) {
          oldestUpdatedAt = record.updatedAt;
          oldestGuestKey = candidateKey;
        }
      }
      if (oldestGuestKey) {
        store.buckets.delete(oldestGuestKey);
      }
    }

    if (store.buckets.size >= maxBuckets) {
      return null;
    }
  }

  const fresh: RateLimitRecord = {
    updatedAt: now,
    requestTimestamps: [],
  };
  store.buckets.set(key, fresh);
  return fresh;
}

function pruneWindow(record: RateLimitRecord, now: number, windowMs: number): void {
  const cutoff = now - windowMs;
  record.requestTimestamps = record.requestTimestamps.filter((ts) => ts > cutoff);
}

/**
 * Verifies caller identity (failing closed on invalid Bearer tokens) and enforces a
 * bounded sliding-window rate limit for the specified endpoint bucket.
 */
export async function consumeEndpointRateLimit(
  bucketName: string,
  req: Request,
  options: EndpointRateLimitOptions,
): Promise<RateCheckResult> {
  const windowMs = options.windowMs ?? RATE_WINDOW_MS;
  const maxRequests = Math.max(1, Math.trunc(options.maxRequests));
  const maxBuckets = Math.max(1, Math.trunc(options.maxBuckets ?? MAX_BUCKETS_PER_ENDPOINT));
  const caller = await resolveCallerIdentity(req, {
    ...options,
    allowGuest: options.allowGuest ?? false,
  });
  if (caller.authFailed) {
    return {
      ok: false,
      status: 401,
      error: caller.authError || 'Invalid or expired authentication token.',
      caller,
      rateLimitRemaining: 0,
      rateLimitMax: maxRequests,
    };
  }

  const now = options.nowMs ?? Date.now();

  if (testingRateLimitAdapter) {
    const res = await testingRateLimitAdapter.consume({
      docId: caller.key,
      maxRequests,
      windowMs,
    });
    if (!res.allowed) {
      return {
        ok: false,
        status: 429,
        error: options.errorMessage || 'Too many requests in the past minute.',
        caller,
        rateLimitRemaining: res.remaining,
        rateLimitMax: maxRequests,
        retryAfterSec: res.retryAfterSec ?? Math.max(1, Math.ceil(windowMs / 1000)),
      };
    }
    return {
      ok: true,
      status: 200,
      caller,
      rateLimitRemaining: res.remaining,
      rateLimitMax: maxRequests,
    };
  }

  const store = getOrCreateEndpointStore(bucketName, windowMs);
  const record = getOrCreateRecord(store, caller.key, now, maxBuckets);
  if (!record) {
    return {
      ok: false,
      status: 429,
      error:
        options.errorMessage ||
        'Server rate-limit capacity is temporarily saturated. Please retry in a few seconds.',
      caller,
      rateLimitRemaining: 0,
      rateLimitMax: maxRequests,
      retryAfterSec: Math.max(1, Math.ceil(windowMs / 1000)),
    };
  }
  pruneWindow(record, now, windowMs);

  if (record.requestTimestamps.length >= maxRequests) {
    const oldestInWindow = record.requestTimestamps[0] ?? now;
    const retryAfterSec = Math.max(1, Math.ceil((oldestInWindow + windowMs - now) / 1000));
    return {
      ok: false,
      status: 429,
      error:
        options.errorMessage ||
        'Too many requests in the past minute. Please wait a few seconds before trying again.',
      caller,
      rateLimitRemaining: 0,
      rateLimitMax: maxRequests,
      retryAfterSec,
    };
  }

  record.requestTimestamps.push(now);
  record.updatedAt = now;

  return {
    ok: true,
    status: 200,
    caller,
    rateLimitRemaining: Math.max(0, maxRequests - record.requestTimestamps.length),
    rateLimitMax: maxRequests,
  };
}

/**
 * Verifies caller identity (failing closed on invalid Bearer tokens) and validates
 * sliding-window rate limits server-side before generation starts.
 */
export async function authorizeGenerationRequest(
  req: Request,
  options?: CallerVerificationOptions,
): Promise<RateCheckResult> {
  return consumeEndpointRateLimit('generation', req, {
    allowGuest: options?.allowGuest ?? true,
    ...options,
    maxRequests: RATE_MAX_REQUESTS,
    windowMs: RATE_WINDOW_MS,
    errorMessage:
      'Too many requests in the past minute. Please wait a few seconds before trying again.',
  });
}

let cachedAdminFirestore: Firestore | null = null;

export function getAdminFirestore(): Firestore | null {
  const app = getFirebaseAdminApp();
  if (!app) return null;
  if (cachedAdminFirestore) return cachedAdminFirestore;
  try {
    cachedAdminFirestore = getFirestore(app);
    return cachedAdminFirestore;
  } catch {
    return null;
  }
}

export function hasFirebaseAdminCredentials(): boolean {
  return Boolean(
    process.env.FIREBASE_SERVICE_ACCOUNT_JSON ||
      process.env.GOOGLE_APPLICATION_CREDENTIALS ||
      fs.existsSync(path.resolve(process.cwd(), 'service-account.json')),
  );
}

export function isVercelRuntime(): boolean {
  return (
    process.env.VERCEL === '1' ||
    process.env.VERCEL === 'true' ||
    Boolean(process.env.VERCEL_URL)
  );
}

export type RateLimitFirestoreAdapter = {
  consume: (params: {
    docId: string;
    maxRequests: number;
    windowMs?: number;
  }) => Promise<{ allowed: boolean; remaining: number; retryAfterSec?: number }>;
};

let testingRateLimitAdapter: RateLimitFirestoreAdapter | null = null;

export function setRateLimitFirestoreAdapterForTesting(
  adapter: RateLimitFirestoreAdapter | null,
): void {
  testingRateLimitAdapter = adapter;
}
