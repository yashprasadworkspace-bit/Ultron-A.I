import React, { useEffect, useRef, useState } from 'react';
import {
  Brain,
  Check,
  Clock,
  Copy,
  Cpu,
  HelpCircle,
  Link2,
  Loader2,
  Moon,
  Pin,
  Plus,
  RotateCcw,
  ShieldCheck,
  ShieldOff,
  Sparkles,
  Sun,
  Trash2,
  Upload,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { AnimatePresence, LayoutGroup, motion } from 'motion/react';
import {
  ChatThread,
  CouncilMemberId,
  isPinnedMemory,
  MEMORY_PIN_PREFIX,
  PRESET_AVATARS,
  PublicShareSnapshot,
  sortMemoriesPinnedFirst,
  stripMemoryPin,
  toggleMemoryPin,
  UserSettings,
} from '../types/ultron';
import type { AppearanceMode } from '../lib/theme';
import { STUDIO_MODEL_PILLS, type StudioModelId } from './CommandDock';
import {
  computeEffectiveVoiceRate,
  DEFAULT_PLAYBACK_SPEED,
  getVoiceStudioPrefs,
  HUMAN_VOICE_OPTIONS,
  HumanVoiceName,
  MAX_PLAYBACK_SPEED,
  MIN_PLAYBACK_SPEED,
  playbackSpeedToRateOffset,
  rateOffsetToPlaybackSpeed,
  resolveNeuralVoiceForSpeaker,
  saveVoiceStudioPrefs,
  speakSingleSegment,
  stopAllSpeech,
  VOICE_PROFILES,
  VOICE_STYLE_OPTIONS,
  VoiceEngineMode,
  VoiceStudioPrefs,
  VoiceStylePreset,
} from '../lib/voiceEngine';
import { detectTonePresetId, RESPONSE_TONE_PRESETS } from '../lib/cleanText';
import {
  addTrainedStyleRule,
  extractEvolutionProfile,
  filterVisibleMemories,
  isEvolutionMemoryEntry,
  PSYCHOLOGY_PRESETS,
  removeTrainedStyleRule,
  updatePsychologyDials,
  upsertEvolutionInMemories,
} from '../lib/evolutionLoop';
import { buildAuthApiHeaders } from '../lib/storage';
import { auth } from '../lib/firebase';
import { TAB_SPRING } from '../lib/motionPresets';
import type { SettingsTab } from '../types/ultron';

export type { SettingsTab };

interface SettingsModalProps {
  isOpen: boolean;
  initialTab?: SettingsTab;
  onClose: () => void;
  appearance: AppearanceMode;
  onChangeAppearance: (mode: AppearanceMode) => void;
  selectedModelId?: StudioModelId;
  onSelectModel?: (modelId: StudioModelId) => void;
  settings: UserSettings;
  onUpdateSettings: (next: UserSettings) => void;
  threads: ChatThread[];
  activeThreadId: string | null;
  publicShares: PublicShareSnapshot[];
  onCreateOrRefreshShare: (threadId: string) => Promise<void>;
  onOpenShareGuard?: () => void;
  onToggleShareActive: (shareId: string, active: boolean) => Promise<void>;
  onDeleteShare: (shareId: string) => Promise<void>;
}

const PLAYBACK_SPEED_PRESETS = [0.75, 1.0, 1.2, 1.4] as const;

const VOICE_PREVIEW_SAMPLES: { id: CouncilMemberId; sample: string }[] = [
  {
    id: 'fast',
    sample:
      "Hey there! I'm speaking with Ultron's upgraded human voice—warm, natural, and easy to listen to.",
  },
  {
    id: 'logic',
    sample:
      "Logic Checker here. Let's step back and walk through the architecture calmly from first principles.",
  },
  {
    id: 'challenger',
    sample:
      "Critical Challenger jumping in—hold on, have we really stress-tested the tricky edge cases yet?",
  },
  {
    id: 'verifier',
    sample:
      "Fact and Code Verifier online. I've double-checked the numbers, assumptions, and technical constraints.",
  },
  {
    id: 'judge',
    sample:
      'Final Judge Ultron here. Pulling every perspective together, here is our clear and balanced verdict.',
  },
];

interface HealthProviderSnapshot {
  provider: string;
  displayName: string;
  configured: boolean;
  configurationState: 'configured' | 'not_configured';
  operationalState: 'unknown' | 'operational' | 'degraded' | 'rate_limited' | 'auth_failed' | 'cooldown';
  healthy: boolean;
  coolingDown: boolean;
  consecutiveFailures: number;
  lastLatencyMs?: number;
  lastErrorCode?: string;
}

interface HealthModelSnapshot {
  modelId: string;
  displayName: string;
  providerId: string;
  modelOrigin: string;
  isDynamicRoute: boolean;
  executionMode: 'chat_adapter' | 'dedicated_pipeline';
  enabled: boolean;
  speedClass: string;
  qualityClass: string;
  contextWindow: number | null;
  maxOutputTokens: number | null;
  effectiveCapabilities: Record<string, 'supported' | 'unsupported' | 'unknown'>;
  verificationStatus: string;
}

interface HealthRegistryPayload {
  ok: boolean;
  providers: Record<string, boolean>;
  providerSnapshots?: HealthProviderSnapshot[];
  models?: HealthModelSnapshot[];
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  isOpen,
  initialTab,
  onClose,
  appearance,
  onChangeAppearance,
  selectedModelId,
  onSelectModel,
  settings,
  onUpdateSettings,
  threads,
  activeThreadId,
  publicShares,
  onCreateOrRefreshShare,
  onOpenShareGuard,
  onToggleShareActive,
  onDeleteShare,
}) => {
  const [tab, setTab] = useState<SettingsTab>(initialTab || 'themes');
  const [newMemory, setNewMemory] = useState('');
  const [memoryFilter, setMemoryFilter] = useState<'all' | 'pinned'>('all');
  const [editingMemoryIdx, setEditingMemoryIdx] = useState<number | null>(null);
  const [editingMemoryText, setEditingMemoryText] = useState('');
  const [testingVoiceId, setTestingVoiceId] = useState<string | null>(null);
  const [voicePrefs, setVoicePrefs] = useState<VoiceStudioPrefs>(() => getVoiceStudioPrefs());
  const [copiedShareId, setCopiedShareId] = useState<string | null>(null);
  const [sharingBusy, setSharingBusy] = useState(false);
  const [trainerInput, setTrainerInput] = useState('');
  const [trainerExample, setTrainerExample] = useState('');
  const [showExampleBox, setShowExampleBox] = useState(false);
  const [isTrainingRule, setIsTrainingRule] = useState(false);
  const [trainerNotice, setTrainerNotice] = useState('');
  const [healthRegistry, setHealthRegistry] = useState<HealthRegistryPayload | null>(null);
  const [showAllRegistryModels, setShowAllRegistryModels] = useState(false);
  const photoInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (isOpen && initialTab) {
      setTab(initialTab);
    }
  }, [isOpen, initialTab]);

  useEffect(() => {
    if (!isOpen) return;
    let active = true;
    fetch('/api/health')
      .then((res) => (res.ok ? res.json() : null))
      .then((data: HealthRegistryPayload | null) => {
        if (active && data && data.ok) {
          setHealthRegistry(data);
        }
      })
      .catch(() => {
        // Non-fatal diagnostic poll
      });
    return () => {
      active = false;
    };
  }, [isOpen, tab]);

  const patch = (partial: Partial<UserSettings>) => {
    onUpdateSettings({ ...settings, ...partial });
  };

  const evolutionProfile = extractEvolutionProfile(settings.memories);

  const saveEvolutionProfile = (nextProfile: ReturnType<typeof extractEvolutionProfile>) => {
    const nextMemories = upsertEvolutionInMemories(settings.memories, nextProfile, 40);
    patch({ memories: nextMemories });
  };

  const handleTrainFromSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    const note = trainerInput.trim();
    const example = trainerExample.trim();
    if ((!note && !example) || isTrainingRule) return;
    setIsTrainingRule(true);
    setTrainerNotice('');
    try {
      const headers = await buildAuthApiHeaders(auth.currentUser);
      const res = await fetch('/api/train-style', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          feedback: note || 'Match the human tone, rhythm, and psychological feel of this example.',
          idealExample: example || undefined,
        }),
      });
      let ruleToSave = (note || example).slice(0, 118);
      let summary = 'Trained new style rule';
      let deltas: Partial<{ warmth: number; casual: number; pull: number; edge: number }> | undefined;
      if (res.ok) {
        const data = (await res.json()) as {
          rule?: string;
          summary?: string;
          deltas?: { warmth?: number; casual?: number; pull?: number; edge?: number };
        };
        if (typeof data.rule === 'string' && data.rule.trim()) ruleToSave = data.rule.trim();
        if (typeof data.summary === 'string' && data.summary.trim()) summary = data.summary.trim();
        deltas = data.deltas;
      }
      saveEvolutionProfile(addTrainedStyleRule(evolutionProfile, ruleToSave, deltas));
      setTrainerInput('');
      setTrainerExample('');
      setShowExampleBox(false);
      setTrainerNotice(summary);
    } catch {
      saveEvolutionProfile(addTrainedStyleRule(evolutionProfile, (note || example).slice(0, 118)));
      setTrainerInput('');
      setTrainerExample('');
      setTrainerNotice('Saved to your voice profile');
    } finally {
      setIsTrainingRule(false);
    }
  };

  const handlePhotoUpload = async (file: File | undefined) => {
    if (!file) return;
    if (!file.type.startsWith('image/')) return;

    const img = new Image();
    const objectUrl = URL.createObjectURL(file);
    try {
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error('Image load failed'));
        img.src = objectUrl;
      });
      const canvas = document.createElement('canvas');
      const dim = 160;
      canvas.width = dim;
      canvas.height = dim;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      const minSide = Math.min(img.width, img.height);
      const sx = (img.width - minSide) / 2;
      const sy = (img.height - minSide) / 2;
      ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, dim, dim);
      const dataUrl = canvas.toDataURL('image/jpeg', 0.82);
      patch({ customAvatarData: dataUrl, avatarId: 'custom' });
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  };

  const playbackSpeed = rateOffsetToPlaybackSpeed(settings.voiceRateOffset);
  const voiceTuning = {
    playbackSpeed,
    rateOffset: settings.voiceRateOffset,
    pitchOffset: settings.voicePitchOffset,
    engine: voicePrefs.engine,
    stylePreset: voicePrefs.stylePreset,
  };

  const updateVoicePrefs = (partial: Partial<VoiceStudioPrefs>) => {
    const next = saveVoiceStudioPrefs(partial);
    setVoicePrefs(next);
  };

  const handlePlaybackSpeedChange = (nextSpeed: number) => {
    patch({ voiceRateOffset: playbackSpeedToRateOffset(nextSpeed) });
  };

  const handleTestVoice = (id: CouncilMemberId, sample: string) => {
    if (testingVoiceId === id) {
      stopAllSpeech();
      setTestingVoiceId(null);
      return;
    }
    setTestingVoiceId(id);
    speakSingleSegment(sample, id, voiceTuning, {
      onEnd: () => setTestingVoiceId(null),
    });
  };

  const handlePreviewHumanPersona = (voiceName: HumanVoiceName) => {
    const key = `persona:${voiceName}`;
    if (testingVoiceId === key) {
      stopAllSpeech();
      setTestingVoiceId(null);
      return;
    }
    updateVoicePrefs({ primaryVoice: voiceName, engine: 'neural' });
    setTestingVoiceId(key);
    const meta = HUMAN_VOICE_OPTIONS.find((v) => v.id === voiceName);
    const sample = `Hi, I'm ${voiceName}. ${meta?.description || 'Ready whenever you want to talk.'} How can I help you today?`;
    speakSingleSegment(
      sample,
      'fast',
      {
        ...voiceTuning,
        engine: 'neural',
        voiceName,
      },
      {
        onEnd: () => setTestingVoiceId(null),
      },
    );
  };

  const visibleMemories = filterVisibleMemories(settings.memories);
  const hiddenEvolutionEntry = settings.memories.find(isEvolutionMemoryEntry);
  const maxVisibleMemories = hiddenEvolutionEntry ? 39 : 40;

  const mergeWithHiddenEvolution = (nextVisible: string[]): string[] => {
    const sortedVisible = sortMemoriesPinnedFirst(nextVisible).slice(0, maxVisibleMemories);
    return hiddenEvolutionEntry ? [...sortedVisible, hiddenEvolutionEntry] : sortedVisible;
  };

  const handleAddMemory = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = newMemory.trim().slice(0, 220);
    if (!cleaned) return;
    patch({ memories: mergeWithHiddenEvolution([cleaned, ...visibleMemories]) });
    setNewMemory('');
  };

  const handleSaveMemoryEdit = (idx: number) => {
    const cleaned = editingMemoryText.trim().slice(0, 220);
    if (!cleaned) return;
    const next = [...visibleMemories];
    const wasPinned = isPinnedMemory(next[idx] || '');
    next[idx] = wasPinned ? `${MEMORY_PIN_PREFIX}${cleaned}`.slice(0, 240) : cleaned;
    patch({ memories: mergeWithHiddenEvolution(next) });
    setEditingMemoryIdx(null);
  };

  const handleTogglePinMemory = (idx: number) => {
    const next = [...visibleMemories];
    next[idx] = toggleMemoryPin(next[idx]);
    patch({ memories: mergeWithHiddenEvolution(next) });
  };

  const handleDeleteMemory = (idx: number) => {
    patch({ memories: mergeWithHiddenEvolution(visibleMemories.filter((_, i) => i !== idx)) });
  };

  const buildShareUrl = (threadId: string) => {
    const url = new URL(window.location.href);
    url.search = `?share=${encodeURIComponent(threadId)}`;
    return url.toString();
  };

  const handleCopyShareLink = async (threadId: string) => {
    try {
      await navigator.clipboard.writeText(buildShareUrl(threadId));
      setCopiedShareId(threadId);
      setTimeout(() => setCopiedShareId(null), 2000);
    } catch {
      // ignore
    }
  };

  const handleShareThread = async (threadId: string) => {
    setSharingBusy(true);
    try {
      await onCreateOrRefreshShare(threadId);
      await handleCopyShareLink(threadId);
    } finally {
      setSharingBusy(false);
    }
  };

  const navItems: { id: SettingsTab; label: string; icon: React.ReactNode }[] = [
    {
      id: 'themes',
      label: 'Appearance',
      icon: appearance === 'dark' ? <Moon className="w-4 h-4" /> : <Sun className="w-4 h-4" />,
    },
    { id: 'avatar-voice', label: 'Avatar & Voice', icon: <Volume2 className="w-4 h-4" /> },
    { id: 'intelligence', label: 'Personal Intelligence', icon: <Brain className="w-4 h-4" /> },
    { id: 'links', label: 'Public Links', icon: <Link2 className="w-4 h-4" /> },
    { id: 'help', label: 'Help & Shortcuts', icon: <HelpCircle className="w-4 h-4" /> },
  ];

  return (
    <AnimatePresence>
      {isOpen && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={onClose}
          className="fixed inset-0 z-50 bg-black/65 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.96, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 8 }}
            transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-3xl max-h-[86vh] rounded-2xl border shadow-2xl flex flex-col overflow-hidden"
            style={{
              backgroundColor: 'var(--bg-surface-solid)',
              borderColor: 'var(--border-strong)',
            }}
          >
            {/* Modal Header */}
            <div
              className="px-6 py-4 border-b flex items-center justify-between"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              <h2
                className="font-display text-base font-semibold"
                style={{ color: 'var(--text-primary)' }}
              >
                Ultron AI Settings
              </h2>
              <button
                type="button"
                onClick={() => {
                  stopAllSpeech();
                  onClose();
                }}
                aria-label="Close settings"
                className="p-1.5 rounded-lg transition-colors hover:bg-white/10"
                style={{ color: 'var(--text-muted)' }}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 min-h-0 flex flex-col md:flex-row overflow-hidden">
              {/* Left Tabs */}
              <LayoutGroup id="settings-modal-tabs" inherit={false}>
                <nav
                  className="md:w-52 shrink-0 p-3 border-b md:border-b-0 md:border-r flex md:flex-col gap-1 overflow-x-auto"
                  style={{
                    borderColor: 'var(--border-subtle)',
                    backgroundColor: 'var(--bg-sidebar)',
                  }}
                >
                  {navItems.map((item) => {
                    const active = tab === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => setTab(item.id)}
                        className="relative flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                        style={{
                          color: active ? 'var(--accent-primary)' : 'var(--text-secondary)',
                        }}
                      >
                        {active && (
                          <motion.span
                            layoutId="settings-active-tab"
                            transition={TAB_SPRING}
                            className="absolute inset-0 rounded-xl"
                            style={{ backgroundColor: 'var(--accent-soft)' }}
                          />
                        )}
                        <span className="relative z-10 flex items-center gap-2.5">
                          {item.icon}
                          {item.label}
                        </span>
                      </button>
                    );
                  })}
                </nav>
              </LayoutGroup>

              {/* Content Area */}
              <div className="flex-1 overflow-y-auto p-6 space-y-6">
                {/* 1. APPEARANCE (LIGHT / DARK ONLY) & AI MODEL ENGINE */}
                {tab === 'themes' && (
                  <div className="space-y-6">
                    <div className="space-y-3.5">
                      <div>
                        <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                          Appearance
                        </h3>
                        <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
                          Switch cleanly between warm Light mode and deep charcoal Dark mode.
                        </p>
                      </div>

                      <LayoutGroup id="settings-appearance-cards" inherit={false}>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          {(
                            [
                              {
                                id: 'light' as AppearanceMode,
                                title: 'Light',
                                subtitle: 'Warm cream & soft neutral panels with burnt orange accents',
                                icon: <Sun className="w-4 h-4" />,
                                swatches: ['#F6F2EA', '#FFFFFF', '#EDE7DC', '#E05A2B'],
                              },
                              {
                                id: 'dark' as AppearanceMode,
                                title: 'Dark',
                                subtitle: 'Deep obsidian charcoal surfaces with glowing orange accents',
                                icon: <Moon className="w-4 h-4" />,
                                swatches: ['#111010', '#1D1B1A', '#292624', '#F06A38'],
                              },
                            ] as const
                          ).map((modeOpt) => {
                            const selected = appearance === modeOpt.id;
                            return (
                              <motion.button
                                key={modeOpt.id}
                                type="button"
                                whileTap={{ scale: 0.985 }}
                                onClick={() => onChangeAppearance(modeOpt.id)}
                                aria-pressed={selected}
                                className="relative p-4 rounded-2xl border text-left space-y-2.5 overflow-hidden cursor-pointer transition-colors duration-200"
                                style={{
                                  backgroundColor: selected
                                    ? 'var(--accent-soft)'
                                    : 'var(--bg-elevated)',
                                  borderColor: selected ? 'transparent' : 'var(--border-subtle)',
                                }}
                              >
                                {selected && (
                                  <motion.span
                                    layoutId="settings-appearance-ring"
                                    transition={TAB_SPRING}
                                    aria-hidden="true"
                                    className="pointer-events-none absolute inset-0 rounded-2xl border-2"
                                    style={{ borderColor: 'var(--accent-border)' }}
                                  />
                                )}
                                <div className="relative z-10 flex items-center justify-between gap-2">
                                  <span
                                    className="inline-flex items-center gap-2 text-sm font-semibold"
                                    style={{ color: 'var(--text-primary)' }}
                                  >
                                    <span style={{ color: 'var(--accent-primary)' }}>
                                      {modeOpt.icon}
                                    </span>
                                    {modeOpt.title}
                                  </span>
                                  {selected && (
                                    <Check
                                      className="w-4 h-4 shrink-0"
                                      style={{ color: 'var(--accent-primary)' }}
                                    />
                                  )}
                                </div>
                                <p
                                  className="relative z-10 text-xs leading-relaxed"
                                  style={{ color: 'var(--text-muted)' }}
                                >
                                  {modeOpt.subtitle}
                                </p>
                                <div className="relative z-10 flex items-center gap-1.5 pt-1">
                                  {modeOpt.swatches.map((hex) => (
                                    <span
                                      key={hex}
                                      className="w-5 h-5 rounded-full border shadow-xs"
                                      style={{
                                        backgroundColor: hex,
                                        borderColor: 'var(--border-strong)',
                                      }}
                                    />
                                  ))}
                                </div>
                              </motion.button>
                            );
                          })}
                        </div>
                      </LayoutGroup>
                    </div>

                    {/* Available AI Model Engine Selector */}
                    {onSelectModel && selectedModelId && (
                      <div
                        className="space-y-3 pt-4 border-t"
                        style={{ borderColor: 'var(--border-subtle)' }}
                      >
                        <div className="flex items-center gap-2">
                          <Cpu className="w-4 h-4" style={{ color: 'var(--accent-primary)' }} />
                          <h3
                            className="text-sm font-semibold"
                            style={{ color: 'var(--text-primary)' }}
                          >
                            AI Model Engine
                          </h3>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                          {STUDIO_MODEL_PILLS.map((pill) => {
                            const active = selectedModelId === pill.id;
                            return (
                              <button
                                key={pill.id}
                                type="button"
                                onClick={() => onSelectModel(pill.id)}
                                className="px-3.5 py-2.5 rounded-xl border text-left transition-colors cursor-pointer"
                                style={{
                                  backgroundColor: active
                                    ? 'var(--accent-soft)'
                                    : 'var(--bg-elevated)',
                                  borderColor: active
                                    ? 'var(--accent-border)'
                                    : 'var(--border-subtle)',
                                }}
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <span
                                    className="text-xs font-semibold"
                                    style={{
                                      color: active
                                        ? 'var(--accent-primary)'
                                        : 'var(--text-primary)',
                                    }}
                                  >
                                    {pill.label}
                                  </span>
                                  {active && (
                                    <Check
                                      className="w-3.5 h-3.5 shrink-0"
                                      style={{ color: 'var(--accent-primary)' }}
                                    />
                                  )}
                                </div>
                                <p
                                  className="text-[11px] mt-0.5"
                                  style={{ color: 'var(--text-muted)' }}
                                >
                                  {pill.hint}
                                </p>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* 2. AVATAR & VOICE STUDIO TAB */}
                {tab === 'avatar-voice' && (
                  <div className="space-y-6">
                    {/* Avatar Picker */}
                    <div className="space-y-3">
                      <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                        Profile Avatar
                      </h3>
                      <div className="flex flex-wrap items-center gap-2.5">
                        {PRESET_AVATARS.map((av) => {
                          const active = settings.avatarId === av.id && !settings.customAvatarData;
                          return (
                            <button
                              key={av.id}
                              type="button"
                              onClick={() => patch({ avatarId: av.id, customAvatarData: '' })}
                              className={`w-11 h-11 rounded-full bg-gradient-to-br ${av.bg} flex items-center justify-center text-base font-bold transition-transform hover:scale-105`}
                              style={{
                                color: av.fg,
                                boxShadow: active ? '0 0 0 2.5px var(--accent-primary)' : 'none',
                              }}
                              title={av.label}
                            >
                              {av.glyph}
                            </button>
                          );
                        })}

                        <input
                          ref={photoInputRef}
                          type="file"
                          accept="image/*"
                          onChange={(e) => void handlePhotoUpload(e.target.files?.[0])}
                          className="hidden"
                        />
                        <button
                          type="button"
                          onClick={() => photoInputRef.current?.click()}
                          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border text-xs font-medium transition-colors"
                          style={{
                            backgroundColor: 'var(--bg-elevated)',
                            borderColor: 'var(--border-subtle)',
                            color: 'var(--text-primary)',
                          }}
                        >
                          <Upload className="w-3.5 h-3.5" />
                          Upload Photo
                        </button>
                        {settings.customAvatarData && (
                          <img
                            src={settings.customAvatarData}
                            alt="Custom profile avatar"
                            className="w-11 h-11 rounded-full object-cover border-2"
                            style={{ borderColor: 'var(--accent-primary)' }}
                          />
                        )}
                      </div>
                    </div>

                    {/* Voice Section: Human Neural Voice, Style, Speed, Pitch & Council Previews */}
                    <div className="space-y-4 pt-3 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                      <div className="flex items-center justify-between gap-2">
                        <div>
                          <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                            Voice
                          </h3>
                          <p className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                            Lifelike human neural speech with natural cadence, plus playback speed and council voices.
                          </p>
                        </div>
                        {playbackSpeed !== DEFAULT_PLAYBACK_SPEED && (
                          <button
                            type="button"
                            onClick={() => handlePlaybackSpeedChange(DEFAULT_PLAYBACK_SPEED)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-[11px] font-medium transition-colors"
                            style={{
                              backgroundColor: 'var(--bg-elevated)',
                              borderColor: 'var(--border-subtle)',
                              color: 'var(--text-secondary)',
                            }}
                          >
                            <RotateCcw className="w-3 h-3" />
                            Reset speed
                          </button>
                        )}
                      </div>

                      {/* Voice Engine Selector (Human Neural vs Browser Instant) */}
                      <div
                        className="p-3.5 rounded-xl border space-y-2.5"
                        style={{
                          backgroundColor: 'var(--bg-elevated)',
                          borderColor: 'var(--border-subtle)',
                        }}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                            Voice Engine
                          </span>
                          <span className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                            {voicePrefs.engine === 'neural'
                              ? 'Realistic human breathing & intonation'
                              : 'Zero-latency offline browser voice'}
                          </span>
                        </div>
                        <div className="grid grid-cols-2 gap-2">
                          {(
                            [
                              {
                                id: 'neural' as VoiceEngineMode,
                                title: 'Human Neural (HD)',
                                sub: 'Natural, lifelike person',
                              },
                              {
                                id: 'browser' as VoiceEngineMode,
                                title: 'Browser Instant',
                                sub: 'Built-in device TTS',
                              },
                            ] as const
                          ).map((opt) => {
                            const active = voicePrefs.engine === opt.id;
                            return (
                              <button
                                key={opt.id}
                                type="button"
                                onClick={() => {
                                  stopAllSpeech();
                                  setTestingVoiceId(null);
                                  updateVoicePrefs({ engine: opt.id });
                                }}
                                className="px-3 py-2 rounded-lg border text-left transition-colors cursor-pointer"
                                style={{
                                  backgroundColor: active
                                    ? 'var(--accent-soft)'
                                    : 'var(--bg-surface-solid)',
                                  borderColor: active
                                    ? 'var(--accent-border)'
                                    : 'var(--border-subtle)',
                                }}
                              >
                                <div
                                  className="text-xs font-semibold flex items-center justify-between gap-1.5"
                                  style={{
                                    color: active ? 'var(--accent-primary)' : 'var(--text-primary)',
                                  }}
                                >
                                  <span>{opt.title}</span>
                                  {active && <Check className="w-3.5 h-3.5 shrink-0" />}
                                </div>
                                <div
                                  className="text-[10.5px] mt-0.5"
                                  style={{ color: 'var(--text-muted)' }}
                                >
                                  {opt.sub}
                                </div>
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      {/* Human Voice Persona & Delivery Style (Neural Mode) */}
                      {voicePrefs.engine === 'neural' && (
                        <div
                          className="p-3.5 rounded-xl border space-y-3.5"
                          style={{
                            backgroundColor: 'var(--bg-elevated)',
                            borderColor: 'var(--border-subtle)',
                          }}
                        >
                          <div className="space-y-2">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                                Primary Human Voice
                              </span>
                              <span className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                                Click any voice to select & hear it
                              </span>
                            </div>
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                              {HUMAN_VOICE_OPTIONS.map((v) => {
                                const selected = voicePrefs.primaryVoice === v.id;
                                const isPlayingPersona = testingVoiceId === `persona:${v.id}`;
                                return (
                                  <button
                                    key={v.id}
                                    type="button"
                                    onClick={() => handlePreviewHumanPersona(v.id)}
                                    className="px-3 py-2 rounded-lg border text-left transition-colors cursor-pointer flex items-center justify-between gap-2"
                                    style={{
                                      backgroundColor: selected
                                        ? 'var(--accent-soft)'
                                        : 'var(--bg-surface-solid)',
                                      borderColor: selected
                                        ? 'var(--accent-border)'
                                        : 'var(--border-subtle)',
                                    }}
                                  >
                                    <div className="min-w-0">
                                      <div
                                        className="text-xs font-semibold truncate"
                                        style={{
                                          color: selected
                                            ? 'var(--accent-primary)'
                                            : 'var(--text-primary)',
                                        }}
                                      >
                                        {v.label}{' '}
                                        <span
                                          className="font-normal text-[10.5px]"
                                          style={{ color: 'var(--text-muted)' }}
                                        >
                                          · {v.tone}
                                        </span>
                                      </div>
                                      <div
                                        className="text-[10.5px] truncate mt-0.5"
                                        style={{ color: 'var(--text-muted)' }}
                                      >
                                        {v.description}
                                      </div>
                                    </div>
                                    <span
                                      className="shrink-0 p-1 rounded-md"
                                      style={{
                                        color:
                                          isPlayingPersona || selected
                                            ? 'var(--accent-primary)'
                                            : 'var(--text-muted)',
                                      }}
                                    >
                                      {isPlayingPersona ? (
                                        <VolumeX className="w-3.5 h-3.5" />
                                      ) : (
                                        <Volume2 className="w-3.5 h-3.5" />
                                      )}
                                    </span>
                                  </button>
                                );
                              })}
                            </div>
                          </div>

                          <div className="space-y-2 pt-1 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                            <span className="text-xs font-semibold block" style={{ color: 'var(--text-primary)' }}>
                              Speaking Style
                            </span>
                            <div className="flex flex-wrap gap-1.5">
                              {VOICE_STYLE_OPTIONS.map((styleOpt) => {
                                const active = voicePrefs.stylePreset === styleOpt.id;
                                return (
                                  <button
                                    key={styleOpt.id}
                                    type="button"
                                    title={styleOpt.hint}
                                    onClick={() =>
                                      updateVoicePrefs({
                                        stylePreset: styleOpt.id as VoiceStylePreset,
                                      })
                                    }
                                    className="px-2.5 py-1.5 rounded-lg border text-[11px] font-medium transition-colors cursor-pointer"
                                    style={{
                                      backgroundColor: active
                                        ? 'var(--accent-soft)'
                                        : 'var(--bg-surface-solid)',
                                      borderColor: active
                                        ? 'var(--accent-border)'
                                        : 'var(--border-subtle)',
                                      color: active
                                        ? 'var(--accent-primary)'
                                        : 'var(--text-secondary)',
                                    }}
                                  >
                                    {styleOpt.label}
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        </div>
                      )}

                      {/* Dedicated TTS Playback Speed Slider */}
                      <div
                        className="p-3.5 rounded-xl border space-y-3"
                        style={{
                          backgroundColor: 'var(--bg-elevated)',
                          borderColor: 'var(--border-subtle)',
                        }}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <label
                            htmlFor="tts-playback-speed-slider"
                            className="text-xs font-semibold"
                            style={{ color: 'var(--text-primary)' }}
                          >
                            Playback Speed
                          </label>
                          <div className="flex items-center gap-2">
                            <span
                              className="text-[11px]"
                              style={{ color: 'var(--text-muted)' }}
                            >
                              {playbackSpeed < 0.9
                                ? 'Slower'
                                : playbackSpeed > 1.15
                                  ? 'Faster'
                                  : 'Normal'}
                            </span>
                            <span
                              className="px-2 py-0.5 rounded-md border text-xs font-mono tabular-nums font-semibold"
                              style={{
                                backgroundColor: 'var(--accent-soft)',
                                borderColor: 'var(--accent-border)',
                                color: 'var(--accent-primary)',
                              }}
                            >
                              {playbackSpeed.toFixed(2)}x
                            </span>
                          </div>
                        </div>

                        <div className="space-y-1.5">
                          <input
                            id="tts-playback-speed-slider"
                            type="range"
                            min={MIN_PLAYBACK_SPEED}
                            max={MAX_PLAYBACK_SPEED}
                            step={0.05}
                            value={playbackSpeed}
                            aria-label="Text-to-speech playback speed"
                            onChange={(e) => handlePlaybackSpeedChange(Number(e.target.value))}
                            className="w-full accent-[var(--accent-primary)] cursor-pointer"
                          />
                          <div
                            className="flex justify-between text-[10px] font-mono tabular-nums"
                            style={{ color: 'var(--text-muted)' }}
                          >
                            <span>{MIN_PLAYBACK_SPEED.toFixed(1)}x</span>
                            <span>1.0x</span>
                            <span>{MAX_PLAYBACK_SPEED.toFixed(1)}x</span>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                          {PLAYBACK_SPEED_PRESETS.map((preset) => {
                            const active = Math.abs(playbackSpeed - preset) < 0.01;
                            return (
                              <button
                                key={preset}
                                type="button"
                                onClick={() => handlePlaybackSpeedChange(preset)}
                                className="px-2.5 py-1 rounded-lg border text-[11px] font-mono tabular-nums font-medium transition-colors"
                                style={{
                                  backgroundColor: active
                                    ? 'var(--accent-soft)'
                                    : 'var(--bg-surface-solid)',
                                  borderColor: active
                                    ? 'var(--accent-border)'
                                    : 'var(--border-subtle)',
                                  color: active
                                    ? 'var(--accent-primary)'
                                    : 'var(--text-secondary)',
                                }}
                              >
                                {preset.toFixed(preset === 1 ? 1 : 2)}x
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      {/* Voice Pitch / Tone Register Offset */}
                      <label
                        className="block p-3.5 rounded-xl border space-y-1.5 text-xs"
                        style={{
                          backgroundColor: 'var(--bg-elevated)',
                          borderColor: 'var(--border-subtle)',
                          color: 'var(--text-secondary)',
                        }}
                      >
                        <div className="flex justify-between">
                          <span className="font-medium" style={{ color: 'var(--text-primary)' }}>
                            Voice Pitch & Register
                          </span>
                          <span className="font-mono tabular-nums">
                            {settings.voicePitchOffset >= 0 ? '+' : ''}
                            {settings.voicePitchOffset.toFixed(2)}
                          </span>
                        </div>
                        <input
                          type="range"
                          min={-0.3}
                          max={0.3}
                          step={0.05}
                          value={settings.voicePitchOffset}
                          onChange={(e) => patch({ voicePitchOffset: Number(e.target.value) })}
                          className="w-full accent-[var(--accent-primary)] cursor-pointer"
                        />
                      </label>

                      <div className="space-y-2 pt-1">
                        {VOICE_PREVIEW_SAMPLES.map((v) => {
                          const profile = VOICE_PROFILES[v.id];
                          const playing = testingVoiceId === v.id;
                          const assignedVoice = resolveNeuralVoiceForSpeaker(v.id, voiceTuning);
                          const effectiveRate = computeEffectiveVoiceRate(
                            voicePrefs.engine === 'neural' ? 1.0 : profile.rate,
                            voiceTuning,
                          );
                          return (
                            <div
                              key={v.id}
                              className="px-3.5 py-2.5 rounded-xl border flex items-center justify-between gap-3"
                              style={{
                                backgroundColor: 'var(--bg-elevated)',
                                borderColor: 'var(--border-subtle)',
                              }}
                            >
                              <div className="min-w-0">
                                <div className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                                  {profile.label}
                                </div>
                                <div className="text-[11px] font-mono tabular-nums" style={{ color: 'var(--text-muted)' }}>
                                  {voicePrefs.engine === 'neural'
                                    ? `${assignedVoice} · ${profile.neuralRoleHint} · ${effectiveRate.toFixed(2)}x`
                                    : `pitch ${profile.pitch.toFixed(2)} · speed ${effectiveRate.toFixed(2)}x`}
                                </div>
                              </div>
                              <button
                                type="button"
                                onClick={() => handleTestVoice(v.id, v.sample)}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium shrink-0 cursor-pointer"
                                style={{
                                  backgroundColor: playing ? 'var(--accent-soft)' : 'var(--bg-surface-solid)',
                                  borderColor: playing ? 'var(--accent-border)' : 'var(--border-subtle)',
                                  color: playing ? 'var(--accent-primary)' : 'var(--text-primary)',
                                }}
                              >
                                {playing ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
                                {playing ? 'Stop' : 'Preview'}
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                )}

                {/* 3. PERSONAL INTELLIGENCE TAB */}
                {tab === 'intelligence' && (
                  <div className="space-y-5">
                    {/* Human Voice & Psychology Trainer */}
                    <div
                      className="p-4 rounded-xl border space-y-3.5"
                      style={{
                        backgroundColor: 'var(--bg-elevated)',
                        borderColor: 'var(--border-subtle)',
                      }}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <Sparkles className="w-4 h-4 shrink-0" style={{ color: 'var(--accent-primary)' }} />
                          <div>
                            <div className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                              Human Voice &amp; Psychology Trainer
                            </div>
                            <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                              Shape how human, warm, and psychologically engaging Ultron sounds across every chat.
                            </div>
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {PSYCHOLOGY_PRESETS.map((preset) => {
                            const active =
                              evolutionProfile.warmth === preset.dials.warmth &&
                              evolutionProfile.casual === preset.dials.casual &&
                              evolutionProfile.pull === preset.dials.pull &&
                              evolutionProfile.edge === preset.dials.edge;
                            return (
                              <button
                                key={preset.id}
                                type="button"
                                onClick={() => {
                                  saveEvolutionProfile(updatePsychologyDials(evolutionProfile, preset.dials));
                                  setTrainerNotice(`Applied "${preset.label}" voice profile`);
                                }}
                                title={preset.description}
                                className="px-2.5 py-1 rounded-lg border text-[11px] font-medium transition-colors cursor-pointer"
                                style={{
                                  backgroundColor: active ? 'var(--accent-soft)' : 'var(--bg-input)',
                                  borderColor: active ? 'var(--accent-border)' : 'var(--border-subtle)',
                                  color: active ? 'var(--accent-primary)' : 'var(--text-muted)',
                                }}
                              >
                                {preset.label}
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      {/* 4 Human Psychology Calibration Dials */}
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        {(
                          [
                            { key: 'warmth', label: 'Warmth & Empathy', hint: 'Emotional attunement' },
                            { key: 'casual', label: 'Human Flow', hint: 'Natural peer cadence' },
                            { key: 'pull', label: 'Conversational Pull', hint: 'Hooks & curiosity' },
                            { key: 'edge', label: 'Honest Edge', hint: 'Candid reality checks' },
                          ] as const
                        ).map((dial) => {
                          const val = evolutionProfile[dial.key];
                          return (
                            <div
                              key={dial.key}
                              className="px-3 py-2 rounded-xl border space-y-1.5"
                              style={{
                                backgroundColor: 'var(--bg-input)',
                                borderColor: 'var(--border-subtle)',
                              }}
                            >
                              <div className="flex items-center justify-between text-[11px]">
                                <span className="font-medium" style={{ color: 'var(--text-primary)' }}>
                                  {dial.label}
                                </span>
                                <span style={{ color: 'var(--text-muted)' }}>
                                  {dial.hint} · <strong style={{ color: 'var(--accent-primary)' }}>{val}/5</strong>
                                </span>
                              </div>
                              <div className="grid grid-cols-5 gap-1">
                                {[1, 2, 3, 4, 5].map((step) => {
                                  const filled = step <= val;
                                  return (
                                    <button
                                      key={step}
                                      type="button"
                                      onClick={() =>
                                        saveEvolutionProfile(
                                          updatePsychologyDials(evolutionProfile, { [dial.key]: step }),
                                        )
                                      }
                                      aria-label={`Set ${dial.label} to ${step} of 5`}
                                      className="h-2 rounded-full transition-colors cursor-pointer"
                                      style={{
                                        backgroundColor: filled
                                          ? 'var(--accent-primary)'
                                          : 'var(--border-strong)',
                                        opacity: filled ? 1 : 0.45,
                                      }}
                                    />
                                  );
                                })}
                              </div>
                            </div>
                          );
                        })}
                      </div>

                      {/* Teach by Coaching Note or Pasting an Ideal Example */}
                      <form onSubmit={(e) => void handleTrainFromSettings(e)} className="space-y-2">
                        <div className="flex flex-wrap sm:flex-nowrap gap-2">
                          <input
                            type="text"
                            maxLength={400}
                            value={trainerInput}
                            onChange={(e) => setTrainerInput(e.target.value)}
                            placeholder="Teach Ultron a style rule (e.g., Sound like a sharp warm friend, mirror my mood)…"
                            className="flex-1 min-w-[180px] px-3 py-1.5 rounded-lg border text-xs focus:outline-none"
                            style={{
                              backgroundColor: 'var(--bg-input)',
                              borderColor: 'var(--border-subtle)',
                              color: 'var(--text-primary)',
                            }}
                          />
                          <button
                            type="button"
                            onClick={() => setShowExampleBox((v) => !v)}
                            className="px-2.5 py-1.5 rounded-lg border text-[11px] font-medium shrink-0 cursor-pointer hover:bg-white/10 transition-colors"
                            style={{
                              backgroundColor: showExampleBox ? 'var(--accent-soft)' : 'var(--bg-input)',
                              borderColor: showExampleBox ? 'var(--accent-border)' : 'var(--border-subtle)',
                              color: showExampleBox ? 'var(--accent-primary)' : 'var(--text-secondary)',
                            }}
                          >
                            {showExampleBox ? 'Hide example' : '+ Paste ideal reply'}
                          </button>
                          <button
                            type="submit"
                            disabled={(!trainerInput.trim() && !trainerExample.trim()) || isTrainingRule}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold shrink-0 disabled:opacity-45 cursor-pointer"
                            style={{ backgroundColor: 'var(--cta-bg)', color: 'var(--cta-text)' }}
                          >
                            {isTrainingRule ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                            Train
                          </button>
                        </div>

                        {showExampleBox && (
                          <textarea
                            rows={3}
                            maxLength={1800}
                            value={trainerExample}
                            onChange={(e) => setTrainerExample(e.target.value)}
                            placeholder="Paste a response whose human vibe, rhythm, or psychology you love—Ultron will extract the style rule automatically…"
                            className="w-full px-3 py-2 rounded-lg border text-xs focus:outline-none resize-y"
                            style={{
                              backgroundColor: 'var(--bg-input)',
                              borderColor: 'var(--border-subtle)',
                              color: 'var(--text-primary)',
                            }}
                          />
                        )}
                      </form>

                      {trainerNotice && (
                        <div
                          className="inline-flex items-center gap-1.5 text-[11px] font-medium"
                          style={{ color: 'var(--accent-primary)' }}
                        >
                          <Check className="w-3.5 h-3.5 shrink-0" />
                          <span>{trainerNotice}</span>
                        </div>
                      )}

                      {evolutionProfile.trainedRules.length > 0 && (
                        <div className="space-y-1.5">
                          <div className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
                            Active trained rules ({evolutionProfile.trainedRules.length}/6)
                          </div>
                          <div className="space-y-1.5 max-h-40 overflow-y-auto">
                            {evolutionProfile.trainedRules.map((rule, idx) => (
                              <div
                                key={`${rule}-${idx}`}
                                className="px-3 py-1.5 rounded-lg border flex items-center justify-between gap-2 text-xs"
                                style={{
                                  backgroundColor: 'var(--bg-input)',
                                  borderColor: 'var(--border-subtle)',
                                  color: 'var(--text-primary)',
                                }}
                              >
                                <span className="leading-snug">{rule}</span>
                                <button
                                  type="button"
                                  onClick={() =>
                                    saveEvolutionProfile(removeTrainedStyleRule(evolutionProfile, idx))
                                  }
                                  title="Remove trained rule"
                                  aria-label="Remove trained rule"
                                  className="p-1 rounded hover:bg-rose-500/15 hover:text-rose-400 transition-colors shrink-0 cursor-pointer"
                                  style={{ color: 'var(--text-muted)' }}
                                >
                                  <Trash2 className="w-3 h-3" />
                                </button>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                      <label className="space-y-1.5 text-xs">
                        <span className="font-medium" style={{ color: 'var(--text-secondary)' }}>
                          Interests & Focus Domains
                        </span>
                        <input
                          type="text"
                          maxLength={1000}
                          value={settings.interests}
                          onChange={(e) => patch({ interests: e.target.value })}
                          placeholder="e.g., Distributed systems, physics, product design"
                          className="w-full px-3 py-2 rounded-xl border text-xs focus:outline-none"
                          style={{
                            backgroundColor: 'var(--bg-input)',
                            borderColor: 'var(--border-subtle)',
                            color: 'var(--text-primary)',
                          }}
                        />
                      </label>

                      <label className="space-y-1.5 text-xs">
                        <span className="font-medium" style={{ color: 'var(--text-secondary)' }}>
                          Learning Style
                        </span>
                        <input
                          type="text"
                          maxLength={200}
                          value={settings.learningStyle}
                          onChange={(e) => patch({ learningStyle: e.target.value })}
                          placeholder="e.g., Visual analogies & code examples"
                          className="w-full px-3 py-2 rounded-xl border text-xs focus:outline-none"
                          style={{
                            backgroundColor: 'var(--bg-input)',
                            borderColor: 'var(--border-subtle)',
                            color: 'var(--text-primary)',
                          }}
                        />
                      </label>
                    </div>

                    <div className="block space-y-2 text-xs">
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <span className="font-medium" style={{ color: 'var(--text-secondary)' }}>
                          Preferred Tone
                        </span>
                        <div className="flex items-center gap-1.5">
                          {RESPONSE_TONE_PRESETS.map((preset) => {
                            const isSelected = detectTonePresetId(settings.preferredTone) === preset.id;
                            return (
                              <button
                                key={preset.id}
                                type="button"
                                onClick={() => patch({ preferredTone: preset.settingsValue })}
                                title={preset.description}
                                className="px-2.5 py-1 rounded-lg border text-[11px] font-medium transition-colors cursor-pointer"
                                style={{
                                  backgroundColor: isSelected ? 'var(--accent-soft)' : 'var(--bg-input)',
                                  borderColor: isSelected ? 'var(--accent-border)' : 'var(--border-subtle)',
                                  color: isSelected ? 'var(--accent-primary)' : 'var(--text-muted)',
                                }}
                              >
                                {preset.shortLabel}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                      <input
                        type="text"
                        maxLength={200}
                        value={settings.preferredTone}
                        onChange={(e) => patch({ preferredTone: e.target.value })}
                        placeholder="e.g., Natural & Human, Brief & Direct, or Clear & Formal"
                        className="w-full px-3 py-2 rounded-xl border text-xs focus:outline-none"
                        style={{
                          backgroundColor: 'var(--bg-input)',
                          borderColor: 'var(--border-subtle)',
                          color: 'var(--text-primary)',
                        }}
                      />
                    </div>

                    <label className="block space-y-1.5 text-xs">
                      <span className="font-medium" style={{ color: 'var(--text-secondary)' }}>
                        Custom Global Instructions
                      </span>
                      <textarea
                        rows={3}
                        maxLength={4000}
                        value={settings.customInstructions}
                        onChange={(e) => patch({ customInstructions: e.target.value })}
                        placeholder="Rules applied across every conversation (e.g., always use TypeScript strict mode, include time complexity)…"
                        className="w-full px-3 py-2 rounded-xl border text-xs focus:outline-none resize-y"
                        style={{
                          backgroundColor: 'var(--bg-input)',
                          borderColor: 'var(--border-subtle)',
                          color: 'var(--text-primary)',
                        }}
                      />
                    </label>

                    {/* Auto-Learn Preferences Memory List */}
                    <div
                      className="p-4 rounded-xl border space-y-3"
                      style={{
                        backgroundColor: 'var(--bg-elevated)',
                        borderColor: 'var(--border-subtle)',
                      }}
                    >
                      <div className="flex items-center justify-between gap-3">
                        <div className="flex items-center gap-2">
                          <Sparkles className="w-4 h-4" style={{ color: 'var(--accent-primary)' }} />
                          <div>
                            <div className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                              Auto-Learn Preferences Memory
                            </div>
                            <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                              Remembers preferences you mention and injects them into prompts.
                            </div>
                          </div>
                        </div>

                        <button
                          type="button"
                          role="switch"
                          aria-checked={settings.autoLearnEnabled}
                          onClick={() => patch({ autoLearnEnabled: !settings.autoLearnEnabled })}
                          className="relative inline-flex h-5 w-9 items-center rounded-full transition-colors shrink-0"
                          style={{
                            backgroundColor: settings.autoLearnEnabled
                              ? 'var(--accent-primary)'
                              : 'var(--border-strong)',
                          }}
                        >
                          <span
                            className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${
                              settings.autoLearnEnabled ? 'translate-x-4.5' : 'translate-x-1'
                            }`}
                          />
                        </button>
                      </div>

                      {/* Memory Capacity Bar & Filter Tabs (FEAT-06) */}
                      <div className="space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => setMemoryFilter('all')}
                              className="px-2 py-0.5 rounded-md border text-[11px] font-medium cursor-pointer"
                              style={{
                                backgroundColor: memoryFilter === 'all' ? 'var(--accent-soft)' : 'transparent',
                                borderColor: memoryFilter === 'all' ? 'var(--accent-border)' : 'var(--border-subtle)',
                                color: memoryFilter === 'all' ? 'var(--text-primary)' : 'var(--text-muted)',
                              }}
                            >
                              All ({visibleMemories.length})
                            </button>
                            <button
                              type="button"
                              onClick={() => setMemoryFilter('pinned')}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] font-medium cursor-pointer"
                              style={{
                                backgroundColor: memoryFilter === 'pinned' ? 'var(--accent-soft)' : 'transparent',
                                borderColor: memoryFilter === 'pinned' ? 'var(--accent-border)' : 'var(--border-subtle)',
                                color: memoryFilter === 'pinned' ? 'var(--text-primary)' : 'var(--text-muted)',
                              }}
                            >
                              <Pin className="w-2.5 h-2.5" />
                              Pinned ({visibleMemories.filter(isPinnedMemory).length})
                            </button>
                          </div>
                          <span className="font-mono" style={{ color: 'var(--text-muted)' }}>
                            {visibleMemories.length} / {maxVisibleMemories} cap
                          </span>
                        </div>
                        <div className="h-1.5 rounded-full overflow-hidden" style={{ backgroundColor: 'var(--bg-input)' }}>
                          <div
                            className="h-full rounded-full transition-all duration-300"
                            style={{
                              width: `${Math.min(100, (visibleMemories.length / maxVisibleMemories) * 100)}%`,
                              backgroundColor: 'var(--accent-primary)',
                            }}
                          />
                        </div>
                      </div>

                      <form onSubmit={handleAddMemory} className="flex gap-2">
                        <input
                          type="text"
                          value={newMemory}
                          onChange={(e) => setNewMemory(e.target.value)}
                          placeholder="Add a memory (e.g., I prefer concise Python scripts)…"
                          className="flex-1 min-w-0 px-3 py-1.5 rounded-lg border text-xs focus:outline-none"
                          style={{
                            backgroundColor: 'var(--bg-input)',
                            borderColor: 'var(--border-subtle)',
                            color: 'var(--text-primary)',
                          }}
                        />
                        <button
                          type="submit"
                          disabled={visibleMemories.length >= maxVisibleMemories}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold shrink-0 ultron-press disabled:opacity-45"
                          style={{ backgroundColor: 'var(--cta-bg)', color: 'var(--cta-text)' }}
                        >
                          <Plus className="w-3.5 h-3.5" />
                          Add
                        </button>
                      </form>

                      {visibleMemories.length === 0 ? (
                        <p className="text-xs py-2" style={{ color: 'var(--text-muted)' }}>
                          No memories saved yet. Add one above or mention a preference in chat.
                        </p>
                      ) : (
                        <div className="space-y-1.5 max-h-52 overflow-y-auto">
                          {visibleMemories
                            .map((mem, idx) => ({ mem, idx, pinned: isPinnedMemory(mem) }))
                            .filter((item) => memoryFilter === 'all' || item.pinned)
                            .map(({ mem, idx, pinned }) => (
                              <div
                                key={`${mem}-${idx}`}
                                className="px-3 py-2 rounded-lg border flex items-center justify-between gap-2 text-xs"
                                style={{
                                  backgroundColor: pinned ? 'var(--accent-soft)' : 'var(--bg-input)',
                                  borderColor: pinned ? 'var(--accent-border)' : 'var(--border-subtle)',
                                }}
                              >
                                {editingMemoryIdx === idx ? (
                                  <div className="flex-1 flex items-center gap-2">
                                    <input
                                      type="text"
                                      value={editingMemoryText}
                                      onChange={(e) => setEditingMemoryText(e.target.value)}
                                      onKeyDown={(e) => {
                                        if (e.key === 'Enter') handleSaveMemoryEdit(idx);
                                      }}
                                      className="flex-1 bg-transparent border-b focus:outline-none text-xs"
                                      style={{
                                        borderColor: 'var(--accent-primary)',
                                        color: 'var(--text-primary)',
                                      }}
                                    />
                                    <button
                                      type="button"
                                      onClick={() => handleSaveMemoryEdit(idx)}
                                      className="text-[11px] font-semibold cursor-pointer"
                                      style={{ color: 'var(--accent-primary)' }}
                                    >
                                      Save
                                    </button>
                                  </div>
                                ) : (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() => handleTogglePinMemory(idx)}
                                      title={pinned ? 'Unpin priority memory' : 'Pin memory (always prioritized)'}
                                      aria-label={pinned ? 'Unpin memory' : 'Pin memory'}
                                      className="p-1 rounded hover:bg-white/10 shrink-0 cursor-pointer"
                                      style={{ color: pinned ? 'var(--accent-primary)' : 'var(--text-muted)' }}
                                    >
                                      <Pin className={`w-3.5 h-3.5 ${pinned ? 'fill-current' : ''}`} />
                                    </button>
                                    <span
                                      onClick={() => {
                                        setEditingMemoryIdx(idx);
                                        setEditingMemoryText(stripMemoryPin(mem));
                                      }}
                                      title="Click to edit memory"
                                      className="flex-1 cursor-pointer leading-relaxed"
                                      style={{ color: 'var(--text-primary)' }}
                                    >
                                      {stripMemoryPin(mem)}
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() => handleDeleteMemory(idx)}
                                      aria-label="Delete memory"
                                      className="p-1 text-rose-400/80 hover:text-rose-400 shrink-0 cursor-pointer"
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                    </button>
                                  </>
                                )}
                              </div>
                            ))}
                        </div>
                      )}
                    </div>

                    {/* Stage 16: Live Provider, Model & 3-State Capability Registry Diagnostics */}
                    {healthRegistry?.providerSnapshots && (
                      <div
                        className="p-4 rounded-xl border space-y-3"
                        style={{
                          backgroundColor: 'var(--bg-elevated)',
                          borderColor: 'var(--border-subtle)',
                        }}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <Brain className="w-4 h-4 shrink-0" style={{ color: 'var(--accent-primary)' }} />
                            <div>
                              <div className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                                Multi-Model Provider &amp; Capability Registry
                              </div>
                              <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                                Live configuration state vs. runtime operational state and 3-state capability verification.
                              </div>
                            </div>
                          </div>
                          {healthRegistry.models && healthRegistry.models.length > 0 && (
                            <button
                              type="button"
                              onClick={() => setShowAllRegistryModels((v) => !v)}
                              className="px-2.5 py-1 rounded-lg border text-[11px] font-medium cursor-pointer"
                              style={{
                                backgroundColor: showAllRegistryModels ? 'var(--accent-soft)' : 'var(--bg-input)',
                                borderColor: showAllRegistryModels ? 'var(--accent-border)' : 'var(--border-subtle)',
                                color: showAllRegistryModels ? 'var(--accent-primary)' : 'var(--text-secondary)',
                              }}
                            >
                              {showAllRegistryModels
                                ? 'Hide Model Matrix'
                                : `Inspect ${healthRegistry.models.length} Registered Models`}
                            </button>
                          )}
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          {healthRegistry.providerSnapshots.map((p) => {
                            const opColor =
                              !p.configured
                                ? 'text-slate-400 border-white/10 bg-white/5'
                                : p.operationalState === 'operational'
                                  ? 'text-emerald-300 border-emerald-400/25 bg-emerald-500/15'
                                  : p.operationalState === 'rate_limited' || p.operationalState === 'cooldown'
                                    ? 'text-amber-300 border-amber-400/25 bg-amber-500/15'
                                    : p.operationalState === 'auth_failed'
                                      ? 'text-rose-300 border-rose-400/25 bg-rose-500/15'
                                      : 'text-sky-300 border-sky-400/25 bg-sky-500/10';
                            const opLabel = !p.configured
                              ? 'Not Configured'
                              : p.operationalState === 'operational'
                                ? 'Verified Operational'
                                : p.operationalState === 'unknown'
                                  ? 'Configured · Standby'
                                  : p.operationalState.replace('_', ' ');

                            return (
                              <div
                                key={p.provider}
                                className="px-3 py-2 rounded-lg border flex items-center justify-between gap-2 text-xs"
                                style={{
                                  backgroundColor: 'var(--bg-input)',
                                  borderColor: 'var(--border-subtle)',
                                }}
                              >
                                <div className="min-w-0">
                                  <div className="font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                                    {p.displayName}
                                  </div>
                                  <div className="text-[10px] font-mono" style={{ color: 'var(--text-muted)' }}>
                                    id: {p.provider}
                                    {typeof p.lastLatencyMs === 'number' ? ` · ${p.lastLatencyMs}ms` : ''}
                                    {p.lastErrorCode ? ` · ${p.lastErrorCode}` : ''}
                                  </div>
                                </div>
                                <span
                                  className={`text-[10px] font-mono px-2 py-0.5 rounded border shrink-0 capitalize ${opColor}`}
                                >
                                  {opLabel}
                                </span>
                              </div>
                            );
                          })}
                        </div>

                        {showAllRegistryModels && healthRegistry.models && (
                          <div className="space-y-1.5 max-h-60 overflow-y-auto pt-1">
                            {healthRegistry.models.map((m) => {
                              const keyCaps: Array<[string, string]> = [
                                ['output_text', 'Text'],
                                ['streaming', 'Stream'],
                                ['web_search', 'Web'],
                                ['input_image', 'Vision'],
                                ['input_audio', 'Audio In'],
                                ['output_audio', 'TTS'],
                                ['output_image', 'Image Out'],
                                ['output_video', 'Video Out'],
                              ];
                              return (
                                <div
                                  key={`${m.providerId}-${m.modelId}`}
                                  className="px-3 py-2 rounded-lg border space-y-1 text-[11px]"
                                  style={{
                                    backgroundColor: 'var(--bg-input)',
                                    borderColor: 'var(--border-subtle)',
                                  }}
                                >
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <div className="font-semibold font-mono" style={{ color: 'var(--text-primary)' }}>
                                      {m.modelId}
                                      {m.isDynamicRoute && (
                                        <span className="ml-1.5 text-[10px] px-1.5 py-0.5 rounded bg-purple-500/15 text-purple-300 border border-purple-400/25">
                                          dynamic route
                                        </span>
                                      )}
                                    </div>
                                    <div className="text-[10px] font-mono" style={{ color: 'var(--text-muted)' }}>
                                      provider: <strong>{m.providerId}</strong> · origin: <strong>{m.modelOrigin}</strong> · status:{' '}
                                      <strong>{m.verificationStatus}</strong>
                                      {m.contextWindow !== null
                                        ? ` · ctx: ${Math.round(m.contextWindow / 1024)}k`
                                        : ' · ctx: unknown'}
                                    </div>
                                  </div>
                                  <div className="flex flex-wrap items-center gap-1">
                                    {keyCaps.map(([capKey, label]) => {
                                      const st = m.effectiveCapabilities?.[capKey] || 'unknown';
                                      const badgeTone =
                                        st === 'supported'
                                          ? 'bg-emerald-500/15 text-emerald-300 border-emerald-400/25'
                                          : st === 'unknown'
                                            ? 'bg-amber-500/15 text-amber-300 border-amber-400/25'
                                            : 'bg-white/5 text-slate-500 border-white/10';
                                      return (
                                        <span
                                          key={capKey}
                                          title={`${label}: ${st}`}
                                          className={`text-[10px] font-mono px-1.5 py-0.5 rounded border ${badgeTone}`}
                                        >
                                          {label}: {st}
                                        </span>
                                      );
                                    })}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {/* 4. PUBLIC LINKS MANAGER TAB */}
                {tab === 'links' && (
                  <div className="space-y-5">
                    <div className="space-y-2">
                      <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                        Shareable Read-Only Public Links
                      </h3>
                      <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                        Create a clean read-only link (?share=threadId) for any conversation. Private attachments and account emails are never included.
                      </p>

                      {activeThreadId && (
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            disabled={sharingBusy}
                            onClick={() => {
                              if (onOpenShareGuard) {
                                onClose();
                                onOpenShareGuard();
                              } else {
                                void handleShareThread(activeThreadId);
                              }
                            }}
                            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold ultron-press transition-colors cursor-pointer"
                            style={{ backgroundColor: 'var(--cta-bg)', color: 'var(--cta-text)' }}
                          >
                            <ShieldCheck className="w-3.5 h-3.5" />
                            {sharingBusy ? 'Publishing…' : 'Open Privacy Guard & Share Active Chat'}
                          </button>
                        </div>
                      )}
                    </div>

                    {/* Existing Threads Quick-Share */}
                    {threads.length > 0 && (
                      <div className="space-y-2">
                        <h4 className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                          Manage Published Links ({publicShares.length})
                        </h4>
                        {publicShares.length === 0 ? (
                          <div
                            className="p-4 rounded-xl border text-xs"
                            style={{
                              backgroundColor: 'var(--bg-elevated)',
                              borderColor: 'var(--border-subtle)',
                              color: 'var(--text-muted)',
                            }}
                          >
                            No public links created yet. Open a chat and run the Privacy Guard above to publish a read-only link.
                          </div>
                        ) : (
                          <div className="space-y-2">
                            {publicShares.map((sh) => {
                              const expired = Boolean(sh.expiresAt && sh.expiresAt < Date.now());
                              const statusLabel = !sh.active ? 'Revoked' : expired ? 'Expired' : 'Active';
                              return (
                                <div
                                  key={sh.id}
                                  className="p-3.5 rounded-xl border flex flex-wrap items-center justify-between gap-3"
                                  style={{
                                    backgroundColor: 'var(--bg-elevated)',
                                    borderColor: 'var(--border-subtle)',
                                  }}
                                >
                                  <div className="min-w-0 flex-1 space-y-0.5">
                                    <div className="flex items-center gap-2">
                                      <span
                                        className="text-xs font-semibold truncate"
                                        style={{ color: 'var(--text-primary)' }}
                                      >
                                        {sh.title}
                                      </span>
                                      <span
                                        className={`text-[10px] font-mono px-1.5 py-0.5 rounded border shrink-0 ${
                                          statusLabel === 'Active'
                                            ? 'bg-emerald-500/15 text-emerald-300 border-emerald-400/25'
                                            : statusLabel === 'Expired'
                                              ? 'bg-amber-500/15 text-amber-300 border-amber-400/25'
                                              : 'bg-white/5 text-slate-400 border-white/10'
                                        }`}
                                      >
                                        {statusLabel}
                                      </span>
                                    </div>
                                    <div
                                      className="text-[11px] font-mono truncate flex items-center gap-2"
                                      style={{ color: 'var(--text-muted)' }}
                                    >
                                      <span>?share={sh.threadId}</span>
                                      {sh.expiresAt && (
                                        <span className="inline-flex items-center gap-1">
                                          <Clock className="w-3 h-3" />
                                          {expired ? 'Expired ' : 'Exp '}
                                          {new Date(sh.expiresAt).toLocaleDateString()}
                                        </span>
                                      )}
                                    </div>
                                  </div>
                                  <div className="flex items-center gap-1.5 shrink-0">
                                    <button
                                      type="button"
                                      onClick={() => void handleCopyShareLink(sh.threadId)}
                                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border text-xs font-medium ultron-press cursor-pointer"
                                      style={{
                                        backgroundColor: 'var(--bg-surface-solid)',
                                        borderColor: 'var(--border-subtle)',
                                        color: 'var(--text-primary)',
                                      }}
                                    >
                                      {copiedShareId === sh.threadId ? (
                                        <>
                                          <Check className="w-3 h-3 text-emerald-400" />
                                          Copied
                                        </>
                                      ) : (
                                        <>
                                          <Copy className="w-3 h-3" />
                                          Copy
                                        </>
                                      )}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => void onToggleShareActive(sh.id, !sh.active)}
                                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border text-xs font-medium ultron-press cursor-pointer"
                                      style={{
                                        borderColor: sh.active ? 'rgba(244,63,94,0.35)' : 'var(--border-subtle)',
                                        color: sh.active ? '#FDA4AF' : 'var(--text-secondary)',
                                      }}
                                    >
                                      {sh.active ? <ShieldOff className="w-3 h-3" /> : <Link2 className="w-3 h-3" />}
                                      {sh.active ? 'Revoke' : 'Restore'}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => void onDeleteShare(sh.id)}
                                      aria-label={`Delete link for ${sh.title}`}
                                      className="p-1.5 rounded-lg text-rose-400/80 hover:text-rose-400 cursor-pointer"
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                    </button>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {/* 5. HELP & SHORTCUTS TAB */}
                {tab === 'help' && (
                  <div className="space-y-5 text-xs" style={{ color: 'var(--text-secondary)' }}>
                    <div className="space-y-2.5">
                      <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                        Keyboard Shortcuts
                      </h3>
                      <div
                        className="rounded-xl border divide-y"
                        style={{
                          backgroundColor: 'var(--bg-elevated)',
                          borderColor: 'var(--border-subtle)',
                        }}
                      >
                        {[
                          ['Send Message', 'Enter'],
                          ['Insert New Line', 'Shift + Enter'],
                          ['New Conversation', 'Ctrl / Cmd + K'],
                          ['Toggle Settings', 'Ctrl / Cmd + ,'],
                          ['Stop Audio / Generation', 'Escape'],
                        ].map(([label, keys]) => (
                          <div
                            key={label}
                            className="px-3.5 py-2.5 flex items-center justify-between"
                            style={{ borderColor: 'var(--border-subtle)' }}
                          >
                            <span>{label}</span>
                            <kbd
                              className="px-2 py-0.5 rounded border font-mono text-[11px]"
                              style={{
                                backgroundColor: 'var(--bg-input)',
                                borderColor: 'var(--border-strong)',
                                color: 'var(--text-primary)',
                              }}
                            >
                              {keys}
                            </kbd>
                          </div>
                        ))}
                      </div>
                    </div>

                    <div className="space-y-2">
                      <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                        4-AI Strong Debate & Voice Architecture
                      </h3>
                      <p className="leading-relaxed">
                        Strong Debate runs Logic Checker, Critical Challenger, and Fact & Code Verifier concurrently with automatic multi-provider failover, then passes their insights to the Final Judge (Ultron) for one authoritative Final Verdict.
                      </p>
                      <p className="leading-relaxed">
                        Voice input uses live browser Speech Recognition (en-IN with en-US fallback) and automatically offers Record & Transcribe via Gemini if your browser blocks or delays live recognition. Mention &ldquo;PDF&rdquo; in any prompt to unlock an on-demand PDF download on that response.
                      </p>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
