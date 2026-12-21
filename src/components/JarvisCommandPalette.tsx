import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  Check,
  Command,
  CornerDownLeft,
  Search,
  X,
} from 'lucide-react';
import { filterJarvisCommands, type JarvisCommandItem } from '../lib/jarvisCommands';
import { EASE_OUT_EXPO } from '../lib/motionPresets';

interface JarvisCommandPaletteProps {
  isOpen: boolean;
  onClose: () => void;
  commands: JarvisCommandItem[];
}

export const JarvisCommandPalette: React.FC<JarvisCommandPaletteProps> = ({
  isOpen,
  onClose,
  commands,
}) => {
  const prefersReducedMotion = Boolean(useReducedMotion());
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  const filtered = useMemo(
    () => filterJarvisCommands(commands, query),
    [commands, query],
  );

  useEffect(() => {
    if (!isOpen) {
      setQuery('');
      setSelectedIndex(0);
      return;
    }
    const frame = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [isOpen]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [query]);

  useEffect(() => {
    if (!isOpen) return;
    const activeEl = listRef.current?.querySelector<HTMLElement>(
      `[data-cmd-idx="${selectedIndex}"]`,
    );
    activeEl?.scrollIntoView({ block: 'nearest' });
  }, [isOpen, selectedIndex]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelectedIndex((prev) => (filtered.length > 0 ? (prev + 1) % filtered.length : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedIndex((prev) =>
        filtered.length > 0 ? (prev - 1 + filtered.length) % filtered.length : 0,
      );
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const target = filtered[selectedIndex];
      if (target) {
        onClose();
        target.onSelect();
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    }
  };

  return (
    <AnimatePresence>
      {isOpen && (
        <motion.div
          role="dialog"
          aria-modal="true"
          aria-label="ULTRON Command Palette"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: prefersReducedMotion ? 0.06 : 0.16 }}
          onClick={onClose}
          className="fixed inset-0 z-[90] flex items-start justify-center pt-[12vh] px-4 bg-black/60 backdrop-blur-sm"
        >
          <motion.div
            initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: -10, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: -6, scale: 0.98 }}
            transition={{ duration: prefersReducedMotion ? 0.06 : 0.2, ease: EASE_OUT_EXPO }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[580px] rounded-2xl border overflow-hidden shadow-2xl"
            style={{
              backgroundColor: 'var(--bg-surface-solid)',
              borderColor: 'var(--border-strong)',
            }}
          >
            {/* Command Input Header */}
            <div
              className="flex items-center gap-3 px-4 py-3.5 border-b"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              <Search
                className="w-4 h-4 shrink-0"
                style={{ color: 'var(--accent-primary)' }}
              />
              <input
                ref={inputRef}
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder="Type a command, studio, model, or /brief…"
                aria-label="Filter ULTRON commands"
                className="flex-1 bg-transparent text-sm outline-none placeholder:opacity-55"
                style={{ color: 'var(--text-primary)' }}
              />
              {query && (
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  aria-label="Clear search"
                  className="p-1 rounded-md transition-opacity hover:opacity-80 cursor-pointer"
                  style={{ color: 'var(--text-muted)' }}
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
              <kbd
                className="hidden sm:inline-flex items-center px-1.5 py-0.5 rounded border font-mono text-[10px]"
                style={{
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-muted)',
                  backgroundColor: 'var(--bg-elevated)',
                }}
              >
                ESC
              </kbd>
            </div>

            {/* Command List */}
            <div
              ref={listRef}
              className="max-h-[380px] overflow-y-auto py-2 px-2 space-y-0.5"
            >
              {filtered.length === 0 ? (
                <div
                  className="py-10 text-center text-xs"
                  style={{ color: 'var(--text-muted)' }}
                >
                  No matching commands for “{query}”.
                </div>
              ) : (
                filtered.map((item, idx) => {
                  const isSelected = idx === selectedIndex;
                  const showCategoryHeader =
                    idx === 0 || filtered[idx - 1].category !== item.category;

                  return (
                    <React.Fragment key={item.id}>
                      {showCategoryHeader && (
                        <div
                          className="px-2.5 pt-2.5 pb-1 text-[10.5px] font-semibold uppercase tracking-[0.08em]"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          {item.category}
                        </div>
                      )}
                      <button
                        type="button"
                        data-cmd-idx={idx}
                        onMouseEnter={() => setSelectedIndex(idx)}
                        onClick={() => {
                          onClose();
                          item.onSelect();
                        }}
                        className="w-full px-3 py-2.5 rounded-xl flex items-center justify-between gap-3 text-left transition-colors cursor-pointer"
                        style={{
                          backgroundColor: isSelected ? 'var(--accent-soft)' : 'transparent',
                        }}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span
                              className="text-[13px] font-medium truncate"
                              style={{
                                color: isSelected
                                  ? 'var(--accent-primary)'
                                  : 'var(--text-primary)',
                              }}
                            >
                              {item.label}
                            </span>
                            {item.active && (
                              <Check
                                className="w-3.5 h-3.5 shrink-0"
                                style={{ color: 'var(--accent-primary)' }}
                              />
                            )}
                          </div>
                          <p
                            className="text-[11.5px] truncate mt-0.5"
                            style={{ color: 'var(--text-muted)' }}
                          >
                            {item.description}
                          </p>
                        </div>

                        {item.shortcut && (
                          <kbd
                            className="shrink-0 px-1.5 py-0.5 rounded border font-mono text-[10.5px]"
                            style={{
                              borderColor: isSelected
                                ? 'var(--accent-border)'
                                : 'var(--border-subtle)',
                              color: isSelected
                                ? 'var(--accent-primary)'
                                : 'var(--text-muted)',
                              backgroundColor: 'var(--bg-elevated)',
                            }}
                          >
                            {item.shortcut}
                          </kbd>
                        )}
                      </button>
                    </React.Fragment>
                  );
                })
              )}
            </div>

            {/* Crisp Keyboard Footer */}
            <div
              className="px-4 py-2.5 border-t flex items-center justify-between gap-3 text-[11px]"
              style={{
                borderColor: 'var(--border-subtle)',
                backgroundColor: 'var(--bg-elevated)',
                color: 'var(--text-muted)',
              }}
            >
              <div className="flex items-center gap-3">
                <span className="inline-flex items-center gap-1">
                  <CornerDownLeft className="w-3 h-3" />
                  Run
                </span>
                <span>↑↓ Navigate</span>
              </div>
              <span className="inline-flex items-center gap-1 font-mono text-[10.5px]">
                <Command className="w-3 h-3" />
                Slash commands: /voice · /brief · /audit · /debate · /plan
              </span>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
