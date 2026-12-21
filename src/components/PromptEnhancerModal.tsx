import React, { useEffect, useState } from 'react';
import {
  Check,
  Copy,
  RotateCcw,
  Sparkles,
  Wand2,
  X,
} from 'lucide-react';
import type { PromptEnhancementLevel } from '../types/ultron';
import { auth } from '../lib/firebase';
import { buildAuthApiHeaders } from '../lib/storage';

interface PromptEnhancerModalProps {
  open: boolean;
  originalPrompt: string;
  contextSummary?: string;
  onClose: () => void;
  onApplyEnhancedPrompt: (enhancedText: string) => void;
}

const ENHANCEMENT_LEVELS: Array<{
  id: PromptEnhancementLevel;
  label: string;
  subtitle: string;
}> = [
  {
    id: 'light',
    label: 'Light Polish',
    subtitle: 'Fix grammar & phrasing while keeping brevity',
  },
  {
    id: 'detailed',
    label: 'Detailed',
    subtitle: 'Add structure, examples & trade-off criteria',
  },
  {
    id: 'professional',
    label: 'Professional',
    subtitle: 'Executive clarity, deliverables & risk focus',
  },
  {
    id: 'technical',
    label: 'Technical',
    subtitle: 'Architecture, edge cases & security depth',
  },
];

