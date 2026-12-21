import { GoogleGenAI, ThinkingLevel, type Content } from '@google/genai';
import {
  extractGroundingDetailsFromGeminiMetadata,
  extractSafeCitationsFromUrlListWithStats,
  formatContentsForGemini,
  formatMessagesForAnthropic,
  formatMessagesForOpenAI,
  type GroundedCitation,
  type GroundedClaimSupport,
  mergeUniqueCitations,
} from '../contextBudget.ts';
import {
  MAX_IMAGE_BYTES,
  parseDataUrlOrBase64,
  validateImageBuffer,
} from '../attachmentIngestion.ts';
import { composeUltronSystemInstruction } from '../identityKernel.ts';
import {
  type AdapterCapabilities,
  type FetchLike,
  type LLMProviderAdapter,
  ProviderError,
  type ProviderErrorCode,
  type ProviderId,
  type ProviderStreamCallbacks,
  type ProviderStreamResult,
  type UnifiedChatRequest,
} from './types.ts';

function sanitizeDeltaChunk(chunk: string): string {
  return chunk.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '');
}

/**
 * Parses standard HTTP `Retry-After` header (either delta seconds or HTTP-date)
 * and returns a bounded wait duration in milliseconds (clamped between 100ms and 60,000ms).
 */
export function parseRetryAfterHeader(retryAfterValue?: string | null): number | undefined {
  if (!retryAfterValue || typeof retryAfterValue !== 'string') return undefined;
  const trimmed = retryAfterValue.trim();
  if (!trimmed) return undefined;

  const asSeconds = Number(trimmed);
  if (Number.isFinite(asSeconds) && asSeconds >= 0) {
    return Math.min(60_000, Math.max(100, Math.round(asSeconds * 1000)));
  }

  const parsedDate = Date.parse(trimmed);
  if (!Number.isNaN(parsedDate)) {
    const deltaMs = parsedDate - Date.now();
    if (deltaMs > 0) {
      return Math.min(60_000, Math.max(100, deltaMs));
    }
  }
  return undefined;
}

function isContextLimitErrorMessage(lowerBody: string): boolean {
  return (
    lowerBody.includes('context_length_exceeded') ||
    lowerBody.includes('maximum context length') ||
    lowerBody.includes('context window') ||
    lowerBody.includes('too many tokens') ||
    lowerBody.includes('prompt is too long') ||
    lowerBody.includes('input is too long') ||
    lowerBody.includes('token limit exceeded')
  );
}

function isModelNotFoundErrorMessage(status: number, lowerBody: string): boolean {
  if (status === 404) return true;
  return (
    lowerBody.includes('model_not_found') ||
    lowerBody.includes('model not found') ||
    lowerBody.includes('does not exist') ||
    lowerBody.includes('unknown model') ||
    lowerBody.includes('decommissioned') ||
    lowerBody.includes('no endpoints found for')
  );
}

function isUnsupportedCapabilityErrorMessage(lowerBody: string): boolean {
  return (
    lowerBody.includes('unsupported_capability') ||
    lowerBody.includes('does not support image') ||
    lowerBody.includes('does not support audio') ||
    lowerBody.includes('does not support tools') ||
    lowerBody.includes('modality not supported') ||
    lowerBody.includes('unsupported modality')
  );
}

export function classifyHttpError(
  provider: ProviderId,
  status: number,
  rawBody: string,
  options?: {
    retryAfterHeader?: string | null;
    modelId?: string;
  },
): ProviderError {
  const safeSnippet = rawBody.replace(/\s+/g, ' ').trim().slice(0, 220);
  const lower = safeSnippet.toLowerCase();
  const retryAfterMs = parseRetryAfterHeader(options?.retryAfterHeader);

  if (status === 401 || lower.includes('invalid_api_key') || lower.includes('api_key_invalid')) {
    return new ProviderError({
      provider,
      code: 'auth_error',
      status,
      retryable: false,
      authFailed: true,
      modelId: options?.modelId,
      message: `${provider} authentication failed (HTTP ${status})`,
    });
  }

  if (status === 403) {
    const isModelAccessRestricted =
      lower.includes('model') ||
      lower.includes('tier') ||
      lower.includes('permission') ||
      lower.includes('billing') ||
      lower.includes('access');
    return new ProviderError({
      provider,
      code: isModelAccessRestricted ? 'access_restricted' : 'auth_error',
      status,
      retryable: false,
      authFailed: !isModelAccessRestricted,
      modelId: options?.modelId,
      message: `${provider} access restricted (HTTP 403)${safeSnippet ? `: ${safeSnippet}` : ''}`,
    });
  }

  if (isModelNotFoundErrorMessage(status, lower)) {
    return new ProviderError({
      provider,
      code: 'model_not_found',
      status,
      retryable: false,
      modelId: options?.modelId,
      message: `${provider} model not found (HTTP ${status})${options?.modelId ? ` [${options.modelId}]` : ''}`,
    });
  }

  if (status === 429 || lower.includes('rate_limit') || lower.includes('resource_exhausted')) {
    return new ProviderError({
      provider,
      code: 'rate_limit',
      status,
      retryable: true,
      rateLimited: true,
      retryAfterMs,
      modelId: options?.modelId,
      message: `${provider} rate limit exceeded (HTTP ${status})`,
    });
  }

  if (status === 408 || status === 504) {
    return new ProviderError({
      provider,
      code: 'timeout',
      status,
      retryable: true,
      retryAfterMs,
      modelId: options?.modelId,
      message: `${provider} upstream timeout (HTTP ${status})`,
    });
  }

  if (status >= 500) {
    return new ProviderError({
      provider,
      code: 'server_error',
      status,
      retryable: true,
      retryAfterMs,
      modelId: options?.modelId,
      message: `${provider} server error (HTTP ${status})`,
    });
  }

  if (isContextLimitErrorMessage(lower)) {
    return new ProviderError({
      provider,
      code: 'context_limit_exceeded',
      status,
      retryable: false,
      modelId: options?.modelId,
      message: `${provider} context window limit exceeded (HTTP ${status})`,
    });
  }

  if (isUnsupportedCapabilityErrorMessage(lower)) {
    return new ProviderError({
      provider,
      code: 'unsupported_capability',
      status,
      retryable: false,
      modelId: options?.modelId,
      message: `${provider} model does not support requested capability (HTTP ${status})`,
    });
  }

  return new ProviderError({
    provider,
    code: 'bad_request',
    status,
    retryable: false,
    modelId: options?.modelId,
    message: `${provider} request error (HTTP ${status})${safeSnippet ? `: ${safeSnippet}` : ''}`,
  });
}

