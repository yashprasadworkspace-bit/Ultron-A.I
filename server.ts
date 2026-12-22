import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ALLOWED_AUDIO_MIMES,
  ALLOWED_HUMAN_VOICES,
  ALLOWED_VOICE_STYLES,
  AudioValidationError,
  type ChatRequestPayload,
  type CouncilMemberId,
  distillTrainingRule,
  generateStudioImage,
  generateStudioVideo,
  generateStudyPack,
  getDefaultModelRegistry,
  getDefaultModelRouter,
  getDefaultOrchestrator,
  getProvidersHealthMap,
  getTaskPlan,
  type HumanVoiceName,
  type ImageAspectRatio,
  type ImageStylePreset,
  listThreadTaskPlans,
  MediaStudioError,
  type PersonalIntelligenceContext,
  type PolishPromptMode,
  polishUserPrompt,
  type PromptEnhancementLevel,
  type RawTaskStepInput,
  reflectAndEvolveMemory,
  runNormalMode,
  runStrongDebateMode,
  sanitizeFriendlyError,
  synthesizeHumanSpeech,
  type TaskStep,
  TaskValidationError,
  transcribeAudioBuffer,
  type VideoAspectRatio,
  type VideoMotionPreset,
  type VoiceStylePreset,
} from './server/aiEngine.ts';
import {
  AttachmentIngestionError,
  ephemeralAttachmentStore,
  ingestChatAttachments,
  ingestSingleAttachment,
  type RawAttachmentInput,
} from './server/attachmentIngestion.ts';
import type { AttachmentPayload } from './server/contextBudget.ts';
import {
  type CallerVerificationOptions,
  consumeEndpointRateLimit,
  getConfiguredFirebaseProjectId,
  hasFirebaseAdminCredentials,
  isVercelRuntime,
  type RateCheckResult,
  redactSensitiveSecrets,
} from './server/ledger.ts';
import {
  assertPersistentStorageAvailable,
  CloudStorageUnavailableError,
  getCloudStorageStatus,
} from './server/cloudStore.ts';
import {
  detectLocationIntent,
  executePlacesSearchWithFallback,
  executeRouteCalculationWithFallback,
  getActiveMapsProviderConfig,
  type MapPayload,
  resolveConversationalMapPayload,
} from './server/mapsService.ts';
import {
  MediaStorageUnavailableError,
  type ResolvedMediaAsset,
  resolveMediaAssetPath,
} from './server/mediaStore.ts';
import { isApprovedV1ChatModel } from './server/providers/modelRegistry.ts';
import type {
  ApprovedModelHealthReport,
  ModelVerificationProbeSummary,
} from './server/providers/types.ts';
import {
  hydrateTaskStoreForCallerFromCloud,
  persistTaskStoreForCallerToCloud,
  TaskPersistenceError,
} from './server/providers/taskStore.ts';
import {
  discoverApprovedSkills,
  getCallerSkillRegistryAsync,
  inspectSkillPackage,
  type SkillPermission,
  SkillValidationError,
} from './server/skillRegistry.ts';
import {
  buildWorkflowBlueprintFromTaskPlan,
  compileAndPlanAutomationWorkflow,
  computeTechnicalIndicatorsAndRisk,
  createMemoryPalaceExercise,
  createSpacedRepetitionCard,
  createVisualStudioBoard,
  evaluateMemoryPalaceRecall,
  extractApprovedBrandProfile,
  fetchGitHubRepoIntelligence,
  generateAndSaveDevelopmentProject,
  generateMarketingCampaignAssets,
  generateSkillLearningChallenge,
  getLearningStudioSnapshot,
  getPaperTradingAccount,
  getToolCommunityRanking,
  hydrateStudioStateForCallerFromCloud,
  listCreativeProjects,
  OPEN_SOURCE_TRADING_ENGINES,
  persistStudioStateForCallerToCloud,
  recordHabitCheckIn,
  resetPaperTradingAccount,
  reviewSpacedRepetitionCard,
  runHistoricalStrategyBacktest,
  searchAndRecommendAiTools,
  StudioValidationError,
  submitPaperTradingOrder,
  submitToolReview,
  submitToolTierVote,
  VERIFIED_HISTORICAL_DATASETS,
} from './server/studiosService.ts';
import {
  analyzeAuthorizedTechnicalMaterial,
  approveOrRejectContinuousImprovement,
  createIsolatedEngineeringWorkspaceFromAnalysis,
  EngineeringValidationError,
  generateProductIntelligenceComparison,
  getCallerQuotaUsage,
  getCapabilityHonestyMatrix,
  hydrateEngineeringCallerFromCloud,
  listContinuousImprovementProposals,
  listEngineeringAuditTrail,
  listIsolatedWorkspaces,
  listReverseEngineeringAnalyses,
  PERMITTED_SAMPLE_REPOSITORIES,
  persistEngineeringCallerToCloud,
  type ReverseEngineeringMaterialType,
  reviewIsolatedWorkspacePatch,
  rollbackContinuousImprovementProposal,
  runContinuousImprovementAudit,
  runDynamicCapabilitySelection,
  runEndToEndSampleRepositoryDemonstration,
} from './server/engineeringIntelligence.ts';
import {
  analyzeSkillInjectionRisk,
  safeFetchText,
  sanitizeMarkdownSkill,
  stripHtmlToCleanText,
  UrlFetchError,
} from './server/urlSafety.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT) || 3000;

const SSE_KEEPALIVE_INTERVAL_MS = 15_000;
const RATE_WINDOW_MS = 60_000;

export interface ApiRouteTimeouts {
  chatNormalMs: number;
  chatDebateMs: number;
  studyPackMs: number;
  transcribeMs: number;
  polishMs: number;
  trainMs: number;
  evolveMs: number;
  ttsMs: number;
  fetchSkillMs: number;
  fetchUrlMs: number;
  mediaImageMs: number;
  mediaVideoMs: number;
  healthVerifyMs: number;
  attachmentExtractMs: number;
}

const DEFAULT_ROUTE_TIMEOUTS: ApiRouteTimeouts = {
  chatNormalMs: 90_000,
  chatDebateMs: 180_000,
  studyPackMs: 45_000,
  transcribeMs: 30_000,
  polishMs: 20_000,
  trainMs: 25_000,
  evolveMs: 25_000,
  ttsMs: 25_000,
  fetchSkillMs: 15_000,
  fetchUrlMs: 15_000,
  mediaImageMs: 60_000,
  mediaVideoMs: 180_000,
  healthVerifyMs: 20_000,
  attachmentExtractMs: 20_000,
};

export interface ApiAppDeps {
  callerVerificationOptions?: CallerVerificationOptions;
  timeouts?: Partial<ApiRouteTimeouts>;
  runNormalMode: typeof runNormalMode;
  runStrongDebateMode: typeof runStrongDebateMode;
  transcribeAudioBuffer: typeof transcribeAudioBuffer;
  generateStudyPack: typeof generateStudyPack;
  polishUserPrompt: typeof polishUserPrompt;
  distillTrainingRule: typeof distillTrainingRule;
  reflectAndEvolveMemory: typeof reflectAndEvolveMemory;
  synthesizeHumanSpeech: typeof synthesizeHumanSpeech;
  generateStudioImage: typeof generateStudioImage;
  generateStudioVideo: typeof generateStudioVideo;
  safeFetchText: typeof safeFetchText;
  resolveMediaAssetPath: (
    rawAssetId: string,
  ) => ResolvedMediaAsset | null | Promise<ResolvedMediaAsset | null>;
  createReadStream: typeof fs.createReadStream;
  getApprovedModelsHealth?: () => ApprovedModelHealthReport[];
  verifyApprovedModels?: (options?: {
    force?: boolean;
    signal?: AbortSignal;
    timeoutMs?: number;
  }) => Promise<ModelVerificationProbeSummary>;
}

function attachSseKeepalive(
  res: express.Response,
  intervalMs = SSE_KEEPALIVE_INTERVAL_MS,
): () => void {
  let cleared = false;
  const timer = setInterval(() => {
    if (cleared || res.writableEnded || res.destroyed) {
      cleanup();
      return;
    }
    try {
      res.write(': keepalive\n\n');
    } catch {
      cleanup();
    }
  }, intervalMs);

  const cleanup = () => {
    if (cleared) return;
    cleared = true;
    clearInterval(timer);
  };

  res.on('close', cleanup);
  res.on('finish', cleanup);
  return cleanup;
}

interface RequestAbortGuard {
  signal: AbortSignal;
  timedOut: () => boolean;
  clientAborted: () => boolean;
  cleanup: () => void;
}

function createRequestAbortGuard(res: express.Response, timeoutMs: number): RequestAbortGuard {
  const controller = new AbortController();
  let didTimeout = false;
  let didClientAbort = false;
  let cleaned = false;

  const timer = setTimeout(() => {
    didTimeout = true;
    controller.abort();
  }, timeoutMs);
  timer.unref?.();

  const onClose = () => {
    if (!res.writableEnded && !didTimeout) {
      didClientAbort = true;
      controller.abort();
    }
    cleanup();
  };

  res.on('close', onClose);

  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    clearTimeout(timer);
    res.off('close', onClose);
  };

  return {
    signal: controller.signal,
    timedOut: () => didTimeout,
    clientAborted: () => didClientAbort,
    cleanup,
  };
}

function applyRateLimitHeaders(res: express.Response, check: RateCheckResult): void {
  res.setHeader('X-RateLimit-Limit', String(check.rateLimitMax));
  res.setHeader('X-RateLimit-Remaining', String(check.rateLimitRemaining));
  if (check.status === 429) {
    res.setHeader('Retry-After', String(check.retryAfterSec ?? 60));
  }
}

let hasValidatedStartupEnvironment = false;

function validateStartupEnvironment(): void {
  if (hasValidatedStartupEnvironment) return;
  hasValidatedStartupEnvironment = true;

  if (!getConfiguredFirebaseProjectId()) {
    console.error(
      JSON.stringify({
        severity: 'ERROR',
        event: 'required_environment_missing',
        variable: 'FIREBASE_PROJECT_ID',
        message: 'Firebase ID token verification is unavailable until a project ID is configured.',
      }),
    );
  }
  if (isVercelRuntime() && !hasFirebaseAdminCredentials()) {
    console.warn(
      JSON.stringify({
        severity: 'WARNING',
        event: 'optional_environment_missing',
        variable: 'FIREBASE_SERVICE_ACCOUNT_JSON',
        service: 'durable_firestore_storage',
        message:
          'Durable task and studio persistence is disabled. Configure a service account for this Firebase project to enable it.',
      }),
    );
  }
}

function normalizeApiError(body: unknown, status: number): Record<string, unknown> {
  const source =
    body && typeof body === 'object' && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : {};
  return {
    ...source,
    error:
      typeof source.error === 'string'
        ? source.error
        : `Request failed with HTTP ${status}.`,
    code: typeof source.code === 'string' ? source.code : `HTTP_${status}`,
    detail: typeof source.detail === 'string' ? source.detail : null,
  };
}

function getUnexpectedApiError(err: unknown, fallbackCode: string): {
  status: number;
  code: string;
  message: string;
} {
  const rawCode =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code || '')
      : '';
  const code = /^[a-zA-Z0-9/_-]{1,80}$/.test(rawCode) ? rawCode : fallbackCode;
  const normalizedCode = code.toLowerCase();
  const status =
    normalizedCode === 'deadline-exceeded' || normalizedCode.endsWith('/deadline-exceeded')
      ? 504
      : normalizedCode === 'unavailable' || normalizedCode.endsWith('/unavailable')
        ? 503
        : 500;
  console.error(
    JSON.stringify({
      severity: 'ERROR',
      event: 'api_route_failed',
      code,
      detail: redactSensitiveSecrets(
        err instanceof Error ? err.message : 'Unexpected route error.',
      ).slice(0, 500),
    }),
  );
  return {
    status,
    code,
    message: sanitizeFriendlyError(err),
  };
}

