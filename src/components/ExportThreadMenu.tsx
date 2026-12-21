import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Check, ChevronDown, Download, FileJson, FileText, HardDrive } from 'lucide-react';
import type { ChatMessage, ChatThread } from '../types/ultron';
import { downloadThreadExport, type ThreadExportFormat } from '../lib/exportThread';
import { EASE_OUT_EXPO } from '../lib/motionPresets';

interface ExportThreadMenuProps {
  thread: ChatThread | null | undefined;
  messages: ChatMessage[];
  onOpenDrive?: () => void;
}

export const ExportThreadMenu: React.FC<ExportThreadMenuProps> = ({
  thread,
  messages,
  onOpenDrive,
}) => {
  const [open, setOpen] = useState(false);
  const [exportedFormat, setExportedFormat] = useState<ThreadExportFormat | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!open) return;

    const handlePointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  useEffect(() => {
    return () => {
      if (timerRef.current) window.clearTimeout(timerRef.current);
    };
  }, []);

  const handleExport = (format: ThreadExportFormat) => {
    if (messages.length === 0) return;
    downloadThreadExport(format, thread, messages);
    setOpen(false);
    setExportedFormat(format);
    if (timerRef.current) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      setExportedFormat(null);
    }, 2200);
  };

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-haspopup="menu"
        aria-expanded={open}
        title="Export thread history as JSON or plain text"
        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap ultron-press cursor-pointer"
        style={{
          backgroundColor: open ? 'var(--accent-soft)' : 'var(--bg-elevated)',
          borderColor: open ? 'var(--accent-border)' : 'var(--border-subtle)',
          color: open ? 'var(--accent-primary)' : 'var(--text-secondary)',
        }}
      >
        {exportedFormat ? (
          <>
            <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            <span className="hidden sm:inline">
              Exported .{exportedFormat}
            </span>
          </>
        ) : (
          <>
            <Download className="w-3.5 h-3.5 shrink-0" />
            <span className="hidden sm:inline">Export</span>
            <ChevronDown
              className={`w-3 h-3 transition-transform duration-150 ${open ? 'rotate-180' : ''}`}
            />
          </>
        )}
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            role="menu"
            aria-label="Export conversation format"
            initial={{ opacity: 0, y: 6, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 4, scale: 0.97 }}
            transition={{ duration: 0.16, ease: EASE_OUT_EXPO }}
            className="absolute right-0 mt-2 w-60 rounded-xl border p-1.5 shadow-2xl z-50"
            style={{
              backgroundColor: 'var(--bg-surface-solid)',
              borderColor: 'var(--border-strong)',
            }}
          >
            <div
              className="px-2.5 py-1.5 mb-1 flex items-center justify-between text-[11px] border-b"
              style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
            >
              <span className="font-medium">Export Thread</span>
              <span className="font-mono tabular-nums">
                {messages.length} {messages.length === 1 ? 'msg' : 'msgs'}
              </span>
            </div>

            <button
              type="button"
              role="menuitem"
              onClick={() => handleExport('json')}
              className="w-full flex items-start gap-2.5 px-2.5 py-2 rounded-lg text-left transition-colors hover:bg-white/[0.06] cursor-pointer"
            >
              <FileJson
                className="w-4 h-4 mt-0.5 shrink-0"
                style={{ color: 'var(--accent-primary)' }}
              />
              <div className="min-w-0">
                <div
                  className="text-xs font-medium flex items-center gap-1.5"
                  style={{ color: 'var(--text-primary)' }}
                >
                  <span>JSON File</span>
                  <span
                    className="text-[10px] font-mono px-1 py-0.5 rounded"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      color: 'var(--text-muted)',
                    }}
                  >
                    .json
                  </span>
                </div>
                <p className="text-[11px] leading-snug" style={{ color: 'var(--text-muted)' }}>
                  Full structured data &amp; debate traces
                </p>
              </div>
            </button>

            <button
              type="button"
              role="menuitem"
              onClick={() => handleExport('txt')}
              className="w-full flex items-start gap-2.5 px-2.5 py-2 rounded-lg text-left transition-colors hover:bg-white/[0.06] cursor-pointer"
            >
              <FileText
                className="w-4 h-4 mt-0.5 shrink-0"
                style={{ color: 'var(--accent-primary)' }}
              />
              <div className="min-w-0">
                <div
                  className="text-xs font-medium flex items-center gap-1.5"
                  style={{ color: 'var(--text-primary)' }}
                >
                  <span>Plain Text</span>
                  <span
                    className="text-[10px] font-mono px-1 py-0.5 rounded"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      color: 'var(--text-muted)',
                    }}
                  >
                    .txt
                  </span>
                </div>
                <p className="text-[11px] leading-snug" style={{ color: 'var(--text-muted)' }}>
                  Clean readable chat transcript
                </p>
              </div>
            </button>

            {onOpenDrive && (
              <>
                <div
                  className="my-1 border-t"
                  style={{ borderColor: 'var(--border-subtle)' }}
                />
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setOpen(false);
                    onOpenDrive();
                  }}
                  className="w-full flex items-start gap-2.5 px-2.5 py-2 rounded-lg text-left transition-colors hover:bg-white/[0.06] cursor-pointer"
                >
                  <HardDrive
                    className="w-4 h-4 mt-0.5 shrink-0"
                    style={{ color: 'var(--accent-primary)' }}
                  />
                  <div className="min-w-0">
                    <div
                      className="text-xs font-medium"
                      style={{ color: 'var(--text-primary)' }}
                    >
                      Google Drive
                    </div>
                    <p className="text-[11px] leading-snug" style={{ color: 'var(--text-muted)' }}>
                      Save transcript or browse Drive files
                    </p>
                  </div>
                </button>
              </>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};
