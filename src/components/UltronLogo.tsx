import React, { useCallback, useId, useRef, useState } from 'react';
import {
  AnimatePresence,
  motion,
  useMotionValue,
  useReducedMotion,
  useSpring,
  useTransform,
} from 'motion/react';
import { EASE_OUT_EXPO } from '../lib/motionPresets';

export interface UltronLogoProps {
  size?: 'sm' | 'lg' | 'hero';
  glowColor?: string;
  interactive?: boolean;
  onClick?: () => void;
  className?: string;
  /** Optional intro delay in seconds for cinematic homepage choreography */
  introDelay?: number;
}

const HOVER_SPRING = {
  type: 'spring' as const,
  stiffness: 280,
  damping: 22,
  mass: 0.75,
};

const TILT_SPRING = {
  stiffness: 185,
  damping: 22,
  mass: 0.7,
};

const CORE_PULSE_SPRING = {
  type: 'spring' as const,
  stiffness: 360,
  damping: 22,
  mass: 0.65,
};

const NORM_RANGE: [number, number] = [-1, 1];
const TILT_X_OUT: [number, number] = [13, -13];
const TILT_Y_OUT: [number, number] = [-15, 15];
const SHEEN_X_OUT: [number, number] = [-38, 38];
const SHEEN_Y_OUT: [number, number] = [-26, 26];

interface AmbientParticle {
  id: number;
  cx: number;
  cy: number;
  r: number;
  dx: string;
  dy: string;
  dur: string;
  delay: string;
  warm: boolean;
}

const HERO_PARTICLES: AmbientParticle[] = [
  { id: 0, cx: 28, cy: 76, r: 2.1, dx: '5px', dy: '-10px', dur: '5.8s', delay: '0s', warm: true },
  { id: 1, cx: 212, cy: 68, r: 1.9, dx: '-6px', dy: '-9px', dur: '6.4s', delay: '0.6s', warm: true },
  { id: 2, cx: 46, cy: 174, r: 1.7, dx: '6px', dy: '-8px', dur: '7.1s', delay: '1.1s', warm: false },
  { id: 3, cx: 198, cy: 172, r: 2.2, dx: '-5px', dy: '-11px', dur: '5.9s', delay: '0.3s', warm: true },
  { id: 4, cx: 120, cy: 26, r: 1.8, dx: '4px', dy: '-7px', dur: '6.6s', delay: '0.9s', warm: true },
  { id: 5, cx: 122, cy: 214, r: 1.6, dx: '-4px', dy: '-8px', dur: '7.4s', delay: '1.4s', warm: false },
  { id: 6, cx: 18, cy: 126, r: 1.5, dx: '5px', dy: '-6px', dur: '6.8s', delay: '0.5s', warm: false },
  { id: 7, cx: 222, cy: 124, r: 1.8, dx: '-5px', dy: '-9px', dur: '6.2s', delay: '1.2s', warm: true },
];

/**
 * ULTRON A.I. — 3D Animated Metallic Infinity Symbol
 * Sculpted infinity ribbon combining metallic burnt orange and anodized dark obsidian,
 * glossy 3D specular reflections, orbiting halo rings, ambient particles,
 * cursor-responsive 3D perspective tilt, and click activation energy wave.
 */
