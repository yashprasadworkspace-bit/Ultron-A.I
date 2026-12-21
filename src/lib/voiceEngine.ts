import { jsPDF } from 'jspdf';
import type { CouncilMemberId, StudyPackData, ThinkingStep } from '../types/ultron';
import { sanitizeSpeechText } from './cleanText';
import { stripMentorBlocksForPlainText } from './mentorBlocks';

export const MIN_PLAYBACK_SPEED = 0.6;
export const MAX_PLAYBACK_SPEED = 1.4;
export const DEFAULT_PLAYBACK_SPEED = 1.0;

type VoiceAuthHeadersProvider = () => Promise<Record<string, string>>;
let voiceAuthHeadersProvider: VoiceAuthHeadersProvider | null = null;

/**
 * Registers an optional async provider that returns auth/session headers for `/api/tts`.
 * Kept decoupled from Firebase so `voiceEngine.ts` remains safely importable in Node tests.
 */
export function setVoiceAuthHeadersProvider(provider: VoiceAuthHeadersProvider | null): void {
  voiceAuthHeadersProvider = provider;
}

export const MAX_RECORDING_DURATION_MS = 120_000; // 2 minutes max clip duration
export const MAX_RECORDING_BYTES = 5 * 1024 * 1024; // 5 MB max clip size
export const TRANSCRIBE_FETCH_TIMEOUT_MS = 32_000; // 32s bounded client fetch timeout

export type VoiceCaptureErrorCategory =
  | 'permission_denied'
  | 'device_not_found'
  | 'device_busy'
  | 'unsupported_browser'
  | 'network_error'
  | 'no_speech'
  | 'aborted'
  | 'unknown';

export interface VoiceCaptureDiagnosis {
  category: VoiceCaptureErrorCategory;
  userMessage: string;
  canFallbackToRecorder: boolean;
}

/**
 * Classifies browser getUserMedia, MediaRecorder, or SpeechRecognition errors
 * into truthful, user-facing diagnostics without falsely blaming microphone permissions
 * when hardware is missing, busy, or unsupported.
 */
export function classifyVoiceCaptureError(err: unknown): VoiceCaptureDiagnosis {
  const rawName =
    err && typeof err === 'object' && 'name' in err && typeof (err as { name?: unknown }).name === 'string'
      ? (err as { name: string }).name
      : '';
  const rawCode =
    err && typeof err === 'object' && 'error' in err && typeof (err as { error?: unknown }).error === 'string'
      ? (err as { error: string }).error
      : '';
  const rawMsg =
    err instanceof Error
      ? err.message
      : typeof err === 'string'
        ? err
        : rawCode || rawName || 'Unknown audio error';

  const token = `${rawName} ${rawCode} ${rawMsg}`.toLowerCase();

  if (
    rawName === 'NotAllowedError' ||
    rawName === 'PermissionDeniedError' ||
    rawName === 'SecurityError' ||
    rawCode === 'not-allowed' ||
    rawCode === 'service-not-allowed' ||
    token.includes('permission denied') ||
    token.includes('not-allowed')
  ) {
    return {
      category: 'permission_denied',
      userMessage: 'Microphone permission denied — allow mic access in browser settings.',
      canFallbackToRecorder: false,
    };
  }

  if (
    rawName === 'NotFoundError' ||
    rawName === 'DevicesNotFoundError' ||
    rawName === 'OverconstrainedError' ||
    token.includes('notfounderror') ||
    token.includes('requested device not found') ||
    token.includes('no audio input')
  ) {
    return {
      category: 'device_not_found',
      userMessage: 'No microphone device found — connect an audio input device and try again.',
      canFallbackToRecorder: false,
    };
  }

  if (
    rawName === 'NotReadableError' ||
    rawName === 'TrackStartError' ||
    rawName === 'AbortError' ||
    rawCode === 'audio-capture' ||
    token.includes('notreadableerror') ||
    token.includes('hardware') ||
    token.includes('could not start audio source')
  ) {
    return {
      category: 'device_busy',
      userMessage: 'Microphone hardware is unavailable or in use by another application.',
      canFallbackToRecorder: rawCode === 'audio-capture',
    };
  }

  if (
    rawName === 'NotSupportedError' ||
    token.includes('not supported') ||
    token.includes('mediarecorder')
  ) {
    return {
      category: 'unsupported_browser',
      userMessage: 'Audio recording is not supported in this browser environment.',
      canFallbackToRecorder: false,
    };
  }

  if (rawCode === 'no-speech' || token.includes('no-speech')) {
    return {
      category: 'no_speech',
      userMessage: 'No speech detected yet — try speaking closer or use Record & Transcribe.',
      canFallbackToRecorder: true,
    };
  }

  if (rawCode === 'network' || token.includes('network')) {
    return {
      category: 'network_error',
      userMessage: 'Browser speech service unavailable — switching to Record & Transcribe backup.',
      canFallbackToRecorder: true,
    };
  }

  if (rawCode === 'aborted') {
    return {
      category: 'aborted',
      userMessage: 'Voice capture stopped.',
      canFallbackToRecorder: false,
    };
  }

  return {
    category: 'unknown',
    userMessage: 'Unable to access microphone — check your audio device and browser permissions.',
    canFallbackToRecorder: false,
  };
}

export function pickSupportedAudioRecorderMimeType(
  isTypeSupported?: (mime: string) => boolean,
): string | undefined {
  const checker =
    isTypeSupported ||
    (typeof MediaRecorder !== 'undefined' && typeof MediaRecorder.isTypeSupported === 'function'
      ? (m: string) => MediaRecorder.isTypeSupported(m)
      : undefined);
  if (!checker) return undefined;
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
    'audio/ogg',
  ];
  for (const candidate of candidates) {
    try {
      if (checker(candidate)) return candidate;
    } catch {
      // Ignore browser mime check quirks
    }
  }
  return undefined;
}

export type HumanVoiceName = 'Zephyr' | 'Kore' | 'Puck' | 'Charon' | 'Fenrir';
export type VoiceStylePreset = 'conversational' | 'warm-calm' | 'expressive' | 'studio';
export type VoiceEngineMode = 'neural' | 'browser';

export interface VoiceStudioPrefs {
  engine: VoiceEngineMode;
  primaryVoice: HumanVoiceName;
  stylePreset: VoiceStylePreset;
}

export interface HumanVoiceOption {
  id: HumanVoiceName;
  label: string;
  tone: string;
  description: string;
}

export const HUMAN_VOICE_OPTIONS: HumanVoiceOption[] = [
  {
    id: 'Zephyr',
    label: 'Zephyr',
    tone: 'Warm & Natural',
    description: 'Relaxed, friendly everyday human conversation',
  },
  {
    id: 'Kore',
    label: 'Kore',
    tone: 'Clear & Expressive',
    description: 'Crisp, articulate voice with natural warmth',
  },
  {
    id: 'Puck',
    label: 'Puck',
    tone: 'Bright & Lively',
    description: 'Upbeat, energetic conversational presence',
  },
  {
    id: 'Charon',
    label: 'Charon',
    tone: 'Calm & Thoughtful',
    description: 'Measured, grounded human analytical tone',
  },
  {
    id: 'Fenrir',
    label: 'Fenrir',
    tone: 'Deep & Resonant',
    description: 'Warm, composed, studio-grade narrator voice',
  },
];

export interface VoiceStyleOption {
  id: VoiceStylePreset;
  label: string;
  hint: string;
}

export const VOICE_STYLE_OPTIONS: VoiceStyleOption[] = [
  { id: 'conversational', label: 'Natural Chat', hint: 'Warm & relaxed like a real person' },
  { id: 'warm-calm', label: 'Warm & Calm', hint: 'Unhurried, gentle mentor cadence' },
  { id: 'expressive', label: 'Expressive', hint: 'Lively inflection & natural energy' },
  { id: 'studio', label: 'Studio Host', hint: 'Clear, polished podcast delivery' },
];

const VOICE_STUDIO_PREFS_KEY = 'ultron_voice_studio_prefs_v1';

export const DEFAULT_VOICE_STUDIO_PREFS: VoiceStudioPrefs = {
  engine: 'neural',
  primaryVoice: 'Zephyr',
  stylePreset: 'conversational',
};

const VALID_HUMAN_VOICES = new Set<HumanVoiceName>(['Zephyr', 'Kore', 'Puck', 'Charon', 'Fenrir']);
const VALID_VOICE_STYLES = new Set<VoiceStylePreset>([
  'conversational',
  'warm-calm',
  'expressive',
  'studio',
]);

export function getVoiceStudioPrefs(): VoiceStudioPrefs {
  if (typeof window === 'undefined') return DEFAULT_VOICE_STUDIO_PREFS;
  try {
    const raw = window.localStorage.getItem(VOICE_STUDIO_PREFS_KEY);
    if (!raw) return DEFAULT_VOICE_STUDIO_PREFS;
    const parsed = JSON.parse(raw) as Partial<VoiceStudioPrefs>;
    const engine: VoiceEngineMode = parsed.engine === 'browser' ? 'browser' : 'neural';
    const primaryVoice: HumanVoiceName =
      parsed.primaryVoice && VALID_HUMAN_VOICES.has(parsed.primaryVoice)
        ? parsed.primaryVoice
        : DEFAULT_VOICE_STUDIO_PREFS.primaryVoice;
    const stylePreset: VoiceStylePreset =
      parsed.stylePreset && VALID_VOICE_STYLES.has(parsed.stylePreset)
        ? parsed.stylePreset
        : DEFAULT_VOICE_STUDIO_PREFS.stylePreset;
    return { engine, primaryVoice, stylePreset };
  } catch {
    return DEFAULT_VOICE_STUDIO_PREFS;
  }
}

