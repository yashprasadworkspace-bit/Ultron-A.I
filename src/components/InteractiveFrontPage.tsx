import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AnimatePresence,
  LayoutGroup,
  motion,
  useMotionValue,
  useReducedMotion,
  useSpring,
  useTransform,
} from 'motion/react';
import {
  AlertCircle,
  ChevronDown,
  Code2,
  Film,
  GitBranch,
  Image as ImageIcon,
  Layers,
  LayoutGrid,
  Orbit,
  Scale,
  Search,
  Sparkles,
  Volume2,
  Wand2,
  Waves,
  Zap,
} from 'lucide-react';
import {
  THEMES,
  type ChatMode,
  type OutputType,
  type ThemeId,
} from '../types/ultron';
import { UltronLogo } from './UltronLogo';
import { EASE_OUT_EXPO } from '../lib/motionPresets';

export type VisualFrontMode = 'normal' | 'fast' | 'debate' | 'image' | 'video';

export interface FrontQuickActionPayload {
  action:
    | 'research'
    | 'code-debug'
    | 'strong-debate'
    | 'task-plan'
    | 'study'
    | 'media-studio'
    | 'analyze'
    | 'code'
    | 'voice'
    | 'diagram'
    | 'flowchart'
    | 'concept'
    | 'isometric'
    | 'video-orbit'
    | 'video-waves'
    | 'video-network'
    | 'audit';
}

export interface ThemeOriginPoint {
  x: number;
  y: number;
}

interface InteractiveFrontPageProps {
  mode: ChatMode;
  outputType: OutputType;
  coreGlowColor: string;
  themeId: ThemeId;
  authError: string;
  autoFixOnSend: boolean;
  voiceEnabled: boolean;
  cardsEnabled: boolean;
  webSearchMode?: 'auto' | 'on' | 'off';
  enableTaskPlanning?: boolean;
  onSelectMode: (next: VisualFrontMode) => void;
  onSelectTheme: (themeId: ThemeId, origin?: ThemeOriginPoint) => void;
  onToggleAutoFix: (val: boolean) => void;
  onToggleVoice: (val: boolean) => void;
  onToggleCards: (val: boolean) => void;
  onQuickAction: (action: FrontQuickActionPayload['action']) => void;
  composerSlot?: React.ReactNode;
}

interface EnergyPulse {
  id: number;
  tint: string;
}

interface CompactStarterChip {
  id: string;
  label: string;
  action: FrontQuickActionPayload['action'];
  icon: React.ReactNode;
}

const MODE_OPTIONS: Array<{
  id: VisualFrontMode;
  label: string;
  tint: string;
  icon: React.ReactNode;
}> = [
  {
    id: 'normal',
    label: 'Normal',
    tint: 'var(--accent-primary)',
    icon: <Sparkles className="w-3.5 h-3.5" />,
  },
  {
    id: 'fast',
    label: 'Fast',
    tint: '#06B6D4',
    icon: <Zap className="w-3.5 h-3.5" />,
  },
  {
    id: 'debate',
    label: 'Debate',
    tint: '#A855F7',
    icon: <Scale className="w-3.5 h-3.5" />,
  },
  {
    id: 'image',
    label: 'Image',
    tint: '#10B981',
    icon: <ImageIcon className="w-3.5 h-3.5" />,
  },
  {
    id: 'video',
    label: 'Video',
    tint: '#F59E0B',
    icon: <Film className="w-3.5 h-3.5" />,
  },
];

