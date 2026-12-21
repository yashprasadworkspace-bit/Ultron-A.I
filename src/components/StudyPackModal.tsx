import React, { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertCircle,
  BookOpen,
  CheckCircle2,
  Eye,
  EyeOff,
  FileDown,
  FlaskConical,
  ListChecks,
  MessageSquarePlus,
  RefreshCw,
  Sparkles,
  X,
  XCircle,
} from 'lucide-react';
import type { StudyPackData } from '../types/ultron';
import { MarkdownRenderer } from './MarkdownRenderer';
import { exportStudyPackToPdf } from '../lib/voiceEngine';
import {
  EASE_OUT_EXPO,
  MODAL_OVERLAY_VARIANTS,
  MODAL_PANEL_VARIANTS,
  TAB_SPRING,
} from '../lib/motionPresets';

interface StudyPackModalProps {
  open: boolean;
  initialTopic?: string;
  sourceContext?: string;
  getAuthHeaders: () => Promise<Record<string, string>>;
  onInsertIntoChat: (pack: StudyPackData) => void;
  onClose: () => void;
}

type StudyTab = 'notes' | 'formulas' | 'mcqs';

const STUDY_LEVELS = [
  'CBSE / High School',
  'University / Undergraduate',
  'Competitive / Technical Interview',
];

