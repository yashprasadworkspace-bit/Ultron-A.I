import { createDefaultAdapters } from './adapters.ts';
import {
  type ModelRegistry,
  type ModelRegistryEntry,
  V1_APPROVED_CHAT_MODEL_KEYS,
  V1_APPROVED_CHAT_MODELS,
  buildCapabilityMatrix,
  defaultModelRegistry,
  getTaskCapabilityRequirements,
  makeModelKey,
} from './modelRegistry.ts';
import {
  composeUltronSystemInstruction,
  createStreamingIdentitySanitizer,
  sanitizeUltronIdentity,
} from '../identityKernel.ts';
import {
  type ApprovedModelHealthReport,
  type AuxiliaryTextOperationKind,
  type CapabilityKey,
  type ExecutionTelemetryRecord,
  type LLMProviderAdapter,
  type ModelPerformanceStats,
  type ModelVerificationProbeSummary,
  type ProviderConfigurationState,
  ProviderError,
  type ProviderErrorCode,
  type ProviderHealthSnapshot,
  type ProviderId,
  type ProviderOperationalState,
  type ProviderStreamCallbacks,
  type ProviderStreamResult,
  type RejectedCandidateTrace,
  type RoutingDecisionTrace,
  type TaskKind,
  type UltronWorkloadKind,
  type UnifiedChatRequest,
  resolveEffectiveCapability,
} from './types.ts';

export interface RouteCandidate {
  provider: ProviderId;
  model: string;
  label: string;
  useWebSearch?: boolean;
  lowLatency?: boolean;
  timeoutMs: number;
  fastFailOnRateLimit: boolean;
}

export interface RouteExecutionResult {
  result: ProviderStreamResult;
  label: string;
  isFallback: boolean;
  fallbackUsed: boolean;
  provider: ProviderId;
  model: string;
  requestedModel?: string;
  actualModel?: string;
  attemptedProviders: ProviderId[];
  routingTrace: RoutingDecisionTrace;
}

export interface SelectCandidatesOptions {
  hasImageAttachments?: boolean;
  hasAudioAttachments?: boolean;
  hasDocumentAttachments?: boolean;
  preferProvider?: ProviderId;
  preferModel?: string;
  excludeProviders?: ProviderId[];
  requireGroundedSearch?: boolean;
  preferGroundedSearch?: boolean;
  requireStructuredOutput?: boolean;
  estimatedInputTokens?: number;
  requiredOutputTokens?: number;
}

export interface ExecuteTaskOptions extends ProviderStreamCallbacks {
  enableWebGrounding?: boolean;
  requireGroundedSearch?: boolean;
  preferGroundedSearch?: boolean;
  requireImageInput?: boolean;
  lowLatency?: boolean;
  preferProvider?: ProviderId;
  preferModel?: string;
  excludeProviders?: ProviderId[];
  estimatedInputTokens?: number;
  requiredOutputTokens?: number;
  timeoutMs?: number;
  parentSignal?: AbortSignal;
  onBeforeRetryOrFallback?: () => void;
}

export interface ModelRouterConstructorOptions {
  adapters?: Record<ProviderId, LLMProviderAdapter>;
  registry?: ModelRegistry;
  now?: () => number;
  retryBackoffsMs?: number[];
  /**
   * Authoritative chat/text allowlist of `${providerId}::${modelId}` keys.
   * Defaults to `V1_APPROVED_CHAT_MODEL_KEYS` (exact 4-model V1 lineup).
   * Pass `null` explicitly only in legacy multi-provider adapter tests.
   */
  allowedChatModels?: ReadonlySet<string> | null;
}

export interface AuxiliaryTextExecutionOptions<T = string> {
  parentSignal?: AbortSignal;
  timeoutMs?: number;
  lowLatency?: boolean;
  temperature?: number;
  maxTokens?: number;
  responseMimeType?: 'application/json' | 'text/plain';
  responseSchema?: Record<string, unknown>;
  /**
   * Optional parser/validator for model output. If parsing fails, the router cleanly
   * falls back to the next approved model without poisoning provider health.
   */
  parseOutput?: (rawText: string, provider: ProviderId, model: string) => T;
}

export interface AuxiliaryTextExecutionResult<T = string> {
  data: T;
  rawText: string;
  label: string;
  isFallback: boolean;
  fallbackUsed: boolean;
  provider: ProviderId;
  model: string;
  requestedModel: string;
  actualModel: string;
  attemptedModels: string[];
  routingTrace: RoutingDecisionTrace;
}

interface InternalHealthState {
  consecutiveFailures: number;
  consecutiveNetworkErrors: number;
  recentServerErrorModels: Map<string, number>;
  cooldownUntil: number;
  lastLatencyMs?: number;
  lastErrorCode?: ProviderErrorCode;
  lastErrorAt?: number;
  lastVerifiedAt?: number;
  authFailed: boolean;
}

interface InternalModelHealthState {
  consecutiveFailures: number;
  cooldownUntil: number;
  webSearchCooldownUntil?: number;
  lastLatencyMs?: number;
  lastErrorCode?: ProviderErrorCode;
  lastErrorAt?: number;
  lastVerifiedAt?: number;
  actualModel?: string;
}

const RATE_LIMIT_COOLDOWN_MS = 20_000;
const REPEATED_FAILURE_COOLDOWN_MS = 15_000;
const MODEL_NOT_FOUND_COOLDOWN_MS = 300_000; // 5 minutes model-isolated cooldown
const VERIFICATION_PROBE_CACHE_TTL_MS = 60_000;
const VERIFICATION_PROBE_TIMEOUT_MS = 10_000;
const TELEMETRY_MAX_RECORDS = 500;
const MODEL_HEALTH_MAX_ENTRIES = 200;
const TELEMETRY_FRESHNESS_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const TELEMETRY_MIN_SAMPLES_FOR_ROUTING = 3;

