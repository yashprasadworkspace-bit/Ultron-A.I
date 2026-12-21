import React, { useMemo, useState } from 'react';
import { motion } from 'motion/react';
import { ChevronDown, ChevronUp, Network } from 'lucide-react';
import type { CouncilMemberId, ThinkingStep } from '../types/ultron';
import { inferMemberId } from '../lib/voiceEngine';
import { EASE_OUT_EXPO } from '../lib/motionPresets';

interface CouncilConsensusGraphProps {
  steps: ThinkingStep[];
  verdictContent: string;
  isStreaming: boolean;
  onInspectModel?: (memberId: CouncilMemberId) => void;
}

type FourCouncilId = 'logic' | 'challenger' | 'verifier' | 'judge';

interface CouncilNodeMetric {
  id: FourCouncilId;
  shortLabel: string;
  role: string;
  model: string;
  color: string;
  softBg: string;
  borderColor: string;
  score: number; // 0..100
  active: boolean;
  hasRebuttal: boolean;
  fallbackUsed: boolean;
  stanceLabel: string;
  sharedTerms: number;
  x: number;
  y: number;
}

interface CrossTalkEdge {
  from: FourCouncilId;
  to: FourCouncilId;
}

const COUNCIL_META: Record<
  FourCouncilId,
  {
    shortLabel: string;
    defaultRole: string;
    color: string;
    softBg: string;
    borderColor: string;
    x: number;
    y: number;
  }
> = {
  logic: {
    shortLabel: 'Logic',
    defaultRole: 'Logic Checker',
    color: '#10B981',
    softBg: 'rgba(16, 185, 129, 0.14)',
    borderColor: 'rgba(16, 185, 129, 0.36)',
    x: 42,
    y: 38,
  },
  challenger: {
    shortLabel: 'Challenger',
    defaultRole: 'Critical Challenger',
    color: '#A855F7',
    softBg: 'rgba(168, 85, 247, 0.14)',
    borderColor: 'rgba(168, 85, 247, 0.36)',
    x: 168,
    y: 38,
  },
  verifier: {
    shortLabel: 'Verifier',
    defaultRole: 'Fact & Code Verifier',
    color: '#06B6D4',
    softBg: 'rgba(6, 182, 212, 0.14)',
    borderColor: 'rgba(6, 182, 212, 0.36)',
    x: 42,
    y: 140,
  },
  judge: {
    shortLabel: 'Judge',
    defaultRole: 'Final Analyzer',
    color: '#F43F5E',
    softBg: 'rgba(244, 63, 94, 0.14)',
    borderColor: 'rgba(244, 63, 94, 0.36)',
    x: 168,
    y: 140,
  },
};

const STOP_WORDS = new Set([
  'that', 'this', 'with', 'from', 'have', 'were', 'been', 'will', 'would',
  'could', 'should', 'about', 'into', 'their', 'there', 'which', 'while',
  'where', 'when', 'what', 'then', 'than', 'them', 'they', 'your', 'more',
  'most', 'some', 'such', 'only', 'also', 'very', 'just', 'over', 'each',
  'both', 'does', 'done', 'make', 'made', 'well', 'much', 'many', 'here',
  'need', 'used', 'using', 'based', 'between', 'through', 'because', 'after',
  'before', 'under', 'first', 'second', 'final', 'step', 'model', 'answer',
]);

const CONVERGENCE_CUES = [
  'agree', 'agrees', 'aligned', 'confirm', 'confirms', 'confirmed', 'valid',
  'validated', 'correct', 'accurate', 'verified', 'consistent', 'solid',
  'sound', 'support', 'supports', 'consensus', 'unified', 'resolved', 'strong',
];

const TENSION_CUES = [
  'however', 'disagree', 'risk', 'risks', 'caveat', 'caveats', 'flaw',
  'missing', 'blind spot', 'edge case', 'trade-off', 'tradeoff', 'caution',
  'warning', 'contradict', 'concern', 'bottleneck', 'limitation', 'pushback',
];

function extractTokens(text: string): Set<string> {
  const words = text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 4 && !STOP_WORDS.has(w));
  return new Set(words);
}