export function saveVoiceStudioPrefs(prefs: Partial<VoiceStudioPrefs>): VoiceStudioPrefs {
  const current = getVoiceStudioPrefs();
  const next: VoiceStudioPrefs = {
    engine: prefs.engine === 'browser' ? 'browser' : prefs.engine === 'neural' ? 'neural' : current.engine,
    primaryVoice:
      prefs.primaryVoice && VALID_HUMAN_VOICES.has(prefs.primaryVoice)
        ? prefs.primaryVoice
        : current.primaryVoice,
    stylePreset:
      prefs.stylePreset && VALID_VOICE_STYLES.has(prefs.stylePreset)
        ? prefs.stylePreset
        : current.stylePreset,
  };
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(VOICE_STUDIO_PREFS_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage quota errors
    }
  }
  return next;
}

export interface VoiceTuning {
  playbackSpeed?: number;
  rateOffset?: number;
  pitchOffset?: number;
  voiceName?: HumanVoiceName;
  stylePreset?: VoiceStylePreset;
  engine?: VoiceEngineMode;
}

export function clampPlaybackSpeed(speed: number): number {
  if (!Number.isFinite(speed)) return DEFAULT_PLAYBACK_SPEED;
  return Math.max(
    MIN_PLAYBACK_SPEED,
    Math.min(MAX_PLAYBACK_SPEED, Number(speed.toFixed(2))),
  );
}

export function rateOffsetToPlaybackSpeed(rateOffset: number): number {
  if (!Number.isFinite(rateOffset)) return DEFAULT_PLAYBACK_SPEED;
  return clampPlaybackSpeed(DEFAULT_PLAYBACK_SPEED + rateOffset);
}

export function playbackSpeedToRateOffset(playbackSpeed: number): number {
  const clamped = clampPlaybackSpeed(playbackSpeed);
  return Number((clamped - DEFAULT_PLAYBACK_SPEED).toFixed(2));
}

export function computeEffectiveVoiceRate(
  profileRate: number,
  tuning: VoiceTuning = {},
): number {
  const baseRate = Number.isFinite(profileRate) ? profileRate : 1.0;
  if (typeof tuning.playbackSpeed === 'number' && Number.isFinite(tuning.playbackSpeed)) {
    const speed = clampPlaybackSpeed(tuning.playbackSpeed);
    return Math.max(0.5, Math.min(2.0, Number((baseRate * speed).toFixed(2))));
  }
  const offset =
    typeof tuning.rateOffset === 'number' && Number.isFinite(tuning.rateOffset)
      ? tuning.rateOffset
      : 0;
  return Math.max(0.6, Math.min(1.6, Number((baseRate + offset).toFixed(2))));
}

interface VoiceProfile {
  label: string;
  neuralVoice: HumanVoiceName;
  neuralRoleHint: string;
  pitch: number;
  rate: number;
  preferredKeywords: string[];
}

export const VOICE_PROFILES: Record<CouncilMemberId, VoiceProfile> = {
  fast: {
    label: 'Ultron Human Voice',
    neuralVoice: 'Zephyr',
    neuralRoleHint: 'Warm & Natural',
    pitch: 1.0,
    rate: 1.0,
    preferredKeywords: [
      'Aria Online (Natural)',
      'Jenny Online (Natural)',
      'Guy Online (Natural)',
      'Natural',
      'Enhanced',
      'Premium',
      'Google US English',
      'Samantha',
      'Aria',
      'Jenny',
      'Google UK English Female',
      'English',
    ],
  },
  logic: {
    label: 'Logic Checker',
    neuralVoice: 'Charon',
    neuralRoleHint: 'Calm & Thoughtful',
    pitch: 1.0,
    rate: 1.0,
    preferredKeywords: [
      'Ryan Online (Natural)',
      'Guy Online (Natural)',
      'Natural',
      'Enhanced',
      'Daniel',
      'Google UK English Male',
      'Guy',
      'Alex',
      'English',
    ],
  },
  challenger: {
    label: 'Critical Challenger',
    neuralVoice: 'Puck',
    neuralRoleHint: 'Bright & Lively',
    pitch: 1.06,
    rate: 1.03,
    preferredKeywords: [
      'Sonia Online (Natural)',
      'Libby Online (Natural)',
      'Natural',
      'Enhanced',
      'Victoria',
      'Karen',
      'Google UK English Female',
      'Zira',
      'English',
    ],
  },
  verifier: {
    label: 'Fact & Code Verifier',
    neuralVoice: 'Kore',
    neuralRoleHint: 'Clear & Expressive',
    pitch: 0.96,
    rate: 1.0,
    preferredKeywords: [
      'Ava Online (Natural)',
      'Emma Online (Natural)',
      'Natural',
      'Enhanced',
      'Moira',
      'Rishi',
      'Google US English',
      'David',
      'English',
    ],
  },
  judge: {
    label: 'Final Judge (Ultron)',
    neuralVoice: 'Fenrir',
    neuralRoleHint: 'Deep & Resonant',
    pitch: 0.92,
    rate: 0.98,
    preferredKeywords: [
      'Andrew Online (Natural)',
      'Brian Online (Natural)',
      'Natural',
      'Enhanced',
      'Aaron',
      'Arthur',
      'Google UK English Male',
      'Daniel',
      'David',
    ],
  },
};

export function resolveNeuralVoiceForSpeaker(
  speakerId: CouncilMemberId,
  tuning?: VoiceTuning,
): HumanVoiceName {
  if (tuning?.voiceName && VALID_HUMAN_VOICES.has(tuning.voiceName)) {
    return tuning.voiceName;
  }
  const prefs = getVoiceStudioPrefs();
  if (speakerId === 'fast') {
    return prefs.primaryVoice;
  }
  return VOICE_PROFILES[speakerId]?.neuralVoice || prefs.primaryVoice;
}

// Cached browser voice list populated early via getVoices() + voiceschanged
let cachedVoices: SpeechSynthesisVoice[] = [];
let voicesListenerBound = false;

export function preloadVoices(): SpeechSynthesisVoice[] {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
    return [];
  }

  const refresh = () => {
    try {
      const list = window.speechSynthesis.getVoices();
      if (list && list.length > 0) {
        cachedVoices = list;
      }
    } catch {
      // Ignore browser voice API quirks
    }
  };

  refresh();

  if (!voicesListenerBound) {
    voicesListenerBound = true;
    try {
      if (typeof window.speechSynthesis.addEventListener === 'function') {
        window.speechSynthesis.addEventListener('voiceschanged', refresh);
      } else {
        window.speechSynthesis.onvoiceschanged = refresh;
      }
    } catch {
      // Ignore if event listener binding isn't supported
    }
  }

  return cachedVoices;
}

if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
  preloadVoices();
}

let unicodeWordCharRegex: RegExp | null = null;
try {
  unicodeWordCharRegex = new RegExp('[\\p{L}\\p{N}]', 'u');
} catch {
  unicodeWordCharRegex = null;
}

/**
 * Cleans speech-recognition transcripts by stripping zero-width characters,
 * stray leading/trailing apostrophes or punctuation artifacts, and returning
 * an empty string whenever no real words/digits were captured.
 */
