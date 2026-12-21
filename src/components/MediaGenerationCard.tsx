import React, { useEffect, useState } from 'react';
import { motion } from 'motion/react';
import { CheckCircle2, Film, Image as ImageIcon, Loader2, Sparkles } from 'lucide-react';
import { EASE_OUT_EXPO } from '../lib/motionPresets';

export interface MediaGenerationProgress {
  stepIndex: number;
  totalSteps: number;
  stage: string;
  aspectRatio: string;
  styleLabel: string;
  enhancedPrompt?: string;
}

interface MediaGenerationCardProps {
  outputType: 'image' | 'video';
  progress: MediaGenerationProgress;
}

const IMAGE_STEPS = ['Enhancing prompt', 'Rendering HD visual', 'Finalizing HD media'];
const VIDEO_STEPS = ['Enhancing prompt', 'Rendering frames', 'Finalizing HD media'];

function getAspectClass(aspectRatio: string): string {
  switch (aspectRatio) {
    case '1:1':
      return 'aspect-square max-w-[380px]';
    case '9:16':
      return 'aspect-[9/16] max-w-[240px]';
    case '4:3':
      return 'aspect-[4/3] max-w-[460px]';
    case '16:9':
    default:
      return 'aspect-video max-w-[540px]';
  }
}

export const MediaGenerationCard: React.FC<MediaGenerationCardProps> = ({
  outputType,
  progress,
}) => {
  const [elapsedSec, setElapsedSec] = useState(0);

  useEffect(() => {
    const started = Date.now();
    const timer = window.setInterval(() => {
      setElapsedSec(Math.floor((Date.now() - started) / 1000));
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  const isVideo = outputType === 'video';
  const stepLabels = isVideo ? VIDEO_STEPS : IMAGE_STEPS;
  const accentColor = isVideo ? '#F59E0B' : '#10B981';
  const accentSoft = isVideo ? 'rgba(245, 158, 11, 0.14)' : 'rgba(16, 185, 129, 0.14)';
  const accentBorder = isVideo ? 'rgba(245, 158, 11, 0.34)' : 'rgba(16, 185, 129, 0.34)';

  return (
    <motion.div
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.24, ease: EASE_OUT_EXPO }}
      className="my-3 rounded-2xl border overflow-hidden ultron-glass"
      style={{ borderColor: accentBorder }}
      aria-live="polite"
    >
      {/* Animated Shimmer Preview Frame matching target aspect ratio */}
      <div className="p-4 sm:p-5 bg-[#07090E]/90 flex flex-col items-center justify-center gap-3">
        <div
          className={`relative w-full ${getAspectClass(progress.aspectRatio)} rounded-xl border overflow-hidden flex flex-col items-center justify-center p-4 text-center`}
          style={{
            borderColor: 'rgba(255,255,255,0.09)',
            background:
              'linear-gradient(135deg, rgba(16, 20, 32, 0.92), rgba(9, 12, 20, 0.96))',
          }}
        >
          {/* Smooth moving shimmer sheen */}
          <div className="absolute inset-0 ultron-shimmer opacity-55 pointer-events-none" />

          {/* Subtle corner framing marks */}
          <span
            aria-hidden="true"
            className="pointer-events-none absolute top-2.5 left-2.5 w-3 h-3 border-t-2 border-l-2 rounded-tl-sm"
            style={{ borderColor: accentColor, opacity: 0.65 }}
          />
          <span
            aria-hidden="true"
            className="pointer-events-none absolute top-2.5 right-2.5 w-3 h-3 border-t-2 border-r-2 rounded-tr-sm"
            style={{ borderColor: accentColor, opacity: 0.65 }}
          />
          <span
            aria-hidden="true"
            className="pointer-events-none absolute bottom-2.5 left-2.5 w-3 h-3 border-b-2 border-l-2 rounded-bl-sm"
            style={{ borderColor: accentColor, opacity: 0.65 }}
          />
          <span
            aria-hidden="true"
            className="pointer-events-none absolute bottom-2.5 right-2.5 w-3 h-3 border-b-2 border-r-2 rounded-br-sm"
            style={{ borderColor: accentColor, opacity: 0.65 }}
          />

          <div className="relative z-10 flex flex-col items-center gap-2.5">
            <div
              className="w-11 h-11 rounded-2xl border flex items-center justify-center"
              style={{ backgroundColor: accentSoft, borderColor: accentBorder, color: accentColor }}
            >
              {isVideo ? (
                <Film className="w-5 h-5 animate-pulse" />
              ) : (
                <ImageIcon className="w-5 h-5 animate-pulse" />
              )}
            </div>

            <div className="space-y-1">
              <div className="text-xs sm:text-sm font-medium text-white/95">
                {progress.stage}
              </div>
              <div className="flex items-center justify-center gap-2 text-[11px] font-mono text-slate-400">
                <span>{progress.styleLabel}</span>
                <span>·</span>
                <span>{progress.aspectRatio}</span>
                <span>·</span>
                <span className="tabular-nums">{elapsedSec}s</span>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Step Pipeline Indicator */}
      <div
        className="px-4 py-3 border-t space-y-2.5"
        style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-surface-solid)' }}
      >
        <div className="grid grid-cols-3 gap-2">
          {stepLabels.map((label, idx) => {
            const stepNum = idx + 1;
            const isComplete = progress.stepIndex > stepNum;
            const isActive = progress.stepIndex === stepNum;
            return (
              <div
                key={label}
                className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-[11px] font-medium transition-colors min-w-0"
                style={{
                  backgroundColor: isActive ? accentSoft : 'var(--bg-canvas)',
                  borderColor: isActive
                    ? accentBorder
                    : isComplete
                      ? 'rgba(16, 185, 129, 0.25)'
                      : 'var(--border-subtle)',
                  color: isActive
                    ? accentColor
                    : isComplete
                      ? 'var(--text-primary)'
                      : 'var(--text-muted)',
                }}
              >
                {isComplete ? (
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0 text-emerald-400" />
                ) : isActive ? (
                  <Loader2 className="w-3.5 h-3.5 shrink-0 animate-spin" />
                ) : (
                  <span className="w-3.5 h-3.5 rounded-full border border-current opacity-40 shrink-0 inline-block" />
                )}
                <span className="truncate">{label}</span>
              </div>
            );
          })}
        </div>

        {/* Live Enhanced Prompt Preview once Step 1 completes */}
        {progress.enhancedPrompt && (
          <div
            className="px-3 py-2 rounded-xl border text-[11.5px] leading-relaxed"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-secondary)',
            }}
          >
            <div
              className="inline-flex items-center gap-1 text-[10.5px] font-semibold uppercase tracking-wide mb-1"
              style={{ color: accentColor }}
            >
              <Sparkles className="w-3 h-3" />
              Enhanced Production Prompt
            </div>
            <p className="line-clamp-3">{progress.enhancedPrompt}</p>
          </div>
        )}
      </div>
    </motion.div>
  );
};
