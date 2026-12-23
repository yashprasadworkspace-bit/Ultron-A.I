import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AnimatePresence,
  LayoutGroup,
  motion,
  useReducedMotion,
} from 'motion/react';
import {
  AlertTriangle,
  ArrowUp,
  AudioWaveform,
  BookOpen,
  Camera,
  Check,
  ChevronDown,
  Feather,
  FileCode2,
  FileUp,
  Film,
  Globe,
  HardDrive,
  Image as ImageIcon,
  Keyboard,
  Loader2,
  Mic,
  Plus,
  Radio,
  Scale,
  SlidersHorizontal,
  Sparkles,
  SpellCheck,
  Square,
  Undo2,
  Volume2,
  VolumeX,
  Wand2,
  X,
  Zap,
} from 'lucide-react';
import {
  AttachmentItem,
  AutoVoiceMode,
  ChatMode,
  DrawerType,
  ImageAspectRatio,
  ImageStylePreset,
  OutputType,
  VideoAspectRatio,
  VideoMotionPreset,
  WebSearchPreference,
} from '../types/ultron';
import {
  classifyVoiceCaptureError,
  MAX_RECORDING_BYTES,
  MAX_RECORDING_DURATION_MS,
  pickSupportedAudioRecorderMimeType,
  sanitizeSpokenTranscript,
  TRANSCRIBE_FETCH_TIMEOUT_MS,
} from '../lib/voiceEngine';
import type { User } from 'firebase/auth';
import { cycleTonePresetId, detectTonePresetId, getTonePreset } from '../lib/cleanText';
import { processAndExtractAttachmentFile } from '../lib/attachments';
import { auth } from '../lib/firebase';
import { buildAuthApiHeaders } from '../lib/storage';
import { MediaStudioBar } from './MediaStudioBar';
import {
  EASE_OUT_EXPO,
  EASE_PANEL,
  POPOVER_VARIANTS,
  TAB_SPRING,
  TACTILE_HOVER,
  TACTILE_TAP,
  TACTILE_TRANSITION,
} from '../lib/motionPresets';

interface CommandDockProps {
  input: string;
  onInputChange: (val: string) => void;
  mode: ChatMode;
  onModeChange: (mode: ChatMode) => void;
  outputType: OutputType;
  onOutputTypeChange: (type: OutputType) => void;
  preferSvgDiagram?: boolean;
  onTogglePreferSvgDiagram?: (val: boolean) => void;
  imageStyle: ImageStylePreset;
  onImageStyleChange: (style: ImageStylePreset) => void;
  imageAspectRatio: ImageAspectRatio;
  onImageAspectRatioChange: (ratio: ImageAspectRatio) => void;
  videoMotion: VideoMotionPreset;
  onVideoMotionChange: (motionPreset: VideoMotionPreset) => void;
  videoAspectRatio: VideoAspectRatio;
  onVideoAspectRatioChange: (ratio: VideoAspectRatio) => void;
  autoEnhancePrompt: boolean;
  onToggleAutoEnhancePrompt: (val: boolean) => void;
  activeRoleName: string;
  enabledSkillsCount: number;
  attachments: AttachmentItem[];
  onAddAttachment?: (item: AttachmentItem) => void;
  onRemoveAttachment: (id: string) => void;
  onOpenDrawer: (drawer: Exclude<DrawerType, null>) => void;
  onOpenStudyPack?: () => void;
  isGenerating: boolean;
  onSend: (promptOverride?: string) => void;
  onStop: () => void;
  autoVoiceMode: AutoVoiceMode;
  onChangeAutoVoiceMode: (mode: AutoVoiceMode) => void;
  webSearchMode?: WebSearchPreference;
  onChangeWebSearchMode?: (mode: WebSearchPreference) => void;
  preferredTone?: string;
  onChangePreferredTone?: (tone: string) => void;
  isSpeaking: boolean;
  isSpeechPaused?: boolean;
  onTogglePauseSpeaking?: () => void;
  onStopSpeaking: () => void;
  onOpenLiveVoiceOrb: () => void;
  isKeyboardOpen?: boolean;
  hasActiveChat?: boolean;
  onComposerFocusChange?: (focused: boolean) => void;
  onPolishPrompt?: () => Promise<void> | void;
  isPolishingPrompt?: boolean;
  canUndoPolish?: boolean;
  onUndoPolish?: () => void;
  polishPulseSeq?: number;
  autoFixOnSend?: boolean;
  onToggleAutoFixOnSend?: (val: boolean) => void;
  focusComposerSeq?: number;
  isAutoFixingBeforeSend?: boolean;
  emphasizeChips?: Array<{ label: string; focus: string }>;
  onSelectEmphasizeChip?: (chip: { label: string; focus: string }) => void;
  onDismissEmphasizeChips?: () => void;
  enableTaskPlanning?: boolean;
  onToggleTaskPlanning?: (val: boolean) => void;
  isFrontPage?: boolean;
  user?: User | null;
  selectedModelId?: StudioModelId;
  onSelectModel?: (modelId: StudioModelId) => void;
  onOpenPromptEnhancer?: () => void;
  onOpenVisualRegionSearch?: () => void;
}

interface SpeechRecognitionEventLike {
  results: {
    [index: number]: {
      [index: number]: { transcript: string };
      isFinal: boolean;
    };
    length: number;
  };
}

interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onstart?: (() => void) | null;
  onaudiostart?: (() => void) | null;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort?: () => void;
}

type DockModeId = 'normal' | 'fast' | 'debate' | 'image' | 'video';

const DOCK_MODES: {
  id: DockModeId;
  label: string;
  tooltip: string;
  tint: string;
  icon: React.ReactNode;
}[] = [
  {
    id: 'normal',
    label: 'Normal',
    tooltip: 'Normal mode Â· Balanced synthesis',
    tint: 'var(--accent-primary)',
    icon: <Sparkles className="w-3.5 h-3.5" />,
  },
  {
    id: 'fast',
    label: 'Fast',
    tooltip: 'Fast mode Â· Instant low-latency response',
    tint: '#06B6D4',
    icon: <Zap className="w-3.5 h-3.5" />,
  },
  {
    id: 'debate',
    label: 'Debate',
    tooltip: 'Debate mode Â· 4-AI council synthesis',
    tint: '#A855F7',
    icon: <Scale className="w-3.5 h-3.5" />,
  },
  {
    id: 'image',
    label: 'Image',
    tooltip: 'Image mode Â· Visual & SVG diagram studio',
    tint: '#10B981',
    icon: <ImageIcon className="w-3.5 h-3.5" />,
  },
  {
    id: 'video',
    label: 'Video',
    tooltip: 'Video mode Â· Cinematic motion synthesis',
    tint: '#F59E0B',
    icon: <Film className="w-3.5 h-3.5" />,
  },
];

export type StudioModelId =
  | 'gemini-4-hydrogen'
  | 'gemini-3.1-flash-lite'
  | 'openai/gpt-oss-120b'
  | 'openai/gpt-oss-20b';

export const STUDIO_MODEL_PILLS: Array<{
  id: StudioModelId;
  label: string;
  shortLabel: string;
  hint: string;
}> = [
  {
    id: 'gemini-4-hydrogen',
    label: 'Gemini 4 Hydrogen',
    shortLabel: '4 Hydrogen',
    hint: 'Flagship reasoning, web grounding & code synthesis',
  },
  {
    id: 'gemini-3.1-flash-lite',
    label: 'Gemini 3.1 Flash-Lite',
    shortLabel: '3.1 Lite',
    hint: 'Fast sibling fallback & grounded search',
  },
  {
    id: 'openai/gpt-oss-120b',
    label: 'GPT-OSS 120B',
    shortLabel: 'OSS 120B',
    hint: 'Cross-provider deep reasoning & Debate proposer',
  },
  {
    id: 'openai/gpt-oss-20b',
    label: 'GPT-OSS 20B',
    shortLabel: 'OSS 20B',
    hint: 'Ultra-low-latency fast mode & Debate challenger',
  },
];

function pickSupportedAudioMimeType(): string | undefined {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
    return undefined;
  }
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
  ];
  return candidates.find((type) => MediaRecorder.isTypeSupported(type));
}

const VOICE_ERROR_MESSAGES: Record<string, string> = {
  'no-speech': 'No speech detected yet â€” try speaking closer or use Record & Transcribe.',
  'audio-capture': 'Microphone hardware unavailable â€” check your system audio input.',
  'not-allowed': 'Microphone permission denied â€” allow mic access in browser settings.',
  network: 'Browser speech service unavailable â€” switching to Record & Transcribe backup.',
};

interface AnimatedMicButtonProps {
  isMicActive: boolean;
  isRecordingBackup: boolean;
  isListening: boolean;
  isStartingMic: boolean;
  isTranscribingBackup: boolean;
  accentColor: string;
  prefersReducedMotion: boolean;
  onClick: () => void;
}

const AnimatedMicButton: React.FC<AnimatedMicButtonProps> = React.memo(({
  isMicActive,
  isRecordingBackup,
  isListening,
  isStartingMic,
  isTranscribingBackup,
  accentColor,
  prefersReducedMotion,
  onClick,
}) => {
  const showWave = isMicActive && !isTranscribingBackup;

  return (
    <motion.button
      type="button"
      onClick={onClick}
      disabled={isTranscribingBackup}
      aria-pressed={isMicActive}
      data-recording={isMicActive ? 'true' : 'false'}
      whileHover={isTranscribingBackup || prefersReducedMotion ? undefined : TACTILE_HOVER}
      whileTap={isTranscribingBackup || prefersReducedMotion ? undefined : TACTILE_TAP}
      transition={TACTILE_TRANSITION}
      title={
        isRecordingBackup
          ? 'Recording audio â€” click to stop & transcribe'
          : isListening || isStartingMic
            ? 'Mic is on â€” click to stop voice dictation'
            : 'Voice dictation'
      }
      aria-label={isMicActive ? 'Stop voice dictation' : 'Start voice dictation'}
      className="relative w-9 h-9 rounded-full flex items-center justify-center border transition-colors shrink-0 cursor-pointer touch-manipulation disabled:cursor-wait hover:bg-white/10"
      style={{
        backgroundColor: showWave ? accentColor : 'transparent',
        borderColor: showWave ? accentColor : 'var(--border-subtle)',
        color: showWave ? '#FFFFFF' : 'var(--text-secondary)',
        boxShadow: showWave ? `0 0 20px -2px ${accentColor}` : 'none',
      }}
    >
      {/* Subtle pulsing theme ring when voice dictation is active */}
      <AnimatePresence>
        {showWave && !prefersReducedMotion && (
          <motion.span
            key="mic-rings-wrapper"
            aria-hidden="true"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            className="pointer-events-none absolute inset-0"
          >
            <motion.span
              aria-hidden="true"
              initial={{ opacity: 0, scale: 0.92 }}
              animate={{ opacity: [0.65, 0], scale: [1, 1.56] }}
              transition={{ duration: 1.45, repeat: Infinity, ease: 'easeOut' }}
              className="pointer-events-none absolute -inset-0.5 rounded-full border-[1.5px]"
              style={{ borderColor: accentColor, willChange: 'transform, opacity' }}
            />
            <motion.span
              aria-hidden="true"
              initial={{ opacity: 0, scale: 0.94 }}
              animate={{ opacity: [0.48, 0], scale: [1, 1.34] }}
              transition={{ duration: 1.45, delay: 0.65, repeat: Infinity, ease: 'easeOut' }}
              className="pointer-events-none absolute -inset-0.5 rounded-full border"
              style={{ borderColor: accentColor, willChange: 'transform, opacity' }}
            />
          </motion.span>
        )}
      </AnimatePresence>

      {/* Smooth morph: Idle Mic -> Live Multi-Bar Equalizer -> Transcribing Spinner */}
      <span className="relative z-10 flex items-center justify-center">
        <AnimatePresence mode="wait" initial={false}>
          {isTranscribingBackup ? (
            <motion.span
              key="mic-spin"
              initial={{ opacity: 0, scale: 0.8 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.8 }}
              transition={{ duration: 0.14 }}
              className="flex items-center justify-center"
            >
              <Loader2 className="w-4 h-4 animate-spin" />
            </motion.span>
          ) : showWave ? (
            <motion.span
              key="mic-eq"
              initial={{ opacity: 0, scale: 0.82 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.82 }}
              transition={{ duration: 0.16, ease: EASE_OUT_EXPO }}
              className="flex items-center justify-center gap-[2.5px] h-4"
              aria-hidden="true"
            >
              {[
                { peaks: [0.32, 0.95, 0.45, 0.8, 0.32], duration: 0.68, delay: 0 },
                { peaks: [0.48, 1, 0.35, 0.9, 0.48], duration: 0.62, delay: 0.11 },
                { peaks: [0.28, 0.88, 0.6, 1, 0.28], duration: 0.72, delay: 0.21 },
                { peaks: [0.42, 0.82, 0.32, 0.74, 0.42], duration: 0.65, delay: 0.3 },
              ].map((bar, idx) => (
                <motion.span
                  key={idx}
                  className="w-[2.5px] h-3.5 rounded-full bg-white origin-center"
                  animate={
                    prefersReducedMotion
                      ? { scaleY: idx === 1 || idx === 2 ? 0.86 : 0.52 }
                      : { scaleY: bar.peaks }
                  }
                  transition={
                    prefersReducedMotion
                      ? { duration: 0.1 }
                      : {
                          duration: bar.duration,
                          delay: bar.delay,
                          repeat: Infinity,
                          ease: 'easeInOut',
                        }
                  }
                  style={{ willChange: 'transform' }}
                />
              ))}
            </motion.span>
          ) : (
            <motion.span
              key="mic-idle"
              initial={{ opacity: 0, scale: 0.85 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.85 }}
              transition={{ duration: 0.14 }}
              className="flex items-center justify-center"
            >
              <Mic className="w-4 h-4" />
            </motion.span>
          )}
        </AnimatePresence>
      </span>
    </motion.button>
  );
});
AnimatedMicButton.displayName = 'AnimatedMicButton';

