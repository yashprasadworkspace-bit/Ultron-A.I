import type {
  AttachmentPayload,
  GroundedCitation,
  GroundedClaimSupport,
  HistoryItem,
  ResearchGroundingReport,
  SkillPayload,
} from '../contextBudget.ts';

export type { GroundedCitation, GroundedClaimSupport, ResearchGroundingReport };

export type ProviderId =
  | 'gemini'
  | 'openai'
  | 'anthropic'
  | 'perplexity'
  | 'deepseek'
  | 'grok'
  | 'groq'
  | 'openrouter';

/**
 * Origin vendor / creator of a model (distinct from the serving API ProviderId).
 * For example, `openai/gpt-oss-120b` served via Groq has `providerId: 'groq'` and `modelOrigin: 'openai'`.
 */
export type ModelOrigin =
  | 'google'
  | 'openai'
  | 'anthropic'
  | 'perplexity'
  | 'deepseek'
  | 'xai'
  | 'meta'
  | 'qwen'
  | 'nvidia'
  | 'dynamic';

export type TaskKind =
  | 'normal'
  | 'fast'
  | 'code'
  | 'reasoning'
  | 'grounded_search'
  | 'canvas'
  | 'debate_proposer'
  | 'debate_challenger'
  | 'debate_analyst'
  | 'debate_judge';

/**
 * Dedicated non-chat operation types that execute through specialized pipelines
 * (`transcribeAudioBuffer`, `synthesizeHumanSpeech`, `generateStudioImage`, `generateStudioVideo`, etc.)
 * rather than generic `streamChat()`.
 */
export type AuxiliaryTextOperationKind =
  | 'study_pack_generation'
  | 'prompt_polish'
  | 'style_training'
  | 'memory_evolution'
  | 'svg_diagram_generation'
  | 'media_prompt_enhancement';

export type DedicatedOperationKind =
  | 'audio_transcription'
  | 'speech_synthesis'
  | 'image_generation'
  | 'video_generation'
  | AuxiliaryTextOperationKind;

export type UltronWorkloadKind = TaskKind | DedicatedOperationKind;

/**
 * Strict 3-state capability representation.
 * Unknown capabilities must NEVER be treated as supported when selecting a model for a required capability.
 */
export type CapabilityState = 'supported' | 'unsupported' | 'unknown';

export type CapabilityKey =
  // Input Modalities
  | 'input_text'
  | 'input_image'
  | 'input_audio'
  | 'input_video'
  | 'input_document'
  // Output Modalities
  | 'output_text'
  | 'output_structured'
  | 'output_image'
  | 'output_audio'
  | 'output_video'
  | 'output_svg'
  // Execution Capabilities
  | 'streaming'
  | 'function_calling'
  | 'tool_execution'
  | 'structured_output'
  | 'web_search';

export type CapabilityMatrix = Record<CapabilityKey, CapabilityState>;

/**
 * Three distinct capability layers required by Stage 1 & Stage 4:
 * 1. `model`: Native model capability
 * 2. `provider`: Serving provider endpoint capability
 * 3. `ultronAdapter`: Actual implemented support in Ultron's backend adapter/pipeline
 */
export interface ThreeLayerCapabilities {
  model: CapabilityMatrix;
  provider: CapabilityMatrix;
  ultronAdapter: CapabilityMatrix;
}

/**
 * Evaluates effective capability state across all 3 layers (model, provider, ultronAdapter).
 * - Returns `'supported'` ONLY when all 3 layers are `'supported'`.
 * - Returns `'unsupported'` if ANY layer is `'unsupported'`.
 * - Otherwise returns `'unknown'`.
 */
export function resolveEffectiveCapability(
  layers: ThreeLayerCapabilities,
  key: CapabilityKey,
): CapabilityState {
  const states: CapabilityState[] = [
    layers.model[key],
    layers.provider[key],
    layers.ultronAdapter[key],
  ];
  if (states.some((s) => s === 'unsupported')) {
    return 'unsupported';
  }
  if (states.every((s) => s === 'supported')) {
    return 'supported';
  }
  return 'unknown';
}

export function resolveEffectiveCapabilityMatrix(
  layers: ThreeLayerCapabilities,
): CapabilityMatrix {
  const keys: CapabilityKey[] = [
    'input_text',
    'input_image',
    'input_audio',
    'input_video',
    'input_document',
    'output_text',
    'output_structured',
    'output_image',
    'output_audio',
    'output_video',
    'output_svg',
    'streaming',
    'function_calling',
    'tool_execution',
    'structured_output',
    'web_search',
  ];
  const out = {} as CapabilityMatrix;
  for (const k of keys) {
    out[k] = resolveEffectiveCapability(layers, k);
  }
  return out;
}

