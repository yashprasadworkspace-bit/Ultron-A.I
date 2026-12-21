import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  Clock,
  CornerDownRight,
  Loader2,
  MessageSquareText,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import type { CouncilMemberId, ThinkingStep } from '../types/ultron';
import { CouncilBadge, EqualizerBars } from './CouncilBadges';
import { inferMemberId } from '../lib/voiceEngine';
import { sanitizeDebateBubbleText } from '../lib/cleanText';
import {
  computeGenerationLengthProgress,
  isLongResponseContent,
} from '../lib/readingTime';
import {
  EASE_PANEL,
  EASE_SPRING_BADGE,
  TACTILE_HOVER,
  TACTILE_TAP,
  TACTILE_TRANSITION,
} from '../lib/motionPresets';

export interface ActiveTurnIndicator {
  turnId: string;
  id: CouncilMemberId;
  role: string;
  round?: 1 | 2;
  replyTo?: string;
  draftText?: string;
  model?: string;
  fallbackUsed?: boolean;
}

interface ThinkingBarProps {
  label: string;
  steps?: ThinkingStep[];
  isStreaming?: boolean;
  liveStage?: string;
  isDebateMode?: boolean;
  activeReasoningIds?: CouncilMemberId[];
  activeTurns?: ActiveTurnIndicator[];
  speakingMemberId?: CouncilMemberId | null;
  speakingTurnId?: string | null;
  onSpeakStep?: (memberId: CouncilMemberId, text: string, turnId?: string) => void;
  onStopSpeech?: () => void;
  readingTime?: {
    label: string;
    tooltip: string;
    wordCount?: number;
    minutes?: number;
  } | null;
  /** Current character length of the AI response (for generation-length & long-response visualization) */
  contentLength?: number;
  /** Normalized 0..1 reading progress through the response / chat viewport */
  readingProgress?: number;
  reducedMotion?: boolean;
}

const DEBATE_SPEAKERS: { id: CouncilMemberId; role: string }[] = [
  { id: 'logic', role: 'Logic Checker' },
  { id: 'challenger', role: 'Critical Challenger' },
  { id: 'verifier', role: 'Fact & Code Verifier' },
];

const BUBBLE_STYLES: Record<
  CouncilMemberId,
  {
    bg: string;
    border: string;
    nameColor: string;
    mentionColor: string;
    alignRight?: boolean;
  }
> = {
  logic: {
    bg: 'rgba(16, 185, 129, 0.085)',
    border: 'rgba(16, 185, 129, 0.28)',
    nameColor: '#10B981',
    mentionColor: '#34D399',
    alignRight: false,
  },
  challenger: {
    bg: 'rgba(168, 85, 247, 0.09)',
    border: 'rgba(168, 85, 247, 0.30)',
    nameColor: '#A855F7',
    mentionColor: '#C084FC',
    alignRight: true,
  },
  verifier: {
    bg: 'rgba(6, 182, 212, 0.085)',
    border: 'rgba(6, 182, 212, 0.28)',
    nameColor: '#06B6D4',
    mentionColor: '#22D3EE',
    alignRight: false,
  },
  judge: {
    bg: 'rgba(244, 63, 94, 0.08)',
    border: 'rgba(244, 63, 94, 0.28)',
    nameColor: '#F43F5E',
    mentionColor: '#FB7185',
    alignRight: false,
  },
  fast: {
    bg: 'rgba(56, 189, 248, 0.08)',
    border: 'rgba(56, 189, 248, 0.26)',
    nameColor: '#38BDF8',
    mentionColor: '#38BDF8',
    alignRight: false,
  },
};

function renderBubbleProse(text: string): React.ReactNode {
  const cleanText = sanitizeDebateBubbleText(text);
  // Highlight @Proposer, @Challenger, @Analyst, @Logic Checker, @Critical Challenger, @Fact & Code Verifier cleanly
  const mentionRegex =
    /(@(?:Logic Checker|Critical Challenger|Fact & Code Verifier|Fact Verifier|Proposer|Analyst|Logic|Challenger|Verifier))/gi;
  const parts = cleanText.split(mentionRegex);
  if (parts.length === 1) return cleanText;

  return parts.map((part, i) => {
    if (i % 2 === 1) {
      const lower = part.toLowerCase();
      const color =
        lower.includes('logic') || lower.includes('proposer')
          ? '#10B981'
          : lower.includes('challenger')
            ? '#A855F7'
            : '#06B6D4';
      return (
        <span
          key={`${part}-${i}`}
          className="font-semibold"
          style={{ color }}
        >
          {part}
        </span>
      );
    }
    return <React.Fragment key={i}>{part}</React.Fragment>;
  });
}