interface LaunchSendButtonProps {
  isGenerating: boolean;
  isSubmitting?: boolean;
  canSend: boolean;
  energyLevel: number;
  isPaidMediaPaused: boolean;
  accentColor: string;
  accentGlow: string;
  prefersReducedMotion: boolean;
  launchSeq: number;
  onSend: () => void;
  onStop: () => void;
}

const LaunchSendButton: React.FC<LaunchSendButtonProps> = React.memo(({
  isGenerating,
  isSubmitting = false,
  canSend,
  energyLevel,
  isPaidMediaPaused,
  accentColor,
  accentGlow,
  prefersReducedMotion,
  launchSeq,
  onSend,
  onStop,
}) => {
  const isInteractive = isGenerating || (canSend && !isSubmitting);
  const energizedScale =
    !isGenerating && !isSubmitting && canSend && !prefersReducedMotion
      ? 1 + Math.min(0.035, energyLevel * 0.035)
      : 1;

  const handleClick = () => {
    if (isGenerating) {
      onStop();
    } else if (canSend && !isSubmitting) {
      onSend();
    }
  };

  return (
    <motion.button
      type="button"
      onClick={handleClick}
      disabled={!isGenerating && (!canSend || isSubmitting)}
      animate={{ scale: energizedScale }}
      whileHover={isInteractive && !prefersReducedMotion ? { y: -1, scale: energizedScale + 0.025 } : undefined}
      whileTap={isInteractive && !prefersReducedMotion ? TACTILE_TAP : undefined}
      transition={TACTILE_TRANSITION}
      title={
        isGenerating
          ? 'Stop generation'
          : isPaidMediaPaused
            ? 'Coming soon in the next version'
            : 'Send message (Enter)'
      }
      aria-label={
        isGenerating
          ? 'Stop generation'
          : isPaidMediaPaused
            ? 'Coming soon in the next version'
            : 'Send message'
      }
      className="relative h-9 sm:h-10 px-3 sm:px-4 rounded-2xl flex items-center justify-center gap-1.5 shrink-0 border font-medium text-xs transition-[background-color,border-color,color,opacity,box-shadow] duration-200 cursor-pointer touch-manipulation disabled:opacity-35 disabled:cursor-not-allowed overflow-visible"
      style={{
        backgroundColor: isGenerating
          ? 'var(--bg-elevated)'
          : canSend
            ? accentColor
            : 'var(--bg-elevated)',
        borderColor: isGenerating
          ? accentColor
          : canSend
            ? 'transparent'
            : 'var(--border-subtle)',
        color: isGenerating
          ? accentColor
          : canSend
            ? '#FFFFFF'
            : 'var(--text-muted)',
        boxShadow: isGenerating
          ? `0 0 20px -2px ${accentGlow}`
          : canSend
            ? `0 ${8 + Math.round(energyLevel * 4)}px ${22 + Math.round(energyLevel * 12)}px -4px ${accentGlow}, inset 0 1px 0 rgba(255,255,255,0.34)`
            : 'none',
      }}
    >
      {/* Subtle energized charge halo as user types */}
      <AnimatePresence>
        {canSend && !isGenerating && !prefersReducedMotion && (
          <motion.span
            key="send-charge-halo"
            aria-hidden="true"
            initial={{ opacity: 0, scale: 0.94 }}
            animate={{
              opacity: [0.22 + energyLevel * 0.25, 0.08, 0.22 + energyLevel * 0.25],
              scale: [1, 1.09, 1],
            }}
            exit={{ opacity: 0, scale: 0.94 }}
            transition={{ duration: 2.1, repeat: Infinity, ease: 'easeInOut' }}
            className="pointer-events-none absolute -inset-[2px] rounded-2xl border"
            style={{ borderColor: accentColor, willChange: 'transform, opacity' }}
          />
        )}
      </AnimatePresence>
      {/* Crisp launch ring pulse emitted on send */}
      <AnimatePresence>
        {launchSeq > 0 && !prefersReducedMotion && (
          <motion.span
            key={`launch-pulse-${launchSeq}`}
            aria-hidden="true"
            initial={{ opacity: 0.72, scale: 0.88 }}
            animate={{ opacity: 0, scale: 1.62 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.44, ease: EASE_OUT_EXPO }}
            className="pointer-events-none absolute inset-0 rounded-2xl border-[1.5px]"
            style={{ borderColor: accentColor, willChange: 'transform, opacity' }}
          />
        )}
      </AnimatePresence>

      {/* Soft pulsing ring while AI is streaming */}
      <AnimatePresence>
        {isGenerating && !prefersReducedMotion && (
          <motion.span
            key="stop-pulse-ring"
            aria-hidden="true"
            initial={{ opacity: 0, scale: 0.94 }}
            animate={{ opacity: [0.6, 0], scale: [1, 1.38] }}
            exit={{ opacity: 0, scale: 1.1 }}
            transition={{ duration: 1.35, repeat: Infinity, ease: 'easeOut' }}
            className="pointer-events-none absolute -inset-0.5 rounded-2xl border-[1.5px]"
            style={{ borderColor: accentColor, willChange: 'transform, opacity' }}
          />
        )}
      </AnimatePresence>

      <span className="relative z-10 flex items-center justify-center gap-1.5">
        <AnimatePresence mode="wait" initial={false}>
          {isGenerating ? (
            <motion.span
              key="stop-icon"
              initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.65, rotate: -35 }}
              animate={{ opacity: 1, scale: 1, rotate: 0 }}
              exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.65, rotate: 35 }}
              transition={
                prefersReducedMotion
                  ? { duration: 0.12 }
                  : { type: 'spring', stiffness: 420, damping: 28 }
              }
              className="flex items-center justify-center gap-1.5"
            >
              <Square className="w-3.5 h-3.5 fill-current" />
              <span className="hidden sm:inline tracking-tight">Stop</span>
            </motion.span>
          ) : isSubmitting ? (
            <motion.span
              key="submitting-icon"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.12 }}
              className="flex items-center justify-center gap-1.5"
            >
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              <span className="hidden sm:inline font-medium tracking-tight">Sending</span>
            </motion.span>
          ) : (
            <motion.span
              key={canSend ? `send-ready-${launchSeq}` : 'send-muted'}
              initial={
                prefersReducedMotion
                  ? { opacity: 0 }
                  : launchSeq > 0
                    ? { opacity: 0, y: 10, scale: 0.78 }
                    : { opacity: 0.75, scale: 0.94 }
              }
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={
                prefersReducedMotion
                  ? { opacity: 0 }
                  : { opacity: 0, y: -10, scale: 0.8 }
              }
              transition={{ duration: 0.18, ease: EASE_OUT_EXPO }}
              className="flex items-center justify-center gap-1"
            >
              <span className="hidden sm:inline font-semibold tracking-tight">Send</span>
              <ArrowUp className="w-4 h-4 stroke-[2.5]" />
            </motion.span>
          )}
        </AnimatePresence>
      </span>
    </motion.button>
  );
});
LaunchSendButton.displayName = 'LaunchSendButton';

