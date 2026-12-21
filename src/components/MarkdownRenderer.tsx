import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { EASE_OUT_EXPO, SPATIAL_CAMERA_SPRING } from '../lib/motionPresets';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import { Highlight, themes } from 'prism-react-renderer';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Code2,
  Copy,
  Eye,
  Hash,
  Maximize2,
  Table2,
  X,
} from 'lucide-react';
import { sanitizeResponseMarkdown } from '../lib/cleanText';
import { stabilizeStreamingMarkdown } from '../lib/streamPacer';
import { extractMarkdownHeadings, slugifyHeading } from '../lib/responseActions';
import { parseMentorBlocks } from '../lib/mentorBlocks';
import {
  GoalHighlightCard,
  InteractiveClarifyCard,
  PendingMentorCardPlaceholder,
} from './MentorCards';

interface MarkdownRendererProps {
  content: string;
  isStreaming?: boolean;
  justFinished?: boolean;
  reducedMotion?: boolean;
  showSectionPills?: boolean;
  showMentorCards?: boolean;
  allowTables?: boolean;
  onSubmitClarification?: (followUpPrompt: string) => void;
  clarificationDisabled?: boolean;
  onCodeFocusZoom?: () => void;
}

const StreamingContext = createContext<boolean>(false);
const CodeFocusContext = createContext<(() => void) | undefined>(undefined);

const PREVIEWABLE_LANGS = new Set(['html', 'htm', 'svg', 'css', 'javascript', 'js']);

function stripAsciiControlChars(input: string): string {
  let out = '';
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    if (code >= 32 && code !== 127) {
      out += input[i];
    }
  }
  return out;
}

function isSafeHref(href?: string): boolean {
  if (!href) return false;
  const cleaned = stripAsciiControlChars(href).trim();
  if (!cleaned) return false;
  // Allow safe same-page anchors and root-relative paths (reject protocol-relative //evil.com)
  if (cleaned.startsWith('#') || (cleaned.startsWith('/') && !cleaned.startsWith('//'))) {
    return true;
  }
  try {
    const parsed = new URL(cleaned);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' || parsed.protocol === 'mailto:';
  } catch {
    return false;
  }
}

