import React from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { UltronLogo } from './UltronLogo';
import { EASE_OUT_EXPO } from '../lib/motionPresets';

interface StudioEmptyStageProps {
  coreGlowColor?: string;
  authError?: string;
  /** Floating minimal chat input rendered directly beneath the welcome line */
  composerSlot?: React.ReactNode;
}

interface StageMote {
  id: number;
  left: string;
  top: string;
  size: number;
  dx: string;
  dy: string;
  dur: string;
  delay: string;
  accent?: boolean;
}

const STAGE_MOTES: StageMote[] = [
  { id: 0, left: '18%', top: '24%', size: 4, dx: '8px', dy: '-14px', dur: '7.4s', delay: '0s', accent: true },
  { id: 1, left: '81%', top: '22%', size: 3.5, dx: '-9px', dy: '-12px', dur: '8.2s', delay: '0.7s', accent: true },
  { id: 2, left: '26%', top: '62%', size: 3, dx: '7px', dy: '-10px', dur: '8.8s', delay: '1.3s' },
  { id: 3, left: '75%', top: '58%', size: 4, dx: '-8px', dy: '-13px', dur: '7.8s', delay: '0.4s', accent: true },
  { id: 4, left: '12%', top: '44%', size: 2.5, dx: '6px', dy: '-9px', dur: '9.1s', delay: '1.6s' },
  { id: 5, left: '88%', top: '42%', size: 3, dx: '-6px', dy: '-11px', dur: '8.5s', delay: '1.0s' },
  { id: 6, left: '38%', top: '16%', size: 2.5, dx: '5px', dy: '-8px', dur: '7.9s', delay: '0.5s', accent: true },
  { id: 7, left: '63%', top: '18%', size: 3, dx: '-5px', dy: '-9px', dur: '8.4s', delay: '1.2s' },
];

/**
 * ULTRON A.I. — Extremely Minimal New Chat Homepage
 * Centered around ONE iconic 3D animated Infinity emblem, refined title + tagline,
 * calm welcome line, and a floating rounded chat composer gliding cleanly into view.
 */
export const StudioEmptyStage: React.FC<StudioEmptyStageProps> = React.memo(
  ({ coreGlowColor, authError, composerSlot }) => {
    const prefersReducedMotion = Boolean(useReducedMotion());

    return (
      <div className="relative min-h-full w-full flex flex-col items-center justify-center px-4 sm:px-6 py-10 sm:py-14 overflow-hidden">
        {/* Step 1: Soft Warm Ambient Radial Glow Fading In */}
        <motion.div
          aria-hidden="true"
          initial={prefersReducedMotion ? false : { opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={prefersReducedMotion ? { duration: 0.01 } : { duration: 0.65, ease: EASE_OUT_EXPO }}
          className="pointer-events-none absolute inset-0"
          style={{
            background:
              'radial-gradient(ellipse 56% 42% at 50% 38%, var(--ambient-glow-1), transparent 72%), radial-gradient(ellipse 38% 30% at 50% 42%, var(--ambient-glow-2), transparent 68%)',
          }}
        />

        {/* Step 2: Subtle Ambient Particles */}
        <motion.div
          aria-hidden="true"
          initial={prefersReducedMotion ? false : { opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={
            prefersReducedMotion ? { duration: 0.01 } : { duration: 0.7, delay: 0.08, ease: EASE_OUT_EXPO }
          }
          className="pointer-events-none absolute inset-0 max-w-4xl mx-auto"
        >
          {STAGE_MOTES.map((mote) => (
            <span
              key={mote.id}
              className={`absolute rounded-full ${prefersReducedMotion ? '' : 'ultron-particle-drift'}`}
              style={
                {
                  left: mote.left,
                  top: mote.top,
                  width: mote.size,
                  height: mote.size,
                  backgroundColor: mote.accent ? 'var(--accent-primary)' : 'var(--text-muted)',
                  opacity: mote.accent ? 0.36 : 0.22,
                  '--px': mote.dx,
                  '--py': mote.dy,
                  '--pdur': mote.dur,
                  '--pdelay': mote.delay,
                } as React.CSSProperties
              }
            />
          ))}
        </motion.div>

        {/* Auth Error Notice (if any) */}
        {authError && (
          <div
            role="alert"
            className="relative z-10 mb-6 w-full max-w-[640px] px-4 py-2.5 rounded-2xl border text-xs bg-rose-500/10 border-rose-500/30 text-rose-500 dark:text-rose-400 text-center"
          >
            {authError}
          </div>
        )}

        {/* Central Minimalist Hero Stack */}
        <div className="relative z-10 w-full max-w-[680px] mx-auto flex flex-col items-center text-center">
          {/* Steps 3–5: Large 3D Animated Infinity Emblem */}
          <div className="mb-5 sm:mb-6">
            <UltronLogo
              size="hero"
              glowColor={coreGlowColor}
              interactive
              introDelay={0.04}
            />
          </div>

          {/* Step 6: Brand Title Reveal */}
          <motion.h1
            initial={prefersReducedMotion ? false : { opacity: 0, y: 10, letterSpacing: '0.26em' }}
            animate={{ opacity: 1, y: 0, letterSpacing: '0.2em' }}
            transition={
              prefersReducedMotion
                ? { duration: 0.01 }
                : { duration: 0.36, delay: 0.08, ease: EASE_OUT_EXPO }
            }
            className="font-display text-2xl sm:text-[32px] font-semibold uppercase select-none"
            style={{ color: 'var(--text-primary)' }}
          >
            ULTRON A.I.
          </motion.h1>

          {/* Step 7: Subtle Understated Tagline */}
          <motion.p
            initial={prefersReducedMotion ? false : { opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            transition={
              prefersReducedMotion
                ? { duration: 0.01 }
                : { duration: 0.32, delay: 0.13, ease: EASE_OUT_EXPO }
            }
            className="mt-2 text-xs sm:text-[13px] font-medium tracking-[0.06em]"
            style={{ color: 'var(--accent-primary)' }}
          >
            Your intelligence. Amplified.
          </motion.p>

          {/* Step 8: Short Minimal Welcome Line */}
          <motion.p
            initial={prefersReducedMotion ? false : { opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={
              prefersReducedMotion
                ? { duration: 0.01 }
                : { duration: 0.34, delay: 0.18, ease: EASE_OUT_EXPO }
            }
            className="mt-5 sm:mt-6 text-[15px] sm:text-[17px] font-normal leading-relaxed max-w-md"
            style={{ color: 'var(--text-secondary)' }}
          >
            Hello. I&apos;m Ultron. What shall we create today?
          </motion.p>

          {/* Step 9: Floating Rounded Chat Input Gliding Smoothly Into View */}
          {composerSlot && (
            <motion.div
              initial={prefersReducedMotion ? false : { opacity: 0, y: 12, scale: 0.99 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              transition={
                prefersReducedMotion
                  ? { duration: 0.01 }
                  : { duration: 0.36, delay: 0.22, ease: EASE_OUT_EXPO }
              }
              className="mt-7 sm:mt-9 w-full max-w-[660px] text-left"
              style={{ willChange: 'transform, opacity' }}
            >
              {composerSlot}
            </motion.div>
          )}
        </div>
      </div>
    );
  },
);

StudioEmptyStage.displayName = 'StudioEmptyStage';