export const CommandDock: React.FC<CommandDockProps> = React.memo(({
  input,
  onInputChange,
  mode,
  onModeChange,
  outputType,
  onOutputTypeChange,
  preferSvgDiagram = false,
  onTogglePreferSvgDiagram,
  imageStyle,
  onImageStyleChange,
  imageAspectRatio,
  onImageAspectRatioChange,
  videoMotion,
  onVideoMotionChange,
  videoAspectRatio,
  onVideoAspectRatioChange,
  autoEnhancePrompt,
  onToggleAutoEnhancePrompt,
  activeRoleName,
  enabledSkillsCount,
  attachments,
  onAddAttachment,
  onRemoveAttachment,
  onOpenDrawer,
  onOpenStudyPack,
  isGenerating,
  onSend,
  onStop,
  autoVoiceMode,
  onChangeAutoVoiceMode,
  webSearchMode = 'auto',
  onChangeWebSearchMode,
  preferredTone = 'Natural & Human',
  onChangePreferredTone,
  isSpeaking,
  isSpeechPaused = false,
  onTogglePauseSpeaking,
  onStopSpeaking,
  onOpenLiveVoiceOrb,
  isKeyboardOpen = false,
  onComposerFocusChange,
  onPolishPrompt,
  isPolishingPrompt = false,
  canUndoPolish = false,
  onUndoPolish,
  polishPulseSeq = 0,
  autoFixOnSend = false,
  onToggleAutoFixOnSend,
  focusComposerSeq = 0,
  isAutoFixingBeforeSend = false,
  emphasizeChips = [],
  onSelectEmphasizeChip,
  onDismissEmphasizeChips,
  enableTaskPlanning = false,
  onToggleTaskPlanning,
  isFrontPage = false,
  user = null,
  selectedModelId = 'gemini-4-hydrogen',
  onSelectModel,
  onOpenPromptEnhancer,
  onOpenVisualRegionSearch,
}) => {
  const prefersReducedMotion = Boolean(useReducedMotion());
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const plusMenuRef = useRef<HTMLDivElement | null>(null);
  const modelMenuRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);

  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const baseInputRef = useRef<string>('');
  const finalTranscriptRef = useRef<string>('');
  const inputRef = useRef<string>(input);
  const watchdogRef = useRef<number | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const activeStreamRef = useRef<MediaStream | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const micSessionIdRef = useRef<number>(0);
  const discardBackupRef = useRef<boolean>(false);
  const transcribeAbortRef = useRef<AbortController | null>(null);
  const maxDurationTimerRef = useRef<number | null>(null);

  const [isStartingMic, setIsStartingMic] = useState(false);
  const [isListening, setIsListening] = useState(false);
  const [isRecordingBackup, setIsRecordingBackup] = useState(false);
  const [isTranscribingBackup, setIsTranscribingBackup] = useState(false);
  const [voiceStatus, setVoiceStatus] = useState<string>('');
  const [showBackupTrigger, setShowBackupTrigger] = useState(false);
  const [isFocused, setIsFocused] = useState(false);
  const [focusSweepSeq, setFocusSweepSeq] = useState(0);
  const [plusMenuOpen, setPlusMenuOpen] = useState(false);
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [launchSeq, setLaunchSeq] = useState(0);
  const [polishAnimating, setPolishAnimating] = useState(false);
  const [attachNotice, setAttachNotice] = useState('');
  const [isCompactViewport, setIsCompactViewport] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth < 640 || window.innerHeight < 640 : false,
  );
  const sendLockRef = useRef(false);
  const sendLockTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!isGenerating && !isAutoFixingBeforeSend) {
      sendLockRef.current = false;
    }
  }, [isGenerating, isAutoFixingBeforeSend]);

  useEffect(() => {
    return () => {
      if (sendLockTimerRef.current !== null) {
        window.clearTimeout(sendLockTimerRef.current);
      }
    };
  }, []);

  // Auto-focus the homepage input cleanly on desktop when a new chat opens
  useEffect(() => {
    if (!isFrontPage || typeof window === 'undefined') return;
    const isCoarsePointer =
      window.innerWidth < 768 || Boolean(window.matchMedia?.('(pointer: coarse)').matches);
    if (isCoarsePointer) return;
    const raf = window.requestAnimationFrame(() => {
      textareaRef.current?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(raf);
  }, [isFrontPage]);

  useEffect(() => {
    if (!modelMenuOpen) return;
    const handlePointerDown = (e: PointerEvent) => {
      if (modelMenuRef.current && !modelMenuRef.current.contains(e.target as Node)) {
        setModelMenuOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setModelMenuOpen(false);
    };
    window.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [modelMenuOpen]);

  const activeStudioModel =
    STUDIO_MODEL_PILLS.find((m) => m.id === selectedModelId) || STUDIO_MODEL_PILLS[0];

  const isMicActive = isListening || isRecordingBackup || isStartingMic;

  const activeDockMode: DockModeId =
    outputType === 'image'
      ? 'image'
      : outputType === 'video'
        ? 'video'
        : mode === 'debate'
          ? 'debate'
          : mode === 'fast'
            ? 'fast'
            : 'normal';

  const handleSelectDockMode = useCallback(
    (next: DockModeId) => {
      if (next === 'image') {
        onOutputTypeChange('image');
        onModeChange('normal');
      } else if (next === 'video') {
        onOutputTypeChange('video');
        onModeChange('normal');
      } else if (next === 'debate') {
        onOutputTypeChange('chat');
        onModeChange('debate');
      } else if (next === 'fast') {
        onOutputTypeChange('chat');
        onModeChange('fast');
      } else {
        onOutputTypeChange('chat');
        onModeChange('normal');
      }
    },
    [onModeChange, onOutputTypeChange],
  );

  useEffect(() => {
    const updateViewport = () => {
      setIsCompactViewport(window.innerWidth < 640 || window.innerHeight < 640);
    };
    window.addEventListener('resize', updateViewport);
    return () => window.removeEventListener('resize', updateViewport);
  }, []);

  // Trigger crisp top-edge border sweep & zero-blur micro-settle whenever a prompt is polished
  useEffect(() => {
    if (polishPulseSeq <= 0 || prefersReducedMotion) return;
    setFocusSweepSeq((s) => s + 1);
    setPolishAnimating(true);
    const timer = window.setTimeout(() => setPolishAnimating(false), 90);
    return () => window.clearTimeout(timer);
  }, [polishPulseSeq, prefersReducedMotion]);

  // Focus composer textarea and move caret to end when editing a sent prompt or after polishing
  useEffect(() => {
    if (focusComposerSeq <= 0) return;
    const raf = window.requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      const end = el.value.length;
      try {
        el.setSelectionRange(end, end);
      } catch {
        // Ignore selection errors on unsupported environments
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [focusComposerSeq]);

  // Close + popover on outside click or Escape
  useEffect(() => {
    if (!plusMenuOpen) return;
    const handlePointerDown = (e: PointerEvent) => {
      if (plusMenuRef.current && !plusMenuRef.current.contains(e.target as Node)) {
        setPlusMenuOpen(false);
      }
    };
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPlusMenuOpen(false);
    };
    window.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleEscape);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleEscape);
    };
  }, [plusMenuOpen]);

  useEffect(() => {
    inputRef.current = input;
  }, [input]);

  // Auto-expanding fluid textarea height (collapses smoothly back to single line on submit)
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const maxHeight = isKeyboardOpen ? 88 : 168;
    const nextHeight = input ? Math.min(el.scrollHeight, maxHeight) : 40;
    el.style.height = `${Math.max(40, nextHeight)}px`;
  }, [input, isKeyboardOpen]);

  // Direct File / Image / PDF / DOCX / Camera Attachment Handlers
  const handleAttachFiles = useCallback(
    async (files: FileList | null, modeHint: 'file' | 'image') => {
      if (!files || files.length === 0) return;
      if (!onAddAttachment) {
        onOpenDrawer('connectors');
        return;
      }
      setAttachNotice('');
      const selectedFiles = Array.from(files);
      const errors: string[] = [];
      const extractedWarnings: string[] = [];
      let attachedCount = 0;
      const effectiveUser = user ?? auth?.currentUser ?? null;

      if (selectedFiles.length > 1) {
        setAttachNotice(`Processing ${selectedFiles.length} attachmentsâ€¦`);
      }

      for (const file of selectedFiles) {
        if (attachments.length + attachedCount >= 8) {
          errors.push('Maximum of 8 attachments per prompt reached.');
          break;
        }
        try {
          const item = await processAndExtractAttachmentFile(file, {
            user: effectiveUser,
            modeHint,
          });
          onAddAttachment(item);
          if (item.warnings && item.warnings.length > 0) {
            extractedWarnings.push(...item.warnings);
          }
          attachedCount += 1;
        } catch (err) {
          errors.push(
            err instanceof Error
              ? err.message
              : `Could not attach "${file.name}".`,
          );
        }
      }

      if (errors.length > 0) {
        setAttachNotice(errors[0]);
      } else if (extractedWarnings.length > 0) {
        setAttachNotice(extractedWarnings[0]);
      } else {
        setAttachNotice('');
      }

      if (fileInputRef.current) fileInputRef.current.value = '';
      if (imageInputRef.current) imageInputRef.current.value = '';
      if (cameraInputRef.current) cameraInputRef.current.value = '';
      setPlusMenuOpen(false);
    },
    [attachments.length, onAddAttachment, onOpenDrawer, user],
  );

  // --- Voice Dictation & Gemini Backup Transcription (Preserved 100%) ---
  const stopSpeechRecognition = useCallback((resetRefs = false) => {
    if (watchdogRef.current) {
      window.clearTimeout(watchdogRef.current);
      watchdogRef.current = null;
    }
    const rec = recognitionRef.current;
    recognitionRef.current = null;
    if (rec) {
      rec.onstart = null;
      rec.onaudiostart = null;
      rec.onresult = null;
      rec.onerror = null;
      rec.onend = null;
      try {
        rec.stop();
      } catch {
        try {
          rec.abort?.();
        } catch {
          // ignore
        }
      }
    }
    if (resetRefs) {
      baseInputRef.current = '';
      finalTranscriptRef.current = '';
    }
    setIsListening(false);
  }, []);

  const stopBackupAudioRecorder = useCallback((discard = false) => {
    discardBackupRef.current = discard;
    if (maxDurationTimerRef.current) {
      window.clearTimeout(maxDurationTimerRef.current);
      maxDurationTimerRef.current = null;
    }
    if (discard && transcribeAbortRef.current) {
      try {
        transcribeAbortRef.current.abort();
      } catch {
        // ignore
      }
      transcribeAbortRef.current = null;
    }
    const recorder = mediaRecorderRef.current;
    if (recorder) {
      if (discard) {
        recorder.ondataavailable = null;
        recorder.onstart = null;
        recorder.onerror = null;
        recorder.onstop = null;
        mediaRecorderRef.current = null;
      }
      if (recorder.state !== 'inactive') {
        try {
          recorder.stop();
        } catch {
          // ignore
        }
      } else if (discard) {
        mediaRecorderRef.current = null;
      }
    }
    if (discard && activeStreamRef.current) {
      activeStreamRef.current.getTracks().forEach((t) => {
        t.onended = null;
        try {
          t.stop();
        } catch {
          // ignore
        }
      });
      activeStreamRef.current = null;
    }
    setIsRecordingBackup(false);
  }, []);

  const stopAllMicInput = useCallback(
    (discardBackup = true) => {
      micSessionIdRef.current += 1;
      setIsStartingMic(false);
      stopSpeechRecognition(true);
      stopBackupAudioRecorder(discardBackup);
    },
    [stopSpeechRecognition, stopBackupAudioRecorder],
  );

  useEffect(() => {
    return () => {
      stopAllMicInput(true);
    };
  }, [stopAllMicInput]);

  const startBackupAudioRecorder = useCallback(async () => {
    stopSpeechRecognition(false);
    stopBackupAudioRecorder(true);

    const sessionId = ++micSessionIdRef.current;
    discardBackupRef.current = false;
    setShowBackupTrigger(false);
    setIsStartingMic(true);
    setVoiceStatus('Starting microphoneâ€¦ click Mic again to transcribe.');

    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      if (sessionId === micSessionIdRef.current) {
        setIsStartingMic(false);
        setVoiceStatus('Audio recording is not supported in this browser.');
      }
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (sessionId !== micSessionIdRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }

      const audioTracks = typeof stream.getAudioTracks === 'function'
        ? stream.getAudioTracks()
        : stream.getTracks();
      if (
        !audioTracks ||
        audioTracks.length === 0 ||
        audioTracks.every((t) => t.readyState === 'ended')
      ) {
        stream.getTracks().forEach((t) => t.stop());
        throw new DOMException('No active audio input track available.', 'NotFoundError');
      }

      const preferredMime = pickSupportedAudioRecorderMimeType();
      const recorder = preferredMime
        ? new MediaRecorder(stream, { mimeType: preferredMime })
        : new MediaRecorder(stream);
      const resolvedMime = recorder.mimeType || preferredMime || 'audio/webm';

      activeStreamRef.current = stream;
      audioChunksRef.current = [];
      let totalRecordedBytes = 0;
      const baseSnapshot = inputRef.current.trim();

      audioTracks.forEach((track) => {
        track.onended = () => {
          if (sessionId !== micSessionIdRef.current) return;
          if (mediaRecorderRef.current === recorder && recorder.state !== 'inactive') {
            setVoiceStatus('Microphone disconnected â€” transcribing captured audioâ€¦');
            try {
              recorder.stop();
            } catch {
              // ignore
            }
          }
        };
      });

      recorder.onstart = () => {
        if (mediaRecorderRef.current !== recorder || sessionId !== micSessionIdRef.current) return;
        setIsStartingMic(false);
        setIsRecordingBackup(true);
        setVoiceStatus('Recording audioâ€¦ click Mic again to transcribe.');
      };

      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) {
          totalRecordedBytes += e.data.size;
          audioChunksRef.current.push(e.data);
          if (totalRecordedBytes >= MAX_RECORDING_BYTES && recorder.state === 'recording') {
            try {
              recorder.stop();
            } catch {
              // ignore
            }
          }
        }
      };

      recorder.onerror = () => {
        if (maxDurationTimerRef.current) {
          window.clearTimeout(maxDurationTimerRef.current);
          maxDurationTimerRef.current = null;
        }
        stream.getTracks().forEach((t) => {
          t.onended = null;
          t.stop();
        });
        if (activeStreamRef.current === stream) activeStreamRef.current = null;
        if (mediaRecorderRef.current === recorder) {
          mediaRecorderRef.current = null;
          setIsStartingMic(false);
          setIsRecordingBackup(false);
          setVoiceStatus('Microphone recording interrupted â€” please try again.');
        }
      };

      recorder.onstop = async () => {
        if (maxDurationTimerRef.current) {
          window.clearTimeout(maxDurationTimerRef.current);
          maxDurationTimerRef.current = null;
        }
        stream.getTracks().forEach((t) => {
          t.onended = null;
          t.stop();
        });
        if (activeStreamRef.current === stream) activeStreamRef.current = null;

        const wasActiveRecorder = mediaRecorderRef.current === recorder;
        if (wasActiveRecorder) {
          mediaRecorderRef.current = null;
          setIsStartingMic(false);
          setIsRecordingBackup(false);
        }

        if (discardBackupRef.current || !wasActiveRecorder || sessionId !== micSessionIdRef.current) {
          audioChunksRef.current = [];
          return;
        }

        const blob = new Blob(audioChunksRef.current, { type: resolvedMime });
        audioChunksRef.current = [];
        if (blob.size < 200) {
          setVoiceStatus('Recording was too short. Try again.');
          return;
        }
        if (blob.size > MAX_RECORDING_BYTES) {
          setVoiceStatus('Audio clip exceeds the 5MB safety limit. Please record a shorter clip.');
          return;
        }

        setIsTranscribingBackup(true);
        setVoiceStatus('Transcribing recordingâ€¦');

        const abortController = new AbortController();
        transcribeAbortRef.current = abortController;
        const timeoutId = window.setTimeout(() => {
          abortController.abort();
        }, TRANSCRIBE_FETCH_TIMEOUT_MS);

        try {
          const base64 = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onloadend = () => {
              const res = String(reader.result || '');
              resolve(res.includes(',') ? res.split(',')[1] : res);
            };
            reader.onerror = () => reject(new Error('Failed to read recorded audio.'));
            reader.readAsDataURL(blob);
          });

          if (sessionId !== micSessionIdRef.current || abortController.signal.aborted) {
            return;
          }
          if (base64.length > 3_800_000) {
            setVoiceStatus('Audio clip exceeds the cloud 4 MB payload limit. Please record a shorter clip.');
            return;
          }

          const headers = await buildAuthApiHeaders(auth.currentUser);
          const res = await fetch('/api/transcribe', {
            method: 'POST',
            headers,
            signal: abortController.signal,
            body: JSON.stringify({ audioBase64: base64, mimeType: resolvedMime }),
          });
          if (res.status === 401) {
            throw new Error('Sign in with Google to use voice transcription.');
          }
          if (res.status === 413) {
            throw new Error('Audio clip exceeds the cloud upload limit. Please record a shorter clip.');
          }
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(data.error || `Transcription failed (HTTP ${res.status}).`);
          if (sessionId !== micSessionIdRef.current) return;

          const text = sanitizeSpokenTranscript(String(data.transcript || ''));
          if (text) {
            onInputChange(baseSnapshot ? `${baseSnapshot} ${text}` : text);
            setVoiceStatus('');
          } else {
            setVoiceStatus('No clear speech detected in that clip.');
          }
        } catch (err) {
          if (sessionId !== micSessionIdRef.current) return;
          if (abortController.signal.aborted) {
            setVoiceStatus('Transcription timed out â€” please try a shorter clip.');
          } else {
            setVoiceStatus(err instanceof Error ? err.message : 'Unable to transcribe audio.');
          }
        } finally {
          window.clearTimeout(timeoutId);
          if (transcribeAbortRef.current === abortController) {
            transcribeAbortRef.current = null;
          }
          if (sessionId === micSessionIdRef.current) {
            setIsTranscribingBackup(false);
          }
        }
      };

      mediaRecorderRef.current = recorder;
      recorder.start();
      maxDurationTimerRef.current = window.setTimeout(() => {
        if (mediaRecorderRef.current === recorder && recorder.state === 'recording') {
          try {
            recorder.stop();
          } catch {
            // ignore
          }
        }
      }, MAX_RECORDING_DURATION_MS);

      if (recorder.state === 'recording') {
        setIsStartingMic(false);
        setIsRecordingBackup(true);
        setVoiceStatus('Recording audioâ€¦ click Mic again to transcribe.');
      }
    } catch (err) {
      if (sessionId === micSessionIdRef.current) {
        setIsStartingMic(false);
        setIsRecordingBackup(false);
        const classified = classifyVoiceCaptureError(err);
        setVoiceStatus(classified.userMessage);
      }
    }
  }, [onInputChange, stopSpeechRecognition, stopBackupAudioRecorder]);

  const startLiveVoiceInput = useCallback(
    (lang = 'en-IN') => {
      stopBackupAudioRecorder(true);
      stopSpeechRecognition(true);

      const sessionId = ++micSessionIdRef.current;

      const win = window as unknown as {
        SpeechRecognition?: new () => SpeechRecognitionLike;
        webkitSpeechRecognition?: new () => SpeechRecognitionLike;
      };
      const RecognitionCtor = win.SpeechRecognition || win.webkitSpeechRecognition;
      if (!RecognitionCtor) {
        setVoiceStatus('Live browser speech unsupported â€” using Record & Transcribe.');
        void startBackupAudioRecorder();
        return;
      }

      baseInputRef.current = sanitizeSpokenTranscript(inputRef.current);
      finalTranscriptRef.current = '';
      setShowBackupTrigger(false);

      const recognition = new RecognitionCtor();
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.lang = lang;

      let receivedText = false;

      recognition.onstart = () => {
        if (recognitionRef.current !== recognition || sessionId !== micSessionIdRef.current) return;
        setIsStartingMic(false);
        setIsListening(true);
      };

      recognition.onaudiostart = () => {
        if (recognitionRef.current !== recognition || sessionId !== micSessionIdRef.current) return;
        setIsStartingMic(false);
        setIsListening(true);
      };

      recognition.onresult = (event) => {
        if (recognitionRef.current !== recognition || sessionId !== micSessionIdRef.current) return;

        let finalStr = '';
        let interimStr = '';
        for (let i = 0; i < event.results.length; i++) {
          const piece = event.results[i][0]?.transcript || '';
          if (event.results[i].isFinal) {
            finalStr += `${piece} `;
          } else {
            interimStr += piece;
          }
        }

        const cleanFinal = sanitizeSpokenTranscript(finalStr);
        const cleanInterim = sanitizeSpokenTranscript(interimStr);

        if (cleanFinal || cleanInterim) {
          receivedText = true;
          if (watchdogRef.current) {
            window.clearTimeout(watchdogRef.current);
            watchdogRef.current = null;
          }
          setShowBackupTrigger(false);
          setIsStartingMic(false);
          setIsListening(true);
          setVoiceStatus('Listening liveâ€¦');
        }

        finalTranscriptRef.current = cleanFinal;
        const combined = [baseInputRef.current, cleanFinal, cleanInterim]
          .filter(Boolean)
          .join(' ')
          .trim();

        onInputChange(combined);
      };

      recognition.onerror = (ev) => {
        if (recognitionRef.current !== recognition || sessionId !== micSessionIdRef.current) return;
        if (watchdogRef.current) {
          window.clearTimeout(watchdogRef.current);
          watchdogRef.current = null;
        }
        const code = ev.error || '';
        if (code === 'aborted') return;
        if (code === 'language-not-supported' && lang === 'en-IN') {
          startLiveVoiceInput('en-US');
          return;
        }
        if (code === 'network') {
          setVoiceStatus(VOICE_ERROR_MESSAGES.network);
          void startBackupAudioRecorder();
          return;
        }
        recognitionRef.current = null;
        setIsStartingMic(false);
        setIsListening(false);
        setVoiceStatus(
          VOICE_ERROR_MESSAGES[code] || 'Voice recognition paused â€” try Record & Transcribe.',
        );
        setShowBackupTrigger(true);
      };

      recognition.onend = () => {
        if (recognitionRef.current !== recognition || sessionId !== micSessionIdRef.current) return;
        recognitionRef.current = null;
        setIsStartingMic(false);
        setIsListening(false);
        if (watchdogRef.current) {
          window.clearTimeout(watchdogRef.current);
          watchdogRef.current = null;
        }
        const settled = [baseInputRef.current, sanitizeSpokenTranscript(finalTranscriptRef.current)]
          .filter(Boolean)
          .join(' ')
          .trim();
        onInputChange(settled);
        finalTranscriptRef.current = '';
      };

      recognitionRef.current = recognition;
      setIsStartingMic(true);
      setIsListening(true);
      setVoiceStatus('Listening liveâ€¦');

      try {
        recognition.start();
        watchdogRef.current = window.setTimeout(() => {
          if (
            !receivedText &&
            recognitionRef.current === recognition &&
            sessionId === micSessionIdRef.current
          ) {
            setShowBackupTrigger(true);
            setVoiceStatus('No speech detected â€” switch to Record & Transcribe.');
          }
        }, 5000);
      } catch {
        recognitionRef.current = null;
        setIsStartingMic(false);
        setIsListening(false);
        void startBackupAudioRecorder();
      }
    },
    [onInputChange, stopSpeechRecognition, stopBackupAudioRecorder, startBackupAudioRecorder],
  );

  const handleMicClick = () => {
    if (isTranscribingBackup) return;

    if (
      isRecordingBackup ||
      (mediaRecorderRef.current && mediaRecorderRef.current.state === 'recording')
    ) {
      stopBackupAudioRecorder(false);
      return;
    }

    if (isListening || recognitionRef.current) {
      const settled = [baseInputRef.current, sanitizeSpokenTranscript(finalTranscriptRef.current)]
        .filter(Boolean)
        .join(' ')
        .trim();
      micSessionIdRef.current += 1;
      setIsStartingMic(false);
      stopSpeechRecognition(true);
      onInputChange(settled || sanitizeSpokenTranscript(inputRef.current));
      setVoiceStatus('');
      return;
    }

    if (isStartingMic) {
      stopAllMicInput(true);
      setVoiceStatus('');
      return;
    }

    startLiveVoiceInput('en-IN');
  };

  const cycleAutoVoice = () => {
    const order: AutoVoiceMode[] = ['off', 'judge-only', 'debate-and-judge'];
    const next = order[(order.indexOf(autoVoiceMode) + 1) % order.length];
    onChangeAutoVoiceMode(next);
  };

  const autoVoiceLabel: Record<AutoVoiceMode, string> = {
    off: 'Off',
    'judge-only': 'On',
    'debate-and-judge': 'Debate + Verdict',
  };

  const activeToneId = detectTonePresetId(preferredTone);
  const activeTonePreset = getTonePreset(activeToneId);
  const cycleTone = () => {
    if (!onChangePreferredTone) return;
    const nextId = cycleTonePresetId(activeToneId);
    onChangePreferredTone(getTonePreset(nextId).settingsValue);
  };

  const cycleWebSearch = () => {
    if (!onChangeWebSearchMode) return;
    const order: WebSearchPreference[] = ['auto', 'on', 'off'];
    const next = order[(order.indexOf(webSearchMode) + 1) % order.length];
    onChangeWebSearchMode(next);
  };

  const webSearchShortLabel: Record<WebSearchPreference, string> = {
    auto: 'Auto',
    on: 'On',
    off: 'Off',
  };

  const webSearchTooltip: Record<WebSearchPreference, string> = {
    auto: 'Web search: Auto (runs automatically when freshness or research is needed)',
    on:
      mode === 'fast'
        ? 'Web search: On (Fast Mode prioritizes ultra-low latency and skips web search; switch to Normal or Debate for live search)'
        : 'Web search: On (explicitly enable live web search for this turn)',
    off: 'Web search: Off (disable automatic live web search for this turn)',
  };

  const isPaidMediaPaused =
    outputType === 'video' || (outputType === 'image' && imageStyle !== 'diagram' && !preferSvgDiagram);
  const canSend = Boolean(input.trim() || attachments.length > 0) && !isPaidMediaPaused;

  const handleCleanSend = () => {
    if (
      isGenerating ||
      isAutoFixingBeforeSend ||
      isPolishingPrompt ||
      isPaidMediaPaused ||
      sendLockRef.current
    ) {
      return;
    }
    stopAllMicInput(true);
    setVoiceStatus('');
    setAttachNotice('');
    setPlusMenuOpen(false);
    const liveValue = textareaRef.current?.value ?? inputRef.current;
    const cleaned = sanitizeSpokenTranscript(liveValue);
    if (!cleaned && attachments.length === 0) {
      onInputChange('');
      return;
    }

    // Synchronous duplicate-submission lock
    sendLockRef.current = true;
    if (sendLockTimerRef.current !== null) {
      window.clearTimeout(sendLockTimerRef.current);
    }
    sendLockTimerRef.current = window.setTimeout(() => {
      sendLockRef.current = false;
    }, 350);

    setLaunchSeq((seq) => seq + 1);
    const isTouchOrCompact =
      isKeyboardOpen ||
      (typeof window !== 'undefined' &&
        (window.innerWidth < 768 || window.matchMedia?.('(pointer: coarse)').matches));
    if (isTouchOrCompact) {
      textareaRef.current?.blur();
    }
    onSend(cleaned || undefined);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // Respect IME composition (e.g. CJK / accented input) so Enter doesn't prematurely submit
    if (e.nativeEvent.isComposing || e.keyCode === 229) {
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (!isGenerating && !isAutoFixingBeforeSend && !isPolishingPrompt && canSend) {
        handleCleanSend();
      }
    }
  };

  const placeholderText = isFrontPage
    ? 'Ask anything...'
    : outputType === 'video'
      ? 'Describe a video conceptâ€¦'
      : outputType === 'image'
        ? imageStyle === 'diagram' || preferSvgDiagram
          ? 'Describe an SVG diagramâ€¦'
          : 'Describe an imageâ€¦'
        : mode === 'debate'
          ? 'Ask the Debate councilâ€¦'
          : mode === 'fast'
            ? 'Quick answerâ€¦'
            : 'Ask anything...';

  const hasVoiceSupport =
    typeof window !== 'undefined' &&
    Boolean(
      (window as unknown as { SpeechRecognition?: unknown; webkitSpeechRecognition?: unknown })
        .SpeechRecognition ||
        (window as unknown as { SpeechRecognition?: unknown; webkitSpeechRecognition?: unknown })
          .webkitSpeechRecognition ||
        navigator.mediaDevices?.getUserMedia,
    );

  const modeTintColor =
    activeDockMode === 'image'
      ? '#10B981'
      : activeDockMode === 'video'
        ? '#F59E0B'
        : activeDockMode === 'debate'
          ? '#A855F7'
          : activeDockMode === 'fast'
            ? '#06B6D4'
            : 'var(--accent-primary)';

  const dockBorderColor = isFocused
    ? activeDockMode === 'image'
      ? 'rgba(16, 185, 129, 0.58)'
      : activeDockMode === 'video'
        ? 'rgba(245, 158, 11, 0.58)'
        : activeDockMode === 'debate'
          ? 'rgba(168, 85, 247, 0.6)'
          : activeDockMode === 'fast'
            ? 'rgba(6, 182, 212, 0.58)'
            : 'var(--accent-border)'
    : 'var(--border-subtle)';

  const dockUnderGlow =
    activeDockMode === 'image'
      ? 'rgba(16, 185, 129, 0.22)'
      : activeDockMode === 'video'
        ? 'rgba(245, 158, 11, 0.22)'
        : activeDockMode === 'debate'
          ? 'rgba(168, 85, 247, 0.24)'
          : activeDockMode === 'fast'
            ? 'rgba(6, 182, 212, 0.22)'
            : 'var(--ambient-glow-1)';

  const sendButtonGlow =
    activeDockMode === 'image'
      ? 'rgba(16, 185, 129, 0.45)'
      : activeDockMode === 'video'
        ? 'rgba(245, 158, 11, 0.45)'
        : activeDockMode === 'debate'
          ? 'rgba(168, 85, 247, 0.48)'
          : activeDockMode === 'fast'
            ? 'rgba(6, 182, 212, 0.45)'
            : 'var(--accent-border)';

  const showKeyboardDismiss = Boolean(isKeyboardOpen || (isFocused && isCompactViewport));

  return (
    <div
      className={`w-full max-w-[780px] mx-auto transition-[padding] duration-150 ${
        isFrontPage
          ? 'px-0 py-0'
          : isKeyboardOpen
            ? 'px-2.5 sm:px-4 pb-1.5 pt-1'
            : 'px-2.5 sm:px-4 pb-3 sm:pb-4 pt-1.5'
      }`}
      style={
        isFrontPage
          ? undefined
          : {
              paddingBottom: isKeyboardOpen
                ? 'max(0.375rem, env(safe-area-inset-bottom))'
                : 'max(0.75rem, env(safe-area-inset-bottom))',
            }
      }
    >
      {/* Hidden native inputs for instant file, image & camera capture from the + popover */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept=".txt,.md,.json,.csv,.js,.jsx,.ts,.tsx,.py,.html,.css,.sql,.xml,.yaml,.yml,.log,.pdf,.docx,.png,.jpg,.jpeg,.webp,.gif"
        className="hidden"
        onChange={(e) => void handleAttachFiles(e.target.files, 'file')}
      />
      <input
        ref={imageInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif,image/*"
        className="hidden"
        onChange={(e) => void handleAttachFiles(e.target.files, 'image')}
      />
      <input
        ref={cameraInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        onChange={(e) => void handleAttachFiles(e.target.files, 'image')}
      />

      {/* Single-Elevation Precision Glass Command Surface */}
      <div className="relative">
        {/* Subtle Contextual Ambient Illumination Beneath Surface */}
        <motion.div
          aria-hidden="true"
          animate={{
            opacity: isFocused ? 0.72 : isFrontPage ? 0.36 : 0.16,
          }}
          transition={{ duration: 0.28, ease: EASE_OUT_EXPO }}
          className="pointer-events-none absolute -inset-x-4 -bottom-4 -top-2 rounded-[32px]"
          style={{
            background: `radial-gradient(ellipse 72% 78% at 50% 60%, ${dockUnderGlow}, transparent 74%)`,
            willChange: 'opacity',
          }}
        />

        <div
          className={`relative border transition-[border-color,box-shadow] duration-200 ultron-dock-glass ${
            isFrontPage ? 'rounded-[28px]' : 'rounded-[24px]'
          }`}
          style={{
            borderColor: isFocused ? dockBorderColor : 'var(--border-strong)',
            boxShadow: isFocused
              ? `0 22px 54px -18px var(--core-glow), 0 0 0 1.5px ${dockBorderColor}`
              : undefined,
          }}
        >
          {/* Subtle Top Hairline Light Sweep on Focus / Polish */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-6 top-0 h-[1px] overflow-hidden rounded-t-[24px]"
          >
            <motion.div
              className="w-full h-full"
              animate={{ opacity: isFocused ? 0.85 : 0.25 }}
              transition={{ duration: 0.22 }}
              style={{
                background: `linear-gradient(90deg, transparent 8%, ${modeTintColor} 50%, transparent 92%)`,
              }}
            />
            {focusSweepSeq > 0 && !prefersReducedMotion && (
              <motion.span
                key={`focus-sweep-${focusSweepSeq}`}
                initial={{ x: '-110%', opacity: 0 }}
                animate={{ x: '115%', opacity: [0, 0.85, 0] }}
                transition={{ duration: 0.55, ease: EASE_OUT_EXPO }}
                className="absolute inset-y-0 left-0 w-1/2"
                style={{
                  background: `linear-gradient(90deg, transparent 0%, ${modeTintColor} 48%, rgba(255,255,255,0.8) 55%, transparent 100%)`,
                  willChange: 'transform, opacity',
                }}
              />
            )}
          </div>

          {/* SINGLE MINIMALIST COMPOSER BAR: Mode Switcher + Functional Model Dropdown + Icon Tools */}
          {!isFrontPage && (
            <div
              className="px-3 sm:px-3.5 py-2 border-b flex items-center justify-between gap-2"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              <LayoutGroup id="dock-mode-tabs" inherit={false}>
                <div
                  role="tablist"
                  aria-label="Composer mode"
                  className="flex items-center gap-0.5 p-0.5 rounded-xl overflow-x-auto no-scrollbar min-w-0"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                  }}
                >
                  {DOCK_MODES.map((opt) => {
                    const active = activeDockMode === opt.id;
                    return (
                      <motion.button
                        key={opt.id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        title={opt.tooltip}
                        aria-label={opt.label}
                        whileHover={prefersReducedMotion ? undefined : { y: -0.5 }}
                        whileTap={prefersReducedMotion ? undefined : TACTILE_TAP}
                        transition={TACTILE_TRANSITION}
                        onClick={() => handleSelectDockMode(opt.id)}
                        className={`relative min-h-[26px] ${
                          active ? 'px-2.5' : 'px-2'
                        } py-1 rounded-[9px] text-[11.5px] font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer touch-manipulation transition-colors`}
                        style={{
                          color: active ? 'var(--text-primary)' : 'var(--text-muted)',
                        }}
                      >
                        {active && (
                          <motion.span
                            layoutId="dock-mode-selector"
                            transition={prefersReducedMotion ? { duration: 0.1 } : TAB_SPRING}
                            className="absolute inset-0 rounded-[9px] border shadow-xs"
                            style={{
                              backgroundColor: 'var(--bg-surface-solid)',
                              borderColor:
                                opt.id === 'normal' ? 'var(--border-subtle)' : `${opt.tint}55`,
                            }}
                          />
                        )}
                        <span className="relative z-10 inline-flex items-center gap-1.5">
                          <span style={{ color: active ? opt.tint : undefined }}>{opt.icon}</span>
                          <span className={active ? 'inline font-medium' : 'hidden md:inline'}>
                            {opt.label}
                          </span>
                        </span>
                      </motion.button>
                    );
                  })}
                </div>
              </LayoutGroup>

              <div className="flex items-center gap-1 shrink-0">
                {/* Functional Model Selection Dropdown */}
                {outputType === 'chat' && onSelectModel && (
                  <div ref={modelMenuRef} className="relative shrink-0">
                    <motion.button
                      type="button"
                      onClick={() => setModelMenuOpen((prev) => !prev)}
                      aria-haspopup="listbox"
                      aria-expanded={modelMenuOpen}
                      aria-label={`Select AI model. Current: ${activeStudioModel.label}`}
                      title={`Model: ${activeStudioModel.label} â€” ${activeStudioModel.hint}`}
                      whileHover={prefersReducedMotion ? undefined : { y: -0.5 }}
                      whileTap={prefersReducedMotion ? undefined : TACTILE_TAP}
                      transition={TACTILE_TRANSITION}
                      className="h-7 px-2.5 rounded-lg inline-flex items-center gap-1.5 text-[11.5px] font-medium cursor-pointer touch-manipulation transition-colors hover:bg-black/[0.045]"
                      style={{
                        backgroundColor: modelMenuOpen ? 'var(--bg-elevated)' : 'transparent',
                        color: 'var(--text-primary)',
                      }}
                    >
                      <span
                        aria-hidden="true"
                        className="w-1.5 h-1.5 rounded-full shrink-0"
                        style={{ backgroundColor: modeTintColor }}
                      />
                      <span className="hidden sm:inline whitespace-nowrap">
                        {activeStudioModel.label}
                      </span>
                      <span className="sm:hidden whitespace-nowrap">
                        {activeStudioModel.shortLabel}
                      </span>
                      <motion.span
                        animate={{ rotate: modelMenuOpen ? 180 : 0 }}
                        transition={prefersReducedMotion ? { duration: 0.08 } : { duration: 0.16 }}
                        className="inline-flex opacity-55"
                        aria-hidden="true"
                      >
                        <ChevronDown className="w-3 h-3" />
                      </motion.span>
                    </motion.button>

                    <AnimatePresence>
                      {modelMenuOpen && (
                        <motion.div
                          role="listbox"
                          aria-label="Choose AI model"
                          variants={POPOVER_VARIANTS}
                          initial="hidden"
                          animate="visible"
                          exit="exit"
                          className="absolute right-0 bottom-full mb-2 w-64 rounded-2xl border p-1.5 z-50 ultron-dock-glass"
                          style={{
                            borderColor: 'var(--border-strong)',
                            willChange: 'transform, opacity',
                          }}
                        >
                          <div className="px-2.5 pt-1 pb-1.5 flex items-center justify-between">
                            <span
                              className="text-[11px] font-medium"
                              style={{ color: 'var(--text-muted)' }}
                            >
                              Model engine
                            </span>
                            <span
                              className="text-[10.5px] font-mono tabular-nums"
                              style={{ color: 'var(--text-muted)' }}
                            >
                              {STUDIO_MODEL_PILLS.length} tiers
                            </span>
                          </div>
                          <div className="space-y-0.5">
                            {STUDIO_MODEL_PILLS.map((pill) => {
                              const isSelected = selectedModelId === pill.id;
                              return (
                                <button
                                  key={pill.id}
                                  type="button"
                                  role="option"
                                  aria-selected={isSelected}
                                  onClick={() => {
                                    onSelectModel(pill.id);
                                    setModelMenuOpen(false);
                                  }}
                                  className="w-full flex items-center justify-between gap-2.5 px-2.5 py-2 rounded-xl text-left transition-colors cursor-pointer hover:bg-black/[0.045]"
                                  style={{
                                    backgroundColor: isSelected
                                      ? 'var(--accent-soft)'
                                      : 'transparent',
                                  }}
                                >
                                  <div className="min-w-0">
                                    <div
                                      className="text-xs font-medium truncate"
                                      style={{ color: 'var(--text-primary)' }}
                                    >
                                      {pill.label}
                                    </div>
                                    <div
                                      className="text-[11px] truncate"
                                      style={{ color: 'var(--text-muted)' }}
                                    >
                                      {pill.hint}
                                    </div>
                                  </div>
                                  {isSelected && (
                                    <Check
                                      className="w-3.5 h-3.5 shrink-0"
                                      style={{ color: modeTintColor }}
                                      aria-hidden="true"
                                    />
                                  )}
                                </button>
                              );
                            })}
                          </div>
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </div>
                )}

                <motion.button
                  type="button"
                  whileHover={prefersReducedMotion ? undefined : { y: -0.5 }}
                  whileTap={prefersReducedMotion ? undefined : TACTILE_TAP}
                  transition={TACTILE_TRANSITION}
                  onClick={() => onOpenDrawer('roles')}
                  title={`Persona: ${activeRoleName}${enabledSkillsCount > 0 ? ` (+${enabledSkillsCount} skills)` : ''} Â· Configure roles & tools`}
                  aria-label={`Configure persona: ${activeRoleName}`}
                  className="hidden sm:inline-flex items-center justify-center gap-1 h-7 px-2 rounded-lg text-[11px] font-medium cursor-pointer transition-colors hover:bg-black/[0.045]"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  <SlidersHorizontal className="w-3.5 h-3.5 shrink-0" style={{ color: modeTintColor }} />
                  {enabledSkillsCount > 0 && (
                    <span
                      className="font-mono text-[10px] tabular-nums"
                      style={{ color: modeTintColor }}
                    >
                      {enabledSkillsCount}
                    </span>
                  )}
                </motion.button>

                <motion.button
                  type="button"
                  whileHover={prefersReducedMotion ? undefined : { y: -0.5 }}
                  whileTap={prefersReducedMotion ? undefined : TACTILE_TAP}
                  transition={TACTILE_TRANSITION}
                  onClick={() => {
                    stopAllMicInput(true);
                    setVoiceStatus('');
                    onOpenLiveVoiceOrb();
                  }}
                  title="Live Voice Mode"
                  aria-label="Launch Live Voice Mode"
                  className="inline-flex items-center justify-center w-7 h-7 rounded-lg cursor-pointer transition-colors hover:bg-black/[0.045]"
                  style={{ color: modeTintColor }}
                >
                  <AudioWaveform className="w-3.5 h-3.5 shrink-0" />
                </motion.button>
              </div>
            </div>
          )}

          {/* Strong Debate Prompt Emphasizer Clarifying Chips */}
          <AnimatePresence initial={false}>
            {mode === 'debate' &&
              outputType === 'chat' &&
              emphasizeChips.length > 0 &&
              !isGenerating && (
                <motion.div
                  key="debate-emphasize-chips"
                  initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: -4 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: -4 }}
                  transition={{ duration: 0.18, ease: EASE_OUT_EXPO }}
                  className="px-4 pt-2.5 pb-1.5 border-b flex flex-wrap items-center gap-1.5"
                  style={{ borderColor: 'var(--border-subtle)' }}
                >
                  <span
                    className="text-[11px] font-medium mr-0.5 inline-flex items-center gap-1 shrink-0"
                    style={{ color: '#A855F7' }}
                  >
                    <Scale className="w-3 h-3" />
                    Council focus:
                  </span>
                  {emphasizeChips.map((chip, idx) => (
                    <motion.button
                      key={`${chip.label}-${idx}`}
                      type="button"
                      whileHover={prefersReducedMotion ? undefined : TACTILE_HOVER}
                      whileTap={prefersReducedMotion ? undefined : TACTILE_TAP}
                      transition={TACTILE_TRANSITION}
                      onClick={() => onSelectEmphasizeChip?.(chip)}
                      title={chip.focus}
                      className="px-2.5 py-1 rounded-lg text-[11px] font-medium border transition-colors hover:bg-purple-500/15 cursor-pointer touch-manipulation"
                      style={{
                        borderColor: 'rgba(168, 85, 247, 0.36)',
                        backgroundColor: 'rgba(168, 85, 247, 0.08)',
                        color: 'var(--text-primary)',
                      }}
                    >
                      {chip.label}
                    </motion.button>
                  ))}
                  {onDismissEmphasizeChips && (
                    <button
                      type="button"
                      onClick={onDismissEmphasizeChips}
                      aria-label="Dismiss focus options"
                      className="ml-auto p-1 rounded-lg hover:bg-white/10 transition-colors cursor-pointer"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      <X className="w-3 h-3" />
                    </button>
                  )}
                </motion.div>
              )}
          </AnimatePresence>

            {/* Image / Video Studio Options (only shown when Image or Video mode is active) */}
            <AnimatePresence initial={false}>
              {(outputType === 'image' || outputType === 'video') && (
                <motion.div
                  key="media-studio-tray"
                  initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: -4 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: -4 }}
                  transition={{ duration: 0.18, ease: EASE_OUT_EXPO }}
                  className="overflow-hidden rounded-t-[21px]"
                >
                  <MediaStudioBar
                    outputType={outputType}
                    imageStyle={imageStyle}
                    onImageStyleChange={(nextStyle) => {
                      onImageStyleChange(nextStyle);
                      if (onTogglePreferSvgDiagram) {
                        onTogglePreferSvgDiagram(nextStyle === 'diagram');
                      }
                    }}
                    imageAspectRatio={imageAspectRatio}
                    onImageAspectRatioChange={onImageAspectRatioChange}
                    videoMotion={videoMotion}
                    onVideoMotionChange={onVideoMotionChange}
                    videoAspectRatio={videoAspectRatio}
                    onVideoAspectRatioChange={onVideoAspectRatioChange}
                    autoEnhancePrompt={autoEnhancePrompt}
                    onToggleAutoEnhancePrompt={onToggleAutoEnhancePrompt}
                    onBackToChat={() => onOutputTypeChange('chat')}
                    onSelectStarterPrompt={(prompt, opts) => {
                      onInputChange(prompt);
                      if (outputType === 'image' && opts?.style) {
                        onImageStyleChange(opts.style);
                        if (onTogglePreferSvgDiagram) {
                          onTogglePreferSvgDiagram(opts.style === 'diagram');
                        }
                      }
                      if (outputType === 'video' && opts?.motion) {
                        onVideoMotionChange(opts.motion);
                      }
                    }}
                  />
                </motion.div>
              )}
            </AnimatePresence>

            {/* Compact Removable Attachment Chips Sliding In Above Textarea */}
            <AnimatePresence initial={false}>
              {attachments.length > 0 && (
                <motion.div
                  key="attachment-chip-tray"
                  initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: -6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: -6 }}
                  transition={{ duration: 0.16, ease: EASE_OUT_EXPO }}
                  className="px-4 sm:px-5 pt-3 flex flex-wrap gap-1.5"
                >
                  <AnimatePresence initial={false}>
                    {attachments.map((att, idx) => (
                      <motion.span
                        key={att.id}
                        initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.9, y: 5 }}
                        animate={{ opacity: 1, scale: 1, y: 0 }}
                        exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.86, y: -4 }}
                        transition={
                          prefersReducedMotion
                            ? { duration: 0.1 }
                            : {
                                duration: 0.18,
                                ease: EASE_OUT_EXPO,
                                delay: Math.min(idx * 0.025, 0.1),
                              }
                        }
                        className="inline-flex items-center gap-1.5 pl-2 pr-1.5 py-1 rounded-xl border text-xs ultron-glass"
                        style={{
                          borderColor:
                            att.warnings && att.warnings.length > 0
                              ? 'rgba(245, 158, 11, 0.42)'
                              : 'var(--border-subtle)',
                          color: 'var(--text-secondary)',
                          willChange: 'transform, opacity',
                        }}
                        title={
                          att.warnings && att.warnings.length > 0
                            ? `${att.name} Â· ${att.warnings.join(' ')}`
                            : att.name
                        }
                      >
                        {att.previewUrl ? (
                          <img
                            src={att.previewUrl}
                            alt={att.name}
                            className="w-5 h-5 rounded-md object-cover shrink-0 border"
                            style={{ borderColor: 'var(--border-subtle)' }}
                          />
                        ) : att.type === 'url' ? (
                          <Globe
                            className="w-3.5 h-3.5 shrink-0"
                            style={{ color: modeTintColor }}
                          />
                        ) : (
                          <FileCode2
                            className="w-3.5 h-3.5 shrink-0"
                            style={{ color: modeTintColor }}
                          />
                        )}
                        <span className="truncate max-w-[160px]">{att.name}</span>
                        {att.warnings && att.warnings.length > 0 && (
                          <AlertTriangle
                            className="w-3.5 h-3.5 shrink-0 text-amber-400"
                            aria-label={att.warnings.join(' ')}
                          />
                        )}
                        <button
                          type="button"
                          onClick={() => onRemoveAttachment(att.id)}
                          aria-label={`Remove ${att.name}`}
                          className="p-0.5 rounded-full hover:bg-white/10 hover:text-rose-400 transition-colors cursor-pointer"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </motion.span>
                    ))}
                  </AnimatePresence>
                </motion.div>
              )}
            </AnimatePresence>

            {/* Auto-Expanding Fluid Textarea Bay */}
            <div
              className="relative px-4 sm:px-5 pt-3.5 sm:pt-4 pb-1.5 cursor-text"
              onClick={() => textareaRef.current?.focus()}
            >
              {/* Crisp Zero-Blur Polish Highlight Flash */}
              {polishPulseSeq > 0 && !prefersReducedMotion && (
                <motion.div
                  key={`polish-flash-${polishPulseSeq}`}
                  aria-hidden="true"
                  initial={{ opacity: 0.22 }}
                  animate={{ opacity: 0 }}
                  transition={{ duration: 0.42, ease: EASE_OUT_EXPO }}
                  className="pointer-events-none absolute inset-x-3 top-2 bottom-0.5 rounded-2xl"
                  style={{
                    backgroundColor: 'var(--accent-soft)',
                    willChange: 'opacity',
                  }}
                />
              )}
              {!input && (
                <div className="pointer-events-none absolute inset-x-4 sm:inset-x-5 top-3.5 sm:top-4 h-[42px] flex items-center overflow-hidden">
                  <AnimatePresence mode="wait" initial={false}>
                    <motion.span
                      key={placeholderText}
                      initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: 4 }}
                      animate={{ opacity: isFocused ? 0.56 : 0.78, y: 0 }}
                      exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: -4 }}
                      transition={{ duration: 0.16, ease: EASE_OUT_EXPO }}
                      className="text-[15.5px] sm:text-[16.5px] leading-relaxed truncate"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      {placeholderText}
                    </motion.span>
                  </AnimatePresence>
                </div>
              )}
              <motion.div
                animate={
                  polishAnimating && !prefersReducedMotion
                    ? { opacity: 0.78, y: 2 }
                    : { opacity: 1, y: 0 }
                }
                transition={{ duration: 0.18, ease: EASE_OUT_EXPO }}
              >
                <textarea
                  ref={textareaRef}
                  rows={1}
                  value={input}
                  enterKeyHint="send"
                  onFocus={() => {
                    setIsFocused(true);
                    if (!prefersReducedMotion) {
                      setFocusSweepSeq((s) => s + 1);
                    }
                    onComposerFocusChange?.(true);
                  }}
                  onBlur={() => {
                    setIsFocused(false);
                    onComposerFocusChange?.(false);
                  }}
                  onChange={(e) => onInputChange(e.target.value)}
                  onKeyDown={handleKeyDown}
                  aria-label={placeholderText}
                  className="ultron-composer-input relative z-10 w-full bg-transparent text-[15.5px] sm:text-[16.5px] leading-relaxed border-0 outline-none focus:outline-none focus-visible:outline-none focus:ring-0 resize-none py-2.5 ultron-composer-scroll"
                  style={{
                    color: 'var(--text-primary)',
                    caretColor: modeTintColor,
                    maxHeight: isKeyboardOpen ? 92 : 176,
                  }}
                />
              </motion.div>
            </div>

            {/* Bottom Action Deck: Sculpted Attach Capsule + Quick Tools on Left; Audio/Mic/Send on Right */}
            <div
              className="px-3 sm:px-4 pb-2.5 pt-1.5 border-t flex items-center justify-between gap-2"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              {/* Left Cluster: Sculpted + Attach Capsule & Quick Tone / Study Pack Triggers */}
              <div className="flex items-center gap-1.5 sm:gap-2 min-w-0">
                <div ref={plusMenuRef} className="relative shrink-0">
                  <motion.button
                    type="button"
                    whileHover={prefersReducedMotion ? undefined : TACTILE_HOVER}
                    whileTap={prefersReducedMotion ? undefined : TACTILE_TAP}
                    transition={TACTILE_TRANSITION}
                    onClick={() => setPlusMenuOpen((prev) => !prev)}
                    aria-expanded={plusMenuOpen}
                    aria-haspopup="menu"
                    aria-label="Attachments and workspace tools"
                    title="Attach files, images, camera, Google Drive, or workspace options"
                    className={`relative h-9 ${
                      isFrontPage ? 'w-9 rounded-full justify-center' : 'px-2.5 sm:px-3 rounded-xl'
                    } border inline-flex items-center gap-1.5 text-xs font-medium transition-colors hover:bg-black/[0.045] dark:hover:bg-white/10 cursor-pointer touch-manipulation`}
                    style={{
                      backgroundColor: plusMenuOpen ? 'var(--accent-soft)' : 'var(--bg-input)',
                      borderColor: plusMenuOpen ? 'var(--accent-border)' : 'var(--border-subtle)',
                      color: plusMenuOpen ? 'var(--accent-primary)' : 'var(--text-secondary)',
                    }}
                  >
                    <motion.span
                      animate={{ rotate: plusMenuOpen && !prefersReducedMotion ? 45 : 0 }}
                      transition={TACTILE_TRANSITION}
                      className="flex items-center justify-center"
                    >
                      <Plus className="w-4 h-4" style={{ color: modeTintColor }} />
                    </motion.span>
                    {!isFrontPage && <span className="hidden sm:inline">Attach</span>}
                    {attachments.length > 0 && (
                      <span
                        className="font-mono text-[10px] px-1 rounded-md"
                        style={{
                          backgroundColor: 'var(--bg-elevated)',
                          color: modeTintColor,
                        }}
                      >
                        {attachments.length}
                      </span>
                    )}
                  </motion.button>

                  {/* Crisp Glassmorphic + Attachment & Secondary Controls Popover */}
                  <AnimatePresence>
                    {plusMenuOpen && (
                      <motion.div
                        role="menu"
                        variants={POPOVER_VARIANTS}
                        initial="hidden"
                        animate="visible"
                        exit="exit"
                        className="absolute bottom-11 left-0 z-40 w-60 rounded-2xl border p-1.5 shadow-2xl ultron-dock-glass"
                        style={{
                          borderColor: 'var(--border-strong)',
                          willChange: 'transform, opacity',
                        }}
                      >
                        <div className="space-y-0.5">
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => fileInputRef.current?.click()}
                            className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-xl text-xs font-medium transition-colors hover:bg-white/10 cursor-pointer text-left"
                            style={{ color: 'var(--text-primary)' }}
                          >
                            <FileUp className="w-3.5 h-3.5 shrink-0" style={{ color: modeTintColor }} />
                            <span>Upload file</span>
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => imageInputRef.current?.click()}
                            className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-xl text-xs font-medium transition-colors hover:bg-white/10 cursor-pointer text-left"
                            style={{ color: 'var(--text-primary)' }}
                          >
                            <ImageIcon className="w-3.5 h-3.5 shrink-0" style={{ color: modeTintColor }} />
                            <span>Upload image</span>
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => cameraInputRef.current?.click()}
                            className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-xl text-xs font-medium transition-colors hover:bg-white/10 cursor-pointer text-left"
                            style={{ color: 'var(--text-primary)' }}
                          >
                            <Camera className="w-3.5 h-3.5 shrink-0" style={{ color: modeTintColor }} />
                            <span>Camera photo</span>
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              setPlusMenuOpen(false);
                              onOpenDrawer('connectors');
                            }}
                            className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-xl text-xs font-medium transition-colors hover:bg-white/10 cursor-pointer text-left"
                            style={{ color: 'var(--text-primary)' }}
                          >
                            <Globe className="w-3.5 h-3.5 shrink-0" style={{ color: modeTintColor }} />
                            <span>Attach web URL</span>
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              setPlusMenuOpen(false);
                              onOpenDrawer('drive');
                            }}
                            className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-xl text-xs font-medium transition-colors hover:bg-white/10 cursor-pointer text-left"
                            style={{ color: 'var(--text-primary)' }}
                          >
                            <HardDrive className="w-3.5 h-3.5 shrink-0" style={{ color: modeTintColor }} />
                            <span>Attach from Google Drive</span>
                          </button>
                          {false && onOpenVisualRegionSearch && (
                            <button
                              type="button"
                              role="menuitem"
                              onClick={() => {
                                setPlusMenuOpen(false);
                                onOpenVisualRegionSearch();
                              }}
                              className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-xl text-xs font-medium transition-colors hover:bg-white/10 cursor-pointer text-left"
                              style={{ color: 'var(--text-primary)' }}
                            >
                              <Sparkles className="w-3.5 h-3.5 shrink-0" style={{ color: modeTintColor }} />
                              <span>Visual Region Search</span>
                            </button>
                          )}
                        </div>

                        <div
                          className="my-1.5 border-t"
                          style={{ borderColor: 'var(--border-subtle)' }}
                        />

                        {/* Secondary Workspace Controls */}
                        <div className="space-y-0.5">
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              setPlusMenuOpen(false);
                              onOpenDrawer('roles');
                            }}
                            className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl text-xs transition-colors hover:bg-white/10 cursor-pointer text-left"
                            style={{ color: 'var(--text-secondary)' }}
                          >
                            <span className="inline-flex items-center gap-2.5 min-w-0">
                              <SlidersHorizontal className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-muted)' }} />
                              <span className="truncate">{activeRoleName}</span>
                            </span>
                            {enabledSkillsCount > 0 && (
                              <span className="text-[11px] font-mono shrink-0" style={{ color: modeTintColor }}>
                                +{enabledSkillsCount}
                              </span>
                            )}
                          </button>

                          {onOpenStudyPack && (
                            <button
                              type="button"
                              role="menuitem"
                              onClick={() => {
                                setPlusMenuOpen(false);
                                onOpenStudyPack();
                              }}
                              className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-xl text-xs transition-colors hover:bg-white/10 cursor-pointer text-left"
                              style={{ color: 'var(--text-secondary)' }}
                            >
                              <BookOpen className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-muted)' }} />
                              <span>Study Pack</span>
                            </button>
                          )}

                          {onChangeWebSearchMode && outputType === 'chat' && (
                            <button
                              type="button"
                              role="menuitem"
                              onClick={cycleWebSearch}
                              title={webSearchTooltip[webSearchMode]}
                              className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl text-xs transition-colors hover:bg-white/10 cursor-pointer text-left"
                              style={{ color: 'var(--text-secondary)' }}
                            >
                              <span className="inline-flex items-center gap-2.5">
                                <Globe
                                  className="w-3.5 h-3.5 shrink-0"
                                  style={{
                                    color:
                                      webSearchMode === 'on'
                                        ? modeTintColor
                                        : 'var(--text-muted)',
                                  }}
                                />
                                <span>Web search</span>
                              </span>
                              <span
                                className="text-[11px]"
                                style={{
                                  color:
                                    webSearchMode === 'on'
                                      ? modeTintColor
                                      : 'var(--text-muted)',
                                }}
                              >
                                {webSearchShortLabel[webSearchMode]}
                              </span>
                            </button>
                          )}

                          {onChangePreferredTone && (
                            <button
                              type="button"
                              role="menuitem"
                              onClick={cycleTone}
                              className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl text-xs transition-colors hover:bg-white/10 cursor-pointer text-left"
                              style={{ color: 'var(--text-secondary)' }}
                            >
                              <span className="inline-flex items-center gap-2.5">
                                <Feather className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-muted)' }} />
                                <span>Tone</span>
                              </span>
                              <span className="text-[11px]" style={{ color: modeTintColor }}>
                                {activeTonePreset.shortLabel}
                              </span>
                            </button>
                          )}

                          <button
                            type="button"
                            role="menuitem"
                            onClick={cycleAutoVoice}
                            className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl text-xs transition-colors hover:bg-white/10 cursor-pointer text-left"
                            style={{ color: 'var(--text-secondary)' }}
                          >
                            <span className="inline-flex items-center gap-2.5">
                              {autoVoiceMode === 'off' ? (
                                <VolumeX className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-muted)' }} />
                              ) : (
                                <Volume2 className="w-3.5 h-3.5 shrink-0" style={{ color: modeTintColor }} />
                              )}
                              <span>Auto-read</span>
                            </span>
                            <span className="text-[11px]" style={{ color: autoVoiceMode !== 'off' ? modeTintColor : 'var(--text-muted)' }}>
                              {autoVoiceLabel[autoVoiceMode]}
                            </span>
                          </button>

                          {onToggleAutoFixOnSend && (
                            <button
                              type="button"
                              role="menuitem"
                              onClick={() => onToggleAutoFixOnSend(!autoFixOnSend)}
                              className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl text-xs transition-colors hover:bg-white/10 cursor-pointer text-left"
                              style={{ color: 'var(--text-secondary)' }}
                            >
                              <span className="inline-flex items-center gap-2.5">
                                <SpellCheck
                                  className="w-3.5 h-3.5 shrink-0"
                                  style={{ color: autoFixOnSend ? modeTintColor : 'var(--text-muted)' }}
                                />
                                <span>Auto-fix on send</span>
                              </span>
                              <span
                                className="text-[11px]"
                                style={{ color: autoFixOnSend ? modeTintColor : 'var(--text-muted)' }}
                              >
                                {autoFixOnSend ? 'On' : 'Off'}
                              </span>
                            </button>
                          )}

                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => onToggleAutoEnhancePrompt(!autoEnhancePrompt)}
                            className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl text-xs transition-colors hover:bg-white/10 cursor-pointer text-left"
                            style={{ color: 'var(--text-secondary)' }}
                          >
                            <span className="inline-flex items-center gap-2.5">
                              <Wand2 className="w-3.5 h-3.5 shrink-0" style={{ color: autoEnhancePrompt ? modeTintColor : 'var(--text-muted)' }} />
                              <span>Auto-enhance</span>
                            </span>
                            <span className="text-[11px]" style={{ color: autoEnhancePrompt ? modeTintColor : 'var(--text-muted)' }}>
                              {autoEnhancePrompt ? 'On' : 'Off'}
                            </span>
                          </button>

                          {onToggleTaskPlanning && outputType === 'chat' && (
                            <button
                              type="button"
                              role="menuitem"
                              onClick={() => onToggleTaskPlanning(!enableTaskPlanning)}
                              title="Adaptive Task Planning & Bounded Execution"
                              className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl text-xs transition-colors hover:bg-white/10 cursor-pointer text-left"
                              style={{ color: 'var(--text-secondary)' }}
                            >
                              <span className="inline-flex items-center gap-2.5">
                                <Sparkles
                                  className="w-3.5 h-3.5 shrink-0"
                                  style={{ color: enableTaskPlanning ? modeTintColor : 'var(--text-muted)' }}
                                />
                                <span>Task Plan</span>
                              </span>
                              <span
                                className="text-[11px]"
                                style={{ color: enableTaskPlanning ? modeTintColor : 'var(--text-muted)' }}
                              >
                                {enableTaskPlanning ? 'On' : 'Off'}
                              </span>
                            </button>
                          )}

                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              setPlusMenuOpen(false);
                              stopAllMicInput(true);
                              setVoiceStatus('');
                              onOpenLiveVoiceOrb();
                            }}
                            className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-xl text-xs transition-colors hover:bg-white/10 cursor-pointer text-left"
                            style={{ color: 'var(--text-secondary)' }}
                          >
                            <AudioWaveform className="w-3.5 h-3.5 shrink-0" style={{ color: modeTintColor }} />
                            <span>Live voice mode</span>
                          </button>
                        </div>
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>

                {/* Explicit Web Search Preference Toggle (Auto / On / Off) */}
                {!isFrontPage && onChangeWebSearchMode && outputType === 'chat' && (
                  <motion.button
                    type="button"
                    data-testid="web-search-toggle"
                    whileHover={prefersReducedMotion ? undefined : TACTILE_HOVER}
                    whileTap={prefersReducedMotion ? undefined : TACTILE_TAP}
                    transition={TACTILE_TRANSITION}
                    onClick={cycleWebSearch}
                    title={webSearchTooltip[webSearchMode]}
                    aria-label={`Web search: ${webSearchShortLabel[webSearchMode]}`}
                    className="hidden sm:inline-flex items-center gap-1.5 h-9 px-2.5 rounded-xl border text-xs font-medium transition-colors hover:bg-white/10 cursor-pointer"
                    style={{
                      backgroundColor:
                        webSearchMode === 'on' ? 'var(--accent-soft)' : 'var(--bg-input)',
                      borderColor:
                        webSearchMode === 'on'
                          ? 'var(--accent-border)'
                          : 'var(--border-subtle)',
                      color:
                        webSearchMode === 'on'
                          ? modeTintColor
                          : webSearchMode === 'off'
                            ? 'var(--text-muted)'
                            : 'var(--text-secondary)',
                    }}
                  >
                    <Globe
                      className="w-3.5 h-3.5 shrink-0"
                      style={{
                        color:
                          webSearchMode === 'on'
                            ? modeTintColor
                            : webSearchMode === 'off'
                              ? 'var(--text-muted)'
                              : modeTintColor,
                      }}
                    />
                    <span>Web: {webSearchShortLabel[webSearchMode]}</span>
                  </motion.button>
                )}

                {/* Adaptive Task Planning Toggle on Desktop */}
                {!isFrontPage && onToggleTaskPlanning && outputType === 'chat' && mode === 'normal' && (
                  <motion.button
                    type="button"
                    data-testid="task-planning-toggle"
                    whileHover={prefersReducedMotion ? undefined : TACTILE_HOVER}
                    whileTap={prefersReducedMotion ? undefined : TACTILE_TAP}
                    transition={TACTILE_TRANSITION}
                    onClick={() => onToggleTaskPlanning(!enableTaskPlanning)}
                    title={
                      enableTaskPlanning
                        ? 'Adaptive Task Planning: On (decomposes multi-step tasks with checkpoints & approval gates)'
                        : 'Adaptive Task Planning: Off (click to enable multi-step task planning & execution)'
                    }
                    aria-pressed={enableTaskPlanning}
                    className="hidden sm:inline-flex items-center gap-1.5 h-9 px-2.5 rounded-xl border text-xs font-medium transition-colors hover:bg-white/10 cursor-pointer"
                    style={{
                      backgroundColor: enableTaskPlanning ? 'var(--accent-soft)' : 'var(--bg-input)',
                      borderColor: enableTaskPlanning ? 'var(--accent-border)' : 'var(--border-subtle)',
                      color: enableTaskPlanning ? modeTintColor : 'var(--text-secondary)',
                    }}
                  >
                    <Sparkles
                      className="w-3.5 h-3.5 shrink-0"
                      style={{ color: enableTaskPlanning ? modeTintColor : 'var(--text-muted)' }}
                    />
                    <span>Plan: {enableTaskPlanning ? 'On' : 'Off'}</span>
                  </motion.button>
                )}

                {/* Quick Tone Preset Pill on Desktop */}
                {!isFrontPage && onChangePreferredTone && (
                  <motion.button
                    type="button"
                    whileHover={prefersReducedMotion ? undefined : TACTILE_HOVER}
                    whileTap={prefersReducedMotion ? undefined : TACTILE_TAP}
                    transition={TACTILE_TRANSITION}
                    onClick={cycleTone}
                    title={`Response tone: ${activeTonePreset.shortLabel} (click to cycle)`}
                    className="hidden sm:inline-flex items-center gap-1.5 h-9 px-2.5 rounded-xl border text-xs font-medium transition-colors hover:bg-white/10 cursor-pointer"
                    style={{
                      backgroundColor: 'var(--bg-input)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-secondary)',
                    }}
                  >
                    <Feather className="w-3.5 h-3.5 shrink-0" style={{ color: modeTintColor }} />
                    <span>{activeTonePreset.shortLabel}</span>
                  </motion.button>
                )}

              </div>

              {/* Right Cluster: Contextual Polish, Auto-Voice Toggle, Dictation Mic, Sculptural Launch Send */}
              <div className="flex items-center gap-1.5 shrink-0">
                {showKeyboardDismiss && (
                  <button
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => textareaRef.current?.blur()}
                    title="Dismiss keyboard"
                    aria-label="Dismiss keyboard"
                    className="w-9 h-9 rounded-full border flex items-center justify-center ultron-press hover:bg-white/10 shrink-0 cursor-pointer"
                    style={{
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-muted)',
                    }}
                  >
                    <Keyboard className="w-4 h-4" />
                  </button>
                )}

                {isSpeaking && (
                  <div
                    className="inline-flex items-center gap-1 p-0.5 rounded-full border shrink-0"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      borderColor: 'var(--accent-border)',
                    }}
                    role="group"
                    aria-label="Live voice playback controls"
                  >
                    {onTogglePauseSpeaking && (
                      <motion.button
                        type="button"
                        whileHover={prefersReducedMotion ? undefined : TACTILE_HOVER}
                        whileTap={prefersReducedMotion ? undefined : TACTILE_TAP}
                        transition={TACTILE_TRANSITION}
                        onClick={onTogglePauseSpeaking}
                        title={isSpeechPaused ? 'Resume voice playback' : 'Pause voice playback'}
                        aria-label={isSpeechPaused ? 'Resume voice playback' : 'Pause voice playback'}
                        className="min-h-[32px] px-2.5 rounded-full text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer touch-manipulation"
                        style={{
                          backgroundColor: isSpeechPaused ? 'var(--accent-soft)' : 'transparent',
                          color: 'var(--text-primary)',
                        }}
                      >
                        <Volume2 className="w-3.5 h-3.5" style={{ color: modeTintColor }} />
                        <span>{isSpeechPaused ? 'Resume' : 'Pause'}</span>
                      </motion.button>
                    )}
                    <motion.button
                      type="button"
                      whileHover={prefersReducedMotion ? undefined : TACTILE_HOVER}
                      whileTap={prefersReducedMotion ? undefined : TACTILE_TAP}
                      transition={TACTILE_TRANSITION}
                      onClick={onStopSpeaking}
                      title="Stop and mute voice playback"
                      aria-label="Stop voice playback"
                      className="w-8 h-8 rounded-full flex items-center justify-center bg-rose-500/15 border border-rose-500/35 text-rose-400 shrink-0 cursor-pointer touch-manipulation"
                    >
                      <Square className="w-3 h-3 fill-current" />
                    </motion.button>
                  </div>
                )}

                {/* Compact One-Tap Polish / Undo Prompt Controls */}
                <AnimatePresence initial={false}>
                  {onPolishPrompt && input.trim().length >= 3 && !isGenerating && (
                    <motion.div
                      key="composer-polish-controls"
                      initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.92, x: 4 }}
                      animate={{ opacity: 1, scale: 1, x: 0 }}
                      exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.92, x: 4 }}
                      transition={{ duration: 0.18, ease: EASE_PANEL }}
                      className="flex items-center gap-1 shrink-0"
                    >
                      {canUndoPolish && onUndoPolish && !isPolishingPrompt && (
                        <motion.button
                          type="button"
                          whileHover={prefersReducedMotion ? undefined : TACTILE_HOVER}
                          whileTap={prefersReducedMotion ? undefined : TACTILE_TAP}
                          transition={TACTILE_TRANSITION}
                          onClick={onUndoPolish}
                          title="Undo polish and restore original draft"
                          aria-label="Undo polish"
                          className="w-8 h-8 rounded-full border flex items-center justify-center transition-colors hover:bg-white/10 cursor-pointer touch-manipulation shrink-0"
                          style={{
                            borderColor: 'var(--border-subtle)',
                            color: 'var(--text-secondary)',
                          }}
                        >
                          <Undo2 className="w-3.5 h-3.5" />
                        </motion.button>
                      )}

                      <motion.button
                        type="button"
                        disabled={isPolishingPrompt || isAutoFixingBeforeSend}
                        whileHover={
                          prefersReducedMotion || isPolishingPrompt ? undefined : TACTILE_HOVER
                        }
                        whileTap={
                          prefersReducedMotion || isPolishingPrompt ? undefined : TACTILE_TAP
                        }
                        transition={TACTILE_TRANSITION}
                        onClick={() => void onPolishPrompt()}
                        title={
                          isPolishingPrompt
                            ? activeDockMode === 'debate'
                              ? 'Sharpening prompt & council angles...'
                              : 'Polishing prompt...'
                            : activeDockMode === 'debate'
                              ? 'Emphasize prompt & suggest Debate focus angles'
                              : 'Polish & fix typos before sending'
                        }
                        aria-label={activeDockMode === 'debate' ? 'Emphasize debate prompt' : 'Polish prompt'}
                        className="h-9 px-2.5 rounded-full border inline-flex items-center gap-1.5 text-xs font-medium transition-colors hover:bg-white/10 disabled:opacity-60 cursor-pointer touch-manipulation shrink-0"
                        style={{
                          backgroundColor: isPolishingPrompt ? 'var(--accent-soft)' : 'transparent',
                          borderColor: isPolishingPrompt
                            ? 'var(--accent-border)'
                            : 'var(--border-subtle)',
                          color: isPolishingPrompt ? 'var(--accent-primary)' : 'var(--text-secondary)',
                        }}
                      >
                        {isPolishingPrompt ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                        ) : (
                          <Wand2 className="w-3.5 h-3.5 shrink-0" style={{ color: modeTintColor }} />
                        )}
                        <span className="hidden sm:inline">
                          {isPolishingPrompt
                            ? activeDockMode === 'debate'
                              ? 'Focusing...'
                              : 'Fixing...'
                            : activeDockMode === 'debate'
                              ? 'Emphasize'
                              : 'Polish'}
                        </span>
                      </motion.button>
                      {onOpenPromptEnhancer && (
                        <motion.button
                          type="button"
                          onClick={onOpenPromptEnhancer}
                          disabled={isPolishingPrompt || isGenerating}
                          whileHover={prefersReducedMotion ? undefined : TACTILE_HOVER}
                          whileTap={prefersReducedMotion ? undefined : TACTILE_TAP}
                          transition={TACTILE_TRANSITION}
                          title="Open AI Prompt Enhancer (Light, Detailed, Professional, Technical comparison)"
                          aria-label="Open AI Prompt Enhancer"
                          className="h-9 px-2.5 rounded-full border inline-flex items-center gap-1 text-xs font-medium transition-colors hover:bg-white/10 disabled:opacity-60 cursor-pointer touch-manipulation shrink-0"
                          style={{
                            backgroundColor: 'transparent',
                            borderColor: 'var(--border-subtle)',
                            color: 'var(--text-secondary)',
                          }}
                        >
                          <Sparkles className="w-3.5 h-3.5 shrink-0" style={{ color: modeTintColor }} />
                          <span className="hidden md:inline">Enhance</span>
                        </motion.button>
                      )}
                    </motion.div>
                  )}
                </AnimatePresence>

                {/* Compact Icon-Only Auto-Voice Toggle (workspace only) */}
                {!isFrontPage && (
                  <motion.button
                    type="button"
                    onClick={cycleAutoVoice}
                    whileHover={prefersReducedMotion ? undefined : TACTILE_HOVER}
                    whileTap={prefersReducedMotion ? undefined : TACTILE_TAP}
                    transition={TACTILE_TRANSITION}
                    title={`Conversational Voice Output: ${autoVoiceLabel[autoVoiceMode]} (click to cycle)`}
                    aria-label={`Conversational Voice Output: ${autoVoiceLabel[autoVoiceMode]}`}
                    className="hidden sm:inline-flex relative w-9 h-9 rounded-full border items-center justify-center transition-colors hover:bg-black/[0.045] dark:hover:bg-white/10 shrink-0 cursor-pointer touch-manipulation"
                    style={{
                      backgroundColor: autoVoiceMode !== 'off' ? 'var(--accent-soft)' : 'transparent',
                      borderColor: autoVoiceMode !== 'off' ? 'var(--accent-border)' : 'var(--border-subtle)',
                      color: autoVoiceMode !== 'off' ? modeTintColor : 'var(--text-muted)',
                    }}
                  >
                    {autoVoiceMode === 'off' ? (
                      <VolumeX className="w-4 h-4 shrink-0" />
                    ) : (
                      <Volume2 className="w-4 h-4 shrink-0" />
                    )}
                  </motion.button>
                )}

                {hasVoiceSupport && (
                  <AnimatedMicButton
                    isMicActive={isMicActive}
                    isRecordingBackup={isRecordingBackup}
                    isListening={isListening}
                    isStartingMic={isStartingMic}
                    isTranscribingBackup={isTranscribingBackup}
                    accentColor={modeTintColor}
                    prefersReducedMotion={prefersReducedMotion}
                    onClick={handleMicClick}
                  />
                )}

                <LaunchSendButton
                  isGenerating={isGenerating && !isAutoFixingBeforeSend}
                  isSubmitting={Boolean(isAutoFixingBeforeSend)}
                  canSend={canSend && !isPolishingPrompt && !isAutoFixingBeforeSend}
                  energyLevel={Math.min(1, input.trim().length / 48)}
                  isPaidMediaPaused={isPaidMediaPaused}
                  accentColor={modeTintColor}
                  accentGlow={sendButtonGlow}
                  prefersReducedMotion={prefersReducedMotion}
                  launchSeq={launchSeq}
                  onSend={handleCleanSend}
                  onStop={onStop}
                />
              </div>
            </div>
        </div>
      </div>

      {/* Transient Voice Dictation or Attachment Limit Notice */}
      <AnimatePresence>
        {(voiceStatus || showBackupTrigger || attachNotice) && (
          <motion.div
            key="dock-status-notice"
            initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: 4 }}
            transition={{ duration: 0.16, ease: EASE_OUT_EXPO }}
            className="mt-2 flex flex-wrap items-center justify-between gap-2 px-3.5 py-1.5 rounded-full border text-xs ultron-glass"
            style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
          >
            <span className="flex items-center gap-2 min-w-0">
              <Radio
                className="w-3.5 h-3.5 shrink-0"
                style={{ color: isMicActive ? modeTintColor : 'var(--text-muted)' }}
              />
              <span className="truncate">{attachNotice || voiceStatus}</span>
            </span>
            <div className="flex items-center gap-2 shrink-0">
              {showBackupTrigger && !isRecordingBackup && !isStartingMic && !isTranscribingBackup && (
                <button
                  type="button"
                  onClick={() => void startBackupAudioRecorder()}
                  className="px-2.5 py-0.5 rounded-full font-medium text-[11px] transition-colors whitespace-nowrap cursor-pointer"
                  style={{
                    backgroundColor: 'var(--accent-soft)',
                    color: 'var(--accent-primary)',
                  }}
                >
                  Record & Transcribe
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setVoiceStatus('');
                  setAttachNotice('');
                  setShowBackupTrigger(false);
                }}
                aria-label="Dismiss notice"
                className="p-0.5 hover:opacity-80 cursor-pointer"
                style={{ color: 'var(--text-muted)' }}
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
});
CommandDock.displayName = 'CommandDock';

