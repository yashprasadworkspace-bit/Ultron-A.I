import React, { useCallback, useEffect, useRef } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { UltronLogo } from './UltronLogo';
import { EASE_OUT_EXPO } from '../lib/motionPresets';

interface IntroOverlayProps {
  glowColor: string;
  themeId: string;
  onComplete: () => void;
}

const ORBIT_NODES = [
  { id: 'logic', color: '#10B981', startX: -96, startY: -56, midX: -38, midY: -64 },
  { id: 'challenger', color: '#A855F7', startX: 96, startY: -50, midX: 54, midY: -34 },
  { id: 'verifier', color: '#06B6D4', startX: -88, startY: 66, midX: -48, midY: 44 },
  { id: 'judge', color: '#F59E0B', startX: 90, startY: 60, midX: 40, midY: 58 },
];

export const IntroOverlay: React.FC<IntroOverlayProps> = ({
  glowColor,
  themeId,
  onComplete,
}) => {
  const prefersReducedMotion = useReducedMotion();
  const completedRef = useRef(false);

  const finishIntro = useCallback(() => {
    if (completedRef.current) return;
    completedRef.current = true;
    onComplete();
  }, [onComplete]);

  // Fast session-once intro (1.25s max, or 0.45s under reduced motion)
  useEffect(() => {
    const durationMs = prefersReducedMotion ? 450 : 1250;
    const timer = window.setTimeout(finishIntro, durationMs);
    return () => window.clearTimeout(timer);
  }, [finishIntro, prefersReducedMotion]);

  // Instant dismiss on any key press
  useEffect(() => {
    const onKeyDown = () => {
      finishIntro();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [finishIntro]);

  const isLightTheme = themeId === 'pure-daylight';
  const accent = glowColor || 'var(--core-glow, #F43F5E)';

  return (
    <motion.div
      key="ultron-intro-overlay"
      initial={{ opacity: 1 }}
      animate={{ opacity: 1 }}
      exit={{
        opacity: 0,
        scale: prefersReducedMotion ? 1 : 1.02,
        transition: { duration: prefersReducedMotion ? 0.14 : 0.28, ease: EASE_OUT_EXPO },
      }}
      onClick={finishIntro}
      role="dialog"
      aria-modal="true"
      aria-label="Ultron AI startup animation"
      className="fixed inset-0 z-[80] flex flex-col items-center justify-center select-none cursor-pointer overflow-hidden"
      style={{
        backgroundColor: 'var(--bg-canvas)',
        color: 'var(--text-primary)',
      }}
    >
      {/* Theme-matched ambient radial core field */}
      <motion.div
        aria-hidden="true"
        initial={{ opacity: 0, scale: 0.7 }}
        animate={
          prefersReducedMotion
            ? { opacity: isLightTheme ? 0.16 : 0.22, scale: 1 }
            : {
                opacity: [0, isLightTheme ? 0.22 : 0.36, isLightTheme ? 0.14 : 0.22],
                scale: [0.7, 1.18, 1.02],
              }
        }
        transition={{ duration: 1.15, ease: EASE_OUT_EXPO }}
        className="absolute w-[420px] h-[420px] rounded-full blur-3xl pointer-events-none"
        style={{
          background: `radial-gradient(circle, ${accent} 0%, transparent 68%)`,
          willChange: 'transform, opacity',
        }}
      />

      {/* Minimal Skip trigger */}
      <motion.button
        type="button"
        initial={{ opacity: 0 }}
        animate={{ opacity: 0.85 }}
        transition={{ duration: 0.18, delay: 0.08 }}
        onClick={(e) => {
          e.stopPropagation();
          finishIntro();
        }}
        className="fixed top-5 right-5 z-20 px-3 py-1.5 rounded-lg border text-[11px] font-mono tracking-wide transition-opacity hover:opacity-100 cursor-pointer"
        style={{
          backgroundColor: 'var(--bg-elevated)',
          borderColor: 'var(--border-subtle)',
          color: 'var(--text-muted)',
        }}
      >
        Skip
      </motion.button>

      {/* Center Neural Core Assembly */}
      <div className="relative flex flex-col items-center justify-center gap-5 px-6">
        <div className="relative w-32 h-32 flex items-center justify-center">
          {/* Dual Convergence Energy Rings */}
          {!prefersReducedMotion && (
            <>
              <motion.div
                aria-hidden="true"
                initial={{ opacity: 0, scale: 0.45 }}
                animate={{ opacity: [0, 0.58, 0], scale: [0.45, 1.55, 1.88] }}
                transition={{ duration: 0.86, delay: 0.26, ease: EASE_OUT_EXPO }}
                className="absolute inset-3 rounded-full border pointer-events-none"
                style={{ borderColor: accent, willChange: 'transform, opacity' }}
              />
              <motion.div
                aria-hidden="true"
                initial={{ opacity: 0, scale: 0.6 }}
                animate={{ opacity: [0, 0.35, 0], scale: [0.6, 1.25, 1.5] }}
                transition={{ duration: 0.72, delay: 0.4, ease: EASE_OUT_EXPO }}
                className="absolute inset-4 rounded-full border border-dashed pointer-events-none"
                style={{ borderColor: accent, willChange: 'transform, opacity' }}
              />
            </>
          )}

          {/* 4 Orbiting Model Nodes converging into the Central Core */}
          {!prefersReducedMotion &&
            ORBIT_NODES.map((node, idx) => (
              <motion.span
                key={node.id}
                aria-hidden="true"
                initial={{ x: node.startX, y: node.startY, scale: 0.65, opacity: 0 }}
                animate={{
                  x: [node.startX, node.midX, 0],
                  y: [node.startY, node.midY, 0],
                  scale: [0.65, 1.15, 0.2],
                  opacity: [0, 1, 0],
                }}
                transition={{
                  duration: 0.62,
                  delay: idx * 0.03,
                  times: [0, 0.45, 1],
                  ease: EASE_OUT_EXPO,
                }}
                className="absolute w-3.5 h-3.5 rounded-full pointer-events-none"
                style={{
                  backgroundColor: node.id === 'judge' ? accent : node.color,
                  boxShadow: `0 0 14px ${node.id === 'judge' ? accent : node.color}`,
                  willChange: 'transform, opacity',
                }}
              />
            ))}

          {/* Shared-Element Emblem smoothly handing off to Header/Sidebar */}
          <motion.div
            layoutId="ultron-core-emblem"
            initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.72 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{
              duration: prefersReducedMotion ? 0.16 : 0.42,
              delay: prefersReducedMotion ? 0 : 0.2,
              ease: EASE_OUT_EXPO,
            }}
            className="relative z-10 flex items-center justify-center"
            style={{ willChange: 'transform, opacity' }}
          >
            <UltronLogo size="lg" glowColor={accent} interactive={false} />
          </motion.div>
        </div>

        {/* Ultra-minimal Wordmark */}
        <motion.h1
          initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{
            duration: prefersReducedMotion ? 0.16 : 0.34,
            delay: prefersReducedMotion ? 0.04 : 0.4,
            ease: EASE_OUT_EXPO,
          }}
          className="font-display text-2xl sm:text-3xl font-semibold tracking-tight"
          style={{ color: 'var(--text-primary)', willChange: 'transform, opacity' }}
        >
          Ultron AI
        </motion.h1>
      </div>
    </motion.div>
  );
};