export function sanitizeSpokenTranscript(raw: string): string {
  if (!raw) return '';

  const normalized = raw
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!normalized) return '';

  const hasRealWord = unicodeWordCharRegex
    ? unicodeWordCharRegex.test(normalized)
    : /[a-zA-Z0-9]/.test(normalized);

  if (!hasRealWord) {
    return '';
  }

  const trimmed = normalized
    .replace(/^[\s'"‘’“”`´.,;:~\-_]+/, '')
    .replace(/(?:^|\s)['"‘’“”`´]+(?=\s|$)/g, ' ')
    .replace(/['"‘’“”`´`]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();

  const stillHasRealWord = unicodeWordCharRegex
    ? unicodeWordCharRegex.test(trimmed)
    : /[a-zA-Z0-9]/.test(trimmed);

  return stillHasRealWord ? trimmed : '';
}

/**
 * Converts Markdown/technical replies into smooth, natural spoken English prose
 * so human neural and browser TTS speak fluidly without emojis, raw tags, URLs, or formatting symbols.
 */
export function cleanTextForSpeech(raw: string): string {
  return sanitizeSpeechText(raw);
}

export const stripMarkdownForSpeech = cleanTextForSpeech;

/**
 * Splits text into sentence chunks sized for either low-latency browser TTS
 * or flowing multi-sentence neural human speech.
 */
function splitIntoSpeechChunks(text: string, mode: 'browser' | 'neural' = 'browser'): string[] {
  if (!text) return [];

  const firstMax = mode === 'neural' ? 210 : 185;
  const chunkMax = mode === 'neural' ? 520 : 210;
  const hardSentenceMax = mode === 'neural' ? 560 : 220;

  const rawSentences = text
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  if (rawSentences.length === 0) return [text];

  const chunks: string[] = [];
  let buffer = '';

  for (let i = 0; i < rawSentences.length; i++) {
    const sentence = rawSentences[i];

    // Keep the very first chunk concise so speech begins fast
    if (chunks.length === 0 && !buffer && sentence.length <= firstMax) {
      chunks.push(sentence);
      continue;
    }

    // Break overly long sentences cleanly on commas/clauses
    if (sentence.length > hardSentenceMax) {
      if (buffer) {
        chunks.push(buffer);
        buffer = '';
      }
      const clauses = sentence.split(/(?<=[,;:])\s+/);
      let clauseBuf = '';
      for (const clause of clauses) {
        if ((clauseBuf + ' ' + clause).trim().length <= chunkMax - 20) {
          clauseBuf = (clauseBuf + ' ' + clause).trim();
        } else {
          if (clauseBuf) chunks.push(clauseBuf);
          clauseBuf = clause;
        }
      }
      if (clauseBuf) chunks.push(clauseBuf);
      continue;
    }

    if (!buffer) {
      buffer = sentence;
    } else if ((buffer + ' ' + sentence).length <= chunkMax) {
      buffer = `${buffer} ${sentence}`;
    } else {
      chunks.push(buffer);
      buffer = sentence;
    }
  }

  if (buffer) {
    chunks.push(buffer);
  }

  return chunks;
}

function pickDistinctVoice(
  voices: SpeechSynthesisVoice[],
  speakerId: CouncilMemberId,
): SpeechSynthesisVoice | null {
  const available = voices.length > 0 ? voices : preloadVoices();
  if (!available.length) return null;

  const englishVoices = available.filter((v) => v.lang.toLowerCase().startsWith('en'));
  const pool = englishVoices.length > 0 ? englishVoices : available;
  const profile = VOICE_PROFILES[speakerId];

  for (const kw of profile.preferredKeywords) {
    const found = pool.find((v) => v.name.toLowerCase().includes(kw.toLowerCase()));
    if (found) return found;
  }

  const indexMap: Record<CouncilMemberId, number> = {
    fast: 0,
    logic: 1,
    challenger: 2,
    verifier: 3,
    judge: 4,
  };
  return pool[indexMap[speakerId] % pool.length] || pool[0];
}

// --- Neural TTS Audio Playback State, LRU Cache & Cancellation ---
let activeQueueToken = 0;
let activeAudioEl: HTMLAudioElement | null = null;
let activeAudioObjectUrl: string | null = null;
const activeAbortControllers = new Set<AbortController>();

const MAX_AUDIO_CACHE_ENTRIES = 24;
const neuralAudioCache = new Map<string, Blob>();

export function clearVoiceAudioCache(): void {
  neuralAudioCache.clear();
}

function getCachedAudio(key: string): Blob | undefined {
  const hit = neuralAudioCache.get(key);
  if (hit) {
    // Refresh LRU order
    neuralAudioCache.delete(key);
    neuralAudioCache.set(key, hit);
  }
  return hit;
}

function setCachedAudio(key: string, blob: Blob): void {
  if (neuralAudioCache.has(key)) {
    neuralAudioCache.delete(key);
  } else if (neuralAudioCache.size >= MAX_AUDIO_CACHE_ENTRIES) {
    const oldestKey = neuralAudioCache.keys().next().value;
    if (oldestKey) neuralAudioCache.delete(oldestKey);
  }
  neuralAudioCache.set(key, blob);
}

function getOrCreateTtsSessionHeader(): string {
  if (typeof window === 'undefined') return 'server';
  try {
    const key = 'ultron_guest_session_v1';
    let id = window.localStorage.getItem(key);
    if (!id || !/^[a-zA-Z0-9_-]{6,80}$/.test(id)) {
      id = `sess_${Math.random().toString(36).slice(2, 12)}_${Date.now().toString(36)}`;
      window.localStorage.setItem(key, id);
    }
    return id;
  } catch {
    return 'guest_voice';
  }
}

function releaseActiveAudio(): void {
  if (activeAudioEl) {
    try {
      activeAudioEl.onended = null;
      activeAudioEl.onerror = null;
      activeAudioEl.pause();
      activeAudioEl.removeAttribute('src');
      activeAudioEl.load();
    } catch {
      // Ignore cleanup quirks
    }
    activeAudioEl = null;
  }
  if (activeAudioObjectUrl) {
    try {
      URL.revokeObjectURL(activeAudioObjectUrl);
    } catch {
      // Ignore revoke errors
    }
    activeAudioObjectUrl = null;
  }
}

export type SpeechPlaybackState = 'idle' | 'speaking' | 'paused';

export interface VoiceDiagnosticEvent {
  kind: 'tts_timeout' | 'tts_http_error' | 'tts_fallback_to_browser' | 'tts_unavailable' | 'playback_error';
  message: string;
  timestamp: number;
}

const CLIENT_TTS_FETCH_TIMEOUT_MS = 18_000;
const CLIENT_AUDIO_PLAYBACK_MAX_MS = 90_000;
const CLIENT_BROWSER_UTTERANCE_MAX_MS = 45_000;

let currentPlaybackState: SpeechPlaybackState = 'idle';
let lastVoiceDiagnostic: VoiceDiagnosticEvent | null = null;
let pauseResumeResolvers: Array<() => void> = [];
const speechStateListeners = new Set<(state: SpeechPlaybackState) => void>();
const voiceDiagnosticListeners = new Set<(diag: VoiceDiagnosticEvent | null) => void>();

function setSpeechPlaybackState(next: SpeechPlaybackState): void {
  if (currentPlaybackState === next) return;
  currentPlaybackState = next;
  for (const listener of speechStateListeners) {
    try {
      listener(next);
    } catch {
      // Ignore subscriber errors
    }
  }
}

function recordVoiceDiagnostic(
  kind: VoiceDiagnosticEvent['kind'],
  message: string,
): VoiceDiagnosticEvent {
  const ev: VoiceDiagnosticEvent = {
    kind,
    message,
    timestamp: Date.now(),
  };
  lastVoiceDiagnostic = ev;
  for (const listener of voiceDiagnosticListeners) {
    try {
      listener(ev);
    } catch {
      // Ignore subscriber errors
    }
  }
  return ev;
}

export function getLastVoiceDiagnostic(): VoiceDiagnosticEvent | null {
  return lastVoiceDiagnostic;
}

export function clearVoiceDiagnostic(): void {
  lastVoiceDiagnostic = null;
  for (const listener of voiceDiagnosticListeners) {
    try {
      listener(null);
    } catch {
      // Ignore subscriber errors
    }
  }
}

export function subscribeVoiceDiagnostic(
  listener: (diag: VoiceDiagnosticEvent | null) => void,
): () => void {
  voiceDiagnosticListeners.add(listener);
  return () => {
    voiceDiagnosticListeners.delete(listener);
  };
}

export function isBrowserSpeechSynthesisAvailable(): boolean {
  return (
    typeof window !== 'undefined' &&
    'speechSynthesis' in window &&
    Boolean(window.speechSynthesis) &&
    typeof window.speechSynthesis.speak === 'function' &&
    typeof SpeechSynthesisUtterance !== 'undefined'
  );
}

function flushPauseResolvers(): void {
  if (pauseResumeResolvers.length === 0) return;
  const resolvers = pauseResumeResolvers;
  pauseResumeResolvers = [];
  for (const resolve of resolvers) {
    try {
      resolve();
    } catch {
      // Ignore resolver errors
    }
  }
}

export function getSpeechPlaybackState(): SpeechPlaybackState {
  return currentPlaybackState;
}

export function isSpeechPaused(): boolean {
  return currentPlaybackState === 'paused';
}

export function subscribeSpeechState(
  listener: (state: SpeechPlaybackState) => void,
): () => void {
  speechStateListeners.add(listener);
  return () => {
    speechStateListeners.delete(listener);
  };
}

export function pauseSpeech(): void {
  if (currentPlaybackState !== 'speaking') return;
  setSpeechPlaybackState('paused');

  if (activeAudioEl && !activeAudioEl.paused) {
    try {
      activeAudioEl.pause();
    } catch {
      // Ignore audio pause errors
    }
  }

  if (isBrowserSpeechSynthesisAvailable()) {
    try {
      if (window.speechSynthesis.speaking && !window.speechSynthesis.paused) {
        window.speechSynthesis.pause();
      }
    } catch {
      // Ignore speechSynthesis pause quirks
    }
  }
}

export function resumeSpeech(): void {
  if (currentPlaybackState !== 'paused') return;
  setSpeechPlaybackState('speaking');
  flushPauseResolvers();

  if (activeAudioEl && activeAudioEl.paused) {
    try {
      void activeAudioEl.play().catch(() => {});
    } catch {
      // Ignore audio resume errors
    }
  }

  if (isBrowserSpeechSynthesisAvailable()) {
    try {
      if (window.speechSynthesis.paused) {
        window.speechSynthesis.resume();
      }
    } catch {
      // Ignore speechSynthesis resume quirks
    }
  }
}

export function togglePauseSpeech(): SpeechPlaybackState {
  if (currentPlaybackState === 'speaking') {
    pauseSpeech();
  } else if (currentPlaybackState === 'paused') {
    resumeSpeech();
  }
  return currentPlaybackState;
}

async function waitWhilePaused(token: number): Promise<void> {
  while (currentPlaybackState === 'paused' && token === activeQueueToken) {
    await new Promise<void>((resolve) => {
      pauseResumeResolvers.push(resolve);
    });
  }
}

let activeSequenceCancelCallback: (() => void) | null = null;

export function stopAllSpeech(): void {
  const prevSession = activeStreamingSession;
  const prevSequenceCancel = activeSequenceCancelCallback;
  activeQueueToken++;
  activeStreamingSession = null;
  activeSequenceCancelCallback = null;
  flushPauseResolvers();
  setSpeechPlaybackState('idle');

  for (const ctrl of activeAbortControllers) {
    try {
      ctrl.abort();
    } catch {
      // Ignore abort errors
    }
  }
  activeAbortControllers.clear();

  releaseActiveAudio();

  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try {
      window.speechSynthesis.cancel();
    } catch {
      // Ignore cancel errors in restricted iframes
    }
  }

  if (prevSession) {
    try {
      prevSession.onSpeakerChange?.(null, null);
    } catch {
      // Ignore callback errors
    }
  }

  if (prevSequenceCancel) {
    try {
      prevSequenceCancel();
    } catch {
      // Ignore callback errors
    }
  }
}

interface SpeechQueueItem {
  speakerId: CouncilMemberId;
  turnId?: string;
  text: string;
}

function buildUtterance(
  text: string,
  speakerId: CouncilMemberId,
  tuning: VoiceTuning,
  voices: SpeechSynthesisVoice[],
): SpeechSynthesisUtterance {
  const profile = VOICE_PROFILES[speakerId];
  const utterance = new SpeechSynthesisUtterance(text);
  const chosen = pickDistinctVoice(voices, speakerId);
  if (chosen) {
    utterance.voice = chosen;
    utterance.lang = chosen.lang;
  } else {
    utterance.lang = 'en-US';
  }
  const pitchOffset =
    typeof tuning.pitchOffset === 'number' && Number.isFinite(tuning.pitchOffset)
      ? tuning.pitchOffset
      : 0;
  utterance.pitch = Math.max(0.5, Math.min(1.6, profile.pitch + pitchOffset));
  utterance.rate = computeEffectiveVoiceRate(profile.rate, tuning);
  return utterance;
}

async function fetchNeuralAudioBlob(
  item: SpeechQueueItem,
  tuning: VoiceTuning,
  token: number,
  timeoutMs = CLIENT_TTS_FETCH_TIMEOUT_MS,
): Promise<Blob> {
  const prefs = getVoiceStudioPrefs();
  const voiceName = resolveNeuralVoiceForSpeaker(item.speakerId, tuning);
  const stylePreset =
    tuning.stylePreset && VALID_VOICE_STYLES.has(tuning.stylePreset)
      ? tuning.stylePreset
      : prefs.stylePreset;
  const pitchOffset =
    typeof tuning.pitchOffset === 'number' && Number.isFinite(tuning.pitchOffset)
      ? Number(tuning.pitchOffset.toFixed(2))
      : 0;

  const cacheKey = `${voiceName}|${stylePreset}|${item.speakerId}|${pitchOffset}|${item.text}`;
  const cached = getCachedAudio(cacheKey);
  if (cached) return cached;

  const controller = new AbortController();
  activeAbortControllers.add(controller);
  let didTimeout = false;
  const timeoutTimer = setTimeout(() => {
    didTimeout = true;
    try {
      controller.abort();
    } catch {
      // Ignore abort error
    }
  }, timeoutMs);
  (timeoutTimer as unknown as { unref?: () => void })?.unref?.();

  try {
    const authHeaders = voiceAuthHeadersProvider
      ? await voiceAuthHeadersProvider().catch(() => ({} as Record<string, string>))
      : {};

    if (token !== activeQueueToken) {
      throw new DOMException('Speech canceled', 'AbortError');
    }

    const res = await fetch('/api/tts', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-ultron-session': getOrCreateTtsSessionHeader(),
        ...authHeaders,
      },
      signal: controller.signal,
      body: JSON.stringify({
        text: item.text,
        speakerId: item.speakerId,
        voiceName,
        stylePreset,
        pitchOffset,
      }),
    });

    if (token !== activeQueueToken) {
      throw new DOMException('Speech canceled', 'AbortError');
    }

    if (!res.ok) {
      recordVoiceDiagnostic('tts_http_error', `Neural TTS returned HTTP ${res.status}.`);
      throw new Error(`TTS HTTP ${res.status}`);
    }

    const blob = await res.blob();
    if (!blob || blob.size <= 44) {
      recordVoiceDiagnostic('tts_http_error', 'Neural TTS returned an empty or truncated audio clip.');
      throw new Error('Empty audio payload');
    }

    const wavBlob = blob.type.includes('audio') ? blob : new Blob([blob], { type: 'audio/wav' });
    setCachedAudio(cacheKey, wavBlob);
    return wavBlob;
  } catch (err) {
    if (didTimeout && token === activeQueueToken) {
      recordVoiceDiagnostic('tts_timeout', `Neural TTS request timed out after ${timeoutMs}ms.`);
      throw new Error(`TTS request timed out after ${timeoutMs}ms`);
    }
    throw err;
  } finally {
    clearTimeout(timeoutTimer);
    activeAbortControllers.delete(controller);
  }
}

function playAudioBlob(
  blob: Blob,
  playbackRate: number,
  token: number,
  onStart?: () => void,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (token !== activeQueueToken) {
      resolve();
      return;
    }

    releaseActiveAudio();
    if (typeof Audio === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
      reject(new Error('HTMLAudioElement playback is unavailable in this environment.'));
      return;
    }

    const url = URL.createObjectURL(blob);
    const audio = new Audio(url) as HTMLAudioElement & {
      preservesPitch?: boolean;
      mozPreservesPitch?: boolean;
      webkitPreservesPitch?: boolean;
    };

    // Preserve natural human vocal pitch when adjusting playback speed (0.6x–1.4x)
    audio.preservesPitch = true;
    audio.mozPreservesPitch = true;
    audio.webkitPreservesPitch = true;
    audio.playbackRate = Math.max(0.5, Math.min(2.0, playbackRate));

    activeAudioEl = audio;
    activeAudioObjectUrl = url;

    let settled = false;
    const watchdog = setTimeout(() => {
      if (settled) return;
      settled = true;
      if (activeAudioEl === audio) {
        releaseActiveAudio();
      }
      recordVoiceDiagnostic('playback_error', 'Audio playback stalled and timed out.');
      reject(new Error('Audio element playback timed out'));
    }, CLIENT_AUDIO_PLAYBACK_MAX_MS);
    (watchdog as unknown as { unref?: () => void })?.unref?.();

    const finish = (err?: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(watchdog);
      if (activeAudioEl === audio) {
        releaseActiveAudio();
      }
      if (err) {
        reject(err instanceof Error ? err : new Error(String(err)));
      } else {
        resolve();
      }
    };

    audio.onended = () => {
      finish();
    };

    audio.onerror = () => {
      recordVoiceDiagnostic('playback_error', 'Audio element encountered a media decoding error.');
      finish(new Error('Audio element playback error'));
    };

    try {
      const playPromise = audio.play();
      if (playPromise && typeof playPromise.then === 'function') {
        playPromise
          .then(() => {
            if (token !== activeQueueToken) {
              finish();
              return;
            }
            if (currentPlaybackState === 'paused') {
              audio.pause();
            }
            onStart?.();
          })
          .catch((err) => {
            recordVoiceDiagnostic('playback_error', 'Browser blocked or failed audio element playback.');
            finish(err);
          });
      } else {
        if (token === activeQueueToken) {
          onStart?.();
        }
      }
    } catch (err) {
      finish(err);
    }
  });
}