export const ThinkingBar: React.FC<ThinkingBarProps> = React.memo(({
  label,
  steps = [],
  isStreaming = false,
  liveStage,
  isDebateMode = false,
  activeReasoningIds = [],
  activeTurns = [],
  speakingMemberId = null,
  speakingTurnId = null,
  onSpeakStep,
  onStopSpeech,
  readingTime = null,
  contentLength = 0,
  readingProgress,
  reducedMotion = false,
}) => {
  // Keep Council Live Chat open by default in Strong Debate so users immediately see the back-and-forth chat bubbles
  const [expanded, setExpanded] = useState<boolean>(isDebateMode);
  const feedScrollRef = useRef<HTMLDivElement | null>(null);
  const osReducedMotion = useReducedMotion();
  const effectiveReducedMotion = Boolean(reducedMotion || osReducedMotion);

  const isLongResponse = isLongResponseContent(contentLength, readingTime?.wordCount);
  const showIntegratedProgressBar = isStreaming ? contentLength > 0 || isDebateMode : isLongResponse;
  const activeProgressRatio = isStreaming
    ? computeGenerationLengthProgress(contentLength, true)
    : Math.min(1, Math.max(0.06, typeof readingProgress === 'number' ? readingProgress : 1));
  const activeProgressPercent = Math.round(activeProgressRatio * 100);

  // Exclude judge meta-step from the 3-specialist Council Live Chat bubbles (Judge lives in Final Analyzer below)
  const chatSteps = useMemo(
    () =>
      isDebateMode
        ? steps.filter((s) => (s.id || inferMemberId(s.role)) !== 'judge')
        : steps,
    [isDebateMode, steps],
  );

  const round1Steps = useMemo(
    () => chatSteps.filter((s) => (s.round ?? 1) === 1),
    [chatSteps],
  );
  const round2Steps = useMemo(
    () => chatSteps.filter((s) => s.round === 2),
    [chatSteps],
  );

  const pendingRound1 = useMemo(
    () =>
      activeTurns.filter(
        (t) =>
          t.id !== 'judge' &&
          (t.round ?? 1) === 1 &&
          !round1Steps.some(
            (s) => (s.turnId || `r1-${s.id || inferMemberId(s.role)}`) === t.turnId,
          ),
      ),
    [activeTurns, round1Steps],
  );
  const pendingRound2 = useMemo(
    () =>
      activeTurns.filter(
        (t) =>
          t.id !== 'judge' &&
          t.round === 2 &&
          !round2Steps.some(
            (s) => (s.turnId || `r2-${s.id || inferMemberId(s.role)}`) === t.turnId,
          ),
      ),
    [activeTurns, round2Steps],
  );

  const hasRound2 = round2Steps.length > 0 || pendingRound2.length > 0;
  const totalRounds = hasRound2 ? 2 : 1;

  // Keep debate feed steady during token streaming; glide smoothly when following at bottom
  useEffect(() => {
    const el = feedScrollRef.current;
    if (!isDebateMode || !isStreaming || !expanded || !el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (distanceFromBottom > 2 && distanceFromBottom < 110) {
      const raf = window.requestAnimationFrame(() => {
        el.scrollTo({
          top: el.scrollHeight,
          behavior: effectiveReducedMotion ? 'auto' : 'smooth',
        });
      });
      return () => window.cancelAnimationFrame(raf);
    }
  }, [
    isDebateMode,
    isStreaming,
    expanded,
    chatSteps.length,
    pendingRound1.length,
    pendingRound2.length,
    effectiveReducedMotion,
  ]);

  const canExpand = steps.length > 0 || (isDebateMode && isStreaming);

  if (isDebateMode) {
    const renderChatBubble = (step: ThinkingStep, idx: number) => {
      const memberId = step.id || inferMemberId(step.role);
      const turnKey = step.turnId || `${step.round ?? 1}-${memberId}-${idx}`;
      const palette = BUBBLE_STYLES[memberId] || BUBBLE_STYLES.logic;
      const isRight = Boolean(palette.alignRight);

      const isSpeakingThisBubble = speakingTurnId
        ? speakingTurnId === turnKey
        : speakingMemberId === memberId && !step.turnId;
      const isActive = isSpeakingThisBubble;

      return (
        <motion.div
          key={turnKey}
          initial={effectiveReducedMotion ? false : { opacity: 0, y: 10, scale: 0.975 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          transition={
            effectiveReducedMotion
              ? { duration: 0.01 }
              : { duration: 0.26, ease: EASE_SPRING_BADGE }
          }
          className={`flex items-start gap-2.5 ${isRight ? 'flex-row-reverse' : 'flex-row'}`}
        >
          <div className="pt-0.5 shrink-0">
            <CouncilBadge
              memberId={memberId}
              active={isActive}
              size="sm"
              showEqualizer={false}
            />
          </div>

          <div
            className={`max-w-[86%] sm:max-w-[82%] min-w-0 flex flex-col ${
              isRight ? 'items-end' : 'items-start'
            }`}
          >
            {/* Speaker Name + Model Tag + Listen Control */}
            <div
              className={`flex flex-wrap items-center gap-x-2 gap-y-1 mb-1.5 px-1 ${
                isRight ? 'justify-end' : 'justify-start'
              }`}
            >
              <span
                className="text-[12.5px] font-semibold whitespace-nowrap"
                style={{ color: palette.nameColor }}
              >
                {step.role}
              </span>
              {step.model && (
                <span
                  className="text-xs font-mono truncate max-w-[220px]"
                  style={{ color: 'var(--text-muted)' }}
                >
                  · {step.model}
                </span>
              )}
              {isSpeakingThisBubble && <EqualizerBars color={palette.nameColor} />}
              {onSpeakStep && (
                <button
                  type="button"
                  onClick={() =>
                    isSpeakingThisBubble
                      ? onStopSpeech?.()
                      : onSpeakStep(memberId, step.summary, turnKey)
                  }
                  title={isSpeakingThisBubble ? 'Stop speaking' : `Listen to ${step.role}`}
                  aria-label={isSpeakingThisBubble ? 'Stop speaking' : `Listen to ${step.role}`}
                  className="min-h-[28px] inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-xs font-medium ultron-press hover:bg-white/10 shrink-0 cursor-pointer touch-manipulation"
                  style={{
                    borderColor: isSpeakingThisBubble ? palette.nameColor : 'var(--border-subtle)',
                    backgroundColor: isSpeakingThisBubble ? palette.bg : 'var(--bg-canvas)',
                    color: isSpeakingThisBubble ? palette.nameColor : 'var(--text-secondary)',
                  }}
                >
                  {isSpeakingThisBubble ? (
                    <>
                      <VolumeX className="w-3.5 h-3.5" />
                      <span>Stop</span>
                    </>
                  ) : (
                    <>
                      <Volume2 className="w-3.5 h-3.5" />
                      <span>Listen</span>
                    </>
                  )}
                </button>
              )}
            </div>

            {/* Conversational Chat Bubble */}
            <div
              className={`px-4 py-3 border text-[13.5px] sm:text-[14px] leading-relaxed ${
                isRight ? 'rounded-2xl rounded-tr-sm' : 'rounded-2xl rounded-tl-sm'
              }`}
              style={{
                backgroundColor: palette.bg,
                borderColor: isActive ? palette.nameColor : palette.border,
                color: 'var(--text-primary)',
                boxShadow: isActive ? `0 0 18px ${palette.border}` : 'none',
              }}
            >
              {step.round === 2 && step.replyTo && (
                <div
                  className="flex items-center gap-1.5 text-xs mb-2 pb-1.5 border-b"
                  style={{
                    borderColor: palette.border,
                    color: 'var(--text-muted)',
                  }}
                >
                  <CornerDownRight className="w-3.5 h-3.5 shrink-0" style={{ color: palette.nameColor }} />
                  <span>
                    Replying to{' '}
                    <span className="font-medium" style={{ color: 'var(--text-secondary)' }}>
                      {step.replyTo}
                    </span>
                  </span>
                </div>
              )}

              <p className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{renderBubbleProse(step.summary)}</p>
            </div>
          </div>
        </motion.div>
      );
    };

    const renderTypingBubble = (turn: ActiveTurnIndicator) => {
      const palette = BUBBLE_STYLES[turn.id] || BUBBLE_STYLES.logic;
      const isRight = Boolean(palette.alignRight);
      const hasDraft = Boolean(turn.draftText && turn.draftText.trim().length > 0);

      if (hasDraft) {
        return (
          <motion.div
            key={`typing-${turn.turnId}`}
            initial={effectiveReducedMotion ? false : { opacity: 0, y: 8, scale: 0.985 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            transition={effectiveReducedMotion ? { duration: 0.01 } : { duration: 0.24, ease: EASE_PANEL }}
            className={`flex items-start gap-2.5 ${isRight ? 'flex-row-reverse' : 'flex-row'}`}
          >
            <div className="pt-0.5 shrink-0">
              <CouncilBadge memberId={turn.id} active size="sm" showEqualizer={false} />
            </div>

            <div
              className={`max-w-[86%] sm:max-w-[82%] min-w-0 flex flex-col ${
                isRight ? 'items-end' : 'items-start'
              }`}
            >
              <div
                className={`flex flex-wrap items-center gap-x-2 gap-y-0.5 mb-1.5 px-1 ${
                  isRight ? 'justify-end' : 'justify-start'
                }`}
              >
                <span
                  className="text-[12.5px] font-semibold whitespace-nowrap"
                  style={{ color: palette.nameColor }}
                >
                  {turn.role}
                </span>
                {turn.model && (
                  <span
                    className="text-xs font-mono truncate max-w-[220px]"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    · {turn.model}
                  </span>
                )}
                {turn.fallbackUsed && (
                  <span className="text-[10.5px] font-mono px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-400/25">
                    Fallback
                  </span>
                )}
                <EqualizerBars color={palette.nameColor} />
              </div>

              <div
                className={`px-4 py-3 border text-[13.5px] sm:text-[14px] leading-relaxed ${
                  isRight ? 'rounded-2xl rounded-tr-sm' : 'rounded-2xl rounded-tl-sm'
                }`}
                style={{
                  backgroundColor: palette.bg,
                  borderColor: palette.nameColor,
                  color: 'var(--text-primary)',
                  boxShadow: `0 0 16px ${palette.border}`,
                }}
              >
                {turn.round === 2 && turn.replyTo && (
                  <div
                    className="flex items-center gap-1.5 text-xs mb-2 pb-1.5 border-b"
                    style={{
                      borderColor: palette.border,
                      color: 'var(--text-muted)',
                    }}
                  >
                    <CornerDownRight className="w-3.5 h-3.5 shrink-0" style={{ color: palette.nameColor }} />
                    <span>
                      Replying to{' '}
                      <span className="font-medium" style={{ color: 'var(--text-secondary)' }}>
                        {turn.replyTo}
                      </span>
                    </span>
                  </div>
                )}

                <p className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
                  {renderBubbleProse(turn.draftText || '')}
                  <span
                    className="inline-block w-1.5 h-3.5 ml-1 align-middle rounded-sm animate-pulse"
                    style={{ backgroundColor: palette.nameColor }}
                    aria-hidden="true"
                  />
                </p>
              </div>
            </div>
          </motion.div>
        );
      }

      return (
        <motion.div
          key={`typing-${turn.turnId}`}
          initial={reducedMotion ? false : { opacity: 0, y: 8, scale: 0.985 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          transition={reducedMotion ? { duration: 0.01 } : { duration: 0.24, ease: EASE_PANEL }}
          className={`flex items-center gap-2.5 ${isRight ? 'flex-row-reverse' : 'flex-row'}`}
          style={{ willChange: 'transform, opacity' }}
        >
          <CouncilBadge memberId={turn.id} active size="sm" showEqualizer={false} />
          <div
            className={`px-4 py-2.5 border text-[13px] flex items-center gap-2 ${
              isRight ? 'rounded-2xl rounded-tr-sm' : 'rounded-2xl rounded-tl-sm'
            }`}
            style={{
              backgroundColor: palette.bg,
              borderColor: palette.border,
              color: 'var(--text-secondary)',
            }}
          >
            <EqualizerBars color={palette.nameColor} />
            <span>
              <strong style={{ color: palette.nameColor }}>{turn.role}</strong>
              {turn.round === 2 && turn.replyTo
                ? ` is replying to ${turn.replyTo}…`
                : ' is drafting opening position…'}
            </span>
          </div>
        </motion.div>
      );
    };

    const hasJudgeStep = steps.some((s) => (s.id || inferMemberId(s.role)) === 'judge');
    const isCouncilFinished = !isStreaming || activeReasoningIds.includes('judge') || hasJudgeStep;

    return (
      <section
        aria-label="Council Live Chat"
        className="mb-5 rounded-2xl border overflow-hidden ultron-glass"
        style={{ borderColor: 'var(--border-strong)' }}
      >
        {/* Council Live Chat Header */}
        <button
          type="button"
          onClick={() => canExpand && setExpanded((prev) => !prev)}
          aria-expanded={expanded}
          className="w-full min-h-[48px] px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-left transition-colors hover:bg-white/[0.03] cursor-pointer touch-manipulation"
          style={{
            backgroundColor: 'var(--bg-elevated)',
          }}
        >
          <div className="flex items-center gap-3 min-w-0">
            <div className="flex items-center -space-x-1.5 shrink-0">
              {DEBATE_SPEAKERS.map((member) => {
                const isActive =
                  activeReasoningIds.includes(member.id) || speakingMemberId === member.id;
                return (
                  <div key={member.id} className="relative">
                    <CouncilBadge memberId={member.id} active={isActive} size="sm" />
                  </div>
                );
              })}
            </div>

            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <span
                  className="inline-flex items-center gap-1.5 font-display text-[13px] font-semibold tracking-tight whitespace-nowrap"
                  style={{ color: 'var(--text-primary)' }}
                >
                  <MessageSquareText
                    className="w-4 h-4 shrink-0"
                    style={{ color: 'var(--accent-primary)' }}
                  />
                  Council Deliberation Studio
                </span>
                {isStreaming && liveStage ? (
                  <span
                    className="inline-flex items-center gap-1.5 text-xs font-medium truncate"
                    style={{ color: 'var(--accent-primary)' }}
                  >
                    <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                    <span className="truncate">{liveStage}</span>
                  </span>
                ) : speakingMemberId && speakingMemberId !== 'judge' ? (
                  <span
                    className="inline-flex items-center gap-1 text-xs font-medium"
                    style={{ color: 'var(--accent-primary)' }}
                  >
                    <EqualizerBars color="var(--accent-primary)" />
                    <span>Speaking</span>
                  </span>
                ) : (
                  <span
                    className="text-xs font-mono tabular-nums whitespace-nowrap"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    · {chatSteps.length} {chatSteps.length === 1 ? 'turn' : 'turns'} · {totalRounds}{' '}
                    {totalRounds === 1 ? 'round' : 'rounds'}
                  </span>
                )}
              </div>
            </div>
          </div>

          <div
            className="inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap shrink-0"
            style={{ color: 'var(--text-secondary)' }}
          >
            <span>{expanded ? 'Collapse council' : 'Inspect council'}</span>
            <ChevronDown
              className="w-4 h-4 ultron-chevron-rotate"
              style={{ transform: expanded ? 'rotate(0deg)' : 'rotate(-90deg)' }}
            />
          </div>
        </button>

        {/* Subtle Horizontal Generation Length / Reading Progress Bar */}
        {showIntegratedProgressBar && (
          <div
            role="progressbar"
            aria-label={isStreaming ? 'Response generation progress' : 'Response reading progress'}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={activeProgressPercent}
            className="h-[2.5px] w-full overflow-hidden"
            style={{ backgroundColor: 'var(--border-subtle)' }}
          >
            <motion.div
              className="h-full rounded-r-full"
              initial={false}
              animate={{ width: `${activeProgressPercent}%` }}
              transition={
                effectiveReducedMotion
                  ? { duration: 0.01 }
                  : { duration: isStreaming ? 0.18 : 0.22, ease: 'easeOut' }
              }
              style={{
                background:
                  'linear-gradient(90deg, var(--accent-soft), var(--accent-primary))',
              }}
            />
          </div>
        )}

        {/* Smooth 60fps CSS Grid + GPU Translate Expand/Collapse Chat Window */}
        <div
          className="ultron-accordion-grid"
          data-open={expanded ? 'true' : 'false'}
          aria-hidden={!expanded}
        >
          <div
            className="ultron-accordion-inner"
            style={{
              borderTop: expanded ? '1px solid var(--border-subtle)' : '1px solid transparent',
            }}
          >
            <div
              ref={feedScrollRef}
              className="max-h-[440px] overflow-y-auto px-4 py-4 space-y-4"
              style={{ backgroundColor: 'var(--bg-input)', overflowAnchor: 'none' }}
            >
                {/* Round 1 Divider */}
                <div className="flex items-center gap-3">
                  <div className="h-px flex-1" style={{ backgroundColor: 'var(--border-subtle)' }} />
                  <span
                    className="text-xs font-mono uppercase tracking-wider whitespace-nowrap"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    Round 1 · Opening Positions
                  </span>
                  <div className="h-px flex-1" style={{ backgroundColor: 'var(--border-subtle)' }} />
                </div>

                <div className="space-y-3.5">
                  {round1Steps.map((step, idx) => renderChatBubble(step, idx))}
                  {pendingRound1.map((turn) => renderTypingBubble(turn))}
                  {isStreaming && round1Steps.length === 0 && pendingRound1.length === 0 && (
                    <p
                      className="text-[13px] text-center py-3 animate-pulse"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      Convening Proposer, Challenger &amp; Analyst…
                    </p>
                  )}
                </div>

                {/* Round 2 Cross-Talk Divider & Rebuttal Bubbles */}
                {hasRound2 && (
                  <>
                    <div className="flex items-center gap-3 pt-1">
                      <div
                        className="h-px flex-1"
                        style={{ backgroundColor: 'var(--border-subtle)' }}
                      />
                      <span
                        className="text-xs font-mono uppercase tracking-wider whitespace-nowrap"
                        style={{ color: 'var(--accent-primary)' }}
                      >
                        Round 2 · Cross-Talk &amp; Rebuttals
                      </span>
                      <div
                        className="h-px flex-1"
                        style={{ backgroundColor: 'var(--border-subtle)' }}
                      />
                    </div>

                    <div className="space-y-3.5">
                      {round2Steps.map((step, idx) => renderChatBubble(step, idx))}
                      {pendingRound2.map((turn) => renderTypingBubble(turn))}
                    </div>
                  </>
                )}
              </div>

              {/* Clean Handoff Footer separating Chat Room from Final Analyzer below */}
              {chatSteps.length > 0 && isCouncilFinished && (
                <div
                  className="px-4 py-2.5 border-t flex items-center justify-between gap-2 text-xs"
                  style={{
                    borderColor: 'var(--border-subtle)',
                    backgroundColor: 'var(--bg-elevated)',
                    color: 'var(--text-muted)',
                  }}
                >
                  <span>
                    Council transcript handed off to Final Analyzer below
                  </span>
                  <span className="font-mono tabular-nums whitespace-nowrap">
                    {round1Steps.length} opening · {round2Steps.length} cross-talk
                  </span>
                </div>
              )}
            </div>
          </div>
      </section>
    );
  }

  // Normal Fast / Media Studio Compact Collapsible Intelligence Telemetry Bar
  return (
    <div className="mb-3" style={{ overflowAnchor: 'none' }}>
      <div
        className="min-h-[36px] flex items-center justify-between gap-2"
        style={{ contain: 'layout style' }}
      >
        <motion.button
          type="button"
          initial={isStreaming && !effectiveReducedMotion ? { opacity: 0, y: 6, scale: 0.96 } : false}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          whileHover={canExpand && !effectiveReducedMotion ? TACTILE_HOVER : undefined}
          whileTap={canExpand && !effectiveReducedMotion ? TACTILE_TAP : undefined}
          transition={TACTILE_TRANSITION}
          onClick={() => canExpand && setExpanded((prev) => !prev)}
          disabled={!canExpand && !isStreaming}
          aria-expanded={expanded}
          className="group inline-flex items-center gap-2 px-3.5 min-h-[36px] max-w-full rounded-xl border text-[12.5px] transition-colors duration-150 ultron-glass cursor-pointer touch-manipulation disabled:cursor-default"
          style={{
            borderColor: isStreaming ? 'var(--accent-border)' : 'var(--border-subtle)',
            color: 'var(--text-secondary)',
          }}
        >
          {isStreaming ? (
            <Loader2
              className="w-3.5 h-3.5 animate-spin shrink-0"
              style={{ color: 'var(--accent-primary)' }}
            />
          ) : canExpand ? (
            <ChevronDown
              className="w-3.5 h-3.5 shrink-0 ultron-chevron-rotate"
              style={{
                color: 'var(--text-muted)',
                transform: expanded ? 'rotate(0deg)' : 'rotate(-90deg)',
              }}
            />
          ) : null}

          <span className="font-medium whitespace-nowrap" style={{ color: 'var(--text-primary)' }}>
            {label}
          </span>

          {isStreaming && liveStage ? (
            <>
              <span style={{ color: 'var(--text-muted)' }} aria-hidden="true">·</span>
              <span className="inline-flex items-center h-4 overflow-hidden max-w-[260px]">
                <AnimatePresence mode="wait" initial={false}>
                  <motion.span
                    key={liveStage}
                    initial={effectiveReducedMotion ? false : { opacity: 0, y: 6 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={effectiveReducedMotion ? undefined : { opacity: 0, y: -6 }}
                    transition={{ duration: 0.22, ease: EASE_PANEL }}
                    className="inline-block truncate whitespace-nowrap leading-4 font-medium"
                    style={{ color: 'var(--accent-primary)' }}
                  >
                    {liveStage}
                  </motion.span>
                </AnimatePresence>
              </span>
            </>
          ) : speakingMemberId === 'fast' ? (
            <EqualizerBars color="var(--accent-primary)" />
          ) : canExpand ? (
            <>
              <span style={{ color: 'var(--text-muted)' }} aria-hidden="true">·</span>
              <span className="whitespace-nowrap font-mono text-xs" style={{ color: 'var(--text-muted)' }}>
                {expanded ? 'Hide trace' : `Trace (${steps.length})`}
              </span>
            </>
          ) : null}
        </motion.button>

        {isStreaming && isLongResponse ? (
          <span
            className="inline-flex items-center gap-1.5 text-[11px] font-mono tabular-nums whitespace-nowrap select-none shrink-0"
            style={{ color: 'var(--text-muted)' }}
          >
            <span>{contentLength.toLocaleString()} chars</span>
          </span>
        ) : !isStreaming && readingTime ? (
          <span
            title={readingTime.tooltip}
            aria-label={readingTime.tooltip}
            className="inline-flex items-center gap-1.5 text-xs font-mono tabular-nums whitespace-nowrap select-none shrink-0"
            style={{ color: 'var(--text-muted)' }}
          >
            <Clock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>{readingTime.label}</span>
            {isLongResponse && typeof readingProgress === 'number' && (
              <span className="opacity-75">· {activeProgressPercent}%</span>
            )}
          </span>
        ) : null}
      </div>

      {/* Integrated Subtle Horizontal Progress Bar for Long Responses */}
      {showIntegratedProgressBar && (
        <div
          role="progressbar"
          aria-label={isStreaming ? 'Response generation length progress' : 'Long response reading progress'}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={activeProgressPercent}
          className="mt-1.5 h-[2.5px] w-full rounded-full overflow-hidden"
          style={{ backgroundColor: 'var(--border-subtle)' }}
        >
          <motion.div
            className="h-full rounded-full"
            initial={false}
            animate={{ width: `${activeProgressPercent}%` }}
            transition={
              effectiveReducedMotion
                ? { duration: 0.01 }
                : { duration: isStreaming ? 0.16 : 0.2, ease: 'easeOut' }
            }
            style={{
              background:
                'linear-gradient(90deg, var(--accent-soft), var(--accent-primary))',
            }}
          />
        </div>
      )}

      {steps.length > 0 && (
        <div
          className="ultron-accordion-grid"
          data-open={expanded ? 'true' : 'false'}
          aria-hidden={!expanded}
        >
          <div className="ultron-accordion-inner">
            <div
              className="mt-2 rounded-xl border divide-y overflow-hidden ultron-glass"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              {steps.map((step, idx) => (
                <div key={`${step.role}-${idx}`} className="px-4 py-3 space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[12.5px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                      {step.role}
                    </span>
                    <span className="text-xs font-mono" style={{ color: 'var(--text-muted)' }}>
                      {step.model}
                    </span>
                  </div>
                  <p className="text-[13px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                    {step.summary}
                  </p>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
});
ThinkingBar.displayName = 'ThinkingBar';
