import {
  type CapabilityKey,
  type CapabilityMatrix,
  type CapabilityState,
  type DedicatedOperationKind,
  type ModelOrigin,
  type ModelVerificationStatus,
  type ProviderErrorCode,
  type ProviderId,
  type TaskKind,
  type ThreeLayerCapabilities,
  type UltronWorkloadKind,
  resolveEffectiveCapability,
  resolveEffectiveCapabilityMatrix,
} from './types.ts';

export type ModelSpeedClass = 'ultra_fast' | 'fast' | 'balanced' | 'deep' | 'async_batch';
export type ModelQualityClass = 'frontier' | 'high' | 'standard' | 'lightweight';
export type ModelExecutionMode = 'chat_adapter' | 'dedicated_pipeline';

export interface ModelRegistryEntry {
  /** Authoritative model ID sent to the serving provider API */
  modelId: string;
  /** Human-readable display name */
  displayName: string;
  /** Serving API provider in Ultron (`ProviderId`) */
  providerId: ProviderId;
  /** Creator/origin vendor of the model (distinct from `providerId`) */
  modelOrigin: ModelOrigin;
  /** True when the model ID is a dynamic upstream router (e.g., `openrouter/free`) */
  isDynamicRoute: boolean;
  /** Execution surface (`chat_adapter` for `streamChat()`, `dedicated_pipeline` for TTS/Transcribe/Image/Video) */
  executionMode: ModelExecutionMode;
  /** Whether the model is enabled for routing/execution */
  enabled: boolean;
  /** Speed classification */
  speedClass: ModelSpeedClass;
  /** Quality classification */
  qualityClass: ModelQualityClass;
  /** Chat & orchestration tasks this model is eligible for */
  supportedTasks: TaskKind[];
  /** Dedicated non-chat operations this model serves */
  supportedOperations: DedicatedOperationKind[];
  /** Verified token context window limit (`null` when unverified/unknown — never fabricated) */
  contextWindow: number | null;
  /** Verified maximum output token limit (`null` when unverified/unknown — never fabricated) */
  maxOutputTokens: number | null;
  /** Three-layer capability declaration (`model`, `provider`, `ultronAdapter`) */
  capabilities: ThreeLayerCapabilities;
  /** Computed effective capability matrix across all 3 layers */
  effectiveCapabilities: CapabilityMatrix;
  /** Ordered list of fallback model IDs for the same task/capability class */
  fallbackModelIds: string[];
  /** Default per-attempt timeout in milliseconds */
  defaultTimeoutMs: number;
  /** Whether this model should fail fast on 429 rate limits rather than backing off */
  fastFailOnRateLimit: boolean;
  /** Current runtime verification status */
  verificationStatus: ModelVerificationStatus;
  /** Per-capability runtime verification status (text success does NOT verify image/audio/video/tools) */
  verifiedCapabilities: Partial<Record<CapabilityKey, ModelVerificationStatus>>;
  /** Timestamp of last successful verification */
  lastVerifiedAt: number | null;
  /** Whether a live probe or runtime execution has actually been attempted in this process */
  tested: boolean;
  /** Whether the upstream endpoint was reachable on the last probe (`null` if not yet probed) */
  reachable: boolean | null;
  /** Timestamp of the most recent bounded verification probe */
  lastProbeAt: number | null;
  /** Latency in ms of the most recent bounded verification probe */
  lastProbeLatencyMs: number | null;
  /** Last error code observed for this specific model */
  lastErrorCode?: ProviderErrorCode;
  /** Last error timestamp */
  lastErrorAt?: number;
  /** Model-specific cooldown expiry timestamp (isolates model-level failures from provider-wide cooldowns) */
  cooldownUntil: number;
  /** Engineering notes on verification or dynamic routing */
  notes?: string;
}

export interface V1ApprovedModelSpec {
  readonly providerId: ProviderId;
  readonly modelId: string;
  readonly role: string;
}

/**
 * Authoritative V1 four-model chat/text lineup (Phase 2A approved scope).
 * Enforced centrally across chat, reasoning, debate, fallbacks, and auxiliary text pipelines.
 * Dedicated non-chat pipelines (audio transcription, neural TTS, gated paid media) remain separate.
 */
export const V1_APPROVED_CHAT_MODELS: readonly V1ApprovedModelSpec[] = Object.freeze([
  Object.freeze({
    providerId: 'gemini' as const,
    modelId: 'gemini-4-hydrogen',
    role: 'Primary normal chat, grounded web search, code/canvas, Debate Judge, Study Pack',
  }),
  Object.freeze({
    providerId: 'gemini' as const,
    modelId: 'gemini-3.1-flash-lite',
    role: 'Healthy Gemini sibling fallback, grounded search fallback, fast Gemini, auxiliary text workhorse',
  }),
  Object.freeze({
    providerId: 'groq' as const,
    modelId: 'openai/gpt-oss-120b',
    role: 'Reasoning/code cross-provider fallback, Strong Debate Proposer, high-capability fallback',
  }),
  Object.freeze({
    providerId: 'groq' as const,
    modelId: 'openai/gpt-oss-20b',
    role: 'Primary fast mode, Strong Debate Challenger/Analyst, ultra-fast auxiliary fallback',
  }),
]);

export function makeModelKey(providerId: ProviderId, modelId: string): string {
  return `${providerId}::${modelId.trim()}`;
}

export const V1_APPROVED_CHAT_MODEL_KEYS: ReadonlySet<string> = new Set(
  V1_APPROVED_CHAT_MODELS.map((m) => makeModelKey(m.providerId, m.modelId)),
);

export function isApprovedV1ChatModel(providerId: ProviderId, modelId: string): boolean {
  return V1_APPROVED_CHAT_MODEL_KEYS.has(makeModelKey(providerId, modelId));
}

export interface ModelRegistryValidationReport {
  valid: boolean;
  totalModels: number;
  chatAdapterModels: number;
  dedicatedPipelineModels: number;
  errors: string[];
  warnings: string[];
}

export interface TaskCapabilityRequirement {
  task: UltronWorkloadKind;
  executionMode: ModelExecutionMode;
  requiredCapabilities: CapabilityKey[];
  preferredCapabilities: CapabilityKey[];
}