export const UltronLogo: React.FC<UltronLogoProps> = React.memo(
  ({ size = 'lg', glowColor, interactive = true, onClick, className = '', introDelay = 0 }) => {
    const uid = useId().replace(/:/g, '');
    const prefersReducedMotion = Boolean(useReducedMotion());
    const containerRef = useRef<HTMLDivElement | null>(null);
    const [hovered, setHovered] = useState(false);
    const [pulseSeq, setPulseSeq] = useState(0);

    // Module-scoped spring/range constants prevent React 19 / motion update loops
    const pointerX = useMotionValue(0);
    const pointerY = useMotionValue(0);
    const smoothPointerX = useSpring(pointerX, TILT_SPRING);
    const smoothPointerY = useSpring(pointerY, TILT_SPRING);
    const rotateX = useTransform(smoothPointerY, NORM_RANGE, TILT_X_OUT);
    const rotateY = useTransform(smoothPointerX, NORM_RANGE, TILT_Y_OUT);
    const sheenX = useTransform(smoothPointerX, NORM_RANGE, SHEEN_X_OUT);
    const sheenY = useTransform(smoothPointerY, NORM_RANGE, SHEEN_Y_OUT);

    const accent = glowColor || 'var(--accent-primary, #E05A2B)';

    const handlePointerMove = useCallback(
      (e: React.PointerEvent<HTMLDivElement>) => {
        if (!interactive || prefersReducedMotion || size === 'sm') return;
        const rect = containerRef.current?.getBoundingClientRect();
        if (!rect || rect.width === 0 || rect.height === 0) return;
        const nx = ((e.clientX - rect.left) / rect.width) * 2 - 1;
        const ny = ((e.clientY - rect.top) / rect.height) * 2 - 1;
        pointerX.set(Math.max(-1, Math.min(1, nx)));
        pointerY.set(Math.max(-1, Math.min(1, ny)));
      },
      [interactive, prefersReducedMotion, size, pointerX, pointerY],
    );

    const handlePointerLeave = useCallback(() => {
      setHovered(false);
      pointerX.set(0);
      pointerY.set(0);
    }, [pointerX, pointerY]);

    const handleInteractClick = useCallback(
      (e: React.MouseEvent<HTMLDivElement>) => {
        if (onClick) {
          e.stopPropagation();
        }
        if (interactive && !prefersReducedMotion) {
          setPulseSeq((prev) => prev + 1);
        }
        onClick?.();
      },
      [interactive, prefersReducedMotion, onClick],
    );

    // Compact 28px/32px Sidebar & Navbar Infinity Mark
    if (size === 'sm') {
      const smOrangeId = `ultron-sm-orange-${uid}`;
      const smDarkId = `ultron-sm-dark-${uid}`;
      const smGlowId = `ultron-sm-glow-${uid}`;

      return (
        <motion.div
          onHoverStart={interactive ? () => setHovered(true) : undefined}
          onHoverEnd={interactive ? () => setHovered(false) : undefined}
          onClick={onClick ? handleInteractClick : undefined}
          whileHover={interactive && !prefersReducedMotion ? { scale: 1.08 } : undefined}
          whileTap={interactive && !prefersReducedMotion ? { scale: 0.92 } : undefined}
          transition={HOVER_SPRING}
          className={`relative w-7 h-7 flex items-center justify-center shrink-0 select-none ${
            onClick ? 'cursor-pointer' : ''
          } ${className}`}
          style={{ willChange: 'transform' }}
        >
          <svg viewBox="0 0 64 64" className="w-full h-full overflow-visible" fill="none" aria-hidden="true">
            <defs>
              <linearGradient id={smOrangeId} x1="8" y1="18" x2="56" y2="46" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="#FF9A5C" />
                <stop offset="48%" stopColor="#E05A2B" />
                <stop offset="100%" stopColor="#B43B15" />
              </linearGradient>
              <linearGradient id={smDarkId} x1="10" y1="46" x2="54" y2="18" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="#463E39" />
                <stop offset="50%" stopColor="#1E1B1A" />
                <stop offset="100%" stopColor="#3B3430" />
              </linearGradient>
              <radialGradient id={smGlowId} cx="50%" cy="50%" r="50%">
                <stop offset="0%" stopColor="#FF8A4C" stopOpacity="0.55" />
                <stop offset="100%" stopColor="#E05A2B" stopOpacity="0" />
              </radialGradient>
            </defs>

            <AnimatePresence>
              {pulseSeq > 0 && !prefersReducedMotion && (
                <motion.circle
                  key={`sm-wave-${pulseSeq}`}
                  cx="32"
                  cy="32"
                  r="22"
                  stroke={accent}
                  strokeWidth="1.5"
                  fill="none"
                  style={{ transformOrigin: '32px 32px' }}
                  initial={{ scale: 0.85, opacity: 0.85 }}
                  animate={{ scale: 1.45, opacity: 0 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.48, ease: EASE_OUT_EXPO }}
                />
              )}
            </AnimatePresence>

            {/* Subtle Orbital Framing Ring */}
            <circle
              cx="32"
              cy="32"
              r="27"
              fill="var(--bg-surface-solid)"
              stroke="var(--border-strong)"
              strokeWidth="1.2"
            />
            <circle cx="32" cy="32" r="17" fill={`url(#${smGlowId})`} opacity={hovered ? 0.9 : 0.45} />

            {/* Under-weave Anodized Dark Strand */}
            <path
              d="M 19.5 41 C 12.2 41 11.2 23 19.5 23 C 25.4 23 28.8 27.6 32 32 C 35.2 36.4 38.6 41 44.5 41 C 52.8 41 51.8 23 44.5 23"
              stroke={`url(#${smDarkId})`}
              strokeWidth="6.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            {/* Dark Strand Subtle Rim */}
            <path
              d="M 19.5 41 C 12.2 41 11.2 23 19.5 23 C 25.4 23 28.8 27.6 32 32"
              stroke="#FFFFFF"
              strokeOpacity="0.22"
              strokeWidth="1.1"
              strokeLinecap="round"
            />

            {/* Over-weave Metallic Orange Strand */}
            <path
              d="M 44.5 23 C 38.6 23 35.2 27.6 32 32 C 28.8 36.4 25.4 41 19.5 41"
              stroke="rgba(16, 13, 11, 0.42)"
              strokeWidth="8.2"
              strokeLinecap="round"
            />
            <path
              d="M 19.5 23 C 11.2 23 12.2 41 19.5 41 C 25.4 41 28.8 36.4 32 32 C 35.2 27.6 38.6 23 44.5 23 C 51.8 23 52.8 41 44.5 41"
              stroke={`url(#${smOrangeId})`}
              strokeWidth="6.2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />

            {/* Glossy 3D Specular Crest */}
            <path
              d="M 20.5 39.2 C 25.5 38.8 28.8 34.8 32 30.8 C 35.2 26.8 38.5 23.8 43.8 24.1"
              stroke="#FFE4CF"
              strokeOpacity="0.82"
              strokeWidth="1.5"
              strokeLinecap="round"
            />

            {/* Central Singularity Core Spark */}
            <circle cx="32" cy="32" r={hovered ? 2.4 : 1.9} fill="#FFF5EC" />
          </svg>
        </motion.div>
      );
    }

    const isHero = size === 'hero';
    const orangeBodyId = `ultron-3d-orange-${uid}`;
    const orangeRimId = `ultron-3d-orange-rim-${uid}`;
    const obsidianBodyId = `ultron-3d-obsidian-${uid}`;
    const obsidianHighlightId = `ultron-3d-obsidian-hi-${uid}`;
    const haloGlowId = `ultron-3d-halo-${uid}`;
    const coreFlareId = `ultron-3d-core-${uid}`;
    const ringGradAId = `ultron-3d-ring-a-${uid}`;
    const ringGradBId = `ultron-3d-ring-b-${uid}`;
    const dropShadowId = `ultron-3d-shadow-${uid}`;
    const sheenMaskId = `ultron-3d-sheen-grad-${uid}`;

    return (
      <motion.div
        ref={containerRef}
        onPointerMove={handlePointerMove}
        onPointerEnter={interactive ? () => setHovered(true) : undefined}
        onPointerLeave={handlePointerLeave}
        onClick={handleInteractClick}
        initial={prefersReducedMotion ? false : { opacity: 0, scale: 0.78 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={
          prefersReducedMotion
            ? { duration: 0.01 }
            : { duration: 0.68, delay: introDelay, ease: EASE_OUT_EXPO }
        }
        className={`relative flex items-center justify-center shrink-0 select-none ${
          isHero
            ? 'w-[172px] h-[172px] sm:w-[214px] sm:h-[214px]'
            : 'w-[84px] h-[84px] sm:w-[96px] sm:h-[96px]'
        } ${interactive ? 'cursor-pointer' : ''} ${className}`}
        style={{ perspective: 920 }}
      >
        {/* Soft Breathing Orange Aura Behind Logo */}
        <div
          aria-hidden="true"
          className={`pointer-events-none absolute inset-[-18%] rounded-full ${
            prefersReducedMotion ? '' : 'ultron-halo-breathe'
          }`}
          style={{
            background:
              'radial-gradient(circle at 50% 50%, rgba(240, 106, 56, 0.34) 0%, rgba(224, 90, 43, 0.12) 44%, transparent 72%)',
            filter: isHero ? 'blur(26px)' : 'blur(14px)',
          }}
        />

        {/* Continuous Gentle Floating Levitation Wrapper */}
        <div className={`relative w-full h-full ${prefersReducedMotion ? '' : 'ultron-hero-float'}`}>
          {/* 3D Cursor-Responsive Perspective Plane */}
          <motion.div
            whileHover={interactive && !prefersReducedMotion ? { scale: 1.045 } : undefined}
            whileTap={interactive && !prefersReducedMotion ? { scale: 0.94 } : undefined}
            transition={HOVER_SPRING}
            style={{
              rotateX: interactive && !prefersReducedMotion ? rotateX : 0,
              rotateY: interactive && !prefersReducedMotion ? rotateY : 0,
              transformStyle: 'preserve-3d',
              willChange: 'transform',
            }}
            className="relative w-full h-full flex items-center justify-center"
          >
            <svg
              viewBox="0 0 240 240"
              className="w-full h-full overflow-visible"
              fill="none"
              aria-hidden="true"
            >
              <defs>
                {/* Sculpted 3D Metallic Burnt-Orange Gradient */}
                <linearGradient id={orangeBodyId} x1="36" y1="74" x2="206" y2="168" gradientUnits="userSpaceOnUse">
                  <stop offset="0%" stopColor="#FFB882" />
                  <stop offset="22%" stopColor="#F57A3D" />
                  <stop offset="52%" stopColor="#E05A2B" />
                  <stop offset="82%" stopColor="#C14217" />
                  <stop offset="100%" stopColor="#F07C43" />
                </linearGradient>

                {/* Crisp Specular Gloss Highlight Along Orange Crest */}
                <linearGradient id={orangeRimId} x1="48" y1="154" x2="196" y2="82" gradientUnits="userSpaceOnUse">
                  <stop offset="0%" stopColor="#FFD2B0" stopOpacity="0.45" />
                  <stop offset="35%" stopColor="#FFF5EC" stopOpacity="0.96" />
                  <stop offset="68%" stopColor="#FFB078" stopOpacity="0.82" />
                  <stop offset="100%" stopColor="#FFF0E3" stopOpacity="0.4" />
                </linearGradient>

                {/* Anodized Dark Titanium / Obsidian Under-Ribbon */}
                <linearGradient id={obsidianBodyId} x1="34" y1="164" x2="204" y2="76" gradientUnits="userSpaceOnUse">
                  <stop offset="0%" stopColor="#3B3532" />
                  <stop offset="26%" stopColor="#1B1918" />
                  <stop offset="52%" stopColor="#0E0D0C" />
                  <stop offset="78%" stopColor="#2B2725" />
                  <stop offset="100%" stopColor="#48413D" />
                </linearGradient>

                {/* Cool Metallic Edge Sheen on Dark Obsidian */}
                <linearGradient id={obsidianHighlightId} x1="44" y1="84" x2="196" y2="156" gradientUnits="userSpaceOnUse">
                  <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.42" />
                  <stop offset="45%" stopColor="#D6CFC7" stopOpacity="0.14" />
                  <stop offset="100%" stopColor="#FF9D66" stopOpacity="0.48" />
                </linearGradient>

                {/* Radial Interior Halo */}
                <radialGradient id={haloGlowId} cx="50%" cy="50%" r="50%">
                  <stop offset="0%" stopColor="#FF8E52" stopOpacity="0.42" />
                  <stop offset="52%" stopColor="#E05A2B" stopOpacity="0.14" />
                  <stop offset="100%" stopColor="#E05A2B" stopOpacity="0" />
                </radialGradient>

                {/* Central Singularity Core Flare */}
                <radialGradient id={coreFlareId} cx="50%" cy="50%" r="50%">
                  <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.95" />
                  <stop offset="32%" stopColor="#FFB680" stopOpacity="0.82" />
                  <stop offset="68%" stopColor="#E05A2B" stopOpacity="0.28" />
                  <stop offset="100%" stopColor="#E05A2B" stopOpacity="0" />
                </radialGradient>

                {/* Orbital Ring Gradients */}
                <linearGradient id={ringGradAId} x1="20" y1="50" x2="220" y2="190" gradientUnits="userSpaceOnUse">
                  <stop offset="0%" stopColor="#F58549" stopOpacity="0.88" />
                  <stop offset="45%" stopColor="#E05A2B" stopOpacity="0.16" />
                  <stop offset="78%" stopColor="#7C7268" stopOpacity="0.24" />
                  <stop offset="100%" stopColor="#FFB47E" stopOpacity="0.72" />
                </linearGradient>
                <linearGradient id={ringGradBId} x1="210" y1="45" x2="30" y2="195" gradientUnits="userSpaceOnUse">
                  <stop offset="0%" stopColor="#FFAA70" stopOpacity="0.62" />
                  <stop offset="50%" stopColor="#8A7F74" stopOpacity="0.12" />
                  <stop offset="100%" stopColor="#E05A2B" stopOpacity="0.54" />
                </linearGradient>

                {/* Dynamic Pointer Specular Light Highlight */}
                <radialGradient id={sheenMaskId} cx="50%" cy="50%" r="50%">
                  <stop offset="0%" stopColor="#FFF4EA" stopOpacity="0.46" />
                  <stop offset="45%" stopColor="#FF9B60" stopOpacity="0.14" />
                  <stop offset="100%" stopColor="#FF9B60" stopOpacity="0" />
                </radialGradient>

                {/* Grounded Soft Drop Shadow for 3D Levitation Depth */}
                <filter id={dropShadowId} x="-22%" y="-22%" width="144%" height="156%">
                  <feDropShadow dx="0" dy="11" stdDeviation="9" floodColor="#18120E" floodOpacity="0.28" />
                </filter>
              </defs>

              {/* Ambient Orbiting Particles (Hero Mode) */}
              {isHero &&
                HERO_PARTICLES.map((p) => (
                  <g
                    key={p.id}
                    className={prefersReducedMotion ? '' : 'ultron-particle-drift'}
                    style={
                      {
                        '--px': p.dx,
                        '--py': p.dy,
                        '--pdur': p.dur,
                        '--pdelay': p.delay,
                      } as React.CSSProperties
                    }
                  >
                    <circle
                      cx={p.cx}
                      cy={p.cy}
                      r={p.r}
                      fill={p.warm ? '#F28246' : 'var(--text-muted)'}
                      opacity={p.warm ? 0.72 : 0.42}
                    />
                  </g>
                ))}

              {/* Click-Triggered Activation Energy Waves */}
              <AnimatePresence>
                {pulseSeq > 0 && !prefersReducedMotion && (
                  <motion.g key={`activation-burst-${pulseSeq}`} style={{ transformOrigin: '120px 120px' }}>
                    <motion.circle
                      cx="120"
                      cy="120"
                      r="68"
                      stroke="#F06A38"
                      strokeWidth="2.2"
                      fill="none"
                      style={{ transformOrigin: '120px 120px' }}
                      initial={{ scale: 0.72, opacity: 0.92 }}
                      animate={{ scale: 1.58, opacity: 0 }}
                      exit={{ opacity: 0 }}
                      transition={{ duration: 0.65, ease: EASE_OUT_EXPO }}
                    />
                    <motion.circle
                      cx="120"
                      cy="120"
                      r="52"
                      stroke="#FFB680"
                      strokeWidth="1.2"
                      fill="none"
                      style={{ transformOrigin: '120px 120px' }}
                      initial={{ scale: 0.62, opacity: 0.8 }}
                      animate={{ scale: 1.38, opacity: 0 }}
                      exit={{ opacity: 0 }}
                      transition={{ duration: 0.54, delay: 0.06, ease: EASE_OUT_EXPO }}
                    />
                  </motion.g>
                )}
              </AnimatePresence>

              {/* Back Tilted Orbital Ring — Slowly Gliding */}
              <g transform="translate(120 120) rotate(-25) scale(1 0.43) translate(-120 -120)">
                <g
                  className={prefersReducedMotion ? '' : 'ultron-ring-orbit-a'}
                  style={{ transformOrigin: '120px 120px' }}
                >
                  <circle
                    cx="120"
                    cy="120"
                    r="102"
                    stroke={`url(#${ringGradAId})`}
                    strokeWidth={isHero ? '1.6' : '2.2'}
                    strokeDasharray="170 28 70 36"
                    strokeLinecap="round"
                  />
                  {/* Orbiting Luminous Node */}
                  <circle cx="222" cy="120" r={isHero ? '4.2' : '5'} fill="#FF985C" />
                  <circle cx="222" cy="120" r={isHero ? '2' : '2.4'} fill="#FFFFFF" />
                </g>
              </g>

              {/* Soft Central Radial Warm Glow */}
              <circle cx="120" cy="120" r="64" fill={`url(#${haloGlowId})`} opacity={hovered ? 1 : 0.78} />

              {/* === SCULPTED 3D INFINITY SYMBOL === */}
              <g filter={`url(#${dropShadowId})`}>
                {/* Layer 1: Anodized Dark Obsidian Under-Weave Ribbon (Top-Left -> Center -> Bottom-Right & Loops) */}
                <motion.path
                  d="M 70 156 C 36 156 32 84 70 84 C 95 84 108 104 120 120 C 132 136 145 156 170 156 C 208 156 204 84 170 84"
                  stroke={`url(#${obsidianBodyId})`}
                  strokeWidth="25"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  initial={prefersReducedMotion ? false : { pathLength: 0, opacity: 0 }}
                  animate={{ pathLength: 1, opacity: 1 }}
                  transition={
                    prefersReducedMotion
                      ? { duration: 0.01 }
                      : { duration: 0.72, delay: introDelay + 0.05, ease: EASE_OUT_EXPO }
                  }
                />

                {/* Layer 2: Inner Bevel Highlight on Obsidian Ribbon */}
                <motion.path
                  d="M 68 89 C 91 89 104 106 116 121 C 131 139 145 151 170 151 C 192 151 198 134 198 118"
                  stroke={`url(#${obsidianHighlightId})`}
                  strokeWidth="2.8"
                  strokeLinecap="round"
                  initial={prefersReducedMotion ? false : { pathLength: 0, opacity: 0 }}
                  animate={{ pathLength: 1, opacity: 0.9 }}
                  transition={
                    prefersReducedMotion
                      ? { duration: 0.01 }
                      : { duration: 0.65, delay: introDelay + 0.14, ease: EASE_OUT_EXPO }
                  }
                />

                {/* Layer 3: Sculpted Crossing Contact Shadow (Gives True 3D Over-Under Overlap) */}
                <path
                  d="M 101 139 C 110 130 115 125 120 120 C 125 115 130 110 139 101"
                  stroke="#0C0A09"
                  strokeOpacity="0.54"
                  strokeWidth="31"
                  strokeLinecap="round"
                />

                {/* Layer 4: Primary Glossy Metallic Orange Over-Weave Ribbon */}
                <motion.path
                  d="M 70 84 C 32 84 36 156 70 156 C 95 156 108 136 120 120 C 132 104 145 84 170 84 C 204 84 208 156 170 156"
                  stroke={`url(#${orangeBodyId})`}
                  strokeWidth="24"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  initial={prefersReducedMotion ? false : { pathLength: 0, opacity: 0 }}
                  animate={{ pathLength: 1, opacity: 1 }}
                  transition={
                    prefersReducedMotion
                      ? { duration: 0.01 }
                      : { duration: 0.78, delay: introDelay + 0.1, ease: EASE_OUT_EXPO }
                  }
                />

                {/* Layer 5: Dark Obsidian Outer Left-Loop Cap Accent for High-Contrast Metallic Interlock */}
                <path
                  d="M 43 116 C 43 97 54 84 70 84 C 81 84 91 89 99 96"
                  stroke={`url(#${obsidianBodyId})`}
                  strokeWidth="24.5"
                  strokeLinecap="round"
                />
                <path
                  d="M 48 114 C 49 99 58 89 70 89 C 79 89 87 93 94 99"
                  stroke="#FFFFFF"
                  strokeOpacity="0.28"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                />

                {/* Layer 6: Glossy 3D Specular Light Ridge Along Metallic Orange Ribbon */}
                <motion.path
                  d="M 65 149 C 89 150 103 133 118 115 C 132 97 147 80 171 81 C 187 82 197 94 199 111"
                  stroke={`url(#${orangeRimId})`}
                  strokeWidth="4.2"
                  strokeLinecap="round"
                  initial={prefersReducedMotion ? false : { pathLength: 0, opacity: 0 }}
                  animate={{ pathLength: 1, opacity: hovered ? 1 : 0.88 }}
                  transition={
                    prefersReducedMotion
                      ? { duration: 0.01 }
                      : { duration: 0.72, delay: introDelay + 0.18, ease: EASE_OUT_EXPO }
                  }
                />

                {/* Layer 7: Secondary Fine Hairline Specular Edge on Lower-Right Sweep */}
                <path
                  d="M 196 132 C 191 145 181 151 169 151"
                  stroke="#FFD9BE"
                  strokeOpacity="0.62"
                  strokeWidth="2"
                  strokeLinecap="round"
                />

                {/* Dynamic Cursor-Tracked Specular Reflection */}
                {interactive && !prefersReducedMotion && (
                  <motion.circle
                    cx="120"
                    cy="120"
                    r="48"
                    fill={`url(#${sheenMaskId})`}
                    style={{
                      x: sheenX,
                      y: sheenY,
                      mixBlendMode: 'screen',
                      opacity: hovered ? 0.92 : 0.35,
                    }}
                  />
                )}
              </g>

              {/* Central Luminous Singularity Intersection Core */}
              <motion.g
                style={{ transformOrigin: '120px 120px', willChange: 'transform, opacity' }}
                initial={prefersReducedMotion ? false : { scale: 0.4, opacity: 0 }}
                animate={{
                  scale: hovered ? 1.2 : 1,
                  opacity: 1,
                }}
                transition={prefersReducedMotion ? { duration: 0.01 } : CORE_PULSE_SPRING}
              >
                <circle cx="120" cy="120" r="22" fill={`url(#${coreFlareId})`} />
                <motion.path
                  key={`core-flare-${pulseSeq}`}
                  d="M 120 111 L 125.5 120 L 120 129 L 114.5 120 Z"
                  fill="#FFF6EE"
                  style={{ transformOrigin: '120px 120px' }}
                  initial={pulseSeq > 0 && !prefersReducedMotion ? { scale: 1.55 } : false}
                  animate={{ scale: 1 }}
                  transition={CORE_PULSE_SPRING}
                />
              </motion.g>

              {/* Front Tilted Counter-Orbiting Precision Ring */}
              <g transform="translate(120 120) rotate(22) scale(1 0.36) translate(-120 -120)">
                <g
                  className={prefersReducedMotion ? '' : 'ultron-ring-orbit-b'}
                  style={{ transformOrigin: '120px 120px' }}
                >
                  <circle
                    cx="120"
                    cy="120"
                    r="94"
                    stroke={`url(#${ringGradBId})`}
                    strokeWidth={isHero ? '1.25' : '1.8'}
                    strokeDasharray="115 48 64 52"
                    strokeLinecap="round"
                  />
                  {/* Secondary Counter-Orbiting Ember Dot */}
                  <circle cx="26" cy="120" r={isHero ? '3.4' : '4.2'} fill="#FFB27A" />
                  <circle cx="26" cy="120" r={isHero ? '1.6' : '2'} fill="#FFFFFF" />
                </g>
              </g>
            </svg>
          </motion.div>
        </div>
      </motion.div>
    );
  },
);

UltronLogo.displayName = 'UltronLogo';