export function normalizeProviderError(
  provider: ProviderId,
  err: unknown,
  signal?: AbortSignal,
  modelId?: string,
): ProviderError {
  if (err instanceof ProviderError) return err;

  const msg = err instanceof Error ? err.message : String(err);
  const lower = msg.toLowerCase();

  if (signal?.aborted || lower.includes('aborted by client')) {
    return new ProviderError({
      provider,
      code: 'aborted',
      retryable: false,
      modelId,
      message: `${provider} stream aborted by caller`,
    });
  }

  if (
    lower.includes('timed out') ||
    lower.includes('timeout') ||
    (err instanceof Error && err.name === 'AbortError')
  ) {
    return new ProviderError({
      provider,
      code: 'timeout',
      retryable: true,
      modelId,
      message: `${provider} request timed out`,
    });
  }

  if (lower.includes('404') || isModelNotFoundErrorMessage(0, lower)) {
    return new ProviderError({
      provider,
      code: 'model_not_found',
      status: 404,
      retryable: false,
      modelId,
      message: `${provider} model not found${modelId ? ` [${modelId}]` : ''}`,
    });
  }

  if (isContextLimitErrorMessage(lower)) {
    return new ProviderError({
      provider,
      code: 'context_limit_exceeded',
      status: 400,
      retryable: false,
      modelId,
      message: `${provider} context limit exceeded`,
    });
  }

  if (isUnsupportedCapabilityErrorMessage(lower)) {
    return new ProviderError({
      provider,
      code: 'unsupported_capability',
      status: 400,
      retryable: false,
      modelId,
      message: `${provider} unsupported capability`,
    });
  }

  if (
    lower.includes('429') ||
    lower.includes('resource_exhausted') ||
    lower.includes('quota') ||
    lower.includes('rate limit')
  ) {
    return new ProviderError({
      provider,
      code: 'rate_limit',
      status: 429,
      retryable: true,
      rateLimited: true,
      modelId,
      message: `${provider} quota or rate limit reached`,
    });
  }

  if (lower.includes('401') || lower.includes('api_key_invalid') || lower.includes('unauthorized')) {
    return new ProviderError({
      provider,
      code: 'auth_error',
      status: 401,
      retryable: false,
      authFailed: true,
      modelId,
      message: `${provider} API key authentication failed`,
    });
  }

  if (lower.includes('403') || lower.includes('permission_denied')) {
    return new ProviderError({
      provider,
      code: 'access_restricted',
      status: 403,
      retryable: false,
      modelId,
      message: `${provider} model or tier access restricted`,
    });
  }

  if (lower.includes('500') || lower.includes('502') || lower.includes('503') || lower.includes('504')) {
    return new ProviderError({
      provider,
      code: 'server_error',
      status: 503,
      retryable: true,
      modelId,
      message: `${provider} service temporarily unavailable`,
    });
  }

  const code: ProviderErrorCode =
    lower.includes('fetch') || lower.includes('network') || lower.includes('econn') || lower.includes('socket')
      ? 'network_error'
      : 'unknown_error';

  return new ProviderError({
    provider,
    code,
    retryable: true,
    modelId,
    message: `${provider} error: ${msg.slice(0, 180)}`,
  });
}

/**
 * Stateful reasoning-tag stripper for DeepSeek R1 / reasoning models that emit `<think>...</think>`
 * inside `delta.content` or separate `delta.reasoning_content`.
 * Ensures internal chain-of-thought never leaks into UI prose or TTS voice streams.
 */
export function createThinkTagStripper() {
  let insideThink = false;
  let buffer = '';
  let leadingAnswerTrimmed = false;

  const findPartialTagSuffix = (text: string, tag: string): number => {
    const maxCheck = Math.min(text.length, tag.length - 1);
    for (let len = maxCheck; len >= 1; len--) {
      if (text.endsWith(tag.slice(0, len))) {
        return len;
      }
    }
    return 0;
  };

  const normalizeVisible = (raw: string): string => {
    if (!raw) return '';
    if (!leadingAnswerTrimmed) {
      const trimmedLead = raw.replace(/^\s+/, '');
      if (trimmedLead.length > 0) {
        leadingAnswerTrimmed = true;
      }
      return trimmedLead;
    }
    return raw;
  };

  return {
    push(chunk: string): { visible: string; reasoning: string } {
      buffer += chunk;
      let rawVisible = '';
      let reasoning = '';

      while (buffer.length > 0) {
        if (!insideThink) {
          const startIdx = buffer.indexOf('<think>');
          if (startIdx === -1) {
            const partialMatch = findPartialTagSuffix(buffer, '<think>');
            if (partialMatch > 0) {
              const safeLen = buffer.length - partialMatch;
              if (safeLen > 0) {
                rawVisible += buffer.slice(0, safeLen);
                buffer = buffer.slice(safeLen);
              }
              break;
            }
            rawVisible += buffer;
            buffer = '';
            break;
          } else {
            if (startIdx > 0) {
              rawVisible += buffer.slice(0, startIdx);
            }
            buffer = buffer.slice(startIdx + '<think>'.length);
            insideThink = true;
          }
        } else {
          const endIdx = buffer.indexOf('</think>');
          if (endIdx === -1) {
            const partialMatch = findPartialTagSuffix(buffer, '</think>');
            if (partialMatch > 0) {
              const safeLen = buffer.length - partialMatch;
              if (safeLen > 0) {
                reasoning += buffer.slice(0, safeLen);
                buffer = buffer.slice(safeLen);
              }
              break;
            }
            reasoning += buffer;
            buffer = '';
            break;
          } else {
            if (endIdx > 0) {
              reasoning += buffer.slice(0, endIdx);
            }
            buffer = buffer.slice(endIdx + '</think>'.length);
            insideThink = false;
          }
        }
      }

      return { visible: normalizeVisible(rawVisible), reasoning };
    },
    flush(): { visible: string; reasoning: string } {
      if (!buffer) return { visible: '', reasoning: '' };
      const remaining = buffer;
      buffer = '';
      return insideThink
        ? { visible: '', reasoning: remaining }
        : { visible: normalizeVisible(remaining), reasoning: '' };
    },
  };
}