export type ProviderConfigurationState = 'not_configured' | 'configured';

export type ProviderOperationalState =
  | 'unknown'
  | 'operational'
  | 'degraded'
  | 'rate_limited'
  | 'auth_failed'
  | 'cooldown';

export type ModelVerificationStatus =
  | 'registered'
  | 'unverified'
  | 'verified'
  | 'temporarily_unavailable'
  | 'not_found'
  | 'access_restricted'
  | 'unsupported'
  | 'unknown';

export type ProviderErrorCode =
  | 'auth_error'
  | 'rate_limit'
  | 'timeout'
  | 'server_error'
  | 'bad_request'
  | 'network_error'
  | 'aborted'
  | 'empty_response'
  | 'model_not_found'
  | 'access_restricted'
  | 'unsupported_capability'
  | 'context_limit_exceeded'
  | 'unknown_error';

export class ProviderError extends Error {
  readonly provider: ProviderId;
  readonly code: ProviderErrorCode;
  readonly status?: number;
  readonly statusCode?: number;
  readonly retryable: boolean;
  readonly rateLimited: boolean;
  readonly authFailed: boolean;
  readonly retryAfterMs?: number;
  readonly modelId?: string;

  constructor(params: {
    provider: ProviderId;
    code?: ProviderErrorCode;
    message: string;
    status?: number;
    statusCode?: number;
    retryable: boolean;
    rateLimited?: boolean;
    authFailed?: boolean;
    retryAfterMs?: number;
    modelId?: string;
  }) {
    super(params.message);
    this.name = 'ProviderError';
    this.provider = params.provider;
    const resolvedStatus = params.status ?? params.statusCode;
    this.status = resolvedStatus;
    this.statusCode = resolvedStatus;
    this.retryable = params.retryable;
    this.rateLimited = Boolean(
      params.rateLimited || params.code === 'rate_limit' || resolvedStatus === 429,
    );
    this.authFailed = Boolean(
      params.authFailed ||
        params.code === 'auth_error' ||
        resolvedStatus === 401,
    );
    this.code =
      params.code ??
      (this.authFailed
        ? 'auth_error'
        : this.rateLimited
          ? 'rate_limit'
          : resolvedStatus === 404
            ? 'model_not_found'
            : resolvedStatus === 403
              ? 'access_restricted'
              : resolvedStatus && resolvedStatus >= 500
                ? 'server_error'
                : 'unknown_error');
    this.retryAfterMs = params.retryAfterMs;
    this.modelId = params.modelId;
  }
}

export type FetchLike = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>;

export interface UnifiedChatRequest {
  model: string;
  systemInstruction: string;
  history: HistoryItem[];
  prompt: string;
  userPrompt?: string;
  attachments?: AttachmentPayload[];
  skills?: SkillPayload[];
  taskKind?: TaskKind;
  useWebSearch?: boolean;
  lowLatency?: boolean;
  temperature?: number;
  maxTokens?: number;
  responseMimeType?: 'application/json' | 'text/plain';
  responseSchema?: Record<string, unknown>;
  signal: AbortSignal;
}

export interface ProviderStreamCallbacks {
  onDelta?: (piece: string, fullSoFar: string) => void;
  onReasoning?: (thought: string) => void;
  onCitations?: (citations: GroundedCitation[]) => void;
}

export type UnifiedStreamEvent =
  | { type: 'delta'; text: string }
  | { type: 'reasoning_delta'; text: string }
  | { type: 'citations'; citations: GroundedCitation[] }
  | {
      type: 'done';
      text: string;
      citations: GroundedCitation[];
      provider: ProviderId;
      model: string;
      requestedModel?: string;
      actualModel?: string;
    };

export interface ProviderStreamResult {
  text: string;
  citations: GroundedCitation[];
  provider: ProviderId;
  model: string;
  requestedModel?: string;
  actualModel?: string;
  latencyMs?: number;
  ttftMs?: number;
  /** True when the provider actually executed web search / returned grounding metadata; false when search was enabled but did not run. */
  searchExecuted?: boolean;
  /** Actual search queries executed by the grounded search tool (if reported by the provider). */
  searchQueries?: string[];
  /** Claim-to-source attribution links extracted from provider grounding supports. */
  claimSupports?: GroundedClaimSupport[];
  /** Count of unsafe/private/malformed citation URLs rejected during extraction. */
  unsafeCitationsRejected?: number;
  /** Count of duplicate citation URLs collapsed during extraction. */
  duplicateCitationsFiltered?: number;
}