export const StudyPackModal: React.FC<StudyPackModalProps> = ({
  open,
  initialTopic = '',
  sourceContext = '',
  getAuthHeaders,
  onInsertIntoChat,
  onClose,
}) => {
  const [topic, setTopic] = useState(initialTopic);
  const [level, setLevel] = useState(STUDY_LEVELS[1]);
  const [includeContext, setIncludeContext] = useState(Boolean(sourceContext));
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [pack, setPack] = useState<StudyPackData | null>(null);
  const [activeTab, setActiveTab] = useState<StudyTab>('notes');
  const [selectedAnswers, setSelectedAnswers] = useState<Record<number, number>>({});
  const [revealAll, setRevealAll] = useState(false);

  useEffect(() => {
    if (open) {
      if (initialTopic) setTopic(initialTopic);
      setIncludeContext(Boolean(sourceContext));
      setError('');
    }
  }, [open, initialTopic, sourceContext]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const handleGenerate = async () => {
    const trimmed = topic.trim();
    if (trimmed.length < 2) {
      setError('Enter a topic or concept (at least 2 characters).');
      return;
    }
    setLoading(true);
    setError('');
    setSelectedAnswers({});
    setRevealAll(false);

    try {
      const authHeaders = await getAuthHeaders();
      const res = await fetch('/api/study-pack', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify({
          topic: trimmed,
          level,
          sourceContext: includeContext ? sourceContext.slice(0, 4000) : undefined,
        }),
      });

      if (res.status === 401) {
        throw new Error('Sign in with Google to generate Study Packs.');
      }

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error || 'Could not generate Study Pack right now.');
      }

      setPack(data as StudyPackData);
      setActiveTab('notes');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to generate Study Pack.');
    } finally {
      setLoading(false);
    }
  };

  const answeredCount = Object.keys(selectedAnswers).length;
  const correctCount = pack
    ? pack.mcqs.reduce((acc, q, idx) => (selectedAnswers[idx] === q.correctIndex ? acc + 1 : acc), 0)
    : 0;

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          variants={MODAL_OVERLAY_VARIANTS}
          initial="hidden"
          animate="visible"
          exit="exit"
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-3 sm:p-5"
          onClick={(e) => {
            if (e.target === e.currentTarget) onClose();
          }}
        >
          <motion.div
            variants={MODAL_PANEL_VARIANTS}
            initial="hidden"
            animate="visible"
            exit="exit"
            role="dialog"
            aria-modal="true"
            aria-label="Exam & Concept Study Pack Generator"
            className="w-full max-w-4xl max-h-[90vh] rounded-2xl border shadow-2xl flex flex-col overflow-hidden"
            style={{
              backgroundColor: 'var(--bg-surface-solid)',
              borderColor: 'var(--border-strong)',
            }}
          >
            {/* Header */}
            <div
              className="px-5 py-4 border-b flex items-center justify-between gap-3"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <div
                  className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0 border"
                  style={{
                    backgroundColor: 'var(--accent-soft)',
                    borderColor: 'var(--accent-border)',
                    color: 'var(--accent-primary)',
                  }}
                >
                  <BookOpen className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <h2 className="text-[15px] font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                    Exam & Concept Study Pack Studio
                  </h2>
                  <p className="text-[11.5px] truncate" style={{ color: 'var(--text-muted)' }}>
                    Structured revision notes, LaTeX formulas, practice MCQs, and multi-page PDF export
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close Study Pack modal"
                className="p-1.5 rounded-lg hover:bg-white/10 transition-colors cursor-pointer"
                style={{ color: 'var(--text-muted)' }}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Topic Form */}
            <div
              className="px-5 py-3.5 border-b space-y-3"
              style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
            >
              <div className="flex flex-col sm:flex-row gap-2.5">
                <input
                  type="text"
                  value={topic}
                  onChange={(e) => setTopic(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !loading) handleGenerate();
                  }}
                  placeholder="Enter a topic, chapter, or concept (e.g., Thermodynamics Laws, Transformer Self-Attention)..."
                  className="flex-1 rounded-xl border px-3.5 py-2.5 text-[13px] focus:outline-none"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    borderColor: 'var(--border-strong)',
                    color: 'var(--text-primary)',
                  }}
                />
                <select
                  value={level}
                  onChange={(e) => setLevel(e.target.value)}
                  aria-label="Study difficulty level"
                  className="rounded-xl border px-3 py-2.5 text-[12.5px] focus:outline-none"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    borderColor: 'var(--border-strong)',
                    color: 'var(--text-primary)',
                  }}
                >
                  {STUDY_LEVELS.map((lvl) => (
                    <option key={lvl} value={lvl}>
                      {lvl}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={handleGenerate}
                  disabled={loading}
                  className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl text-[12.5px] font-semibold ultron-press whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-45"
                  style={{ backgroundColor: 'var(--cta-bg)', color: 'var(--cta-text)' }}
                >
                  {loading ? (
                    <>
                      <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                      Building…
                    </>
                  ) : (
                    <>
                      <Sparkles className="w-3.5 h-3.5" />
                      Generate Pack
                    </>
                  )}
                </button>
              </div>

              {sourceContext && (
                <label className="inline-flex items-center gap-2 text-[11.5px] cursor-pointer select-none" style={{ color: 'var(--text-secondary)' }}>
                  <input
                    type="checkbox"
                    checked={includeContext}
                    onChange={(e) => setIncludeContext(e.target.checked)}
                    className="rounded accent-rose-500"
                  />
                  Ground revision pack in current conversation context
                </label>
              )}

              {error && (
                <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl border border-rose-500/35 bg-rose-500/10 text-rose-200 text-[12px]">
                  <span className="flex items-center gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0" />
                    {error}
                  </span>
                  <button
                    type="button"
                    onClick={handleGenerate}
                    className="px-2.5 py-1 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 text-[11px] font-medium cursor-pointer"
                  >
                    Retry
                  </button>
                </div>
              )}
            </div>

            {/* Body */}
            <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
              {loading ? (
                <div className="space-y-4 py-3">
                  <div className="h-5 w-1/3 rounded-lg ultron-shimmer" />
                  <div className="h-20 w-full rounded-xl ultron-shimmer" />
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="h-24 rounded-xl ultron-shimmer" />
                    <div className="h-24 rounded-xl ultron-shimmer" />
                  </div>
                  <div className="h-36 w-full rounded-xl ultron-shimmer" />
                </div>
              ) : !pack ? (
                <div className="py-12 text-center space-y-2.5">
                  <BookOpen className="w-9 h-9 mx-auto opacity-45" style={{ color: 'var(--accent-primary)' }} />
                  <h3 className="text-[14px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                    Turn any concept into an exam-ready study kit
                  </h3>
                  <p className="text-[12.5px] max-w-md mx-auto leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                    Enter a syllabus chapter, algorithm, or science concept above to generate structured Markdown + LaTeX revision notes, formula cards, and interactive practice MCQs.
                  </p>
                </div>
              ) : (
                <>
                  {/* Summary & Action Toolbar */}
                  <div
                    className="rounded-xl border p-4 space-y-2.5"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      borderColor: 'var(--border-subtle)',
                    }}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-[14px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                          {pack.topic}
                        </span>
                        <span
                          className="text-[10.5px] font-mono px-2 py-0.5 rounded-md border"
                          style={{
                            backgroundColor: 'var(--accent-soft)',
                            borderColor: 'var(--accent-border)',
                            color: 'var(--text-primary)',
                          }}
                        >
                          {pack.level}
                        </span>
                        {pack.fallbackUsed && (
                          <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-400/25">
                            Fallback: {pack.modelUsed}
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => exportStudyPackToPdf(pack)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-[11.5px] font-medium ultron-press whitespace-nowrap shrink-0 cursor-pointer"
                          style={{
                            backgroundColor: 'var(--accent-soft)',
                            borderColor: 'var(--accent-border)',
                            color: 'var(--text-primary)',
                          }}
                        >
                          <FileDown className="w-3.5 h-3.5" />
                          Export PDF
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            onInsertIntoChat(pack);
                            onClose();
                          }}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-[11.5px] font-medium ultron-press whitespace-nowrap shrink-0 cursor-pointer"
                          style={{
                            backgroundColor: 'var(--bg-canvas)',
                            borderColor: 'var(--border-strong)',
                            color: 'var(--text-secondary)',
                          }}
                        >
                          <MessageSquarePlus className="w-3.5 h-3.5" />
                          Save to Thread
                        </button>
                      </div>
                    </div>
                    <p className="text-[13px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                      {pack.summary}
                    </p>
                  </div>

                  {/* Animated Tab Switcher */}
                  <div
                    className="inline-flex items-center gap-1 p-1 rounded-xl border"
                    style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
                  >
                    {(
                      [
                        { id: 'notes', label: 'Revision Notes', icon: <BookOpen className="w-3.5 h-3.5" /> },
                        {
                          id: 'formulas',
                          label: `Key Points & Formulas (${pack.formulas.length})`,
                          icon: <FlaskConical className="w-3.5 h-3.5" />,
                        },
                        {
                          id: 'mcqs',
                          label: `Practice MCQs (${pack.mcqs.length})`,
                          icon: <ListChecks className="w-3.5 h-3.5" />,
                        },
                      ] as const
                    ).map((tab) => {
                      const active = activeTab === tab.id;
                      return (
                        <button
                          key={tab.id}
                          type="button"
                          onClick={() => setActiveTab(tab.id)}
                          className="relative flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12px] font-medium whitespace-nowrap shrink-0 cursor-pointer"
                          style={{ color: active ? 'var(--text-primary)' : 'var(--text-muted)' }}
                        >
                          {active && (
                            <motion.span
                              layoutId="study-pack-tab-pill"
                              transition={TAB_SPRING}
                              className="absolute inset-0 rounded-lg border"
                              style={{
                                backgroundColor: 'var(--bg-elevated)',
                                borderColor: 'var(--border-strong)',
                              }}
                            />
                          )}
                          <span className="relative z-10 flex items-center gap-1.5">
                            {tab.icon}
                            {tab.label}
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  <AnimatePresence mode="wait" initial={false}>
                    {activeTab === 'notes' && (
                      <motion.div
                        key="notes"
                        initial={{ opacity: 0, y: 6 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: -4 }}
                        transition={{ duration: 0.18, ease: EASE_OUT_EXPO }}
                        className="rounded-xl border p-4"
                        style={{
                          backgroundColor: 'var(--bg-canvas)',
                          borderColor: 'var(--border-subtle)',
                        }}
                      >
                        <MarkdownRenderer content={pack.revisionNotesMarkdown} />
                      </motion.div>
                    )}

                    {activeTab === 'formulas' && (
                      <motion.div
                        key="formulas"
                        initial={{ opacity: 0, y: 6 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: -4 }}
                        transition={{ duration: 0.18, ease: EASE_OUT_EXPO }}
                        className="space-y-4"
                      >
                        {pack.formulas.length > 0 && (
                          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                            {pack.formulas.map((f, idx) => (
                              <div
                                key={`${f.label}-${idx}`}
                                className="rounded-xl border p-3.5 space-y-1.5"
                                style={{
                                  backgroundColor: 'var(--bg-canvas)',
                                  borderColor: 'var(--border-subtle)',
                                }}
                              >
                                <div className="text-[12px] font-semibold" style={{ color: 'var(--accent-primary)' }}>
                                  {f.label}
                                </div>
                                <div className="text-[13px] py-1">
                                  <MarkdownRenderer content={f.expression.includes('$') ? f.expression : `$$${f.expression}$$`} />
                                </div>
                                {f.note && (
                                  <p className="text-[11.5px] leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                                    {f.note}
                                  </p>
                                )}
                              </div>
                            ))}
                          </div>
                        )}

                        {pack.keyPoints.length > 0 && (
                          <div
                            className="rounded-xl border p-4 space-y-2"
                            style={{
                              backgroundColor: 'var(--bg-canvas)',
                              borderColor: 'var(--border-subtle)',
                            }}
                          >
                            <h4 className="text-[12px] font-semibold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                              High-Yield Exam Takeaways
                            </h4>
                            <ul className="space-y-2">
                              {pack.keyPoints.map((pt, i) => (
                                <li
                                  key={i}
                                  className="flex items-start gap-2.5 text-[13px] leading-relaxed"
                                  style={{ color: 'var(--text-primary)' }}
                                >
                                  <span
                                    className="w-5 h-5 rounded-md text-[11px] font-mono flex items-center justify-center shrink-0 mt-0.5"
                                    style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent-primary)' }}
                                  >
                                    {i + 1}
                                  </span>
                                  <span>{pt}</span>
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}
                      </motion.div>
                    )}

                    {activeTab === 'mcqs' && (
                      <motion.div
                        key="mcqs"
                        initial={{ opacity: 0, y: 6 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: -4 }}
                        transition={{ duration: 0.18, ease: EASE_OUT_EXPO }}
                        className="space-y-3"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="text-[12px] font-mono" style={{ color: 'var(--text-secondary)' }}>
                            Score: {correctCount} / {pack.mcqs.length} correct ({answeredCount} answered)
                          </div>
                          <button
                            type="button"
                            onClick={() => setRevealAll((v) => !v)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-[11.5px] font-medium ultron-press cursor-pointer"
                            style={{
                              backgroundColor: 'var(--bg-elevated)',
                              borderColor: 'var(--border-strong)',
                              color: 'var(--text-primary)',
                            }}
                          >
                            {revealAll ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                            {revealAll ? 'Hide Answer Key' : 'Reveal All Answers'}
                          </button>
                        </div>

                        {pack.mcqs.map((q, qIdx) => {
                          const picked = selectedAnswers[qIdx];
                          const isAnswered = picked !== undefined;
                          const showSolution = isAnswered || revealAll;

                          return (
                            <div
                              key={qIdx}
                              className="rounded-xl border p-4 space-y-2.5"
                              style={{
                                backgroundColor: 'var(--bg-canvas)',
                                borderColor: 'var(--border-subtle)',
                              }}
                            >
                              <div className="text-[13px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                                Q{qIdx + 1}. {q.question}
                              </div>
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                {q.options.map((opt, optIdx) => {
                                  const isCorrect = optIdx === q.correctIndex;
                                  const isPicked = picked === optIdx;
                                  let borderCol = 'var(--border-subtle)';
                                  let bgCol = 'var(--bg-surface)';
                                  if (showSolution && isCorrect) {
                                    borderCol = 'rgba(16,185,129,0.55)';
                                    bgCol = 'rgba(16,185,129,0.12)';
                                  } else if (isPicked && !isCorrect) {
                                    borderCol = 'rgba(244,63,94,0.55)';
                                    bgCol = 'rgba(244,63,94,0.12)';
                                  }

                                  return (
                                    <button
                                      key={optIdx}
                                      type="button"
                                      onClick={() =>
                                        setSelectedAnswers((prev) => ({ ...prev, [qIdx]: optIdx }))
                                      }
                                      className="text-left px-3 py-2 rounded-lg border text-[12.5px] flex items-center justify-between gap-2 ultron-press cursor-pointer"
                                      style={{
                                        backgroundColor: bgCol,
                                        borderColor: borderCol,
                                        color: 'var(--text-primary)',
                                      }}
                                    >
                                      <span>
                                        <strong className="font-mono mr-1.5 opacity-75">
                                          {String.fromCharCode(65 + optIdx)}.
                                        </strong>
                                        {opt}
                                      </span>
                                      {showSolution && isCorrect && (
                                        <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                                      )}
                                      {isPicked && !isCorrect && (
                                        <XCircle className="w-4 h-4 text-rose-400 shrink-0" />
                                      )}
                                    </button>
                                  );
                                })}
                              </div>

                              {showSolution && q.explanation && (
                                <div
                                  className="text-[12px] px-3 py-2 rounded-lg border leading-relaxed"
                                  style={{
                                    backgroundColor: 'var(--bg-elevated)',
                                    borderColor: 'var(--border-subtle)',
                                    color: 'var(--text-secondary)',
                                  }}
                                >
                                  <strong style={{ color: 'var(--text-primary)' }}>Explanation: </strong>
                                  {q.explanation}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </motion.div>
                    )}
                  </AnimatePresence>
                </>
              )}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
