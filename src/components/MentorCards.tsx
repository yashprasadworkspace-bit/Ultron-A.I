import React, { useId, useMemo, useState } from 'react';
import { AnimatePresence, LayoutGroup, motion } from 'motion/react';
import { ArrowRight, Check, SlidersHorizontal, Sparkles, Target } from 'lucide-react';
import {
  formatClarificationFollowUp,
  type ClarifyCardData,
  type GoalCardData,
} from '../lib/mentorBlocks';

const CARD_EASE: [number, number, number, number] = [0.22, 1, 0.36, 1];

function startsWithEmoji(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  return /^(?:[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{2300}-\u{23FF}\u{2B00}-\u{2BFF}\u{1F1E6}-\u{1F1FF}])/u.test(
    trimmed,
  );
}

interface GoalHighlightCardProps {
  data: GoalCardData;
  reducedMotion?: boolean;
}

/**
 * Sleek, theme-tinted Goal / Core Takeaway highlight card rendered inline inside
 * Ultron AI mentor responses. Matches all 5 themes (including pure-daylight) with
 * crisp hairline borders, high-contrast typography, and zero clutter.
 */
export const GoalHighlightCard: React.FC<GoalHighlightCardProps> = React.memo(
  ({ data, reducedMotion = false }) => {
    return (
      <motion.section
        aria-label={data.eyebrow}
        initial={reducedMotion ? false : { opacity: 0, y: 10, scale: 0.985 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        whileHover={reducedMotion ? undefined : { y: -1.5 }}
        transition={{ duration: 0.24, ease: CARD_EASE }}
        className="my-4 relative overflow-hidden rounded-2xl border px-4 py-3.5 sm:px-5 sm:py-4"
        style={{
          background:
            'linear-gradient(135deg, var(--accent-soft) 0%, var(--bg-elevated) 100%)',
          borderColor: 'var(--accent-border)',
          boxShadow: '0 8px 26px -14px rgba(0, 0, 0, 0.35)',
        }}
      >
        {/* Subtle top ambient accent sheen */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-12 -right-10 h-28 w-44 rounded-full opacity-55"
          style={{
            background:
              'radial-gradient(circle, var(--accent-soft) 0%, transparent 72%)',
          }}
        />

        <div className="relative flex flex-col gap-1.5">
          <div className="flex items-center gap-1.5">
            {!startsWithEmoji(data.eyebrow) && (
              <Target
                className="w-3.5 h-3.5 shrink-0"
                style={{ color: 'var(--accent-primary)' }}
              />
            )}
            <span
              className="font-mono text-[10.5px] font-semibold uppercase tracking-[0.14em]"
              style={{ color: 'var(--accent-primary)' }}
            >
              {data.eyebrow}
            </span>
          </div>

          <h4
            className="font-display text-[17px] sm:text-[19px] font-semibold leading-snug tracking-tight tabular-nums"
            style={{ color: 'var(--text-primary)' }}
          >
            {data.headline}
          </h4>

          {data.summary && data.summary !== data.headline && (
            <p
              className="text-[13.5px] sm:text-[14px] leading-relaxed m-0"
              style={{ color: 'var(--text-secondary)' }}
            >
              {data.summary}
            </p>
          )}
        </div>
      </motion.section>
    );
  },
);
GoalHighlightCard.displayName = 'GoalHighlightCard';

interface InteractiveClarifyCardProps {
  data: ClarifyCardData;
  onSubmit?: (followUpPrompt: string) => void;
  disabled?: boolean;
  reducedMotion?: boolean;
}

/**
 * Interactive multi-question tappable radio clarification card rendered inline
 * inside Ultron AI responses. Pre-selects sensible defaults inferred from the user's
 * prompt and submits a crisp, natural follow-up prompt on CTA click.
 */
export const InteractiveClarifyCard: React.FC<InteractiveClarifyCardProps> = React.memo(
  ({ data, onSubmit, disabled = false, reducedMotion = false }) => {
    const initialSelections = useMemo(() => {
      const defaults: Record<string, string> = {};
      for (const q of data.questions) {
        defaults[q.id] = q.options[q.defaultIndex] ?? q.options[0] ?? '';
      }
      return defaults;
    }, [data.questions]);

    const cardUid = useId();
    const [selections, setSelections] = useState<Record<string, string>>(initialSelections);
    const [submitted, setSubmitted] = useState(false);

    const handleSelect = (questionId: string, option: string) => {
      if (disabled) return;
      setSelections((prev) => ({ ...prev, [questionId]: option }));
      if (submitted) {
        setSubmitted(false);
      }
    };

    const handleSubmit = () => {
      if (disabled || !onSubmit) return;
      const followUp = formatClarificationFollowUp(data, selections);
      setSubmitted(true);
      onSubmit(followUp);
    };

    return (
      <motion.section
        aria-label={data.title}
        initial={reducedMotion ? false : { opacity: 0, y: 8, scale: 0.99 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ duration: 0.26, ease: CARD_EASE }}
        className="mt-5 mb-2 rounded-2xl border overflow-hidden"
        style={{
          backgroundColor: 'var(--bg-elevated)',
          borderColor: 'var(--border-subtle)',
          boxShadow: '0 10px 30px -16px rgba(0, 0, 0, 0.42)',
        }}
      >
        {/* Clean compact header */}
        <div
          className="px-4 py-3 sm:px-5 sm:py-3.5 border-b flex items-start justify-between gap-3"
          style={{
            background:
              'linear-gradient(180deg, var(--accent-soft) 0%, transparent 100%)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              {!startsWithEmoji(data.title) && (
                <SlidersHorizontal
                  className="w-3.5 h-3.5 shrink-0"
                  style={{ color: 'var(--accent-primary)' }}
                />
              )}
              <h4
                className="font-display text-[14.5px] sm:text-[15px] font-semibold leading-tight"
                style={{ color: 'var(--text-primary)' }}
              >
                {data.title}
              </h4>
            </div>
            {data.subtitle && (
              <p
                className="mt-1 text-[12.5px] leading-snug m-0"
                style={{ color: 'var(--text-muted)' }}
              >
                {data.subtitle}
              </p>
            )}
          </div>
          <AnimatePresence>
            {submitted && (
              <motion.span
                key="clarify-sent-badge"
                initial={reducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.8 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={reducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.8 }}
                transition={{ type: 'spring', stiffness: 460, damping: 28 }}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium shrink-0"
                style={{
                  backgroundColor: 'var(--accent-soft)',
                  color: 'var(--accent-primary)',
                }}
              >
                <Check className="w-3 h-3" />
                Sent
              </motion.span>
            )}
          </AnimatePresence>
        </div>

        {/* Questions & tappable radio options */}
        <div className="px-4 py-4 sm:px-5 space-y-4">
          {data.questions.map((q, qIdx) => {
            const activeValue =
              selections[q.id] ?? q.options[q.defaultIndex] ?? q.options[0] ?? '';
            const hasLongOption = q.options.some((opt) => opt.length > 34);

            return (
              <fieldset key={q.id} className="space-y-2 border-0 p-0 m-0">
                <legend
                  className="text-[13px] sm:text-[13.5px] font-medium leading-snug flex items-baseline gap-2 mb-1.5"
                  style={{ color: 'var(--text-primary)' }}
                >
                  <span
                    className="font-mono text-[11px] font-semibold tabular-nums shrink-0"
                    style={{ color: 'var(--accent-primary)' }}
                  >
                    {qIdx + 1}.
                  </span>
                  <span>{q.question}</span>
                </legend>

                <LayoutGroup id={`${cardUid}-${q.id}`} inherit={false}>
                  <div
                    role="radiogroup"
                    aria-label={q.question}
                    className={`grid gap-2 ${
                      hasLongOption || q.options.length === 3
                        ? 'grid-cols-1 sm:grid-cols-2'
                        : 'grid-cols-1 sm:grid-cols-2'
                    }`}
                  >
                    {q.options.map((opt) => {
                      const isSelected = activeValue === opt;
                      return (
                        <motion.button
                          key={opt}
                          type="button"
                          role="radio"
                          aria-checked={isSelected}
                          disabled={disabled}
                          onClick={() => handleSelect(q.id, opt)}
                          whileHover={
                            reducedMotion || disabled ? undefined : { x: 2 }
                          }
                          whileTap={
                            reducedMotion || disabled ? undefined : { scale: 0.98 }
                          }
                          transition={{ duration: 0.14 }}
                          className="group relative flex items-center gap-2.5 w-full text-left px-3 py-2.5 rounded-xl border text-[13px] leading-snug transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                          style={{
                            backgroundColor: 'var(--bg-surface)',
                            borderColor: 'var(--border-subtle)',
                            color: isSelected
                              ? 'var(--text-primary)'
                              : 'var(--text-secondary)',
                          }}
                        >
                          {isSelected && (
                            <motion.span
                              layoutId={`clarify-opt-${cardUid}-${q.id}`}
                              transition={
                                reducedMotion
                                  ? { duration: 0.08 }
                                  : { type: 'spring', stiffness: 460, damping: 32 }
                              }
                              className="absolute inset-0 rounded-xl border pointer-events-none"
                              style={{
                                backgroundColor: 'var(--accent-soft)',
                                borderColor: 'var(--accent-border)',
                              }}
                            />
                          )}

                          {/* Custom animated radio indicator */}
                          <span
                            className="relative z-10 flex items-center justify-center w-4 h-4 rounded-full border shrink-0 transition-colors"
                            style={{
                              borderColor: isSelected
                                ? 'var(--accent-primary)'
                                : 'var(--border-strong)',
                              backgroundColor: 'transparent',
                            }}
                          >
                            <motion.span
                              initial={false}
                              animate={{
                                scale: isSelected ? 1 : 0,
                                opacity: isSelected ? 1 : 0,
                              }}
                              transition={
                                reducedMotion
                                  ? { duration: 0 }
                                  : { type: 'spring', stiffness: 520, damping: 28 }
                              }
                              className="w-2 h-2 rounded-full"
                              style={{ backgroundColor: 'var(--accent-primary)' }}
                            />
                          </span>

                          <span className={`relative z-10 ${isSelected ? 'font-medium' : 'font-normal'}`}>
                            {opt}
                          </span>
                        </motion.button>
                      );
                    })}
                  </div>
                </LayoutGroup>
              </fieldset>
            );
          })}
        </div>

        {/* Footer CTA row */}
        <div
          className="px-4 py-3 sm:px-5 border-t flex flex-wrap items-center justify-between gap-3"
          style={{
            borderColor: 'var(--border-subtle)',
            backgroundColor: 'var(--bg-surface)',
          }}
        >
          <span
            className="text-[11.5px] leading-tight"
            style={{ color: 'var(--text-muted)' }}
          >
            Tap any option to adjust, or continue with these defaults
          </span>

          <motion.button
            type="button"
            disabled={disabled || !onSubmit}
            onClick={handleSubmit}
            whileHover={
              reducedMotion || disabled || !onSubmit
                ? undefined
                : { y: -1, scale: 1.015 }
            }
            whileTap={
              reducedMotion || disabled || !onSubmit ? undefined : { scale: 0.975 }
            }
            transition={{ duration: 0.14 }}
            className="ultron-mentor-cta inline-flex items-center justify-center gap-2 px-4 py-2 rounded-xl text-[13px] font-semibold transition-all cursor-pointer disabled:opacity-55 disabled:cursor-not-allowed w-full sm:w-auto"
          >
            {submitted ? (
              <>
                <Sparkles className="w-3.5 h-3.5" />
                <span>Update tailored plan</span>
              </>
            ) : (
              <>
                <span>{data.ctaLabel}</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </>
            )}
          </motion.button>
        </div>
      </motion.section>
    );
  },
);
InteractiveClarifyCard.displayName = 'InteractiveClarifyCard';

interface PendingMentorCardPlaceholderProps {
  kind: 'goal-card' | 'clarify-card';
}

/**
 * Crisp, zero-blur fixed-height placeholder displayed only for the brief moment
 * while a `:::goal-card` or `:::clarify-card` block streams in before its closing `:::`.
 */
export const PendingMentorCardPlaceholder: React.FC<PendingMentorCardPlaceholderProps> =
  React.memo(({ kind }) => {
    const isGoal = kind === 'goal-card';
    return (
      <div
        aria-live="polite"
        className={`my-4 rounded-2xl border px-4 py-3.5 sm:px-5 flex flex-col justify-center gap-2 ${
          isGoal ? 'min-h-[82px]' : 'min-h-[104px]'
        }`}
        style={{
          backgroundColor: isGoal ? 'var(--accent-soft)' : 'var(--bg-elevated)',
          borderColor: isGoal ? 'var(--accent-border)' : 'var(--border-subtle)',
        }}
      >
        <div className="flex items-center gap-2">
          {isGoal ? (
            <Target
              className="w-3.5 h-3.5 shrink-0"
              style={{ color: 'var(--accent-primary)' }}
            />
          ) : (
            <SlidersHorizontal
              className="w-3.5 h-3.5 shrink-0"
              style={{ color: 'var(--accent-primary)' }}
            />
          )}
          <span
            className="text-[11.5px] font-mono uppercase tracking-wider"
            style={{ color: 'var(--text-muted)' }}
          >
            {isGoal ? 'Framing goal summary…' : 'Preparing tailoring options…'}
          </span>
        </div>
        <div className="h-3 rounded-md w-2/3 ultron-shimmer" />
        <div className="h-2.5 rounded-md w-1/2 ultron-shimmer" />
      </div>
    );
  });
PendingMentorCardPlaceholder.displayName = 'PendingMentorCardPlaceholder';