const STARTER_CHIPS_BY_MODE: Record<VisualFrontMode, CompactStarterChip[]> = {
  normal: [
    { id: 'deep-analysis', label: 'Deep Analysis', action: 'analyze', icon: <Search className="w-3.5 h-3.5" /> },
    { id: 'write-code', label: 'Write Code', action: 'code', icon: <Code2 className="w-3.5 h-3.5" /> },
    { id: 'architecture-audit', label: 'Architecture Audit', action: 'audit', icon: <Scale className="w-3.5 h-3.5" /> },
  ],
  fast: [
    { id: 'quick-analysis', label: 'Deep Analysis', action: 'analyze', icon: <Zap className="w-3.5 h-3.5" /> },
    { id: 'fast-code', label: 'Write Code', action: 'code', icon: <Code2 className="w-3.5 h-3.5" /> },
    { id: 'fast-audit', label: 'Architecture Audit', action: 'audit', icon: <Scale className="w-3.5 h-3.5" /> },
  ],
  debate: [
    { id: 'debate-audit', label: 'Architecture Audit', action: 'audit', icon: <Scale className="w-3.5 h-3.5" /> },
    { id: 'debate-analysis', label: 'Deep Analysis', action: 'analyze', icon: <Search className="w-3.5 h-3.5" /> },
    { id: 'debate-code', label: 'Code Review', action: 'code', icon: <Code2 className="w-3.5 h-3.5" /> },
  ],
  image: [
    { id: 'img-diagram', label: 'System Diagram', action: 'diagram', icon: <Layers className="w-3.5 h-3.5" /> },
    { id: 'img-flowchart', label: 'Visual Flowchart', action: 'flowchart', icon: <GitBranch className="w-3.5 h-3.5" /> },
    { id: 'img-concept', label: 'Product Concept', action: 'concept', icon: <ImageIcon className="w-3.5 h-3.5" /> },
  ],
  video: [
    { id: 'vid-orbit', label: 'Orbital Motion', action: 'video-orbit', icon: <Orbit className="w-3.5 h-3.5" /> },
    { id: 'vid-waves', label: 'Kinetic Waves', action: 'video-waves', icon: <Waves className="w-3.5 h-3.5" /> },
    { id: 'vid-network', label: 'Neural Network', action: 'video-network', icon: <Film className="w-3.5 h-3.5" /> },
  ],
};

// Zero-blur 4-beat entrance (~560ms total) using compositor transform & opacity only
const STAGE_CONTAINER_VARIANTS = {
  hidden: { opacity: 0 },
  visible: {
    opacity: 1,
    transition: {
      staggerChildren: 0.08,
      delayChildren: 0,
    },
  },
  exit: {
    opacity: 0,
    scale: 0.99,
    y: -8,
    transition: { duration: 0.18, ease: EASE_OUT_EXPO },
  },
};

const BEAT_VARIANTS = {
  hidden: { opacity: 0, y: 10 },
  visible: {
    opacity: 1,
    y: 0,
    transition: { duration: 0.32, ease: EASE_OUT_EXPO },
  },
};

const REDUCED_BEAT_VARIANTS = {
  hidden: { opacity: 0 },
  visible: {
    opacity: 1,
    transition: { duration: 0.12 },
  },
};

const THUMB_SPRING = {
  type: 'spring' as const,
  stiffness: 520,
  damping: 32,
  mass: 0.65,
};

const CAPSULE_SPRING = {
  type: 'spring' as const,
  stiffness: 430,
  damping: 32,
  mass: 0.72,
};

const POINTER_SPRING = {
  stiffness: 150,
  damping: 26,
  mass: 0.72,
};

interface CompactSwitchProps {
  label: string;
  icon: React.ReactNode;
  checked: boolean;
  accentColor: string;
  reducedMotion: boolean;
  onToggle: (next: boolean) => void;
}