export interface AdapterConstructorOptions {
  env?: Record<string, string | undefined>;
  fetchImpl?: FetchLike;
  geminiClientFactory?: (apiKey: string) => GoogleGenAI;
}

interface OpenAICompatibleStreamOptions {
  provider: ProviderId;
  endpoint: string;
  apiKey: string;
  model: string;
  req: UnifiedChatRequest;
  fetchImpl: FetchLike;
  extraHeaders?: Record<string, string>;
  extraBody?: Record<string, unknown>;
  stripThinkTags?: boolean;
  extractPerplexityCitations?: boolean;
  callbacks?: ProviderStreamCallbacks;
}

async function streamOpenAICompatibleChat(
  opts: OpenAICompatibleStreamOptions,
): Promise<ProviderStreamResult> {
  const startedAt = Date.now();
  let ttftMs: number | undefined;
  const requestedModel = opts.model || opts.req.model;
  let observedUpstreamModel: string | undefined;

  const userPrompt = opts.req.prompt ?? opts.req.userPrompt ?? '';
  const effectiveSystemInstruction = composeUltronSystemInstruction(
    opts.req.systemInstruction,
    { compact: opts.req.lowLatency },
  );
  const messages = formatMessagesForOpenAI(
    effectiveSystemInstruction,
    opts.req.history,
    userPrompt,
  );

  const body: Record<string, unknown> = {
    model: requestedModel,
    messages,
    stream: true,
    temperature: opts.req.temperature ?? 0.35,
    ...opts.extraBody,
  };

  if (typeof opts.req.maxTokens === 'number' && opts.req.maxTokens > 0) {
    body.max_tokens = opts.req.maxTokens;
  }

  let res: Response;
  try {
    res = await opts.fetchImpl(opts.endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${opts.apiKey}`,
        'Content-Type': 'application/json',
        ...opts.extraHeaders,
      },
      body: JSON.stringify(body),
      signal: opts.req.signal,
    });
  } catch (err) {
    throw normalizeProviderError(opts.provider, err, opts.req.signal, requestedModel);
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    const retryAfterHeader = res.headers?.get?.('retry-after') ?? null;
    throw classifyHttpError(opts.provider, res.status, errText, {
      retryAfterHeader,
      modelId: requestedModel,
    });
  }

  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  if (!res.body || (!contentType.includes('text/event-stream') && contentType.includes('application/json'))) {
    const data = (await res.json()) as {
      model?: unknown;
      citations?: unknown;
      search_results?: unknown;
      choices?: { message?: { content?: string; reasoning_content?: string } }[];
    };
    if (typeof data.model === 'string' && data.model.trim()) {
      observedUpstreamModel = data.model.trim();
    }
    const rawText = data.choices?.[0]?.message?.content?.trim() || '';
    if (!rawText) {
      throw new ProviderError({
        provider: opts.provider,
        code: 'empty_response',
        retryable: true,
        modelId: requestedModel,
        message: `${opts.provider} returned an empty response`,
      });
    }
    ttftMs = Date.now() - startedAt;
    opts.callbacks?.onDelta?.(rawText, rawText);
    let citations: GroundedCitation[] = [];
    let unsafeCitationsRejected = 0;
    let duplicateCitationsFiltered = 0;
    if (opts.extractPerplexityCitations) {
      const fromSearch = extractSafeCitationsFromUrlListWithStats(data.search_results);
      const fromList = extractSafeCitationsFromUrlListWithStats(data.citations);
      unsafeCitationsRejected = fromSearch.unsafeCount + fromList.unsafeCount;
      duplicateCitationsFiltered = fromSearch.duplicateCount + fromList.duplicateCount;
      citations = mergeUniqueCitations(fromSearch.citations, fromList.citations);
    }
    if (citations.length > 0) {
      opts.callbacks?.onCitations?.(citations);
    }
    const effectiveModel = observedUpstreamModel || requestedModel;
    return {
      text: rawText,
      citations,
      provider: opts.provider,
      model: effectiveModel,
      requestedModel,
      ...(observedUpstreamModel ? { actualModel: observedUpstreamModel } : {}),
      latencyMs: Date.now() - startedAt,
      ttftMs,
      ...(opts.extractPerplexityCitations
        ? {
            searchExecuted: citations.length > 0,
            unsafeCitationsRejected,
            duplicateCitationsFiltered,
          }
        : {}),
    };
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let lineBuffer = '';
  let fullText = '';
  let citations: GroundedCitation[] = [];
  let unsafeCitationsRejected = 0;
  let duplicateCitationsFiltered = 0;
  const thinkStripper = opts.stripThinkTags ? createThinkTagStripper() : null;

  const emitVisible = (piece: string) => {
    const clean = sanitizeDeltaChunk(piece);
    if (!clean) return;
    if (ttftMs === undefined) {
      ttftMs = Date.now() - startedAt;
    }
    fullText += clean;
    opts.callbacks?.onDelta?.(clean, fullText);
  };

  const emitReasoning = (piece: string) => {
    const clean = sanitizeDeltaChunk(piece);
    if (!clean) return;
    opts.callbacks?.onReasoning?.(clean);
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      lineBuffer += decoder.decode(value, { stream: true });
      const lines = lineBuffer.split('\n');
      lineBuffer = lines.pop() ?? '';

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;

        try {
          const parsed = JSON.parse(payload) as {
            model?: unknown;
            citations?: unknown;
            search_results?: unknown;
            choices?: Array<{
              delta?: {
                content?: string | null;
                reasoning_content?: string | null;
              };
              message?: {
                content?: string | null;
              };
            }>;
          };

          // Stage 7: Capture actual upstream model when returned in provider payload
          if (typeof parsed.model === 'string' && parsed.model.trim()) {
            observedUpstreamModel = parsed.model.trim();
          }

          if (opts.extractPerplexityCitations) {
            const fromSearch = extractSafeCitationsFromUrlListWithStats(parsed.search_results);
            const fromList = extractSafeCitationsFromUrlListWithStats(parsed.citations);
            unsafeCitationsRejected += fromSearch.unsafeCount + fromList.unsafeCount;
            duplicateCitationsFiltered += fromSearch.duplicateCount + fromList.duplicateCount;
            const merged = mergeUniqueCitations(citations, [
              ...fromSearch.citations,
              ...fromList.citations,
            ]);
            if (merged.length > citations.length) {
              citations = merged;
              opts.callbacks?.onCitations?.(citations);
            }
          }

          const choice = parsed.choices?.[0];
          const reasoningChunk = choice?.delta?.reasoning_content;
          if (typeof reasoningChunk === 'string' && reasoningChunk.length > 0) {
            emitReasoning(reasoningChunk);
          }

          const contentChunk = choice?.delta?.content ?? choice?.message?.content;
          if (typeof contentChunk === 'string' && contentChunk.length > 0) {
            if (thinkStripper) {
              const { visible, reasoning } = thinkStripper.push(contentChunk);
              if (reasoning) emitReasoning(reasoning);
              if (visible) emitVisible(visible);
            } else {
              emitVisible(contentChunk);
            }
          }
        } catch {
          // Ignore non-JSON SSE keepalives
        }
      }
    }

    if (thinkStripper) {
      const { visible, reasoning } = thinkStripper.flush();
      if (reasoning) emitReasoning(reasoning);
      if (visible) emitVisible(visible);
    }
  } catch (err) {
    throw normalizeProviderError(opts.provider, err, opts.req.signal, requestedModel);
  } finally {
    reader.releaseLock();
  }

  const trimmed = fullText.trim();
  if (!trimmed) {
    throw new ProviderError({
      provider: opts.provider,
      code: 'empty_response',
      retryable: true,
      modelId: requestedModel,
      message: `${opts.provider} returned an empty response`,
    });
  }

  const effectiveModel = observedUpstreamModel || requestedModel;

  return {
    text: trimmed,
    citations,
    provider: opts.provider,
    model: effectiveModel,
    requestedModel,
    ...(observedUpstreamModel ? { actualModel: observedUpstreamModel } : {}),
    latencyMs: Date.now() - startedAt,
    ttftMs,
    ...(opts.extractPerplexityCitations
      ? {
          searchExecuted: citations.length > 0,
          unsafeCitationsRejected,
          duplicateCitationsFiltered,
        }
      : {}),
  };
}

const DEFAULT_ADAPTER_CAPABILITIES: AdapterCapabilities = {
  chat: 'supported',
  streaming: 'supported',
  webGrounding: 'unsupported',
  imageAttachments: 'unsupported',
  audioAttachments: 'unsupported',
  documentAttachments: 'supported',
  structuredOutput: 'supported',
  functionCalling: 'unsupported',
  toolExecution: 'unsupported',
  reasoningSeparation: 'unsupported',
  nonChatAudioTranscription: 'unsupported',
  nonChatSpeechSynthesis: 'unsupported',
  nonChatImageGeneration: 'unsupported',
  nonChatVideoGeneration: 'unsupported',
};

// ============================================================================
// 1. GOOGLE GEMINI ADAPTER
// ============================================================================
export class GeminiAdapter implements LLMProviderAdapter {
  readonly id: ProviderId = 'gemini';
  readonly displayName = 'Google Gemini';
  readonly defaultModel = 'gemini-4-hydrogen';
  readonly supportsWebSearch = true;
  readonly supportsWebGrounding = true;
  readonly supportsImageAttachments = true;
  readonly adapterCapabilities: AdapterCapabilities = {
    ...DEFAULT_ADAPTER_CAPABILITIES,
    webGrounding: 'supported',
    imageAttachments: 'supported',
    nonChatAudioTranscription: 'supported',
    nonChatSpeechSynthesis: 'supported',
    nonChatImageGeneration: 'supported',
    nonChatVideoGeneration: 'supported',
  };

  private readonly envSource?: Record<string, string | undefined>;
  private readonly geminiClientFactory?: (apiKey: string) => GoogleGenAI;

  constructor(options?: AdapterConstructorOptions) {
    this.envSource = options?.env;
    this.geminiClientFactory = options?.geminiClientFactory;
  }

  private getEnv(key: string): string | undefined {
    return (this.envSource ?? process.env)[key];
  }

  isConfigured(): boolean {
    return Boolean(this.getEnv('GEMINI_API_KEY')?.trim());
  }

  private getClient(): GoogleGenAI {
    const apiKey = this.getEnv('GEMINI_API_KEY')?.trim();
    if (!apiKey) {
      throw new ProviderError({
        provider: 'gemini',
        code: 'auth_error',
        retryable: false,
        authFailed: true,
        message: 'GEMINI_API_KEY is not configured',
      });
    }
    if (this.geminiClientFactory) {
      return this.geminiClientFactory(apiKey);
    }
    return new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }

  async streamChat(
    req: UnifiedChatRequest,
    callbacks?: ProviderStreamCallbacks,
  ): Promise<ProviderStreamResult> {
    const startedAt = Date.now();
    let ttftMs: number | undefined;
    const requestedModel = req.model || this.defaultModel;
    const ai = this.getClient();

    const userPrompt = req.prompt ?? req.userPrompt ?? '';
    const inlineImages: Array<{ mimeType: string; data: string }> = [];
    if (Array.isArray(req.attachments) && req.attachments.length > 0) {
      for (const att of req.attachments) {
        if (!att) continue;
        if (att.validatedImage?.mimeType && att.validatedImage?.base64Data) {
          inlineImages.push({
            mimeType: att.validatedImage.mimeType,
            data: att.validatedImage.base64Data,
          });
          continue;
        }
        if (att.isImage && typeof att.content === 'string' && att.content.startsWith('data:image/')) {
          try {
            const decoded = parseDataUrlOrBase64(att.content, MAX_IMAGE_BYTES, att.name);
            const verified = validateImageBuffer(decoded.buffer, {
              attachmentName: att.name,
              declaredMime: decoded.declaredMime ?? att.mimeType,
              maxBytes: MAX_IMAGE_BYTES,
            });
            inlineImages.push({
              mimeType: verified.mimeType,
              data: verified.base64Data,
            });
          } catch (imgErr) {
            throw new ProviderError({
              provider: 'gemini',
              code: 'bad_request',
              retryable: false,
              modelId: requestedModel,
              message: imgErr instanceof Error ? imgErr.message : 'Invalid image attachment',
            });
          }
        }
      }
    }

    const contents = formatContentsForGemini(
      req.history,
      userPrompt,
      inlineImages.length > 0 ? inlineImages : undefined,
    ) as Content[];

    const isGemini4 = requestedModel.startsWith('gemini-4');
    const effectiveSystemInstruction = composeUltronSystemInstruction(
      req.systemInstruction,
      { compact: req.lowLatency },
    );
    const config: Record<string, unknown> = {
      systemInstruction: effectiveSystemInstruction,
      ...(isGemini4 ? {} : { temperature: req.temperature ?? (req.lowLatency ? 0.25 : 0.35) }),
    };

    if (req.useWebSearch) {
      config.tools = [{ googleSearch: {} }];
    }
    if (req.lowLatency) {
      config.thinkingConfig = { thinkingLevel: ThinkingLevel.LOW };
    }
    if (req.responseMimeType) {
      config.responseMimeType = req.responseMimeType;
    }
    if (req.responseSchema) {
      config.responseSchema = req.responseSchema;
    }
    if (req.signal) {
      config.abortSignal = req.signal;
    }

    let fullText = '';
    let citations: GroundedCitation[] = [];
    const searchQuerySet = new Set<string>();
    const searchQueries: string[] = [];
    const claimSupports: GroundedClaimSupport[] = [];
    const seenSupportKeys = new Set<string>();
    let searchExecuted = false;
    let unsafeCitationsRejected = 0;
    let duplicateCitationsFiltered = 0;

    let abortReject: ((err: Error) => void) | null = null;
    const onSignalAbort = () => {
      abortReject?.(new Error('Request aborted by client or timeout'));
    };
    const abortPromise = req.signal
      ? new Promise<never>((_resolve, reject) => {
          abortReject = reject;
          if (req.signal.aborted) {
            reject(new Error('Request aborted by client or timeout'));
            return;
          }
          req.signal.addEventListener('abort', onSignalAbort, { once: true });
        })
      : null;
    abortPromise?.catch(() => {});

    const raceWithAbort = <T>(p: Promise<T>): Promise<T> =>
      abortPromise ? Promise.race([p, abortPromise]) : p;

    try {
      const responseStream = await raceWithAbort(
        ai.models.generateContentStream({
          model: requestedModel,
          contents,
          config,
        }),
      );

      const iterator = responseStream[Symbol.asyncIterator]();
      while (true) {
        if (req.signal?.aborted) {
          throw new Error('Request aborted by client or timeout');
        }
        const { done, value: chunk } = await raceWithAbort(iterator.next());
        if (done) break;
        const delta = sanitizeDeltaChunk(chunk.text ?? '');
        if (delta) {
          if (ttftMs === undefined) {
            ttftMs = Date.now() - startedAt;
          }
          fullText += delta;
          callbacks?.onDelta?.(delta, fullText);
        }

        const groundingMetadata = chunk.candidates?.[0]?.groundingMetadata;
        if (groundingMetadata) {
          const extracted = extractGroundingDetailsFromGeminiMetadata(groundingMetadata, 8);
          if (extracted.searchExecuted) {
            searchExecuted = true;
          }
          unsafeCitationsRejected += extracted.unsafeCount;
          duplicateCitationsFiltered += extracted.duplicateCount;

          for (const q of extracted.searchQueries) {
            const lower = q.toLowerCase();
            if (!searchQuerySet.has(lower)) {
              searchQuerySet.add(lower);
              searchQueries.push(q);
            }
          }

          for (const support of extracted.claimSupports) {
            const supKey = `${support.claimText}::${support.citationUris.join('|')}`;
            if (!seenSupportKeys.has(supKey)) {
              seenSupportKeys.add(supKey);
              claimSupports.push(support);
            }
          }

          if (extracted.citations.length > 0) {
            const prevCount = citations.length;
            const prevClaimSum = citations.reduce((s, c) => s + (c.supportedClaimCount ?? 0), 0);
            const nextCitations = mergeUniqueCitations(citations, extracted.citations, 8);
            const nextClaimSum = nextCitations.reduce((s, c) => s + (c.supportedClaimCount ?? 0), 0);
            if (nextCitations.length > prevCount || nextClaimSum > prevClaimSum) {
              citations = nextCitations;
              callbacks?.onCitations?.(citations);
            }
          }
        }
      }
    } catch (err) {
      throw normalizeProviderError('gemini', err, req.signal, requestedModel);
    } finally {
      if (req.signal) {
        req.signal.removeEventListener('abort', onSignalAbort);
      }
    }

    const trimmed = fullText.trim();
    if (!trimmed) {
      throw new ProviderError({
        provider: 'gemini',
        code: 'empty_response',
        retryable: true,
        modelId: requestedModel,
        message: `Empty response from ${requestedModel}`,
      });
    }

    return {
      text: trimmed,
      citations,
      provider: 'gemini',
      model: requestedModel,
      requestedModel,
      actualModel: requestedModel,
      latencyMs: Date.now() - startedAt,
      ttftMs,
      ...(req.useWebSearch
        ? {
            searchExecuted,
            searchQueries,
            claimSupports,
            unsafeCitationsRejected,
            duplicateCitationsFiltered,
          }
        : {}),
    };
  }
}

// ============================================================================
// 2. OPENAI / CHATGPT ADAPTER
// ============================================================================
export class OpenAIAdapter implements LLMProviderAdapter {
  readonly id: ProviderId = 'openai';
  readonly displayName = 'OpenAI';
  readonly supportsWebSearch = false;
  readonly supportsWebGrounding = false;
  readonly supportsImageAttachments = true;
  readonly adapterCapabilities: AdapterCapabilities = {
    ...DEFAULT_ADAPTER_CAPABILITIES,
    imageAttachments: 'supported',
  };

  private readonly envSource?: Record<string, string | undefined>;
  private readonly fetchImpl: FetchLike;

  constructor(options?: AdapterConstructorOptions) {
    this.envSource = options?.env;
    this.fetchImpl = options?.fetchImpl ?? fetch;
  }

  private getEnv(key: string): string | undefined {
    return (this.envSource ?? process.env)[key];
  }

  get defaultModel(): string {
    return this.getEnv('OPENAI_MODEL')?.trim() || 'gpt-4o-mini';
  }

  isConfigured(): boolean {
    return Boolean(this.getEnv('OPENAI_API_KEY')?.trim());
  }

  async streamChat(
    req: UnifiedChatRequest,
    callbacks?: ProviderStreamCallbacks,
  ): Promise<ProviderStreamResult> {
    const apiKey = this.getEnv('OPENAI_API_KEY')?.trim();
    if (!apiKey) {
      throw new ProviderError({
        provider: 'openai',
        code: 'auth_error',
        retryable: false,
        authFailed: true,
        message: 'OPENAI_API_KEY is not configured',
      });
    }
    const baseUrl = (
      this.getEnv('OPENAI_BASE_URL')?.trim() || 'https://api.openai.com/v1'
    ).replace(/\/+$/, '');

    return streamOpenAICompatibleChat({
      provider: 'openai',
      endpoint: `${baseUrl}/chat/completions`,
      apiKey,
      model: req.model || this.defaultModel,
      req,
      fetchImpl: this.fetchImpl,
      callbacks,
    });
  }
}

// ============================================================================
// 3. ANTHROPIC CLAUDE ADAPTER (Messages API /v1/messages)
// ============================================================================
export class AnthropicAdapter implements LLMProviderAdapter {
  readonly id: ProviderId = 'anthropic';
  readonly displayName = 'Anthropic Claude';
  readonly supportsWebSearch = false;
  readonly supportsWebGrounding = false;
  readonly supportsImageAttachments = true;
  readonly adapterCapabilities: AdapterCapabilities = {
    ...DEFAULT_ADAPTER_CAPABILITIES,
    imageAttachments: 'supported',
  };

  private readonly envSource?: Record<string, string | undefined>;
  private readonly fetchImpl: FetchLike;

  constructor(options?: AdapterConstructorOptions) {
    this.envSource = options?.env;
    this.fetchImpl = options?.fetchImpl ?? fetch;
  }

  private getEnv(key: string): string | undefined {
    return (this.envSource ?? process.env)[key];
  }

  get defaultModel(): string {
    return this.getEnv('ANTHROPIC_MODEL')?.trim() || 'claude-3-5-sonnet-latest';
  }

  isConfigured(): boolean {
    return Boolean(this.getEnv('ANTHROPIC_API_KEY')?.trim());
  }

  async streamChat(
    req: UnifiedChatRequest,
    callbacks?: ProviderStreamCallbacks,
  ): Promise<ProviderStreamResult> {
    const startedAt = Date.now();
    let ttftMs: number | undefined;
    const apiKey = this.getEnv('ANTHROPIC_API_KEY')?.trim();
    if (!apiKey) {
      throw new ProviderError({
        provider: 'anthropic',
        code: 'auth_error',
        retryable: false,
        authFailed: true,
        message: 'ANTHROPIC_API_KEY is not configured',
      });
    }

    const requestedModel = req.model || this.defaultModel;
    let observedUpstreamModel: string | undefined;
    const version = this.getEnv('ANTHROPIC_VERSION')?.trim() || '2023-06-01';
    const baseUrl = (
      this.getEnv('ANTHROPIC_BASE_URL')?.trim() || 'https://api.anthropic.com/v1'
    ).replace(/\/+$/, '');

    const userPrompt = req.prompt ?? req.userPrompt ?? '';
    const effectiveSystemInstruction = composeUltronSystemInstruction(
      req.systemInstruction,
      { compact: req.lowLatency },
    );
    const { system, messages } = formatMessagesForAnthropic(
      effectiveSystemInstruction,
      req.history,
      userPrompt,
    );

    const body: Record<string, unknown> = {
      model: requestedModel,
      max_tokens: req.maxTokens ?? 4096,
      messages,
      stream: true,
      temperature: req.temperature ?? 0.35,
    };
    if (system) {
      body.system = system;
    }

    let res: Response;
    try {
      res = await this.fetchImpl(`${baseUrl}/messages`, {
        method: 'POST',
        headers: {
          'x-api-key': apiKey,
          'anthropic-version': version,
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
        signal: req.signal,
      });
    } catch (err) {
      throw normalizeProviderError('anthropic', err, req.signal, requestedModel);
    }

    if (!res.ok || !res.body) {
      const errText = await res.text().catch(() => '');
      const retryAfterHeader = res.headers?.get?.('retry-after') ?? null;
      throw classifyHttpError('anthropic', res.status, errText, {
        retryAfterHeader,
        modelId: requestedModel,
      });
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let lineBuffer = '';
    let fullText = '';

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        lineBuffer += decoder.decode(value, { stream: true });
        const lines = lineBuffer.split('\n');
        lineBuffer = lines.pop() ?? '';

        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (!payload || payload === '[DONE]') continue;

          try {
            const parsed = JSON.parse(payload) as {
              type?: string;
              message?: {
                model?: string;
              };
              delta?: {
                type?: string;
                text?: string;
                thinking?: string;
              };
              error?: {
                type?: string;
                message?: string;
              };
            };

            if (
              parsed.type === 'message_start' &&
              typeof parsed.message?.model === 'string' &&
              parsed.message.model.trim()
            ) {
              observedUpstreamModel = parsed.message.model.trim();
            }

            if (parsed.type === 'error') {
              throw new ProviderError({
                provider: 'anthropic',
                code: 'server_error',
                retryable: true,
                modelId: requestedModel,
                message: parsed.error?.message || 'Anthropic stream error',
              });
            }

            if (parsed.type === 'content_block_delta') {
              if (parsed.delta?.type === 'text_delta' && typeof parsed.delta.text === 'string') {
                const clean = sanitizeDeltaChunk(parsed.delta.text);
                if (clean) {
                  if (ttftMs === undefined) {
                    ttftMs = Date.now() - startedAt;
                  }
                  fullText += clean;
                  callbacks?.onDelta?.(clean, fullText);
                }
              } else if (
                parsed.delta?.type === 'thinking_delta' &&
                typeof parsed.delta.thinking === 'string'
              ) {
                callbacks?.onReasoning?.(sanitizeDeltaChunk(parsed.delta.thinking));
              }
            }
          } catch (innerErr) {
            if (innerErr instanceof ProviderError) throw innerErr;
          }
        }
      }
    } catch (err) {
      throw normalizeProviderError('anthropic', err, req.signal, requestedModel);
    } finally {
      reader.releaseLock();
    }

    const trimmed = fullText.trim();
    if (!trimmed) {
      throw new ProviderError({
        provider: 'anthropic',
        code: 'empty_response',
        retryable: true,
        modelId: requestedModel,
        message: `Anthropic (${requestedModel}) returned an empty response`,
      });
    }

    const effectiveModel = observedUpstreamModel || requestedModel;

    return {
      text: trimmed,
      citations: [],
      provider: 'anthropic',
      model: effectiveModel,
      requestedModel,
      ...(observedUpstreamModel ? { actualModel: observedUpstreamModel } : {}),
      latencyMs: Date.now() - startedAt,
      ttftMs,
    };
  }
}

// ============================================================================
// 4. PERPLEXITY SONAR ADAPTER (Grounded Search + Citations)
// ============================================================================
export class PerplexityAdapter implements LLMProviderAdapter {
  readonly id: ProviderId = 'perplexity';
  readonly displayName = 'Perplexity';
  readonly supportsWebSearch = true;
  readonly supportsWebGrounding = true;
  readonly supportsImageAttachments = false;
  readonly adapterCapabilities: AdapterCapabilities = {
    ...DEFAULT_ADAPTER_CAPABILITIES,
    webGrounding: 'supported',
    structuredOutput: 'unknown',
  };

  private readonly envSource?: Record<string, string | undefined>;
  private readonly fetchImpl: FetchLike;

  constructor(options?: AdapterConstructorOptions) {
    this.envSource = options?.env;
    this.fetchImpl = options?.fetchImpl ?? fetch;
  }

  private getEnv(key: string): string | undefined {
    return (this.envSource ?? process.env)[key];
  }

  get defaultModel(): string {
    return this.getEnv('PERPLEXITY_MODEL')?.trim() || 'sonar';
  }

  isConfigured(): boolean {
    return Boolean(this.getEnv('PERPLEXITY_API_KEY')?.trim());
  }

  async streamChat(
    req: UnifiedChatRequest,
    callbacks?: ProviderStreamCallbacks,
  ): Promise<ProviderStreamResult> {
    const apiKey = this.getEnv('PERPLEXITY_API_KEY')?.trim();
    if (!apiKey) {
      throw new ProviderError({
        provider: 'perplexity',
        code: 'auth_error',
        retryable: false,
        authFailed: true,
        message: 'PERPLEXITY_API_KEY is not configured',
      });
    }
    const baseUrl = (
      this.getEnv('PERPLEXITY_BASE_URL')?.trim() || 'https://api.perplexity.ai'
    ).replace(/\/+$/, '');

    return streamOpenAICompatibleChat({
      provider: 'perplexity',
      endpoint: `${baseUrl}/chat/completions`,
      apiKey,
      model: req.model || this.defaultModel,
      req,
      fetchImpl: this.fetchImpl,
      extractPerplexityCitations: true,
      callbacks,
    });
  }
}

// ============================================================================
// 5. DEEPSEEK ADAPTER (Reasoning + Clean Answer Stream Separation)
// ============================================================================
export class DeepSeekAdapter implements LLMProviderAdapter {
  readonly id: ProviderId = 'deepseek';
  readonly displayName = 'DeepSeek';
  readonly supportsWebSearch = false;
  readonly supportsWebGrounding = false;
  readonly supportsImageAttachments = false;
  readonly adapterCapabilities: AdapterCapabilities = {
    ...DEFAULT_ADAPTER_CAPABILITIES,
    reasoningSeparation: 'supported',
  };

  private readonly envSource?: Record<string, string | undefined>;
  private readonly fetchImpl: FetchLike;

  constructor(options?: AdapterConstructorOptions) {
    this.envSource = options?.env;
    this.fetchImpl = options?.fetchImpl ?? fetch;
  }

  private getEnv(key: string): string | undefined {
    return (this.envSource ?? process.env)[key];
  }

  get defaultModel(): string {
    return this.getEnv('DEEPSEEK_MODEL')?.trim() || 'deepseek-chat';
  }

  isConfigured(): boolean {
    return Boolean(this.getEnv('DEEPSEEK_API_KEY')?.trim());
  }

  async streamChat(
    req: UnifiedChatRequest,
    callbacks?: ProviderStreamCallbacks,
  ): Promise<ProviderStreamResult> {
    const apiKey = this.getEnv('DEEPSEEK_API_KEY')?.trim();
    if (!apiKey) {
      throw new ProviderError({
        provider: 'deepseek',
        code: 'auth_error',
        retryable: false,
        authFailed: true,
        message: 'DEEPSEEK_API_KEY is not configured',
      });
    }
    const baseUrl = (
      this.getEnv('DEEPSEEK_BASE_URL')?.trim() || 'https://api.deepseek.com'
    ).replace(/\/+$/, '');

    return streamOpenAICompatibleChat({
      provider: 'deepseek',
      endpoint: `${baseUrl}/chat/completions`,
      apiKey,
      model: req.model || this.defaultModel,
      req,
      fetchImpl: this.fetchImpl,
      stripThinkTags: true,
      callbacks,
    });
  }
}

// ============================================================================
// 6. xAI GROK ADAPTER
// ============================================================================
export class GrokAdapter implements LLMProviderAdapter {
  readonly id: ProviderId = 'grok';
  readonly displayName = 'xAI Grok';
  readonly supportsWebSearch = false;
  readonly supportsWebGrounding = false;
  readonly supportsImageAttachments = false;
  readonly adapterCapabilities: AdapterCapabilities = {
    ...DEFAULT_ADAPTER_CAPABILITIES,
  };

  private readonly envSource?: Record<string, string | undefined>;
  private readonly fetchImpl: FetchLike;

  constructor(options?: AdapterConstructorOptions) {
    this.envSource = options?.env;
    this.fetchImpl = options?.fetchImpl ?? fetch;
  }

  private getEnv(key: string): string | undefined {
    return (this.envSource ?? process.env)[key];
  }

  get defaultModel(): string {
    return this.getEnv('XAI_MODEL')?.trim() || 'grok-3-mini';
  }

  isConfigured(): boolean {
    return Boolean(this.getEnv('XAI_API_KEY')?.trim());
  }

  async streamChat(
    req: UnifiedChatRequest,
    callbacks?: ProviderStreamCallbacks,
  ): Promise<ProviderStreamResult> {
    const apiKey = this.getEnv('XAI_API_KEY')?.trim();
    if (!apiKey) {
      throw new ProviderError({
        provider: 'grok',
        code: 'auth_error',
        retryable: false,
        authFailed: true,
        message: 'XAI_API_KEY is not configured',
      });
    }
    const baseUrl = (this.getEnv('XAI_BASE_URL')?.trim() || 'https://api.x.ai/v1').replace(
      /\/+$/,
      '',
    );

    return streamOpenAICompatibleChat({
      provider: 'grok',
      endpoint: `${baseUrl}/chat/completions`,
      apiKey,
      model: req.model || this.defaultModel,
      req,
      fetchImpl: this.fetchImpl,
      stripThinkTags: true,
      callbacks,
    });
  }
}

// ============================================================================
// 7. GROQ ADAPTER (High-Speed LPU Inference)
// ============================================================================
export class GroqAdapter implements LLMProviderAdapter {
  readonly id: ProviderId = 'groq';
  readonly displayName = 'Groq LPU';
  readonly defaultModel = 'openai/gpt-oss-20b';
  readonly supportsWebSearch = false;
  readonly supportsWebGrounding = false;
  readonly supportsImageAttachments = false;
  readonly adapterCapabilities: AdapterCapabilities = {
    ...DEFAULT_ADAPTER_CAPABILITIES,
  };

  private readonly envSource?: Record<string, string | undefined>;
  private readonly fetchImpl: FetchLike;

  constructor(options?: AdapterConstructorOptions) {
    this.envSource = options?.env;
    this.fetchImpl = options?.fetchImpl ?? fetch;
  }

  private getEnv(key: string): string | undefined {
    return (this.envSource ?? process.env)[key];
  }

  isConfigured(): boolean {
    return Boolean(this.getEnv('GROQ_API_KEY')?.trim());
  }

  async streamChat(
    req: UnifiedChatRequest,
    callbacks?: ProviderStreamCallbacks,
  ): Promise<ProviderStreamResult> {
    const apiKey = this.getEnv('GROQ_API_KEY')?.trim();
    if (!apiKey) {
      throw new ProviderError({
        provider: 'groq',
        code: 'auth_error',
        retryable: false,
        authFailed: true,
        message: 'GROQ_API_KEY is not configured',
      });
    }
    const hasImages = Boolean(
      req.attachments?.some(
        (a) =>
          Boolean(a?.validatedImage) ||
          Boolean(a?.isImage && typeof a.content === 'string' && a.content.startsWith('data:image/')),
      ),
    );
    if (hasImages) {
      throw new ProviderError({
        provider: 'groq',
        code: 'unsupported_capability',
        retryable: false,
        modelId: req.model || this.defaultModel,
        message: 'Groq text-only models do not support image attachments.',
      });
    }
    return streamOpenAICompatibleChat({
      provider: 'groq',
      endpoint: 'https://api.groq.com/openai/v1/chat/completions',
      apiKey,
      model: req.model || this.defaultModel,
      req,
      fetchImpl: this.fetchImpl,
      stripThinkTags: true,
      callbacks,
    });
  }
}

// ============================================================================
// 8. OPENROUTER ADAPTER (Multi-Vendor Free & Fallback Tier)
// ============================================================================
export class OpenRouterAdapter implements LLMProviderAdapter {
  readonly id: ProviderId = 'openrouter';
  readonly displayName = 'OpenRouter';
  readonly defaultModel = 'nvidia/nemotron-3-ultra-550b-a55b:free';
  readonly supportsWebSearch = false;
  readonly supportsWebGrounding = false;
  readonly supportsImageAttachments = false;
  readonly adapterCapabilities: AdapterCapabilities = {
    ...DEFAULT_ADAPTER_CAPABILITIES,
    structuredOutput: 'unknown',
  };

  private readonly envSource?: Record<string, string | undefined>;
  private readonly fetchImpl: FetchLike;

  constructor(options?: AdapterConstructorOptions) {
    this.envSource = options?.env;
    this.fetchImpl = options?.fetchImpl ?? fetch;
  }

  private getEnv(key: string): string | undefined {
    return (this.envSource ?? process.env)[key];
  }

  isConfigured(): boolean {
    return Boolean(this.getEnv('OPENROUTER_API_KEY')?.trim());
  }

  async streamChat(
    req: UnifiedChatRequest,
    callbacks?: ProviderStreamCallbacks,
  ): Promise<ProviderStreamResult> {
    const apiKey = this.getEnv('OPENROUTER_API_KEY')?.trim();
    if (!apiKey) {
      throw new ProviderError({
        provider: 'openrouter',
        code: 'auth_error',
        retryable: false,
        authFailed: true,
        message: 'OPENROUTER_API_KEY is not configured',
      });
    }
    const referer = this.getEnv('APP_URL')?.trim() || 'https://ultron-ai.app';
    return streamOpenAICompatibleChat({
      provider: 'openrouter',
      endpoint: 'https://openrouter.ai/api/v1/chat/completions',
      apiKey,
      model: req.model || this.defaultModel,
      req,
      fetchImpl: this.fetchImpl,
      extraHeaders: {
        'HTTP-Referer': referer,
        'X-Title': 'Ultron AI',
      },
      stripThinkTags: true,
      callbacks,
    });
  }
}

export function createDefaultAdapters(
  options?: AdapterConstructorOptions,
): Record<ProviderId, LLMProviderAdapter> {
  return {
    gemini: new GeminiAdapter(options),
    openai: new OpenAIAdapter(options),
    anthropic: new AnthropicAdapter(options),
    perplexity: new PerplexityAdapter(options),
    deepseek: new DeepSeekAdapter(options),
    grok: new GrokAdapter(options),
    groq: new GroqAdapter(options),
    openrouter: new OpenRouterAdapter(options),
  };
}

/**
 * Returns a secret-free boolean health map of all 8 providers indicating key presence.
 */
export function getProvidersHealthMap(
  envSource: Record<string, string | undefined> = process.env,
): Record<ProviderId, boolean> {
  return {
    gemini: Boolean(envSource.GEMINI_API_KEY?.trim()),
    openai: Boolean(envSource.OPENAI_API_KEY?.trim()),
    anthropic: Boolean(envSource.ANTHROPIC_API_KEY?.trim()),
    perplexity: Boolean(envSource.PERPLEXITY_API_KEY?.trim()),
    deepseek: Boolean(envSource.DEEPSEEK_API_KEY?.trim()),
    grok: Boolean(envSource.XAI_API_KEY?.trim()),
    groq: Boolean(envSource.GROQ_API_KEY?.trim()),
    openrouter: Boolean(envSource.OPENROUTER_API_KEY?.trim()),
  };
}