function isSafeImageSrc(src?: string): boolean {
  if (!src) return false;
  const cleaned = stripAsciiControlChars(src).trim();
  if (!cleaned) return false;
  if (cleaned.startsWith('/') && !cleaned.startsWith('//')) {
    return true;
  }
  try {
    const parsed = new URL(cleaned);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

const SafeMarkdownImage: React.FC<{ src?: string; alt?: string }> = ({ src, alt }) => {
  const [failed, setFailed] = useState(false);
  if (!src || !isSafeImageSrc(src) || failed) {
    return (
      <span
        className="inline-flex items-center gap-1.5 px-2.5 py-1 my-1 rounded-lg border text-xs"
        style={{
          backgroundColor: 'var(--bg-elevated)',
          borderColor: 'var(--border-subtle)',
          color: 'var(--text-muted)',
        }}
      >
        <span>{alt?.trim() || 'Image unavailable'}</span>
      </span>
    );
  }
  return (
    <img
      src={src}
      alt={alt || ''}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className="my-3 max-w-full h-auto rounded-xl border"
      style={{ borderColor: 'var(--border-subtle)' }}
    />
  );
};

function extractReactText(node: React.ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(extractReactText).join('');
  if (React.isValidElement<{ children?: React.ReactNode }>(node)) {
    return extractReactText(node.props.children);
  }
  return '';
}

function buildPreviewDocument(lang: string, code: string): string {
  const lower = lang.toLowerCase();
  if (lower === 'html' || lower === 'htm') {
    if (code.toLowerCase().includes('<html') || code.toLowerCase().includes('<!doctype')) {
      return code;
    }
    return `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;padding:16px;background:#0B0D10;color:#E6E9EF;font-family:system-ui,-apple-system,sans-serif;}</style></head><body>${code}</body></html>`;
  }
  if (lower === 'svg') {
    return `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0B0D10;}</style></head><body>${code}</body></html>`;
  }
  if (lower === 'css') {
    return `<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;padding:24px;background:#0B0D10;color:#E6E9EF;font-family:system-ui,sans-serif;}${code}</style></head><body><div class="preview-demo"><h3>CSS Preview Surface</h3><p>Styled element preview container.</p><button>Interactive Button</button></div></body></html>`;
  }
  const escaped = code.replace(/<\/script/gi, '<\\/script');
  return `<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;padding:16px;background:#0B0D10;color:#E6E9EF;font-family:ui-monospace,monospace;font-size:13px;line-height:1.5;}pre{margin:0;white-space:pre-wrap;color:#93C5FD;}.err{color:#FCA5A5;}</style></head><body><pre id="out"></pre><script>
const out = document.getElementById('out');
const write = (...args) => { out.textContent += args.map(a => typeof a === 'object' ? JSON.stringify(a, null, 2) : String(a)).join(' ') + '\\n'; };
console.log = write; console.info = write; console.warn = write;
console.error = (...args) => { const d = document.createElement('div'); d.className='err'; d.textContent = args.join(' '); out.appendChild(d); };
try { ${escaped} } catch (e) { console.error(e.message || String(e)); }
</script></body></html>`;
}

const FullWidthModal: React.FC<{
  title: string;
  subtitle?: string;
  onClose: () => void;
  headerActions?: React.ReactNode;
  children: React.ReactNode;
}> = ({ title, subtitle, onClose, headerActions, children }) => {
  const prefersReducedMotion = Boolean(useReducedMotion());

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  if (typeof document === 'undefined') return null;

  return createPortal(
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: prefersReducedMotion ? 0.08 : 0.2, ease: EASE_OUT_EXPO }}
      className="fixed inset-0 z-[120] flex items-center justify-center p-3 sm:p-6 bg-black/75"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <motion.div
        initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.9, y: 18 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.93, y: 12 }}
        transition={prefersReducedMotion ? { duration: 0.1 } : SPATIAL_CAMERA_SPRING}
        className="w-full max-w-[96vw] xl:max-w-[1400px] max-h-[88vh] rounded-2xl border shadow-2xl flex flex-col overflow-hidden"
        style={{
          backgroundColor: 'var(--bg-surface-solid)',
          borderColor: 'var(--border-strong)',
          willChange: 'transform, opacity',
        }}
      >
        <div
          className="flex items-center justify-between gap-3 px-4 py-3 border-b shrink-0"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <div className="flex items-center gap-2 min-w-0">
            <span
              className="text-sm font-semibold truncate"
              style={{ color: 'var(--text-primary)' }}
            >
              {title}
            </span>
            {subtitle && (
              <span
                className="text-xs font-mono shrink-0"
                style={{ color: 'var(--text-muted)' }}
              >
                · {subtitle}
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {headerActions}
            <motion.button
              type="button"
              onClick={onClose}
              whileTap={prefersReducedMotion ? undefined : { scale: 0.92 }}
              className="inline-flex items-center justify-center w-7 h-7 rounded-lg border transition-colors cursor-pointer"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-secondary)',
              }}
              aria-label="Close full-width view"
              title="Close (Esc)"
            >
              <X className="w-3.5 h-3.5" />
            </motion.button>
          </div>
        </div>
        <div className="flex-1 min-h-0 overflow-auto p-4">{children}</div>
      </motion.div>
    </motion.div>,
    document.body,
  );
};