const ALL_CAPABILITY_KEYS: readonly CapabilityKey[] = [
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

export function buildCapabilityMatrix(
  overrides: Partial<Record<CapabilityKey, CapabilityState>>,
  defaultState: CapabilityState = 'unsupported',
): CapabilityMatrix {
  const matrix = {} as CapabilityMatrix;
  for (const key of ALL_CAPABILITY_KEYS) {
    matrix[key] = overrides[key] ?? defaultState;
  }
  return matrix;
}

/**
 * Determines mandatory and preferred capabilities for any Ultron task or dedicated operation,
 * factoring in request-specific options (mandatory web search, image attachments, document attachments, etc.).
 */
export function getTaskCapabilityRequirements(
  task: UltronWorkloadKind,
  options?: {
    requireGroundedSearch?: boolean;
    preferGroundedSearch?: boolean;
    hasImageAttachments?: boolean;
    hasAudioAttachments?: boolean;
    hasDocumentAttachments?: boolean;
    requireStreaming?: boolean;
    requireStructuredOutput?: boolean;
  },
): TaskCapabilityRequirement {
  // Dedicated non-chat operations
  switch (task) {
    case 'audio_transcription':
      return {
        task,
        executionMode: 'dedicated_pipeline',
        requiredCapabilities: ['input_audio', 'output_text'],
        preferredCapabilities: [],
      };
    case 'speech_synthesis':
      return {
        task,
        executionMode: 'dedicated_pipeline',
        requiredCapabilities: ['input_text', 'output_audio'],
        preferredCapabilities: [],
      };
    case 'image_generation':
      return {
        task,
        executionMode: 'dedicated_pipeline',
        requiredCapabilities: ['input_text', 'output_image'],
        preferredCapabilities: [],
      };
    case 'svg_diagram_generation':
      return {
        task,
        executionMode: 'dedicated_pipeline',
        requiredCapabilities: ['input_text', 'output_text', 'output_svg'],
        preferredCapabilities: [],
      };
    case 'video_generation':
      return {
        task,
        executionMode: 'dedicated_pipeline',
        requiredCapabilities: ['input_text', 'output_video'],
        preferredCapabilities: [],
      };
    case 'study_pack_generation':
    case 'style_training':
    case 'memory_evolution':
      return {
        task,
        executionMode: 'dedicated_pipeline',
        requiredCapabilities: ['input_text', 'output_text', 'output_structured', 'structured_output'],
        preferredCapabilities: [],
      };
    case 'prompt_polish':
    case 'media_prompt_enhancement':
      return {
        task,
        executionMode: 'dedicated_pipeline',
        requiredCapabilities: ['input_text', 'output_text'],
        preferredCapabilities: ['structured_output'],
      };
    default:
      break;
  }

  // Standard chat & orchestration tasks
  const required = new Set<CapabilityKey>(['input_text', 'output_text']);
  const preferred = new Set<CapabilityKey>();

  if (options?.requireStreaming !== false) {
    required.add('streaming');
  }
  if (options?.hasImageAttachments) {
    required.add('input_image');
  }
  if (options?.hasAudioAttachments) {
    required.add('input_audio');
  }
  if (options?.hasDocumentAttachments) {
    required.add('input_document');
  }
  if (options?.requireStructuredOutput) {
    required.add('output_structured');
    required.add('structured_output');
  }

  if (task === 'grounded_search') {
    if (options?.requireGroundedSearch !== false) {
      required.add('web_search');
    } else {
      preferred.add('web_search');
    }
  } else if (options?.requireGroundedSearch) {
    required.add('web_search');
  } else if (options?.preferGroundedSearch) {
    preferred.add('web_search');
  }

  if (task === 'canvas') {
    preferred.add('output_svg');
  }

  return {
    task,
    executionMode: 'chat_adapter',
    requiredCapabilities: Array.from(required),
    preferredCapabilities: Array.from(preferred),
  };
}

// ============================================================================
// AUTHORITATIVE PROVIDER & ULTRON ADAPTER CAPABILITY MATRICES
// ============================================================================

const GEMINI_PROVIDER_CAPS = buildCapabilityMatrix({
  input_text: 'supported',
  input_image: 'supported',
  input_audio: 'supported',
  input_video: 'supported',
  input_document: 'supported',
  output_text: 'supported',
  output_structured: 'supported',
  output_image: 'supported',
  output_audio: 'supported',
  output_video: 'supported',
  output_svg: 'supported',
  streaming: 'supported',
  function_calling: 'supported',
  tool_execution: 'supported',
  structured_output: 'supported',
  web_search: 'supported',
});

const GEMINI_CHAT_ADAPTER_CAPS = buildCapabilityMatrix({
  input_text: 'supported',
  input_image: 'supported',
  input_audio: 'unsupported',
  input_video: 'unsupported',
  input_document: 'supported',
  output_text: 'supported',
  output_structured: 'supported',
  output_image: 'unsupported',
  output_audio: 'unsupported',
  output_video: 'unsupported',
  output_svg: 'supported',
  streaming: 'supported',
  function_calling: 'unsupported',
  tool_execution: 'unsupported',
  structured_output: 'supported',
  web_search: 'supported',
});

const GEMINI_DEDICATED_PIPELINE_CAPS = buildCapabilityMatrix({
  input_text: 'supported',
  input_image: 'supported',
  input_audio: 'supported',
  input_video: 'unsupported',
  input_document: 'supported',
  output_text: 'supported',
  output_structured: 'supported',
  output_image: 'supported',
  output_audio: 'supported',
  output_video: 'supported',
  output_svg: 'supported',
  streaming: 'supported',
  function_calling: 'unsupported',
  tool_execution: 'unsupported',
  structured_output: 'supported',
  web_search: 'supported',
});

const OPENAI_PROVIDER_CAPS = buildCapabilityMatrix({
  input_text: 'supported',
  input_image: 'supported',
  input_audio: 'unknown',
  input_video: 'unsupported',
  input_document: 'supported',
  output_text: 'supported',
  output_structured: 'supported',
  output_image: 'unsupported',
  output_audio: 'unsupported',
  output_video: 'unsupported',
  output_svg: 'supported',
  streaming: 'supported',
  function_calling: 'supported',
  tool_execution: 'unknown',
  structured_output: 'supported',
  web_search: 'unsupported',
});

const OPENAI_COMPAT_CHAT_ADAPTER_CAPS = buildCapabilityMatrix({
  input_text: 'supported',
  input_image: 'supported',
  input_audio: 'unsupported',
  input_video: 'unsupported',
  input_document: 'supported',
  output_text: 'supported',
  output_structured: 'supported',
  output_image: 'unsupported',
  output_audio: 'unsupported',
  output_video: 'unsupported',
  output_svg: 'supported',
  streaming: 'supported',
  function_calling: 'unsupported',
  tool_execution: 'unsupported',
  structured_output: 'supported',
  web_search: 'unsupported',
});

const OPENAI_TEXT_ONLY_ADAPTER_CAPS = buildCapabilityMatrix({
  ...OPENAI_COMPAT_CHAT_ADAPTER_CAPS,
  input_image: 'unsupported',
});

const PERPLEXITY_PROVIDER_CAPS = buildCapabilityMatrix({
  input_text: 'supported',
  input_image: 'unsupported',
  input_audio: 'unsupported',
  input_video: 'unsupported',
  input_document: 'supported',
  output_text: 'supported',
  output_structured: 'unknown',
  output_image: 'unsupported',
  output_audio: 'unsupported',
  output_video: 'unsupported',
  output_svg: 'supported',
  streaming: 'supported',
  function_calling: 'unsupported',
  tool_execution: 'unsupported',
  structured_output: 'unknown',
  web_search: 'supported',
});

const PERPLEXITY_ADAPTER_CAPS = buildCapabilityMatrix({
  input_text: 'supported',
  input_image: 'unsupported',
  input_audio: 'unsupported',
  input_video: 'unsupported',
  input_document: 'supported',
  output_text: 'supported',
  output_structured: 'unknown',
  output_image: 'unsupported',
  output_audio: 'unsupported',
  output_video: 'unsupported',
  output_svg: 'supported',
  streaming: 'supported',
  function_calling: 'unsupported',
  tool_execution: 'unsupported',
  structured_output: 'unknown',
  web_search: 'supported',
});

const OPENROUTER_DYNAMIC_CAPS = buildCapabilityMatrix({
  input_text: 'supported',
  input_image: 'unknown',
  input_audio: 'unsupported',
  input_video: 'unsupported',
  input_document: 'supported',
  output_text: 'supported',
  output_structured: 'unknown',
  output_image: 'unsupported',
  output_audio: 'unsupported',
  output_video: 'unsupported',
  output_svg: 'supported',
  streaming: 'supported',
  function_calling: 'unknown',
  tool_execution: 'unsupported',
  structured_output: 'unknown',
  web_search: 'unsupported',
});

const ALL_CHAT_TASKS_EXCEPT_GROUNDED: TaskKind[] = [
  'normal',
  'fast',
  'code',
  'reasoning',
  'canvas',
  'debate_proposer',
  'debate_challenger',
  'debate_analyst',
  'debate_judge',
];

const ALL_CHAT_TASKS_INCLUDING_GROUNDED: TaskKind[] = [
  ...ALL_CHAT_TASKS_EXCEPT_GROUNDED,
  'grounded_search',
];

function createSeedEntry(
  seed: Omit<
    ModelRegistryEntry,
    | 'effectiveCapabilities'
    | 'verificationStatus'
    | 'verifiedCapabilities'
    | 'lastVerifiedAt'
    | 'tested'
    | 'reachable'
    | 'lastProbeAt'
    | 'lastProbeLatencyMs'
    | 'cooldownUntil'
  > & {
    verificationStatus?: ModelVerificationStatus;
  },
): ModelRegistryEntry {
  return {
    ...seed,
    effectiveCapabilities: resolveEffectiveCapabilityMatrix(seed.capabilities),
    verificationStatus: seed.verificationStatus ?? 'registered',
    verifiedCapabilities: {},
    lastVerifiedAt: null,
    tested: false,
    reachable: null,
    lastProbeAt: null,
    lastProbeLatencyMs: null,
    cooldownUntil: 0,
  };
}

/**
 * Builds the default authoritative model list incorporating environment-configured overrides
 * (`OPENAI_MODEL`, `ANTHROPIC_MODEL`, `PERPLEXITY_MODEL`, `DEEPSEEK_MODEL`, `XAI_MODEL`).
 */
export function buildDefaultModelEntries(): ModelRegistryEntry[] {
  const openAiDefault = process.env.OPENAI_MODEL?.trim() || 'gpt-4o-mini';
  const anthropicDefault = process.env.ANTHROPIC_MODEL?.trim() || 'claude-3-5-sonnet-latest';
  const perplexityDefault = process.env.PERPLEXITY_MODEL?.trim() || 'sonar';
  const deepseekDefault = process.env.DEEPSEEK_MODEL?.trim() || 'deepseek-chat';
  const grokDefault = process.env.XAI_MODEL?.trim() || 'grok-3-mini';

  const entries: ModelRegistryEntry[] = [
    // ========================================================================
    // 1. GOOGLE GEMINI — CHAT & ORCHESTRATION MODELS
    // ========================================================================
    createSeedEntry({
      modelId: 'gemini-4-hydrogen',
      displayName: 'Gemini 4 Hydrogen',
      providerId: 'gemini',
      modelOrigin: 'google',
      isDynamicRoute: false,
      executionMode: 'chat_adapter',
      enabled: true,
      speedClass: 'balanced',
      qualityClass: 'frontier',
      supportedTasks: ALL_CHAT_TASKS_INCLUDING_GROUNDED,
      supportedOperations: [
        'audio_transcription',
        'svg_diagram_generation',
        'study_pack_generation',
        'prompt_polish',
        'style_training',
        'memory_evolution',
        'media_prompt_enhancement',
      ],
      contextWindow: 1_048_576,
      maxOutputTokens: 65_536,
      capabilities: {
        model: buildCapabilityMatrix({
          input_text: 'supported',
          input_image: 'supported',
          input_audio: 'supported',
          input_video: 'supported',
          input_document: 'supported',
          output_text: 'supported',
          output_structured: 'supported',
          output_svg: 'supported',
          streaming: 'supported',
          function_calling: 'supported',
          tool_execution: 'supported',
          structured_output: 'supported',
          web_search: 'supported',
        }),
        provider: GEMINI_PROVIDER_CAPS,
        ultronAdapter: GEMINI_CHAT_ADAPTER_CAPS,
      },
      fallbackModelIds: ['gemini-3.1-flash-lite', openAiDefault, 'openai/gpt-oss-120b'],
      defaultTimeoutMs: 25_000,
      fastFailOnRateLimit: true,
      notes: 'Primary frontier Gemini 4 reasoning, coding, multimodal, and Google Search grounded model.',
    }),

    createSeedEntry({
      modelId: 'gemini-3.1-flash-lite',
      displayName: 'Gemini 3.1 Flash Lite',
      providerId: 'gemini',
      modelOrigin: 'google',
      isDynamicRoute: false,
      executionMode: 'chat_adapter',
      enabled: true,
      speedClass: 'ultra_fast',
      qualityClass: 'standard',
      supportedTasks: ALL_CHAT_TASKS_INCLUDING_GROUNDED,
      supportedOperations: [
        'audio_transcription',
        'svg_diagram_generation',
        'study_pack_generation',
        'prompt_polish',
        'style_training',
        'memory_evolution',
        'media_prompt_enhancement',
      ],
      contextWindow: 1_048_576,
      maxOutputTokens: 65_536,
      capabilities: {
        model: buildCapabilityMatrix({
          input_text: 'supported',
          input_image: 'supported',
          input_audio: 'supported',
          input_video: 'supported',
          input_document: 'supported',
          output_text: 'supported',
          output_structured: 'supported',
          output_svg: 'supported',
          streaming: 'supported',
          function_calling: 'supported',
          tool_execution: 'supported',
          structured_output: 'supported',
          web_search: 'supported',
        }),
        provider: GEMINI_PROVIDER_CAPS,
        ultronAdapter: GEMINI_CHAT_ADAPTER_CAPS,
      },
      fallbackModelIds: ['gemini-4-hydrogen', 'openai/gpt-oss-20b'],
      defaultTimeoutMs: 18_000,
      fastFailOnRateLimit: true,
      notes: 'Low-latency Gemini 3.1 Flash Lite for fast chat, grounded fallback, prompt polish, and memory evolution.',
    }),

    // ========================================================================
    // 2. GOOGLE GEMINI — DEDICATED VOICE, AUDIO, IMAGE & VIDEO PIPELINE MODELS
    // ========================================================================
    createSeedEntry({
      modelId: 'gemini-3.5-transcribe',
      displayName: 'Gemini 3.5 Transcribe',
      providerId: 'gemini',
      modelOrigin: 'google',
      isDynamicRoute: false,
      executionMode: 'dedicated_pipeline',
      enabled: true,
      speedClass: 'fast',
      qualityClass: 'high',
      supportedTasks: [],
      supportedOperations: ['audio_transcription'],
      contextWindow: null,
      maxOutputTokens: null,
      capabilities: {
        model: buildCapabilityMatrix({
          input_audio: 'supported',
          input_text: 'supported',
          output_text: 'supported',
        }),
        provider: GEMINI_PROVIDER_CAPS,
        ultronAdapter: GEMINI_DEDICATED_PIPELINE_CAPS,
      },
      fallbackModelIds: ['gemini-3.1-flash-lite', 'gemini-4-hydrogen'],
      defaultTimeoutMs: 22_000,
      fastFailOnRateLimit: true,
      notes: 'Dedicated audio transcription model invoked via transcribeAudioBuffer.',
    }),

    createSeedEntry({
      modelId: 'gemini-3.8-flash-lite-tts',
      displayName: 'Gemini 3.8 Flash Lite TTS',
      providerId: 'gemini',
      modelOrigin: 'google',
      isDynamicRoute: false,
      executionMode: 'dedicated_pipeline',
      enabled: true,
      speedClass: 'ultra_fast',
      qualityClass: 'high',
      supportedTasks: [],
      supportedOperations: ['speech_synthesis'],
      contextWindow: null,
      maxOutputTokens: null,
      capabilities: {
        model: buildCapabilityMatrix({
          input_text: 'supported',
          output_audio: 'supported',
        }),
        provider: GEMINI_PROVIDER_CAPS,
        ultronAdapter: GEMINI_DEDICATED_PIPELINE_CAPS,
      },
      fallbackModelIds: ['gemini-3.8-flash-tts'],
      defaultTimeoutMs: 22_000,
      fastFailOnRateLimit: true,
      notes: 'Primary low-latency 24kHz WAV neural speech synthesis model.',
    }),

    createSeedEntry({
      modelId: 'gemini-3.8-flash-tts',
      displayName: 'Gemini 3.8 Flash TTS',
      providerId: 'gemini',
      modelOrigin: 'google',
      isDynamicRoute: false,
      executionMode: 'dedicated_pipeline',
      enabled: true,
      speedClass: 'fast',
      qualityClass: 'frontier',
      supportedTasks: [],
      supportedOperations: ['speech_synthesis'],
      contextWindow: null,
      maxOutputTokens: null,
      capabilities: {
        model: buildCapabilityMatrix({
          input_text: 'supported',
          output_audio: 'supported',
        }),
        provider: GEMINI_PROVIDER_CAPS,
        ultronAdapter: GEMINI_DEDICATED_PIPELINE_CAPS,
      },
      fallbackModelIds: ['gemini-3.8-flash-lite-tts'],
      defaultTimeoutMs: 22_000,
      fastFailOnRateLimit: true,
      notes: 'High-expressiveness fallback 24kHz WAV neural speech synthesis model.',
    }),

    createSeedEntry({
      modelId: 'gemini-nano-banana-2.1',
      displayName: 'Gemini Nano Banana 2.1 (Image)',
      providerId: 'gemini',
      modelOrigin: 'google',
      isDynamicRoute: false,
      executionMode: 'dedicated_pipeline',
      enabled: true,
      speedClass: 'balanced',
      qualityClass: 'frontier',
      supportedTasks: [],
      supportedOperations: ['image_generation'],
      contextWindow: null,
      maxOutputTokens: null,
      capabilities: {
        model: buildCapabilityMatrix({
          input_text: 'supported',
          input_image: 'supported',
          output_image: 'supported',
          output_text: 'supported',
        }),
        provider: GEMINI_PROVIDER_CAPS,
        ultronAdapter: GEMINI_DEDICATED_PIPELINE_CAPS,
      },
      fallbackModelIds: ['gemini-3.1-flash-lite-image', 'gemini-3-pro-image'],
      defaultTimeoutMs: 45_000,
      fastFailOnRateLimit: false,
      notes: 'Primary HD image generation model in Media Studio.',
    }),

    createSeedEntry({
      modelId: 'gemini-3.1-flash-lite-image',
      displayName: 'Gemini 3.1 Flash Lite Image',
      providerId: 'gemini',
      modelOrigin: 'google',
      isDynamicRoute: false,
      executionMode: 'dedicated_pipeline',
      enabled: true,
      speedClass: 'fast',
      qualityClass: 'high',
      supportedTasks: [],
      supportedOperations: ['image_generation'],
      contextWindow: null,
      maxOutputTokens: null,
      capabilities: {
        model: buildCapabilityMatrix({
          input_text: 'supported',
          input_image: 'supported',
          output_image: 'supported',
          output_text: 'supported',
        }),
        provider: GEMINI_PROVIDER_CAPS,
        ultronAdapter: GEMINI_DEDICATED_PIPELINE_CAPS,
      },
      fallbackModelIds: ['gemini-3-pro-image'],
      defaultTimeoutMs: 45_000,
      fastFailOnRateLimit: false,
      notes: 'Fast fallback image generation model in Media Studio.',
    }),

    createSeedEntry({
      modelId: 'gemini-3-pro-image',
      displayName: 'Gemini 3 Pro Image',
      providerId: 'gemini',
      modelOrigin: 'google',
      isDynamicRoute: false,
      executionMode: 'dedicated_pipeline',
      enabled: true,
      speedClass: 'deep',
      qualityClass: 'frontier',
      supportedTasks: [],
      supportedOperations: ['image_generation'],
      contextWindow: null,
      maxOutputTokens: null,
      capabilities: {
        model: buildCapabilityMatrix({
          input_text: 'supported',
          input_image: 'supported',
          output_image: 'supported',
          output_text: 'supported',
        }),
        provider: GEMINI_PROVIDER_CAPS,
        ultronAdapter: GEMINI_DEDICATED_PIPELINE_CAPS,
      },
      fallbackModelIds: ['gemini-3.1-flash-lite-image'],
      defaultTimeoutMs: 45_000,
      fastFailOnRateLimit: false,
      notes: 'Tertiary pro image generation model in Media Studio.',
    }),

    createSeedEntry({
      modelId: 'gemini-omni-1.2-flash',
      displayName: 'Gemini Omni 1.2 Flash (Video)',
      providerId: 'gemini',
      modelOrigin: 'google',
      isDynamicRoute: false,
      executionMode: 'dedicated_pipeline',
      enabled: true,
      speedClass: 'async_batch',
      qualityClass: 'frontier',
      supportedTasks: [],
      supportedOperations: ['video_generation'],
      contextWindow: null,
      maxOutputTokens: null,
      capabilities: {
        model: buildCapabilityMatrix({
          input_text: 'supported',
          output_video: 'supported',
        }),
        provider: GEMINI_PROVIDER_CAPS,
        ultronAdapter: GEMINI_DEDICATED_PIPELINE_CAPS,
      },
      fallbackModelIds: [],
      defaultTimeoutMs: 180_000,
      fastFailOnRateLimit: false,
      notes: 'Asynchronous 720p MP4 video generation model via Gemini Interactions API.',
    }),

    // ========================================================================
    // 3. OPENAI (Direct API)
    // ========================================================================
    createSeedEntry({
      modelId: openAiDefault,
      displayName: `OpenAI (${openAiDefault})`,
      providerId: 'openai',
      modelOrigin: 'openai',
      isDynamicRoute: false,
      executionMode: 'chat_adapter',
      enabled: true,
      speedClass: 'fast',
      qualityClass: 'high',
      supportedTasks: ALL_CHAT_TASKS_EXCEPT_GROUNDED,
      supportedOperations: [],
      contextWindow: openAiDefault.includes('gpt-4o') ? 128_000 : null,
      maxOutputTokens: openAiDefault.includes('gpt-4o') ? 16_384 : null,
      capabilities: {
        model: buildCapabilityMatrix({
          input_text: 'supported',
          input_image: 'supported',
          input_document: 'supported',
          output_text: 'supported',
          output_structured: 'supported',
          output_svg: 'supported',
          streaming: 'supported',
          function_calling: 'supported',
          structured_output: 'supported',
          web_search: 'unsupported',
        }),
        provider: OPENAI_PROVIDER_CAPS,
        ultronAdapter: OPENAI_COMPAT_CHAT_ADAPTER_CAPS,
      },
      fallbackModelIds: ['gemini-4-hydrogen', 'openai/gpt-oss-120b'],
      defaultTimeoutMs: 25_000,
      fastFailOnRateLimit: false,
      notes: 'Direct OpenAI Chat Completions streaming model.',
    }),

    // ========================================================================
    // 4. ANTHROPIC CLAUDE (Messages API)
    // ========================================================================
    createSeedEntry({
      modelId: anthropicDefault,
      displayName: `Anthropic (${anthropicDefault})`,
      providerId: 'anthropic',
      modelOrigin: 'anthropic',
      isDynamicRoute: false,
      executionMode: 'chat_adapter',
      enabled: true,
      speedClass: 'balanced',
      qualityClass: 'frontier',
      supportedTasks: ALL_CHAT_TASKS_EXCEPT_GROUNDED,
      supportedOperations: [],
      contextWindow: anthropicDefault.includes('claude-3') ? 200_000 : null,
      maxOutputTokens: anthropicDefault.includes('claude-3-5') ? 8_192 : 4_096,
      capabilities: {
        model: buildCapabilityMatrix({
          input_text: 'supported',
          input_image: 'supported',
          input_document: 'supported',
          output_text: 'supported',
          output_structured: 'supported',
          output_svg: 'supported',
          streaming: 'supported',
          function_calling: 'supported',
          structured_output: 'supported',
          web_search: 'unsupported',
        }),
        provider: buildCapabilityMatrix({
          input_text: 'supported',
          input_image: 'supported',
          input_document: 'supported',
          output_text: 'supported',
          output_structured: 'supported',
          output_svg: 'supported',
          streaming: 'supported',
          function_calling: 'supported',
          structured_output: 'supported',
          web_search: 'unsupported',
        }),
        ultronAdapter: OPENAI_COMPAT_CHAT_ADAPTER_CAPS,
      },
      fallbackModelIds: ['gemini-4-hydrogen', openAiDefault],
      defaultTimeoutMs: 28_000,
      fastFailOnRateLimit: false,
      notes: 'Direct Anthropic Messages API model for code, architecture, and council synthesis.',
    }),

    // ========================================================================
    // 5. PERPLEXITY SONAR (Grounded Web Search & Citations)
    // ========================================================================
    createSeedEntry({
      modelId: perplexityDefault,
      displayName: `Perplexity (${perplexityDefault})`,
      providerId: 'perplexity',
      modelOrigin: 'perplexity',
      isDynamicRoute: false,
      executionMode: 'chat_adapter',
      enabled: true,
      speedClass: 'fast',
      qualityClass: 'high',
      supportedTasks: ['grounded_search', 'normal', 'debate_analyst'],
      supportedOperations: [],
      contextWindow: perplexityDefault.includes('sonar') ? 128_000 : null,
      maxOutputTokens: null,
      capabilities: {
        model: PERPLEXITY_PROVIDER_CAPS,
        provider: PERPLEXITY_PROVIDER_CAPS,
        ultronAdapter: PERPLEXITY_ADAPTER_CAPS,
      },
      fallbackModelIds: ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'],
      defaultTimeoutMs: 25_000,
      fastFailOnRateLimit: false,
      notes: 'Grounded live web research model with native citation extraction.',
    }),

    // ========================================================================
    // 6. DEEPSEEK (Reasoning & Clean Answer Stream Separation)
    // ========================================================================
    createSeedEntry({
      modelId: deepseekDefault,
      displayName: `DeepSeek (${deepseekDefault})`,
      providerId: 'deepseek',
      modelOrigin: 'deepseek',
      isDynamicRoute: false,
      executionMode: 'chat_adapter',
      enabled: true,
      speedClass: 'balanced',
      qualityClass: 'frontier',
      supportedTasks: [
        'reasoning',
        'code',
        'normal',
        'canvas',
        'debate_proposer',
        'debate_challenger',
        'debate_analyst',
        'debate_judge',
      ],
      supportedOperations: [],
      contextWindow: deepseekDefault.includes('deepseek') ? 64_000 : null,
      maxOutputTokens: 8_192,
      capabilities: {
        model: buildCapabilityMatrix({
          input_text: 'supported',
          input_image: 'unsupported',
          input_document: 'supported',
          output_text: 'supported',
          output_structured: 'supported',
          output_svg: 'supported',
          streaming: 'supported',
          function_calling: 'supported',
          structured_output: 'supported',
          web_search: 'unsupported',
        }),
        provider: buildCapabilityMatrix({
          input_text: 'supported',
          input_image: 'unsupported',
          input_document: 'supported',
          output_text: 'supported',
          output_structured: 'supported',
          output_svg: 'supported',
          streaming: 'supported',
          function_calling: 'supported',
          structured_output: 'supported',
          web_search: 'unsupported',
        }),
        ultronAdapter: OPENAI_TEXT_ONLY_ADAPTER_CAPS,
      },
      fallbackModelIds: ['gemini-4-hydrogen', 'openai/gpt-oss-120b'],
      defaultTimeoutMs: 28_000,
      fastFailOnRateLimit: false,
      notes: 'DeepSeek model with automatic reasoning_content / <think> tag separation.',
    }),

    // ========================================================================
    // 7. xAI GROK
    // ========================================================================
    createSeedEntry({
      modelId: grokDefault,
      displayName: `xAI Grok (${grokDefault})`,
      providerId: 'grok',
      modelOrigin: 'xai',
      isDynamicRoute: false,
      executionMode: 'chat_adapter',
      enabled: true,
      speedClass: 'fast',
      qualityClass: 'high',
      supportedTasks: ALL_CHAT_TASKS_EXCEPT_GROUNDED,
      supportedOperations: [],
      contextWindow: grokDefault.includes('grok-3') ? 131_072 : null,
      maxOutputTokens: null,
      capabilities: {
        model: buildCapabilityMatrix({
          input_text: 'supported',
          input_image: 'unsupported',
          input_document: 'supported',
          output_text: 'supported',
          output_structured: 'supported',
          output_svg: 'supported',
          streaming: 'supported',
          function_calling: 'supported',
          structured_output: 'supported',
          web_search: 'unsupported',
        }),
        provider: buildCapabilityMatrix({
          input_text: 'supported',
          input_image: 'unsupported',
          input_document: 'supported',
          output_text: 'supported',
          output_structured: 'supported',
          output_svg: 'supported',
          streaming: 'supported',
          function_calling: 'supported',
          structured_output: 'supported',
          web_search: 'unsupported',
        }),
        ultronAdapter: OPENAI_TEXT_ONLY_ADAPTER_CAPS,
      },
      fallbackModelIds: ['openai/gpt-oss-20b', 'gemini-3.1-flash-lite'],
      defaultTimeoutMs: 24_000,
      fastFailOnRateLimit: false,
      notes: 'xAI Grok model for fast chat and adversarial debate challenger.',
    }),

    // ========================================================================
    // 8. GROQ LPU (Serving OpenAI OSS, Meta Llama, and Qwen Models)
    //    NOTE: providerId is 'groq', while modelOrigin reflects actual creator!
    // ========================================================================
    createSeedEntry({
      modelId: 'openai/gpt-oss-20b',
      displayName: 'GPT-OSS 20B (via Groq)',
      providerId: 'groq',
      modelOrigin: 'openai',
      isDynamicRoute: false,
      executionMode: 'chat_adapter',
      enabled: true,
      speedClass: 'ultra_fast',
      qualityClass: 'standard',
      supportedTasks: ['fast', 'normal', 'code', 'reasoning', 'canvas', 'debate_challenger', 'debate_proposer', 'debate_analyst', 'debate_judge'],
      supportedOperations: [
        'prompt_polish',
        'style_training',
        'memory_evolution',
        'study_pack_generation',
        'svg_diagram_generation',
        'media_prompt_enhancement',
      ],
      contextWindow: 128_000,
      maxOutputTokens: 8_192,
      capabilities: {
        model: buildCapabilityMatrix({
          input_text: 'supported',
          input_image: 'unsupported',
          input_document: 'supported',
          output_text: 'supported',
          output_structured: 'supported',
          output_svg: 'supported',
          streaming: 'supported',
          function_calling: 'unknown',
          structured_output: 'supported',
          web_search: 'unsupported',
        }),
        provider: buildCapabilityMatrix({
          input_text: 'supported',
          input_image: 'unsupported',
          input_document: 'supported',
          output_text: 'supported',
          output_structured: 'supported',
          output_svg: 'supported',
          streaming: 'supported',
          function_calling: 'supported',
          structured_output: 'supported',
          web_search: 'unsupported',
        }),
        ultronAdapter: OPENAI_TEXT_ONLY_ADAPTER_CAPS,
      },
      fallbackModelIds: ['gemini-3.1-flash-lite', 'llama-3.3-70b-versatile'],
      defaultTimeoutMs: 14_000,
      fastFailOnRateLimit: true,
      notes: 'OpenAI open-weight 20B model hosted on Groq LPU (`providerId: groq`, `modelOrigin: openai`).',
    }),

    createSeedEntry({
      modelId: 'openai/gpt-oss-120b',
      displayName: 'GPT-OSS 120B (via Groq)',
      providerId: 'groq',
      modelOrigin: 'openai',
      isDynamicRoute: false,
      executionMode: 'chat_adapter',
      enabled: true,
      speedClass: 'fast',
      qualityClass: 'high',
      supportedTasks: ALL_CHAT_TASKS_EXCEPT_GROUNDED,
      supportedOperations: [
        'prompt_polish',
        'style_training',
        'memory_evolution',
        'study_pack_generation',
        'svg_diagram_generation',
        'media_prompt_enhancement',
      ],
      contextWindow: 128_000,
      maxOutputTokens: 8_192,
      capabilities: {
        model: buildCapabilityMatrix({
          input_text: 'supported',
          input_image: 'unsupported',
          input_document: 'supported',
          output_text: 'supported',
          output_structured: 'supported',
          output_svg: 'supported',
          streaming: 'supported',
          function_calling: 'unknown',
          structured_output: 'supported',
          web_search: 'unsupported',
        }),
        provider: buildCapabilityMatrix({
          input_text: 'supported',
          input_image: 'unsupported',
          input_document: 'supported',
          output_text: 'supported',
          output_structured: 'supported',
          output_svg: 'supported',
          streaming: 'supported',
          function_calling: 'supported',
          structured_output: 'supported',
          web_search: 'unsupported',
        }),
        ultronAdapter: OPENAI_TEXT_ONLY_ADAPTER_CAPS,
      },
      fallbackModelIds: ['llama-3.3-70b-versatile', 'gemini-4-hydrogen'],
      defaultTimeoutMs: 18_000,
      fastFailOnRateLimit: true,
      notes: 'OpenAI open-weight 120B model hosted on Groq LPU (`providerId: groq`, `modelOrigin: openai`).',
    }),

    createSeedEntry({
      modelId: 'llama-3.3-70b-versatile',
      displayName: 'Llama 3.3 70B Versatile (via Groq)',
      providerId: 'groq',
      modelOrigin: 'meta',
      isDynamicRoute: false,
      executionMode: 'chat_adapter',
      enabled: true,
      speedClass: 'fast',
      qualityClass: 'high',
      supportedTasks: ALL_CHAT_TASKS_EXCEPT_GROUNDED,
      supportedOperations: [],
      contextWindow: 128_000,
      maxOutputTokens: 32_768,
      capabilities: {
        model: buildCapabilityMatrix({
          input_text: 'supported',
          input_image: 'unsupported',
          input_document: 'supported',
          output_text: 'supported',
          output_structured: 'supported',
          output_svg: 'supported',
          streaming: 'supported',
          function_calling: 'supported',
          structured_output: 'supported',
          web_search: 'unsupported',
        }),
        provider: buildCapabilityMatrix({
          input_text: 'supported',
          input_image: 'unsupported',
          input_document: 'supported',
          output_text: 'supported',
          output_structured: 'supported',
          output_svg: 'supported',
          streaming: 'supported',
          function_calling: 'supported',
          structured_output: 'supported',
          web_search: 'unsupported',
        }),
        ultronAdapter: OPENAI_TEXT_ONLY_ADAPTER_CAPS,
      },
      fallbackModelIds: ['openai/gpt-oss-120b', 'gemini-3.1-flash-lite'],
      defaultTimeoutMs: 18_000,
      fastFailOnRateLimit: true,
      notes: 'Meta Llama 3.3 70B hosted on Groq LPU (`providerId: groq`, `modelOrigin: meta`).',
    }),

    createSeedEntry({
      modelId: 'qwen/qwen3.8-27b',
      displayName: 'Qwen 3.8 27B (via Groq)',
      providerId: 'groq',
      modelOrigin: 'qwen',
      isDynamicRoute: false,
      executionMode: 'chat_adapter',
      enabled: true,
      speedClass: 'fast',
      qualityClass: 'high',
      supportedTasks: ['code', 'reasoning', 'debate_analyst', 'normal'],
      supportedOperations: [],
      contextWindow: null,
      maxOutputTokens: null,
      capabilities: {
        model: buildCapabilityMatrix({
          input_text: 'supported',
          input_image: 'unsupported',
          input_document: 'supported',
          output_text: 'supported',
          output_structured: 'unknown',
          output_svg: 'supported',
          streaming: 'supported',
          function_calling: 'unknown',
          structured_output: 'unknown',
          web_search: 'unsupported',
        }),
        provider: buildCapabilityMatrix({
          input_text: 'supported',
          input_image: 'unsupported',
          input_document: 'supported',
          output_text: 'supported',
          output_structured: 'supported',
          output_svg: 'supported',
          streaming: 'supported',
          function_calling: 'supported',
          structured_output: 'supported',
          web_search: 'unsupported',
        }),
        ultronAdapter: OPENAI_TEXT_ONLY_ADAPTER_CAPS,
      },
      fallbackModelIds: ['openai/gpt-oss-120b', 'llama-3.3-70b-versatile'],
      defaultTimeoutMs: 18_000,
      fastFailOnRateLimit: true,
      notes: 'Qwen 3.8 27B hosted on Groq LPU (`providerId: groq`, `modelOrigin: qwen`). Context/output limits kept null until verified.',
    }),

    // ========================================================================
    // 9. OPENROUTER (Concrete Free Model + Dynamic `openrouter/free` Route)
    // ========================================================================
    createSeedEntry({
      modelId: 'nvidia/nemotron-3-ultra-550b-a55b:free',
      displayName: 'NVIDIA Nemotron 3 Ultra 550B (OpenRouter)',
      providerId: 'openrouter',
      modelOrigin: 'nvidia',
      isDynamicRoute: false,
      executionMode: 'chat_adapter',
      enabled: true,
      speedClass: 'balanced',
      qualityClass: 'high',
      supportedTasks: ALL_CHAT_TASKS_EXCEPT_GROUNDED,
      supportedOperations: [],
      contextWindow: null,
      maxOutputTokens: null,
      capabilities: {
        model: buildCapabilityMatrix({
          input_text: 'supported',
          input_image: 'unsupported',
          input_document: 'supported',
          output_text: 'supported',
          output_structured: 'unknown',
          output_svg: 'supported',
          streaming: 'supported',
          function_calling: 'unknown',
          structured_output: 'unknown',
          web_search: 'unsupported',
        }),
        provider: OPENROUTER_DYNAMIC_CAPS,
        ultronAdapter: OPENAI_TEXT_ONLY_ADAPTER_CAPS,
      },
      fallbackModelIds: ['openrouter/free', 'gemini-3.1-flash-lite'],
      defaultTimeoutMs: 22_000,
      fastFailOnRateLimit: true,
      notes: 'NVIDIA Nemotron 3 Ultra served via OpenRouter (`providerId: openrouter`, `modelOrigin: nvidia`).',
    }),

    createSeedEntry({
      modelId: 'openrouter/free',
      displayName: 'OpenRouter Dynamic Free Router',
      providerId: 'openrouter',
      modelOrigin: 'dynamic',
      isDynamicRoute: true,
      executionMode: 'chat_adapter',
      enabled: true,
      speedClass: 'balanced',
      qualityClass: 'standard',
      supportedTasks: ALL_CHAT_TASKS_EXCEPT_GROUNDED,
      supportedOperations: ['prompt_polish'],
      contextWindow: null,
      maxOutputTokens: null,
      capabilities: {
        model: OPENROUTER_DYNAMIC_CAPS,
        provider: OPENROUTER_DYNAMIC_CAPS,
        ultronAdapter: OPENAI_TEXT_ONLY_ADAPTER_CAPS,
      },
      fallbackModelIds: ['gemini-3.1-flash-lite'],
      defaultTimeoutMs: 22_000,
      fastFailOnRateLimit: true,
      notes: 'Dynamic OpenRouter route. Actual upstream model is only known when returned in the provider response payload.',
    }),
  ];

  return entries;
}

/**
 * Authoritative Unified Model Registry for Ultron AI (Stage 1).
 */
export class ModelRegistry {
  private readonly byKey = new Map<string, ModelRegistryEntry>();

  constructor(initialEntries?: ModelRegistryEntry[]) {
    const entries = initialEntries ?? buildDefaultModelEntries();
    for (const entry of entries) {
      this.registerModel(entry);
    }
  }

  private makeKey(providerId: ProviderId, modelId: string): string {
    return `${providerId}::${modelId}`;
  }

  registerModel(entry: ModelRegistryEntry): ModelRegistryEntry {
    const recomputed: ModelRegistryEntry = {
      ...entry,
      effectiveCapabilities: resolveEffectiveCapabilityMatrix(entry.capabilities),
      verifiedCapabilities: { ...entry.verifiedCapabilities },
      supportedTasks: [...entry.supportedTasks],
      supportedOperations: [...entry.supportedOperations],
      fallbackModelIds: [...entry.fallbackModelIds],
    };
    this.byKey.set(this.makeKey(recomputed.providerId, recomputed.modelId), recomputed);
    return recomputed;
  }

  /**
   * Look up a model by `modelId` (and optionally `providerId`).
   */
  getModelById(modelId: string, providerId?: ProviderId): ModelRegistryEntry | undefined {
    const trimmed = modelId.trim();
    if (!trimmed) return undefined;
    if (providerId) {
      return this.byKey.get(this.makeKey(providerId, trimmed));
    }
    for (const entry of this.byKey.values()) {
      if (entry.modelId === trimmed) {
        return entry;
      }
    }
    return undefined;
  }

  /**
   * List all registered models (optionally filtering to enabled only).
   */
  listModels(options?: { enabledOnly?: boolean; executionMode?: ModelExecutionMode }): ModelRegistryEntry[] {
    const list: ModelRegistryEntry[] = [];
    for (const entry of this.byKey.values()) {
      if (options?.enabledOnly && !entry.enabled) continue;
      if (options?.executionMode && entry.executionMode !== options.executionMode) continue;
      list.push(entry);
    }
    return list;
  }

  /**
   * List all models served by a specific `ProviderId`.
   */
  listModelsByProvider(providerId: ProviderId, options?: { enabledOnly?: boolean }): ModelRegistryEntry[] {
    return this.listModels(options).filter((m) => m.providerId === providerId);
  }

  /**
   * Find models eligible for a specific `TaskKind` or `DedicatedOperationKind`.
   */
  findModelsByTask(
    task: UltronWorkloadKind,
    options?: { enabledOnly?: boolean },
  ): ModelRegistryEntry[] {
    const enabledOnly = options?.enabledOnly !== false;
    return this.listModels({ enabledOnly }).filter(
      (entry) =>
        entry.supportedTasks.includes(task as TaskKind) ||
        entry.supportedOperations.includes(task as DedicatedOperationKind),
    );
  }

  /**
   * Find models where every requested capability is effectively `'supported'` across all 3 layers.
   * Models with `'unknown'` or `'unsupported'` for any required capability are strictly excluded.
   */
  findModelsByCapability(
    requiredCapabilities: CapabilityKey[],
    options?: {
      enabledOnly?: boolean;
      executionMode?: ModelExecutionMode;
    },
  ): ModelRegistryEntry[] {
    const enabledOnly = options?.enabledOnly !== false;
    return this.listModels({
      enabledOnly,
      executionMode: options?.executionMode,
    }).filter((entry) =>
      requiredCapabilities.every(
        (cap) => resolveEffectiveCapability(entry.capabilities, cap) === 'supported',
      ),
    );
  }

  /**
   * Returns ordered eligible fallback models for a given primary model and required capabilities.
   * Never returns a fallback model that lacks a mandatory capability (e.g. never downgrades mandatory `web_search`).
   */
  getEligibleFallbacks(
    modelId: string,
    options?: {
      providerId?: ProviderId;
      task?: UltronWorkloadKind;
      requiredCapabilities?: CapabilityKey[];
    },
  ): ModelRegistryEntry[] {
    const primary = this.getModelById(modelId, options?.providerId);
    const reqCaps = options?.requiredCapabilities ?? [];
    const results: ModelRegistryEntry[] = [];
    const seen = new Set<string>();
    if (primary) {
      seen.add(this.makeKey(primary.providerId, primary.modelId));
    }

    const satisfiesRequirements = (candidate: ModelRegistryEntry): boolean => {
      if (!candidate.enabled) return false;
      if (
        candidate.verificationStatus === 'not_found' ||
        candidate.verificationStatus === 'unsupported' ||
        candidate.verificationStatus === 'access_restricted'
      ) {
        return false;
      }
      if (candidate.cooldownUntil > Date.now()) {
        return false;
      }
      if (options?.task) {
        const supportsTask =
          candidate.supportedTasks.includes(options.task as TaskKind) ||
          candidate.supportedOperations.includes(options.task as DedicatedOperationKind);
        if (!supportsTask) return false;
      }
      for (const cap of reqCaps) {
        if (resolveEffectiveCapability(candidate.capabilities, cap) !== 'supported') {
          return false;
        }
      }
      return true;
    };

    // First check explicit fallbackModelIds declared on the primary model
    if (primary) {
      for (const fbId of primary.fallbackModelIds) {
        const fbEntry = this.getModelById(fbId);
        if (!fbEntry) continue;
        const key = this.makeKey(fbEntry.providerId, fbEntry.modelId);
        if (seen.has(key)) continue;
        if (satisfiesRequirements(fbEntry)) {
          seen.add(key);
          results.push(fbEntry);
        }
      }
    }

    // Next include any other registered models that satisfy task + capability requirements
    for (const entry of this.byKey.values()) {
      const key = this.makeKey(entry.providerId, entry.modelId);
      if (seen.has(key)) continue;
      if (primary && entry.executionMode !== primary.executionMode) continue;
      if (satisfiesRequirements(entry)) {
        seen.add(key);
        results.push(entry);
      }
    }

    return results;
  }

  /**
   * Checks whether a model is registered, enabled, not permanently missing/unsupported, and not in model cooldown.
   */
  isModelEnabled(modelId: string, providerId?: ProviderId, nowMs = Date.now()): boolean {
    const entry = this.getModelById(modelId, providerId);
    if (!entry || !entry.enabled) return false;
    if (
      entry.verificationStatus === 'not_found' ||
      entry.verificationStatus === 'unsupported' ||
      entry.verificationStatus === 'access_restricted'
    ) {
      return false;
    }
    if (entry.cooldownUntil > nowMs) {
      return false;
    }
    return true;
  }

  setModelEnabled(modelId: string, enabled: boolean, providerId?: ProviderId): boolean {
    const entry = this.getModelById(modelId, providerId);
    if (!entry) return false;
    entry.enabled = enabled;
    return true;
  }

  /**
   * Updates runtime verification status for a model and optionally a specific capability.
   * Passive health rule: verifying `output_text` does NOT mark `output_image`, `output_audio`, `output_video`, or `web_search` as verified.
   */
  updateModelVerification(params: {
    modelId: string;
    providerId?: ProviderId;
    status: ModelVerificationStatus;
    verifiedCapability?: CapabilityKey;
    errorCode?: ProviderErrorCode;
    cooldownMs?: number;
    nowMs?: number;
    tested?: boolean;
    reachable?: boolean | null;
    probeLatencyMs?: number | null;
    isProbe?: boolean;
  }): ModelRegistryEntry | undefined {
    let entry = this.getModelById(params.modelId, params.providerId);

    // If a custom env model ID is used at runtime that wasn't pre-seeded, register it conservatively with unknown limits
    if (!entry && params.providerId) {
      entry = this.registerDynamicObservedModel(params.providerId, params.modelId);
    }
    if (!entry) return undefined;

    const now = params.nowMs ?? Date.now();
    entry.verificationStatus = params.status;

    if (params.tested !== undefined) {
      entry.tested = params.tested;
    } else if (params.status !== 'registered' && params.status !== 'unverified') {
      entry.tested = true;
    }

    if (params.reachable !== undefined) {
      entry.reachable = params.reachable;
    } else if (params.status === 'verified') {
      entry.reachable = true;
    }

    if (params.isProbe) {
      entry.lastProbeAt = now;
      if (params.probeLatencyMs !== undefined) {
        entry.lastProbeLatencyMs = params.probeLatencyMs;
      }
    }

    if (params.status === 'verified') {
      entry.lastVerifiedAt = now;
      entry.cooldownUntil = 0;
      entry.lastErrorCode = undefined;
      if (params.verifiedCapability) {
        entry.verifiedCapabilities[params.verifiedCapability] = 'verified';
      }
    } else {
      if (params.errorCode) {
        entry.lastErrorCode = params.errorCode;
        entry.lastErrorAt = now;
      }
      if (params.verifiedCapability && (params.status === 'unsupported' || params.status === 'access_restricted')) {
        entry.verifiedCapabilities[params.verifiedCapability] = params.status;
      }
      if (typeof params.cooldownMs === 'number' && params.cooldownMs > 0) {
        entry.cooldownUntil = now + params.cooldownMs;
      } else if (params.cooldownMs === 0) {
        entry.cooldownUntil = 0;
      }
    }

    return entry;
  }

  /**
   * Registers an observed dynamic or custom model with conservative `'unknown'` capability defaults
   * so unverified models never fabricate context limits or capabilities.
   */
  registerDynamicObservedModel(providerId: ProviderId, modelId: string): ModelRegistryEntry {
    const existing = this.getModelById(modelId, providerId);
    if (existing) return existing;

    const originGuess: ModelOrigin =
      modelId.startsWith('openai/') || modelId.startsWith('gpt-')
        ? 'openai'
        : modelId.startsWith('anthropic/') || modelId.startsWith('claude-')
          ? 'anthropic'
          : modelId.startsWith('google/') || modelId.startsWith('gemini-')
            ? 'google'
            : modelId.startsWith('meta-llama/') || modelId.startsWith('llama-')
              ? 'meta'
              : modelId.startsWith('qwen/')
                ? 'qwen'
                : modelId.startsWith('deepseek/') || modelId.startsWith('deepseek-')
                  ? 'deepseek'
                  : modelId.startsWith('nvidia/')
                    ? 'nvidia'
                    : modelId.startsWith('x-ai/') || modelId.startsWith('grok-')
                      ? 'xai'
                      : 'dynamic';

    const conservativeCaps = buildCapabilityMatrix(
      {
        input_text: 'supported',
        output_text: 'supported',
        streaming: 'supported',
      },
      'unknown',
    );

    const entry = createSeedEntry({
      modelId,
      displayName: `${modelId} (${providerId})`,
      providerId,
      modelOrigin: originGuess,
      isDynamicRoute: false,
      executionMode: 'chat_adapter',
      enabled: true,
      speedClass: 'balanced',
      qualityClass: 'standard',
      supportedTasks: ALL_CHAT_TASKS_EXCEPT_GROUNDED,
      supportedOperations: [],
      contextWindow: null,
      maxOutputTokens: null,
      capabilities: {
        model: conservativeCaps,
        provider: conservativeCaps,
        ultronAdapter: OPENAI_TEXT_ONLY_ADAPTER_CAPS,
      },
      fallbackModelIds: ['gemini-3.1-flash-lite'],
      defaultTimeoutMs: 22_000,
      fastFailOnRateLimit: false,
      verificationStatus: 'unverified',
      notes: 'Dynamically observed runtime model with conservative unknown capability defaults.',
    });

    return this.registerModel(entry);
  }

  /**
   * Validates the entire registry for structural integrity, duplicate keys,
   * valid capability states, and non-fabricated limits.
   */
  validateModelRegistry(): ModelRegistryValidationReport {
    const errors: string[] = [];
    const warnings: string[] = [];
    const entries = this.listModels();

    const validStates = new Set<CapabilityState>(['supported', 'unsupported', 'unknown']);

    for (const entry of entries) {
      if (!entry.modelId || !entry.modelId.trim()) {
        errors.push(`Model entry has empty modelId for provider ${entry.providerId}`);
      }
      if (!entry.providerId) {
        errors.push(`Model ${entry.modelId} is missing providerId`);
      }
      if (!entry.modelOrigin) {
        errors.push(`Model ${entry.modelId} is missing modelOrigin`);
      }
      if (
        entry.executionMode === 'chat_adapter' &&
        entry.supportedTasks.length === 0 &&
        entry.supportedOperations.length === 0
      ) {
        warnings.push(`Chat adapter model ${entry.modelId} declares no supportedTasks`);
      }
      if (entry.contextWindow !== null && (!Number.isFinite(entry.contextWindow) || entry.contextWindow <= 0)) {
        errors.push(`Model ${entry.modelId} has invalid contextWindow: ${String(entry.contextWindow)}`);
      }
      if (
        entry.maxOutputTokens !== null &&
        (!Number.isFinite(entry.maxOutputTokens) || entry.maxOutputTokens <= 0)
      ) {
        errors.push(`Model ${entry.modelId} has invalid maxOutputTokens: ${String(entry.maxOutputTokens)}`);
      }

      for (const key of ALL_CAPABILITY_KEYS) {
        const mState = entry.capabilities.model[key];
        const pState = entry.capabilities.provider[key];
        const aState = entry.capabilities.ultronAdapter[key];
        if (!validStates.has(mState) || !validStates.has(pState) || !validStates.has(aState)) {
          errors.push(`Model ${entry.modelId} has invalid 3-state capability value for ${key}`);
        }
        const expectedEffective = resolveEffectiveCapability(entry.capabilities, key);
        if (entry.effectiveCapabilities[key] !== expectedEffective) {
          errors.push(
            `Model ${entry.modelId} effectiveCapabilities[${key}] mismatch (${entry.effectiveCapabilities[key]} !== ${expectedEffective})`,
          );
        }
      }
    }

    return {
      valid: errors.length === 0,
      totalModels: entries.length,
      chatAdapterModels: entries.filter((e) => e.executionMode === 'chat_adapter').length,
      dedicatedPipelineModels: entries.filter((e) => e.executionMode === 'dedicated_pipeline').length,
      errors,
      warnings,
    };
  }
}

export const defaultModelRegistry = new ModelRegistry();