export function createApiApp(customDeps: Partial<ApiAppDeps> = {}): express.Express {
  validateStartupEnvironment();
  const deps: ApiAppDeps = {
    runNormalMode,
    runStrongDebateMode,
    transcribeAudioBuffer,
    generateStudyPack,
    polishUserPrompt,
    distillTrainingRule,
    reflectAndEvolveMemory,
    synthesizeHumanSpeech,
    generateStudioImage,
    generateStudioVideo,
    safeFetchText,
    resolveMediaAssetPath,
    createReadStream: fs.createReadStream,
    ...customDeps,
  };
  const vercelRuntime = isVercelRuntime();
  const rawTimeouts: ApiRouteTimeouts = {
    ...DEFAULT_ROUTE_TIMEOUTS,
    ...(customDeps.timeouts || {}),
  };
  const clampVercelTimeout = (ms: number) =>
    vercelRuntime && !customDeps.timeouts ? Math.min(ms, 55_000) : ms;
  const timeouts: ApiRouteTimeouts =
    vercelRuntime && !customDeps.timeouts
      ? {
          chatNormalMs: clampVercelTimeout(rawTimeouts.chatNormalMs),
          chatDebateMs: clampVercelTimeout(rawTimeouts.chatDebateMs),
          studyPackMs: clampVercelTimeout(rawTimeouts.studyPackMs),
          transcribeMs: clampVercelTimeout(rawTimeouts.transcribeMs),
          polishMs: clampVercelTimeout(rawTimeouts.polishMs),
          trainMs: clampVercelTimeout(rawTimeouts.trainMs),
          evolveMs: clampVercelTimeout(rawTimeouts.evolveMs),
          ttsMs: clampVercelTimeout(rawTimeouts.ttsMs),
          fetchSkillMs: clampVercelTimeout(rawTimeouts.fetchSkillMs),
          fetchUrlMs: clampVercelTimeout(rawTimeouts.fetchUrlMs),
          mediaImageMs: clampVercelTimeout(rawTimeouts.mediaImageMs),
          mediaVideoMs: clampVercelTimeout(rawTimeouts.mediaVideoMs),
          healthVerifyMs: clampVercelTimeout(rawTimeouts.healthVerifyMs),
          attachmentExtractMs: clampVercelTimeout(rawTimeouts.attachmentExtractMs),
        }
      : rawTimeouts;

  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    const sendJson = res.json.bind(res);
    res.json = ((body?: unknown) =>
      sendJson(res.statusCode >= 400 ? normalizeApiError(body, res.statusCode) : body)) as express.Response['json'];
    next();
  });

  const allowedOrigins = new Set([
    'https://ultron-a-i.vercel.app',
    'https://ultron-ai-three.vercel.app',
    'http://localhost:5173',
    'http://localhost:3000',
    ...(process.env.ALLOWED_ORIGINS ? process.env.ALLOWED_ORIGINS.split(',').map(s => s.trim()).filter(Boolean) : [])
  ]);
  if (process.env.APP_URL) {
    try {
      allowedOrigins.add(new URL(process.env.APP_URL).origin);
    } catch {
      console.warn(
        JSON.stringify({
          severity: 'WARNING',
          event: 'invalid_optional_environment',
          variable: 'APP_URL',
          message: 'APP_URL must be a valid absolute URL; it was not added to the CORS allowlist.',
        }),
      );
    }
  }

  app.use((req, res, next) => {
    const origin = req.headers.origin;
    const isNonProd = process.env.NODE_ENV !== 'production' && process.env.VERCEL !== '1';
    const isLocalDevRegex = /^http:\/\/(localhost|127\.0\.0\.1):\d+$/;
    if (origin && (allowedOrigins.has(origin) || (isNonProd && isLocalDevRegex.test(origin)))) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Content-Type, Authorization, X-Requested-With, X-Ultron-Session',
      );
    }
    if (req.method === 'OPTIONS') {
      res.sendStatus(204);
      return;
    }
    next();
  });

  // Strict security response headers
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), geolocation=(), microphone=(self)');
    res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self' 'unsafe-inline' https://apis.google.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob: https:; connect-src 'self' https://*.googleapis.com https://*.firebaseio.com https://*.firebase.com https://*.firebaseapp.com https://identitytoolkit.googleapis.com https://securetoken.googleapis.com https://firestore.googleapis.com https://apis.google.com https://api.groq.com https://openrouter.ai; frame-src 'self' https://*.firebaseapp.com https://accounts.google.com; frame-ancestors 'self' https://aistudio.google.com;"
    );
    next();
  });

  // Per-route JSON body size limits (respecting Vercel 4.5 MB serverless ceiling when deployed on Vercel)
  const jsonSmall = express.json({ limit: '128kb' });
  const jsonChat = express.json({ limit: '1mb' });
  const jsonAudio = express.json({ limit: vercelRuntime ? '4mb' : '7mb' });
  const jsonAttachment = express.json({ limit: vercelRuntime ? '4mb' : '8mb' });

  // Express 4 async route wrapper so pre-try awaits (e.g. enforceEndpointGate) and unhandled promise rejections reach central error middleware
  const asyncHandler = (
    fn: (req: express.Request, res: express.Response, next: express.NextFunction) => Promise<unknown>,
  ): express.RequestHandler => {
    return (req, res, next) => {
      Promise.resolve(fn(req, res, next)).catch(next);
    };
  };

  async function enforceEndpointGate(
    req: express.Request,
    res: express.Response,
    bucketName: string,
    maxRequests: number,
    errorMessage: string,
    options?: { allowGuest?: boolean },
  ): Promise<RateCheckResult | null> {
    const check = await consumeEndpointRateLimit(bucketName, req, {
      ...deps.callerVerificationOptions,
      allowGuest: options?.allowGuest ?? false,
      maxRequests,
      windowMs: RATE_WINDOW_MS,
      errorMessage,
    });
    if (check.status !== 401) {
      applyRateLimitHeaders(res, check);
    }
    if (!check.ok) {
      res.status(check.status).json({ error: check.error });
      return null;
    }
    return check;
  }

  app.get('/api/health', (_req, res) => {
    const isProd = process.env.NODE_ENV === 'production' || process.env.VERCEL === '1';
    const cloudStorage = getCloudStorageStatus();
    if (isProd) {
      res.json({
        ok: true,
        status: cloudStorage.persistentAvailable ? 'healthy' : 'degraded',
        services: {
          firestorePersistence: cloudStorage.persistentAvailable,
        },
        timestamp: new Date().toISOString(),
      });
      return;
    }

    const router = getDefaultModelRouter();
    const registry = getDefaultModelRegistry();
    const providers = getProvidersHealthMap();
    const providerSnapshots = router.getHealthSnapshots();
    const approvedModels = deps.getApprovedModelsHealth
      ? deps.getApprovedModelsHealth()
      : router.getApprovedModelsHealth();
    const models = registry.listModels().map((m) => ({
      modelId: m.modelId,
      displayName: m.displayName,
      providerId: m.providerId,
      modelOrigin: m.modelOrigin,
      isDynamicRoute: m.isDynamicRoute,
      executionMode: m.executionMode,
      enabled: m.enabled,
      v1Approved: isApprovedV1ChatModel(m.providerId, m.modelId),
      configured: providers[m.providerId],
      tested: m.tested,
      reachable: providers[m.providerId] ? m.reachable : false,
      verified: m.verificationStatus === 'verified' && Boolean(m.lastVerifiedAt),
      speedClass: m.speedClass,
      qualityClass: m.qualityClass,
      supportedTasks: m.supportedTasks,
      supportedOperations: m.supportedOperations,
      contextWindow: m.contextWindow,
      maxOutputTokens: m.maxOutputTokens,
      effectiveCapabilities: m.effectiveCapabilities,
      verificationStatus: m.verificationStatus,
      verifiedCapabilities: m.verifiedCapabilities,
      lastVerifiedAt: m.lastVerifiedAt,
      lastProbeAt: m.lastProbeAt,
      lastProbeLatencyMs: m.lastProbeLatencyMs,
      lastErrorCode: m.lastErrorCode,
    }));
    const telemetryStats = router.getAllModelPerformanceStats();

    res.json({
      ok: true,
      status: 'healthy',
      timestamp: new Date().toISOString(),
      adminCredentialsConfigured: hasFirebaseAdminCredentials(),
      storageMode: cloudStorage.mode,
      v1Scope: {
        enforced: router.getAllowedChatModelKeys() !== null,
        approvedModelCount: approvedModels.length,
        approvedModels,
      },
      providers,
      providerSnapshots,
      models,
      telemetryStats,
    });
  });

  // Bounded live verification probe across the four approved V1 models (secret-free, cached 60s unless force=true)
  app.post('/api/health/verify', jsonSmall, asyncHandler(async (req, res) => {
    const gate = await enforceEndpointGate(
      req,
      res,
      'health_verify',
      4,
      'Too many model verification probes in the past minute. Please wait before retrying.',
    );
    if (!gate) return;

    const force = req.body?.force === true;
    const guard = createRequestAbortGuard(res, timeouts.healthVerifyMs);
    try {
      const verifyFn =
        deps.verifyApprovedModels ??
        ((opts) => getDefaultModelRouter().verifyApprovedModels(opts));
      const summary = await verifyFn({
        force,
        signal: guard.signal,
      });
      if (!guard.clientAborted() && !res.headersSent) {
        res.json({
          ok: true,
          ...summary,
        });
      }
    } catch (err) {
      if (guard.clientAborted() || res.headersSent) return;
      if (guard.timedOut()) {
        res.status(504).json({ error: 'Model verification probe timed out. Please try again.' });
        return;
      }
      res.status(503).json({ error: sanitizeFriendlyError(err) });
    } finally {
      guard.cleanup();
    }
  }));

  // Exam & Concept Study Pack Generator
  app.post('/api/study-pack', jsonSmall, asyncHandler(async (req, res) => {
    const gate = await enforceEndpointGate(
      req,
      res,
      'generation',
      30,
      'Too many requests in the past minute. Please wait a few seconds before trying again.',
    );
    if (!gate) return;

    const topic = typeof req.body?.topic === 'string' ? req.body.topic.trim() : '';
    const level = typeof req.body?.level === 'string' ? req.body.level.trim() : 'University';
    const sourceContext =
      typeof req.body?.sourceContext === 'string' ? req.body.sourceContext.slice(0, 4000) : undefined;

    if (topic.length < 2 || topic.length > 500) {
      res.status(400).json({ error: 'Study topic must be between 2 and 500 characters.' });
      return;
    }

    const guard = createRequestAbortGuard(res, timeouts.studyPackMs);
    try {
      const pack = await deps.generateStudyPack({
        topic,
        level,
        sourceContext,
        signal: guard.signal,
      });
      if (!guard.clientAborted() && !res.headersSent) {
        res.json(pack);
      }
    } catch (err) {
      if (guard.clientAborted() || res.headersSent) return;
      if (guard.timedOut()) {
        res.status(504).json({ error: 'Study pack generation timed out. Please try again.' });
        return;
      }
      res.status(503).json({ error: sanitizeFriendlyError(err) });
    } finally {
      guard.cleanup();
    }
  }));

  // Streaming Chat & 4-AI Strong Debate Endpoint (SSE)
  app.post('/api/chat', jsonChat, asyncHandler(async (req, res) => {
    const body = (req.body || {}) as Partial<ChatRequestPayload>;
    const hasAuthHeader = Boolean(req.header('authorization')?.trim());
    const isDebateRequested = body.mode === 'debate';
    const gate =
      isDebateRequested || hasAuthHeader
        ? await enforceEndpointGate(
            req,
            res,
            'generation',
            30,
            'Too many requests in the past minute. Please wait a few seconds before trying again.',
            { allowGuest: false },
          )
        : await enforceEndpointGate(
            req,
            res,
            'guest_chat',
            6,
            'Guest chat rate limit reached (6 requests/minute). Sign in with Google for higher limits.',
            { allowGuest: true },
          );
    if (!gate) return;

    const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';

    if (!prompt || prompt.length > 50_000) {
      res.status(400).json({ error: 'Prompt must be between 1 and 50,000 characters.' });
      return;
    }

    const mode: 'normal' | 'fast' | 'debate' =
      body.mode === 'debate' ? 'debate' : body.mode === 'fast' ? 'fast' : 'normal';
    const history = Array.isArray(body.history)
      ? body.history
          .filter(
            (h): h is { sender: 'user' | 'assistant'; content: string } =>
              (h?.sender === 'user' || h?.sender === 'assistant') &&
              typeof h?.content === 'string',
          )
          .slice(-12)
      : [];

    const skills = Array.isArray(body.skills)
      ? body.skills
          .filter(
            (s): s is { name: string; content: string } =>
              typeof s?.name === 'string' && typeof s?.content === 'string',
          )
          .slice(0, 6)
      : [];

    let attachments: AttachmentPayload[] = [];
    if (Array.isArray(body.attachments) && body.attachments.length > 0) {
      // Strictly pick only allowed raw client fields (never trust client-provided validatedImage/format)
      const rawAttachments: RawAttachmentInput[] = body.attachments.map((raw) => {
        const rec = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
        return {
          name: rec.name,
          content: rec.content,
          data: rec.data,
          type: rec.type,
          mimeType: rec.mimeType,
          encoding: rec.encoding,
          isImage: rec.isImage,
          attachmentId: rec.attachmentId,
        };
      });
      try {
        await ephemeralAttachmentStore.hydrateReferencesForCaller(
          rawAttachments,
          gate.caller.key,
        );
        const ingested = ingestChatAttachments(rawAttachments, {
          callerKey: gate.caller.key,
        });
        attachments = ingested.attachments;
      } catch (err) {
        if (err instanceof CloudStorageUnavailableError) {
          res.status(err.httpStatus).json({ error: err.message, code: err.code });
          return;
        }
        if (err instanceof AttachmentIngestionError) {
          res.status(err.httpStatus).json({
            error: err.message,
            code: err.code,
            ...(err.attachmentName ? { attachmentName: err.attachmentName } : {}),
          });
          return;
        }
        res.status(400).json({ error: sanitizeFriendlyError(err) });
        return;
      }
    }

    const rawPi = body.personalIntelligence;
    const personalIntelligence: PersonalIntelligenceContext | undefined =
      rawPi && typeof rawPi === 'object'
        ? {
            interests: typeof rawPi.interests === 'string' ? rawPi.interests.slice(0, 1000) : '',
            learningStyle: typeof rawPi.learningStyle === 'string' ? rawPi.learningStyle.slice(0, 200) : '',
            preferredTone: typeof rawPi.preferredTone === 'string' ? rawPi.preferredTone.slice(0, 200) : '',
            customInstructions:
              typeof rawPi.customInstructions === 'string' ? rawPi.customInstructions.slice(0, 4000) : '',
            memories: Array.isArray(rawPi.memories)
              ? rawPi.memories.filter((m): m is string => typeof m === 'string').slice(0, 40)
              : [],
          }
        : undefined;

    let rawTaskSteps: RawTaskStepInput[] | undefined;
    if (body.rawTaskSteps !== undefined) {
      if (!Array.isArray(body.rawTaskSteps)) {
        res.status(400).json({
          error: 'rawTaskSteps must be an array of task step objects when provided.',
          code: 'INVALID_STEPS',
        });
        return;
      }
      if (body.rawTaskSteps.length === 0) {
        res.status(400).json({
          error: 'Task plan must contain at least 1 step.',
          code: 'EMPTY_STEPS',
        });
        return;
      }
      if (body.rawTaskSteps.length > 12) {
        res.status(400).json({
          error: `Task plan cannot exceed 12 steps (received ${body.rawTaskSteps.length}).`,
          code: 'MAX_STEPS_EXCEEDED',
        });
        return;
      }
      for (let idx = 0; idx < body.rawTaskSteps.length; idx++) {
        const s = body.rawTaskSteps[idx];
        if (!s || typeof s !== 'object' || Array.isArray(s)) {
          res.status(400).json({
            error: `Step at index ${idx} must be a non-null plain object.`,
            code: 'INVALID_STEP',
          });
          return;
        }
        const rec = s as unknown as Record<string, unknown>;
        if (typeof rec.title !== 'string' || !rec.title.trim() || rec.title.trim().length > 200) {
          res.status(400).json({
            error: `Step at index ${idx} must include a non-empty string title up to 200 characters.`,
            code: 'INVALID_STEP_TITLE',
          });
          return;
        }
        if (
          rec.description !== undefined &&
          (typeof rec.description !== 'string' || rec.description.trim().length > 2000)
        ) {
          res.status(400).json({
            error: `Step at index ${idx} description must be a string up to 2000 characters.`,
            code: 'INVALID_STEP_DESCRIPTION',
          });
          return;
        }
        if (
          rec.actionType !== undefined &&
          (typeof rec.actionType !== 'string' || rec.actionType.trim().length > 100)
        ) {
          res.status(400).json({
            error: `Step at index ${idx} actionType must be a string up to 100 characters.`,
            code: 'INVALID_ACTION_TYPE',
          });
          return;
        }
      }
      rawTaskSteps = body.rawTaskSteps as RawTaskStepInput[];
    }

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();
    const stopKeepalive = attachSseKeepalive(res);

    const guard = createRequestAbortGuard(
      res,
      mode === 'debate' ? timeouts.chatDebateMs : timeouts.chatNormalMs,
    );

    let sseWriteFailed = false;
    let userLocation:
      | {
          latitude: number;
          longitude: number;
          label?: string;
          accuracyMeters?: number;
        }
      | undefined;
    if (body.userLocation && typeof body.userLocation === 'object' && !Array.isArray(body.userLocation)) {
      const rawLoc = body.userLocation as Record<string, unknown>;
      const lat = typeof rawLoc.latitude === 'number' ? rawLoc.latitude : Number(rawLoc.latitude);
      const lng = typeof rawLoc.longitude === 'number' ? rawLoc.longitude : Number(rawLoc.longitude);
      if (Number.isFinite(lat) && Number.isFinite(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180) {
        userLocation = {
          latitude: lat,
          longitude: lng,
          ...(typeof rawLoc.label === 'string' && rawLoc.label.trim()
            ? { label: rawLoc.label.trim().slice(0, 140) }
            : {}),
          ...(typeof rawLoc.accuracyMeters === 'number' && Number.isFinite(rawLoc.accuracyMeters)
            ? { accuracyMeters: Math.max(0, rawLoc.accuracyMeters) }
            : {}),
        };
      }
    }

    let resolvedMapPayload: MapPayload | null = null;
    const writer = {
      send: (event: string, data: unknown) => {
        if (sseWriteFailed || res.writableEnded || res.destroyed || guard.signal.aborted) {
          return;
        }
        try {
          if (
            resolvedMapPayload &&
            (event === 'trace' || event === 'done') &&
            data &&
            typeof data === 'object' &&
            !Array.isArray(data)
          ) {
            res.write(
              `event: ${event}\ndata: ${JSON.stringify({
                ...(data as Record<string, unknown>),
                mapPayload: resolvedMapPayload,
              })}\n\n`,
            );
            return;
          }
          res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        } catch {
          sseWriteFailed = true;
        }
      },
      isClosed: () =>
        sseWriteFailed || res.writableEnded || res.destroyed || guard.signal.aborted,
    };

    const V1_CHAT_MODEL_IDS = new Set([
      'gemini-4-hydrogen',
      'gemini-3.1-flash-lite',
      'openai/gpt-oss-120b',
      'openai/gpt-oss-20b',
    ]);
    const rawPreferredModel =
      typeof body.preferredModel === 'string' ? body.preferredModel.trim() : '';
    const preferredModel = V1_CHAT_MODEL_IDS.has(rawPreferredModel)
      ? rawPreferredModel
      : undefined;

    const payload: ChatRequestPayload = {
      prompt,
      history,
      mode,
      roleName: typeof body.roleName === 'string' ? body.roleName.slice(0, 100) : undefined,
      roleRules: typeof body.roleRules === 'string' ? body.roleRules.slice(0, 8000) : undefined,
      skills,
      attachments,
      personalIntelligence,
      useWebSearch: typeof body.useWebSearch === 'boolean' ? body.useWebSearch : undefined,
      preferredModel,
      threadId: typeof body.threadId === 'string' && body.threadId.trim() ? body.threadId.trim().slice(0, 128) : undefined,
      callerKey: gate.caller.key,
      enableTaskPlanning: body.enableTaskPlanning === true,
      rawTaskSteps,
      taskId: typeof body.taskId === 'string' && body.taskId.trim() ? body.taskId.trim().slice(0, 128) : undefined,
      userLocation,
    };

    try {
      // Conversational Location & Maps Intelligence: resolve structured places/route before streaming text
      if (detectLocationIntent(prompt).isLocationQuery) {
        try {
          const geoCoords = userLocation
            ? { lat: userLocation.latitude, lng: userLocation.longitude }
            : undefined;
          resolvedMapPayload = await resolveConversationalMapPayload(
            prompt,
            geoCoords,
            guard.signal,
          );
          if (resolvedMapPayload && !writer.isClosed()) {
            writer.send('map_payload', { mapPayload: resolvedMapPayload });
          }
        } catch (error) {
          console.warn(
            JSON.stringify({
              severity: 'WARNING',
              event: 'optional_map_enrichment_failed',
              detail: redactSensitiveSecrets(
                error instanceof Error ? error.message : 'Map enrichment failed.',
              ).slice(0, 300),
            }),
          );
        }
      }

      if ((payload.enableTaskPlanning || payload.taskId) && gate.caller.isAuthenticated) {
        try {
          await hydrateTaskStoreForCallerFromCloud(gate.caller.key);
        } catch (err) {
          const code =
            err instanceof CloudStorageUnavailableError || err instanceof TaskPersistenceError
              ? err.code
              : 'TASK_STORAGE_READ_FAILED';
          const message =
            err instanceof Error
              ? sanitizeFriendlyError(err)
              : 'Task storage could not be read. Please retry.';
          console.error(
            JSON.stringify({
              severity: 'ERROR',
              event: 'chat_task_hydration_failed',
              code,
              detail: redactSensitiveSecrets(
                err instanceof Error ? err.message : 'Task storage read failed.',
              ).slice(0, 300),
            }),
          );
          writer.send('error', { message, code });
          return;
        }
      }

      if (mode === 'debate') {
        const debatePayload = vercelRuntime
          ? ({ ...payload, softDeadlineMs: 50_000 } as ChatRequestPayload)
          : payload;
        await deps.runStrongDebateMode(debatePayload, writer, undefined, guard.signal);
      } else {
        await deps.runNormalMode(payload, writer, undefined, guard.signal);
      }

      if ((payload.enableTaskPlanning || payload.taskId) && gate.caller.isAuthenticated) {
        try {
          await persistTaskStoreForCallerToCloud(gate.caller.key);
        } catch (err) {
          const code =
            err instanceof CloudStorageUnavailableError || err instanceof TaskPersistenceError
              ? err.code
              : 'TASK_STORAGE_WRITE_FAILED';
          console.error(
            JSON.stringify({
              severity: 'ERROR',
              event: 'chat_task_persistence_failed',
              code,
              detail: redactSensitiveSecrets(
                err instanceof Error ? err.message : 'Task storage write failed.',
              ).slice(0, 300),
            }),
          );
          writer.send('error', {
            message:
              'The response completed, but its task plan could not be saved. Check task storage configuration and retry.',
            code,
          });
        }
      }
    } catch (err) {
      if (!sseWriteFailed && !guard.clientAborted() && !res.writableEnded && !res.destroyed) {
        const message = guard.timedOut()
          ? 'The AI response timed out. Click Retry for a fresh attempt.'
          : sanitizeFriendlyError(err);
        try {
          res.write(`event: error\ndata: ${JSON.stringify({ message, retryable: true })}\n\n`);
        } catch {
          sseWriteFailed = true;
        }
      }
    } finally {
      guard.cleanup();
      stopKeepalive();
      if (!res.writableEnded && !res.destroyed) {
        try {
          res.end();
        } catch {
          // Ignore broken pipe / reset socket during SSE teardown
        }
      }
    }
  }));

  // Dedicated Image & Document Validation / Extraction Endpoint (PNG/JPEG/WebP/GIF, PDF, DOCX, text/code)
  // Supports large binary uploads up to 4MB/image and 5MB/PDF or DOCX, returning a caller-scoped attachmentId
  // that can be referenced safely from /api/chat without exceeding /api/chat's strict 1MB JSON limit.
  app.post('/api/attachments/extract', jsonAttachment, asyncHandler(async (req, res) => {
    const gate = await enforceEndpointGate(
      req,
      res,
      'attachment_extract',
      20,
      'Attachment processing rate limit reached. Please wait a moment before uploading again.',
    );
    if (!gate) return;

    const guard = createRequestAbortGuard(res, timeouts.attachmentExtractMs);
    try {
      const body = (req.body || {}) as Record<string, unknown>;
      const rawInput: RawAttachmentInput = {
        name: body.name,
        content: body.content,
        data: body.data,
        type: body.type === 'url' ? 'url' : 'file',
        mimeType: body.mimeType,
        encoding: body.encoding,
        isImage: body.isImage,
      };

      const { normalized, summary } = ingestSingleAttachment(rawInput, {
        callerKey: gate.caller.key,
        allowPlaceholderImages: false,
      });

      if (guard.clientAborted() || res.headersSent) return;

      const storedBytes =
        normalized.validatedImage?.byteSize ??
        normalized.originalBytes ??
        Buffer.byteLength(normalized.content, 'utf8');
      const attachmentId = await ephemeralAttachmentStore.putAsync(
        gate.caller.key,
        normalized,
        storedBytes,
      );

      res.json({
        ok: true,
        attachmentId,
        name: normalized.name,
        kind: summary.kind,
        mimeType: normalized.mimeType,
        byteSize: summary.byteSize ?? storedBytes,
        ...(normalized.validatedImage
          ? {
              width: normalized.validatedImage.width,
              height: normalized.validatedImage.height,
              sha256Prefix: normalized.validatedImage.sha256Prefix,
              imageBytesDelivered: true,
            }
          : {
              extractedText: normalized.content,
              extractedChars: normalized.content.length,
              ...(typeof normalized.pageCount === 'number'
                ? { pageCount: normalized.pageCount }
                : {}),
              ...(typeof normalized.sectionCount === 'number'
                ? { sectionCount: normalized.sectionCount }
                : {}),
            }),
        warnings: summary.warnings ?? [],
      });
    } catch (err) {
      if (guard.clientAborted() || res.headersSent) return;
      if (guard.timedOut()) {
        res.status(504).json({ error: 'Attachment processing timed out. Please try a smaller file.' });
        return;
      }
      if (err instanceof CloudStorageUnavailableError) {
        res.status(err.httpStatus).json({ error: err.message, code: err.code });
        return;
      }
      if (err instanceof AttachmentIngestionError) {
        res.status(err.httpStatus).json({
          error: err.message,
          code: err.code,
          ...(err.attachmentName ? { attachmentName: err.attachmentName } : {}),
        });
        return;
      }
      res.status(400).json({ error: sanitizeFriendlyError(err) });
    } finally {
      guard.cleanup();
    }
  }));

  // Audio Transcription Backup Endpoint (MediaRecorder -> Gemini) — Rate-Limited & Timeout-Bounded
  app.post('/api/transcribe', jsonAudio, asyncHandler(async (req, res) => {
    const gate = await enforceEndpointGate(
      req,
      res,
      'transcribe',
      15,
      'Audio transcription rate limit reached. Please wait a moment before recording again.',
    );
    if (!gate) return;

    const audioBase64 = typeof req.body?.audioBase64 === 'string' ? req.body.audioBase64.trim() : '';
    const rawMime = typeof req.body?.mimeType === 'string' ? req.body.mimeType.trim().toLowerCase() : 'audio/webm';
    const baseMime = rawMime.split(';')[0] || 'audio/webm';

    if (!audioBase64 || audioBase64.length > 6_800_000) {
      res.status(400).json({ error: 'Audio recording is empty or too large (max ~5MB).' });
      return;
    }
    if (!ALLOWED_AUDIO_MIMES.has(rawMime) && !ALLOWED_AUDIO_MIMES.has(baseMime)) {
      res.status(400).json({ error: 'Unsupported audio recording format.', code: 'unsupported_mime' });
      return;
    }

    const guard = createRequestAbortGuard(res, timeouts.transcribeMs);
    try {
      const result = await deps.transcribeAudioBuffer(audioBase64, baseMime, guard.signal);
      if (!guard.clientAborted() && !res.headersSent) {
        res.json({
          transcript: typeof result?.transcript === 'string' ? result.transcript : '',
          modelUsed: typeof result?.modelUsed === 'string' ? result.modelUsed : 'unknown',
        });
      }
    } catch (err) {
      if (guard.clientAborted() || res.headersSent) return;
      if (err instanceof AudioValidationError) {
        res.status(err.httpStatus).json({ error: err.message, code: err.code });
        return;
      }
      if (guard.timedOut()) {
        res.status(504).json({ error: 'Audio transcription timed out. Please try again.' });
        return;
      }
      res.status(503).json({ error: sanitizeFriendlyError(err) });
    } finally {
      guard.cleanup();
    }
  }));

  // Fast Smart Prompt Editor, Auto-Fix, Multi-Level Enhancer & Strong Debate Prompt Emphasizer Endpoint
  app.post('/api/polish-prompt', jsonSmall, asyncHandler(async (req, res) => {
    const gate = await enforceEndpointGate(
      req,
      res,
      'polish',
      45,
      'Prompt polish rate limit reached. Please wait a moment.',
    );
    if (!gate) return;

    const rawPrompt = typeof req.body?.prompt === 'string' ? req.body.prompt.trim() : '';
    const rawLevel = typeof req.body?.level === 'string' ? req.body.level.trim() : '';
    const level: PromptEnhancementLevel | undefined =
      rawLevel === 'light' ||
      rawLevel === 'detailed' ||
      rawLevel === 'professional' ||
      rawLevel === 'technical'
        ? rawLevel
        : undefined;

    const rawMode = typeof req.body?.mode === 'string' ? req.body.mode.trim() : '';
    const mode: PolishPromptMode =
      level
        ? level
        : rawMode === 'autofix'
          ? 'autofix'
          : rawMode === 'emphasize'
            ? 'emphasize'
            : rawMode === 'light' ||
                rawMode === 'detailed' ||
                rawMode === 'professional' ||
                rawMode === 'technical'
              ? rawMode
              : 'polish';

    const contextSummary =
      typeof req.body?.contextSummary === 'string'
        ? req.body.contextSummary.trim().slice(0, 500)
        : undefined;

    if (!rawPrompt || rawPrompt.length > 8000) {
      res.status(400).json({ error: 'Prompt must be between 1 and 8,000 characters.' });
      return;
    }

    const guard = createRequestAbortGuard(res, timeouts.polishMs);
    try {
      const result = await deps.polishUserPrompt({
        prompt: rawPrompt,
        mode,
        level,
        contextSummary,
        signal: guard.signal,
      });
      if (!guard.clientAborted() && !res.headersSent) {
        res.json(result);
      }
    } catch (err) {
      if (guard.clientAborted() || res.headersSent) return;
      if (guard.timedOut()) {
        res.status(504).json({ error: 'Prompt polish timed out. Please try again.' });
        return;
      }
      res.status(503).json({ error: sanitizeFriendlyError(err) });
    } finally {
      guard.cleanup();
    }
  }));

  // Interactive Response Style Trainer Endpoint (distills user coaching or ideal examples into permanent rules)
  app.post('/api/train-style', jsonSmall, asyncHandler(async (req, res) => {
    const gate = await enforceEndpointGate(
      req,
      res,
      'train',
      30,
      'Training rate limit reached. Please wait a moment.',
    );
    if (!gate) return;

    const feedback = typeof req.body?.feedback === 'string' ? req.body.feedback.trim() : '';
    const idealExample =
      typeof req.body?.idealExample === 'string' ? req.body.idealExample.trim() : '';
    const sampleResponse =
      typeof req.body?.sampleResponse === 'string' ? req.body.sampleResponse.trim() : '';
    const userPrompt =
      typeof req.body?.userPrompt === 'string' ? req.body.userPrompt.trim() : '';

    if (!feedback && !idealExample) {
      res.status(400).json({ error: 'Provide coaching feedback or an example response to train Ultron.' });
      return;
    }
    if (feedback.length > 1500 || idealExample.length > 2500) {
      res.status(400).json({ error: 'Training input is too long.' });
      return;
    }

    const guard = createRequestAbortGuard(res, timeouts.trainMs);
    try {
      const result = await deps.distillTrainingRule({
        feedback,
        idealExample,
        sampleResponse,
        userPrompt,
        signal: guard.signal,
      });
      if (!guard.clientAborted() && !res.headersSent) {
        res.json(result);
      }
    } catch (err) {
      if (guard.clientAborted() || res.headersSent) return;
      if (guard.timedOut()) {
        res.status(504).json({ error: 'Style training timed out. Please try again.' });
        return;
      }
      res.status(503).json({ error: sanitizeFriendlyError(err) });
    } finally {
      guard.cleanup();
    }
  }));

  // Per-caller concurrency lock preventing overlapping background memory reflections from racing
  const evolveMemoryLocks = new Map<string, Promise<unknown>>();

  // Non-blocking Autonomous Self-Learning & Memory Consolidation Endpoint (auth + rate limit enforced BEFORE early return)
  app.post('/api/evolve-memory', jsonSmall, asyncHandler(async (req, res) => {
    const gate = await enforceEndpointGate(
      req,
      res,
      'evolve',
      20,
      'Memory evolution rate limit reached briefly.',
    );
    if (!gate) return;

    const recentTurns = Array.isArray(req.body?.recentTurns)
      ? req.body.recentTurns
          .filter(
            (t: unknown): t is { sender: 'user' | 'assistant'; content: string } =>
              Boolean(t) &&
              typeof t === 'object' &&
              ((t as { sender?: unknown }).sender === 'user' ||
                (t as { sender?: unknown }).sender === 'assistant') &&
              typeof (t as { content?: unknown }).content === 'string',
          )
          .slice(-10)
          .map((t: { sender: 'user' | 'assistant'; content: string }) => ({
            sender: t.sender,
            content: t.content.slice(0, 1600),
          }))
      : [];

    const existingMemories = Array.isArray(req.body?.existingMemories)
      ? req.body.existingMemories
          .filter((m: unknown): m is string => typeof m === 'string')
          .slice(0, 50)
          .map((m: string) => m.slice(0, 1400))
      : [];

    const mode: 'normal' | 'fast' | 'debate' =
      req.body?.mode === 'debate' ? 'debate' : req.body?.mode === 'fast' ? 'fast' : 'normal';
    const verdictExcerpt =
      typeof req.body?.verdictExcerpt === 'string'
        ? req.body.verdictExcerpt.trim().slice(0, 1500)
        : undefined;
    const force = req.body?.force === true;
    const visibleMemoryCount = existingMemories.filter(
      (m: string) => !m.startsWith('[EVOLVE_V1]'),
    ).length;
    const needsConsolidation = visibleMemoryCount > 30;

    // Prevent unnecessary automatic memory-evolution LLM calls after Strong Debate turns
    // unless memory consolidation is needed (>30 visible memories) or explicitly forced.
    if (mode === 'debate' && !needsConsolidation && !force) {
      res.json({
        newMemories: [],
        didConsolidate: false,
        modelUsed: 'skipped',
      });
      return;
    }

    if (recentTurns.length === 0 && !verdictExcerpt && !needsConsolidation) {
      res.json({
        newMemories: [],
        didConsolidate: false,
        modelUsed: 'skipped',
      });
      return;
    }

    const lockKey = gate.caller.key;
    const previousLock = evolveMemoryLocks.get(lockKey);
    const guard = createRequestAbortGuard(res, timeouts.evolveMs);
    const runReflection = async () => {
      if (previousLock) {
        try {
          await previousLock;
        } catch {
          // Ignore previous reflection errors before proceeding
        }
      }
      if (guard.clientAborted()) return null;
      return deps.reflectAndEvolveMemory({
        recentTurns,
        existingMemories,
        mode,
        verdictExcerpt,
        force,
        signal: guard.signal,
      });
    };

    const currentTask = runReflection();
    evolveMemoryLocks.set(lockKey, currentTask);

    try {
      const result = await currentTask;
      if (result && !guard.clientAborted() && !res.headersSent) {
        res.json(result);
      }
    } catch (err) {
      if (guard.clientAborted() || res.headersSent) return;
      if (guard.timedOut()) {
        res.status(504).json({ error: 'Memory evolution timed out.' });
        return;
      }
      res.status(503).json({ error: sanitizeFriendlyError(err) });
    } finally {
      if (evolveMemoryLocks.get(lockKey) === currentTask) {
        evolveMemoryLocks.delete(lockKey);
      }
      guard.cleanup();
    }
  }));

  // Dedicated generous per-caller sliding-window rate limit for neural TTS chunks (60/min)
  const ALLOWED_SPEAKER_IDS = new Set<CouncilMemberId>([
    'fast',
    'logic',
    'challenger',
    'verifier',
    'judge',
  ]);

  // Human-like Neural Text-to-Speech Endpoint (Gemini 3.8 TTS -> 24kHz WAV)
  app.post('/api/tts', jsonSmall, asyncHandler(async (req, res) => {
    const gate = await enforceEndpointGate(
      req,
      res,
      'tts',
      60,
      'Voice synthesis rate limit reached. Please wait a moment.',
    );
    if (!gate) return;

    const rawText = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
    if (!rawText || rawText.length > 1500) {
      res.status(400).json({ error: 'Text must be between 1 and 1,500 characters.' });
      return;
    }

    const rawSpeaker = typeof req.body?.speakerId === 'string' ? req.body.speakerId.trim() : 'fast';
    const speakerId: CouncilMemberId = ALLOWED_SPEAKER_IDS.has(rawSpeaker as CouncilMemberId)
      ? (rawSpeaker as CouncilMemberId)
      : 'fast';

    const rawVoice = typeof req.body?.voiceName === 'string' ? req.body.voiceName.trim() : '';
    const voiceName: HumanVoiceName | undefined = ALLOWED_HUMAN_VOICES.has(rawVoice as HumanVoiceName)
      ? (rawVoice as HumanVoiceName)
      : undefined;

    const rawStyle = typeof req.body?.stylePreset === 'string' ? req.body.stylePreset.trim() : 'conversational';
    const stylePreset: VoiceStylePreset = ALLOWED_VOICE_STYLES.has(rawStyle as VoiceStylePreset)
      ? (rawStyle as VoiceStylePreset)
      : 'conversational';

    const pitchOffset =
      typeof req.body?.pitchOffset === 'number' && Number.isFinite(req.body.pitchOffset)
        ? Math.max(-0.4, Math.min(0.4, req.body.pitchOffset))
        : 0;

    const guard = createRequestAbortGuard(res, timeouts.ttsMs);
    try {
      const result = await deps.synthesizeHumanSpeech({
        text: rawText,
        speakerId,
        voiceName,
        stylePreset,
        pitchOffset,
        signal: guard.signal,
      });

      if (!guard.clientAborted() && !res.headersSent) {
        if (!result?.wavBuffer || result.wavBuffer.length < 44) {
          res.status(503).json({ error: 'Voice synthesis produced an empty audio payload.' });
          return;
        }
        res.setHeader('Content-Type', result.mimeType || 'audio/wav');
        res.setHeader('Cache-Control', 'private, max-age=300');
        res.setHeader('X-TTS-Voice', result.voiceName);
        res.setHeader('X-TTS-Model', result.modelUsed);
        res.send(result.wavBuffer);
      }
    } catch (err) {
      if (guard.clientAborted() || res.headersSent) return;
      if (err instanceof AudioValidationError) {
        res.status(err.httpStatus).json({ error: err.message, code: err.code });
        return;
      }
      if (guard.timedOut()) {
        res.status(504).json({ error: 'Voice synthesis timed out. Please try again.' });
        return;
      }
      res.status(503).json({ error: sanitizeFriendlyError(err) });
    } finally {
      guard.cleanup();
    }
  }));

  const ALLOWED_IMAGE_ASPECTS = new Set<ImageAspectRatio>(['16:9', '1:1', '9:16', '4:3']);
  const ALLOWED_IMAGE_STYLES = new Set<ImageStylePreset>([
    'photorealistic',
    'cinematic',
    'studio-product',
    '3d-render',
    'anime-art',
    'diagram',
  ]);
  const ALLOWED_VIDEO_ASPECTS = new Set<VideoAspectRatio>(['16:9', '9:16']);
  const ALLOWED_VIDEO_MOTIONS = new Set<VideoMotionPreset>([
    'cinematic-pan',
    'smooth-tracking',
    'natural-handheld',
    'time-lapse',
  ]);

  // Serve cached HD image & MP4 binary assets with tenant isolation, RFC-compliant Range support & FD cleanup
  app.get(
    '/api/media/assets/:assetId',
    asyncHandler(async (req, res) => {
      const gate = await enforceEndpointGate(
        req,
        res,
        'media-asset',
        120,
        'Too many media asset requests. Please wait a moment.',
      );
      if (!gate) return;

      if (vercelRuntime) {
        res.status(503).json({
          error:
            'Hosted binary media asset storage is unavailable in Vercel serverless deployments without external object storage.',
          code: 'MEDIA_STORAGE_UNAVAILABLE',
        });
        return;
      }

      const resolved = await deps.resolveMediaAssetPath(req.params.assetId);
      if (!resolved) {
        res.status(404).json({ error: 'Media asset not found.' });
        return;
      }

      // Enforce fail-closed tenant isolation on persisted assets (missing/corrupted sidecar, missing ownerKey, or owner mismatch -> 403)
      if (
        resolved.metadataStatus !== 'valid' ||
        typeof resolved.ownerKey !== 'string' ||
        !resolved.ownerKey.trim() ||
        resolved.ownerKey !== gate.caller.key
      ) {
        res.status(403).json({ error: 'You do not have permission to access this media asset.' });
        return;
      }

      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Type', resolved.mimeType);
      res.setHeader('Cache-Control', 'private, max-age=86400, immutable');
      res.setHeader('Vary', 'Authorization');
      res.setHeader('Accept-Ranges', 'bytes');

      if (req.query.download === '1') {
        const shortId = resolved.assetId.slice(0, 10);
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="ultron-studio-${shortId}.${resolved.ext}"`,
        );
      }

      const attachStreamLifecycle = (stream: ReturnType<typeof deps.createReadStream>) => {
        const onStreamError = () => {
          if (!res.headersSent) {
            res.status(500).json({ error: 'Error streaming media asset.' });
          } else if (!res.writableEnded) {
            try {
              res.end();
            } catch {
              // Ignore socket closure errors
            }
          }
        };
        stream.on('error', onStreamError);
        res.on('close', () => {
          if (!stream.destroyed) {
            stream.destroy();
          }
        });
        stream.pipe(res);
      };

      const rawRange = req.headers.range;
      if (typeof rawRange === 'string' && rawRange.trim()) {
        const rangeMatch = /^bytes=(\d*)-(\d*)$/.exec(rawRange.trim());
        if (!rangeMatch || (!rangeMatch[1] && !rangeMatch[2])) {
          res.status(416).setHeader('Content-Range', `bytes */${resolved.size}`).end();
          return;
        }

        let start: number;
        let end: number;
        if (!rangeMatch[1] && rangeMatch[2]) {
          // Suffix byte range: bytes=-500 -> last 500 bytes
          const suffixLength = Number.parseInt(rangeMatch[2], 10);
          if (!Number.isFinite(suffixLength) || suffixLength <= 0 || resolved.size <= 0) {
            res.status(416).setHeader('Content-Range', `bytes */${resolved.size}`).end();
            return;
          }
          start = Math.max(0, resolved.size - suffixLength);
          end = resolved.size - 1;
        } else {
          start = Number.parseInt(rangeMatch[1], 10);
          end = rangeMatch[2]
            ? Math.min(resolved.size - 1, Number.parseInt(rangeMatch[2], 10))
            : resolved.size - 1;
        }

        if (
          !Number.isFinite(start) ||
          !Number.isFinite(end) ||
          start < 0 ||
          start > end ||
          start >= resolved.size
        ) {
          res.status(416).setHeader('Content-Range', `bytes */${resolved.size}`).end();
          return;
        }

        res.status(206);
        res.setHeader('Content-Range', `bytes ${start}-${end}/${resolved.size}`);
        res.setHeader('Content-Length', String(end - start + 1));
        const stream = deps.createReadStream(resolved.filePath, { start, end });
        attachStreamLifecycle(stream);
        return;
      }

      res.setHeader('Content-Length', String(resolved.size));
      const stream = deps.createReadStream(resolved.filePath);
      attachStreamLifecycle(stream);
    }),
  );

  // Image & Diagram Creation Studio Endpoint (supports JSON and SSE progress streaming)
  app.post('/api/media/image', jsonSmall, asyncHandler(async (req, res) => {
    const gate = await enforceEndpointGate(
      req,
      res,
      'generation',
      30,
      'Too many requests in the past minute. Please wait a few seconds before trying again.',
    );
    if (!gate) return;

    const prompt = typeof req.body?.prompt === 'string' ? req.body.prompt.trim() : '';
    const preferSvgDiagram = Boolean(req.body?.preferSvgDiagram);
    const rawAspect = typeof req.body?.aspectRatio === 'string' ? req.body.aspectRatio.trim() : '16:9';
    const aspectRatio: ImageAspectRatio = ALLOWED_IMAGE_ASPECTS.has(rawAspect as ImageAspectRatio)
      ? (rawAspect as ImageAspectRatio)
      : '16:9';
    const rawStyle = typeof req.body?.stylePreset === 'string' ? req.body.stylePreset.trim() : 'photorealistic';
    const stylePreset: ImageStylePreset = preferSvgDiagram
      ? 'diagram'
      : ALLOWED_IMAGE_STYLES.has(rawStyle as ImageStylePreset)
        ? (rawStyle as ImageStylePreset)
        : 'photorealistic';
    const autoEnhance = req.body?.autoEnhance !== false;
    const wantsStream =
      req.body?.stream === true ||
      (req.header('accept') || '').toLowerCase().includes('text/event-stream');

    if (!prompt || prompt.length > 4000) {
      res.status(400).json({ error: 'Image prompt must be between 1 and 4,000 characters.' });
      return;
    }

    // Paid-key raster image generation is paused until the next version (free SVG Diagram mode remains available)
    const paidMediaPaused = process.env.ENABLE_PAID_MEDIA_STUDIO !== 'true';
    if (paidMediaPaused && stylePreset !== 'diagram') {
      const pausedPayload = {
        error: 'HD Image Generation is paused and coming soon in the next version. Free SVG Diagrams remain available.',
        message: 'HD Image Generation is paused and coming soon in the next version. Free SVG Diagrams remain available.',
        comingSoon: true,
        paused: true,
        tierRestricted: true,
        canDiagramFallback: true,
      };
      if (wantsStream) {
        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache, no-transform');
        res.setHeader('Connection', 'keep-alive');
        res.flushHeaders?.();
        res.write(`event: error\ndata: ${JSON.stringify(pausedPayload)}\n\n`);
        res.end();
        return;
      }
      res.status(503).json(pausedPayload);
      return;
    }

    const guard = createRequestAbortGuard(res, timeouts.mediaImageMs);

    if (wantsStream) {
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.flushHeaders?.();
      const stopKeepalive = attachSseKeepalive(res);

      const sendEvent = (event: string, data: unknown) => {
        if (!res.writableEnded && !guard.clientAborted()) {
          res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        }
      };

      try {
        const result = await deps.generateStudioImage(prompt, {
          preferSvgDiagram,
          aspectRatio,
          stylePreset,
          autoEnhance,
          ownerKey: gate.caller.key,
          signal: guard.signal,
          onProgress: (ev) => sendEvent('progress', ev),
        });
        sendEvent('done', result);
      } catch (err) {
        if (!guard.clientAborted()) {
          if (err instanceof MediaStudioError) {
            sendEvent('error', {
              message: err.message,
              tierRestricted: err.tierRestricted,
              enhancedPrompt: err.enhancedPrompt,
              canDiagramFallback: err.canDiagramFallback,
            });
          } else {
            sendEvent('error', {
              message: guard.timedOut()
                ? 'Diagram/image generation timed out. Please try again.'
                : sanitizeFriendlyError(err),
              tierRestricted: false,
            });
          }
        }
      } finally {
        guard.cleanup();
        stopKeepalive();
        if (!res.writableEnded) res.end();
      }
      return;
    }

    try {
      const result = await deps.generateStudioImage(prompt, {
        preferSvgDiagram,
        aspectRatio,
        stylePreset,
        autoEnhance,
        ownerKey: gate.caller.key,
        signal: guard.signal,
      });
      if (!guard.clientAborted() && !res.headersSent) {
        res.json(result);
      }
    } catch (err) {
      if (guard.clientAborted() || res.headersSent) return;
      if (guard.timedOut()) {
        res.status(504).json({ error: 'Diagram/image generation timed out. Please try again.' });
        return;
      }
      if (err instanceof MediaStudioError) {
        res.status(err.statusCode).json({
          error: err.message,
          tierRestricted: err.tierRestricted,
          enhancedPrompt: err.enhancedPrompt,
          canDiagramFallback: err.canDiagramFallback,
        });
        return;
      }
      res.status(503).json({ error: sanitizeFriendlyError(err) });
    } finally {
      guard.cleanup();
    }
  }));

  // Video Creation Studio Endpoint (Omni Flash + async polling + SSE progress streaming)
  app.post('/api/media/video', jsonSmall, asyncHandler(async (req, res) => {
    const gate = await enforceEndpointGate(
      req,
      res,
      'generation',
      30,
      'Too many requests in the past minute. Please wait a few seconds before trying again.',
    );
    if (!gate) return;

    const prompt = typeof req.body?.prompt === 'string' ? req.body.prompt.trim() : '';
    const rawAspect = typeof req.body?.aspectRatio === 'string' ? req.body.aspectRatio.trim() : '16:9';
    const aspectRatio: VideoAspectRatio = ALLOWED_VIDEO_ASPECTS.has(rawAspect as VideoAspectRatio)
      ? (rawAspect as VideoAspectRatio)
      : '16:9';
    const rawMotion =
      typeof req.body?.motionPreset === 'string' ? req.body.motionPreset.trim() : 'cinematic-pan';
    const motionPreset: VideoMotionPreset = ALLOWED_VIDEO_MOTIONS.has(rawMotion as VideoMotionPreset)
      ? (rawMotion as VideoMotionPreset)
      : 'cinematic-pan';
    const autoEnhance = req.body?.autoEnhance !== false;
    const wantsStream =
      req.body?.stream === true ||
      (req.header('accept') || '').toLowerCase().includes('text/event-stream');

    if (!prompt || prompt.length > 4000) {
      res.status(400).json({ error: 'Video prompt must be between 1 and 4,000 characters.' });
      return;
    }

    // Paid-key AI video generation is paused until the next version
    const paidMediaPaused = process.env.ENABLE_PAID_MEDIA_STUDIO !== 'true';
    if (paidMediaPaused) {
      const pausedPayload = {
        error: 'AI Video Generation is paused and coming soon in the next version.',
        message: 'AI Video Generation is paused and coming soon in the next version.',
        comingSoon: true,
        paused: true,
        tierRestricted: true,
        canStoryboardFallback: false,
      };
      if (wantsStream) {
        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache, no-transform');
        res.setHeader('Connection', 'keep-alive');
        res.flushHeaders?.();
        res.write(`event: error\ndata: ${JSON.stringify(pausedPayload)}\n\n`);
        res.end();
        return;
      }
      res.status(503).json(pausedPayload);
      return;
    }

    const guard = createRequestAbortGuard(res, timeouts.mediaVideoMs);

    if (wantsStream) {
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.flushHeaders?.();
      const stopKeepalive = attachSseKeepalive(res);

      const sendEvent = (event: string, data: unknown) => {
        if (!res.writableEnded && !guard.clientAborted()) {
          res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        }
      };

      try {
        const result = await deps.generateStudioVideo(prompt, {
          aspectRatio,
          motionPreset,
          autoEnhance,
          ownerKey: gate.caller.key,
          signal: guard.signal,
          onProgress: (ev) => sendEvent('progress', ev),
        });
        sendEvent('done', result);
      } catch (err) {
        if (!guard.clientAborted()) {
          if (err instanceof MediaStudioError) {
            sendEvent('error', {
              message: err.message,
              tierRestricted: err.tierRestricted,
              enhancedPrompt: err.enhancedPrompt,
              storyboardPrompt: err.storyboardPrompt,
              canStoryboardFallback: err.canStoryboardFallback,
            });
          } else {
            sendEvent('error', {
              message: guard.timedOut()
                ? 'Video generation timed out. Please try again.'
                : sanitizeFriendlyError(err),
              tierRestricted: false,
            });
          }
        }
      } finally {
        guard.cleanup();
        stopKeepalive();
        if (!res.writableEnded) res.end();
      }
      return;
    }

    try {
      const result = await deps.generateStudioVideo(prompt, {
        aspectRatio,
        motionPreset,
        autoEnhance,
        ownerKey: gate.caller.key,
        signal: guard.signal,
      });
      if (!guard.clientAborted() && !res.headersSent) {
        res.json(result);
      }
    } catch (err) {
      if (guard.clientAborted() || res.headersSent) return;
      if (guard.timedOut()) {
        res.status(504).json({ error: 'Video generation timed out. Please try again.' });
        return;
      }
      if (err instanceof MediaStudioError) {
        res.status(err.statusCode).json({
          error: err.message,
          tierRestricted: err.tierRestricted,
          enhancedPrompt: err.enhancedPrompt,
          storyboardPrompt: err.storyboardPrompt,
          canStoryboardFallback: err.canStoryboardFallback,
        });
        return;
      }
      res.status(503).json({ error: sanitizeFriendlyError(err) });
    } finally {
      guard.cleanup();
    }
  }));

  // Dynamic GitHub Skill Loader Endpoint (SSRF-Hardened + Rate-Limited + Timeout-Bounded + Injection Scan)
  app.post('/api/fetch-skill', jsonSmall, asyncHandler(async (req, res) => {
    const gate = await enforceEndpointGate(
      req,
      res,
      'fetch-skill',
      15,
      'GitHub skill fetch rate limit reached. Please wait a moment.',
    );
    if (!gate) return;

    const url = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
    if (!url || url.length > 500) {
      res.status(400).json({ error: 'Please provide a valid GitHub Markdown URL.' });
      return;
    }

    const guard = createRequestAbortGuard(res, timeouts.fetchSkillMs);
    try {
      const { text, finalUrl } = await deps.safeFetchText(url, {
        githubOnly: true,
        signal: guard.signal,
        timeoutMs: Math.min(5_000, timeouts.fetchSkillMs),
      });
      if (guard.clientAborted() || res.headersSent) return;

      const content = sanitizeMarkdownSkill(text);
      if (!content) {
        res.status(422).json({ error: 'The fetched GitHub file was empty.' });
        return;
      }

      const h1Match = content.match(/^#\s+(.+)$/m);
      const nameFromUrl = finalUrl.split('/').filter(Boolean).pop()?.replace(/\.md$/i, '') || 'GitHub Skill';
      const derivedName = (h1Match ? h1Match[1] : nameFromUrl).replace(/[*_`#]/g, '').trim().slice(0, 80);
      const injectionWarnings = analyzeSkillInjectionRisk(content);

      res.json({
        name: derivedName || 'GitHub Skill',
        sourceUrl: finalUrl,
        content,
        charCount: content.length,
        injectionWarnings,
      });
    } catch (err) {
      if (guard.clientAborted() || res.headersSent) return;
      const message = redactSensitiveSecrets(
        err instanceof Error ? err.message : 'Failed to fetch GitHub skill.',
      );
      if (guard.timedOut() || /timed out/i.test(message)) {
        res.status(504).json({ error: 'Fetching the GitHub skill timed out. Please try again.' });
        return;
      }
      res.status(400).json({ error: message });
    } finally {
      guard.cleanup();
    }
  }));

  // Web URL Reader Connector Endpoint (SSRF-Hardened + Rate-Limited + Timeout-Bounded)
  app.post('/api/fetch-url', jsonSmall, asyncHandler(async (req, res) => {
    const gate = await enforceEndpointGate(
      req,
      res,
      'fetch-url',
      20,
      'Web URL fetch rate limit reached. Please wait a moment.',
    );
    if (!gate) return;

    const url = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
    if (!url || url.length > 800) {
      res.status(400).json({ error: 'Please provide a valid public webpage URL.' });
      return;
    }

    const guard = createRequestAbortGuard(res, timeouts.fetchUrlMs);
    try {
      const { text, finalUrl, contentType } = await deps.safeFetchText(url, {
        githubOnly: false,
        signal: guard.signal,
        timeoutMs: Math.min(5_000, timeouts.fetchUrlMs),
      });
      if (guard.clientAborted() || res.headersSent) return;

      const isHtml = contentType.includes('text/html') || text.trimStart().startsWith('<');
      const parsed = isHtml
        ? stripHtmlToCleanText(text)
        : {
            title: new URL(finalUrl).hostname,
            content: text.slice(0, 18_000),
            description: undefined,
            publishedDate: undefined,
            canonicalUrl: undefined,
          };

      if (!parsed.content) {
        res.status(422).json({
          error: 'No readable text could be extracted from this page.',
          unreachable: false,
          reason: 'empty_content',
        });
        return;
      }

      res.json({
        title: parsed.title || new URL(finalUrl).hostname,
        url: finalUrl,
        content: parsed.content,
        ...(parsed.description ? { description: parsed.description } : {}),
        ...(parsed.publishedDate ? { publishedDate: parsed.publishedDate } : {}),
        ...(parsed.canonicalUrl ? { canonicalUrl: parsed.canonicalUrl } : {}),
        retrievedAt: new Date().toISOString(),
        sourceType: 'fetched_url',
      });
    } catch (err) {
      if (guard.clientAborted() || res.headersSent) return;
      const message = redactSensitiveSecrets(
        err instanceof Error ? err.message : 'Unable to read webpage.',
      );
      if (
        guard.timedOut() ||
        (err instanceof UrlFetchError && err.code === 'timeout') ||
        /timed out/i.test(message)
      ) {
        res.status(504).json({
          error: 'Reading the webpage timed out. Please try again.',
          unreachable: true,
          reason: 'timeout',
        });
        return;
      }
      if (err instanceof UrlFetchError) {
        if (err.code === 'unsupported_content') {
          res.status(422).json({
            error: message,
            unreachable: false,
            reason: err.code,
          });
          return;
        }
        if (
          err.code === 'dns_error' ||
          err.code === 'upstream_http_error' ||
          err.code === 'network_error' ||
          err.code === 'too_many_redirects'
        ) {
          res.status(502).json({
            error: message,
            unreachable: true,
            reason: err.code,
            ...(typeof err.upstreamStatus === 'number'
              ? { upstreamStatus: err.upstreamStatus }
              : {}),
          });
          return;
        }
      }
      res.status(400).json({ error: message });
    } finally {
      guard.cleanup();
    }
  }));

  // ==========================================================================
  // PHASE 11: CAPABILITY INTELLIGENCE & ADAPTIVE TASK EXECUTION ENDPOINTS
  // ==========================================================================

  function handleTaskApiError(res: express.Response, err: unknown): void {
    if (res.headersSent) return;
    if (err instanceof CloudStorageUnavailableError) {
      res.status(err.httpStatus).json({
        error: err.message,
        code: err.code,
      });
      return;
    }
    if (err instanceof TaskPersistenceError) {
      res.status(err.httpStatus).json({
        error: err.message,
        code: err.code,
      });
      return;
    }
    if (err instanceof TaskValidationError) {
      res.status(err.httpStatus).json({
        error: err.message,
        code: err.code,
      });
      return;
    }
    const failure = getUnexpectedApiError(err, 'TASK_REQUEST_FAILED');
    res.status(failure.status).json({
      error: failure.message,
      code: failure.code,
    });
  }

  // Create a task plan and optionally execute initial safe steps
  app.post('/api/tasks/plan', jsonSmall, asyncHandler(async (req, res) => {
    const gate = await enforceEndpointGate(
      req,
      res,
      'tasks',
      30,
      'Task execution rate limit reached. Please wait a moment.',
    );
    if (!gate) return;

    const threadId =
      typeof req.body?.threadId === 'string' && req.body.threadId.trim()
        ? req.body.threadId.trim().slice(0, 128)
        : 'default_thread';
    const goal = typeof req.body?.goal === 'string' ? req.body.goal.trim() : '';
    if (req.body?.steps !== undefined && !Array.isArray(req.body.steps)) {
      res.status(400).json({
        error: 'steps must be an array of task step objects when provided.',
        code: 'INVALID_STEPS',
      });
      return;
    }
    const steps: RawTaskStepInput[] | undefined =
      req.body?.steps !== undefined ? (req.body.steps as RawTaskStepInput[]) : undefined;
    const autoExecute = req.body?.autoExecute !== false;

    const guard = createRequestAbortGuard(res, timeouts.chatNormalMs);
    try {
      await hydrateTaskStoreForCallerFromCloud(gate.caller.key);
      const orchestrator = getDefaultOrchestrator();
      let plan = orchestrator.planTask({
        threadId,
        callerKey: gate.caller.key,
        goal,
        steps,
      });

      if (autoExecute) {
        plan = await orchestrator.executeTaskPlanBatch({
          taskId: plan.taskId,
          threadId,
          callerKey: gate.caller.key,
          parentSignal: guard.signal,
        });
      }

      await persistTaskStoreForCallerToCloud(gate.caller.key);

      if (!guard.clientAborted() && !res.headersSent) {
        res.json({ ok: true, plan, taskPlan: plan });
      }
    } catch (err) {
      if (guard.clientAborted()) return;
      handleTaskApiError(res, err);
    } finally {
      guard.cleanup();
    }
  }));

  // List caller-scoped task plans for a thread
  app.get('/api/tasks', asyncHandler(async (req, res) => {
    const gate = await enforceEndpointGate(
      req,
      res,
      'tasks',
      60,
      'Task query rate limit reached. Please wait a moment.',
    );
    if (!gate) return;

    try {
      await hydrateTaskStoreForCallerFromCloud(gate.caller.key);
      const threadId =
        typeof req.query.threadId === 'string' && req.query.threadId.trim()
          ? req.query.threadId.trim().slice(0, 128)
          : 'default_thread';
      const plans = listThreadTaskPlans(threadId, gate.caller.key);
      res.json({ ok: true, plans, tasks: plans });
    } catch (err) {
      handleTaskApiError(res, err);
    }
  }));

  // Retrieve a specific caller-scoped task plan
  app.get('/api/tasks/:taskId', asyncHandler(async (req, res) => {
    const gate = await enforceEndpointGate(
      req,
      res,
      'tasks',
      60,
      'Task query rate limit reached. Please wait a moment.',
    );
    if (!gate) return;

    try {
      await hydrateTaskStoreForCallerFromCloud(gate.caller.key);
      const threadId =
        typeof req.query.threadId === 'string' && req.query.threadId.trim()
          ? req.query.threadId.trim().slice(0, 128)
          : undefined;
      const plan = getTaskPlan(req.params.taskId, threadId, gate.caller.key);
      if (!plan) {
        res.status(403).json({
          error: 'Access denied: task does not belong to this caller or thread.',
          code: 'TASK_ACCESS_DENIED',
        });
        return;
      }
      res.json({ ok: true, plan, taskPlan: plan });
    } catch (err) {
      handleTaskApiError(res, err);
    }
  }));

  // Execute or continue a task plan batch
  app.post('/api/tasks/:taskId/execute', jsonSmall, asyncHandler(async (req, res) => {
    const gate = await enforceEndpointGate(
      req,
      res,
      'tasks',
      30,
      'Task execution rate limit reached. Please wait a moment.',
    );
    if (!gate) return;

    const threadId =
      typeof req.body?.threadId === 'string' && req.body.threadId.trim()
        ? req.body.threadId.trim().slice(0, 128)
        : 'default_thread';

    const guard = createRequestAbortGuard(res, timeouts.chatNormalMs);
    try {
      await hydrateTaskStoreForCallerFromCloud(gate.caller.key);
      const plan = await getDefaultOrchestrator().executeTaskPlanBatch({
        taskId: req.params.taskId,
        threadId,
        callerKey: gate.caller.key,
        parentSignal: guard.signal,
      });
      await persistTaskStoreForCallerToCloud(gate.caller.key);
      if (!guard.clientAborted() && !res.headersSent) {
        res.json({ ok: true, plan, taskPlan: plan });
      }
    } catch (err) {
      if (guard.clientAborted()) return;
      handleTaskApiError(res, err);
    } finally {
      guard.cleanup();
    }
  }));

  // Server-authoritative consequential step approval & execution
  app.post('/api/tasks/:taskId/approve', jsonSmall, asyncHandler(async (req, res) => {
    const gate = await enforceEndpointGate(
      req,
      res,
      'tasks',
      30,
      'Task approval rate limit reached. Please wait a moment.',
    );
    if (!gate) return;

    const threadId =
      typeof req.body?.threadId === 'string' && req.body.threadId.trim()
        ? req.body.threadId.trim().slice(0, 128)
        : 'default_thread';
    const stepId = typeof req.body?.stepId === 'string' ? req.body.stepId.trim() : '';
    const approvalToken =
      typeof req.body?.approvalToken === 'string' ? req.body.approvalToken.trim() : '';
    const actionType =
      typeof req.body?.actionType === 'string' ? req.body.actionType.trim() : undefined;
    const params =
      req.body?.params && typeof req.body.params === 'object'
        ? (req.body.params as Record<string, unknown>)
        : undefined;
    const continueBatch = req.body?.continueBatch !== false;

    const guard = createRequestAbortGuard(res, timeouts.chatNormalMs);
    try {
      await hydrateTaskStoreForCallerFromCloud(gate.caller.key);
      const plan = await getDefaultOrchestrator().approveAndExecuteTaskStep({
        taskId: req.params.taskId,
        stepId,
        approvalToken,
        actionType,
        params,
        threadId,
        callerKey: gate.caller.key,
        parentSignal: guard.signal,
        continueBatch,
      });
      await persistTaskStoreForCallerToCloud(gate.caller.key);
      if (!guard.clientAborted() && !res.headersSent) {
        res.json({ ok: true, plan, taskPlan: plan });
      }
    } catch (err) {
      if (guard.clientAborted()) return;
      handleTaskApiError(res, err);
    } finally {
      guard.cleanup();
    }
  }));

  // Renew / refresh an expired or invalidated approval ticket
  app.post('/api/tasks/:taskId/refresh-approval', jsonSmall, asyncHandler(async (req, res) => {
    const gate = await enforceEndpointGate(
      req,
      res,
      'tasks',
      30,
      'Task approval rate limit reached. Please wait a moment.',
    );
    if (!gate) return;

    const threadId =
      typeof req.body?.threadId === 'string' && req.body.threadId.trim()
        ? req.body.threadId.trim().slice(0, 128)
        : 'default_thread';
    const stepId = typeof req.body?.stepId === 'string' ? req.body.stepId.trim() : '';
    if (!stepId) {
      res.status(400).json({
        error: 'A valid stepId is required to refresh approval.',
        code: 'INVALID_STEP_ID',
      });
      return;
    }
    const actionType =
      typeof req.body?.actionType === 'string' ? req.body.actionType.trim() : undefined;
    const params =
      req.body?.params && typeof req.body.params === 'object' && !Array.isArray(req.body.params)
        ? (req.body.params as Record<string, unknown>)
        : undefined;

    try {
      await hydrateTaskStoreForCallerFromCloud(gate.caller.key);
      const result = getDefaultOrchestrator().renewStepApproval({
        taskId: req.params.taskId,
        stepId,
        actionType,
        params,
        threadId,
        callerKey: gate.caller.key,
        requireExecutableCapability: true,
      });
      await persistTaskStoreForCallerToCloud(gate.caller.key);
      res.json({ ok: true, ...result, taskPlan: result.plan });
    } catch (err) {
      handleTaskApiError(res, err);
    }
  }));

  // Modify a task plan (re-classifies step risk and invalidates prior approvals)
  app.post('/api/tasks/:taskId/modify', jsonSmall, asyncHandler(async (req, res) => {
    const gate = await enforceEndpointGate(
      req,
      res,
      'tasks',
      30,
      'Task modification rate limit reached. Please wait a moment.',
    );
    if (!gate) return;

    const threadId =
      typeof req.body?.threadId === 'string' && req.body.threadId.trim()
        ? req.body.threadId.trim().slice(0, 128)
        : 'default_thread';
    const goal = req.body?.goal !== undefined ? req.body.goal : undefined;
    const stepUpdates = req.body?.stepUpdates !== undefined ? req.body.stepUpdates : undefined;

    if (req.body?.stepId !== undefined && stepUpdates === undefined) {
      res.status(400).json({
        error: 'Invalid payload: pass step modifications inside stepUpdates: [{ stepId, ... }].',
        code: 'INVALID_MODIFICATION',
      });
      return;
    }
    if (goal !== undefined && typeof goal !== 'string') {
      res.status(400).json({
        error: 'goal must be a non-empty string when provided.',
        code: 'INVALID_GOAL',
      });
      return;
    }
    if (stepUpdates !== undefined && !Array.isArray(stepUpdates)) {
      res.status(400).json({
        error: 'stepUpdates must be an array of step modification objects.',
        code: 'INVALID_STEP_UPDATES',
      });
      return;
    }

    try {
      await hydrateTaskStoreForCallerFromCloud(gate.caller.key);
      const plan = getDefaultOrchestrator().modifyPlan({
        taskId: req.params.taskId,
        threadId,
        callerKey: gate.caller.key,
        goal: typeof goal === 'string' ? goal.trim() : undefined,
        stepUpdates,
      });
      await persistTaskStoreForCallerToCloud(gate.caller.key);
      res.json({ ok: true, plan, taskPlan: plan });
    } catch (err) {
      handleTaskApiError(res, err);
    }
  }));

  // Pause an active task plan
  app.post('/api/tasks/:taskId/pause', jsonSmall, asyncHandler(async (req, res) => {
    const gate = await enforceEndpointGate(
      req,
      res,
      'tasks',
      30,
      'Task control rate limit reached. Please wait a moment.',
    );
    if (!gate) return;

    const threadId =
      typeof req.body?.threadId === 'string' && req.body.threadId.trim()
        ? req.body.threadId.trim().slice(0, 128)
        : 'default_thread';

    try {
      await hydrateTaskStoreForCallerFromCloud(gate.caller.key);
      const plan = getDefaultOrchestrator().pauseTask(req.params.taskId, {
        threadId,
        callerKey: gate.caller.key,
      });
      await persistTaskStoreForCallerToCloud(gate.caller.key);
      res.json({ ok: true, plan, taskPlan: plan });
    } catch (err) {
      handleTaskApiError(res, err);
    }
  }));

  // Resume a paused task plan from its last persisted checkpoint
  app.post('/api/tasks/:taskId/resume', jsonSmall, asyncHandler(async (req, res) => {
    const gate = await enforceEndpointGate(
      req,
      res,
      'tasks',
      30,
      'Task control rate limit reached. Please wait a moment.',
    );
    if (!gate) return;

    const threadId =
      typeof req.body?.threadId === 'string' && req.body.threadId.trim()
        ? req.body.threadId.trim().slice(0, 128)
        : 'default_thread';

    const guard = createRequestAbortGuard(res, timeouts.chatNormalMs);
    try {
      await hydrateTaskStoreForCallerFromCloud(gate.caller.key);
      const plan = await getDefaultOrchestrator().resumeTask({
        taskId: req.params.taskId,
        threadId,
        callerKey: gate.caller.key,
        parentSignal: guard.signal,
      });
      await persistTaskStoreForCallerToCloud(gate.caller.key);
      if (!guard.clientAborted() && !res.headersSent) {
        res.json({ ok: true, plan, taskPlan: plan });
      }
    } catch (err) {
      if (guard.clientAborted()) return;
      handleTaskApiError(res, err);
    } finally {
      guard.cleanup();
    }
  }));

  // Cancel a task plan and revoke any pending approvals
  app.post('/api/tasks/:taskId/cancel', jsonSmall, asyncHandler(async (req, res) => {
    const gate = await enforceEndpointGate(
      req,
      res,
      'tasks',
      30,
      'Task control rate limit reached. Please wait a moment.',
    );
    if (!gate) return;

    const threadId =
      typeof req.body?.threadId === 'string' && req.body.threadId.trim()
        ? req.body.threadId.trim().slice(0, 128)
        : 'default_thread';

    try {
      await hydrateTaskStoreForCallerFromCloud(gate.caller.key);
      const plan = getDefaultOrchestrator().cancelTask(req.params.taskId, {
        threadId,
        callerKey: gate.caller.key,
      });
      await persistTaskStoreForCallerToCloud(gate.caller.key);
      res.json({ ok: true, plan, taskPlan: plan });
    } catch (err) {
      handleTaskApiError(res, err);
    }
  }));

  // Reconcile an interrupted consequential step in unknown_outcome state
  // Never fabricates success without verifiable server-side execution evidence.
  app.post('/api/tasks/:taskId/reconcile', jsonSmall, asyncHandler(async (req, res) => {
    const gate = await enforceEndpointGate(
      req,
      res,
      'tasks',
      30,
      'Task reconciliation rate limit reached. Please wait a moment.',
    );
    if (!gate) return;

    const threadId =
      typeof req.body?.threadId === 'string' && req.body.threadId.trim()
        ? req.body.threadId.trim().slice(0, 128)
        : 'default_thread';
    const stepId = typeof req.body?.stepId === 'string' ? req.body.stepId.trim() : '';
    if (!stepId) {
      res.status(400).json({
        error: 'A valid stepId is required for reconciliation.',
        code: 'INVALID_STEP_ID',
      });
      return;
    }
    if (req.body?.verificationProbe !== undefined) {
      res.status(400).json({
        error: 'Client-supplied verificationProbe flags are rejected; outcome verification is strictly server-authoritative.',
        code: 'INVALID_VERIFICATION_PROBE',
      });
      return;
    }
    const rawOutcome = req.body?.outcome;
    if (rawOutcome !== 'success' && rawOutcome !== 'failed') {
      res.status(400).json({
        error: 'outcome must be explicitly "success" or "failed".',
        code: 'INVALID_RECONCILIATION_OUTCOME',
      });
      return;
    }
    const outcome: 'success' | 'failed' = rawOutcome;
    const details =
      typeof req.body?.details === 'string' ? req.body.details.trim().slice(0, 500) : undefined;
    const executionReceipt =
      typeof req.body?.executionReceipt === 'string'
        ? req.body.executionReceipt.trim()
        : undefined;

    try {
      await hydrateTaskStoreForCallerFromCloud(gate.caller.key);
      const plan = getDefaultOrchestrator().reconcileTaskStep({
        taskId: req.params.taskId,
        stepId,
        outcome,
        details,
        executionReceipt,
        threadId,
        callerKey: gate.caller.key,
      });
      await persistTaskStoreForCallerToCloud(gate.caller.key);
      res.json({ ok: true, plan, taskPlan: plan });
    } catch (err) {
      handleTaskApiError(res, err);
    }
  }));

  // ==========================================================================
  // MAPS & LOCATION INTELLIGENCE ENDPOINTS (Provider-Independent + Free OSM Fallback)
  // ==========================================================================

  app.get('/api/maps/config', asyncHandler(async (req, res) => {
    const gate = await enforceEndpointGate(
      req,
      res,
      'maps-config',
      60,
      'Maps configuration rate limit reached. Please wait a moment.',
      { allowGuest: true },
    );
    if (!gate) return;
    res.json({
      ok: true,
      config: getActiveMapsProviderConfig(),
    });
  }));

  app.post('/api/maps/search', jsonSmall, asyncHandler(async (req, res) => {
    const gate = await enforceEndpointGate(
      req,
      res,
      'maps-search',
      30,
      'Place search rate limit reached. Please wait a moment.',
    );
    if (!gate) return;

    const query = typeof req.body?.query === 'string' ? req.body.query.trim() : '';
    if (!query || query.length > 400) {
      res.status(400).json({ error: 'Please provide a search query between 1 and 400 characters.' });
      return;
    }

    let userLocation: { lat: number; lng: number; label?: string } | undefined;
    if (req.body?.userLocation && typeof req.body.userLocation === 'object') {
      const rawLoc = req.body.userLocation as Record<string, unknown>;
      const lat =
        typeof rawLoc.latitude === 'number'
          ? rawLoc.latitude
          : typeof rawLoc.lat === 'number'
            ? rawLoc.lat
            : Number(rawLoc.latitude ?? rawLoc.lat);
      const lng =
        typeof rawLoc.longitude === 'number'
          ? rawLoc.longitude
          : typeof rawLoc.lng === 'number'
            ? rawLoc.lng
            : Number(rawLoc.longitude ?? rawLoc.lng);
      if (Number.isFinite(lat) && Number.isFinite(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180) {
        userLocation = {
          lat,
          lng,
          ...(typeof rawLoc.label === 'string' ? { label: rawLoc.label.trim().slice(0, 120) } : {}),
        };
      }
    }

    const guard = createRequestAbortGuard(res, 15_000);
    try {
      const conversational = await resolveConversationalMapPayload(query, userLocation, guard.signal);
      if (conversational) {
        if (!guard.clientAborted() && !res.headersSent) {
          res.json({ ok: true, mapPayload: conversational });
        }
        return;
      }

      const fallbackSearch = await executePlacesSearchWithFallback(
        {
          query,
          userLocation,
          nearCity: userLocation?.label,
          limit: 6,
        },
        guard.signal,
      );

      const center =
        fallbackSearch.places[0]?.coordinates ??
        (userLocation ? { lat: userLocation.lat, lng: userLocation.lng } : { lat: 28.6139, lng: 77.209 });
      const mapPayload: MapPayload = {
        kind: 'places',
        query,
        title: 'Location & Place Intelligence',
        subtitle: `${fallbackSearch.places.length} verified locations mapped`,
        center,
        zoom: 13,
        provider: fallbackSearch.providerUsed,
        attribution: fallbackSearch.attribution,
        places: fallbackSearch.places,
        googleMapsExploreUrl: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}&utm_source=gmp_mcp_codeassist_v1_aistudio`,
        requiresLocationPermission: false,
      };

      if (!guard.clientAborted() && !res.headersSent) {
        res.json({ ok: true, mapPayload });
      }
    } catch (err) {
      if (guard.clientAborted() || res.headersSent) return;
      res.status(503).json({ error: sanitizeFriendlyError(err) });
    } finally {
      guard.cleanup();
    }
  }));

  app.post('/api/maps/route', jsonSmall, asyncHandler(async (req, res) => {
    const gate = await enforceEndpointGate(
      req,
      res,
      'maps-route',
      30,
      'Route calculation rate limit reached. Please wait a moment.',
    );
    if (!gate) return;

    const origin = req.body?.origin;
    const destination = req.body?.destination;
    const rawMode = typeof req.body?.travelMode === 'string' ? req.body.travelMode.trim() : 'driving';
    const travelMode: 'driving' | 'walking' | 'bicycling' | 'transit' =
      rawMode === 'walking' || rawMode === 'bicycling' || rawMode === 'transit'
        ? rawMode
        : 'driving';

    const parseEndpoint = (val: unknown): string | { lat: number; lng: number } | null => {
      if (typeof val === 'string' && val.trim().length > 0 && val.trim().length <= 300) {
        return val.trim();
      }
      if (val && typeof val === 'object' && !Array.isArray(val)) {
        const rec = val as Record<string, unknown>;
        const lat =
          typeof rec.latitude === 'number'
            ? rec.latitude
            : typeof rec.lat === 'number'
              ? rec.lat
              : Number(rec.latitude ?? rec.lat);
        const lng =
          typeof rec.longitude === 'number'
            ? rec.longitude
            : typeof rec.lng === 'number'
              ? rec.lng
              : Number(rec.longitude ?? rec.lng);
        if (Number.isFinite(lat) && Number.isFinite(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180) {
          return { lat, lng };
        }
      }
      return null;
    };

    const parsedOrigin = parseEndpoint(origin);
    const parsedDestination = parseEndpoint(destination);

    if (!parsedOrigin || !parsedDestination) {
      res.status(400).json({ error: 'Both origin and destination are required for route calculation.' });
      return;
    }

    const guard = createRequestAbortGuard(res, 15_000);
    try {
      const route = await executeRouteCalculationWithFallback(
        {
          origin: parsedOrigin,
          destination: parsedDestination,
          travelMode,
        },
        guard.signal,
      );
      if (!guard.clientAborted() && !res.headersSent) {
        if (!route) {
          res.status(404).json({ error: 'Could not resolve coordinates for the requested origin or destination.' });
          return;
        }
        res.json({ ok: true, route });
      }
    } catch (err) {
      if (guard.clientAborted() || res.headersSent) return;
      res.status(503).json({ error: sanitizeFriendlyError(err) });
    } finally {
      guard.cleanup();
    }
  }));

  // ==========================================================================
  // APPROVED SKILL CATALOG & PACKAGE SECURITY INSPECTION ENDPOINTS
  // ==========================================================================

  app.get('/api/skills/catalog', asyncHandler(async (req, res) => {
    const gate = await enforceEndpointGate(
      req,
      res,
      'skills-catalog',
      60,
      'Skills catalog rate limit reached. Please wait a moment.',
      { allowGuest: true },
    );
    if (!gate) return;

    const query = typeof req.query.query === 'string' ? req.query.query.trim().slice(0, 120) : undefined;
    const rawCat = typeof req.query.category === 'string' ? req.query.category.trim() : undefined;
    const category =
      rawCat === 'research' ||
      rawCat === 'engineering' ||
      rawCat === 'education' ||
      rawCat === 'location' ||
      rawCat === 'productivity' ||
      rawCat === 'security'
        ? rawCat
        : undefined;

    const skills = discoverApprovedSkills({ query, category });
    res.json({ ok: true, skills });
  }));

  app.post('/api/skills/inspect', jsonSmall, asyncHandler(async (req, res) => {
    const gate = await enforceEndpointGate(
      req,
      res,
      'skills-inspect',
      30,
      'Skill inspection rate limit reached. Please wait a moment.',
    );
    if (!gate) return;

    const inspection = inspectSkillPackage({
      id: typeof req.body?.id === 'string' ? req.body.id : undefined,
      name: typeof req.body?.name === 'string' ? req.body.name : '',
      description: typeof req.body?.description === 'string' ? req.body.description : undefined,
      version: typeof req.body?.version === 'string' ? req.body.version : undefined,
      author: typeof req.body?.author === 'string' ? req.body.author : undefined,
      category: req.body?.category,
      permissions: Array.isArray(req.body?.permissions) ? req.body.permissions : undefined,
      content: typeof req.body?.content === 'string' ? req.body.content : '',
      sourceUrl: typeof req.body?.sourceUrl === 'string' ? req.body.sourceUrl : '',
    });

    res.json({
      ok: inspection.canInstall && inspection.securityReport.isSafe,
      inspection,
    });
  }));

  function assertNoSpoofedSkillOwner(req: express.Request, callerKey: string): void {
    const rawOwner =
      typeof req.body?.ownerId === 'string'
        ? req.body.ownerId.trim()
        : typeof req.body?.callerKey === 'string'
          ? req.body.callerKey.trim()
          : '';
    if (rawOwner && rawOwner !== callerKey && rawOwner !== callerKey.replace(/^(?:uid|session):/, '')) {
      throw new SkillValidationError(
        'Access denied: cannot install or mutate skills on behalf of another user.',
        403,
        'SKILL_OWNER_SPOOFING_DENIED',
      );
    }
  }

  function extractSkillConcurrencyExpectation(req: express.Request) {
    const expectedVersion =
      typeof req.body?.expectedVersion === 'string' && req.body.expectedVersion.trim()
        ? req.body.expectedVersion.trim()
        : undefined;
    const expectedUpdatedAt =
      typeof req.body?.expectedUpdatedAt === 'number' && Number.isFinite(req.body.expectedUpdatedAt)
        ? req.body.expectedUpdatedAt
        : undefined;
    const expectedRevision =
      typeof req.body?.expectedRevision === 'number' && Number.isFinite(req.body.expectedRevision)
        ? req.body.expectedRevision
        : undefined;
    if (
      expectedVersion === undefined &&
      expectedUpdatedAt === undefined &&
      expectedRevision === undefined
    ) {
      return undefined;
    }
    return { expectedVersion, expectedUpdatedAt, expectedRevision };
  }

  function handleSkillApiError(res: express.Response, err: unknown): void {
    if (res.headersSent) return;
    if (err instanceof CloudStorageUnavailableError) {
      res.status(err.httpStatus).json({
        error: err.message,
        code: err.code,
      });
      return;
    }
    if (err instanceof SkillValidationError) {
      res.status(err.httpStatus).json({
        error: err.message,
        code: err.code,
      });
      return;
    }
    const failure = getUnexpectedApiError(err, 'SKILL_REQUEST_FAILED');
    res.status(failure.status).json({
      error: failure.message,
      code: failure.code,
    });
  }

  app.get('/api/skills/installed', asyncHandler(async (req, res) => {
    const gate = await enforceEndpointGate(
      req,
      res,
      'skills-lifecycle',
      60,
      'Skill lifecycle rate limit reached. Please wait a moment.',
    );
    if (!gate) return;

    try {
      const registry = await getCallerSkillRegistryAsync(gate.caller.key);
      res.json({
        ok: true,
        ownerKey: gate.caller.key,
        skills: registry.listInstalled(),
      });
    } catch (err) {
      handleSkillApiError(res, err);
    }
  }));

  app.post('/api/skills/install', jsonSmall, asyncHandler(async (req, res) => {
    const gate = await enforceEndpointGate(
      req,
      res,
      'skills-lifecycle',
      30,
      'Skill installation rate limit reached. Please wait a moment.',
    );
    if (!gate) return;

    try {
      assertNoSpoofedSkillOwner(req, gate.caller.key);
      const registry = await getCallerSkillRegistryAsync(gate.caller.key);
      const enableImmediately = req.body?.enabled !== false;
      const entry = registry.install(
        {
          id: typeof req.body?.id === 'string' ? req.body.id : undefined,
          name: typeof req.body?.name === 'string' ? req.body.name : '',
          description: typeof req.body?.description === 'string' ? req.body.description : undefined,
          version: typeof req.body?.version === 'string' ? req.body.version : undefined,
          author: typeof req.body?.author === 'string' ? req.body.author : undefined,
          category: req.body?.category,
          permissions: Array.isArray(req.body?.permissions) ? req.body.permissions : undefined,
          content: typeof req.body?.content === 'string' ? req.body.content : '',
          sourceUrl: typeof req.body?.sourceUrl === 'string' ? req.body.sourceUrl : '',
          expectedIntegrityHash:
            typeof req.body?.expectedIntegrityHash === 'string'
              ? req.body.expectedIntegrityHash
              : undefined,
        },
        enableImmediately,
      );
      await registry.persistToCloud();
      res.json({ ok: true, skill: entry });
    } catch (err) {
      handleSkillApiError(res, err);
    }
  }));

  app.patch('/api/skills/:id/state', jsonSmall, asyncHandler(async (req, res) => {
    const gate = await enforceEndpointGate(
      req,
      res,
      'skills-lifecycle',
      30,
      'Skill state update rate limit reached. Please wait a moment.',
    );
    if (!gate) return;

    try {
      assertNoSpoofedSkillOwner(req, gate.caller.key);
      if (typeof req.body?.enabled !== 'boolean') {
        res.status(400).json({
          error: 'enabled boolean field is required.',
          code: 'INVALID_SKILL_STATE',
        });
        return;
      }
      const registry = await getCallerSkillRegistryAsync(gate.caller.key);
      const updated = registry.setEnabled(
        req.params.id,
        req.body.enabled,
        extractSkillConcurrencyExpectation(req),
      );
      await registry.persistToCloud();
      res.json({ ok: true, skill: updated });
    } catch (err) {
      handleSkillApiError(res, err);
    }
  }));

  app.put('/api/skills/:id', jsonSmall, asyncHandler(async (req, res) => {
    const gate = await enforceEndpointGate(
      req,
      res,
      'skills-lifecycle',
      30,
      'Skill update rate limit reached. Please wait a moment.',
    );
    if (!gate) return;

    try {
      assertNoSpoofedSkillOwner(req, gate.caller.key);
      const version = typeof req.body?.version === 'string' ? req.body.version.trim() : '';
      const content = typeof req.body?.content === 'string' ? req.body.content : '';
      if (!version || !content) {
        res.status(400).json({
          error: 'Both version and content are required when updating a skill.',
          code: 'INVALID_SKILL_UPDATE',
        });
        return;
      }
      const permissions = Array.isArray(req.body?.permissions)
        ? (req.body.permissions as SkillPermission[])
        : undefined;
      const expectedIntegrityHash =
        typeof req.body?.expectedIntegrityHash === 'string'
          ? req.body.expectedIntegrityHash
          : undefined;
      const registry = await getCallerSkillRegistryAsync(gate.caller.key);
      const updated = registry.update(
        req.params.id,
        {
          version,
          content,
          permissions,
          expectedIntegrityHash,
        },
        extractSkillConcurrencyExpectation(req),
      );
      await registry.persistToCloud();
      res.json({ ok: true, skill: updated });
    } catch (err) {
      handleSkillApiError(res, err);
    }
  }));

  app.post('/api/skills/:id/rollback', jsonSmall, asyncHandler(async (req, res) => {
    const gate = await enforceEndpointGate(
      req,
      res,
      'skills-lifecycle',
      30,
      'Skill rollback rate limit reached. Please wait a moment.',
    );
    if (!gate) return;

    try {
      assertNoSpoofedSkillOwner(req, gate.caller.key);
      const registry = await getCallerSkillRegistryAsync(gate.caller.key);
      const restored = registry.rollback(
        req.params.id,
        extractSkillConcurrencyExpectation(req),
      );
      await registry.persistToCloud();
      res.json({ ok: true, skill: restored });
    } catch (err) {
      handleSkillApiError(res, err);
    }
  }));

  app.delete('/api/skills/:id', jsonSmall, asyncHandler(async (req, res) => {
    const gate = await enforceEndpointGate(
      req,
      res,
      'skills-lifecycle',
      30,
      'Skill uninstall rate limit reached. Please wait a moment.',
    );
    if (!gate) return;

    try {
      assertNoSpoofedSkillOwner(req, gate.caller.key);
      const registry = await getCallerSkillRegistryAsync(gate.caller.key);
      const removed = registry.uninstall(
        req.params.id,
        extractSkillConcurrencyExpectation(req),
      );
      await registry.persistToCloud();
      if (!removed) {
        res.status(404).json({
          error: `Skill "${req.params.id}" is not installed.`,
          code: 'SKILL_NOT_FOUND',
        });
        return;
      }
      res.json({ ok: true, id: req.params.id, uninstalled: true });
    } catch (err) {
      handleSkillApiError(res, err);
    }
  }));

  // ==========================================================================
  // UNIFIED MULTI-STUDIO COMMAND CENTRE ENDPOINTS (SECTIONS 5, 6, 7, 8, 9)
  // ==========================================================================

  function handleStudioApiError(res: express.Response, err: unknown): void {
    if (res.headersSent) return;
    if (err instanceof CloudStorageUnavailableError) {
      res.status(err.httpStatus).json({
        error: err.message,
        code: err.code,
      });
      return;
    }
    if (err instanceof TaskPersistenceError) {
      res.status(err.httpStatus).json({
        error: err.message,
        code: err.code,
      });
      return;
    }
    if (err instanceof MediaStorageUnavailableError) {
      res.status(err.status).json({
        error: err.message,
        code: err.code,
      });
      return;
    }
    if (err instanceof StudioValidationError) {
      res.status(err.httpStatus).json({
        error: err.message,
        code: err.code,
      });
      return;
    }
    if (err instanceof TaskValidationError) {
      res.status(err.httpStatus).json({
        error: err.message,
        code: err.code,
      });
      return;
    }
    if (err instanceof EngineeringValidationError) {
      res.status(err.httpStatus).json({
        error: err.message,
        code: err.code,
      });
      return;
    }
    const failure = getUnexpectedApiError(err, 'STUDIO_REQUEST_FAILED');
    res.status(failure.status).json({
      error: failure.message,
      code: failure.code,
    });
  }

  // 1. AI Tools Discovery Studio
  app.get('/api/studios/discovery/tools', asyncHandler(async (req, res) => {
    const gate = await enforceEndpointGate(
      req,
      res,
      'studios-discovery',
      60,
      'Discovery Studio rate limit reached. Please wait a moment.',
      { allowGuest: true },
    );
    if (!gate) return;

    const query = typeof req.query.query === 'string' ? req.query.query.trim().slice(0, 200) : undefined;
    const category = typeof req.query.category === 'string' ? req.query.category.trim() : undefined;
    const rawPricing = typeof req.query.pricingFilter === 'string' ? req.query.pricingFilter.trim() : 'all';
    const pricingFilter: 'all' | 'free_only' | 'open_source_only' | 'freemium_or_free' =
      rawPricing === 'free_only' ||
      rawPricing === 'open_source_only' ||
      rawPricing === 'freemium_or_free'
        ? rawPricing
        : 'all';
    const platform = typeof req.query.platform === 'string' ? req.query.platform.trim().slice(0, 80) : undefined;

    const payload = searchAndRecommendAiTools({
      query,
      category,
      pricingFilter,
      platform,
    });
    res.json({ ok: true, ...payload });
  }));

  app.get('/api/studios/discovery/tools/:toolId/ranking', asyncHandler(async (req, res) => {
    const gate = await enforceEndpointGate(
      req,
      res,
      'studios-discovery',
      60,
      'Discovery Studio rate limit reached. Please wait a moment.',
      { allowGuest: true },
    );
    if (!gate) return;

    const ranking = getToolCommunityRanking(req.params.toolId);
    res.json({ ok: true, ranking });
  }));

  app.post('/api/studios/discovery/tools/:toolId/vote', jsonSmall, asyncHandler(async (req, res) => {
    const gate = await enforceEndpointGate(
      req,
      res,
      'studios-discovery-vote',
      25,
      'Tool voting rate limit reached. Please wait a moment.',
    );
    if (!gate) return;

    try {
      await hydrateStudioStateForCallerFromCloud(gate.caller.key);
      const ranking = submitToolTierVote({
        callerKey: gate.caller.key,
        toolId: req.params.toolId,
        tier: typeof req.body?.tier === 'string' ? req.body.tier : '',
        rationale: typeof req.body?.rationale === 'string' ? req.body.rationale : undefined,
      });
      await persistStudioStateForCallerToCloud(gate.caller.key);
      res.json({ ok: true, ranking });
    } catch (err) {
      handleStudioApiError(res, err);
    }
  }));

  app.post('/api/studios/discovery/tools/:toolId/review', jsonSmall, asyncHandler(async (req, res) => {
    const gate = await enforceEndpointGate(
      req,
      res,
      'studios-discovery-review',
      15,
      'Tool review rate limit reached. Please wait a moment.',
    );
    if (!gate) return;

    try {
      await hydrateStudioStateForCallerFromCloud(gate.caller.key);
      const outcome = submitToolReview({
        callerKey: gate.caller.key,
        toolId: req.params.toolId,
        rating: Number(req.body?.rating),
        pros: typeof req.body?.pros === 'string' ? req.body.pros : undefined,
        cons: typeof req.body?.cons === 'string' ? req.body.cons : undefined,
        useCase: typeof req.body?.useCase === 'string' ? req.body.useCase : undefined,
        body: typeof req.body?.body === 'string' ? req.body.body : '',
      });
      await persistStudioStateForCallerToCloud(gate.caller.key);
      res.json({ ok: true, ...outcome });
    } catch (err) {
      handleStudioApiError(res, err);
    }
  }));

  app.get('/api/studios/discovery/github', asyncHandler(async (req, res) => {
    const gate = await enforceEndpointGate(
      req,
      res,
      'studios-github',
      20,
      'GitHub intelligence rate limit reached. Please wait a moment.',
      { allowGuest: true },
    );
    if (!gate) return;

    const repo = typeof req.query.repo === 'string' ? req.query.repo.trim() : '';
    const guard = createRequestAbortGuard(res, 10_000);
    try {
      const intelligence = await fetchGitHubRepoIntelligence(repo, {
        signal: guard.signal,
      });
      if (!guard.clientAborted() && !res.headersSent) {
        res.json({ ok: true, intelligence });
      }
    } catch (err) {
      if (guard.clientAborted()) return;
      handleStudioApiError(res, err);
    } finally {
      guard.cleanup();
    }
  }));

  // 2. Creative Studio (Marketing, Development & Visual Studios)
  app.post('/api/studios/creative/brand-profile', jsonSmall, asyncHandler(async (req, res) => {
    const gate = await enforceEndpointGate(
      req,
      res,
      'studios-creative',
      25,
      'Creative Studio rate limit reached. Please wait a moment.',
    );
    if (!gate) return;

    const guard = createRequestAbortGuard(res, timeouts.fetchUrlMs);
    try {
      const brandProfile = await extractApprovedBrandProfile({
        callerKey: gate.caller.key,
        brandName: typeof req.body?.brandName === 'string' ? req.body.brandName : undefined,
        url: typeof req.body?.url === 'string' ? req.body.url : undefined,
        userApprovedExternalFetch: req.body?.userApprovedExternalFetch === true,
        manualBrandNotes:
          typeof req.body?.manualBrandNotes === 'string' ? req.body.manualBrandNotes : undefined,
        targetAudienceHint:
          typeof req.body?.targetAudienceHint === 'string' ? req.body.targetAudienceHint : undefined,
        fetchTextFn: deps.safeFetchText,
        signal: guard.signal,
      });
      if (!guard.clientAborted() && !res.headersSent) {
        res.json({ ok: true, brandProfile });
      }
    } catch (err) {
      if (guard.clientAborted()) return;
      handleStudioApiError(res, err);
    } finally {
      guard.cleanup();
    }
  }));

  app.post('/api/studios/creative/marketing-campaign', jsonSmall, asyncHandler(async (req, res) => {
    const gate = await enforceEndpointGate(
      req,
      res,
      'studios-creative',
      30,
      'Creative Studio rate limit reached. Please wait a moment.',
    );
    if (!gate) return;

    try {
      const rawProfile = req.body?.brandProfile;
      if (!rawProfile || typeof rawProfile !== 'object') {
        res.status(400).json({
          error: 'brandProfile object is required to generate marketing assets.',
          code: 'BRAND_PROFILE_REQUIRED',
        });
        return;
      }
      const campaign = generateMarketingCampaignAssets({
        brandProfile: rawProfile,
        campaignGoal: typeof req.body?.campaignGoal === 'string' ? req.body.campaignGoal : '',
        productOffer: typeof req.body?.productOffer === 'string' ? req.body.productOffer : '',
        formats: Array.isArray(req.body?.formats) ? req.body.formats : undefined,
      });
      res.json({ ok: true, campaign });
    } catch (err) {
      handleStudioApiError(res, err);
    }
  }));

  app.get('/api/studios/creative/projects', asyncHandler(async (req, res) => {
    const gate = await enforceEndpointGate(
      req,
      res,
      'studios-creative',
      60,
      'Creative Studio rate limit reached. Please wait a moment.',
    );
    if (!gate) return;

    try {
      await hydrateStudioStateForCallerFromCloud(gate.caller.key);
      const projects = listCreativeProjects(gate.caller.key);
      res.json({ ok: true, projects });
    } catch (err) {
      handleStudioApiError(res, err);
    }
  }));

  app.post('/api/studios/creative/projects', jsonSmall, asyncHandler(async (req, res) => {
    const gate = await enforceEndpointGate(
      req,
      res,
      'studios-creative',
      30,
      'Creative Studio rate limit reached. Please wait a moment.',
    );
    if (!gate) return;

    try {
      await hydrateStudioStateForCallerFromCloud(gate.caller.key);
      const project = generateAndSaveDevelopmentProject({
        callerKey: gate.caller.key,
        projectId: typeof req.body?.projectId === 'string' ? req.body.projectId : undefined,
        title: typeof req.body?.title === 'string' ? req.body.title : undefined,
        prompt: typeof req.body?.prompt === 'string' ? req.body.prompt : '',
        projectType: typeof req.body?.projectType === 'string' ? req.body.projectType : undefined,
        targetStack: typeof req.body?.targetStack === 'string' ? req.body.targetStack : undefined,
        customHtml: typeof req.body?.customHtml === 'string' ? req.body.customHtml : undefined,
        customCss: typeof req.body?.customCss === 'string' ? req.body.customCss : undefined,
        customJs: typeof req.body?.customJs === 'string' ? req.body.customJs : undefined,
      });
      await persistStudioStateForCallerToCloud(gate.caller.key);
      res.json({ ok: true, project });
    } catch (err) {
      handleStudioApiError(res, err);
    }
  }));

  app.post('/api/studios/creative/visual-board', jsonSmall, asyncHandler(async (req, res) => {
    const gate = await enforceEndpointGate(
      req,
      res,
      'studios-creative',
      30,
      'Creative Studio rate limit reached. Please wait a moment.',
    );
    if (!gate) return;

    try {
      const board = createVisualStudioBoard({
        title: typeof req.body?.title === 'string' ? req.body.title : '',
        creativeDirection:
          typeof req.body?.creativeDirection === 'string' ? req.body.creativeDirection : '',
        aspectRatio: typeof req.body?.aspectRatio === 'string' ? req.body.aspectRatio : undefined,
        stylePreset: typeof req.body?.stylePreset === 'string' ? req.body.stylePreset : undefined,
      });
      res.json({ ok: true, board });
    } catch (err) {
      handleStudioApiError(res, err);
    }
  }));

  // 3. Automation Studio (Backed by Unified IntelligenceOrchestrator)
  app.post('/api/studios/automation/compile', jsonSmall, asyncHandler(async (req, res) => {
    const gate = await enforceEndpointGate(
      req,
      res,
      'studios-automation',
      30,
      'Automation Studio rate limit reached. Please wait a moment.',
    );
    if (!gate) return;

    const guard = createRequestAbortGuard(res, timeouts.chatNormalMs);
    try {
      await hydrateTaskStoreForCallerFromCloud(gate.caller.key);
      const workflow = await compileAndPlanAutomationWorkflow({
        callerKey: gate.caller.key,
        threadId: typeof req.body?.threadId === 'string' ? req.body.threadId : undefined,
        naturalLanguagePrompt: typeof req.body?.prompt === 'string' ? req.body.prompt : '',
        customSteps: Array.isArray(req.body?.steps) ? req.body.steps : undefined,
        autoExecuteSafeSteps: req.body?.autoExecuteSafeSteps !== false,
        parentSignal: guard.signal,
      });
      await persistTaskStoreForCallerToCloud(gate.caller.key);
      if (!guard.clientAborted() && !res.headersSent) {
        res.json({ ok: true, workflow });
      }
    } catch (err) {
      if (guard.clientAborted()) return;
      handleStudioApiError(res, err);
    } finally {
      guard.cleanup();
    }
  }));

  app.get('/api/studios/automation/workflows/:taskId', asyncHandler(async (req, res) => {
    const gate = await enforceEndpointGate(
      req,
      res,
      'studios-automation',
      60,
      'Automation Studio rate limit reached. Please wait a moment.',
    );
    if (!gate) return;

    try {
      await hydrateTaskStoreForCallerFromCloud(gate.caller.key);
      const threadId =
        typeof req.query.threadId === 'string' && req.query.threadId.trim()
          ? req.query.threadId.trim().slice(0, 128)
          : undefined;
      const plan = getTaskPlan(req.params.taskId, threadId, gate.caller.key);
      if (!plan) {
        res.status(403).json({
          error: 'Access denied: workflow does not belong to this caller.',
          code: 'WORKFLOW_ACCESS_DENIED',
        });
        return;
      }
      const workflow = buildWorkflowBlueprintFromTaskPlan(plan);
      res.json({ ok: true, workflow });
    } catch (err) {
      handleStudioApiError(res, err);
    }
  }));

  // 4. Learning Studio (Memory Palace, SM-2 Flashcards, Skill Challenges, Habits, Box Breathing)
  app.get('/api/studios/learning/snapshot', asyncHandler(async (req, res) => {
    const gate = await enforceEndpointGate(
      req,
      res,
      'studios-learning',
      60,
      'Learning Studio rate limit reached. Please wait a moment.',
    );
    if (!gate) return;

    try {
      await hydrateStudioStateForCallerFromCloud(gate.caller.key);
      const snapshot = getLearningStudioSnapshot(gate.caller.key);
      res.json({ ok: true, ...snapshot });
    } catch (err) {
      handleStudioApiError(res, err);
    }
  }));

  app.post('/api/studios/learning/memory-palace', jsonSmall, asyncHandler(async (req, res) => {
    const gate = await enforceEndpointGate(
      req,
      res,
      'studios-learning',
      30,
      'Learning Studio rate limit reached. Please wait a moment.',
    );
    if (!gate) return;

    try {
      await hydrateStudioStateForCallerFromCloud(gate.caller.key);
      const palace = createMemoryPalaceExercise({
        callerKey: gate.caller.key,
        title: typeof req.body?.title === 'string' ? req.body.title : undefined,
        topic: typeof req.body?.topic === 'string' ? req.body.topic : '',
        concepts: Array.isArray(req.body?.concepts) ? req.body.concepts : undefined,
      });
      await persistStudioStateForCallerToCloud(gate.caller.key);
      res.json({ ok: true, palace });
    } catch (err) {
      handleStudioApiError(res, err);
    }
  }));

  app.post('/api/studios/learning/memory-palace/:palaceId/evaluate', jsonSmall, asyncHandler(async (req, res) => {
    const gate = await enforceEndpointGate(
      req,
      res,
      'studios-learning',
      30,
      'Learning Studio rate limit reached. Please wait a moment.',
    );
    if (!gate) return;

    try {
      await hydrateStudioStateForCallerFromCloud(gate.caller.key);
      const evaluation = evaluateMemoryPalaceRecall({
        callerKey: gate.caller.key,
        palaceId: req.params.palaceId,
        answersByLocusId:
          req.body?.answersByLocusId && typeof req.body.answersByLocusId === 'object'
            ? (req.body.answersByLocusId as Record<string, string>)
            : {},
      });
      await persistStudioStateForCallerToCloud(gate.caller.key);
      res.json({ ok: true, ...evaluation });
    } catch (err) {
      handleStudioApiError(res, err);
    }
  }));

  app.post('/api/studios/learning/flashcards', jsonSmall, asyncHandler(async (req, res) => {
    const gate = await enforceEndpointGate(
      req,
      res,
      'studios-learning',
      45,
      'Learning Studio rate limit reached. Please wait a moment.',
    );
    if (!gate) return;

    try {
      await hydrateStudioStateForCallerFromCloud(gate.caller.key);
      const card = createSpacedRepetitionCard({
        callerKey: gate.caller.key,
        deckTopic: typeof req.body?.deckTopic === 'string' ? req.body.deckTopic : '',
        frontPrompt: typeof req.body?.frontPrompt === 'string' ? req.body.frontPrompt : '',
        backAnswer: typeof req.body?.backAnswer === 'string' ? req.body.backAnswer : '',
      });
      await persistStudioStateForCallerToCloud(gate.caller.key);
      res.json({ ok: true, card });
    } catch (err) {
      handleStudioApiError(res, err);
    }
  }));

  app.post('/api/studios/learning/flashcards/:cardId/review', jsonSmall, asyncHandler(async (req, res) => {
    const gate = await enforceEndpointGate(
      req,
      res,
      'studios-learning',
      60,
      'Learning Studio rate limit reached. Please wait a moment.',
    );
    if (!gate) return;

    try {
      await hydrateStudioStateForCallerFromCloud(gate.caller.key);
      const card = reviewSpacedRepetitionCard({
        callerKey: gate.caller.key,
        cardId: req.params.cardId,
        quality: Number(req.body?.quality),
      });
      await persistStudioStateForCallerToCloud(gate.caller.key);
      res.json({ ok: true, card });
    } catch (err) {
      handleStudioApiError(res, err);
    }
  }));

  app.post('/api/studios/learning/skill-challenge', jsonSmall, asyncHandler(async (req, res) => {
    const gate = await enforceEndpointGate(
      req,
      res,
      'studios-learning',
      30,
      'Learning Studio rate limit reached. Please wait a moment.',
    );
    if (!gate) return;

    try {
      await hydrateStudioStateForCallerFromCloud(gate.caller.key);
      const challenge = generateSkillLearningChallenge({
        callerKey: gate.caller.key,
        skillName: typeof req.body?.skillName === 'string' ? req.body.skillName : '',
        currentLevel: typeof req.body?.currentLevel === 'string' ? req.body.currentLevel : undefined,
        weeklyHoursAvailable: Number(req.body?.weeklyHoursAvailable),
        learningGoal: typeof req.body?.learningGoal === 'string' ? req.body.learningGoal : undefined,
      });
      await persistStudioStateForCallerToCloud(gate.caller.key);
      res.json({ ok: true, challenge });
    } catch (err) {
      handleStudioApiError(res, err);
    }
  }));

  app.post('/api/studios/learning/habits/checkin', jsonSmall, asyncHandler(async (req, res) => {
    const gate = await enforceEndpointGate(
      req,
      res,
      'studios-learning',
      45,
      'Learning Studio rate limit reached. Please wait a moment.',
    );
    if (!gate) return;

    try {
      await hydrateStudioStateForCallerFromCloud(gate.caller.key);
      const habit = recordHabitCheckIn({
        callerKey: gate.caller.key,
        habitId: typeof req.body?.habitId === 'string' ? req.body.habitId : undefined,
        name: typeof req.body?.name === 'string' ? req.body.name : '',
        category: req.body?.category,
        targetFrequency: req.body?.targetFrequency,
        dateIso: typeof req.body?.dateIso === 'string' ? req.body.dateIso : undefined,
      });
      await persistStudioStateForCallerToCloud(gate.caller.key);
      res.json({ ok: true, habit });
    } catch (err) {
      handleStudioApiError(res, err);
    }
  }));

  // 5. Trading & Financial Research Studio (Paper Trading & Historical Backtesting Only)
  app.get('/api/studios/trading/overview', asyncHandler(async (req, res) => {
    const gate = await enforceEndpointGate(
      req,
      res,
      'studios-trading',
      60,
      'Trading Studio rate limit reached. Please wait a moment.',
      { allowGuest: true },
    );
    if (!gate) return;

    try {
      const storageStatus = getCloudStorageStatus();
      if (gate.caller.isAuthenticated && storageStatus.persistentAvailable) {
        await hydrateStudioStateForCallerFromCloud(gate.caller.key);
      }

      const datasets = Object.values(VERIFIED_HISTORICAL_DATASETS).map((d) => ({
        symbol: d.symbol,
        name: d.name,
        assetClass: d.assetClass,
        timeframe: d.timeframe,
        datasetSource: d.datasetSource,
        periodStart: d.periodStart,
        periodEnd: d.periodEnd,
        isLiveFeed: d.isLiveFeed,
        provenanceNotice: d.provenanceNotice,
        candleCount: d.candles.length,
        latestClose: d.candles[d.candles.length - 1]?.close ?? null,
      }));

      const account =
        gate.caller.isAuthenticated && storageStatus.persistentAvailable
          ? getPaperTradingAccount(gate.caller.key)
          : {
              callerKey: 'guest',
              initialCashUsd: 100_000,
              cashBalanceUsd: 100_000,
              equityUsd: 100_000,
              realizedPnlUsd: 0,
              unrealizedPnlUsd: 0,
              positions: {},
              trades: [],
              updatedAt: Date.now(),
            };
      res.json({
        ok: true,
        simulationModeOnly: true,
        liveTradingAllowed: false,
        openSourceEnginesAudit: OPEN_SOURCE_TRADING_ENGINES,
        datasets,
        paperAccount: account,
      });
    } catch (err) {
      handleStudioApiError(res, err);
    }
  }));

  app.post('/api/studios/trading/indicators', jsonSmall, asyncHandler(async (req, res) => {
    const gate = await enforceEndpointGate(
      req,
      res,
      'studios-trading',
      45,
      'Trading Studio rate limit reached. Please wait a moment.',
    );
    if (!gate) return;

    try {
      const analysis = computeTechnicalIndicatorsAndRisk({
        symbol: typeof req.body?.symbol === 'string' ? req.body.symbol : '',
        customCandles: Array.isArray(req.body?.customCandles) ? req.body.customCandles : undefined,
      });
      res.json({ ok: true, analysis });
    } catch (err) {
      handleStudioApiError(res, err);
    }
  }));

  app.post('/api/studios/trading/backtest', jsonSmall, asyncHandler(async (req, res) => {
    const gate = await enforceEndpointGate(
      req,
      res,
      'studios-trading',
      30,
      'Trading Studio rate limit reached. Please wait a moment.',
    );
    if (!gate) return;

    try {
      const backtest = runHistoricalStrategyBacktest({
        symbol: typeof req.body?.symbol === 'string' ? req.body.symbol : undefined,
        strategyType: req.body?.strategyType,
        fastPeriod: Number(req.body?.fastPeriod),
        slowPeriod: Number(req.body?.slowPeriod),
        initialCapitalUsd: Number(req.body?.initialCapitalUsd),
        feeBps: req.body?.feeBps !== undefined ? Number(req.body.feeBps) : undefined,
        slippageBps: req.body?.slippageBps !== undefined ? Number(req.body.slippageBps) : undefined,
        customCandles: Array.isArray(req.body?.customCandles) ? req.body.customCandles : undefined,
      });
      res.json({ ok: true, backtest });
    } catch (err) {
      handleStudioApiError(res, err);
    }
  }));

  app.post('/api/studios/trading/paper/order', jsonSmall, asyncHandler(async (req, res) => {
    const gate = await enforceEndpointGate(
      req,
      res,
      'studios-trading-order',
      30,
      'Paper trading order rate limit reached. Please wait a moment.',
    );
    if (!gate) return;

    try {
      await hydrateStudioStateForCallerFromCloud(gate.caller.key);
      const outcome = submitPaperTradingOrder({
        callerKey: gate.caller.key,
        symbol: typeof req.body?.symbol === 'string' ? req.body.symbol : '',
        side: req.body?.side,
        quantity: Number(req.body?.quantity),
        referencePrice:
          req.body?.referencePrice !== undefined ? Number(req.body.referencePrice) : undefined,
        feeBps: req.body?.feeBps !== undefined ? Number(req.body.feeBps) : undefined,
        slippageBps: req.body?.slippageBps !== undefined ? Number(req.body.slippageBps) : undefined,
        executionMode: typeof req.body?.executionMode === 'string' ? req.body.executionMode : undefined,
        realMoney: req.body?.realMoney === true,
        brokerApiKey: typeof req.body?.brokerApiKey === 'string' ? req.body.brokerApiKey : undefined,
        exchangeSecret:
          typeof req.body?.exchangeSecret === 'string' ? req.body.exchangeSecret : undefined,
      });
      await persistStudioStateForCallerToCloud(gate.caller.key);
      res.json({ ok: true, ...outcome });
    } catch (err) {
      handleStudioApiError(res, err);
    }
  }));

  app.post('/api/studios/trading/paper/reset', jsonSmall, asyncHandler(async (req, res) => {
    const gate = await enforceEndpointGate(
      req,
      res,
      'studios-trading-order',
      15,
      'Paper trading reset rate limit reached. Please wait a moment.',
    );
    if (!gate) return;

    try {
      await hydrateStudioStateForCallerFromCloud(gate.caller.key);
      const account = resetPaperTradingAccount(gate.caller.key);
      await persistStudioStateForCallerToCloud(gate.caller.key);
      res.json({ ok: true, account });
    } catch (err) {
      handleStudioApiError(res, err);
    }
  }));

  // ==========================================================================
  // 6. REVERSE ENGINEERING, AUTONOMOUS ENGINEERING & CONTINUOUS IMPROVEMENT
  // ==========================================================================

  app.get('/api/studios/engineering/capabilities', asyncHandler(async (req, res) => {
    const gate = await enforceEndpointGate(
      req,
      res,
      'studios-engineering',
      60,
      'Engineering Studio rate limit reached. Please wait a moment.',
      { allowGuest: true },
    );
    if (!gate) return;

    const matrix = getCapabilityHonestyMatrix();
    const canReadCallerState =
      gate.caller.isAuthenticated && matrix.storageHealth.status !== 'unavailable';
    if (canReadCallerState) {
      await hydrateEngineeringCallerFromCloud(gate.caller.key);
    }
    res.json({
      ok: true,
      ...matrix,
      quotaUsage: canReadCallerState ? getCallerQuotaUsage(gate.caller.key) : null,
      auditTrail: canReadCallerState ? listEngineeringAuditTrail(gate.caller.key) : [],
      sampleRepositories: PERMITTED_SAMPLE_REPOSITORIES.map((r) => ({
        repoId: r.repoId,
        name: r.name,
        license: r.license,
        authorizationScope: r.authorizationScope,
        description: r.description,
        fileCount: r.files.length,
      })),
      recentAnalyses: canReadCallerState ? listReverseEngineeringAnalyses(gate.caller.key) : [],
      isolatedWorkspaces: canReadCallerState ? listIsolatedWorkspaces(gate.caller.key) : [],
      improvementProposals: canReadCallerState
        ? listContinuousImprovementProposals(gate.caller.key)
        : [],
    });
  }));

  app.post('/api/studios/engineering/reverse-engineer', jsonChat, asyncHandler(async (req, res) => {
    const gate = await enforceEndpointGate(
      req,
      res,
      'studios-engineering',
      25,
      'Reverse engineering rate limit reached. Please wait a moment.',
    );
    if (!gate) return;

    const guard = createRequestAbortGuard(res, timeouts.fetchUrlMs);
    try {
      await hydrateEngineeringCallerFromCloud(gate.caller.key);
      const rawType =
        typeof req.body?.materialType === 'string' ? req.body.materialType.trim() : 'source_repository';
      const allowedMaterialTypes = new Set<ReverseEngineeringMaterialType>([
        'public_website',
        'source_repository',
        'project_archive',
        'source_files',
        'api_documentation',
        'product_interface',
        'screenshot',
        'system_specification',
        'database_schema',
        'architecture_diagram',
        'technical_document',
      ]);
      const materialType: ReverseEngineeringMaterialType = allowedMaterialTypes.has(
        rawType as ReverseEngineeringMaterialType,
      )
        ? (rawType as ReverseEngineeringMaterialType)
        : 'source_repository';

      const report = await analyzeAuthorizedTechnicalMaterial({
        callerKey: gate.caller.key,
        targetName: typeof req.body?.targetName === 'string' ? req.body.targetName : undefined,
        materialType,
        authorizationConfirmed: req.body?.authorizationConfirmed === true,
        sampleRepoId:
          typeof req.body?.sampleRepoId === 'string' ? req.body.sampleRepoId.trim() : undefined,
        githubRepoUrl:
          typeof req.body?.githubRepoUrl === 'string' ? req.body.githubRepoUrl.trim() : undefined,
        branchOrCommitRef:
          typeof req.body?.branchOrCommitRef === 'string'
            ? req.body.branchOrCommitRef.trim()
            : undefined,
        zipArchiveBase64:
          typeof req.body?.zipArchiveBase64 === 'string'
            ? req.body.zipArchiveBase64.trim()
            : undefined,
        zipArchiveName:
          typeof req.body?.zipArchiveName === 'string'
            ? req.body.zipArchiveName.trim()
            : undefined,
        files: Array.isArray(req.body?.files) ? req.body.files : undefined,
        publicWebsiteUrl:
          typeof req.body?.publicWebsiteUrl === 'string' ? req.body.publicWebsiteUrl : undefined,
        rawSpecificationText:
          typeof req.body?.rawSpecificationText === 'string'
            ? req.body.rawSpecificationText
            : undefined,
        fetchTextFn: deps.safeFetchText,
        signal: guard.signal,
      });

      await persistEngineeringCallerToCloud(gate.caller.key);
      if (!guard.clientAborted() && !res.headersSent) {
        res.json({ ok: true, report });
      }
    } catch (err) {
      if (guard.clientAborted()) return;
      handleStudioApiError(res, err);
    } finally {
      guard.cleanup();
    }
  }));

  app.post('/api/studios/engineering/reimplement', jsonChat, asyncHandler(async (req, res) => {
    const gate = await enforceEndpointGate(
      req,
      res,
      'studios-engineering',
      25,
      'Engineering reimplementation rate limit reached. Please wait a moment.',
    );
    if (!gate) return;

    try {
      await hydrateEngineeringCallerFromCloud(gate.caller.key);
      const analysisId =
        typeof req.body?.analysisId === 'string' ? req.body.analysisId.trim() : '';
      if (!analysisId) {
        res.status(400).json({
          error: 'analysisId is required to create an isolated reimplementation workspace.',
          code: 'ANALYSIS_ID_REQUIRED',
        });
        return;
      }
      const outcome = createIsolatedEngineeringWorkspaceFromAnalysis({
        callerKey: gate.caller.key,
        analysisId,
      });
      await persistEngineeringCallerToCloud(gate.caller.key);
      res.json({ ok: true, ...outcome });
    } catch (err) {
      handleStudioApiError(res, err);
    }
  }));

  app.post(
    '/api/studios/engineering/workspaces/:workspaceId/patches/:patchId/review',
    jsonSmall,
    asyncHandler(async (req, res) => {
      const gate = await enforceEndpointGate(
        req,
        res,
        'studios-engineering',
        30,
        'Patch review rate limit reached. Please wait a moment.',
      );
      if (!gate) return;

      try {
        await hydrateEngineeringCallerFromCloud(gate.caller.key);
        const decision: 'approved' | 'rejected' =
          req.body?.decision === 'rejected' ? 'rejected' : 'approved';
        const workspace = reviewIsolatedWorkspacePatch({
          callerKey: gate.caller.key,
          workspaceId: req.params.workspaceId,
          patchId: req.params.patchId,
          decision,
        });
        await persistEngineeringCallerToCloud(gate.caller.key);
        res.json({ ok: true, workspace });
      } catch (err) {
        handleStudioApiError(res, err);
      }
    }),
  );

  app.post('/api/studios/engineering/product-intelligence', jsonSmall, asyncHandler(async (req, res) => {
    const gate = await enforceEndpointGate(
      req,
      res,
      'studios-engineering',
      30,
      'Product intelligence rate limit reached. Please wait a moment.',
    );
    if (!gate) return;

    try {
      assertPersistentStorageAvailable();
      const matrix = generateProductIntelligenceComparison({
        productIds: Array.isArray(req.body?.productIds) ? req.body.productIds : undefined,
        observationDateIso:
          typeof req.body?.observationDateIso === 'string'
            ? req.body.observationDateIso
            : undefined,
      });
      res.json({ ok: true, matrix });
    } catch (err) {
      handleStudioApiError(res, err);
    }
  }));

  app.post('/api/studios/engineering/capability-selection', jsonSmall, asyncHandler(async (req, res) => {
    const gate = await enforceEndpointGate(
      req,
      res,
      'studios-engineering',
      25,
      'Dynamic capability selection rate limit reached. Please wait a moment.',
    );
    if (!gate) return;

    const guard = createRequestAbortGuard(res, timeouts.chatNormalMs);
    try {
      await hydrateEngineeringCallerFromCloud(gate.caller.key);
      await hydrateTaskStoreForCallerFromCloud(gate.caller.key);
      const selection = await runDynamicCapabilitySelection({
        callerKey: gate.caller.key,
        threadId: typeof req.body?.threadId === 'string' ? req.body.threadId : undefined,
        objective: typeof req.body?.objective === 'string' ? req.body.objective : '',
        executePermittedSafeSteps: req.body?.executePermittedSafeSteps !== false,
        signal: guard.signal,
      });
      await persistTaskStoreForCallerToCloud(gate.caller.key);
      await persistEngineeringCallerToCloud(gate.caller.key);
      if (!guard.clientAborted() && !res.headersSent) {
        res.json({ ok: true, selection });
      }
    } catch (err) {
      if (guard.clientAborted()) return;
      handleStudioApiError(res, err);
    } finally {
      guard.cleanup();
    }
  }));

  app.post('/api/studios/engineering/improvement/audit', jsonSmall, asyncHandler(async (req, res) => {
    const gate = await enforceEndpointGate(
      req,
      res,
      'studios-engineering',
      25,
      'Continuous improvement audit rate limit reached. Please wait a moment.',
    );
    if (!gate) return;

    try {
      await hydrateEngineeringCallerFromCloud(gate.caller.key);
      const rawFocus = typeof req.body?.focusArea === 'string' ? req.body.focusArea : undefined;
      const focusArea =
        rawFocus === 'context_budget_and_routing' ||
        rawFocus === 'security_and_validation' ||
        rawFocus === 'isolated_patch_verification'
          ? rawFocus
          : undefined;
      const workspaceId =
        typeof req.body?.workspaceId === 'string' && req.body.workspaceId.trim()
          ? req.body.workspaceId.trim()
          : undefined;
      const proposal = runContinuousImprovementAudit({
        callerKey: gate.caller.key,
        workspaceId,
        focusArea,
      });
      await persistEngineeringCallerToCloud(gate.caller.key);
      res.json({ ok: true, proposal });
    } catch (err) {
      handleStudioApiError(res, err);
    }
  }));

  app.post(
    '/api/studios/engineering/improvement/:proposalId/approve',
    jsonSmall,
    asyncHandler(async (req, res) => {
      const gate = await enforceEndpointGate(
        req,
        res,
        'studios-engineering',
        25,
        'Continuous improvement approval rate limit reached. Please wait a moment.',
      );
      if (!gate) return;

      try {
        await hydrateEngineeringCallerFromCloud(gate.caller.key);
        const decision: 'approve' | 'reject' =
          req.body?.decision === 'reject' ? 'reject' : 'approve';
        const proposal = await approveOrRejectContinuousImprovement({
          callerKey: gate.caller.key,
          proposalId: req.params.proposalId,
          decision,
          approvalToken:
            typeof req.body?.approvalToken === 'string' ? req.body.approvalToken : undefined,
          reviewerNotes:
            typeof req.body?.reviewerNotes === 'string' ? req.body.reviewerNotes : undefined,
        });
        await persistEngineeringCallerToCloud(gate.caller.key);
        res.json({ ok: true, proposal });
      } catch (err) {
        handleStudioApiError(res, err);
      }
    }),
  );

  app.post(
    '/api/studios/engineering/improvement/:proposalId/rollback',
    jsonSmall,
    asyncHandler(async (req, res) => {
      const gate = await enforceEndpointGate(
        req,
        res,
        'studios-engineering',
        25,
        'Continuous improvement rollback rate limit reached. Please wait a moment.',
      );
      if (!gate) return;

      try {
        await hydrateEngineeringCallerFromCloud(gate.caller.key);
        const proposal = rollbackContinuousImprovementProposal({
          callerKey: gate.caller.key,
          proposalId: req.params.proposalId,
        });
        await persistEngineeringCallerToCloud(gate.caller.key);
        res.json({ ok: true, proposal });
      } catch (err) {
        handleStudioApiError(res, err);
      }
    }),
  );

  app.post('/api/studios/engineering/e2e-demo', jsonSmall, asyncHandler(async (req, res) => {
    const gate = await enforceEndpointGate(
      req,
      res,
      'studios-engineering',
      20,
      'End-to-end engineering demonstration rate limit reached. Please wait a moment.',
    );
    if (!gate) return;

    try {
      await hydrateEngineeringCallerFromCloud(gate.caller.key);
      const workflowReport = await runEndToEndSampleRepositoryDemonstration({
        callerKey: gate.caller.key,
        sampleRepoId:
          typeof req.body?.sampleRepoId === 'string' ? req.body.sampleRepoId : undefined,
      });
      await persistEngineeringCallerToCloud(gate.caller.key);
      res.json({ ok: true, workflowReport });
    } catch (err) {
      handleStudioApiError(res, err);
    }
  }));

  // Ensure unmatched /api/* routes return JSON 404 and never fall through to the SPA catch-all
  app.all('/api/*', (_req, res) => {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  // Clean JSON error middleware for body-parser 413 (Payload Too Large), 400 (Malformed JSON), and async route rejections
  app.use(
    (
      err: Error & { status?: number; statusCode?: number; type?: string; code?: string },
      req: express.Request,
      res: express.Response,
      next: express.NextFunction,
    ) => {
      if (!err) {
        next();
        return;
      }
      if (res.headersSent) {
        next(err);
        return;
      }
      if (err instanceof CloudStorageUnavailableError) {
        res.status(err.httpStatus).json({ error: err.message, code: err.code });
        return;
      }
      if (err instanceof MediaStorageUnavailableError) {
        res.status(err.status).json({ error: err.message, code: err.code });
        return;
      }
      if (err.type === 'entity.too.large' || err.status === 413 || err.statusCode === 413) {
        res.status(413).json({
          error: 'Request payload exceeds the allowed size limit for this endpoint.',
          code: 'PAYLOAD_TOO_LARGE',
        });
        return;
      }
      if (
        err.type === 'entity.parse.failed' ||
        (err instanceof SyntaxError && (err.status === 400 || err.statusCode === 400))
      ) {
        res.status(400).json({
          error: 'Malformed JSON request body.',
          code: 'MALFORMED_JSON',
        });
        return;
      }
      const errorCode = err.code || 'INTERNAL_SERVER_ERROR';
      console.error(
        JSON.stringify({
          severity: 'ERROR',
          event: 'api_request_failed',
          method: req.method,
          path: req.path,
          code: errorCode,
          detail: redactSensitiveSecrets(err.message || 'Unhandled server error').slice(0, 500),
        }),
      );
      const statusCandidate = err.status ?? err.statusCode;
      const status =
        typeof statusCandidate === 'number' && statusCandidate >= 400 && statusCandidate <= 599
          ? statusCandidate
          : 500;
      res.status(status).json({
        error: 'An unexpected server error occurred. Please try again.',
        code: errorCode,
      });
    },
  );

  return app;
}

async function startServer() {
  const app = createApiApp();

  const isCompiledServerBundle = path.basename(__dirname) === 'dist';
  const distPath = isCompiledServerBundle ? __dirname : path.resolve(__dirname, 'dist');
  const isProd =
    process.env.NODE_ENV === 'production' ||
    (process.env.NODE_ENV !== 'development' &&
      isCompiledServerBundle &&
      fs.existsSync(path.join(distPath, 'index.html')));

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, allowedHosts: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Ultron AI server running on http://0.0.0.0:${PORT}`);
  });
}

const isMainModule = Boolean(process.argv[1] && path.resolve(process.argv[1]) === __filename);
if (isMainModule) {
  startServer().catch((err) => {
    console.error(
      'Failed to start Ultron AI server:',
      redactSensitiveSecrets(err instanceof Error ? err.message : String(err)),
    );
    process.exit(1);
  });
}