const CodeBlock: React.FC<{ language: string; code: string }> = React.memo(({ language, code }) => {
  const isStreaming = useContext(StreamingContext);
  const onCodeFocusZoom = useContext(CodeFocusContext);
  const prefersReducedMotion = Boolean(useReducedMotion());
  const [copied, setCopied] = useState(false);
  const [showPreview, setShowPreview] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [fullWidth, setFullWidth] = useState(false);
  const copyTimerRef = useRef<number | null>(null);
  const normalizedLang = (language || 'text').toLowerCase();
  const canPreview = PREVIEWABLE_LANGS.has(normalizedLang);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const lineCount = useMemo(() => (code ? code.split('\n').length : 0), [code]);
  const isCollapsible = lineCount > 12 && !isStreaming;

  const prismLang = useMemo(() => {
    const map: Record<string, string> = {
      js: 'javascript',
      ts: 'typescript',
      py: 'python',
      sh: 'bash',
      shell: 'bash',
      htm: 'markup',
      html: 'markup',
      svg: 'markup',
      xml: 'markup',
      yml: 'yaml',
    };
    return map[normalizedLang] || normalizedLang;
  }, [normalizedLang]);

  const handleCopy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopied(false);
        copyTimerRef.current = null;
      }, 1800);
    } catch {
      // Ignore clipboard failure
    }
  }, [code]);

  const handleOpenFocus = useCallback(() => {
    onCodeFocusZoom?.();
    setFullWidth(true);
  }, [onCodeFocusZoom]);

  const isCollapsedActive = !showPreview && collapsed && isCollapsible;

  const renderHighlightedCode = (expandedView: boolean) => {
    const applyCollapsedHeight = !expandedView && isCollapsedActive;
    return (
      <motion.div
        initial={false}
        animate={{ height: applyCollapsedHeight ? 176 : 'auto' }}
        transition={
          prefersReducedMotion ? { duration: 0.08 } : { duration: 0.28, ease: EASE_OUT_EXPO }
        }
        className="min-w-0 max-w-full overflow-hidden relative"
      >
        <div className="min-w-0 max-w-full overflow-x-auto p-3.5 sm:p-4 text-[13px] leading-relaxed font-mono">
          <Highlight theme={themes.nightOwl} code={code} language={prismLang}>
            {({ tokens, getLineProps, getTokenProps }) => (
              <pre className="m-0 bg-transparent min-w-max">
                {tokens.map((line, i) => (
                  <div key={i} {...getLineProps({ line })} className="table-row">
                    <span className="table-cell pr-4 text-right select-none text-slate-600 text-xs tabular-nums">
                      {i + 1}
                    </span>
                    <span className="table-cell">
                      {line.map((token, key) => (
                        <span key={key} {...getTokenProps({ token })} />
                      ))}
                    </span>
                  </div>
                ))}
              </pre>
            )}
          </Highlight>
        </div>
        <AnimatePresence initial={false}>
          {applyCollapsedHeight && (
            <motion.div
              key="code-collapse-scrim"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.18, ease: EASE_OUT_EXPO }}
              className="absolute inset-x-0 bottom-0 h-16 flex items-end justify-center pb-2.5 pointer-events-none"
              style={{
                background: 'linear-gradient(180deg, rgba(20,18,17,0) 0%, rgba(20,18,17,0.97) 72%)',
              }}
            >
              <motion.button
                type="button"
                whileHover={prefersReducedMotion ? undefined : { y: -1, scale: 1.02 }}
                whileTap={prefersReducedMotion ? undefined : { scale: 0.96 }}
                onClick={() => setCollapsed(false)}
                className="pointer-events-auto inline-flex items-center gap-1.5 px-3 py-1 rounded-full border text-xs font-medium text-stone-200 bg-[#1F1B19] border-white/15 hover:bg-[#2A2421] transition-colors cursor-pointer"
              >
                <ChevronDown className="w-3.5 h-3.5" />
                <span>Expand all {lineCount} lines</span>
              </motion.button>
            </motion.div>
          )}
        </AnimatePresence>
      </motion.div>
    );
  };

  return (
    <>
      <motion.div
        onDoubleClick={handleOpenFocus}
        whileHover={prefersReducedMotion ? undefined : { y: -1 }}
        transition={{ duration: 0.16, ease: EASE_OUT_EXPO }}
        className="my-4 min-w-0 max-w-full rounded-xl border overflow-hidden shadow-[0_12px_32px_-16px_rgba(0,0,0,0.6)]"
        style={{ borderColor: 'var(--border-subtle)', backgroundColor: '#141211' }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 bg-[#1C1917] border-b border-white/10">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-xs font-mono text-stone-200 lowercase select-none">
              {normalizedLang}
            </span>
            <span className="text-[11px] font-mono text-stone-400 tabular-nums select-none">
              · {lineCount} {lineCount === 1 ? 'line' : 'lines'}
            </span>
          </div>
          <div className="flex items-center gap-1">
            {canPreview && (
              <motion.button
                type="button"
                whileHover={prefersReducedMotion ? undefined : { y: -0.5 }}
                whileTap={prefersReducedMotion ? undefined : { scale: 0.94 }}
                onClick={() => {
                  setCollapsed(false);
                  setShowPreview((p) => !p);
                }}
                className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                  showPreview
                    ? 'bg-sky-500/20 text-sky-300 border border-sky-500/30'
                    : 'text-stone-300 hover:text-white hover:bg-white/10'
                }`}
              >
                {showPreview ? (
                  <>
                    <Code2 className="w-3.5 h-3.5" />
                    Code
                  </>
                ) : (
                  <>
                    <Eye className="w-3.5 h-3.5" />
                    Preview
                  </>
                )}
              </motion.button>
            )}
            {isCollapsible && !showPreview && (
              <motion.button
                type="button"
                whileHover={prefersReducedMotion ? undefined : { y: -0.5 }}
                whileTap={prefersReducedMotion ? undefined : { scale: 0.94 }}
                onClick={() => setCollapsed((c) => !c)}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs font-medium text-stone-300 hover:text-white hover:bg-white/10 transition-colors whitespace-nowrap cursor-pointer"
                title={collapsed ? 'Expand code block' : 'Collapse code block'}
              >
                <motion.span
                  animate={{ rotate: collapsed ? 180 : 0 }}
                  transition={prefersReducedMotion ? { duration: 0.08 } : { duration: 0.22, ease: EASE_OUT_EXPO }}
                  className="inline-flex"
                >
                  <ChevronUp className="w-3.5 h-3.5" />
                </motion.span>
                <span>{collapsed ? 'Expand' : 'Collapse'}</span>
              </motion.button>
            )}
            <motion.button
              type="button"
              onClick={handleOpenFocus}
              whileHover={prefersReducedMotion ? undefined : { y: -0.5 }}
              whileTap={prefersReducedMotion ? undefined : { scale: 0.94 }}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs font-medium text-stone-300 hover:text-white hover:bg-white/10 transition-colors whitespace-nowrap cursor-pointer"
              title="Spatial focus view (or double-click code block)"
            >
              <Maximize2 className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Focus</span>
            </motion.button>
            <motion.button
              type="button"
              onClick={handleCopy}
              whileHover={prefersReducedMotion ? undefined : { y: -0.5 }}
              whileTap={prefersReducedMotion ? undefined : { scale: 0.94 }}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs font-medium text-stone-300 hover:text-white hover:bg-white/10 transition-colors whitespace-nowrap cursor-pointer"
            >
              <AnimatePresence mode="wait" initial={false}>
                {copied ? (
                  <motion.span
                    key="copied-icon"
                    initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.55, rotate: -22 }}
                    animate={{ opacity: 1, scale: 1, rotate: 0 }}
                    exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.65 }}
                    transition={{ type: 'spring', stiffness: 520, damping: 24 }}
                    className="inline-flex items-center gap-1 text-emerald-400"
                  >
                    <Check className="w-3.5 h-3.5" />
                    <span>Copied</span>
                  </motion.span>
                ) : (
                  <motion.span
                    key="copy-icon"
                    initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.7 }}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.7 }}
                    transition={{ duration: 0.14 }}
                    className="inline-flex items-center gap-1"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    <span>Copy</span>
                  </motion.span>
                )}
              </AnimatePresence>
            </motion.button>
          </div>
        </div>

        {showPreview && canPreview ? (
          <div className="bg-[#141211]">
            <iframe
              title={`Live preview (${normalizedLang})`}
              sandbox="allow-scripts"
              srcDoc={buildPreviewDocument(normalizedLang, code)}
              className="w-full h-[360px] border-0 bg-[#141211]"
            />
          </div>
        ) : (
          renderHighlightedCode(false)
        )}
      </motion.div>

      <AnimatePresence>
        {fullWidth && (
          <FullWidthModal
            title={`${normalizedLang.toUpperCase()} Code`}
            subtitle={`${lineCount} ${lineCount === 1 ? 'line' : 'lines'}`}
            onClose={() => setFullWidth(false)}
            headerActions={
              <motion.button
                type="button"
                onClick={handleCopy}
                whileTap={prefersReducedMotion ? undefined : { scale: 0.94 }}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs font-medium transition-colors cursor-pointer"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              >
                {copied ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-400" />
                    Copied
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    Copy
                  </>
                )}
              </motion.button>
            }
          >
            <div className="rounded-xl border overflow-hidden" style={{ backgroundColor: '#141211', borderColor: 'var(--border-subtle)' }}>
              {renderHighlightedCode(true)}
            </div>
          </FullWidthModal>
        )}
      </AnimatePresence>
    </>
  );
});
CodeBlock.displayName = 'CodeBlock';

const InteractiveTable: React.FC<{ children?: React.ReactNode }> = React.memo(({ children }) => {
  const isStreaming = useContext(StreamingContext);
  const tableRef = useRef<HTMLTableElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const [copied, setCopied] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [fullWidth, setFullWidth] = useState(false);
  const [dims, setDims] = useState<{ rows: number; cols: number }>({ rows: 0, cols: 0 });

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    const tableEl = tableRef.current;
    if (!tableEl) return;
    const bodyRows = tableEl.querySelectorAll('tbody tr').length;
    const headerCols =
      tableEl.querySelectorAll('thead tr:first-child th').length ||
      tableEl.querySelectorAll('tr:first-child td').length;
    setDims((prev) =>
      prev.rows === bodyRows && prev.cols === headerCols
        ? prev
        : { rows: bodyRows, cols: headerCols },
    );
  }, [children]);

  const handleCopyTable = useCallback(async () => {
    const tableEl = tableRef.current;
    if (!tableEl) return;
    try {
      const rows = Array.from(tableEl.querySelectorAll('tr'));
      const mdLines: string[] = [];
      rows.forEach((tr, idx) => {
        const cells = Array.from(tr.querySelectorAll('th, td')).map((cell) =>
          (cell.textContent || '').replace(/\s+/g, ' ').replace(/\|/g, '\\|').trim(),
        );
        if (cells.length === 0) return;
        mdLines.push(`| ${cells.join(' | ')} |`);
        if (idx === 0) {
          mdLines.push(`| ${cells.map(() => '---').join(' | ')} |`);
        }
      });
      await navigator.clipboard.writeText(mdLines.join('\n'));
      setCopied(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopied(false);
        copyTimerRef.current = null;
      }, 1800);
    } catch {
      // Ignore clipboard failure
    }
  }, []);

  const canCollapse = dims.rows > 5 && !isStreaming;

  return (
    <>
      <div
        className="my-4 min-w-0 max-w-full rounded-xl border overflow-hidden"
        style={{
          borderColor: 'var(--border-subtle)',
          backgroundColor: 'var(--bg-surface-solid)',
        }}
      >
        <div
          className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 border-b"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <div className="flex items-center gap-1.5 text-[11px] font-mono select-none" style={{ color: 'var(--text-muted)' }}>
            <Table2 className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent-primary)' }} />
            <span>Comparison Table</span>
            {dims.rows > 0 && (
              <span className="tabular-nums">
                · {dims.rows} {dims.rows === 1 ? 'row' : 'rows'}
                {dims.cols > 0 ? ` × ${dims.cols} cols` : ''}
              </span>
            )}
          </div>
          <div className="flex items-center gap-1">
            {canCollapse && (
              <button
                type="button"
                onClick={() => setCollapsed((c) => !c)}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium transition-colors cursor-pointer"
                style={{ color: 'var(--text-secondary)' }}
                title={collapsed ? 'Expand full table' : 'Collapse table'}
              >
                {collapsed ? (
                  <>
                    <ChevronDown className="w-3 h-3" />
                    Expand
                  </>
                ) : (
                  <>
                    <ChevronUp className="w-3 h-3" />
                    Collapse
                  </>
                )}
              </button>
            )}
            <button
              type="button"
              onClick={() => setFullWidth(true)}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium transition-colors cursor-pointer"
              style={{ color: 'var(--text-secondary)' }}
              title="Open table in full-width view"
            >
              <Maximize2 className="w-3 h-3" />
              <span className="hidden sm:inline">Full width</span>
            </button>
            <button
              type="button"
              onClick={handleCopyTable}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium transition-colors cursor-pointer"
              style={{ color: 'var(--text-secondary)' }}
              title="Copy table as Markdown"
            >
              {copied ? (
                <>
                  <Check className="w-3 h-3 text-emerald-400" />
                  Copied
                </>
              ) : (
                <>
                  <Copy className="w-3 h-3" />
                  Copy
                </>
              )}
            </button>
          </div>
        </div>

        <div
          className={`min-w-0 max-w-full overflow-x-auto relative ${
            collapsed && canCollapse ? 'max-h-[230px] overflow-y-hidden' : ''
          }`}
        >
          <table ref={tableRef} className="w-full border-collapse text-sm text-left">
            {children}
          </table>
          {collapsed && canCollapse && (
            <div
              className="absolute inset-x-0 bottom-0 h-16 flex items-end justify-center pb-2.5 pointer-events-none"
              style={{
                background:
                  'linear-gradient(180deg, transparent 0%, var(--bg-surface-solid) 78%)',
              }}
            >
              <button
                type="button"
                onClick={() => setCollapsed(false)}
                className="pointer-events-auto inline-flex items-center gap-1.5 px-3 py-1 rounded-full border text-xs font-medium transition-colors cursor-pointer"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--accent-border)',
                  color: 'var(--text-primary)',
                }}
              >
                <ChevronDown className="w-3.5 h-3.5" style={{ color: 'var(--accent-primary)' }} />
                <span>Show all {dims.rows} rows</span>
              </button>
            </div>
          )}
        </div>
      </div>

      {fullWidth && (
        <FullWidthModal
          title="Comparison Table"
          subtitle={dims.rows > 0 ? `${dims.rows} rows × ${dims.cols} columns` : undefined}
          onClose={() => setFullWidth(false)}
          headerActions={
            <button
              type="button"
              onClick={handleCopyTable}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs font-medium transition-colors cursor-pointer"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            >
              {copied ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-400" />
                  Copied
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" />
                  Copy Table
                </>
              )}
            </button>
          }
        >
          <div
            className="overflow-x-auto rounded-xl border"
            style={{
              borderColor: 'var(--border-subtle)',
              backgroundColor: 'var(--bg-surface)',
            }}
          >
            <table className="w-full border-collapse text-sm text-left">{children}</table>
          </div>
        </FullWidthModal>
      )}
    </>
  );
});
InteractiveTable.displayName = 'InteractiveTable';

const REMARK_PLUGINS = [remarkGfm, remarkMath];
const REHYPE_PLUGINS: Parameters<typeof ReactMarkdown>[0]['rehypePlugins'] = [
  [rehypeKatex, { maxExpand: 200, maxSize: 20, throwOnError: false }],
];

// Module-level stable component map prevents React from unmounting/remounting
// headings, lists, tables, and code blocks on every streaming frame (zero jitter/vibration).
const MARKDOWN_COMPONENTS: Components = {
  h1: ({ children }) => {
    const slug = slugifyHeading(extractReactText(children));
    return (
      <h1
        data-section-slug={slug}
        className="font-display text-2xl font-semibold mt-5 mb-2.5 tracking-tight scroll-mt-16 rounded-md transition-colors"
        style={{ color: 'var(--text-primary)' }}
      >
        {children}
      </h1>
    );
  },
  h2: ({ children }) => {
    const slug = slugifyHeading(extractReactText(children));
    return (
      <h2
        data-section-slug={slug}
        className="font-display text-xl font-semibold mt-5 mb-2 tracking-tight scroll-mt-16 rounded-md transition-colors"
        style={{ color: 'var(--text-primary)' }}
      >
        {children}
      </h2>
    );
  },
  h3: ({ children }) => {
    const slug = slugifyHeading(extractReactText(children));
    return (
      <h3
        data-section-slug={slug}
        className="font-display text-base font-semibold mt-4 mb-1.5 scroll-mt-16 rounded-md transition-colors"
        style={{ color: 'var(--text-primary)' }}
      >
        {children}
      </h3>
    );
  },
  p: ({ children }) => (
    <p className="leading-[1.72] max-w-[72ch]" style={{ color: 'var(--text-secondary)' }}>
      {children}
    </p>
  ),
  ul: ({ children }) => (
    <ul className="list-disc pl-5 space-y-1.5 max-w-[72ch]" style={{ color: 'var(--text-secondary)' }}>
      {children}
    </ul>
  ),
  ol: ({ children }) => (
    <ol className="list-decimal pl-5 space-y-1.5 max-w-[72ch]" style={{ color: 'var(--text-secondary)' }}>
      {children}
    </ol>
  ),
  li: ({ children }) => <li className="leading-[1.68]">{children}</li>,
  strong: ({ children }) => (
    <strong className="font-semibold" style={{ color: 'var(--text-primary)' }}>
      {children}
    </strong>
  ),
  blockquote: ({ children }) => (
    <blockquote
      className="my-3 px-4 py-3 rounded-xl border italic"
      style={{
        backgroundColor: 'var(--bg-elevated)',
        borderColor: 'var(--border-subtle)',
        color: 'var(--text-secondary)',
      }}
    >
      {children}
    </blockquote>
  ),
  hr: () => <hr className="my-5" style={{ borderColor: 'var(--border-subtle)' }} />,
  a: ({ href, children }) =>
    isSafeHref(href) ? (
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className="underline underline-offset-4 break-words [overflow-wrap:anywhere] transition-opacity hover:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-2 rounded-xs"
        style={{ color: 'var(--accent-primary)' }}
      >
        {children}
      </a>
    ) : (
      <span>{children}</span>
    ),
  img: ({ src, alt }) => <SafeMarkdownImage src={src} alt={alt} />,
  table: ({ children }) => <InteractiveTable>{children}</InteractiveTable>,
  thead: ({ children }) => (
    <thead
      className="border-b"
      style={{
        backgroundColor: 'var(--bg-elevated)',
        borderColor: 'var(--border-subtle)',
        color: 'var(--text-primary)',
      }}
    >
      {children}
    </thead>
  ),
  th: ({ children }) => (
    <th className="px-4 py-2.5 font-semibold text-xs whitespace-nowrap">{children}</th>
  ),
  td: ({ children }) => (
    <td
      className="px-4 py-2.5 border-t tabular-nums align-top"
      style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
    >
      {children}
    </td>
  ),
  code: ({ className, children }) => {
    const match = /language-([\w-]+)/.exec(className || '');
    const text = String(children).replace(/\n$/, '');
    const isBlock = Boolean(match) || text.includes('\n');
    if (isBlock) {
      return <CodeBlock language={match ? match[1] : 'text'} code={text} />;
    }
    return (
      <code
        className="px-1.5 py-0.5 rounded-md border font-mono text-[13px] break-words [overflow-wrap:anywhere]"
        style={{
          backgroundColor: 'var(--bg-elevated)',
          borderColor: 'var(--border-subtle)',
          color: 'var(--accent-primary)',
        }}
      >
        {children}
      </code>
    );
  },
  pre: ({ children }) => <>{children}</>,
};

interface MarkdownSegmentProps {
  content: string;
  shouldStabilize: boolean;
  streamClass: string;
}

const MarkdownSegment: React.FC<MarkdownSegmentProps> = React.memo(
  ({ content, shouldStabilize, streamClass }) => {
    const renderedText = useMemo(
      () => (shouldStabilize ? stabilizeStreamingMarkdown(content) : content),
      [content, shouldStabilize],
    );

    return (
      <div
        className={`ultron-prose min-w-0 max-w-full text-[15.5px] sm:text-[16px] leading-[1.74] space-y-4 break-words${streamClass}`}
        style={{ color: 'var(--text-primary)' }}
      >
        <ReactMarkdown
          remarkPlugins={REMARK_PLUGINS}
          rehypePlugins={REHYPE_PLUGINS}
          components={MARKDOWN_COMPONENTS}
        >
          {renderedText}
        </ReactMarkdown>
      </div>
    );
  },
);
MarkdownSegment.displayName = 'MarkdownSegment';

export const MarkdownRenderer: React.FC<MarkdownRendererProps> = React.memo(
  ({
    content,
    isStreaming = false,
    justFinished = false,
    reducedMotion = false,
    showSectionPills = true,
    showMentorCards = true,
    allowTables = true,
    onSubmitClarification,
    clarificationDisabled = false,
    onCodeFocusZoom,
  }) => {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const [activeSlug, setActiveSlug] = useState<string | null>(null);
    const osReducedMotion = useReducedMotion();
    const effectiveReducedMotion = Boolean(reducedMotion || osReducedMotion);

    const sanitizedContent = useMemo(() => {
      return sanitizeResponseMarkdown(content, {
        preserveCodeBlocks: true,
        allowTables,
      });
    }, [content, allowTables]);

    const parsedMentor = useMemo(
      () => parseMentorBlocks(sanitizedContent, { isStreaming }),
      [sanitizedContent, isStreaming],
    );

    const sectionNavItems = useMemo(() => {
      if (!showSectionPills) return [];
      const proseOnly = parsedMentor.segments
        .filter((s): s is Extract<typeof s, { type: 'markdown' }> => s.type === 'markdown')
        .map((s) => s.content)
        .join('\n\n');
      const extracted = extractMarkdownHeadings(proseOnly);
      const slugOccurrenceMap = new Map<string, number>();
      return extracted.map((h) => {
        const baseSlug = slugifyHeading(h.text);
        const occ = slugOccurrenceMap.get(baseSlug) || 0;
        slugOccurrenceMap.set(baseSlug, occ + 1);
        return {
          key: h.slug,
          text: h.text,
          baseSlug,
          occ,
          pillKey: `${baseSlug}-${occ}`,
        };
      });
    }, [parsedMentor.segments, showSectionPills]);

    const handleJumpToSection = useCallback(
      (baseSlug: string, occurrenceIndex: number) => {
        const root = containerRef.current;
        if (!root) return;
        const matches = Array.from(
          root.querySelectorAll<HTMLElement>(`[data-section-slug="${baseSlug}"]`),
        );
        const target = matches[occurrenceIndex] || matches[0];
        if (!target) return;

        target.scrollIntoView({
          behavior: effectiveReducedMotion ? 'auto' : 'smooth',
          block: 'start',
        });
        setActiveSlug(`${baseSlug}-${occurrenceIndex}`);
        target.classList.remove('ultron-section-highlight');
        void target.offsetWidth;
        target.classList.add('ultron-section-highlight');
        window.setTimeout(() => {
          target.classList.remove('ultron-section-highlight');
        }, 950);
      },
      [effectiveReducedMotion],
    );

    const streamClass =
      !effectiveReducedMotion && isStreaming
        ? ' ultron-streaming-prose'
        : !effectiveReducedMotion && justFinished
          ? ' ultron-streaming-complete'
          : '';

    const lastMarkdownIdx = useMemo(() => {
      for (let i = parsedMentor.segments.length - 1; i >= 0; i--) {
        if (parsedMentor.segments[i].type === 'markdown') {
          return i;
        }
      }
      return -1;
    }, [parsedMentor.segments]);

    return (
      <CodeFocusContext.Provider value={onCodeFocusZoom}>
        <StreamingContext.Provider value={isStreaming}>
        <div ref={containerRef} className="min-w-0 max-w-full">
          {sectionNavItems.length >= 2 && (
            <nav
              aria-label="Response sections"
              className="mb-3.5 flex items-center gap-1.5 overflow-x-auto pb-1 no-scrollbar"
            >
              <span
                className="inline-flex items-center gap-1 text-xs font-mono uppercase tracking-wider shrink-0 pr-1 select-none"
                style={{ color: 'var(--text-muted)' }}
              >
                <Hash className="w-3.5 h-3.5" style={{ color: 'var(--accent-primary)' }} />
                Sections
              </span>
              {sectionNavItems.map((item) => {
                const isActive = activeSlug === item.pillKey;
                return (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => handleJumpToSection(item.baseSlug, item.occ)}
                    className="min-h-[32px] inline-flex items-center px-3 py-1 rounded-full border text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer touch-manipulation"
                    style={{
                      backgroundColor: isActive ? 'var(--accent-soft)' : 'var(--bg-elevated)',
                      borderColor: isActive ? 'var(--accent-border)' : 'var(--border-subtle)',
                      color: isActive ? 'var(--text-primary)' : 'var(--text-secondary)',
                    }}
                  >
                    {item.text}
                  </button>
                );
              })}
            </nav>
          )}

          <div className="space-y-3.5 min-w-0 max-w-full">
            {parsedMentor.segments.map((segment, idx) => {
              if (segment.type === 'goal-card') {
                if (!showMentorCards) {
                  const fallbackLines = [
                    segment.data.headline ? `**${segment.data.headline}**` : '',
                    segment.data.summary || '',
                  ].filter(Boolean);
                  if (fallbackLines.length === 0) return null;
                  return (
                    <MarkdownSegment
                      key={segment.key}
                      content={fallbackLines.join('\n\n')}
                      shouldStabilize={false}
                      streamClass=""
                    />
                  );
                }
                return (
                  <GoalHighlightCard
                    key={segment.key}
                    data={segment.data}
                    reducedMotion={effectiveReducedMotion}
                  />
                );
              }
              if (segment.type === 'clarify-card') {
                if (!showMentorCards) {
                  const fallbackLines = [
                    segment.data.title ? `**${segment.data.title}**` : '',
                    segment.data.subtitle || '',
                    ...segment.data.questions.flatMap((q) => [
                      q.question ? `- ${q.question}` : '',
                      ...q.options.map((opt) => `  - ${opt}`),
                    ]),
                  ].filter(Boolean);
                  if (fallbackLines.length === 0) return null;
                  return (
                    <MarkdownSegment
                      key={segment.key}
                      content={fallbackLines.join('\n')}
                      shouldStabilize={false}
                      streamClass=""
                    />
                  );
                }
                return (
                  <InteractiveClarifyCard
                    key={segment.key}
                    data={segment.data}
                    onSubmit={onSubmitClarification}
                    disabled={clarificationDisabled || isStreaming}
                    reducedMotion={effectiveReducedMotion}
                  />
                );
              }

              const isTrailingMarkdown =
                idx === lastMarkdownIdx && !parsedMentor.pendingBlock;
              const segStreamClass = isTrailingMarkdown ? streamClass : '';

              return (
                <MarkdownSegment
                  key={segment.key}
                  content={segment.content}
                  shouldStabilize={isStreaming && isTrailingMarkdown}
                  streamClass={segStreamClass}
                />
              );
            })}

            {isStreaming && showMentorCards && parsedMentor.pendingBlock && (
              <PendingMentorCardPlaceholder kind={parsedMentor.pendingBlock} />
            )}
          </div>
        </div>
      </StreamingContext.Provider>
      </CodeFocusContext.Provider>
    );
  },
);
MarkdownRenderer.displayName = 'MarkdownRenderer';