const CompactSwitch: React.FC<CompactSwitchProps> = React.memo(
  ({ label, icon, checked, accentColor, reducedMotion, onToggle }) => {
    const [flash, setFlash] = useState(false);
    const timerRef = useRef<number | null>(null);

    useEffect(() => {
      return () => {
        if (timerRef.current) window.clearTimeout(timerRef.current);
      };
    }, []);

    const handleClick = () => {
      const next = !checked;
      onToggle(next);
      if (next && !reducedMotion) {
        setFlash(true);
        if (timerRef.current) window.clearTimeout(timerRef.current);
        timerRef.current = window.setTimeout(() => setFlash(false), 320);
      }
    };

    return (
      <motion.button
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={handleClick}
        whileTap={reducedMotion ? undefined : { scale: 0.96 }}
        transition={{ duration: 0.14, ease: EASE_OUT_EXPO }}
        className="inline-flex items-center gap-2 min-h-[32px] px-2.5 py-1 rounded-full border text-xs font-medium cursor-pointer select-none touch-manipulation whitespace-nowrap shrink-0 transition-colors"
        style={{
          backgroundColor: checked ? 'var(--accent-soft)' : 'var(--bg-input)',
          borderColor: flash
            ? accentColor
            : checked
              ? 'var(--accent-border)'
              : 'var(--border-subtle)',
          color: checked ? 'var(--text-primary)' : 'var(--text-secondary)',
        }}
      >
        <span
          className="shrink-0 transition-colors"
          style={{ color: checked ? accentColor : 'var(--text-muted)' }}
          aria-hidden="true"
        >
          {icon}
        </span>
        <span>{label}</span>
        <span
          aria-hidden="true"
          className="relative inline-flex items-center w-6 h-3.5 rounded-full p-0.5 shrink-0 transition-colors"
          style={{
            backgroundColor: checked ? accentColor : 'var(--border-strong)',
          }}
        >
          <motion.span
            animate={{ x: checked ? 10 : 0 }}
            transition={reducedMotion ? { duration: 0.08 } : THUMB_SPRING}
            className="block w-2.5 h-2.5 rounded-full bg-white shadow-sm"
            style={{ willChange: 'transform' }}
          />
        </span>
      </motion.button>
    );
  },
);
CompactSwitch.displayName = 'CompactSwitch';