function playSingleBrowserChunk(
  item: SpeechQueueItem,
  tuning: VoiceTuning,
  token: number,
  onStart?: (item: SpeechQueueItem) => void,
): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    if (token !== activeQueueToken) {
      resolve(false);
      return;
    }
    if (!isBrowserSpeechSynthesisAvailable()) {
      recordVoiceDiagnostic('tts_unavailable', 'Browser speechSynthesis is unavailable in this environment.');
      resolve(false);
      return;
    }

    const voices = preloadVoices();
    const subChunks = splitIntoSpeechChunks(item.text, 'browser');
    if (subChunks.length === 0) {
      resolve(false);
      return;
    }

    let subIdx = 0;
    let anySpoken = false;
    const speakNextSub = () => {
      if (token !== activeQueueToken || subIdx >= subChunks.length) {
        resolve(anySpoken);
        return;
      }
      const utterance = buildUtterance(subChunks[subIdx], item.speakerId, tuning, voices);
      let subSettled = false;

      const subWatchdog = setTimeout(() => {
        if (subSettled) return;
        subSettled = true;
        try {
          window.speechSynthesis.cancel();
        } catch {
          // ignore
        }
        subIdx += 1;
        speakNextSub();
      }, CLIENT_BROWSER_UTTERANCE_MAX_MS);
      (subWatchdog as unknown as { unref?: () => void })?.unref?.();

      utterance.onstart = () => {
        anySpoken = true;
        if (token === activeQueueToken && subIdx === 0) {
          onStart?.(item);
        }
      };
      utterance.onend = () => {
        if (subSettled) return;
        subSettled = true;
        clearTimeout(subWatchdog);
        if (token !== activeQueueToken) {
          resolve(anySpoken);
          return;
        }
        subIdx += 1;
        speakNextSub();
      };
      utterance.onerror = () => {
        if (subSettled) return;
        subSettled = true;
        clearTimeout(subWatchdog);
        if (token !== activeQueueToken) {
          resolve(anySpoken);
          return;
        }
        subIdx += 1;
        speakNextSub();
      };
      try {
        window.speechSynthesis.speak(utterance);
        anySpoken = true;
        if (currentPlaybackState === 'paused' && !window.speechSynthesis.paused) {
          window.speechSynthesis.pause();
        }
      } catch {
        clearTimeout(subWatchdog);
        recordVoiceDiagnostic('tts_unavailable', 'Browser speechSynthesis threw while speaking.');
        resolve(anySpoken);
      }
    };

    speakNextSub();
  });
}

