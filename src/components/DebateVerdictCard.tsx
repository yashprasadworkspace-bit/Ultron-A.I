import React, { useMemo, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  AlertTriangle,
  BookOpen,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  FileDown,
  GitBranch,
  RefreshCw,
  Scale,
  ShieldCheck,
  Square,
  ThumbsDown,
  ThumbsUp,
  Users,
  Volume2,
  Zap,
} from 'lucide-react';
import type { ChatMessage, CouncilMemberId, ThinkingStep } from '../types/ultron';
import { MarkdownRenderer } from './MarkdownRenderer';
import { CouncilBadge } from './CouncilBadges';
import { CouncilConsensusGraph } from './CouncilConsensusGraph';
import { GroundedCitationsBar } from './GroundedCitationsBar';
import { inferMemberId } from '../lib/voiceEngine';
import { estimateReadingTime } from '../lib/readingTime';
import { sanitizeDebateBubbleText } from '../lib/cleanText';
import {
  EASE_PANEL,
  TAB_SPRING,
  TACTILE_TAP,
  TACTILE_TRANSITION,
} from '../lib/motionPresets';

const MEMBER_STYLES: Record<
  CouncilMemberId,
  { bubbleBg: string; bubbleBorder: string; labelColor: string }
> = {
  logic: {
    bubbleBg: 'rgba(16, 185, 129, 0.085)',
    bubbleBorder: 'rgba(16, 185, 129, 0.28)',
    labelColor: '#10B981',
  },
  challenger: {
    bubbleBg: 'rgba(168, 85, 247, 0.09)',
    bubbleBorder: 'rgba(168, 85, 247, 0.30)',
    labelColor: '#A855F7',
  },
  verifier: {
    bubbleBg: 'rgba(6, 182, 212, 0.085)',
    bubbleBorder: 'rgba(6, 182, 212, 0.28)',
    labelColor: '#06B6D4',
  },
  judge: {
    bubbleBg: 'rgba(244, 63, 94, 0.08)',
    bubbleBorder: 'rgba(244, 63, 94, 0.28)',
    labelColor: '#F43F5E',
  },
  fast: {
    bubbleBg: 'rgba(56, 189, 248, 0.08)',
    bubbleBorder: 'rgba(56, 189, 248, 0.26)',
    labelColor: '#38BDF8',
  },
};

function getMemberStyle(id: CouncilMemberId) {
  return MEMBER_STYLES[id] || MEMBER_STYLES.fast;
}

type DebateTab = 'synthesis' | 'perspectives' | 'caveats';

interface DebateVerdictCardProps {
  message: ChatMessage;
  isStreaming: boolean;
  isCopied: boolean;
  isSpeakingThis: boolean;
  isSpeechPaused?: boolean;
  activeSpeakingSpeakerId: CouncilMemberId | null;
  onCopy: () => void;
  onSpeakToggle: () => void;
  onPauseResumeVoice?: () => void;
  onSpeakStep?: (step: ThinkingStep) => void;
  onDownloadPdf: () => void;
  onBranch?: () => void;
  onCreateStudyPack?: () => void;
  onRegenerate?: () => void;
  disableRegenerate?: boolean;
  feedbackKind?: 'sharp' | 'missed' | null;
  onRate?: (kind: 'sharp' | 'missed') => void;
  animateFooter?: boolean;
  reducedMotion?: boolean;
  showMentorCards?: boolean;
}

const FOOTER_CONTAINER_VARIANTS = {
  hidden: { opacity: 0 },
  visible: {
    opacity: 1,
    transition: { staggerChildren: 0.045, delayChildren: 0.03 },
  },
};

const FOOTER_ITEM_VARIANTS = {
  hidden: { opacity: 0, y: 6, scale: 0.96 },
  visible: {
    opacity: 1,
    y: 0,
    scale: 1,
    transition: { type: 'spring' as const, stiffness: 420, damping: 26 },
  },
};