export const InteractiveFrontPage = React.forwardRef<HTMLDivElement, InteractiveFrontPageProps>(
  (
    {
      mode,
      outputType,
      coreGlowColor,
      themeId,
      authError,
      autoFixOnSend,
      voiceEnabled,
      cardsEnabled,
      onSelectMode,
      onSelectTheme,
      onToggleAutoFix,
      onToggleVoice,
      onToggleCards,
      onQuickAction,
      composerSlot,
    },
    forwardedRef,
  ) => {
    const prefersReducedMotion = Boolean(useReducedMotion());
    const stageRef = useRef<HTMLDivElement | null>(null);
    const pulseIdRef = useRef(0);
    const [pulses, setPulses] = useState<EnergyPulse[]>([]);
    const [switchesExpanded, setSwitchesExpanded] = useState<boolean>(true);

    const activeVisualMode: VisualFrontMode =
      outputType === 'image'
        ? 'image'
        : outputType === 'video'
          ? 'video'
          : mode === 'debate'
            ? 'debate'
            : mode === 'fast'
              ? 'fast'
              : 'normal';

    const activeThemeMeta = useMemo(
      () => THEMES.find((t) => t.id === themeId) || THEMES[0],
      [themeId],
    );

    const activeAccentHex = useMemo(() => {
      if (activeVisualMode === 'fast') return '#06B6D4';
      if (activeVisualMode === 'debate') return '#A855F7';
      if (activeVisualMode === 'image') return '#10B981';
      if (activeVisualMode === 'video') return '#F59E0B';
      return coreGlowColor || activeThemeMeta.defaultGlow;
    }, [activeVisualMode, coreGlowColor, activeThemeMeta.defaultGlow]);

    const starterChips = STARTER_CHIPS_BY_MODE[activeVisualMode];

    // Zero-rerender pointer-reactive magnetic stage (useMotionValue + useSpring)
    const rawPointerX = useMotionValue(0);
    const rawPointerY = useMotionValue(0);
    const rawNormX = useMotionValue(0);
    const rawNormY = useMotionValue(0);
    const rawSpotlightOpacity = useMotionValue(0);

    const springPointerX = useSpring(rawPointerX, POINTER_SPRING);
    const springPointerY = useSpring(rawPointerY, POINTER_SPRING);
    const springNormX = useSpring(rawNormX, POINTER_SPRING);
    const springNormY = useSpring(rawNormY, POINTER_SPRING);
    const springSpotlightOpacity = useSpring(rawSpotlightOpacity, {
      stiffness: 140,
      damping: 26,
    });

    const outerOrbitX = useTransform(springNormX, [-1, 1], [-14, 14]);
    const outerOrbitY = useTransform(springNormY, [-1, 1], [-9, 9]);
    const innerOrbitX = useTransform(springNormX, [-1, 1], [-7, 7]);
    const innerOrbitY = useTransform(springNormY, [-1, 1], [-5, 5]);

    const setMergedRef = useCallback(
      (node: HTMLDivElement | null) => {
        stageRef.current = node;
        if (typeof forwardedRef === 'function') {
          forwardedRef(node);
        } else if (forwardedRef) {
          forwardedRef.current = node;
        }
      },
      [forwardedRef],
    );

    const handleStagePointerMove = useCallback(
      (e: React.PointerEvent<HTMLDivElement>) => {
        if (prefersReducedMotion) return;
        const el = stageRef.current;
        if (!el) return;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;

        const relX = e.clientX - rect.left;
        const relY = e.clientY - rect.top;
        rawPointerX.set(relX - 260);
        rawPointerY.set(relY - 260);
        rawNormX.set(Math.max(-1, Math.min(1, (relX / rect.width - 0.5) * 2)));
        rawNormY.set(Math.max(-1, Math.min(1, (relY / rect.height - 0.5) * 2)));
        rawSpotlightOpacity.set(1);
      },
      [prefersReducedMotion, rawNormX, rawNormY, rawPointerX, rawPointerY, rawSpotlightOpacity],
    );

    const handleStagePointerLeave = useCallback(() => {
      rawNormX.set(0);
      rawNormY.set(0);
      rawSpotlightOpacity.set(0);
    }, [rawNormX, rawNormY, rawSpotlightOpacity]);

    const triggerStageRipple = useCallback(() => {
      if (prefersReducedMotion) return;
      const nextId = ++pulseIdRef.current;
      setPulses((prev) => [...prev.slice(-2), { id: nextId, tint: activeAccentHex }]);
    }, [activeAccentHex, prefersReducedMotion]);

    const handleRemovePulse = useCallback((id: number) => {
      setPulses((prev) => prev.filter((p) => p.id !== id));
    }, []);

    const beatVariants = prefersReducedMotion ? REDUCED_BEAT_VARIANTS : BEAT_VARIANTS;

    return (
      <motion.div
        ref={setMergedRef}
        variants={STAGE_CONTAINER_VARIANTS}
        initial="hidden"
        animate="visible"
        exit={prefersReducedMotion ? { opacity: 0, transition: { duration: 0.12 } } : 'exit'}
        onPointerMove={handleStagePointerMove}
        onPointerLeave={handleStagePointerLeave}
        className="relative w-full min-h-full flex flex-col items-center justify-center px-3.5 sm:px-6 py-4 sm:py-6 overflow-x-hidden select-none"
        style={{ willChange: 'transform, opacity' }}
      >
        {/* Subtle Architectural Hairline Coordinate Grid */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-0 ultron-architectural-grid opacity-70"
        />

        {/* Theme-Tinted Zenith Aura */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-[440px] z-0 transition-all duration-500"
          style={{
            background: `radial-gradient(ellipse 52% 44% at 50% 24%, ${activeAccentHex}1f 0%, ${activeAccentHex}08 48%, transparent 76%)`,
          }}
        />

        {/* Pointer-Reactive Magnetic Radial Spotlight (Zero React Re-Renders) */}
        {!prefersReducedMotion && (
          <motion.div
            aria-hidden="true"
            className="pointer-events-none absolute top-0 left-0 w-[520px] h-[520px] rounded-full z-0"
            style={{
              x: springPointerX,
              y: springPointerY,
              opacity: springSpotlightOpacity,
              background: `radial-gradient(circle, ${activeAccentHex}1b 0%, ${activeAccentHex}08 42%, transparent 72%)`,
              willChange: 'transform, opacity',
            }}
          />
        )}

        {/* Auth Error Notice (if any) */}
        {authError && (
          <div className="relative z-10 w-full max-w-[780px] flex justify-center mb-3">
            <div
              role="alert"
              className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl border text-xs ultron-surface-tile"
              style={{
                borderColor: 'rgba(244, 63, 94, 0.36)',
                color: '#FB7185',
              }}
            >
              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate max-w-[360px]">{authError}</span>
            </div>
          </div>
        )}

        {/* ULTRA-CLEAN CENTER STAGE (4-Beat 60fps Choreography) */}
        <div className="relative z-10 w-full max-w-[780px] flex flex-col items-center gap-4 sm:gap-5 my-auto">
          {/* BEAT 1: MAGNETIC HERO STAGE — Custom Vector UltronLogo + ULTRON AI Wordmark */}
          <motion.div
            variants={beatVariants}
            className="relative w-full flex items-center justify-center py-5 sm:py-7"
          >
            <div
              onClick={triggerStageRipple}
              className="relative flex items-center justify-center px-8 py-4 sm:px-14 sm:py-6 cursor-pointer"
            >
              {/* Concentric Orbital Rings & Radial Aura Driven by Pointer MotionValues */}
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 flex items-center justify-center z-0"
              >
                <motion.span
                  className="absolute w-64 h-64 sm:w-80 sm:h-80 rounded-full"
                  style={{
                    x: prefersReducedMotion ? 0 : outerOrbitX,
                    y: prefersReducedMotion ? 0 : outerOrbitY,
                    background: `radial-gradient(circle, ${activeAccentHex}26 0%, ${activeAccentHex}09 46%, transparent 72%)`,
                    willChange: 'transform, opacity',
                  }}
                  animate={
                    prefersReducedMotion
                      ? { opacity: 0.85 }
                      : { scale: [0.97, 1.03, 0.97], opacity: [0.76, 1, 0.76] }
                  }
                  transition={
                    prefersReducedMotion
                      ? { duration: 0.01 }
                      : { duration: 5.8, repeat: Infinity, ease: 'easeInOut' }
                  }
                />

                {/* Outer Concentric Orbital Ring */}
                <motion.div
                  className="absolute w-52 h-52 sm:w-64 sm:h-64 flex items-center justify-center"
                  style={{
                    x: prefersReducedMotion ? 0 : outerOrbitX,
                    y: prefersReducedMotion ? 0 : outerOrbitY,
                    willChange: 'transform',
                  }}
                >
                  <svg
                    viewBox="0 0 260 260"
                    className={`w-full h-full ${prefersReducedMotion ? '' : 'animate-ultron-orbit'}`}
                    fill="none"
                  >
                    <circle
                      cx="130"
                      cy="130"
                      r="122"
                      stroke="var(--border-subtle)"
                      strokeWidth="1"
                    />
                    <path
                      d="M 130 8 A 122 122 0 0 1 218 45"
                      stroke={activeAccentHex}
                      strokeOpacity="0.52"
                      strokeWidth="1.3"
                      strokeLinecap="round"
                    />
                    <path
                      d="M 130 252 A 122 122 0 0 1 42 215"
                      stroke={activeAccentHex}
                      strokeOpacity="0.34"
                      strokeWidth="1.3"
                      strokeLinecap="round"
                    />
                  </svg>
                </motion.div>

                {/* Inner Counter-Rotating Precision Ring */}
                <motion.div
                  className="absolute w-36 h-36 sm:w-44 sm:h-44 flex items-center justify-center"
                  style={{
                    x: prefersReducedMotion ? 0 : innerOrbitX,
                    y: prefersReducedMotion ? 0 : innerOrbitY,
                    willChange: 'transform',
                  }}
                >
                  <svg
                    viewBox="0 0 180 180"
                    className={`w-full h-full ${prefersReducedMotion ? '' : 'animate-ultron-orbit-reverse'}`}
                    fill="none"
                  >
                    <circle
                      cx="90"
                      cy="90"
                      r="84"
                      stroke={activeAccentHex}
                      strokeOpacity="0.24"
                      strokeWidth="1"
                      strokeDasharray="3 8"
                    />
                  </svg>
                </motion.div>
              </div>

              {/* Expanding Ripple Ring on Stage / Logo Click */}
              <AnimatePresence>
                {pulses.map((pulse) => (
                  <motion.span
                    key={pulse.id}
                    aria-hidden="true"
                    initial={{ scale: 0.52, opacity: 0.58 }}
                    animate={{ scale: 2.3, opacity: 0 }}
                    exit={{ opacity: 0 }}
                    transition={{ duration: 0.78, ease: EASE_OUT_EXPO }}
                    onAnimationComplete={() => handleRemovePulse(pulse.id)}
                    className="pointer-events-none absolute w-32 h-32 sm:w-40 sm:h-40 rounded-full border z-0"
                    style={{
                      borderColor: pulse.tint,
                      willChange: 'transform, opacity',
                    }}
                  />
                ))}
              </AnimatePresence>

              {/* Bespoke Geometric Vector Logo + Crisp ULTRON AI Wordmark */}
              <div className="relative z-10 flex items-center gap-4 sm:gap-5">
                <UltronLogo
                  size="lg"
                  glowColor={activeAccentHex}
                  onClick={triggerStageRipple}
                />
                <h1
                  className="font-display text-[28px] sm:text-[36px] font-bold tracking-[0.12em] leading-none whitespace-nowrap"
                  style={{ color: 'var(--text-primary)' }}
                >
                  ULTRON{' '}
                  <span style={{ color: activeAccentHex }}>AI</span>
                </h1>
              </div>
            </div>
          </motion.div>

          {/* BEAT 2: COLLAPSIBLE GLASSMORPHIC CONTROL PANEL (Above Cyber-Glass Composer Dock) */}
          <motion.div variants={beatVariants} className="w-full flex flex-col items-center">
            <LayoutGroup id="front-control-panel">
              <div
                className="w-full rounded-2xl border ultron-pill-glass transition-colors"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                {/* Primary Interactive Row: 5 Live Theme Orbs + 5 Mode Pills + Collapse Toggle */}
                <div className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-2 px-2.5 py-2">
                  {/* 5 Live Theme Orbs with Shared layoutId="activeThemeRing" */}
                  <div
                    role="radiogroup"
                    aria-label="Theme"
                    className="order-1 flex items-center gap-1 px-1.5 py-1 rounded-full border shrink-0"
                    style={{
                      backgroundColor: 'var(--bg-input)',
                      borderColor: 'var(--border-subtle)',
                    }}
                  >
                    {THEMES.map((theme) => {
                      const selected = theme.id === themeId;
                      return (
                        <motion.button
                          key={theme.id}
                          type="button"
                          role="radio"
                          aria-checked={selected}
                          aria-label={theme.name}
                          title={theme.name}
                          onClick={(e) => {
                            const rect = e.currentTarget.getBoundingClientRect();
                            onSelectTheme(theme.id, {
                              x: rect.left + rect.width / 2,
                              y: rect.top + rect.height / 2,
                            });
                          }}
                          whileHover={prefersReducedMotion ? undefined : { scale: 1.12 }}
                          whileTap={prefersReducedMotion ? undefined : { scale: 0.92 }}
                          transition={{ duration: 0.14 }}
                          className="relative w-7 h-7 rounded-full flex items-center justify-center cursor-pointer touch-manipulation focus:outline-none"
                        >
                          {selected && (
                            <motion.span
                              layoutId="activeThemeRing"
                              transition={
                                prefersReducedMotion ? { duration: 0.1 } : CAPSULE_SPRING
                              }
                              className="absolute inset-0 rounded-full border-2"
                              style={{ borderColor: theme.defaultGlow }}
                            />
                          )}
                          <span
                            className="w-4 h-4 rounded-full border"
                            style={{
                              borderColor: 'var(--border-strong)',
                              background: `radial-gradient(circle at 30% 30%, ${theme.swatches[2]}, ${theme.swatches[1]} 58%, ${theme.swatches[0]})`,
                            }}
                          />
                        </motion.button>
                      );
                    })}
                  </div>

                  {/* Mode Pill Switcher (Normal, Fast, Debate, Image, Video) with layoutId="activeModePill" */}
                  <div
                    role="tablist"
                    aria-label="Mode"
                    className="order-3 sm:order-2 w-full sm:w-auto flex items-center justify-between sm:justify-center gap-0.5 p-1 rounded-full border overflow-x-auto no-scrollbar min-w-0"
                    style={{
                      backgroundColor: 'var(--bg-input)',
                      borderColor: 'var(--border-subtle)',
                    }}
                  >
                    {MODE_OPTIONS.map((opt) => {
                      const isActive = activeVisualMode === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          role="tab"
                          aria-selected={isActive}
                          onClick={() => onSelectMode(opt.id)}
                          className="relative flex-1 sm:flex-initial min-h-[30px] px-2.5 sm:px-3 py-1 rounded-full text-xs font-medium inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer touch-manipulation transition-colors"
                          style={{
                            color: isActive ? 'var(--text-primary)' : 'var(--text-muted)',
                          }}
                        >
                          {isActive && (
                            <motion.span
                              layoutId="activeModePill"
                              transition={
                                prefersReducedMotion ? { duration: 0.1 } : CAPSULE_SPRING
                              }
                              className="absolute inset-0 rounded-full border"
                              style={{
                                backgroundColor: 'var(--bg-elevated)',
                                borderColor:
                                  opt.id === 'normal'
                                    ? 'var(--accent-border)'
                                    : `${opt.tint}66`,
                              }}
                            />
                          )}
                          <span
                            className="relative z-10 inline-flex"
                            style={{ color: isActive ? opt.tint : undefined }}
                            aria-hidden="true"
                          >
                            {opt.icon}
                          </span>
                          <span className="relative z-10">{opt.label}</span>
                        </button>
                      );
                    })}
                  </div>

                  {/* Collapsible Toggle for Behaviour Switches */}
                  <motion.button
                    type="button"
                    onClick={() => setSwitchesExpanded((prev) => !prev)}
                    aria-expanded={switchesExpanded}
                    aria-controls="ultron-front-switches"
                    aria-label={switchesExpanded ? 'Collapse behaviour switches' : 'Expand behaviour switches'}
                    whileTap={prefersReducedMotion ? undefined : { scale: 0.94 }}
                    transition={{ duration: 0.14 }}
                    className="order-2 sm:order-3 w-8 h-8 rounded-full border flex items-center justify-center shrink-0 cursor-pointer touch-manipulation transition-colors hover:border-[var(--border-strong)]"
                    style={{
                      backgroundColor: switchesExpanded ? 'var(--accent-soft)' : 'var(--bg-input)',
                      borderColor: switchesExpanded ? 'var(--accent-border)' : 'var(--border-subtle)',
                      color: switchesExpanded ? activeAccentHex : 'var(--text-muted)',
                    }}
                  >
                    <motion.span
                      animate={{ rotate: switchesExpanded ? 180 : 0 }}
                      transition={prefersReducedMotion ? { duration: 0.08 } : { duration: 0.18 }}
                      className="inline-flex"
                      aria-hidden="true"
                    >
                      <ChevronDown className="w-3.5 h-3.5" />
                    </motion.span>
                  </motion.button>
                </div>

                {/* Collapsible Compact Behaviour Switches Row (Auto-Fix, Voice, Cards) */}
                <AnimatePresence initial={false}>
                  {switchesExpanded && (
                    <motion.div
                      id="ultron-front-switches"
                      key="behaviour-switches-row"
                      initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: -4 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: -4 }}
                      transition={
                        prefersReducedMotion
                          ? { duration: 0.1 }
                          : { duration: 0.18, ease: EASE_OUT_EXPO }
                      }
                      className="flex flex-wrap items-center justify-center gap-2 px-2.5 py-2 border-t"
                      style={{
                        borderColor: 'var(--border-subtle)',
                        willChange: 'transform, opacity',
                      }}
                    >
                      <CompactSwitch
                        label="Auto-Fix"
                        icon={<Wand2 className="w-3.5 h-3.5" />}
                        checked={autoFixOnSend}
                        accentColor={activeAccentHex}
                        reducedMotion={prefersReducedMotion}
                        onToggle={onToggleAutoFix}
                      />
                      <CompactSwitch
                        label="Voice"
                        icon={<Volume2 className="w-3.5 h-3.5" />}
                        checked={voiceEnabled}
                        accentColor={activeAccentHex}
                        reducedMotion={prefersReducedMotion}
                        onToggle={onToggleVoice}
                      />
                      <CompactSwitch
                        label="Cards"
                        icon={<LayoutGrid className="w-3.5 h-3.5" />}
                        checked={cardsEnabled}
                        accentColor={activeAccentHex}
                        reducedMotion={prefersReducedMotion}
                        onToggle={onToggleCards}
                      />
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>
            </LayoutGroup>
          </motion.div>

          {/* BEAT 3: CYBER-GLASS COMPOSER DOCK (Immediate Typing Ready) */}
          {composerSlot && (
            <motion.div variants={beatVariants} className="w-full">
              {composerSlot}
            </motion.div>
          )}

          {/* BEAT 4: 3 ULTRA-COMPACT STARTER CHIPS (Max 2–3 Words Each) */}
          <motion.div
            variants={beatVariants}
            className="w-full flex flex-wrap items-center justify-center gap-2"
          >
            <AnimatePresence mode="popLayout" initial={false}>
              {starterChips.map((chip) => (
                <motion.button
                  key={`${activeVisualMode}-${chip.id}`}
                  type="button"
                  onClick={() => onQuickAction(chip.action)}
                  initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: 6, scale: 0.97 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: -4, scale: 0.97 }}
                  whileHover={prefersReducedMotion ? undefined : { y: -1.5, scale: 1.02 }}
                  whileTap={prefersReducedMotion ? undefined : { scale: 0.96 }}
                  transition={{ duration: 0.18, ease: EASE_OUT_EXPO }}
                  className="inline-flex items-center gap-2 min-h-[36px] px-3.5 py-1.5 rounded-full border text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer touch-manipulation ultron-surface-tile transition-colors hover:border-[var(--accent-border)]"
                  style={{
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                    willChange: 'transform, opacity',
                  }}
                >
                  <span style={{ color: activeAccentHex }} aria-hidden="true">
                    {chip.icon}
                  </span>
                  <span>{chip.label}</span>
                </motion.button>
              ))}
            </AnimatePresence>
          </motion.div>
        </div>
      </motion.div>
    );
  },
);

InteractiveFrontPage.displayName = 'InteractiveFrontPage';