function playQueueWithBrowserFallback(
  queue: SpeechQueueItem[],
  startIndex: number,
  tuning: VoiceTuning,
  token: number,
  callbacks: {
    onItemStart?: (item: SpeechQueueItem) => void;
    onComplete?: () => void;
    onError?: (err: Error) => void;
  },
): void {
  if (!isBrowserSpeechSynthesisAvailable()) {
    const diag = recordVoiceDiagnostic(
      'tts_unavailable',
      'Voice playback is unavailable: neural TTS failed and browser speech synthesis is not supported.',
    );
    setSpeechPlaybackState('idle');
    callbacks.onError?.(new Error(diag.message));
    callbacks.onComplete?.();
    return;
  }

  const voices = preloadVoices();
  // Break larger neural chunks into browser-safe chunks so Chromium speechSynthesis never stalls
  const expanded: SpeechQueueItem[] = [];
  for (let i = startIndex; i < queue.length; i++) {
    const item = queue[i];
    const subChunks = splitIntoSpeechChunks(item.text, 'browser');
    for (const sub of subChunks) {
      expanded.push({ ...item, text: sub });
    }
  }

  if (expanded.length === 0) {
    setSpeechPlaybackState('idle');
    callbacks.onComplete?.();
    return;
  }

  if (currentPlaybackState === 'idle') {
    setSpeechPlaybackState('speaking');
  }

  let anyUtteranceSucceeded = false;

  const playNext = async (idx: number) => {
    if (token !== activeQueueToken) return;
    await waitWhilePaused(token);
    if (token !== activeQueueToken) return;

    if (idx >= expanded.length) {
      setSpeechPlaybackState('idle');
      if (!anyUtteranceSucceeded) {
        const diag = recordVoiceDiagnostic(
          'tts_unavailable',
          'Browser speech synthesis could not play the requested audio.',
        );
        callbacks.onError?.(new Error(diag.message));
      }
      callbacks.onComplete?.();
      return;
    }

    const item = expanded[idx];
    const utterance = buildUtterance(item.text, item.speakerId, tuning, voices);
    let settled = false;

    const utteranceWatchdog = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore
      }
      if (token === activeQueueToken) void playNext(idx + 1);
    }, CLIENT_BROWSER_UTTERANCE_MAX_MS);
    (utteranceWatchdog as unknown as { unref?: () => void })?.unref?.();

    utterance.onstart = () => {
      anyUtteranceSucceeded = true;
      if (token === activeQueueToken) {
        callbacks.onItemStart?.(item);
      }
    };
    utterance.onend = () => {
      if (settled) return;
      settled = true;
      clearTimeout(utteranceWatchdog);
      anyUtteranceSucceeded = true;
      if (token === activeQueueToken) void playNext(idx + 1);
    };
    utterance.onerror = () => {
      if (settled) return;
      settled = true;
      clearTimeout(utteranceWatchdog);
      if (token === activeQueueToken) void playNext(idx + 1);
    };

    try {
      window.speechSynthesis.speak(utterance);
      if (currentPlaybackState === 'paused' && !window.speechSynthesis.paused) {
        window.speechSynthesis.pause();
      }
    } catch {
      clearTimeout(utteranceWatchdog);
      void playNext(idx + 1);
    }
  };

  void playNext(0);
}

async function playQueueWithNeuralEngine(
  queue: SpeechQueueItem[],
  tuning: VoiceTuning,
  token: number,
  callbacks: {
    onItemStart?: (item: SpeechQueueItem) => void;
    onComplete?: () => void;
    onError?: (err: Error) => void;
  },
): Promise<void> {
  const effectiveSpeed = computeEffectiveVoiceRate(1.0, tuning);
  let prefetchedIndex = -1;
  let prefetchedPromise: Promise<Blob> | null = null;

  if (currentPlaybackState === 'idle') {
    setSpeechPlaybackState('speaking');
  }

  const requestChunk = (idx: number): Promise<Blob> => {
    if (idx === prefetchedIndex && prefetchedPromise) {
      const p = prefetchedPromise;
      prefetchedIndex = -1;
      prefetchedPromise = null;
      return p;
    }
    return fetchNeuralAudioBlob(queue[idx], tuning, token);
  };

  for (let i = 0; i < queue.length; i++) {
    if (token !== activeQueueToken) return;
    await waitWhilePaused(token);
    if (token !== activeQueueToken) return;

    try {
      const blob = await requestChunk(i);
      if (token !== activeQueueToken) return;
      await waitWhilePaused(token);
      if (token !== activeQueueToken) return;

      // Lookahead-prefetch the next chunk in parallel while this chunk plays
      if (i + 1 < queue.length) {
        prefetchedIndex = i + 1;
        prefetchedPromise = fetchNeuralAudioBlob(queue[i + 1], tuning, token);
        // Suppress unhandled rejection while preserving the real rejection when awaited on next iteration
        prefetchedPromise.catch(() => {});
      }

      await playAudioBlob(blob, effectiveSpeed, token, () => {
        callbacks.onItemStart?.(queue[i]);
      });
    } catch (err) {
      if (token !== activeQueueToken) return;
      if (err instanceof DOMException && err.name === 'AbortError') return;

      recordVoiceDiagnostic(
        'tts_fallback_to_browser',
        err instanceof Error
          ? `Neural TTS failed (${err.message}); falling back to browser speech synthesis.`
          : 'Neural TTS failed; falling back to browser speech synthesis.',
      );

      // Seamless automatic fallback to browser speechSynthesis from the current chunk onward
      playQueueWithBrowserFallback(queue, i, tuning, token, callbacks);
      return;
    }
  }

  if (token === activeQueueToken) {
    setSpeechPlaybackState('idle');
    callbacks.onComplete?.();
  }
}

// ============================================================================
// INCREMENTAL STREAMING VOICE ARCHITECTURE
// Buffers sentence/phrase segments as tokens arrive, begins speaking as soon as
// the first natural segment is ready, preserves strict sequential order (council
// debate steps ALWAYS play before final verdict segments), avoids speaking raw
// code fences or mentor directives, and supports pause/resume/stop.
// ============================================================================

const ABBREVIATION_TAIL_RE = /\b(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|vs|etc|e\.g|i\.e|Fig|No|St)\.$/i;

