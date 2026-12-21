import React, { useEffect } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { GitBranch, ShieldAlert, Sparkles } from 'lucide-react';
import { POPOVER_VARIANTS } from '../lib/motionPresets';

export interface ActiveTextSelection {
  text: string;
  messageId: string;
  x: number;
  y: number;
}

interface SelectionToolbarProps {
  selection: ActiveTextSelection | null;
  onChallenge: (text: string) => void;
  onSimplify: (text: string) => void;
  onBranch: (messageId: string, text: string) => void;
  onClear: () => void;
}

export const SelectionToolbar: React.FC<SelectionToolbarProps> = ({
  selection,
  onChallenge,
  onSimplify,
  onBranch,
  onClear,
}) => {
  useEffect(() => {
    if (!selection) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClear();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selection, onClear]);

  return (
    <AnimatePresence>
      {selection && (
        <motion.div
          variants={POPOVER_VARIANTS}
          initial="hidden"
          animate="visible"
          exit="exit"
          style={{
            position: 'fixed',
            left: `${selection.x}px`,
            top: `${selection.y}px`,
            transform: 'translate(-50%, -100%)',
            zIndex: 55,
            backgroundColor: 'var(--bg-surface-solid)',
            borderColor: 'var(--border-strong)',
          }}
          className="rounded-xl border shadow-2xl p-1 flex items-center gap-1 backdrop-blur-md"
          onMouseDown={(e) => {
            // Prevent clearing browser text selection before action fires
            e.preventDefault();
          }}
          role="toolbar"
          aria-label="Selected text actions"
        >
          <button
            type="button"
            onClick={() => {
              onChallenge(selection.text);
              onClear();
            }}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11.5px] font-medium hover:bg-white/10 ultron-press whitespace-nowrap shrink-0 cursor-pointer"
            style={{ color: 'var(--text-primary)' }}
          >
            <ShieldAlert className="w-3.5 h-3.5 text-amber-400" />
            Challenge / Verify
          </button>

          <span className="w-px h-4" style={{ backgroundColor: 'var(--border-subtle)' }} />

          <button
            type="button"
            onClick={() => {
              onSimplify(selection.text);
              onClear();
            }}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11.5px] font-medium hover:bg-white/10 ultron-press whitespace-nowrap shrink-0 cursor-pointer"
            style={{ color: 'var(--text-primary)' }}
          >
            <Sparkles className="w-3.5 h-3.5 text-sky-400" />
            Simplify
          </button>

          <span className="w-px h-4" style={{ backgroundColor: 'var(--border-subtle)' }} />

          <button
            type="button"
            onClick={() => {
              onBranch(selection.messageId, selection.text);
              onClear();
            }}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11.5px] font-medium hover:bg-white/10 ultron-press whitespace-nowrap shrink-0 cursor-pointer"
            style={{ color: 'var(--accent-primary)' }}
          >
            <GitBranch className="w-3.5 h-3.5" />
            Branch Thread
          </button>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
