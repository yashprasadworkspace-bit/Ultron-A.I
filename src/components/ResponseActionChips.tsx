import React, { useMemo } from 'react';
import { motion } from 'motion/react';
import {
  ArrowUpRight,
  Code2,
  GraduationCap,
  Layers,
  ListChecks,
  Minimize2,
  Table2,
} from 'lucide-react';
import {
  buildFollowUpChips,
  buildResponseTransformChips,
  type TransformChipKind,
} from '../lib/responseNavigation';

interface ResponseActionChipsProps {
  content: string;
  userPrompt: string;
  mode: 'normal' | 'debate';
  disabled?: boolean;
  animateEntrance?: boolean;
  reducedMotion?: boolean;
  compact?: boolean;
  onSelectPrompt: (prompt: string) => void;
}

const CONTAINER_VARIANTS = {
  hidden: { opacity: 0 },
  visible: {
    opacity: 1,
    transition: { staggerChildren: 0.04, delayChildren: 0.06 },
  },
};

const CHIP_VARIANTS = {
  hidden: { opacity: 0, y: 6, scale: 0.96 },
  visible: {
    opacity: 1,
    y: 0,
    scale: 1,
    transition: { type: 'spring' as const, stiffness: 420, damping: 28 },
  },
};

function renderTransformIcon(kind?: TransformChipKind) {
  switch (kind) {
    case 'table':
      return <Table2 className="w-3 h-3 shrink-0" style={{ color: 'var(--accent-primary)' }} />;
    case 'shorter':
      return <Minimize2 className="w-3 h-3 shrink-0" style={{ color: 'var(--accent-primary)' }} />;
    case 'deep':
      return <Layers className="w-3 h-3 shrink-0" style={{ color: 'var(--accent-primary)' }} />;
    case 'qa':
      return <GraduationCap className="w-3 h-3 shrink-0" style={{ color: 'var(--accent-primary)' }} />;
    case 'steps':
      return <ListChecks className="w-3 h-3 shrink-0" style={{ color: 'var(--accent-primary)' }} />;
    case 'code':
      return <Code2 className="w-3 h-3 shrink-0" style={{ color: 'var(--accent-primary)' }} />;
    default:
      return <Layers className="w-3 h-3 shrink-0" style={{ color: 'var(--accent-primary)' }} />;
  }
}

export const ResponseActionChips: React.FC<ResponseActionChipsProps> = React.memo(
  ({
    content,
    userPrompt,
    mode,
    disabled = false,
    animateEntrance = false,
    reducedMotion = false,
    compact = false,
    onSelectPrompt,
  }) => {
    const transformChips = useMemo(
      () => buildResponseTransformChips(content, userPrompt),
      [content, userPrompt],
    );
    const followUpChips = useMemo(
      () => buildFollowUpChips(content, userPrompt, mode),
      [content, userPrompt, mode],
    );

    if (transformChips.length === 0 && followUpChips.length === 0) {
      return null;
    }

    return (
      <motion.div
        variants={CONTAINER_VARIANTS}
        initial={animateEntrance && !reducedMotion ? 'hidden' : false}
        animate="visible"
        className={`${compact ? 'mt-2.5 pt-2.5' : 'mt-3 pt-3'} border-t space-y-2`}
        style={{ borderColor: 'var(--border-subtle)' }}
        aria-label="Quick answer transformations and follow-ups"
      >
        {/* Row 1: One-tap Reshape / Transform Controls */}
        {transformChips.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span
              className="text-[11px] font-medium mr-1 select-none"
              style={{ color: 'var(--text-muted)' }}
            >
              Reshape
            </span>
            {transformChips.map((chip) => (
              <motion.button
                key={chip.id}
                variants={CHIP_VARIANTS}
                whileHover={reducedMotion || disabled ? undefined : { y: -1, scale: 1.02 }}
                whileTap={reducedMotion || disabled ? undefined : { scale: 0.96 }}
                type="button"
                disabled={disabled}
                onClick={() => onSelectPrompt(chip.prompt)}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[11.5px] font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-secondary)',
                }}
                title={chip.prompt}
              >
                {renderTransformIcon(chip.kind)}
                <span>{chip.label}</span>
              </motion.button>
            ))}
          </div>
        )}

        {/* Row 2: Context-Aware Follow-Up Exploration */}
        {followUpChips.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span
              className="text-[11px] font-medium mr-1 select-none"
              style={{ color: 'var(--text-muted)' }}
            >
              Explore next
            </span>
            {followUpChips.map((chip) => (
              <motion.button
                key={chip.id}
                variants={CHIP_VARIANTS}
                whileHover={reducedMotion || disabled ? undefined : { y: -1, scale: 1.015 }}
                whileTap={reducedMotion || disabled ? undefined : { scale: 0.96 }}
                type="button"
                disabled={disabled}
                onClick={() => onSelectPrompt(chip.prompt)}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[11.5px] font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                style={{
                  backgroundColor: 'var(--accent-soft)',
                  borderColor: 'var(--accent-border)',
                  color: 'var(--text-primary)',
                }}
                title={chip.prompt}
              >
                <span className="truncate max-w-[230px]">{chip.label}</span>
                <ArrowUpRight
                  className="w-3 h-3 shrink-0"
                  style={{ color: 'var(--accent-primary)' }}
                />
              </motion.button>
            ))}
          </div>
        )}
      </motion.div>
    );
  },
);
ResponseActionChips.displayName = 'ResponseActionChips';