interface PerspectiveGroup {
  memberId: CouncilMemberId;
  role: string;
  model: string;
  opening?: ThinkingStep;
  rebuttal?: ThinkingStep;
  fallbackUsed: boolean;
}

export const DebateVerdictCard: React.FC<DebateVerdictCardProps> = React.memo(
  ({
    message,
    isStreaming,
    isCopied,
    isSpeakingThis,
    isSpeechPaused = false,
    activeSpeakingSpeakerId,
    onCopy,
    onSpeakToggle,
    onPauseResumeVoice,
    onSpeakStep,
    onDownloadPdf,
    onBranch,
    onCreateStudyPack,
    onRegenerate,
    disableRegenerate = false,
    feedbackKind = null,
    onRate,
    animateFooter = false,
    reducedMotion = false,
    showMentorCards = true,
  }) => {
    const [activeTab, setActiveTab] = useState<DebateTab>('synthesis');
    const [highlightedRound, setHighlightedRound] = useState<'r1' | 'r2' | null>(null);
    const osReducedMotion = useReducedMotion();
    const effectiveReducedMotion = Boolean(reducedMotion || osReducedMotion);

    const steps = useMemo(() => message.thinkingSteps || [], [message.thinkingSteps]);
    const judgeStep = useMemo(
      () => steps.find((s) => (s.id || inferMemberId(s.role)) === 'judge'),
      [steps],
    );
    const councilSteps = useMemo(
      () => steps.filter((s) => (s.id || inferMemberId(s.role)) !== 'judge'),
      [steps],
    );

  const perspectives = useMemo<PerspectiveGroup[]>(() => {
    const order: CouncilMemberId[] = ['logic', 'challenger', 'verifier'];
    const map = new Map<CouncilMemberId, PerspectiveGroup>();

    for (const step of councilSteps) {
      const id = step.id || inferMemberId(step.role);
      const existing = map.get(id) || {
        memberId: id,
        role: step.role,
        model: step.model,
        fallbackUsed: false,
      };
      if (step.round === 2 || step.replyTo) {
        existing.rebuttal = step;
      } else if (!existing.opening) {
        existing.opening = step;
      } else {
        existing.rebuttal = step;
      }
      if (step.fallbackUsed) existing.fallbackUsed = true;
      existing.model = step.model || existing.model;
      map.set(id, existing);
    }

    return Array.from(map.values()).sort(
      (a, b) => order.indexOf(a.memberId) - order.indexOf(b.memberId),
    );
  }, [councilSteps]);

  const consensusInsights = useMemo(() => {
    const rebuttals = councilSteps.filter((s) => s.round === 2 || Boolean(s.replyTo));
    const challengerOpening = perspectives.find((p) => p.memberId === 'challenger')?.opening;
    const verifierOpening = perspectives.find((p) => p.memberId === 'verifier')?.opening;
    const fallbackSteps = steps.filter((s) => s.fallbackUsed);

    const caveats: { title: string; detail: string; speaker: string }[] = [];
    if (challengerOpening) {
      caveats.push({
        title: 'Primary Risk & Blind Spot Raised',
        detail: challengerOpening.summary,
        speaker: challengerOpening.role,
      });
    }
    for (const reb of rebuttals) {
      caveats.push({
        title: reb.replyTo ? `Cross-Talk Pushback (${reb.role} → ${reb.replyTo})` : `Round 2 Refinement (${reb.role})`,
        detail: reb.summary,
        speaker: reb.role,
      });
    }
    if (verifierOpening && caveats.length < 2) {
      caveats.push({
        title: 'Technical Constraint Verified',
        detail: verifierOpening.summary,
        speaker: verifierOpening.role,
      });
    }

    return {
      panelCount: perspectives.length,
      rebuttalCount: rebuttals.length,
      fallbackCount: fallbackSteps.length,
      caveats,
      consensusSummary:
        rebuttals.length > 0
          ? `${perspectives.length} specialists completed opening arguments and ${rebuttals.length} cross-talk checks before the Final Analyzer resolved disagreements.`
          : perspectives.length > 0
            ? `${perspectives.length} independent specialists weighed in before synthesis.`
            : 'Direct synthesis delivered by the Final Analyzer.',
    };
  }, [councilSteps, perspectives, steps]);

  const judgeSpeaking = isSpeakingThis && activeSpeakingSpeakerId === 'judge';
  const readingTime = useMemo(
    () => (isStreaming ? null : estimateReadingTime(message.content)),
    [isStreaming, message.content],
  );

  const tabs: { id: DebateTab; label: string; icon: React.ReactNode; count?: number }[] = [
    { id: 'synthesis', label: 'Final Synthesis', icon: <Scale className="w-3.5 h-3.5" /> },
    {
      id: 'perspectives',
      label: 'Model Perspectives',
      icon: <Users className="w-3.5 h-3.5" />,
      count: perspectives.length || undefined,
    },
    {
      id: 'caveats',
      label: 'Disagreements & Caveats',
      icon: <AlertTriangle className="w-3.5 h-3.5" />,
      count: consensusInsights.caveats.length || undefined,
    },
  ];

  return (
    <motion.div
      initial={effectiveReducedMotion ? false : { opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={effectiveReducedMotion ? { duration: 0.01 } : { duration: 0.26, ease: EASE_PANEL }}
      className="min-w-0 max-w-full rounded-2xl border overflow-hidden shadow-lg"
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderColor: judgeSpeaking ? 'rgba(244,63,94,0.6)' : 'var(--accent-border)',
        boxShadow: judgeSpeaking
          ? '0 0 28px -8px rgba(244,63,94,0.42)'
          : '0 10px 28px -18px rgba(0,0,0,0.65)',
      }}
    >
      {/* Header Bar */}
      <div
        className="px-4 py-3 border-b flex flex-wrap items-center justify-between gap-2"
        style={{
          backgroundColor: 'var(--accent-soft)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <CouncilBadge
            memberId="judge"
            size="md"
            active={(isStreaming && !message.content) || judgeSpeaking}
            showEqualizer={judgeSpeaking && !isSpeechPaused}
          />
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-[13.5px] font-bold tracking-tight" style={{ color: 'var(--text-primary)' }}>
                Final Analyzer · Ultron Verdict
              </span>
              {judgeStep?.fallbackUsed && (
                <span className="text-[10.5px] font-mono px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-400/25">
                  Auto-Fallback
                </span>
              )}
            </div>
            <div className="flex items-center gap-2 flex-wrap text-xs font-mono" style={{ color: 'var(--text-muted)' }}>
              <span className="truncate">
                {judgeStep?.model || 'Ultron Multi-Model Consensus Engine'}
              </span>
              {readingTime && (
                <>
                  <span aria-hidden="true">·</span>
                  <span
                    title={readingTime.tooltip}
                    aria-label={readingTime.tooltip}
                    className="inline-flex items-center gap-1 tabular-nums whitespace-nowrap shrink-0"
                  >
                    <Clock className="w-3 h-3 shrink-0" aria-hidden="true" />
                    <span>{readingTime.label}</span>
                  </span>
                </>
              )}
            </div>
          </div>
        </div>

        {/* Structured View Switcher */}
        <div
          className="inline-flex items-center gap-1 p-1 rounded-xl border max-w-full overflow-x-auto no-scrollbar"
          style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
          role="tablist"
          aria-label="Debate analysis views"
        >
          {tabs.map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setActiveTab(tab.id)}
                className="relative min-h-[34px] flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-medium whitespace-nowrap shrink-0 ultron-press cursor-pointer touch-manipulation"
                style={{ color: active ? 'var(--text-primary)' : 'var(--text-muted)' }}
              >
                {active && (
                  <motion.span
                    layoutId={`debate-tab-${message.id}`}
                    transition={effectiveReducedMotion ? { duration: 0.08 } : TAB_SPRING}
                    className="absolute inset-0 rounded-lg border"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      borderColor: 'var(--border-strong)',
                    }}
                  />
                )}
                <span className="relative z-10 flex items-center gap-1.5">
                  {tab.icon}
                  <span>{tab.label}</span>
                  {tab.count !== undefined && (
                    <span
                      className="text-[10.5px] font-mono px-1 rounded tabular-nums"
                      style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--text-muted)' }}
                    >
                      {tab.count}
                    </span>
                  )}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* 4-Model Council Consensus Strength Graph */}
      <CouncilConsensusGraph
        steps={steps}
        verdictContent={message.content}
        isStreaming={isStreaming}
        onInspectModel={(memberId) =>
          setActiveTab(memberId === 'judge' ? 'synthesis' : 'perspectives')
        }
      />

      {/* Interactive Debate Round Jump Pills */}
      {perspectives.length > 0 && (
        <div
          className="px-4 py-2.5 border-b flex items-center gap-2 overflow-x-auto no-scrollbar"
          style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-canvas)' }}
          aria-label="Debate round quick navigation"
        >
          <span
            className="text-[11px] font-mono uppercase tracking-wider shrink-0 pr-0.5 select-none"
            style={{ color: 'var(--text-muted)' }}
          >
            Jump
          </span>
          <button
            type="button"
            onClick={() => {
              setHighlightedRound(null);
              setActiveTab('synthesis');
            }}
            className="min-h-[30px] px-3 py-0.5 rounded-full border text-xs font-medium whitespace-nowrap shrink-0 ultron-press cursor-pointer touch-manipulation"
            style={{
              backgroundColor: activeTab === 'synthesis' ? 'var(--accent-soft)' : 'var(--bg-elevated)',
              borderColor: activeTab === 'synthesis' ? 'var(--accent-border)' : 'var(--border-subtle)',
              color: activeTab === 'synthesis' ? 'var(--text-primary)' : 'var(--text-secondary)',
            }}
          >
            Final Verdict
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveTab('perspectives');
              setHighlightedRound('r1');
            }}
            className="min-h-[30px] px-3 py-0.5 rounded-full border text-xs font-medium whitespace-nowrap shrink-0 ultron-press cursor-pointer touch-manipulation"
            style={{
              backgroundColor:
                activeTab === 'perspectives' && highlightedRound === 'r1'
                  ? 'var(--accent-soft)'
                  : 'var(--bg-elevated)',
              borderColor:
                activeTab === 'perspectives' && highlightedRound === 'r1'
                  ? 'var(--accent-border)'
                  : 'var(--border-subtle)',
              color:
                activeTab === 'perspectives' && highlightedRound === 'r1'
                  ? 'var(--text-primary)'
                  : 'var(--text-secondary)',
            }}
          >
            Round 1 · Opening ({perspectives.filter((p) => p.opening).length})
          </button>
          {consensusInsights.rebuttalCount > 0 && (
            <button
              type="button"
              onClick={() => {
                setActiveTab('perspectives');
                setHighlightedRound('r2');
              }}
              className="min-h-[30px] px-3 py-0.5 rounded-full border text-xs font-medium whitespace-nowrap shrink-0 ultron-press cursor-pointer touch-manipulation"
              style={{
                backgroundColor:
                  activeTab === 'perspectives' && highlightedRound === 'r2'
                    ? 'var(--accent-soft)'
                    : 'var(--bg-elevated)',
                borderColor:
                  activeTab === 'perspectives' && highlightedRound === 'r2'
                    ? 'var(--accent-border)'
                    : 'var(--border-subtle)',
                color:
                  activeTab === 'perspectives' && highlightedRound === 'r2'
                    ? 'var(--text-primary)'
                    : 'var(--text-secondary)',
              }}
            >
              Round 2 · Cross-Talk ({consensusInsights.rebuttalCount})
            </button>
          )}
          {consensusInsights.caveats.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setHighlightedRound(null);
                setActiveTab('caveats');
              }}
              className="min-h-[30px] px-3 py-0.5 rounded-full border text-xs font-medium whitespace-nowrap shrink-0 ultron-press cursor-pointer touch-manipulation"
              style={{
                backgroundColor: activeTab === 'caveats' ? 'var(--accent-soft)' : 'var(--bg-elevated)',
                borderColor: activeTab === 'caveats' ? 'var(--accent-border)' : 'var(--border-subtle)',
                color: activeTab === 'caveats' ? 'var(--text-primary)' : 'var(--text-secondary)',
              }}
            >
              Tensions & Caveats ({consensusInsights.caveats.length})
            </button>
          )}
        </div>
      )}

      {/* Tab Content */}
      <div className="px-4 sm:px-5 py-4 sm:py-5 min-w-0">
        <AnimatePresence mode="wait" initial={false}>
          {activeTab === 'synthesis' && (
            <motion.div
              key="synthesis"
              initial={effectiveReducedMotion ? false : { opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={effectiveReducedMotion ? undefined : { opacity: 0, y: -4 }}
              transition={{ duration: effectiveReducedMotion ? 0.01 : 0.2, ease: EASE_PANEL }}
              className="min-w-0"
            >
              {message.content ? (
                <>
                  <MarkdownRenderer
                    content={message.content}
                    isStreaming={isStreaming}
                    justFinished={animateFooter}
                    reducedMotion={effectiveReducedMotion}
                    showMentorCards={showMentorCards}
                  />
                  <GroundedCitationsBar
                    citations={message.citations}
                    groundingRequested={message.groundingRequested}
                    groundingUsed={message.groundingUsed}
                    groundingUnavailable={message.groundingUnavailable}
                    judgeGroundingUnavailable={message.judgeGroundingUnavailable}
                    groundingNotice={message.groundingNotice}
                    researchReport={message.researchReport}
                    attachmentReport={message.attachmentReport}
                  />
                </>
              ) : isStreaming ? (
                <div className="space-y-2.5 py-1" aria-label="Synthesizing verdict">
                  <div className="h-3.5 w-3/4 rounded-md ultron-shimmer" />
                  <div className="h-3.5 w-full rounded-md ultron-shimmer" />
                  <div className="h-3.5 w-5/6 rounded-md ultron-shimmer" />
                </div>
              ) : null}
            </motion.div>
          )}

          {activeTab === 'perspectives' && (
            <motion.div
              key="perspectives"
              initial={effectiveReducedMotion ? false : { opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={effectiveReducedMotion ? undefined : { opacity: 0, y: -4 }}
              transition={{ duration: effectiveReducedMotion ? 0.01 : 0.2, ease: EASE_PANEL }}
              className="grid grid-cols-1 gap-3.5 min-w-0"
            >
              {perspectives.length === 0 ? (
                <p className="text-[13.5px]" style={{ color: 'var(--text-muted)' }}>
                  Individual specialist perspectives are still arriving or were skipped via direct fallback.
                </p>
              ) : (
                perspectives.map((p) => {
                  const style = getMemberStyle(p.memberId);
                  return (
                    <div
                      key={p.memberId}
                      className="rounded-xl border p-4 space-y-3"
                      style={{
                        backgroundColor: style.bubbleBg,
                        borderColor: style.bubbleBorder,
                      }}
                    >
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <div className="flex items-center gap-2.5">
                          <CouncilBadge memberId={p.memberId} size="sm" />
                          <div>
                            <div className="text-[13px] font-semibold" style={{ color: style.labelColor }}>
                              {p.role}
                            </div>
                            <div className="text-xs font-mono" style={{ color: 'var(--text-muted)' }}>
                              {p.model}
                            </div>
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5">
                          {p.fallbackUsed && (
                            <span className="text-[10.5px] font-mono px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-400/25">
                              Fallback
                            </span>
                          )}
                          {onSpeakStep && p.opening && (
                            <button
                              type="button"
                              onClick={() => onSpeakStep(p.opening!)}
                              className="min-h-[32px] inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs font-medium ultron-press cursor-pointer touch-manipulation"
                              style={{
                                borderColor: 'var(--border-subtle)',
                                color: 'var(--text-secondary)',
                                backgroundColor: 'var(--bg-canvas)',
                              }}
                              title={`Listen to ${p.role}`}
                            >
                              <Volume2 className="w-3.5 h-3.5" />
                              <span>Listen</span>
                            </button>
                          )}
                        </div>
                      </div>

                      {p.opening && (
                        <div
                          className={`rounded-lg transition-colors ${
                            highlightedRound === 'r1' ? 'p-2.5 -mx-2' : ''
                          }`}
                          style={
                            highlightedRound === 'r1'
                              ? { backgroundColor: 'var(--accent-soft)' }
                              : undefined
                          }
                        >
                          <div className="text-[11px] font-mono uppercase tracking-wider mb-1" style={{ color: 'var(--text-muted)' }}>
                            Round 1 · Opening Position
                          </div>
                          <p className="text-[13.5px] leading-relaxed" style={{ color: 'var(--text-primary)' }}>
                            {sanitizeDebateBubbleText(p.opening.summary)}
                          </p>
                        </div>
                      )}

                      {p.rebuttal && (
                        <div
                          className={`pt-2.5 border-t rounded-lg transition-colors ${
                            highlightedRound === 'r2' ? 'p-2.5 -mx-2' : ''
                          }`}
                          style={{
                            borderColor: 'var(--border-subtle)',
                            backgroundColor: highlightedRound === 'r2' ? 'var(--accent-soft)' : undefined,
                          }}
                        >
                          <div className="text-[11px] font-mono uppercase tracking-wider mb-1" style={{ color: style.labelColor }}>
                            Round 2 · Cross-Talk {p.rebuttal.replyTo ? `→ ${p.rebuttal.replyTo}` : ''}
                          </div>
                          <p className="text-[13px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                            {sanitizeDebateBubbleText(p.rebuttal.summary)}
                          </p>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </motion.div>
          )}

          {activeTab === 'caveats' && (
            <motion.div
              key="caveats"
              initial={effectiveReducedMotion ? false : { opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={effectiveReducedMotion ? undefined : { opacity: 0, y: -4 }}
              transition={{ duration: effectiveReducedMotion ? 0.01 : 0.2, ease: EASE_PANEL }}
              className="space-y-3 min-w-0"
            >
              {/* Consensus Verifier Banner */}
              <div
                className="rounded-xl border p-4 flex items-start gap-3"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)',
                }}
              >
                <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5 text-emerald-400" />
                <div className="space-y-1 text-[13px]">
                  <div className="font-semibold flex items-center gap-2 flex-wrap" style={{ color: 'var(--text-primary)' }}>
                    <span>Consensus Verifier Summary</span>
                    <span className="text-xs font-mono px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-400/25">
                      {consensusInsights.panelCount} Specialists · {consensusInsights.rebuttalCount} Rebuttals
                    </span>
                    {consensusInsights.fallbackCount > 0 && (
                      <span className="text-xs font-mono px-2 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-400/25">
                        {consensusInsights.fallbackCount} Failover Step{consensusInsights.fallbackCount > 1 ? 's' : ''}
                      </span>
                    )}
                  </div>
                  <p style={{ color: 'var(--text-secondary)' }}>{consensusInsights.consensusSummary}</p>
                </div>
              </div>

              {consensusInsights.caveats.length === 0 ? (
                <div className="flex items-center gap-2 text-[13px] py-2" style={{ color: 'var(--text-muted)' }}>
                  <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                  <span>No major unresolved tensions were logged across the debate turns.</span>
                </div>
              ) : (
                <div className="space-y-2.5">
                  {consensusInsights.caveats.map((item, idx) => (
                    <div
                      key={`${item.title}-${idx}`}
                      className="rounded-xl border p-3.5"
                      style={{
                        backgroundColor: 'var(--bg-canvas)',
                        borderColor: 'var(--border-subtle)',
                      }}
                    >
                      <div className="flex items-center justify-between gap-2 mb-1">
                        <span className="text-[13px] font-semibold flex items-center gap-1.5" style={{ color: 'var(--text-primary)' }}>
                          <Zap className="w-3.5 h-3.5 text-amber-400" />
                          {item.title}
                        </span>
                        <span className="text-xs font-mono" style={{ color: 'var(--text-muted)' }}>
                          {item.speaker}
                        </span>
                      </div>
                      <p className="text-[13px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                        {sanitizeDebateBubbleText(item.detail)}
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* Footer Actions — Smooth staggered choreography after streaming finishes */}
      {!isStreaming && message.content && (
        <motion.div
          variants={FOOTER_CONTAINER_VARIANTS}
          initial={animateFooter && !effectiveReducedMotion ? 'hidden' : false}
          animate="visible"
          className="px-4 py-3 border-t flex flex-wrap items-center gap-2"
          style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-canvas)' }}
        >
          <motion.button
            variants={FOOTER_ITEM_VARIANTS}
            whileHover={effectiveReducedMotion ? undefined : { y: -1, scale: 1.02 }}
            whileTap={effectiveReducedMotion ? undefined : TACTILE_TAP}
            transition={TACTILE_TRANSITION}
            type="button"
            onClick={onCopy}
            className="min-h-[36px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer touch-manipulation"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-secondary)',
            }}
          >
            {isCopied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
            {isCopied ? 'Copied' : 'Copy Verdict'}
          </motion.button>

          <motion.button
            variants={FOOTER_ITEM_VARIANTS}
            whileHover={effectiveReducedMotion ? undefined : { y: -1, scale: 1.02 }}
            whileTap={effectiveReducedMotion ? undefined : TACTILE_TAP}
            transition={TACTILE_TRANSITION}
            type="button"
            onClick={onSpeakToggle}
            className="min-h-[36px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer touch-manipulation"
            style={{
              backgroundColor: isSpeakingThis ? 'var(--accent-soft)' : 'var(--bg-surface)',
              borderColor: isSpeakingThis ? 'var(--accent-border)' : 'var(--border-subtle)',
              color: isSpeakingThis ? 'var(--accent-primary)' : 'var(--text-secondary)',
            }}
          >
            {isSpeakingThis ? <Square className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
            {isSpeakingThis ? 'Stop Voice' : 'Listen (Debate & Verdict)'}
          </motion.button>

          {isSpeakingThis && onPauseResumeVoice && (
            <motion.button
              variants={FOOTER_ITEM_VARIANTS}
              whileHover={effectiveReducedMotion ? undefined : { y: -1, scale: 1.02 }}
              whileTap={effectiveReducedMotion ? undefined : TACTILE_TAP}
              transition={TACTILE_TRANSITION}
              type="button"
              onClick={onPauseResumeVoice}
              className="min-h-[36px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer touch-manipulation"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--accent-border)',
                color: 'var(--text-primary)',
              }}
            >
              <span>{isSpeechPaused ? 'Resume Voice' : 'Pause Voice'}</span>
            </motion.button>
          )}

          {onRegenerate && (
            <motion.button
              variants={FOOTER_ITEM_VARIANTS}
              whileHover={effectiveReducedMotion || disableRegenerate ? undefined : { y: -1, scale: 1.02 }}
              whileTap={effectiveReducedMotion || disableRegenerate ? undefined : TACTILE_TAP}
              transition={TACTILE_TRANSITION}
              type="button"
              disabled={disableRegenerate}
              onClick={onRegenerate}
              className="min-h-[36px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer touch-manipulation disabled:opacity-45 disabled:cursor-not-allowed"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-secondary)',
              }}
              title="Run this council debate again"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Regenerate
            </motion.button>
          )}

          {onBranch && (
            <motion.button
              variants={FOOTER_ITEM_VARIANTS}
              whileHover={effectiveReducedMotion ? undefined : { y: -1, scale: 1.02 }}
              whileTap={effectiveReducedMotion ? undefined : TACTILE_TAP}
              transition={TACTILE_TRANSITION}
              type="button"
              onClick={onBranch}
              className="min-h-[36px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer touch-manipulation"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-secondary)',
              }}
            >
              <GitBranch className="w-3.5 h-3.5" />
              Branch Thread
            </motion.button>
          )}

          {onCreateStudyPack && (
            <motion.button
              variants={FOOTER_ITEM_VARIANTS}
              whileHover={effectiveReducedMotion ? undefined : { y: -1, scale: 1.02 }}
              whileTap={effectiveReducedMotion ? undefined : TACTILE_TAP}
              transition={TACTILE_TRANSITION}
              type="button"
              onClick={onCreateStudyPack}
              className="min-h-[36px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer touch-manipulation"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-secondary)',
              }}
            >
              <BookOpen className="w-3.5 h-3.5" />
              Study Pack
            </motion.button>
          )}

          {onRate && (
            <>
              <motion.button
                variants={FOOTER_ITEM_VARIANTS}
                whileHover={effectiveReducedMotion ? undefined : { y: -1, scale: 1.02 }}
                whileTap={effectiveReducedMotion ? undefined : TACTILE_TAP}
                transition={TACTILE_TRANSITION}
                type="button"
                onClick={() => onRate('sharp')}
                aria-pressed={feedbackKind === 'sharp'}
                title="Helpful verdict — reinforce this quality"
                className="min-h-[36px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer touch-manipulation"
                style={{
                  backgroundColor: feedbackKind === 'sharp' ? 'var(--accent-soft)' : 'var(--bg-surface)',
                  borderColor: feedbackKind === 'sharp' ? 'var(--accent-border)' : 'var(--border-subtle)',
                  color: feedbackKind === 'sharp' ? 'var(--accent-primary)' : 'var(--text-secondary)',
                }}
              >
                <ThumbsUp className="w-3.5 h-3.5" />
                Helpful
              </motion.button>

              <motion.button
                variants={FOOTER_ITEM_VARIANTS}
                whileHover={effectiveReducedMotion ? undefined : { y: -1, scale: 1.02 }}
                whileTap={effectiveReducedMotion ? undefined : TACTILE_TAP}
                transition={TACTILE_TRANSITION}
                type="button"
                onClick={() => onRate('missed')}
                aria-pressed={feedbackKind === 'missed'}
                title="Missed the mark — mark for improvement"
                className="min-h-[36px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer touch-manipulation"
                style={{
                  backgroundColor:
                    feedbackKind === 'missed' ? 'rgba(244, 63, 94, 0.12)' : 'var(--bg-surface)',
                  borderColor:
                    feedbackKind === 'missed' ? 'rgba(244, 63, 94, 0.35)' : 'var(--border-subtle)',
                  color: feedbackKind === 'missed' ? '#fb7185' : 'var(--text-secondary)',
                }}
              >
                <ThumbsDown className="w-3.5 h-3.5" />
                Missed
              </motion.button>
            </>
          )}

          {message.pdfRequested && (
            <motion.button
              variants={FOOTER_ITEM_VARIANTS}
              whileHover={effectiveReducedMotion ? undefined : { y: -1, scale: 1.02 }}
              whileTap={effectiveReducedMotion ? undefined : TACTILE_TAP}
              transition={TACTILE_TRANSITION}
              type="button"
              onClick={onDownloadPdf}
              className="min-h-[36px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer touch-manipulation"
              style={{
                backgroundColor: 'var(--accent-soft)',
                borderColor: 'var(--accent-border)',
                color: 'var(--text-primary)',
              }}
            >
              <FileDown className="w-3.5 h-3.5" />
              Download PDF
            </motion.button>
          )}
        </motion.div>
      )}
    </motion.div>
  );
  },
);
DebateVerdictCard.displayName = 'DebateVerdictCard';