function computeMedian(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 !== 0
    ? sorted[mid]
    : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (ms <= 0) return Promise.resolve(!signal?.aborted);
  if (signal?.aborted) return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve(true);
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Capability-Aware Intelligent Model Router (Stages 3, 5, 6, 7 & 8).
 */
export class ModelRouter {
  private readonly adapters: Record<ProviderId, LLMProviderAdapter>;
  private readonly registry: ModelRegistry;
  private readonly health = new Map<ProviderId, InternalHealthState>();
  private readonly modelHealth = new Map<string, InternalModelHealthState>();
  private readonly telemetry: ExecutionTelemetryRecord[] = [];
  private readonly now: () => number;
  private readonly retryBackoffsMs: number[];
  private readonly allowedChatModels: ReadonlySet<string> | null;
  private lastVerificationSummary: ModelVerificationProbeSummary | null = null;
  private inFlightVerification: Promise<ModelVerificationProbeSummary> | null = null;

  constructor(
    optionsOrAdapters?: ModelRouterConstructorOptions | Record<ProviderId, LLMProviderAdapter>,
    registryArg?: ModelRegistry,
  ) {
    const isOptionsObject =
      optionsOrAdapters &&
      typeof optionsOrAdapters === 'object' &&
      ('adapters' in optionsOrAdapters ||
        'now' in optionsOrAdapters ||
        'retryBackoffsMs' in optionsOrAdapters ||
        'registry' in optionsOrAdapters ||
        'allowedChatModels' in optionsOrAdapters);

    if (isOptionsObject) {
      const opts = optionsOrAdapters as ModelRouterConstructorOptions;
      this.adapters = opts.adapters ?? createDefaultAdapters();
      this.registry = opts.registry ?? registryArg ?? defaultModelRegistry;
      this.now = opts.now ?? (() => Date.now());
      this.retryBackoffsMs = opts.retryBackoffsMs ?? [350, 900];
      this.allowedChatModels =
        opts.allowedChatModels === undefined
          ? V1_APPROVED_CHAT_MODEL_KEYS
          : opts.allowedChatModels;
    } else {
      this.adapters =
        (optionsOrAdapters as Record<ProviderId, LLMProviderAdapter> | undefined) ??
        createDefaultAdapters();
      this.registry = registryArg ?? defaultModelRegistry;
      this.now = () => Date.now();
      this.retryBackoffsMs = [350, 900];
      this.allowedChatModels = V1_APPROVED_CHAT_MODEL_KEYS;
    }

    for (const id of Object.keys(this.adapters) as ProviderId[]) {
      this.health.set(id, {
        consecutiveFailures: 0,
        consecutiveNetworkErrors: 0,
        recentServerErrorModels: new Map(),
        cooldownUntil: 0,
        authFailed: false,
      });
    }
  }

  getRegistry(): ModelRegistry {
    return this.registry;
  }

  getAdapter(id: ProviderId): LLMProviderAdapter {
    return this.adapters[id];
  }

  /**
   * Bounded LRU insertion into `modelHealth` (capped at MODEL_HEALTH_MAX_ENTRIES = 200)
   * so long-running servers never leak memory across dynamic model slugs.
   */
  private setModelHealthEntry(key: string, value: InternalModelHealthState): void {
    if (this.modelHealth.has(key)) {
      this.modelHealth.delete(key);
    } else if (this.modelHealth.size >= MODEL_HEALTH_MAX_ENTRIES) {
      const oldestKey = this.modelHealth.keys().next().value;
      if (oldestKey !== undefined) {
        this.modelHealth.delete(oldestKey);
      }
    }
    this.modelHealth.set(key, value);
  }

  getAllowedChatModelKeys(): ReadonlySet<string> | null {
    return this.allowedChatModels;
  }

  isModelAllowlisted(providerId: ProviderId, modelId: string): boolean {
    if (this.allowedChatModels === null) {
      return true;
    }
    return this.allowedChatModels.has(makeModelKey(providerId, modelId));
  }

  private getActiveChatModelsForProvider(id: ProviderId): ModelRegistryEntry[] {
    const enabled = this.registry
      .listModelsByProvider(id, { enabledOnly: true })
      .filter(
        (m) =>
          m.executionMode === 'chat_adapter' &&
          this.isModelAllowlisted(m.providerId, m.modelId),
      );
    // Multi-model providers can route across multiple sibling models concurrently
    if (id === 'gemini' || id === 'groq' || id === 'openrouter') {
      return enabled;
    }
    const defaultModel = this.adapters[id]?.defaultModel;
    if (!defaultModel) return enabled;
    const matched = enabled.filter((m) => m.modelId === defaultModel);
    return matched.length > 0 ? matched : enabled;
  }

  isProviderConfigured(id: ProviderId): boolean {
    const adapter = this.adapters[id];
    return Boolean(adapter && adapter.isConfigured());
  }

  getModelCooldownUntil(id: ProviderId, modelId: string): number {
    const key = makeModelKey(id, modelId);
    const mState = this.modelHealth.get(key);
    const entry = this.registry.getModelById(modelId, id);
    return Math.max(mState?.cooldownUntil ?? 0, entry?.cooldownUntil ?? 0);
  }

  isModelCoolingDown(id: ProviderId, modelId: string): boolean {
    return this.now() < this.getModelCooldownUntil(id, modelId);
  }

  isModelWebSearchCoolingDown(id: ProviderId, modelId: string): boolean {
    const key = makeModelKey(id, modelId);
    const mState = this.modelHealth.get(key);
    return this.now() < (mState?.webSearchCooldownUntil ?? 0);
  }

  isProviderCircuitOpen(id: ProviderId): boolean {
    const state = this.health.get(id);
    if (!state) return false;
    return state.authFailed || this.now() < state.cooldownUntil;
  }

  /**
   * Returns true if a provider-wide circuit breaker is active OR if every active
   * allowlisted chat model on that provider is currently in model-level cooldown.
   * When a provider has multiple models (e.g. gemini-4-hydrogen + gemini-3.1-flash-lite)
   * and only one hits 429, `isCoolingDown('gemini')` remains `false` so healthy siblings stay active.
   */
  isCoolingDown(id: ProviderId): boolean {
    const currentNow = this.now();
    const state = this.health.get(id);
    if (state && currentNow < state.cooldownUntil) {
      return true;
    }
    const activeModels = this.getActiveChatModelsForProvider(id);
    if (activeModels.length === 0) {
      // Fallback for dynamically injected test adapters whose model may not be pre-seeded
      const defaultModel = this.adapters[id]?.defaultModel;
      if (defaultModel && this.isModelAllowlisted(id, defaultModel)) {
        return this.isModelCoolingDown(id, defaultModel);
      }
      return false;
    }
    return activeModels.every((m) => this.isModelCoolingDown(id, m.modelId));
  }

  isProviderHealthy(id: ProviderId): boolean {
    const state = this.health.get(id);
    if (!state) return true;
    if (state.authFailed) return false;
    return this.now() >= state.cooldownUntil;
  }

  getProviderOperationalState(id: ProviderId): ProviderOperationalState {
    if (!this.isProviderConfigured(id)) {
      return 'unknown';
    }
    const state = this.health.get(id);
    if (!state) return 'unknown';
    const currentNow = this.now();
    if (state.authFailed) {
      return 'auth_failed';
    }
    if (currentNow < state.cooldownUntil) {
      return state.lastErrorCode === 'rate_limit' ? 'rate_limited' : 'cooldown';
    }
    const activeModels = this.getActiveChatModelsForProvider(id);
    if (activeModels.length > 0) {
      const coolingModels = activeModels.filter((m) => this.isModelCoolingDown(id, m.modelId));
      if (coolingModels.length === activeModels.length) {
        const allRateLimited = coolingModels.every(
          (m) => this.modelHealth.get(makeModelKey(id, m.modelId))?.lastErrorCode === 'rate_limit',
        );
        return allRateLimited ? 'rate_limited' : 'cooldown';
      }
      if (coolingModels.length > 0) {
        return 'degraded';
      }
    }
    if (state.consecutiveFailures > 0) {
      return 'degraded';
    }
    if (state.lastVerifiedAt) {
      return 'operational';
    }
    return 'unknown';
  }

  /**
   * Records a successful execution across provider health, model health, model registry
   * verification, per-capability verification, and privacy-safe performance telemetry.
   * Note: succeeding on a healthy sibling model does NOT prematurely clear a still-active
   * rate-limit cooldown on a different model of the same provider.
   */
  recordSuccess(
    id: ProviderId,
    latencyMs: number,
    details?: {
      requestedModel?: string;
      actualModel?: string;
      task?: UltronWorkloadKind;
      ttftMs?: number;
      fallbackUsed?: boolean;
      verifiedCapability?: CapabilityKey;
      isProbe?: boolean;
    },
  ): void {
    const currentNow = this.now();
    const state: InternalHealthState = this.health.get(id) ?? {
      consecutiveFailures: 0,
      consecutiveNetworkErrors: 0,
      recentServerErrorModels: new Map(),
      cooldownUntil: 0,
      authFailed: false,
    };
    state.consecutiveFailures = 0;
    state.consecutiveNetworkErrors = 0;
    state.cooldownUntil = 0;
    state.authFailed = false;
    state.lastLatencyMs = latencyMs;
    state.lastVerifiedAt = currentNow;
    this.health.set(id, state);

    const requestedModel = details?.requestedModel || this.adapters[id]?.defaultModel || id;
    const actualModel = details?.actualModel || requestedModel;
    const verifiedCap = details?.verifiedCapability ?? 'output_text';

    state.recentServerErrorModels.delete(requestedModel);

    const modelKey = makeModelKey(id, requestedModel);
    const prevModelState = this.modelHealth.get(modelKey);
    this.setModelHealthEntry(modelKey, {
      consecutiveFailures: 0,
      cooldownUntil: 0,
      webSearchCooldownUntil:
        verifiedCap === 'web_search' ? 0 : prevModelState?.webSearchCooldownUntil,
      lastLatencyMs: latencyMs,
      lastVerifiedAt: currentNow,
      actualModel,
    });

    this.registry.updateModelVerification({
      modelId: requestedModel,
      providerId: id,
      status: 'verified',
      verifiedCapability: verifiedCap,
      cooldownMs: 0,
      nowMs: currentNow,
      tested: true,
      reachable: true,
      isProbe: details?.isProbe,
      probeLatencyMs: details?.isProbe ? latencyMs : undefined,
    });

    if (actualModel !== requestedModel) {
      this.registry.updateModelVerification({
        modelId: actualModel,
        providerId: id,
        status: 'verified',
        verifiedCapability: verifiedCap,
        cooldownMs: 0,
        nowMs: currentNow,
        tested: true,
        reachable: true,
      });
    }

    this.appendTelemetry({
      provider: id,
      requestedModel,
      actualModel,
      task: details?.task ?? 'normal',
      timestamp: currentNow,
      ttftMs: details?.ttftMs,
      durationMs: latencyMs,
      outcome: 'success',
      fallbackUsed: Boolean(details?.fallbackUsed),
      cancelled: false,
      timedOut: false,
      verifiedCapability: verifiedCap,
    });
  }

  /**
   * Records an execution failure with strict model-level isolation:
   * - `model_not_found`, `unsupported_capability`, `access_restricted`, `rate_limit` (429),
   *   `timeout`, `empty_response`, and single-model `server_error` isolate cooldowns strictly
   *   to `(providerId, modelId)` so healthy sibling models remain immediately available.
   * - Provider-wide circuit breaking triggers ONLY for genuinely provider-wide failures:
   *   1. `auth_error` (401 invalid credentials)
   *   2. Repeated `network_error` (>= 2 consecutive provider-level network failures)
   *   3. Correlated `server_error` across >= 2 distinct models on the same provider within
   *      the active failure window (or >= 3 consecutive 5xx on a single-model provider).
   */
  recordFailure(
    id: ProviderId,
    code: ProviderErrorCode,
    details?: {
      requestedModel?: string;
      actualModel?: string;
      task?: UltronWorkloadKind;
      durationMs?: number;
      retryAfterMs?: number;
      fallbackUsed?: boolean;
      attemptedCapability?: CapabilityKey;
      isProbe?: boolean;
    },
  ): void {
    const currentNow = this.now();
    const requestedModel = details?.requestedModel || this.adapters[id]?.defaultModel || id;
    const actualModel = details?.actualModel || requestedModel;

    if (code === 'aborted') {
      this.appendTelemetry({
        provider: id,
        requestedModel,
        actualModel,
        task: details?.task ?? 'normal',
        timestamp: currentNow,
        durationMs: details?.durationMs ?? 0,
        outcome: 'failure',
        failureCategory: 'aborted',
        fallbackUsed: Boolean(details?.fallbackUsed),
        cancelled: true,
        timedOut: false,
      });
      return;
    }

    const state: InternalHealthState = this.health.get(id) ?? {
      consecutiveFailures: 0,
      consecutiveNetworkErrors: 0,
      recentServerErrorModels: new Map(),
      cooldownUntil: 0,
      authFailed: false,
    };

    const modelKey = makeModelKey(id, requestedModel);
    const mState: InternalModelHealthState = this.modelHealth.get(modelKey) ?? {
      consecutiveFailures: 0,
      cooldownUntil: 0,
    };

    // Prune expired entries from correlated server-error window
    for (const [mId, ts] of state.recentServerErrorModels.entries()) {
      if (currentNow - ts > REPEATED_FAILURE_COOLDOWN_MS) {
        state.recentServerErrorModels.delete(mId);
      }
    }

    if (code === 'model_not_found') {
      mState.consecutiveFailures += 1;
      mState.lastErrorCode = code;
      mState.lastErrorAt = currentNow;
      mState.cooldownUntil = currentNow + MODEL_NOT_FOUND_COOLDOWN_MS;
      this.setModelHealthEntry(modelKey, mState);

      this.registry.updateModelVerification({
        modelId: requestedModel,
        providerId: id,
        status: 'not_found',
        errorCode: code,
        cooldownMs: MODEL_NOT_FOUND_COOLDOWN_MS,
        nowMs: currentNow,
        tested: true,
        reachable: true,
        isProbe: details?.isProbe,
        probeLatencyMs: details?.isProbe ? (details.durationMs ?? null) : undefined,
      });
    } else if (code === 'unsupported_capability') {
      mState.consecutiveFailures += 1;
      mState.lastErrorCode = code;
      mState.lastErrorAt = currentNow;
      mState.cooldownUntil = currentNow + MODEL_NOT_FOUND_COOLDOWN_MS;
      this.setModelHealthEntry(modelKey, mState);

      this.registry.updateModelVerification({
        modelId: requestedModel,
        providerId: id,
        status: 'unsupported',
        verifiedCapability: details?.attemptedCapability,
        errorCode: code,
        cooldownMs: MODEL_NOT_FOUND_COOLDOWN_MS,
        nowMs: currentNow,
        tested: true,
        reachable: true,
        isProbe: details?.isProbe,
        probeLatencyMs: details?.isProbe ? (details.durationMs ?? null) : undefined,
      });
    } else if (code === 'access_restricted') {
      mState.consecutiveFailures += 1;
      mState.lastErrorCode = code;
      mState.lastErrorAt = currentNow;
      mState.cooldownUntil = currentNow + RATE_LIMIT_COOLDOWN_MS * 2;
      this.setModelHealthEntry(modelKey, mState);

      this.registry.updateModelVerification({
        modelId: requestedModel,
        providerId: id,
        status: 'access_restricted',
        verifiedCapability: details?.attemptedCapability,
        errorCode: code,
        cooldownMs: RATE_LIMIT_COOLDOWN_MS * 2,
        nowMs: currentNow,
        tested: true,
        reachable: true,
        isProbe: details?.isProbe,
        probeLatencyMs: details?.isProbe ? (details.durationMs ?? null) : undefined,
      });
    } else if (code === 'context_limit_exceeded' || code === 'bad_request') {
      // Request-level constraint failure; do not mark provider or model unhealthy
    } else if (code === 'rate_limit') {
      // Phase 2A: Model-isolated 429 cooldown â€” NEVER poisons healthy sibling models on the same provider!
      // Capability isolation: when only `web_search` (e.g. free-tier Google Search grounding tool) hits 429,
      // cool down ONLY the `web_search` capability so normal `output_text` chat and vision turns stay healthy.
      const waitMs = details?.retryAfterMs
        ? Math.max(RATE_LIMIT_COOLDOWN_MS, details.retryAfterMs)
        : RATE_LIMIT_COOLDOWN_MS;
      if (details?.attemptedCapability === 'web_search' && id === 'gemini') {
        mState.webSearchCooldownUntil = currentNow + waitMs;
        mState.lastErrorCode = code;
        mState.lastErrorAt = currentNow;
        this.setModelHealthEntry(modelKey, mState);
      } else {
        mState.consecutiveFailures += 1;
        mState.lastErrorCode = code;
        mState.lastErrorAt = currentNow;
        mState.cooldownUntil = currentNow + waitMs;
        this.setModelHealthEntry(modelKey, mState);

        this.registry.updateModelVerification({
          modelId: requestedModel,
          providerId: id,
          status: 'temporarily_unavailable',
          errorCode: code,
          cooldownMs: waitMs,
          nowMs: currentNow,
          tested: true,
          reachable: true,
          isProbe: details?.isProbe,
          probeLatencyMs: details?.isProbe ? (details.durationMs ?? null) : undefined,
        });
      }
    } else if (code === 'auth_error') {
      // Genuinely provider-wide failure: invalid API credentials affect every model on this provider
      state.consecutiveFailures += 1;
      state.lastErrorCode = code;
      state.lastErrorAt = currentNow;
      state.authFailed = true;
      state.cooldownUntil = currentNow + 60_000;
      this.health.set(id, state);

      mState.consecutiveFailures += 1;
      mState.lastErrorCode = code;
      mState.lastErrorAt = currentNow;
      mState.cooldownUntil = currentNow + 60_000;
      this.setModelHealthEntry(modelKey, mState);

      this.registry.updateModelVerification({
        modelId: requestedModel,
        providerId: id,
        status: 'access_restricted',
        errorCode: code,
        cooldownMs: 60_000,
        nowMs: currentNow,
        tested: true,
        reachable: true,
        isProbe: details?.isProbe,
        probeLatencyMs: details?.isProbe ? (details.durationMs ?? null) : undefined,
      });
    } else if (code === 'network_error') {
      // Repeated network failures indicate provider endpoint unreachability
      mState.consecutiveFailures += 1;
      mState.lastErrorCode = code;
      mState.lastErrorAt = currentNow;
      const modelCooldownMs =
        mState.consecutiveFailures >= 2 ? REPEATED_FAILURE_COOLDOWN_MS : 0;
      if (modelCooldownMs > 0) {
        mState.cooldownUntil = currentNow + modelCooldownMs;
      }
      this.setModelHealthEntry(modelKey, mState);

      state.consecutiveFailures += 1;
      state.consecutiveNetworkErrors += 1;
      state.lastErrorCode = code;
      state.lastErrorAt = currentNow;
      if (state.consecutiveNetworkErrors >= 2) {
        state.cooldownUntil = currentNow + REPEATED_FAILURE_COOLDOWN_MS;
      }
      this.health.set(id, state);

      this.registry.updateModelVerification({
        modelId: requestedModel,
        providerId: id,
        status: 'temporarily_unavailable',
        errorCode: code,
        cooldownMs: modelCooldownMs > 0 ? modelCooldownMs : undefined,
        nowMs: currentNow,
        tested: true,
        reachable: false,
        isProbe: details?.isProbe,
        probeLatencyMs: details?.isProbe ? (details.durationMs ?? null) : undefined,
      });
    } else {
      // Model-level transient failures (`server_error`, `timeout`, `empty_response`, `unknown_error`):
      // Isolate to the failing model first; only trip provider-wide circuit breaker on correlated
      // multi-model `server_error` failures across the provider (or >= 3 consecutive 5xx on a single-model provider).
      mState.consecutiveFailures += 1;
      mState.lastErrorCode = code;
      mState.lastErrorAt = currentNow;
      const modelCooldownMs =
        mState.consecutiveFailures >= 2 ? REPEATED_FAILURE_COOLDOWN_MS : 0;
      if (modelCooldownMs > 0) {
        mState.cooldownUntil = currentNow + modelCooldownMs;
      }
      this.setModelHealthEntry(modelKey, mState);

      if (code === 'server_error') {
        state.recentServerErrorModels.set(requestedModel, currentNow);
        const activeModelCount = Math.max(1, this.getActiveChatModelsForProvider(id).length);
        if (
          state.recentServerErrorModels.size >= 2 ||
          (activeModelCount <= 1 && mState.consecutiveFailures >= 3)
        ) {
          state.consecutiveFailures += 1;
          state.lastErrorCode = code;
          state.lastErrorAt = currentNow;
          state.cooldownUntil = currentNow + REPEATED_FAILURE_COOLDOWN_MS;
          this.health.set(id, state);
        }
      }

      this.registry.updateModelVerification({
        modelId: requestedModel,
        providerId: id,
        status: 'temporarily_unavailable',
        errorCode: code,
        cooldownMs: modelCooldownMs > 0 ? modelCooldownMs : undefined,
        nowMs: currentNow,
        tested: true,
        reachable: code === 'timeout' ? false : true,
        isProbe: details?.isProbe,
        probeLatencyMs: details?.isProbe ? (details.durationMs ?? null) : undefined,
      });
    }

    this.appendTelemetry({
      provider: id,
      requestedModel,
      actualModel,
      task: details?.task ?? 'normal',
      timestamp: currentNow,
      durationMs: details?.durationMs ?? 0,
      outcome: 'failure',
      failureCategory: code,
      fallbackUsed: Boolean(details?.fallbackUsed),
      cancelled: false,
      timedOut: code === 'timeout',
    });
  }

  private appendTelemetry(record: ExecutionTelemetryRecord): void {
    this.telemetry.push(record);
    if (this.telemetry.length > TELEMETRY_MAX_RECORDS) {
      this.telemetry.splice(0, this.telemetry.length - TELEMETRY_MAX_RECORDS);
    }
  }

  getTelemetryRecords(limit = 50): ExecutionTelemetryRecord[] {
    return this.telemetry.slice(-Math.max(1, limit));
  }

  /**
   * Computes privacy-safe statistical performance metrics for a given provider + model.
   * Only marks `sufficientForRouting: true` when recent sample count >= 3 within the last 15 minutes.
   */
  getModelPerformanceStats(providerId: ProviderId, modelId: string): ModelPerformanceStats {
    const currentNow = this.now();
    const matching = this.telemetry.filter(
      (r) =>
        r.provider === providerId &&
        (r.requestedModel === modelId || r.actualModel === modelId) &&
        !r.cancelled,
    );
    const recent = matching.filter(
      (r) => currentNow - r.timestamp <= TELEMETRY_FRESHNESS_WINDOW_MS,
    );
    const successes = recent.filter((r) => r.outcome === 'success');
    const failures = recent.filter((r) => r.outcome === 'failure');
    const ttfts = successes
      .map((r) => r.ttftMs)
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    const durations = successes.map((r) => r.durationMs);
    const lastUpdatedAt = matching.length > 0 ? matching[matching.length - 1].timestamp : 0;

    return {
      provider: providerId,
      modelId,
      sampleCount: matching.length,
      recentSampleCount: recent.length,
      successCount: successes.length,
      failureCount: failures.length,
      successRate: recent.length > 0 ? successes.length / recent.length : 1,
      medianTtftMs: computeMedian(ttfts),
      medianDurationMs: computeMedian(durations),
      lastUpdatedAt,
      sufficientForRouting: recent.length >= TELEMETRY_MIN_SAMPLES_FOR_ROUTING,
    };
  }

  getAllModelPerformanceStats(): ModelPerformanceStats[] {
    return this.registry
      .listModels()
      .map((m) => this.getModelPerformanceStats(m.providerId, m.modelId))
      .filter((s) => s.sampleCount > 0);
  }

  getHealthSnapshots(): ProviderHealthSnapshot[] {
    const currentNow = this.now();
    return (Object.keys(this.adapters) as ProviderId[]).map((id) => {
      const adapter = this.adapters[id];
      const configured = adapter.isConfigured();
      const configurationState: ProviderConfigurationState = configured
        ? 'configured'
        : 'not_configured';
      const operationalState = this.getProviderOperationalState(id);
      const state = this.health.get(id);
      const cooldownUntil = state && state.cooldownUntil > currentNow ? state.cooldownUntil : 0;
      const coolingDown = cooldownUntil > 0;

      return {
        provider: id,
        displayName: adapter.displayName,
        configured,
        configurationState,
        operationalState,
        healthy: configured && !state?.authFailed && !coolingDown,
        coolingDown,
        consecutiveFailures: state?.consecutiveFailures ?? 0,
        cooldownUntil,
        lastLatencyMs: state?.lastLatencyMs,
        lastErrorCode: state?.lastErrorCode,
        lastErrorAt: state?.lastErrorAt,
        lastVerifiedAt: state?.lastVerifiedAt,
      };
    });
  }

  private resolveEntryForAdapterCandidate(
    provider: ProviderId,
    modelId: string,
    adapter: LLMProviderAdapter,
  ): ModelRegistryEntry {
    const existing = this.registry.getModelById(modelId, provider);
    if (existing) return existing;

    const registered = this.registry.registerDynamicObservedModel(provider, modelId);
    // If an injected adapter explicitly declares supportsWebSearch: true, sync its capability
    if (adapter.supportsWebSearch || adapter.supportsWebGrounding) {
      const withWeb = buildCapabilityMatrix(
        {
          input_text: 'supported',
          output_text: 'supported',
          streaming: 'supported',
          web_search: 'supported',
        },
        'unknown',
      );
      return this.registry.registerModel({
        ...registered,
        supportedTasks: [...registered.supportedTasks, 'grounded_search'],
        capabilities: {
          model: withWeb,
          provider: withWeb,
          ultronAdapter: withWeb,
        },
      });
    }
    return registered;
  }

  /**
   * Selects ordered candidates for a task AND produces an auditable, privacy-safe `RoutingDecisionTrace`.
   */
  selectCandidatesWithTrace(
    taskKind: TaskKind,
    options?: SelectCandidatesOptions,
  ): {
    candidates: RouteCandidate[];
    trace: RoutingDecisionTrace;
  } {
    const rawPlan = this.buildRawPlan(taskKind);
    const excluded = new Set<ProviderId>(options?.excludeProviders ?? []);
    const capReqs = getTaskCapabilityRequirements(taskKind, {
      requireGroundedSearch:
        options?.requireGroundedSearch ?? (taskKind === 'grounded_search' ? true : false),
      preferGroundedSearch: options?.preferGroundedSearch,
      hasImageAttachments: options?.hasImageAttachments,
      hasAudioAttachments: options?.hasAudioAttachments,
      hasDocumentAttachments: options?.hasDocumentAttachments,
      requireStreaming: true,
      requireStructuredOutput: options?.requireStructuredOutput,
    });

    const eligibleScored: Array<{
      candidate: RouteCandidate;
      entry: ModelRegistryEntry;
      score: number;
      reasons: string[];
      baseIndex: number;
    }> = [];
    const cooldownBackups: Array<{
      candidate: RouteCandidate;
      entry: ModelRegistryEntry;
    }> = [];
    const rejectedCandidates: RejectedCandidateTrace[] = [];
    let telemetryRanked = false;
    const currentNow = this.now();

    for (let idx = 0; idx < rawPlan.length; idx++) {
      const item = rawPlan[idx];
      if (excluded.has(item.provider)) continue;

      const adapter = this.adapters[item.provider];
      if (!adapter) {
        rejectedCandidates.push({
          provider: item.provider,
          model: item.model,
          reason: 'adapter_unavailable',
        });
        continue;
      }

      if (!adapter.isConfigured()) {
        rejectedCandidates.push({
          provider: item.provider,
          model: item.model,
          reason: 'provider_not_configured',
        });
        continue;
      }

      if (!this.isModelAllowlisted(item.provider, item.model)) {
        rejectedCandidates.push({
          provider: item.provider,
          model: item.model,
          reason: 'model_not_allowlisted',
          detail: 'Model is outside the approved V1 four-model allowlist',
        });
        continue;
      }

      const entry = this.resolveEntryForAdapterCandidate(item.provider, item.model, adapter);

      if (!entry.enabled) {
        rejectedCandidates.push({
          provider: item.provider,
          model: item.model,
          reason: 'model_disabled',
        });
        continue;
      }

      if (entry.executionMode !== 'chat_adapter') {
        rejectedCandidates.push({
          provider: item.provider,
          model: item.model,
          reason: 'dedicated_pipeline_only',
        });
        continue;
      }

      if (entry.verificationStatus === 'not_found') {
        rejectedCandidates.push({
          provider: item.provider,
          model: item.model,
          reason: 'model_not_found',
        });
        continue;
      }

      if (entry.verificationStatus === 'access_restricted') {
        rejectedCandidates.push({
          provider: item.provider,
          model: item.model,
          reason: 'model_access_restricted',
        });
        continue;
      }

      // Stage 3: Strict 3-layer capability check â€” reject 'unsupported' or 'unknown' for mandatory capabilities
      let failedCap: { key: CapabilityKey; state: 'unsupported' | 'unknown' } | null = null;
      for (const reqCap of capReqs.requiredCapabilities) {
        let effectiveState = resolveEffectiveCapability(entry.capabilities, reqCap);
        if (reqCap === 'web_search' && item.provider === 'gemini' && !item.useWebSearch) {
          effectiveState = 'unsupported';
        }
        if (reqCap === 'input_image' && adapter.supportsImageAttachments === false) {
          effectiveState = 'unsupported';
        }
        if (effectiveState !== 'supported') {
          failedCap = { key: reqCap, state: effectiveState };
          break;
        }
      }

      if (failedCap) {
        rejectedCandidates.push({
          provider: item.provider,
          model: item.model,
          reason:
            failedCap.state === 'unknown' ? 'unknown_capability' : 'unsupported_capability',
          missingCapability: failedCap.key,
          detail: `Mandatory capability '${failedCap.key}' is '${failedCap.state}'`,
        });
        continue;
      }

      // Stage 3 & Stage 9: Context window and output token constraint check (when verified limit is known)
      if (
        typeof options?.estimatedInputTokens === 'number' &&
        entry.contextWindow !== null &&
        options.estimatedInputTokens > entry.contextWindow
      ) {
        rejectedCandidates.push({
          provider: item.provider,
          model: item.model,
          reason: 'context_window_exceeded',
          detail: `Estimated input (${options.estimatedInputTokens}) exceeds contextWindow (${entry.contextWindow})`,
        });
        continue;
      }

      if (
        typeof options?.requiredOutputTokens === 'number' &&
        entry.maxOutputTokens !== null &&
        options.requiredOutputTokens > entry.maxOutputTokens
      ) {
        rejectedCandidates.push({
          provider: item.provider,
          model: item.model,
          reason: 'output_budget_exceeded',
          detail: `Required output (${options.requiredOutputTokens}) exceeds maxOutputTokens (${entry.maxOutputTokens})`,
        });
        continue;
      }

      // Recover expired model-level cooldown cleanly so the model automatically re-enters eligibility
      const modelCooldownUntil = this.getModelCooldownUntil(item.provider, item.model);
      if (modelCooldownUntil > 0 && currentNow >= modelCooldownUntil) {
        const mKey = makeModelKey(item.provider, item.model);
        const mState = this.modelHealth.get(mKey);
        if (mState && currentNow >= mState.cooldownUntil) {
          mState.cooldownUntil = 0;
          mState.consecutiveFailures = 0;
          this.setModelHealthEntry(mKey, mState);
        }
        if (entry.cooldownUntil > 0 && currentNow >= entry.cooldownUntil) {
          entry.cooldownUntil = 0;
          if (entry.verificationStatus === 'temporarily_unavailable') {
            entry.verificationStatus = entry.lastVerifiedAt ? 'verified' : 'registered';
          }
        }
      }

      // Check model-level cooldown (isolated per-model â€” does NOT affect healthy sibling models)
      const needsWebSearchCap = capReqs.requiredCapabilities.includes('web_search');
      if (
        this.isModelCoolingDown(item.provider, item.model) ||
        (needsWebSearchCap && this.isModelWebSearchCoolingDown(item.provider, item.model))
      ) {
        const mKey = makeModelKey(item.provider, item.model);
        const isSearchOnlyCooldown =
          !this.isModelCoolingDown(item.provider, item.model) &&
          needsWebSearchCap &&
          this.isModelWebSearchCoolingDown(item.provider, item.model);
        const mErrCode = this.modelHealth.get(mKey)?.lastErrorCode ?? entry.lastErrorCode;
        rejectedCandidates.push({
          provider: item.provider,
          model: item.model,
          reason: 'model_temporarily_unavailable',
          detail: isSearchOnlyCooldown
            ? `Model '${item.model}' web_search capability is in isolated cooldown (${mErrCode ?? 'rate_limit'})`
            : mErrCode
              ? `Model '${item.model}' is in isolated cooldown (${mErrCode})`
              : `Model '${item.model}' is in isolated cooldown`,
        });
        cooldownBackups.push({ candidate: item, entry });
        continue;
      }

      // Check genuinely provider-wide health/circuit breaker (auth_error / network_error / correlated 5xx)
      const providerHealth = this.health.get(item.provider);
      if (providerHealth?.authFailed) {
        rejectedCandidates.push({
          provider: item.provider,
          model: item.model,
          reason: 'provider_auth_failed',
        });
        continue;
      }

      if (!this.isProviderHealthy(item.provider)) {
        rejectedCandidates.push({
          provider: item.provider,
          model: item.model,
          reason: 'provider_in_cooldown',
        });
        cooldownBackups.push({ candidate: item, entry });
        continue;
      }

      // Stage 3 & Stage 8: Multi-factor scoring with evidence-based telemetry when sufficient samples exist
      const reasons: string[] = [
        `task:${taskKind}`,
        `caps:${capReqs.requiredCapabilities.join('+')}`,
      ];
      let score = 1000 - idx * 25;

      if (options?.preferModel && item.model === options.preferModel) {
        score += 600;
        reasons.push(`preferModel:${options.preferModel}`);
      }

      if (options?.preferProvider && item.provider === options.preferProvider) {
        score += 500;
        reasons.push(`preferProvider:${options.preferProvider}`);
      }

      for (const prefCap of capReqs.preferredCapabilities) {
        if (resolveEffectiveCapability(entry.capabilities, prefCap) === 'supported') {
          score += 40;
          reasons.push(`preferredCap:${prefCap}`);
        }
      }

      const stats = this.getModelPerformanceStats(item.provider, item.model);
      if (stats.sufficientForRouting) {
        telemetryRanked = true;
        const reliabilityDelta = Math.round((stats.successRate - 0.85) * 160);
        score += reliabilityDelta;
        reasons.push(
          `telemetry:sr=${Math.round(stats.successRate * 100)}%(n=${stats.recentSampleCount})`,
        );
        if (taskKind === 'fast' && stats.medianTtftMs !== null) {
          const latencyBonus = Math.max(
            -30,
            Math.min(35, Math.round((1200 - stats.medianTtftMs) / 40)),
          );
          score += latencyBonus;
        }
      }

      eligibleScored.push({
        candidate: item,
        entry,
        score,
        reasons,
        baseIndex: idx,
      });
    }

    eligibleScored.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return a.baseIndex - b.baseIndex;
    });

    // Healthy eligible candidates come first; any cooling-down candidates are demoted behind them
    const finalEntries = [
      ...eligibleScored,
      ...cooldownBackups.map((b, i) => ({
        candidate: b.candidate,
        entry: b.entry,
        score: 100 - i * 10,
        reasons: ['cooldown_demoted_backup'],
        baseIndex: 1000 + i,
      })),
    ];

    const candidates = finalEntries.map((e) => e.candidate);
    const trace: RoutingDecisionTrace = {
      requestedTask: taskKind,
      requiredCapabilities: capReqs.requiredCapabilities,
      preferredCapabilities: capReqs.preferredCapabilities,
      estimatedInputTokens: options?.estimatedInputTokens,
      requiredOutputTokens: options?.requiredOutputTokens,
      selectedProvider: candidates[0]?.provider ?? null,
      selectedModel: candidates[0]?.model ?? null,
      eligibleCandidates: finalEntries.map((e) => ({
        provider: e.candidate.provider,
        model: e.candidate.model,
        modelOrigin: e.entry.modelOrigin,
        isDynamicRoute: e.entry.isDynamicRoute,
        score: e.score,
        reasons: e.reasons,
      })),
      rejectedCandidates,
      fallbackUsed: false,
      telemetryRanked,
    };

    return { candidates, trace };
  }

  /**
   * Returns ordered, configured, capability-eligible candidates for a given `TaskKind`.
   */
  selectCandidates(taskKind: TaskKind, options?: SelectCandidatesOptions): RouteCandidate[] {
    return this.selectCandidatesWithTrace(taskKind, options).candidates;
  }

  /**
   * Executes a `UnifiedChatRequest` across the capability-filtered candidate chain
   * with per-attempt timeouts, Retry-After bounded retries, AbortSignal propagation,
   * and automatic stream reset on mid-stream failure.
   *
   * Supports both calling styles:
   * 1. `executeTask(taskKind, requestInput, options)`
   * 2. `executeTask({ taskKind, request, ... })`
   */
  async executeTask(
    taskKindOrParams:
      | TaskKind
      | {
          taskKind: TaskKind;
          request: Omit<UnifiedChatRequest, 'model' | 'signal'> & {
            model?: string;
            signal?: AbortSignal;
          };
          preferProvider?: ProviderId;
          preferModel?: string;
          excludeProviders?: ProviderId[];
          requireGroundedSearch?: boolean;
          preferGroundedSearch?: boolean;
          estimatedInputTokens?: number;
          requiredOutputTokens?: number;
          onDelta?: (delta: string, fullSoFar: string) => void;
          onReasoningDelta?: (delta: string) => void;
          onCitations?: (citations: ProviderStreamResult['citations']) => void;
          onReset?: () => void;
        },
    requestArg?: Omit<UnifiedChatRequest, 'model' | 'signal'> & {
      model?: string;
      signal?: AbortSignal;
    },
    optionsArg?: ExecuteTaskOptions,
  ): Promise<RouteExecutionResult> {
    let taskKind: TaskKind;
    let baseReq: Omit<UnifiedChatRequest, 'model' | 'signal'> & {
      model?: string;
      signal?: AbortSignal;
    };
    let opts: ExecuteTaskOptions;

    if (typeof taskKindOrParams === 'string') {
      taskKind = taskKindOrParams;
      baseReq = requestArg ?? { systemInstruction: '', history: [], prompt: '' };
      opts = optionsArg ?? {};
    } else {
      taskKind = taskKindOrParams.taskKind;
      baseReq = taskKindOrParams.request;
      opts = {
        preferProvider: taskKindOrParams.preferProvider,
        preferModel: taskKindOrParams.preferModel,
        excludeProviders: taskKindOrParams.excludeProviders,
        requireGroundedSearch: taskKindOrParams.requireGroundedSearch,
        preferGroundedSearch: taskKindOrParams.preferGroundedSearch,
        estimatedInputTokens: taskKindOrParams.estimatedInputTokens,
        requiredOutputTokens: taskKindOrParams.requiredOutputTokens,
        parentSignal: taskKindOrParams.request.signal,
        onDelta: taskKindOrParams.onDelta,
        onReasoning: taskKindOrParams.onReasoningDelta,
        onCitations: taskKindOrParams.onCitations,
        onBeforeRetryOrFallback: taskKindOrParams.onReset,
      };
    }

    const parentSignal = opts.parentSignal ?? baseReq.signal;

    // Enforce centralized allowlist when an explicit model override is requested by a caller
    const explicitRequestedModel =
      typeof baseReq.model === 'string' && baseReq.model.trim().length > 0
        ? baseReq.model.trim()
        : undefined;
    if (explicitRequestedModel && this.allowedChatModels !== null) {
      const matchedApproved = Array.from(this.allowedChatModels).some((key) =>
        key.endsWith(`::${explicitRequestedModel}`),
      );
      if (!matchedApproved) {
        throw new ProviderError({
          provider: 'gemini',
          code: 'access_restricted',
          retryable: false,
          modelId: explicitRequestedModel,
          message: `Model '${explicitRequestedModel}' is not permitted in the approved V1 four-model lineup.`,
        });
      }
    }

    const hasImageAttachments = Boolean(
      opts.requireImageInput ||
        baseReq.attachments?.some(
          (a) =>
            Boolean(a?.validatedImage) ||
            Boolean(a?.isImage && typeof a.content === 'string' && a.content.startsWith('data:image/')),
        ),
    );
    const hasDocumentAttachments = Boolean(
      baseReq.attachments?.some((a) => !a.isImage && !a.validatedImage && a.content.trim().length > 0),
    );

    const { candidates: allCandidates, trace } = this.selectCandidatesWithTrace(taskKind, {
      hasImageAttachments,
      hasDocumentAttachments,
      preferProvider: opts.preferProvider,
      preferModel: opts.preferModel,
      excludeProviders: opts.excludeProviders,
      requireGroundedSearch: opts.requireGroundedSearch,
      preferGroundedSearch: opts.preferGroundedSearch,
      estimatedInputTokens: opts.estimatedInputTokens,
      requiredOutputTokens: opts.requiredOutputTokens,
    });

    const candidates = explicitRequestedModel
      ? allCandidates.filter((c) => c.model === explicitRequestedModel)
      : allCandidates;

    if (candidates.length === 0) {
      throw new ProviderError({
        provider: 'gemini',
        code:
          hasImageAttachments || opts.requireGroundedSearch || taskKind === 'grounded_search'
            ? 'unsupported_capability'
            : 'auth_error',
        retryable: false,
        message: hasImageAttachments
          ? 'No configured AI model with verified image understanding capability is currently available.'
          : opts.requireGroundedSearch || taskKind === 'grounded_search'
            ? 'No configured AI provider with verified live web search capability is currently available.'
            : 'No configured AI providers are available to satisfy this request.',
      });
    }

    const attemptedProviders: ProviderId[] = [];
    let lastError: unknown = null;

    for (let idx = 0; idx < candidates.length; idx++) {
      const candidate = candidates[idx];
      const adapter = this.adapters[candidate.provider];
      const isFallback = idx > 0;
      attemptedProviders.push(candidate.provider);

      const maxAttempts = candidate.fastFailOnRateLimit
        ? 1
        : Math.min(2, this.retryBackoffsMs.length + 1);

      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        if (parentSignal?.aborted) {
          throw new ProviderError({
            provider: candidate.provider,
            code: 'aborted',
            retryable: false,
            modelId: candidate.model,
            message: 'Request aborted by client',
          });
        }

        let emittedChunks = false;
        const attemptStart = this.now();
        const attemptController = new AbortController();
        const attemptTimeoutMs =
          typeof opts.timeoutMs === 'number' && opts.timeoutMs > 0
            ? opts.timeoutMs
            : candidate.timeoutMs;
        const timer = setTimeout(() => attemptController.abort(), attemptTimeoutMs);

        const onOuterAbort = () => attemptController.abort();
        parentSignal?.addEventListener('abort', onOuterAbort, { once: true });

        const adapterSupportsGrounding = Boolean(
          adapter.supportsWebSearch || adapter.supportsWebGrounding,
        );
        const requestedWebSearch =
          opts.enableWebGrounding ?? candidate.useWebSearch ?? baseReq.useWebSearch;
        const effectiveWebSearch = Boolean(adapterSupportsGrounding && requestedWebSearch);

        try {
          const promptText = baseReq.prompt ?? baseReq.userPrompt ?? '';
          const effectiveSystemInstruction = composeUltronSystemInstruction(
            baseReq.systemInstruction,
            {
              groundingAvailable: effectiveWebSearch,
              compact: opts.lowLatency ?? candidate.lowLatency ?? baseReq.lowLatency,
            },
          );

          const identitySanitizer = createStreamingIdentitySanitizer();
          let sanitizedFullSoFar = '';

          const rawStreamRes = await adapter.streamChat(
            {
              ...baseReq,
              systemInstruction: effectiveSystemInstruction,
              prompt: promptText,
              userPrompt: promptText,
              model: candidate.model,
              taskKind,
              useWebSearch: effectiveWebSearch,
              lowLatency: opts.lowLatency ?? candidate.lowLatency ?? baseReq.lowLatency,
              signal: attemptController.signal,
            },
            {
              onDelta: (piece) => {
                emittedChunks = true;
                const cleanPiece = identitySanitizer.push(piece);
                if (cleanPiece) {
                  sanitizedFullSoFar += cleanPiece;
                  opts.onDelta?.(cleanPiece, sanitizedFullSoFar);
                }
              },
              onReasoning: (thought) => {
                opts.onReasoning?.(thought);
              },
              onCitations: (cites) => {
                opts.onCitations?.(cites);
              },
            },
          );

          const flushedTail = identitySanitizer.flush();
          if (flushedTail) {
            emittedChunks = true;
            sanitizedFullSoFar += flushedTail;
            opts.onDelta?.(flushedTail, sanitizedFullSoFar);
          }

          const streamRes: ProviderStreamResult = {
            ...rawStreamRes,
            text: sanitizeUltronIdentity(rawStreamRes.text),
          };

          const latencyMs = streamRes.latencyMs ?? Math.max(1, this.now() - attemptStart);
          const verifiedCap: CapabilityKey = effectiveWebSearch
            ? 'web_search'
            : hasImageAttachments
              ? 'input_image'
              : 'output_text';

          this.recordSuccess(candidate.provider, latencyMs, {
            requestedModel: streamRes.requestedModel || candidate.model,
            actualModel: streamRes.actualModel || streamRes.model,
            task: taskKind,
            ttftMs: streamRes.ttftMs,
            fallbackUsed: isFallback,
            verifiedCapability: verifiedCap,
          });

          trace.selectedProvider = candidate.provider;
          trace.selectedModel = streamRes.actualModel || streamRes.model;
          trace.fallbackUsed = isFallback;

          const effectiveLabel =
            streamRes.actualModel &&
            streamRes.requestedModel &&
            streamRes.actualModel !== streamRes.requestedModel
              ? `${streamRes.actualModel} (via ${streamRes.requestedModel})`
              : candidate.label;

          return {
            result: streamRes,
            label: effectiveLabel,
            isFallback,
            fallbackUsed: isFallback,
            provider: candidate.provider,
            model: streamRes.model,
            requestedModel: streamRes.requestedModel || candidate.model,
            actualModel: streamRes.actualModel || streamRes.model,
            attemptedProviders,
            routingTrace: trace,
          };
        } catch (err) {
          lastError = err;
          const durationMs = Math.max(0, this.now() - attemptStart);

          if (parentSignal?.aborted) {
            this.recordFailure(candidate.provider, 'aborted', {
              requestedModel: candidate.model,
              task: taskKind,
              durationMs,
              fallbackUsed: isFallback,
            });
            throw new ProviderError({
              provider: candidate.provider,
              code: 'aborted',
              retryable: false,
              modelId: candidate.model,
              message: 'Request aborted by client',
            });
          }

          if (emittedChunks) {
            opts.onBeforeRetryOrFallback?.();
          }

          const pErr =
            err instanceof ProviderError
              ? err
              : new ProviderError({
                  provider: candidate.provider,
                  code: attemptController.signal.aborted ? 'timeout' : 'server_error',
                  retryable: true,
                  modelId: candidate.model,
                  message: err instanceof Error ? err.message : String(err),
                });

          const attemptedCap: CapabilityKey = effectiveWebSearch
            ? 'web_search'
            : hasImageAttachments
              ? 'input_image'
              : 'output_text';

          this.recordFailure(candidate.provider, pErr.code, {
            requestedModel: candidate.model,
            task: taskKind,
            durationMs,
            retryAfterMs: pErr.retryAfterMs,
            fallbackUsed: isFallback,
            attemptedCapability: attemptedCap,
          });

          // Stage 6: Never retry non-retryable errors or rate limits or after partial output was emitted
          const nonRetryableCodes = new Set<ProviderErrorCode>([
            'auth_error',
            'bad_request',
            'model_not_found',
            'access_restricted',
            'unsupported_capability',
            'context_limit_exceeded',
            'aborted',
          ]);

          if (
            !pErr.retryable ||
            pErr.rateLimited ||
            pErr.code === 'rate_limit' ||
            nonRetryableCodes.has(pErr.code) ||
            emittedChunks
          ) {
            break;
          }

          if (attempt < maxAttempts - 1) {
            const backoff = this.retryBackoffsMs[attempt] ?? 350;
            const waitMs = pErr.retryAfterMs
              ? Math.min(3_000, pErr.retryAfterMs)
              : backoff;
            const completedSleep = await sleepWithAbort(waitMs, parentSignal);
            if (!completedSleep) {
              throw new ProviderError({
                provider: candidate.provider,
                code: 'aborted',
                retryable: false,
                modelId: candidate.model,
                message: 'Request aborted by client',
              });
            }
          }
        } finally {
          clearTimeout(timer);
          parentSignal?.removeEventListener('abort', onOuterAbort);
        }
      }
    }

    throw lastError instanceof Error
      ? lastError
      : new Error('All configured AI providers failed.');
  }

  /**
   * Selects ordered, allowlisted, health-aware candidates for auxiliary text operations
   * (`study_pack_generation`, `prompt_polish`, `style_training`, `memory_evolution`,
   * `svg_diagram_generation`, `media_prompt_enhancement`).
   */
  selectAuxiliaryCandidatesWithTrace(
    operation: AuxiliaryTextOperationKind,
    options?: {
      requireStructuredOutput?: boolean;
      timeoutMs?: number;
    },
  ): {
    candidates: RouteCandidate[];
    trace: RoutingDecisionTrace;
  } {
    const rawPlan = this.buildAuxiliaryPlan(operation, options?.timeoutMs);
    const capReqs = getTaskCapabilityRequirements(operation, {
      requireStreaming: false,
      requireStructuredOutput: options?.requireStructuredOutput,
    });
    const eligible: Array<{
      candidate: RouteCandidate;
      entry: ModelRegistryEntry;
      score: number;
      reasons: string[];
      baseIndex: number;
    }> = [];
    const cooldownBackups: Array<{
      candidate: RouteCandidate;
      entry: ModelRegistryEntry;
    }> = [];
    const rejectedCandidates: RejectedCandidateTrace[] = [];
    const currentNow = this.now();

    for (let idx = 0; idx < rawPlan.length; idx++) {
      const item = rawPlan[idx];
      const adapter = this.adapters[item.provider];
      if (!adapter) {
        rejectedCandidates.push({
          provider: item.provider,
          model: item.model,
          reason: 'adapter_unavailable',
        });
        continue;
      }
      if (!adapter.isConfigured()) {
        rejectedCandidates.push({
          provider: item.provider,
          model: item.model,
          reason: 'provider_not_configured',
        });
        continue;
      }
      if (!this.isModelAllowlisted(item.provider, item.model)) {
        rejectedCandidates.push({
          provider: item.provider,
          model: item.model,
          reason: 'model_not_allowlisted',
          detail: 'Model is outside the approved V1 four-model allowlist',
        });
        continue;
      }

      const entry = this.resolveEntryForAdapterCandidate(item.provider, item.model, adapter);
      if (!entry.enabled) {
        rejectedCandidates.push({
          provider: item.provider,
          model: item.model,
          reason: 'model_disabled',
        });
        continue;
      }
      if (entry.verificationStatus === 'not_found') {
        rejectedCandidates.push({
          provider: item.provider,
          model: item.model,
          reason: 'model_not_found',
        });
        continue;
      }
      if (entry.verificationStatus === 'access_restricted') {
        rejectedCandidates.push({
          provider: item.provider,
          model: item.model,
          reason: 'model_access_restricted',
        });
        continue;
      }

      // Recover expired model cooldown cleanly
      const modelCooldownUntil = this.getModelCooldownUntil(item.provider, item.model);
      if (modelCooldownUntil > 0 && currentNow >= modelCooldownUntil) {
        const mKey = makeModelKey(item.provider, item.model);
        const mState = this.modelHealth.get(mKey);
        if (mState && currentNow >= mState.cooldownUntil) {
          mState.cooldownUntil = 0;
          mState.consecutiveFailures = 0;
          this.setModelHealthEntry(mKey, mState);
        }
        if (entry.cooldownUntil > 0 && currentNow >= entry.cooldownUntil) {
          entry.cooldownUntil = 0;
          if (entry.verificationStatus === 'temporarily_unavailable') {
            entry.verificationStatus = entry.lastVerifiedAt ? 'verified' : 'registered';
          }
        }
      }

      if (this.isModelCoolingDown(item.provider, item.model)) {
        rejectedCandidates.push({
          provider: item.provider,
          model: item.model,
          reason: 'model_temporarily_unavailable',
        });
        cooldownBackups.push({ candidate: item, entry });
        continue;
      }

      const providerHealth = this.health.get(item.provider);
      if (providerHealth?.authFailed) {
        rejectedCandidates.push({
          provider: item.provider,
          model: item.model,
          reason: 'provider_auth_failed',
        });
        continue;
      }
      if (!this.isProviderHealthy(item.provider)) {
        rejectedCandidates.push({
          provider: item.provider,
          model: item.model,
          reason: 'provider_in_cooldown',
        });
        cooldownBackups.push({ candidate: item, entry });
        continue;
      }

      eligible.push({
        candidate: item,
        entry,
        score: 1000 - idx * 25,
        reasons: [`aux:${operation}`, `caps:${capReqs.requiredCapabilities.join('+')}`],
        baseIndex: idx,
      });
    }

    const finalEntries = [
      ...eligible,
      ...cooldownBackups.map((b, i) => ({
        candidate: b.candidate,
        entry: b.entry,
        score: 100 - i * 10,
        reasons: ['cooldown_demoted_backup'],
        baseIndex: 1000 + i,
      })),
    ];

    const candidates = finalEntries.map((e) => e.candidate);
    const trace: RoutingDecisionTrace = {
      requestedTask: 'normal',
      requiredCapabilities: capReqs.requiredCapabilities,
      preferredCapabilities: capReqs.preferredCapabilities,
      selectedProvider: candidates[0]?.provider ?? null,
      selectedModel: candidates[0]?.model ?? null,
      eligibleCandidates: finalEntries.map((e) => ({
        provider: e.candidate.provider,
        model: e.candidate.model,
        modelOrigin: e.entry.modelOrigin,
        isDynamicRoute: e.entry.isDynamicRoute,
        score: e.score,
        reasons: e.reasons,
      })),
      rejectedCandidates,
      fallbackUsed: false,
      telemetryRanked: false,
    };

    return { candidates, trace };
  }

  /**
   * Executes an auxiliary text-generation workload (`prompt_polish`, `style_training`,
   * `memory_evolution`, `study_pack_generation`, `svg_diagram_generation`,
   * `media_prompt_enhancement`) through the unified ModelRouter architecture with
   * centralized V1 allowlist enforcement, per-model failure isolation, telemetry, and fallback.
   */
  async executeAuxiliaryText<T = string>(
    operation: AuxiliaryTextOperationKind,
    request: {
      systemInstruction: string;
      prompt: string;
      nonGeminiSystemInstruction?: string;
    },
    options?: AuxiliaryTextExecutionOptions<T>,
  ): Promise<AuxiliaryTextExecutionResult<T>> {
    const parentSignal = options?.parentSignal;
    const requireStructured = options?.responseMimeType === 'application/json';
    const { candidates, trace } = this.selectAuxiliaryCandidatesWithTrace(operation, {
      requireStructuredOutput: requireStructured,
      timeoutMs: options?.timeoutMs,
    });

    if (candidates.length === 0) {
      throw new ProviderError({
        provider: 'gemini',
        code: 'auth_error',
        retryable: false,
        message: `No approved configured AI models are available for ${operation}.`,
      });
    }

    const attemptedModels: string[] = [];
    let lastError: unknown = null;

    for (let idx = 0; idx < candidates.length; idx++) {
      const candidate = candidates[idx];
      const adapter = this.adapters[candidate.provider];
      const isFallback = idx > 0;
      attemptedModels.push(candidate.model);

      if (parentSignal?.aborted) {
        throw new ProviderError({
          provider: candidate.provider,
          code: 'aborted',
          retryable: false,
          modelId: candidate.model,
          message: 'Request aborted by client',
        });
      }

      const attemptStart = this.now();
      const attemptController = new AbortController();
      const timeoutMs = options?.timeoutMs ?? candidate.timeoutMs;
      const timer = setTimeout(() => attemptController.abort(), timeoutMs);
      const onOuterAbort = () => attemptController.abort();
      parentSignal?.addEventListener('abort', onOuterAbort, { once: true });

      try {
        const effectiveSystem = composeUltronSystemInstruction(
          candidate.provider !== 'gemini' && request.nonGeminiSystemInstruction
            ? request.nonGeminiSystemInstruction
            : request.systemInstruction,
          { compact: true },
        );

        const streamRes = await adapter.streamChat(
          {
            model: candidate.model,
            systemInstruction: effectiveSystem,
            history: [],
            prompt: request.prompt,
            userPrompt: request.prompt,
            lowLatency: options?.lowLatency ?? candidate.lowLatency,
            temperature: options?.temperature,
            maxTokens: options?.maxTokens,
            responseMimeType:
              candidate.provider === 'gemini' ? options?.responseMimeType : undefined,
            responseSchema:
              candidate.provider === 'gemini' ? options?.responseSchema : undefined,
            signal: attemptController.signal,
          },
          {},
        );

        if (parentSignal?.aborted) {
          throw new ProviderError({
            provider: candidate.provider,
            code: 'aborted',
            retryable: false,
            modelId: candidate.model,
            message: 'Request aborted by client',
          });
        }

        const rawText = sanitizeUltronIdentity(streamRes.text);
        const parsedData = options?.parseOutput
          ? options.parseOutput(rawText, candidate.provider, candidate.model)
          : (rawText as unknown as T);

        const latencyMs = streamRes.latencyMs ?? Math.max(1, this.now() - attemptStart);
        const verifiedCap: CapabilityKey =
          operation === 'svg_diagram_generation'
            ? 'output_svg'
            : requireStructured
              ? 'structured_output'
              : 'output_text';

        this.recordSuccess(candidate.provider, latencyMs, {
          requestedModel: streamRes.requestedModel || candidate.model,
          actualModel: streamRes.actualModel || streamRes.model,
          task: operation,
          ttftMs: streamRes.ttftMs,
          fallbackUsed: isFallback,
          verifiedCapability: verifiedCap,
        });

        trace.selectedProvider = candidate.provider;
        trace.selectedModel = streamRes.actualModel || streamRes.model;
        trace.fallbackUsed = isFallback;

        return {
          data: parsedData,
          rawText,
          label: candidate.label,
          isFallback,
          fallbackUsed: isFallback,
          provider: candidate.provider,
          model: streamRes.model,
          requestedModel: streamRes.requestedModel || candidate.model,
          actualModel: streamRes.actualModel || streamRes.model,
          attemptedModels,
          routingTrace: trace,
        };
      } catch (err) {
        lastError = err;
        const durationMs = Math.max(0, this.now() - attemptStart);

        if (parentSignal?.aborted) {
          this.recordFailure(candidate.provider, 'aborted', {
            requestedModel: candidate.model,
            task: operation,
            durationMs,
            fallbackUsed: isFallback,
          });
          throw new ProviderError({
            provider: candidate.provider,
            code: 'aborted',
            retryable: false,
            modelId: candidate.model,
            message: 'Request aborted by client',
          });
        }

        if (err instanceof ProviderError) {
          this.recordFailure(candidate.provider, err.code, {
            requestedModel: candidate.model,
            task: operation,
            durationMs,
            retryAfterMs: err.retryAfterMs,
            fallbackUsed: isFallback,
          });
        } else if (attemptController.signal.aborted) {
          this.recordFailure(candidate.provider, 'timeout', {
            requestedModel: candidate.model,
            task: operation,
            durationMs,
            fallbackUsed: isFallback,
          });
        }
        // If `parseOutput` threw a non-ProviderError (e.g., malformed JSON), fall back cleanly
        // to the next approved model without falsely penalizing provider health.
      } finally {
        clearTimeout(timer);
        parentSignal?.removeEventListener('abort', onOuterAbort);
      }
    }

    throw lastError instanceof Error
      ? lastError
      : new Error(`All approved AI models failed for ${operation}.`);
  }

  /**
   * Returns honest, secret-free runtime health & verification status for each of the
   * four approved V1 models, clearly distinguishing registered, configured, reachable,
   * tested, and verified states.
   */
  getApprovedModelsHealth(): ApprovedModelHealthReport[] {
    const currentNow = this.now();
    return V1_APPROVED_CHAT_MODELS.map((spec) => {
      const entry = this.registry.getModelById(spec.modelId, spec.providerId);
      const configured = this.isProviderConfigured(spec.providerId);
      const cooldownUntil = this.getModelCooldownUntil(spec.providerId, spec.modelId);
      const modelCoolingDown = currentNow < cooldownUntil;
      const mState = this.modelHealth.get(makeModelKey(spec.providerId, spec.modelId));

      // Auto-recover display status if cooldown expired
      let verificationStatus = entry?.verificationStatus ?? 'registered';
      if (
        verificationStatus === 'temporarily_unavailable' &&
        !modelCoolingDown &&
        entry &&
        entry.cooldownUntil > 0 &&
        currentNow >= entry.cooldownUntil
      ) {
        verificationStatus = entry.lastVerifiedAt ? 'verified' : 'registered';
      }

      const verified =
        verificationStatus === 'verified' && Boolean(entry?.lastVerifiedAt);

      return {
        modelId: spec.modelId,
        providerId: spec.providerId,
        modelOrigin: entry?.modelOrigin ?? 'dynamic',
        displayName: entry?.displayName ?? spec.modelId,
        role: spec.role,
        registered: Boolean(entry),
        v1Approved: true,
        configured,
        reachable: configured ? (entry?.reachable ?? null) : false,
        tested: Boolean(entry?.tested),
        verified,
        verificationStatus,
        verifiedCapabilities: { ...(entry?.verifiedCapabilities ?? {}) },
        modelCoolingDown,
        modelCooldownUntil: modelCoolingDown ? cooldownUntil : 0,
        lastVerifiedAt: entry?.lastVerifiedAt ?? null,
        lastProbeAt: entry?.lastProbeAt ?? null,
        lastProbeLatencyMs: entry?.lastProbeLatencyMs ?? null,
        lastErrorCode: entry?.lastErrorCode ?? mState?.lastErrorCode,
        actualModel: mState?.actualModel,
      };
    });
  }

  /**
   * Performs a safe, bounded, deduplicated live verification probe across all four
   * approved V1 models using existing server credentials and tiny non-sensitive prompts.
   * Never claims a model is verified unless its live upstream call returns non-empty output.
   */
  async verifyApprovedModels(options?: {
    force?: boolean;
    signal?: AbortSignal;
    timeoutMs?: number;
  }): Promise<ModelVerificationProbeSummary> {
    const currentNow = this.now();
    if (
      !options?.force &&
      this.lastVerificationSummary &&
      currentNow - this.lastVerificationSummary.probedAt < VERIFICATION_PROBE_CACHE_TTL_MS
    ) {
      return {
        ...this.lastVerificationSummary,
        cached: true,
        models: this.getApprovedModelsHealth(),
      };
    }

    if (this.inFlightVerification) {
      return this.inFlightVerification;
    }

    const probeTimeoutMs = Math.min(
      15_000,
      Math.max(2_000, options?.timeoutMs ?? VERIFICATION_PROBE_TIMEOUT_MS),
    );

    const runVerification = async (): Promise<ModelVerificationProbeSummary> => {
      await Promise.all(
        V1_APPROVED_CHAT_MODELS.map(async (spec) => {
          const adapter = this.adapters[spec.providerId];
          if (!adapter || !adapter.isConfigured()) {
            this.registry.updateModelVerification({
              modelId: spec.modelId,
              providerId: spec.providerId,
              status: 'unverified',
              nowMs: this.now(),
              tested: false,
              reachable: false,
              isProbe: true,
              probeLatencyMs: null,
            });
            return;
          }

          const startedAt = this.now();
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), probeTimeoutMs);
          const onOuterAbort = () => controller.abort();
          options?.signal?.addEventListener('abort', onOuterAbort, { once: true });

          try {
            const res = await adapter.streamChat(
              {
                model: spec.modelId,
                systemInstruction: 'Reply with only the word OK.',
                history: [],
                prompt: 'OK',
                userPrompt: 'OK',
                lowLatency: true,
                maxTokens: 256,
                signal: controller.signal,
              },
              {},
            );

            const latencyMs = res.latencyMs ?? Math.max(1, this.now() - startedAt);
            if (!res.text || !res.text.trim()) {
              this.recordFailure(spec.providerId, 'empty_response', {
                requestedModel: spec.modelId,
                durationMs: latencyMs,
                task: 'fast',
                isProbe: true,
              });
              return;
            }

            this.recordSuccess(spec.providerId, latencyMs, {
              requestedModel: res.requestedModel || spec.modelId,
              actualModel: res.actualModel || res.model,
              task: 'fast',
              ttftMs: res.ttftMs,
              verifiedCapability: 'output_text',
              isProbe: true,
            });
          } catch (err) {
            const durationMs = Math.max(1, this.now() - startedAt);
            if (options?.signal?.aborted) {
              return;
            }
            const pErr =
              err instanceof ProviderError
                ? err
                : new ProviderError({
                    provider: spec.providerId,
                    code: controller.signal.aborted ? 'timeout' : 'network_error',
                    retryable: true,
                    modelId: spec.modelId,
                    message: err instanceof Error ? err.message : String(err),
                  });

            this.recordFailure(spec.providerId, pErr.code, {
              requestedModel: spec.modelId,
              durationMs,
              retryAfterMs: pErr.retryAfterMs,
              task: 'fast',
              isProbe: true,
            });
          } finally {
            clearTimeout(timer);
            options?.signal?.removeEventListener('abort', onOuterAbort);
          }
        }),
      );

      const models = this.getApprovedModelsHealth();
      const verifiedCount = models.filter((m) => m.verified).length;
      const summary: ModelVerificationProbeSummary = {
        probedAt: this.now(),
        cached: false,
        allApprovedVerified: verifiedCount === models.length,
        verifiedCount,
        totalApproved: models.length,
        models,
      };
      this.lastVerificationSummary = summary;
      return summary;
    };

    this.inFlightVerification = runVerification().finally(() => {
      this.inFlightVerification = null;
    });
    return this.inFlightVerification;
  }

  private buildAuxiliaryPlan(
    operation: AuxiliaryTextOperationKind,
    timeoutOverrideMs?: number,
  ): RouteCandidate[] {
    const t = (fallbackMs: number) => timeoutOverrideMs ?? fallbackMs;
    switch (operation) {
      case 'study_pack_generation':
      case 'svg_diagram_generation':
        return [
          {
            provider: 'gemini',
            model: 'gemini-4-hydrogen',
            label: 'gemini-4-hydrogen',
            lowLatency: operation === 'study_pack_generation',
            timeoutMs: t(26_000),
            fastFailOnRateLimit: true,
          },
          {
            provider: 'gemini',
            model: 'gemini-3.1-flash-lite',
            label: 'gemini-3.1-flash-lite',
            lowLatency: false,
            timeoutMs: t(24_000),
            fastFailOnRateLimit: true,
          },
          {
            provider: 'groq',
            model: 'openai/gpt-oss-120b',
            label: 'openai/gpt-oss-120b (Groq)',
            lowLatency: false,
            timeoutMs: t(20_000),
            fastFailOnRateLimit: true,
          },
          {
            provider: 'groq',
            model: 'openai/gpt-oss-20b',
            label: 'openai/gpt-oss-20b (Groq)',
            lowLatency: true,
            timeoutMs: t(16_000),
            fastFailOnRateLimit: true,
          },
        ];

      case 'prompt_polish':
      case 'style_training':
      case 'memory_evolution':
      case 'media_prompt_enhancement':
      default:
        return [
          {
            provider: 'gemini',
            model: 'gemini-3.1-flash-lite',
            label: 'gemini-3.1-flash-lite',
            lowLatency: true,
            timeoutMs: t(8_500),
            fastFailOnRateLimit: true,
          },
          {
            provider: 'gemini',
            model: 'gemini-4-hydrogen',
            label: 'gemini-4-hydrogen',
            lowLatency: true,
            timeoutMs: t(9_500),
            fastFailOnRateLimit: true,
          },
          {
            provider: 'groq',
            model: 'openai/gpt-oss-20b',
            label: 'openai/gpt-oss-20b (Groq)',
            lowLatency: true,
            timeoutMs: t(7_000),
            fastFailOnRateLimit: true,
          },
          {
            provider: 'groq',
            model: 'openai/gpt-oss-120b',
            label: 'openai/gpt-oss-120b (Groq)',
            lowLatency: true,
            timeoutMs: t(9_000),
            fastFailOnRateLimit: true,
          },
        ];
    }
  }

  private buildRawPlan(taskKind: TaskKind): RouteCandidate[] {
    const openAiModel = this.adapters.openai.defaultModel;
    const anthropicModel = this.adapters.anthropic.defaultModel;
    const perplexityModel = this.adapters.perplexity.defaultModel;
    const deepseekModel = this.adapters.deepseek.defaultModel;
    const grokModel = this.adapters.grok.defaultModel;
    const geminiDefault = this.adapters.gemini.defaultModel || 'gemini-4-hydrogen';
    const groqDefault = this.adapters.groq.defaultModel || 'openai/gpt-oss-20b';
    const openRouterModel = this.adapters.openrouter.defaultModel;

    switch (taskKind) {
      case 'fast':
        return [
          {
            provider: 'groq',
            model: groqDefault,
            label: `${groqDefault} (Groq)`,
            lowLatency: true,
            timeoutMs: 14_000,
            fastFailOnRateLimit: true,
          },
          {
            provider: 'gemini',
            model: 'gemini-3.1-flash-lite',
            label: 'gemini-3.1-flash-lite',
            lowLatency: true,
            timeoutMs: 16_000,
            fastFailOnRateLimit: true,
          },
          {
            provider: 'gemini',
            model: geminiDefault,
            label: geminiDefault,
            lowLatency: true,
            timeoutMs: 18_000,
            fastFailOnRateLimit: true,
          },
          {
            provider: 'groq',
            model: 'openai/gpt-oss-120b',
            label: 'openai/gpt-oss-120b (Groq)',
            lowLatency: true,
            timeoutMs: 18_000,
            fastFailOnRateLimit: true,
          },
          {
            provider: 'openai',
            model: openAiModel,
            label: `${openAiModel} (OpenAI)`,
            lowLatency: true,
            timeoutMs: 18_000,
            fastFailOnRateLimit: false,
          },
          {
            provider: 'grok',
            model: grokModel,
            label: `${grokModel} (xAI Grok)`,
            lowLatency: true,
            timeoutMs: 18_000,
            fastFailOnRateLimit: false,
          },
          {
            provider: 'openrouter',
            model: openRouterModel,
            label: `${openRouterModel} (OpenRouter)`,
            lowLatency: true,
            timeoutMs: 20_000,
            fastFailOnRateLimit: true,
          },
          {
            provider: 'openrouter',
            model: 'openrouter/free',
            label: 'openrouter/free (OpenRouter)',
            lowLatency: true,
            timeoutMs: 20_000,
            fastFailOnRateLimit: true,
          },
        ];

      case 'grounded_search':
        // Stage 3, 6 & 10: Grounded search plan contains ONLY providers with true web_search capability.
        return [
          {
            provider: 'perplexity',
            model: perplexityModel,
            label: `${perplexityModel} (Perplexity)`,
            useWebSearch: true,
            timeoutMs: 24_000,
            fastFailOnRateLimit: true,
          },
          {
            provider: 'gemini',
            model: geminiDefault,
            label: `${geminiDefault} (Google Search)`,
            useWebSearch: true,
            timeoutMs: 25_000,
            fastFailOnRateLimit: true,
          },
                    {
            provider: 'gemini',
            model: 'gemini-3.5-flash-lite',
            label: 'gemini-3.5-flash-lite (Google Search)',
            useWebSearch: true,
            timeoutMs: 20_000,
            fastFailOnRateLimit: true,
          },
          {
            provider: 'gemini',
            model: 'gemini-3.5-flash',
            label: 'gemini-3.5-flash (Google Search)',
            useWebSearch: true,
            timeoutMs: 20_000,
            fastFailOnRateLimit: true,
          },
{
            provider: 'gemini',
            model: 'gemini-3.1-flash-lite',
            label: 'gemini-3.1-flash-lite (Google Search)',
            useWebSearch: true,
            timeoutMs: 20_000,
            fastFailOnRateLimit: true,
          },
        ];

      case 'code':
      case 'canvas':
        return [
          {
            provider: 'anthropic',
            model: anthropicModel,
            label: `${anthropicModel} (Anthropic)`,
            timeoutMs: 28_000,
            fastFailOnRateLimit: false,
          },
          {
            provider: 'deepseek',
            model: deepseekModel,
            label: `${deepseekModel} (DeepSeek)`,
            timeoutMs: 28_000,
            fastFailOnRateLimit: false,
          },
          {
            provider: 'openai',
            model: openAiModel,
            label: `${openAiModel} (OpenAI)`,
            timeoutMs: 25_000,
            fastFailOnRateLimit: false,
          },
          {
            provider: 'gemini',
            model: geminiDefault,
            label: geminiDefault,
            timeoutMs: 25_000,
            fastFailOnRateLimit: true,
          },
          {
            provider: 'groq',
            model: 'openai/gpt-oss-120b',
            label: 'openai/gpt-oss-120b (Groq)',
            timeoutMs: 18_000,
            fastFailOnRateLimit: true,
          },
          {
            provider: 'gemini',
            model: 'gemini-3.1-flash-lite',
            label: 'gemini-3.1-flash-lite',
            timeoutMs: 18_000,
            fastFailOnRateLimit: true,
          },
          {
            provider: 'groq',
            model: groqDefault,
            label: `${groqDefault} (Groq)`,
            timeoutMs: 16_000,
            fastFailOnRateLimit: true,
          },
          {
            provider: 'openrouter',
            model: openRouterModel,
            label: `${openRouterModel} (OpenRouter)`,
            timeoutMs: 22_000,
            fastFailOnRateLimit: true,
          },
        ];

      case 'reasoning':
      case 'debate_proposer':
        return [
          {
            provider: 'openai',
            model: openAiModel,
            label: `${openAiModel} (OpenAI)`,
            timeoutMs: 25_000,
            fastFailOnRateLimit: false,
          },
          {
            provider: 'deepseek',
            model: deepseekModel,
            label: `${deepseekModel} (DeepSeek)`,
            timeoutMs: 28_000,
            fastFailOnRateLimit: false,
          },
          {
            provider: 'anthropic',
            model: anthropicModel,
            label: `${anthropicModel} (Anthropic)`,
            timeoutMs: 26_000,
            fastFailOnRateLimit: false,
          },
          {
            provider: 'groq',
            model: 'openai/gpt-oss-120b',
            label: 'openai/gpt-oss-120b (Groq)',
            timeoutMs: 18_000,
            fastFailOnRateLimit: true,
          },
          {
            provider: 'groq',
            model: 'llama-3.3-70b-versatile',
            label: 'llama-3.3-70b-versatile (Groq)',
            timeoutMs: 18_000,
            fastFailOnRateLimit: true,
          },
          {
            provider: 'gemini',
            model: geminiDefault,
            label: geminiDefault,
            timeoutMs: 24_000,
            fastFailOnRateLimit: true,
          },
          {
            provider: 'gemini',
            model: 'gemini-3.1-flash-lite',
            label: 'gemini-3.1-flash-lite',
            timeoutMs: 18_000,
            fastFailOnRateLimit: true,
          },
          {
            provider: 'groq',
            model: groqDefault,
            label: `${groqDefault} (Groq)`,
            timeoutMs: 16_000,
            fastFailOnRateLimit: true,
          },
          {
            provider: 'openrouter',
            model: openRouterModel,
            label: `${openRouterModel} (OpenRouter)`,
            timeoutMs: 22_000,
            fastFailOnRateLimit: true,
          },
        ];

      case 'debate_challenger':
        return [
          {
            provider: 'grok',
            model: grokModel,
            label: `${grokModel} (xAI Grok)`,
            timeoutMs: 24_000,
            fastFailOnRateLimit: false,
          },
          {
            provider: 'anthropic',
            model: anthropicModel,
            label: `${anthropicModel} (Anthropic)`,
            timeoutMs: 25_000,
            fastFailOnRateLimit: false,
          },
          {
            provider: 'groq',
            model: groqDefault,
            label: `${groqDefault} (Groq)`,
            timeoutMs: 16_000,
            fastFailOnRateLimit: true,
          },
          {
            provider: 'groq',
            model: 'llama-3.3-70b-versatile',
            label: 'llama-3.3-70b-versatile (Groq)',
            timeoutMs: 18_000,
            fastFailOnRateLimit: true,
          },
          {
            provider: 'openai',
            model: openAiModel,
            label: `${openAiModel} (OpenAI)`,
            timeoutMs: 22_000,
            fastFailOnRateLimit: false,
          },
          {
            provider: 'openrouter',
            model: openRouterModel,
            label: `${openRouterModel} (OpenRouter)`,
            timeoutMs: 22_000,
            fastFailOnRateLimit: true,
          },
          {
            provider: 'gemini',
            model: 'gemini-3.1-flash-lite',
            label: 'gemini-3.1-flash-lite',
            timeoutMs: 18_000,
            fastFailOnRateLimit: true,
          },
          {
            provider: 'gemini',
            model: geminiDefault,
            label: geminiDefault,
            timeoutMs: 22_000,
            fastFailOnRateLimit: true,
          },
          {
            provider: 'groq',
            model: 'openai/gpt-oss-120b',
            label: 'openai/gpt-oss-120b (Groq)',
            timeoutMs: 18_000,
            fastFailOnRateLimit: true,
          },
        ];

      case 'debate_analyst':
        return [
          {
            provider: 'deepseek',
            model: deepseekModel,
            label: `${deepseekModel} (DeepSeek)`,
            timeoutMs: 25_000,
            fastFailOnRateLimit: false,
          },
          {
            provider: 'perplexity',
            model: perplexityModel,
            label: `${perplexityModel} (Perplexity)`,
            useWebSearch: true,
            timeoutMs: 24_000,
            fastFailOnRateLimit: false,
          },
          {
            provider: 'groq',
            model: 'qwen/qwen3.8-27b',
            label: 'qwen/qwen3.8-27b (Groq)',
            timeoutMs: 16_000,
            fastFailOnRateLimit: true,
          },
          {
            provider: 'gemini',
            model: 'gemini-3.1-flash-lite',
            label: 'gemini-3.1-flash-lite',
            useWebSearch: true,
            timeoutMs: 18_000,
            fastFailOnRateLimit: true,
          },
          {
            provider: 'groq',
            model: 'openai/gpt-oss-120b',
            label: 'openai/gpt-oss-120b (Groq)',
            timeoutMs: 18_000,
            fastFailOnRateLimit: true,
          },
          {
            provider: 'gemini',
            model: geminiDefault,
            label: geminiDefault,
            useWebSearch: true,
            timeoutMs: 22_000,
            fastFailOnRateLimit: true,
          },
          {
            provider: 'groq',
            model: groqDefault,
            label: `${groqDefault} (Groq)`,
            timeoutMs: 16_000,
            fastFailOnRateLimit: true,
          },
          {
            provider: 'openrouter',
            model: openRouterModel,
            label: `${openRouterModel} (OpenRouter)`,
            timeoutMs: 22_000,
            fastFailOnRateLimit: true,
          },
        ];

      case 'debate_judge':
        return [
          {
            provider: 'gemini',
            model: geminiDefault,
            label: geminiDefault,
            useWebSearch: true,
            timeoutMs: 25_000,
            fastFailOnRateLimit: true,
          },
          {
            provider: 'anthropic',
            model: anthropicModel,
            label: `${anthropicModel} (Anthropic)`,
            timeoutMs: 26_000,
            fastFailOnRateLimit: false,
          },
          {
            provider: 'openai',
            model: openAiModel,
            label: `${openAiModel} (OpenAI)`,
            timeoutMs: 25_000,
            fastFailOnRateLimit: false,
          },
          {
            provider: 'deepseek',
            model: deepseekModel,
            label: `${deepseekModel} (DeepSeek)`,
            timeoutMs: 26_000,
            fastFailOnRateLimit: false,
          },
          {
            provider: 'gemini',
            model: 'gemini-3.1-flash-lite',
            label: 'gemini-3.1-flash-lite',
            useWebSearch: true,
            timeoutMs: 20_000,
            fastFailOnRateLimit: true,
          },
          {
            provider: 'groq',
            model: 'openai/gpt-oss-120b',
            label: 'openai/gpt-oss-120b (Groq)',
            timeoutMs: 18_000,
            fastFailOnRateLimit: true,
          },
          {
            provider: 'groq',
            model: groqDefault,
            label: `${groqDefault} (Groq)`,
            timeoutMs: 16_000,
            fastFailOnRateLimit: true,
          },
          {
            provider: 'groq',
            model: 'llama-3.3-70b-versatile',
            label: 'llama-3.3-70b-versatile (Groq)',
            timeoutMs: 18_000,
            fastFailOnRateLimit: true,
          },
          {
            provider: 'openrouter',
            model: openRouterModel,
            label: `${openRouterModel} (OpenRouter)`,
            timeoutMs: 22_000,
            fastFailOnRateLimit: true,
          },
        ];

      case 'normal':
      default:
        return [
          {
            provider: 'gemini',
            model: geminiDefault,
            label: geminiDefault,
            timeoutMs: 24_000,
            fastFailOnRateLimit: true,
          },
          {
            provider: 'openai',
            model: openAiModel,
            label: `${openAiModel} (OpenAI)`,
            timeoutMs: 24_000,
            fastFailOnRateLimit: false,
          },
          {
            provider: 'anthropic',
            model: anthropicModel,
            label: `${anthropicModel} (Anthropic)`,
            timeoutMs: 25_000,
            fastFailOnRateLimit: false,
          },
          {
            provider: 'deepseek',
            model: deepseekModel,
            label: `${deepseekModel} (DeepSeek)`,
            timeoutMs: 25_000,
            fastFailOnRateLimit: false,
          },
          {
            provider: 'grok',
            model: grokModel,
            label: `${grokModel} (xAI Grok)`,
            timeoutMs: 24_000,
            fastFailOnRateLimit: false,
          },
          {
            provider: 'gemini',
            model: 'gemini-3.1-flash-lite',
            label: 'gemini-3.1-flash-lite',
            timeoutMs: 18_000,
            fastFailOnRateLimit: true,
          },
          {
            provider: 'groq',
            model: 'openai/gpt-oss-120b',
            label: 'openai/gpt-oss-120b (Groq)',
            timeoutMs: 18_000,
            fastFailOnRateLimit: true,
          },
          {
            provider: 'groq',
            model: groqDefault,
            label: `${groqDefault} (Groq)`,
            timeoutMs: 16_000,
            fastFailOnRateLimit: true,
          },
          {
            provider: 'groq',
            model: 'llama-3.3-70b-versatile',
            label: 'llama-3.3-70b-versatile (Groq)',
            timeoutMs: 18_000,
            fastFailOnRateLimit: true,
          },
          {
            provider: 'openrouter',
            model: openRouterModel,
            label: `${openRouterModel} (OpenRouter)`,
            timeoutMs: 22_000,
            fastFailOnRateLimit: true,
          },
          {
            provider: 'openrouter',
            model: 'openrouter/free',
            label: 'openrouter/free (OpenRouter)',
            timeoutMs: 22_000,
            fastFailOnRateLimit: true,
          },
        ];
    }
  }
}

export const defaultModelRouter = new ModelRouter();