export function extractIncrementalSpeechSegments(
  cumulativeRawText: string,
  consumedIndex: number,
  isFirstSegment: boolean,
  isFinal: boolean,
): { segments: string[]; nextConsumedIndex: number } {
  const segments: string[] = [];
  let cursor = Math.max(0, Math.min(consumedIndex, cumulativeRawText.length));
  let firstSeg = isFirstSegment;

  const pushCleanedSlice = (rawSlice: string) => {
    const cleaned = cleanTextForSpeech(rawSlice);
    if (cleaned.length >= 2 && /[a-zA-Z0-9]/.test(cleaned)) {
      if (cleaned.length > 220) {
        const subChunks = splitIntoSpeechChunks(cleaned, 'browser');
        for (const chunk of subChunks) {
          if (chunk.trim().length >= 2) {
            segments.push(chunk.trim());
            firstSeg = false;
          }
        }
      } else {
        segments.push(cleaned.trim());
        firstSeg = false;
      }
    }
  };

  while (cursor < cumulativeRawText.length) {
    const remaining = cumulativeRawText.slice(cursor);

    // 1. Detect code fences (```) or mentor directive blocks (:::)
    const fenceMatch = /(?:^|\n)(```|:::)/.exec(remaining);
    if (fenceMatch) {
      const fenceOffset =
        fenceMatch.index + (fenceMatch[0].startsWith('\n') ? 1 : 0);

      // If there is prose before the fence, process that prose first
      if (fenceOffset > 0) {
        const beforeFence = remaining.slice(0, fenceOffset);
        const subResult = extractProseSegmentsFromSlice(beforeFence, firstSeg, true);
        for (const seg of subResult.segments) {
          segments.push(seg);
          firstSeg = false;
        }
        cursor += fenceOffset;
        continue;
      }

      // Cursor is right at the opening ``` or ::: fence
      const marker = fenceMatch[1];
      const firstNewline = remaining.indexOf('\n');
      if (firstNewline === -1) {
        if (isFinal) {
          cursor = cumulativeRawText.length;
        }
        break;
      }

      const afterOpenLine = remaining.slice(firstNewline + 1);
      const closeRe =
        marker === '```'
          ? /(?:^|\n)```(?:\s*(?:\n|$))/
          : /(?:^|\n):::(?:\s*(?:\n|$))/;
      const closeMatch = closeRe.exec(afterOpenLine);
      if (closeMatch) {
        const blockTotalLen =
          firstNewline + 1 + closeMatch.index + closeMatch[0].length;
        cursor += blockTotalLen;
        continue;
      } else {
        // Unclosed code or mentor block — hold back until closed (or skip on final)
        if (isFinal) {
          cursor = cumulativeRawText.length;
        }
        break;
      }
    }

    // 2. Normal prose slice with no fences
    const proseResult = extractProseSegmentsFromSlice(remaining, firstSeg, isFinal);
    for (const seg of proseResult.segments) {
      segments.push(seg);
      firstSeg = false;
    }
    cursor += proseResult.consumedLength;

    if (proseResult.consumedLength === 0) {
      break;
    }
  }

  // Fallback flush if isFinal and anything still remains
  if (isFinal && cursor < cumulativeRawText.length) {
    const tail = cumulativeRawText.slice(cursor);
    cursor = cumulativeRawText.length;
    pushCleanedSlice(tail);
  }

  return { segments, nextConsumedIndex: cursor };
}

function extractProseSegmentsFromSlice(
  prose: string,
  isFirstSegment: boolean,
  flushRemainder: boolean,
): { segments: string[]; consumedLength: number } {
  const segments: string[] = [];
  let offset = 0;
  let first = isFirstSegment;

  const emitCleanedSegment = (rawPiece: string) => {
    const cleaned = cleanTextForSpeech(rawPiece);
    if (cleaned.length >= 2 && /[a-zA-Z0-9]/.test(cleaned)) {
      if (cleaned.length > 220) {
        const subChunks = splitIntoSpeechChunks(cleaned, 'browser');
        for (const chunk of subChunks) {
          if (chunk.trim().length >= 2) {
            segments.push(chunk.trim());
            first = false;
          }
        }
      } else {
        segments.push(cleaned.trim());
        first = false;
      }
    }
  };

  while (offset < prose.length) {
    const windowText = prose.slice(offset);
    const minSentenceChars = first ? 20 : 32;
    const minClauseChars = first ? 76 : 110;
    const maxUnpunctuatedChars = 175;

    let splitLen = 0;

    // A. Look for sentence terminator (. ! ?) or paragraph/line break (\n)
    const sentenceRe = flushRemainder
      ? /(?:[.!?]+["')\]]*(?=\s+|$)|\n+)/g
      : /(?:[.!?]+["')\]]*(?=\s+)|\n+)/g;
    let match: RegExpExecArray | null;
    while ((match = sentenceRe.exec(windowText)) !== null) {
      const candidateEnd = match.index + match[0].length;
      const candidateRaw = windowText.slice(0, candidateEnd).trim();
      if (ABBREVIATION_TAIL_RE.test(candidateRaw)) {
        continue;
      }
      const candidateClean = cleanTextForSpeech(candidateRaw);
      if (
        candidateClean.length >= minSentenceChars ||
        (match[0].includes('\n') && candidateClean.length >= 12)
      ) {
        splitLen = candidateEnd;
        break;
      }
    }

    // B. If no sentence boundary yet, check clause boundary (, ; : —) for long unpunctuated openings
    if (splitLen === 0 && windowText.length >= minClauseChars) {
      const clauseRe = /[,;:\u2014]+(?=\s+)/g;
      while ((match = clauseRe.exec(windowText)) !== null) {
        const candidateEnd = match.index + match[0].length;
        const candidateClean = cleanTextForSpeech(windowText.slice(0, candidateEnd));
        if (candidateClean.length >= minClauseChars) {
          splitLen = candidateEnd;
          break;
        }
      }
    }

    // C. Safety split at whitespace if unpunctuated text exceeds maxUnpunctuatedChars
    if (splitLen === 0 && windowText.length >= maxUnpunctuatedChars) {
      const lastSpace = windowText.lastIndexOf(' ', maxUnpunctuatedChars);
      if (lastSpace >= 40) {
        splitLen = lastSpace + 1;
      }
    }

    if (splitLen > 0) {
      const rawPiece = windowText.slice(0, splitLen);
      offset += splitLen;
      emitCleanedSegment(rawPiece);
      continue;
    }

    // No natural boundary found yet
    if (flushRemainder) {
      const rawTail = windowText;
      offset += rawTail.length;
      emitCleanedSegment(rawTail);
    }
    break;
  }

  return { segments, consumedLength: offset };
}

interface ActiveStreamingSessionState {
  token: number;
  messageId: string;
  speakerId: CouncilMemberId;
  turnId: string;
  tuning: VoiceTuning;
  engine: VoiceEngineMode;
  consumedIndex: number;
  isFirstSegment: boolean;
  isFinalized: boolean;
  isPumping: boolean;
  councilQueue: SpeechQueueItem[];
  councilCursor: number;
  enqueuedCouncilStepKeys: Set<string>;
  verdictQueue: SpeechQueueItem[];
  verdictCursor: number;
  onSpeakerChange?: (speakerId: CouncilMemberId | null, turnId?: string | null) => void;
  onComplete?: () => void;
  onError?: (err: Error) => void;
}

let activeStreamingSession: ActiveStreamingSessionState | null = null;

function hasMoreStreamingItems(session: ActiveStreamingSessionState): boolean {
  return (
    session.councilCursor < session.councilQueue.length ||
    session.verdictCursor < session.verdictQueue.length
  );
}

function peekNextStreamingItem(
  session: ActiveStreamingSessionState,
  offset = 0,
): SpeechQueueItem | null {
  const remainingCouncil = session.councilQueue.length - session.councilCursor;
  if (offset < remainingCouncil) {
    return session.councilQueue[session.councilCursor + offset] || null;
  }
  const verdictIdx = session.verdictCursor + (offset - Math.max(0, remainingCouncil));
  if (verdictIdx < session.verdictQueue.length) {
    return session.verdictQueue[verdictIdx] || null;
  }
  return null;
}

function advanceStreamingCursor(session: ActiveStreamingSessionState): void {
  if (session.councilCursor < session.councilQueue.length) {
    session.councilCursor += 1;
  } else if (session.verdictCursor < session.verdictQueue.length) {
    session.verdictCursor += 1;
  }
}

export function getActiveStreamingQueueSnapshot(): {
  councilQueued: number;
  councilConsumed: number;
  verdictQueued: number;
  verdictConsumed: number;
  orderedTexts: string[];
} | null {
  if (!activeStreamingSession) return null;
  return {
    councilQueued: activeStreamingSession.councilQueue.length,
    councilConsumed: activeStreamingSession.councilCursor,
    verdictQueued: activeStreamingSession.verdictQueue.length,
    verdictConsumed: activeStreamingSession.verdictCursor,
    orderedTexts: [
      ...activeStreamingSession.councilQueue.map((i) => i.text),
      ...activeStreamingSession.verdictQueue.map((i) => i.text),
    ],
  };
}

async function pumpActiveStreamingSession(session: ActiveStreamingSessionState): Promise<void> {
  if (session.isPumping || session.token !== activeQueueToken) return;
  session.isPumping = true;

  if (currentPlaybackState === 'idle') {
    setSpeechPlaybackState('speaking');
  }

  const effectiveSpeed = computeEffectiveVoiceRate(1.0, session.tuning);

  try {
    while (hasMoreStreamingItems(session) && session.token === activeQueueToken) {
      await waitWhilePaused(session.token);
      if (session.token !== activeQueueToken) return;

      const item = peekNextStreamingItem(session, 0);
      if (!item) break;

      if (session.engine === 'neural') {
        try {
          const blob = await fetchNeuralAudioBlob(item, session.tuning, session.token);
          if (session.token !== activeQueueToken) return;
          await waitWhilePaused(session.token);
          if (session.token !== activeQueueToken) return;

          // Prefetch next queued segment while current segment plays
          const lookaheadItem = peekNextStreamingItem(session, 1);
          if (lookaheadItem) {
            void fetchNeuralAudioBlob(
              lookaheadItem,
              session.tuning,
              session.token,
            ).catch(() => {});
          }

          await playAudioBlob(blob, effectiveSpeed, session.token, () => {
            session.onSpeakerChange?.(item.speakerId, item.turnId || null);
          });
        } catch (err) {
          if (session.token !== activeQueueToken) return;
          if (err instanceof DOMException && err.name === 'AbortError') return;

          recordVoiceDiagnostic(
            'tts_fallback_to_browser',
            err instanceof Error
              ? `Neural TTS failed (${err.message}); falling back to browser speech synthesis.`
              : 'Neural TTS failed; falling back to browser speech synthesis.',
          );

          // Switch session to low-latency browser TTS fallback so text generation and remaining speech continue smoothly
          session.engine = 'browser';
          const ok = await playSingleBrowserChunk(
            item,
            session.tuning,
            session.token,
            (startedItem) => {
              session.onSpeakerChange?.(startedItem.speakerId, startedItem.turnId || null);
            },
          );
          if (!ok && session.token === activeQueueToken) {
            const diag = recordVoiceDiagnostic(
              'tts_unavailable',
              'Both neural TTS and browser speech synthesis are unavailable.',
            );
            session.onError?.(new Error(diag.message));
            // Abort remaining queue rather than silently pretending playback succeeded
            activeStreamingSession = null;
            setSpeechPlaybackState('idle');
            session.onSpeakerChange?.(null, null);
            session.onComplete?.();
            return;
          }
        }
      } else {
        const ok = await playSingleBrowserChunk(
          item,
          session.tuning,
          session.token,
          (startedItem) => {
            session.onSpeakerChange?.(startedItem.speakerId, startedItem.turnId || null);
          },
        );
        if (!ok && session.token === activeQueueToken && !isBrowserSpeechSynthesisAvailable()) {
          const diag = recordVoiceDiagnostic(
            'tts_unavailable',
            'Browser speech synthesis is unavailable in this environment.',
          );
          session.onError?.(new Error(diag.message));
          activeStreamingSession = null;
          setSpeechPlaybackState('idle');
          session.onSpeakerChange?.(null, null);
          session.onComplete?.();
          return;
        }
      }

      advanceStreamingCursor(session);
    }
  } finally {
    session.isPumping = false;
    // Check if new items arrived while finishing the loop iteration
    if (session.token === activeQueueToken && hasMoreStreamingItems(session)) {
      void pumpActiveStreamingSession(session);
    } else if (
      session.token === activeQueueToken &&
      session.isFinalized &&
      !hasMoreStreamingItems(session)
    ) {
      activeStreamingSession = null;
      setSpeechPlaybackState('idle');
      session.onSpeakerChange?.(null, null);
      session.onComplete?.();
    }
  }
}

export function startStreamingSpeechSession(params: {
  messageId: string;
  speakerId: CouncilMemberId;
  turnId?: string;
  tuning?: VoiceTuning;
  onSpeakerChange?: (speakerId: CouncilMemberId | null, turnId?: string | null) => void;
  onComplete?: () => void;
  onError?: (err: Error) => void;
}): void {
  stopAllSpeech();
  const token = activeQueueToken;
  const prefs = getVoiceStudioPrefs();
  const tuning: VoiceTuning = params.tuning || {
    playbackSpeed: DEFAULT_PLAYBACK_SPEED,
    rateOffset: 0,
    pitchOffset: 0,
  };
  const engine: VoiceEngineMode = tuning.engine || prefs.engine;

  activeStreamingSession = {
    token,
    messageId: params.messageId,
    speakerId: params.speakerId,
    turnId: params.turnId || (params.speakerId === 'judge' ? 'final-judge' : 'fast'),
    tuning,
    engine,
    consumedIndex: 0,
    isFirstSegment: true,
    isFinalized: false,
    isPumping: false,
    councilQueue: [],
    councilCursor: 0,
    enqueuedCouncilStepKeys: new Set<string>(),
    verdictQueue: [],
    verdictCursor: 0,
    onSpeakerChange: params.onSpeakerChange,
    onComplete: params.onComplete,
    onError: params.onError,
  };
}

export function enqueueStreamingCouncilStep(step: {
  speakerId: CouncilMemberId;
  role: string;
  round?: 1 | 2;
  replyTo?: string;
  turnId?: string;
  summary: string;
}): void {
  const session = activeStreamingSession;
  if (!session || session.token !== activeQueueToken || session.isFinalized) return;

  // Deduplicate council steps by turnId or round+speakerId so retries/resets never duplicate audio
  const stepKey = step.turnId || `r${step.round ?? 1}-${step.speakerId}-${step.role}`;
  if (session.enqueuedCouncilStepKeys.has(stepKey)) {
    return;
  }

  const roundIntro =
    step.round === 2 && step.replyTo
      ? `${step.role}, replying to ${step.replyTo.replace(/^@/, '')}:`
      : `${step.role}:`;
  const spoken = cleanTextForSpeech(step.summary).slice(0, 720);
  if (!spoken) return;

  session.enqueuedCouncilStepKeys.add(stepKey);
  const chunks = splitIntoSpeechChunks(`${roundIntro} ${spoken}`, 'browser');
  for (const chunk of chunks) {
    session.councilQueue.push({
      speakerId: step.speakerId,
      turnId: step.turnId,
      text: chunk,
    });
  }

  void pumpActiveStreamingSession(session);
}

export function feedStreamingSpeechText(cumulativeRawText: string, isFinal = false): void {
  const session = activeStreamingSession;
  if (!session || session.token !== activeQueueToken) return;

  // Handle upstream stream reset (when cumulativeRawText shrinks below consumedIndex)
  if (cumulativeRawText.length < session.consumedIndex) {
    session.consumedIndex = 0;
    session.isFirstSegment = true;
    // Truncate unplayed verdict segments so stale partial text from a reset attempt is never spoken
    session.verdictQueue.splice(session.verdictCursor);
  }

  const { segments, nextConsumedIndex } = extractIncrementalSpeechSegments(
    cumulativeRawText,
    session.consumedIndex,
    session.isFirstSegment,
    isFinal,
  );

  session.consumedIndex = nextConsumedIndex;
  if (segments.length > 0) {
    session.isFirstSegment = false;
    for (const seg of segments) {
      session.verdictQueue.push({
        speakerId: session.speakerId,
        turnId: session.turnId,
        text: seg,
      });
    }
  }

  if (isFinal) {
    session.isFinalized = true;
  }

  if (hasMoreStreamingItems(session)) {
    void pumpActiveStreamingSession(session);
  } else if (session.isFinalized && !session.isPumping) {
    activeStreamingSession = null;
    setSpeechPlaybackState('idle');
    session.onSpeakerChange?.(null, null);
    session.onComplete?.();
  }
}

export function finishStreamingSpeechSession(finalFullText?: string): void {
  const session = activeStreamingSession;
  if (!session || session.token !== activeQueueToken) return;
  if (typeof finalFullText === 'string' && finalFullText.length >= session.consumedIndex) {
    feedStreamingSpeechText(finalFullText, true);
  } else {
    session.isFinalized = true;
    if (!session.isPumping && !hasMoreStreamingItems(session)) {
      activeStreamingSession = null;
      setSpeechPlaybackState('idle');
      session.onSpeakerChange?.(null, null);
      session.onComplete?.();
    }
  }
}

export function isStreamingSpeechSessionActive(messageId?: string): boolean {
  if (!activeStreamingSession || activeStreamingSession.token !== activeQueueToken) {
    return false;
  }
  if (messageId && activeStreamingSession.messageId !== messageId) {
    return false;
  }
  return true;
}

export function speakSingleSegment(
  text: string,
  speakerId: CouncilMemberId,
  tuning: VoiceTuning = { playbackSpeed: DEFAULT_PLAYBACK_SPEED, rateOffset: 0, pitchOffset: 0 },
  callbacks?: { onStart?: () => void; onEnd?: () => void; onError?: (err: Error) => void },
): void {
  if (typeof window === 'undefined') {
    callbacks?.onEnd?.();
    return;
  }

  stopAllSpeech();
  const token = activeQueueToken;
  const prefs = getVoiceStudioPrefs();
  const engine: VoiceEngineMode = tuning.engine || prefs.engine;
  const cleaned = cleanTextForSpeech(text).slice(0, 3800);
  const chunks = splitIntoSpeechChunks(cleaned, engine);

  if (chunks.length === 0) {
    callbacks?.onEnd?.();
    return;
  }

  const queue: SpeechQueueItem[] = chunks.map((chunk) => ({
    speakerId,
    text: chunk,
  }));

  let started = false;
  const handleItemStart = () => {
    if (token === activeQueueToken && !started) {
      started = true;
      callbacks?.onStart?.();
    }
  };
  const handleComplete = () => {
    if (token === activeQueueToken) {
      callbacks?.onEnd?.();
    }
  };
  const handleError = (err: Error) => {
    if (token === activeQueueToken) {
      callbacks?.onError?.(err);
    }
  };

  if (engine === 'neural') {
    void playQueueWithNeuralEngine(queue, tuning, token, {
      onItemStart: handleItemStart,
      onComplete: handleComplete,
      onError: handleError,
    });
  } else {
    playQueueWithBrowserFallback(queue, 0, tuning, token, {
      onItemStart: handleItemStart,
      onComplete: handleComplete,
      onError: handleError,
    });
  }
}

export function speakCouncilSequence(params: {
  steps: ThinkingStep[];
  verdictText: string;
  includeDebate: boolean;
  isDebateMode: boolean;
  tuning?: VoiceTuning;
  playbackSpeed?: number;
  onSpeakerChange?: (speakerId: CouncilMemberId | null, turnId?: string | null) => void;
  onError?: (err: Error) => void;
}): void {
  const baseTuning: VoiceTuning = params.tuning || {
    playbackSpeed: DEFAULT_PLAYBACK_SPEED,
    rateOffset: 0,
    pitchOffset: 0,
  };
  const effectiveTuning: VoiceTuning =
    typeof params.playbackSpeed === 'number'
      ? { ...baseTuning, playbackSpeed: params.playbackSpeed }
      : baseTuning;

  if (typeof window === 'undefined') {
    params.onSpeakerChange?.(null, null);
    return;
  }

  stopAllSpeech();
  const token = activeQueueToken;
  const prefs = getVoiceStudioPrefs();
  const engine: VoiceEngineMode = effectiveTuning.engine || prefs.engine;

  const queue: SpeechQueueItem[] = [];

  if (params.isDebateMode && params.includeDebate) {
    for (const step of params.steps) {
      const id = step.id || inferMemberId(step.role);
      if (id === 'judge') continue;
      const roundIntro =
        step.round === 2 && step.replyTo
          ? `${step.role}, replying to ${step.replyTo.replace(/^@/, '')}:`
          : `${step.role}:`;
      const spoken = cleanTextForSpeech(step.summary).slice(0, 750);
      if (spoken) {
        const stepChunks = splitIntoSpeechChunks(`${roundIntro} ${spoken}`, engine);
        for (const chunk of stepChunks) {
          queue.push({ speakerId: id, turnId: step.turnId, text: chunk });
        }
      }
    }
  }

  const verdictSpeaker: CouncilMemberId = params.isDebateMode ? 'judge' : 'fast';
  const verdictClean = cleanTextForSpeech(params.verdictText).slice(0, 3800);
  if (verdictClean) {
    const verdictFull = params.isDebateMode
      ? `Final Analyzer Verdict. ${verdictClean}`
      : verdictClean;
    const verdictChunks = splitIntoSpeechChunks(verdictFull, engine);
    for (const chunk of verdictChunks) {
      queue.push({
        speakerId: verdictSpeaker,
        turnId: params.isDebateMode ? 'final-judge' : 'fast',
        text: chunk,
      });
    }
  }

  if (queue.length === 0) {
    params.onSpeakerChange?.(null, null);
    return;
  }

  const handleItemStart = (item: SpeechQueueItem) => {
    if (token === activeQueueToken) {
      params.onSpeakerChange?.(item.speakerId, item.turnId || null);
    }
  };
  const handleComplete = () => {
    if (token === activeQueueToken) {
      activeSequenceCancelCallback = null;
      params.onSpeakerChange?.(null, null);
    }
  };
  const handleError = (err: Error) => {
    if (token === activeQueueToken) {
      activeSequenceCancelCallback = null;
      params.onSpeakerChange?.(null, null);
      params.onError?.(err);
    }
  };
  activeSequenceCancelCallback = () => {
    params.onSpeakerChange?.(null, null);
  };

  if (engine === 'neural') {
    void playQueueWithNeuralEngine(queue, effectiveTuning, token, {
      onItemStart: handleItemStart,
      onComplete: handleComplete,
      onError: handleError,
    });
  } else {
    playQueueWithBrowserFallback(queue, 0, effectiveTuning, token, {
      onItemStart: handleItemStart,
      onComplete: handleComplete,
      onError: handleError,
    });
  }
}

export function inferMemberId(role: string): CouncilMemberId {
  const lower = role.toLowerCase();
  if (lower.includes('logic')) return 'logic';
  if (lower.includes('challenger') || lower.includes('critical')) return 'challenger';
  if (lower.includes('verif') || lower.includes('fact')) return 'verifier';
  if (
    lower.includes('judge') ||
    lower.includes('synth') ||
    lower.includes('ultron') ||
    lower.includes('final')
  ) {
    return 'judge';
  }
  return 'fast';
}

export function downloadMessageAsPdf(title: string, content: string): void {
  const doc = new jsPDF({ unit: 'pt', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 48;
  const maxWidth = pageWidth - margin * 2;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(16);
  doc.setTextColor(15, 23, 42);
  doc.text(title.slice(0, 80) || 'Ultron AI Report', margin, 56);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(100, 116, 139);
  doc.text(`Generated by Ultron AI · ${new Date().toLocaleString()}`, margin, 74);

  doc.setDrawColor(226, 232, 240);
  doc.line(margin, 84, pageWidth - margin, 84);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(11);
  doc.setTextColor(30, 41, 59);

  const plainBody = stripMentorBlocksForPlainText(content)
    .replace(/```[\w-]*\n?/g, '\n')
    .replace(/```/g, '\n')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1');

  const lines = doc.splitTextToSize(plainBody, maxWidth) as string[];
  let y = 108;
  for (const line of lines) {
    if (y > pageHeight - 54) {
      doc.addPage();
      y = 54;
    }
    doc.text(line, margin, y);
    y += 16;
  }

  doc.save(`ultron-ai-${Date.now()}.pdf`);
}

export function exportStudyPackToPdf(pack: StudyPackData): void {
  const doc = new jsPDF({ unit: 'pt', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 46;
  const maxWidth = pageWidth - margin * 2;
  let y = 52;

  const ensureSpace = (needed: number) => {
    if (y + needed > pageHeight - 50) {
      doc.addPage();
      y = 52;
    }
  };

  const addSectionHeader = (heading: string) => {
    ensureSpace(34);
    y += 10;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(12.5);
    doc.setTextColor(15, 23, 42);
    doc.text(heading, margin, y);
    y += 6;
    doc.setDrawColor(203, 213, 225);
    doc.line(margin, y, pageWidth - margin, y);
    y += 16;
  };

  const addWrappedBody = (text: string, fontSize = 10.5, indent = 0, bold = false) => {
    doc.setFont('helvetica', bold ? 'bold' : 'normal');
    doc.setFontSize(fontSize);
    doc.setTextColor(30, 41, 59);
    const clean = text
      .replace(/```[\w-]*\n?/g, '\n')
      .replace(/```/g, '\n')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/\*([^*]+)\*/g, '$1')
      .replace(/\$\$/g, '')
      .replace(/\$/g, '');
    const lines = doc.splitTextToSize(clean, maxWidth - indent) as string[];
    for (const line of lines) {
      ensureSpace(16);
      doc.text(line, margin + indent, y);
      y += fontSize + 4.5;
    }
  };

  // Header Banner
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(17);
  doc.setTextColor(15, 23, 42);
  const titleLines = doc.splitTextToSize(`Study Pack: ${pack.topic}`, maxWidth) as string[];
  for (const line of titleLines) {
    doc.text(line, margin, y);
    y += 22;
  }

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.setTextColor(100, 116, 139);
  doc.text(`Level: ${pack.level}  ·  Generated by Ultron AI  ·  ${new Date().toLocaleDateString()}`, margin, y);
  y += 14;
  doc.setDrawColor(226, 232, 240);
  doc.line(margin, y, pageWidth - margin, y);
  y += 18;

  if (pack.summary) {
    addSectionHeader('Executive Summary');
    addWrappedBody(pack.summary);
  }

  if (pack.keyPoints.length > 0) {
    addSectionHeader('High-Yield Key Points');
    pack.keyPoints.forEach((pt, idx) => {
      addWrappedBody(`${idx + 1}. ${pt}`, 10.5, 4);
      y += 2;
    });
  }

  if (pack.formulas.length > 0) {
    addSectionHeader('Core Formulas & Mental Models');
    pack.formulas.forEach((f) => {
      ensureSpace(44);
      addWrappedBody(`${f.label}: ${f.expression}`, 10.5, 4, true);
      if (f.note) addWrappedBody(f.note, 9.5, 12);
      y += 4;
    });
  }

  if (pack.revisionNotesMarkdown) {
    addSectionHeader('Structured Revision Notes');
    const plainNotes = pack.revisionNotesMarkdown.replace(/^#{1,6}\s+/gm, '\n');
    addWrappedBody(plainNotes, 10);
  }

  if (pack.mcqs.length > 0) {
    addSectionHeader('Practice Multiple-Choice Questions');
    pack.mcqs.forEach((q, idx) => {
      ensureSpace(72);
      addWrappedBody(`Q${idx + 1}. ${q.question}`, 10.5, 0, true);
      q.options.forEach((opt, optIdx) => {
        const letter = String.fromCharCode(65 + optIdx);
        addWrappedBody(`${letter}) ${opt}`, 10, 14);
      });
      y += 6;
    });

    addSectionHeader('Answer Key & Explanations');
    pack.mcqs.forEach((q, idx) => {
      const letter = String.fromCharCode(65 + q.correctIndex);
      const correctText = q.options[q.correctIndex] || '';
      addWrappedBody(`Q${idx + 1}: ${letter}) ${correctText}`, 10, 0, true);
      if (q.explanation) {
        addWrappedBody(q.explanation, 9.5, 12);
      }
      y += 4;
    });
  }

  const slug = pack.topic
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40) || 'study-pack';
  doc.save(`ultron-study-pack-${slug}.pdf`);
}