function countCueHits(text: string, cues: string[]): number {
  const lower = text.toLowerCase();
  let hits = 0;
  for (const cue of cues) {
    if (lower.includes(cue)) hits += 1;
  }
  return hits;
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.round(val)));
}

function resolveFourCouncilId(step: ThinkingStep): FourCouncilId {
  const raw = step.id || inferMemberId(step.role);
  if (raw === 'logic' || raw === 'challenger' || raw === 'verifier' || raw === 'judge') {
    return raw;
  }
  return 'judge';
}

function inferReplyTarget(replyTo?: string): FourCouncilId | null {
  if (!replyTo) return null;
  const lower = replyTo.toLowerCase();
  if (lower.includes('logic')) return 'logic';
  if (lower.includes('challenger') || lower.includes('critical')) return 'challenger';
  if (lower.includes('verif') || lower.includes('fact')) return 'verifier';
  if (lower.includes('judge') || lower.includes('ultron') || lower.includes('synth')) return 'judge';
  return null;
}

export const CouncilConsensusGraph: React.FC<CouncilConsensusGraphProps> = ({
  steps,
  verdictContent,
  isStreaming,
  onInspectModel,
}) => {
  const [expanded, setExpanded] = useState(true);
  const [hoveredId, setHoveredId] = useState<FourCouncilId | null>(null);

  const analysis = useMemo(() => {
    const order: FourCouncilId[] = ['logic', 'challenger', 'verifier', 'judge'];
    const grouped: Record<FourCouncilId, ThinkingStep[]> = {
      logic: [],
      challenger: [],
      verifier: [],
      judge: [],
    };

    for (const step of steps) {
      grouped[resolveFourCouncilId(step)].push(step);
    }

    const verdictTokens = extractTokens(verdictContent || '');
    const peerTokenSets: Record<FourCouncilId, Set<string>> = {
      logic: extractTokens(grouped.logic.map((s) => s.summary).join(' ')),
      challenger: extractTokens(grouped.challenger.map((s) => s.summary).join(' ')),
      verifier: extractTokens(grouped.verifier.map((s) => s.summary).join(' ')),
      judge: extractTokens(
        [...grouped.judge.map((s) => s.summary), verdictContent || ''].join(' '),
      ),
    };

    // Collect cross-talk links from Round 2 replyTo references
    const crossTalkEdges: CrossTalkEdge[] = [];
    const seenEdges = new Set<string>();
    for (const step of steps) {
      if (step.replyTo) {
        const from = resolveFourCouncilId(step);
        const to = inferReplyTarget(step.replyTo);
        if (to && to !== from) {
          const edgeKey = [from, to].sort().join(':');
          if (!seenEdges.has(edgeKey)) {
            seenEdges.add(edgeKey);
            crossTalkEdges.push({ from, to });
          }
        }
      }
    }

    // Measure concepts shared by at least 2 distinct council models
    const termFreq = new Map<string, number>();
    for (const id of order) {
      for (const tok of peerTokenSets[id]) {
        termFreq.set(tok, (termFreq.get(tok) || 0) + 1);
      }
    }
    let sharedConceptCount = 0;
    for (const count of termFreq.values()) {
      if (count >= 2) sharedConceptCount += 1;
    }

    const nodes: CouncilNodeMetric[] = order.map((id) => {
      const meta = COUNCIL_META[id];
      const memberSteps = grouped[id];
      const hasJudgeVerdict = id === 'judge' && Boolean(verdictContent?.trim());
      const active = memberSteps.length > 0 || hasJudgeVerdict;
      const hasRebuttal = memberSteps.some((s) => s.round === 2 || Boolean(s.replyTo));
      const fallbackUsed = memberSteps.some((s) => Boolean(s.fallbackUsed));
      const combinedText = memberSteps.map((s) => s.summary).join(' ');
      const tokens = peerTokenSets[id];

      if (!active) {
        return {
          id,
          shortLabel: meta.shortLabel,
          role: meta.defaultRole,
          model: isStreaming ? 'Awaiting turn…' : 'Not invoked',
          color: meta.color,
          softBg: meta.softBg,
          borderColor: meta.borderColor,
          score: 0,
          active: false,
          hasRebuttal: false,
          fallbackUsed: false,
          stanceLabel: isStreaming ? 'Reasoning' : 'Skipped',
          sharedTerms: 0,
          x: meta.x,
          y: meta.y,
        };
      }

      // Overlap with final verdict tokens (or peer tokens for judge)
      let overlapCount = 0;
      const comparePool =
        id === 'judge'
          ? new Set([
              ...peerTokenSets.logic,
              ...peerTokenSets.challenger,
              ...peerTokenSets.verifier,
            ])
          : verdictTokens;

      for (const tok of tokens) {
        if (comparePool.has(tok)) overlapCount += 1;
      }

      const denom = Math.max(1, Math.min(tokens.size, 18));
      const overlapRatio = Math.min(1, overlapCount / denom);

      const convergenceHits = countCueHits(combinedText, CONVERGENCE_CUES);
      const tensionHits = countCueHits(combinedText, TENSION_CUES);

      // Compute deterministic consensus alignment score (0-100)
      let score = 58 + overlapRatio * 28;
      if (hasRebuttal) score += 7;
      if (combinedText.length >= 120) score += 4;
      score += Math.min(8, convergenceHits * 3);
      score -= Math.min(14, tensionHits * 3.5);
      if (id === 'challenger' && tensionHits > 0 && !hasRebuttal) {
        // Challenger naturally stress-tests; reflect healthy critical tension
        score -= 4;
      }
      if (id === 'judge' && hasJudgeVerdict) {
        const activeSpecialists = (['logic', 'challenger', 'verifier'] as const).filter(
          (sid) => grouped[sid].length > 0,
        ).length;
        score = Math.max(score, 66 + activeSpecialists * 6 + overlapRatio * 14);
      }
      if (fallbackUsed) score -= 8;

      const clampedScore = clamp(score, 32, 98);

      let stanceLabel = 'Aligned';
      if (fallbackUsed) {
        stanceLabel = 'Failover';
      } else if (hasRebuttal && clampedScore >= 78) {
        stanceLabel = 'Resolved';
      } else if (id === 'challenger' && tensionHits >= 2 && clampedScore < 76) {
        stanceLabel = 'Stress-Tested';
      } else if (clampedScore >= 82) {
        stanceLabel = 'Strong Align';
      } else if (clampedScore >= 66) {
        stanceLabel = 'Aligned';
      } else {
        stanceLabel = 'Caveated';
      }

      const latestStep = memberSteps[memberSteps.length - 1];
      return {
        id,
        shortLabel: meta.shortLabel,
        role: latestStep?.role || meta.defaultRole,
        model: latestStep?.model || (id === 'judge' ? 'Ultron Consensus Engine' : 'Council Specialist'),
        color: meta.color,
        softBg: meta.softBg,
        borderColor: meta.borderColor,
        score: clampedScore,
        active: true,
        hasRebuttal,
        fallbackUsed,
        stanceLabel,
        sharedTerms: overlapCount,
        x: meta.x,
        y: meta.y,
      };
    });

    const activeNodes = nodes.filter((n) => n.active);
    const activeCount = activeNodes.length;
    const rebuttalCount = steps.filter((s) => s.round === 2 || Boolean(s.replyTo)).length;

    const avgScore =
      activeCount > 0
        ? activeNodes.reduce((sum, n) => sum + n.score, 0) / activeCount
        : 0;

    // Slight participation factor so 4/4 active models can reach peak consensus strength
    const participationScale = activeCount === 4 ? 1 : activeCount === 3 ? 0.94 : activeCount === 2 ? 0.85 : 0.72;
    const overallScore = activeCount > 0 ? clamp(avgScore * participationScale, 0, 99) : 0;

    let tierLabel = 'Forming Consensus';
    let tierColor = '#94A3B8';
    if (activeCount === 0) {
      tierLabel = isStreaming ? 'Gathering Council…' : 'Direct Verdict';
    } else if (overallScore >= 82) {
      tierLabel = 'Strong Consensus';
      tierColor = '#10B981';
    } else if (overallScore >= 66) {
      tierLabel = 'Aligned with Caveats';
      tierColor = '#06B6D4';
    } else if (overallScore >= 50) {
      tierLabel = 'Balanced Tension';
      tierColor = '#F59E0B';
    } else {
      tierLabel = 'Divergent Views';
      tierColor = '#F43F5E';
    }

    return {
      nodes,
      activeCount,
      rebuttalCount,
      sharedConceptCount,
      crossTalkEdges,
      overallScore,
      tierLabel,
      tierColor,
    };
  }, [steps, verdictContent, isStreaming]);

  const cx = 105;
  const cy = 89;
  const ringRadius = 26;
  const ringCircumference = 2 * Math.PI * ringRadius;
  const ringOffset = ringCircumference * (1 - analysis.overallScore / 100);

  return (
    <div
      className="border-b"
      style={{
        borderColor: 'var(--border-subtle)',
        backgroundColor: 'var(--bg-elevated)',
      }}
    >
      {/* Compact Header Strip */}
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        aria-expanded={expanded}
        className="w-full px-4 py-2.5 flex items-center justify-between gap-3 text-left transition-colors hover:bg-white/[0.02] cursor-pointer"
      >
        <div className="flex items-center gap-2.5 min-w-0 flex-wrap">
          <span
            className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold"
            style={{ color: 'var(--text-primary)' }}
          >
            <Network className="w-3.5 h-3.5 shrink-0" style={{ color: analysis.tierColor }} />
            <span>Council Consensus Graph</span>
          </span>

          <span
            className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md border text-[10.5px] font-mono tabular-nums font-medium"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              borderColor: 'var(--border-subtle)',
              color: analysis.tierColor,
            }}
          >
            <span
              className="w-1.5 h-1.5 rounded-full shrink-0"
              style={{ backgroundColor: analysis.tierColor }}
            />
            <span>
              {analysis.overallScore}% · {analysis.tierLabel}
            </span>
          </span>

          <span
            className="text-[10.5px] font-mono hidden sm:inline"
            style={{ color: 'var(--text-muted)' }}
          >
            {analysis.activeCount}/4 models
            {analysis.rebuttalCount > 0 ? ` · ${analysis.rebuttalCount} cross-talk` : ''}
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {/* Mini 4-bar sparkline preview when collapsed */}
          {!expanded && (
            <div className="flex items-end gap-1 h-4" aria-hidden="true">
              {analysis.nodes.map((node) => (
                <span
                  key={node.id}
                  className="w-1.5 rounded-full transition-all"
                  style={{
                    height: `${Math.max(22, node.score)}%`,
                    backgroundColor: node.active ? node.color : 'var(--border-strong)',
                    opacity: node.active ? 0.9 : 0.35,
                  }}
                />
              ))}
            </div>
          )}
          <span
            className="inline-flex items-center gap-1 text-[10.5px] font-medium"
            style={{ color: 'var(--text-muted)' }}
          >
            <span className="hidden sm:inline">{expanded ? 'Hide graph' : 'Show graph'}</span>
            {expanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          </span>
        </div>
      </button>

      {/* Expandable Visual Graph Panel */}
      {expanded && (
        <div
          className="px-4 pb-3.5 pt-1 grid grid-cols-1 md:grid-cols-[216px_1fr] gap-4 items-center"
          role="region"
          aria-label="4-model council consensus strength visualization"
        >
          {/* Left: 4-Node Radial Consensus Topology SVG */}
          <div
            className="rounded-xl border p-2 flex flex-col items-center justify-center relative"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <svg
              viewBox="0 0 210 178"
              className="w-full max-w-[210px] h-auto select-none overflow-visible"
              role="img"
              aria-label={`4-model council consensus strength ${analysis.overallScore} percent: ${analysis.tierLabel}`}
            >
              {/* Concentric reference rings */}
              <circle
                cx={cx}
                cy={cy}
                r={68}
                fill="none"
                stroke="var(--border-subtle)"
                strokeWidth="1"
                strokeDasharray="3 4"
              />
              <circle
                cx={cx}
                cy={cy}
                r={46}
                fill="none"
                stroke="var(--border-subtle)"
                strokeWidth="1"
                strokeDasharray="2 4"
                opacity="0.7"
              />

              {/* Peer-to-peer Round 2 Cross-Talk links */}
              {analysis.crossTalkEdges.map((edge) => {
                const a = analysis.nodes.find((n) => n.id === edge.from);
                const b = analysis.nodes.find((n) => n.id === edge.to);
                if (!a || !b) return null;
                const emphasized = hoveredId === edge.from || hoveredId === edge.to;
                return (
                  <line
                    key={`${edge.from}-${edge.to}`}
                    x1={a.x}
                    y1={a.y}
                    x2={b.x}
                    y2={b.y}
                    stroke="var(--accent-primary)"
                    strokeWidth={emphasized ? 1.75 : 1.1}
                    strokeDasharray="3 3"
                    opacity={emphasized ? 0.8 : 0.32}
                  />
                );
              })}

              {/* Weighted Consensus Spokes from each Council Model to Central Verdict Hub */}
              {analysis.nodes.map((node) => {
                const isHovered = hoveredId === node.id;
                const isDimmed = hoveredId !== null && hoveredId !== node.id;
                const weight = node.active ? 1.2 + (node.score / 100) * 2.4 : 1;
                const opacity = !node.active
                  ? 0.2
                  : isHovered
                    ? 0.95
                    : isDimmed
                      ? 0.22
                      : 0.42 + (node.score / 100) * 0.45;

                return (
                  <motion.line
                    key={`spoke-${node.id}`}
                    x1={node.x}
                    y1={node.y}
                    x2={cx}
                    y2={cy}
                    stroke={node.active ? node.color : 'var(--border-strong)'}
                    strokeWidth={isHovered ? weight + 0.8 : weight}
                    strokeLinecap="round"
                    strokeDasharray={node.active ? undefined : '3 3'}
                    initial={{ pathLength: 0, opacity: 0 }}
                    animate={{ pathLength: 1, opacity }}
                    transition={{ duration: 0.45, ease: EASE_OUT_EXPO }}
                  />
                );
              })}

              {/* Central Consensus Hub with Animated Arc Gauge */}
              <circle
                cx={cx}
                cy={cy}
                r={ringRadius + 4}
                fill="var(--bg-surface-solid)"
                stroke="var(--border-subtle)"
                strokeWidth="1"
              />
              <circle
                cx={cx}
                cy={cy}
                r={ringRadius}
                fill="none"
                stroke="var(--border-subtle)"
                strokeWidth="4"
              />
              <motion.circle
                cx={cx}
                cy={cy}
                r={ringRadius}
                fill="none"
                stroke={analysis.tierColor}
                strokeWidth="4"
                strokeLinecap="round"
                strokeDasharray={ringCircumference}
                initial={{ strokeDashoffset: ringCircumference }}
                animate={{ strokeDashoffset: ringOffset }}
                transition={{ duration: 0.65, ease: EASE_OUT_EXPO }}
                transform={`rotate(-90 ${cx} ${cy})`}
              />
              <text
                x={cx}
                y={cy - 1}
                textAnchor="middle"
                dominantBaseline="central"
                fill="var(--text-primary)"
                fontSize="14"
                fontWeight="700"
                fontFamily="var(--font-mono)"
              >
                {analysis.overallScore}%
              </text>
              <text
                x={cx}
                y={cy + 12}
                textAnchor="middle"
                dominantBaseline="central"
                fill="var(--text-muted)"
                fontSize="7.5"
                fontFamily="var(--font-mono)"
                letterSpacing="0.06em"
              >
                CONSENSUS
              </text>

              {/* 4 Satellite Council Nodes */}
              {analysis.nodes.map((node) => {
                const isHovered = hoveredId === node.id;
                const isDimmed = hoveredId !== null && hoveredId !== node.id;
                const radius = isHovered ? 16 : 14;
                const labelY = node.y < cy ? node.y - 22 : node.y + 24;

                return (
                  <g
                    key={`node-${node.id}`}
                    className="cursor-pointer"
                    opacity={isDimmed ? 0.45 : 1}
                    onMouseEnter={() => setHoveredId(node.id)}
                    onMouseLeave={() => setHoveredId(null)}
                    onClick={() => onInspectModel?.(node.id)}
                  >
                    <title>
                      {node.role} ({node.model}): {node.active ? `${node.score}% alignment · ${node.stanceLabel}` : node.stanceLabel}
                    </title>
                    <circle
                      cx={node.x}
                      cy={node.y}
                      r={radius}
                      fill="var(--bg-surface-solid)"
                      stroke={node.active ? node.color : 'var(--border-strong)'}
                      strokeWidth={isHovered ? 2.4 : 1.8}
                    />
                    {node.active && (
                      <circle
                        cx={node.x}
                        cy={node.y}
                        r={radius - 3}
                        fill={node.softBg}
                      />
                    )}
                    <text
                      x={node.x}
                      y={node.y + 0.5}
                      textAnchor="middle"
                      dominantBaseline="central"
                      fill={node.active ? node.color : 'var(--text-muted)'}
                      fontSize="8.5"
                      fontWeight="700"
                      fontFamily="var(--font-mono)"
                    >
                      {node.active ? `${node.score}` : '—'}
                    </text>
                    <text
                      x={node.x}
                      y={labelY}
                      textAnchor="middle"
                      dominantBaseline="central"
                      fill={isHovered ? 'var(--text-primary)' : 'var(--text-secondary)'}
                      fontSize="9"
                      fontWeight="600"
                      fontFamily="var(--font-sans)"
                    >
                      {node.shortLabel}
                    </text>
                  </g>
                );
              })}
            </svg>
          </div>

          {/* Right: 4-Model Alignment Strength Bars & Council Telemetry */}
          <div className="space-y-2.5 min-w-0">
            <div className="space-y-2">
              {analysis.nodes.map((node) => {
                const isHovered = hoveredId === node.id;
                return (
                  <div
                    key={`bar-${node.id}`}
                    onMouseEnter={() => setHoveredId(node.id)}
                    onMouseLeave={() => setHoveredId(null)}
                    onClick={() => onInspectModel?.(node.id)}
                    className="rounded-lg border px-2.5 py-1.5 transition-colors cursor-pointer"
                    style={{
                      backgroundColor: isHovered ? node.softBg : 'var(--bg-canvas)',
                      borderColor: isHovered ? node.borderColor : 'var(--border-subtle)',
                    }}
                  >
                    <div className="flex items-center justify-between gap-2 text-[11px] mb-1">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span
                          className="w-2 h-2 rounded-full shrink-0"
                          style={{
                            backgroundColor: node.active ? node.color : 'var(--border-strong)',
                          }}
                        />
                        <span
                          className="font-semibold truncate"
                          style={{ color: 'var(--text-primary)' }}
                        >
                          {node.role}
                        </span>
                        <span
                          className="text-[10px] font-mono truncate hidden sm:inline"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          · {node.model}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <span
                          className="text-[10px] px-1.5 py-0.5 rounded font-medium"
                          style={{
                            backgroundColor: node.active ? node.softBg : 'var(--bg-elevated)',
                            color: node.active ? node.color : 'var(--text-muted)',
                          }}
                        >
                          {node.stanceLabel}
                        </span>
                        <span
                          className="text-[11px] font-mono tabular-nums font-semibold w-8 text-right"
                          style={{ color: node.active ? 'var(--text-primary)' : 'var(--text-muted)' }}
                        >
                          {node.active ? `${node.score}%` : '--'}
                        </span>
                      </div>
                    </div>

                    {/* Strength Bar Track */}
                    <div
                      className="h-1.5 w-full rounded-full overflow-hidden"
                      style={{ backgroundColor: 'var(--bg-elevated)' }}
                    >
                      <motion.div
                        className="h-full rounded-full"
                        style={{
                          backgroundColor: node.active ? node.color : 'var(--border-strong)',
                        }}
                        initial={{ width: 0 }}
                        animate={{ width: `${node.active ? node.score : 0}%` }}
                        transition={{ duration: 0.55, ease: EASE_OUT_EXPO }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Grounded Reasoning Summary Footer */}
            <div
              className="flex items-center justify-between gap-2 flex-wrap pt-0.5 text-[10.5px] font-mono"
              style={{ color: 'var(--text-muted)' }}
            >
              <span>
                {analysis.sharedConceptCount > 0
                  ? `${analysis.sharedConceptCount} shared reasoning concepts across council`
                  : 'Derived from active reasoning turns & verdict overlap'}
              </span>
              {analysis.crossTalkEdges.length > 0 && (
                <span>
                  {analysis.crossTalkEdges.length} peer cross-talk link
                  {analysis.crossTalkEdges.length === 1 ? '' : 's'}
                </span>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