export const PromptEnhancerModal: React.FC<PromptEnhancerModalProps> = ({
  open,
  originalPrompt,
  contextSummary,
  onClose,
  onApplyEnhancedPrompt,
}) => {
  const [selectedLevel, setSelectedLevel] = useState<PromptEnhancementLevel>('detailed');
  const [enhancedText, setEnhancedText] = useState<string>(originalPrompt);
  const [explanation, setExplanation] = useState<string>('');
  const [loading, setLoading] = useState<boolean>(false);
  const [copied, setCopied] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const runEnhancement = async (level: PromptEnhancementLevel, sourcePrompt: string) => {
    const trimmed = sourcePrompt.trim();
    if (!trimmed) return;
    setLoading(true);
    setErrorMsg(null);
    try {
      const authHeaders = await buildAuthApiHeaders(auth.currentUser);
      const res = await fetch('/api/polish-prompt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify({
          prompt: trimmed,
          level,
          mode: level,
          contextSummary,
        }),
      });
      if (res.status === 401) {
        throw new Error('Sign in with Google to use AI prompt enhancement.');
      }
      if (!res.ok) {
        const errData = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(errData.error || 'Unable to enhance prompt right now.');
      }
      const data = (await res.json()) as {
        polished?: string;
        explanation?: string;
      };
      setEnhancedText(typeof data.polished === 'string' && data.polished.trim() ? data.polished : trimmed);
      setExplanation(
        typeof data.explanation === 'string' && data.explanation.trim()
          ? data.explanation
          : 'Enhanced clarity, structure, and specificity while preserving your core intent.',
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Prompt enhancement failed.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open && originalPrompt.trim()) {
      setEnhancedText(originalPrompt);
      void runEnhancement(selectedLevel, originalPrompt);
    }
  }, [open, originalPrompt]);

  if (!open) return null;

  const handleSelectLevel = (level: PromptEnhancementLevel) => {
    setSelectedLevel(level);
    void runEnhancement(level, originalPrompt);
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(enhancedText);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Ignore clipboard permission errors
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label="AI Prompt Enhancer"
    >
      <div className="w-full max-w-2xl rounded-2xl border border-white/15 bg-[#0c1018] text-slate-100 shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-white/10 bg-white/[0.02]">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-indigo-500/20 border border-indigo-400/35 flex items-center justify-center text-indigo-300">
              <Wand2 className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-white">ULTRON AI Prompt Enhancer</h3>
              <p className="text-[11px] text-slate-400">
                Compare, edit, or switch enhancement depth while keeping your exact intent
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-lg bg-white/[0.05] hover:bg-white/[0.12] flex items-center justify-center text-slate-300 cursor-pointer"
            aria-label="Close Prompt Enhancer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Enhancement Level Selector */}
        <div className="px-5 pt-3.5 pb-2 border-b border-white/10">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {ENHANCEMENT_LEVELS.map((lvl) => {
              const active = selectedLevel === lvl.id;
              return (
                <button
                  key={lvl.id}
                  type="button"
                  onClick={() => handleSelectLevel(lvl.id)}
                  className={`text-left p-2.5 rounded-xl border transition-all cursor-pointer ${
                    active
                      ? 'bg-indigo-500/20 border-indigo-400/50 text-white shadow-sm'
                      : 'bg-white/[0.03] hover:bg-white/[0.07] border-white/10 text-slate-300'
                  }`}
                >
                  <div className="text-xs font-semibold flex items-center justify-between">
                    <span>{lvl.label}</span>
                    {active && <Sparkles className="w-3 h-3 text-indigo-300" />}
                  </div>
                  <p className="text-[10px] text-slate-400 mt-0.5 line-clamp-1">{lvl.subtitle}</p>
                </button>
              );
            })}
          </div>
        </div>

        {/* Side-by-Side Comparison & Editable Enhanced Prompt */}
        <div className="p-5 space-y-3.5 max-h-[68vh] overflow-y-auto">
          {errorMsg && (
            <div className="px-3.5 py-2 rounded-xl bg-rose-500/15 border border-rose-400/30 text-xs text-rose-200">
              {errorMsg}
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            {/* Original Prompt */}
            <div className="flex flex-col">
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-xs font-semibold text-slate-400 uppercase tracking-wider">
                  Original Draft
                </span>
                <span className="text-[11px] text-slate-500">{originalPrompt.length} chars</span>
              </div>
              <div className="flex-1 min-h-[140px] p-3 rounded-xl bg-white/[0.03] border border-white/10 text-xs text-slate-300 whitespace-pre-wrap leading-relaxed">
                {originalPrompt}
              </div>
            </div>

            {/* Enhanced Prompt (Editable) */}
            <div className="flex flex-col">
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-xs font-semibold text-indigo-300 uppercase tracking-wider">
                  Enhanced Prompt (Editable)
                </span>
                <span className="text-[11px] text-slate-400">{enhancedText.length} chars</span>
              </div>
              <textarea
                value={enhancedText}
                onChange={(e) => setEnhancedText(e.target.value)}
                disabled={loading}
                rows={6}
                className="flex-1 min-h-[140px] p-3 rounded-xl bg-indigo-500/[0.07] border border-indigo-400/35 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-indigo-400 leading-relaxed resize-y"
              />
            </div>
          </div>

          {/* Explanation Badge */}
          <div className="px-3.5 py-2.5 rounded-xl bg-white/[0.03] border border-white/10 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs text-slate-300">
              <Sparkles className="w-3.5 h-3.5 text-indigo-300 shrink-0" />
              <span>
                {loading
                  ? 'Optimizing prompt clarity and structure…'
                  : explanation || 'Preserves your original intent while improving structure.'}
              </span>
            </div>
          </div>
        </div>

        {/* Footer Controls */}
        <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-3.5 border-t border-white/10 bg-white/[0.02]">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setEnhancedText(originalPrompt)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-white/[0.06] hover:bg-white/[0.12] text-slate-300 border border-white/10 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Restore Original</span>
            </button>

            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-white/[0.06] hover:bg-white/[0.12] text-slate-300 border border-white/10 cursor-pointer"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copied ? 'Copied' : 'Copy'}</span>
            </button>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-1.5 rounded-lg text-xs font-medium text-slate-300 hover:bg-white/[0.08] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={loading || !enhancedText.trim()}
              onClick={() => {
                onApplyEnhancedPrompt(enhancedText.trim());
                onClose();
              }}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg text-xs font-semibold bg-indigo-500 hover:bg-indigo-400 text-white shadow-md transition-colors cursor-pointer disabled:opacity-50"
            >
              <Wand2 className="w-3.5 h-3.5" />
              <span>Use Enhanced Prompt</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