export interface AdapterCapabilities {
  chat: CapabilityState;
  streaming: CapabilityState;
  webGrounding: CapabilityState;
  imageAttachments: CapabilityState;
  audioAttachments: CapabilityState;
  documentAttachments: CapabilityState;
  structuredOutput: CapabilityState;
  functionCalling: CapabilityState;
  toolExecution: CapabilityState;
  reasoningSeparation: CapabilityState;
  nonChatAudioTranscription: CapabilityState;
  nonChatSpeechSynthesis: CapabilityState;
  nonChatImageGeneration: CapabilityState;
  nonChatVideoGeneration: CapabilityState;
}

export interface LLMProviderAdapter {
  readonly id: ProviderId;
  readonly displayName: string;
  readonly defaultModel: string;
  readonly supportsWebSearch: boolean;
  readonly supportsWebGrounding?: boolean;
  readonly supportsImageAttachments?: boolean;
  readonly adapterCapabilities?: AdapterCapabilities;
  isConfigured(): boolean;
  streamChat(
    req: UnifiedChatRequest,
    callbacks?: ProviderStreamCallbacks,
  ): Promise<ProviderStreamResult>;
}

export interface ProviderHealthSnapshot {
  provider: ProviderId;
  displayName: string;
  configured: boolean;
  configurationState: ProviderConfigurationState;
  operationalState: ProviderOperationalState;
  healthy: boolean;
  coolingDown: boolean;
  consecutiveFailures: number;
  cooldownUntil: number;
  lastLatencyMs?: number;
  lastErrorCode?: ProviderErrorCode;
  lastErrorAt?: number;
  lastVerifiedAt?: number;
}

export type CandidateRejectionReason =
  | 'model_not_registered'
  | 'model_not_allowlisted'
  | 'model_disabled'
  | 'provider_not_configured'
  | 'adapter_unavailable'
  | 'provider_in_cooldown'
  | 'provider_auth_failed'
  | 'model_not_found'
  | 'model_access_restricted'
  | 'model_temporarily_unavailable'
  | 'unsupported_capability'
  | 'unknown_capability'
  | 'context_window_exceeded'
  | 'output_budget_exceeded'
  | 'dedicated_pipeline_only';

export interface ApprovedModelHealthReport {
  modelId: string;
  providerId: ProviderId;
  modelOrigin: ModelOrigin;
  displayName: string;
  role: string;
  registered: boolean;
  v1Approved: boolean;
  configured: boolean;
  reachable: boolean | null;
  tested: boolean;
  verified: boolean;
  verificationStatus: ModelVerificationStatus;
  verifiedCapabilities: Partial<Record<CapabilityKey, ModelVerificationStatus>>;
  modelCoolingDown: boolean;
  modelCooldownUntil: number;
  lastVerifiedAt: number | null;
  lastProbeAt: number | null;
  lastProbeLatencyMs: number | null;
  lastErrorCode?: ProviderErrorCode;
  actualModel?: string;
}

export interface ModelVerificationProbeSummary {
  probedAt: number;
  cached: boolean;
  allApprovedVerified: boolean;
  verifiedCount: number;
  totalApproved: number;
  models: ApprovedModelHealthReport[];
}

export interface RejectedCandidateTrace {
  provider: ProviderId;
  model: string;
  reason: CandidateRejectionReason;
  detail?: string;
  missingCapability?: CapabilityKey;
}

export interface RoutingDecisionTrace {
  requestedTask: TaskKind;
  requiredCapabilities: CapabilityKey[];
  preferredCapabilities: CapabilityKey[];
  estimatedInputTokens?: number;
  requiredOutputTokens?: number;
  selectedProvider: ProviderId | null;
  selectedModel: string | null;
  eligibleCandidates: Array<{
    provider: ProviderId;
    model: string;
    modelOrigin: ModelOrigin;
    isDynamicRoute: boolean;
    score: number;
    reasons: string[];
  }>;
  rejectedCandidates: RejectedCandidateTrace[];
  fallbackUsed: boolean;
  telemetryRanked: boolean;
}

export interface ExecutionTelemetryRecord {
  provider: ProviderId;
  requestedModel: string;
  actualModel: string;
  task: UltronWorkloadKind;
  timestamp: number;
  ttftMs?: number;
  durationMs: number;
  outcome: 'success' | 'failure';
  failureCategory?: ProviderErrorCode;
  fallbackUsed: boolean;
  cancelled: boolean;
  timedOut: boolean;
  verifiedCapability?: CapabilityKey;
}

export interface ModelPerformanceStats {
  provider: ProviderId;
  modelId: string;
  sampleCount: number;
  recentSampleCount: number;
  successCount: number;
  failureCount: number;
  successRate: number;
  medianTtftMs: number | null;
  medianDurationMs: number | null;
  lastUpdatedAt: number;
  sufficientForRouting: boolean;
}
