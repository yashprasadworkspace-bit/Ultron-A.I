import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronRight,
  Code2,
  Copy,
  Download,
  Eye,
  Maximize2,
  MessageSquarePlus,
  Pause,
  Play,
  RefreshCw,
  Repeat2,
  RotateCcw,
  Sparkles,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { Highlight, themes } from 'prism-react-renderer';
import type { MediaType, ThinkingStep } from '../types/ultron';
import { EASE_OUT_EXPO } from '../lib/motionPresets';

interface MediaViewerProps {
  mediaType: MediaType;
  mediaPayload: string;
  mediaBadge?: string;
  enhancedPrompt?: string;
  thinkingSteps?: ThinkingStep[];
  onReusePrompt?: () => void;
  onRegenerate?: () => void;
  onUseInChat?: () => void;
}

function isSafeMediaUrl(url: string, kind: 'image' | 'video'): boolean {
  const trimmed = url.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('/api/media/assets/')) {
    return /^\/api\/media\/assets\/[a-f0-9]{16,64}\.(png|jpg|webp|mp4)$/i.test(trimmed);
  }
  if (kind === 'image' && /^data:image\/(png|jpeg|jpg|webp|gif);base64,/i.test(trimmed)) {
    return true;
  }
  if (kind === 'video' && /^data:video\/(mp4|webm);base64,/i.test(trimmed)) {
    return true;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function buildDownloadHref(url: string): string {
  if (url.startsWith('/api/media/assets/')) {
    return `${url}${url.includes('?') ? '&' : '?'}download=1`;
  }
  return url;
}

function resolveFileExtension(url: string, fallbackExt: string): string {
  const match = url.match(/\.([a-z0-9]{2,5})(?:$|\?)/i);
  if (match) return match[1].toLowerCase();
  if (url.startsWith('data:image/jpeg')) return 'jpg';
  if (url.startsWith('data:image/webp')) return 'webp';
  return fallbackExt;
}

export const MediaViewer: React.FC<MediaViewerProps> = ({
  mediaType,
  mediaPayload,
  mediaBadge,
  enhancedPrompt,
  thinkingSteps,
  onReusePrompt,
  onRegenerate,
  onUseInChat,
}) => {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [isPlaying, setIsPlaying] = useState(true);
  const [replayNonce, setReplayNonce] = useState(0);
  const [mediaLoadError, setMediaLoadError] = useState(false);
  const [promptExpanded, setPromptExpanded] = useState(false);
  const [copiedPrompt, setCopiedPrompt] = useState(false);
  const [copiedCanvasCode, setCopiedCanvasCode] = useState(false);
  const [canvasTab, setCanvasTab] = useState<'preview' | 'code'>('preview');
  const [canvasFullscreen, setCanvasFullscreen] = useState(false);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [zoomed, setZoomed] = useState(false);

  const resolvedEnhancedPrompt = useMemo(() => {
    if (enhancedPrompt && enhancedPrompt.trim()) return enhancedPrompt.trim();
    const step = thinkingSteps?.find((s) => s.role === 'Prompt Enhancer');
    return step?.summary?.trim() || '';
  }, [enhancedPrompt, thinkingSteps]);

  const svgDataUri = useMemo(() => {
    if (mediaType !== 'svg' || !mediaPayload) return '';
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(mediaPayload)}`;
  }, [mediaType, mediaPayload]);

  const isHostedAsset = mediaPayload.startsWith('/api/media/assets/');
  const isLargeForCloud = !isHostedAsset && mediaPayload.length > 420_000;

  const payloadMetaLabel = useMemo(() => {
    if (!mediaPayload) return '';
    if (isHostedAsset) return 'HD Asset';
    const kb = Math.max(1, Math.round(mediaPayload.length / 1024));
    return `${kb} KB`;
  }, [mediaPayload, isHostedAsset]);

  // Close image lightbox or interactive canvas fullscreen on Escape
  useEffect(() => {
    if (!lightboxOpen && !canvasFullscreen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setLightboxOpen(false);
        setZoomed(false);
        setCanvasFullscreen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [lightboxOpen, canvasFullscreen]);

  if (!mediaPayload || mediaType === 'none') {
    return null;
  }

  const handleDownloadSvg = () => {
    const blob = new Blob([mediaPayload], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `ultron-vector-${Date.now()}.svg`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleDownloadHtml = () => {
    const blob = new Blob([mediaPayload], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `ultron-motion-scene-${Date.now()}.html`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleDownloadMedia = (fallbackExt: string) => {
    const ext = resolveFileExtension(mediaPayload, fallbackExt);
    const a = document.createElement('a');
    a.href = buildDownloadHref(mediaPayload);
    a.download = `ultron-studio-${Date.now()}.${ext}`;
    a.click();
  };

  const handleCopyEnhancedPrompt = async () => {
    if (!resolvedEnhancedPrompt) return;
    try {
      await navigator.clipboard.writeText(resolvedEnhancedPrompt);
      setCopiedPrompt(true);
      window.setTimeout(() => setCopiedPrompt(false), 1800);
    } catch {
      // Ignore clipboard failures
    }
  };

  const handleCopyCanvasCode = async () => {
    if (!mediaPayload) return;
    try {
      await navigator.clipboard.writeText(mediaPayload);
      setCopiedCanvasCode(true);
      window.setTimeout(() => setCopiedCanvasCode(false), 1800);
    } catch {
      // Ignore clipboard failures
    }
  };

  const handleToggleCanvas = () => {
    setIsPlaying((prev) => !prev);
    iframeRef.current?.contentWindow?.postMessage('toggle', '*');
  };

  const handleReplayCanvas = () => {
    setIsPlaying(true);
    setReplayNonce((n) => n + 1);
  };

  const renderEnhancedPromptBadge = () => {
    if (!resolvedEnhancedPrompt) return null;
    return (
      <div
        className="px-3.5 py-2 border-b"
        style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-canvas)' }}
      >
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setPromptExpanded((prev) => !prev)}
            className="inline-flex items-center gap-1.5 text-[11px] font-medium cursor-pointer transition-opacity hover:opacity-90 min-w-0"
            style={{ color: 'var(--accent-primary)' }}
          >
            <Sparkles className="w-3 h-3 shrink-0" />
            <span className="truncate">Enhanced Prompt</span>
            {promptExpanded ? (
              <ChevronDown className="w-3 h-3 shrink-0" />
            ) : (
              <ChevronRight className="w-3 h-3 shrink-0" />
            )}
          </button>

          {promptExpanded && (
            <button
              type="button"
              onClick={() => void handleCopyEnhancedPrompt()}
              className="inline-flex items-center gap-1 text-[10.5px] px-2 py-0.5 rounded-md border cursor-pointer shrink-0"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-secondary)',
              }}
            >
              {copiedPrompt ? (
                <>
                  <Check className="w-3 h-3 text-emerald-400" />
                  Copied
                </>
              ) : (
                <>
                  <Copy className="w-3 h-3" />
                  Copy Prompt
                </>
              )}
            </button>
          )}
        </div>

        <AnimatePresence initial={false}>
          {promptExpanded && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              transition={{ duration: 0.18, ease: EASE_OUT_EXPO }}
              className="overflow-hidden"
            >
              <p
                className="mt-2 text-xs leading-relaxed select-text"
                style={{ color: 'var(--text-secondary)' }}
              >
                {resolvedEnhancedPrompt}
              </p>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    );
  };

  const renderFooter = (label: string, accentLabel: boolean, primaryAction: React.ReactNode) => (
    <div
      className="px-3.5 sm:px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 border-t"
      style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-surface-solid)' }}
    >
      <div className="flex items-center gap-2 flex-wrap min-w-0">
        <span
          className={`text-xs truncate ${accentLabel ? 'font-medium' : ''}`}
          style={{ color: accentLabel ? 'var(--accent-primary)' : 'var(--text-muted)' }}
        >
          {label}
        </span>
        {payloadMetaLabel && (
          <span
            className="text-[10.5px] font-mono px-1.5 py-0.5 rounded border"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-muted)',
            }}
          >
            {payloadMetaLabel}
          </span>
        )}
        {isLargeForCloud && (
          <span
            className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-400/25"
            title="Download locally to keep a permanent copy — inline payloads over 420KB are kept in-session to stay within Firestore document limits."
          >
            Session-only (&gt;420KB)
          </span>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {onRegenerate && (
          <button
            type="button"
            onClick={onRegenerate}
            title="Generate a fresh variation with the same prompt"
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border ultron-press whitespace-nowrap shrink-0 cursor-pointer"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-secondary)',
            }}
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Regenerate
          </button>
        )}
        {onReusePrompt && (
          <button
            type="button"
            onClick={onReusePrompt}
            title="Load prompt back into the composer to remix"
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border ultron-press whitespace-nowrap shrink-0 cursor-pointer"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-secondary)',
            }}
          >
            <Repeat2 className="w-3.5 h-3.5" />
            Remix
          </button>
        )}
        {onUseInChat && (
          <button
            type="button"
            onClick={onUseInChat}
            title="Attach this media context and switch to Chat mode"
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border ultron-press whitespace-nowrap shrink-0 cursor-pointer"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-secondary)',
            }}
          >
            <MessageSquarePlus className="w-3.5 h-3.5" />
            Use in Chat
          </button>
        )}
        {primaryAction}
      </div>
    </div>
  );

  if (mediaType === 'image') {
    const safeUrl = isSafeMediaUrl(mediaPayload, 'image') ? mediaPayload : '';
    const imgExt = resolveFileExtension(mediaPayload, 'png').toUpperCase();

    return (
      <>
        <motion.div
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.24, ease: EASE_OUT_EXPO }}
          className="my-3 rounded-2xl border overflow-hidden shadow-[0_12px_36px_rgba(0,0,0,0.22)]"
          style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-surface-solid)' }}
        >
          {renderEnhancedPromptBadge()}

          <div className="relative bg-[#07090E] group">
            {mediaLoadError || !safeUrl ? (
              <div className="h-56 flex flex-col items-center justify-center gap-2 text-xs text-slate-400 px-4 text-center">
                <AlertCircle className="w-5 h-5 text-amber-400" />
                <span>Preview unavailable — use Download or Regenerate below.</span>
              </div>
            ) : (
              <>
                <img
                  src={safeUrl}
                  alt="Generated photorealistic studio visual"
                  referrerPolicy="no-referrer"
                  onError={() => setMediaLoadError(true)}
                  onClick={() => setLightboxOpen(true)}
                  className="w-full max-h-[540px] object-contain mx-auto block cursor-zoom-in transition-transform duration-300"
                />
                <button
                  type="button"
                  onClick={() => setLightboxOpen(true)}
                  title="Inspect full resolution"
                  aria-label="Open full resolution image lightbox"
                  className="absolute top-3 right-3 p-2 rounded-xl bg-black/60 hover:bg-black/80 text-white border border-white/15 opacity-90 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity backdrop-blur-md cursor-pointer"
                >
                  <Maximize2 className="w-4 h-4" />
                </button>
              </>
            )}
          </div>

          {renderFooter(
            mediaBadge || 'Gemini HD Image Studio',
            false,
            <button
              type="button"
              disabled={!safeUrl}
              onClick={() => handleDownloadMedia('png')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border ultron-press whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            >
              <Download className="w-3.5 h-3.5" />
              Download {imgExt}
            </button>,
          )}
        </motion.div>

        {/* Full-Resolution Image Lightbox / Zoom Modal */}
        <AnimatePresence>
          {lightboxOpen && safeUrl && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.18 }}
              onClick={() => {
                setLightboxOpen(false);
                setZoomed(false);
              }}
              className="fixed inset-0 z-50 bg-black/90 backdrop-blur-md flex flex-col"
              role="dialog"
              aria-modal="true"
              aria-label="High-resolution image preview"
            >
              <div
                className="px-4 sm:px-6 py-3 flex items-center justify-between gap-3 border-b border-white/10"
                onClick={(e) => e.stopPropagation()}
              >
                <span className="text-xs sm:text-sm font-medium text-white/90 truncate">
                  {mediaBadge || 'HD Studio Preview'}
                </span>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => setZoomed((z) => !z)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 text-white text-xs font-medium cursor-pointer"
                  >
                    {zoomed ? <ZoomOut className="w-3.5 h-3.5" /> : <ZoomIn className="w-3.5 h-3.5" />}
                    {zoomed ? 'Fit' : '2x Zoom'}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDownloadMedia('png')}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 text-white text-xs font-medium cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Download
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setLightboxOpen(false);
                      setZoomed(false);
                    }}
                    aria-label="Close lightbox"
                    className="p-2 rounded-lg bg-white/10 hover:bg-white/20 text-white cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>

              <div
                className="flex-1 overflow-auto flex items-center justify-center p-4 sm:p-8"
                onClick={(e) => e.stopPropagation()}
              >
                <img
                  src={safeUrl}
                  alt="Full-resolution studio visual"
                  referrerPolicy="no-referrer"
                  onClick={() => setZoomed((z) => !z)}
                  className={
                    zoomed
                      ? 'max-w-none w-[160%] sm:w-[140%] h-auto rounded-xl cursor-zoom-out shadow-2xl'
                      : 'max-w-full max-h-[82vh] object-contain rounded-xl cursor-zoom-in shadow-2xl'
                  }
                />
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </>
    );
  }

  if (mediaType === 'svg') {
    return (
      <motion.div
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.24, ease: EASE_OUT_EXPO }}
        className="my-3 rounded-2xl border overflow-hidden shadow-[0_12px_36px_rgba(0,0,0,0.2)]"
        style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-surface-solid)' }}
      >
        {renderEnhancedPromptBadge()}
        <div className="bg-[#080A0F] p-2">
          {mediaLoadError ? (
            <div className="h-52 flex flex-col items-center justify-center gap-2 text-xs text-slate-400">
              <AlertCircle className="w-5 h-5 text-amber-400" />
              <span>SVG preview could not render — download the vector source below.</span>
            </div>
          ) : (
            <img
              src={svgDataUri}
              alt="Vector Studio generated SVG diagram"
              referrerPolicy="no-referrer"
              onError={() => setMediaLoadError(true)}
              className="w-full max-h-[460px] object-contain rounded-xl mx-auto block"
            />
          )}
        </div>
        {renderFooter(
          mediaBadge || 'Vector Diagram Studio (SVG)',
          true,
          <button
            type="button"
            onClick={handleDownloadSvg}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border ultron-press whitespace-nowrap shrink-0 cursor-pointer"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          >
            <Download className="w-3.5 h-3.5" />
            Download SVG
          </button>,
        )}
      </motion.div>
    );
  }

  if (mediaType === 'video') {
    const safeUrl = isSafeMediaUrl(mediaPayload, 'video') ? mediaPayload : '';

    return (
      <motion.div
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.24, ease: EASE_OUT_EXPO }}
        className="my-3 rounded-2xl border overflow-hidden shadow-[0_12px_36px_rgba(0,0,0,0.24)]"
        style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-surface-solid)' }}
      >
        {renderEnhancedPromptBadge()}

        <div className="bg-black">
          {mediaLoadError || !safeUrl ? (
            <div className="h-56 flex flex-col items-center justify-center gap-2 text-xs text-slate-400 px-4 text-center">
              <AlertCircle className="w-5 h-5 text-amber-400" />
              <span>Video playback unavailable — use Download MP4 or Regenerate below.</span>
            </div>
          ) : (
            <video
              src={safeUrl}
              controls
              playsInline
              loop
              preload="metadata"
              onError={() => setMediaLoadError(true)}
              className="w-full max-h-[520px] bg-black block"
            />
          )}
        </div>

        {renderFooter(
          mediaBadge || 'Gemini HD Video Studio',
          false,
          <button
            type="button"
            disabled={!safeUrl}
            onClick={() => handleDownloadMedia('mp4')}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border ultron-press whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          >
            <Download className="w-3.5 h-3.5" />
            Download MP4
          </button>,
        )}
      </motion.div>
    );
  }

  const renderCanvasCodePane = (maxHeightClass: string) => (
    <div
      className={`overflow-auto bg-[#070B12] ${maxHeightClass}`}
      data-testid="canvas-code-view"
    >
      <Highlight theme={themes.nightOwl} code={mediaPayload} language="markup">
        {({ className, style, tokens, getLineProps, getTokenProps }) => (
          <pre
            className={`${className} text-xs leading-relaxed p-4 m-0 font-mono`}
            style={{ ...style, background: 'transparent' }}
          >
            {tokens.map((line, i) => (
              <div key={i} {...getLineProps({ line })} className="table-row">
                <span className="table-cell pr-4 text-right select-none opacity-35 text-[11px]">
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
  );

  return (
    <>
      <motion.div
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.24, ease: EASE_OUT_EXPO }}
        className="my-3 rounded-2xl border overflow-hidden shadow-[0_12px_36px_rgba(0,0,0,0.22)]"
        style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-surface-solid)' }}
        data-testid="interactive-live-canvas"
      >
        {renderEnhancedPromptBadge()}

        {/* Interactive Live Canvas Toolbar: Preview / Code Tabs + Full-Screen */}
        <div
          className="px-3.5 py-2 border-b flex flex-wrap items-center justify-between gap-2"
          style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-elevated)' }}
        >
          <div
            className="inline-flex items-center p-0.5 rounded-lg border"
            style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
            role="tablist"
            aria-label="Interactive canvas view"
          >
            <button
              type="button"
              role="tab"
              aria-selected={canvasTab === 'preview'}
              onClick={() => setCanvasTab('preview')}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer"
              style={{
                backgroundColor: canvasTab === 'preview' ? 'var(--accent-soft)' : 'transparent',
                color: canvasTab === 'preview' ? 'var(--accent-primary)' : 'var(--text-muted)',
              }}
            >
              <Eye className="w-3.5 h-3.5" />
              Preview
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={canvasTab === 'code'}
              onClick={() => setCanvasTab('code')}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer"
              style={{
                backgroundColor: canvasTab === 'code' ? 'var(--accent-soft)' : 'transparent',
                color: canvasTab === 'code' ? 'var(--accent-primary)' : 'var(--text-muted)',
              }}
            >
              <Code2 className="w-3.5 h-3.5" />
              Code
            </button>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => void handleCopyCanvasCode()}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium border ultron-press whitespace-nowrap cursor-pointer"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-secondary)',
              }}
            >
              {copiedCanvasCode ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-400" />
                  Copied
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" />
                  Copy Code
                </>
              )}
            </button>

            <button
              type="button"
              onClick={() => setCanvasFullscreen(true)}
              title="Open Interactive Canvas full-screen"
              aria-label="Open Interactive Canvas full-screen"
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium border ultron-press whitespace-nowrap cursor-pointer"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            >
              <Maximize2 className="w-3.5 h-3.5" />
              Full Screen
            </button>
          </div>
        </div>

        {canvasTab === 'preview' ? (
          <div className="relative aspect-video min-h-[340px] w-full bg-[#080A0F]">
            <iframe
              key={replayNonce}
              ref={iframeRef}
              title={mediaBadge || 'Interactive Live Canvas'}
              sandbox="allow-scripts"
              referrerPolicy="no-referrer"
              srcDoc={mediaPayload}
              className="w-full h-full border-0 block bg-[#080A0F]"
            />
          </div>
        ) : (
          renderCanvasCodePane('max-h-[420px]')
        )}

        {renderFooter(
          mediaBadge || 'Interactive Live Canvas',
          true,
          <div className="flex items-center gap-1.5">
            {canvasTab === 'preview' && (
              <>
                <button
                  type="button"
                  onClick={handleToggleCanvas}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border ultron-press whitespace-nowrap shrink-0 cursor-pointer"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                >
                  {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                  {isPlaying ? 'Pause' : 'Play'}
                </button>
                <button
                  type="button"
                  onClick={handleReplayCanvas}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border ultron-press whitespace-nowrap shrink-0 cursor-pointer"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  Replay
                </button>
              </>
            )}
            <button
              type="button"
              onClick={handleDownloadHtml}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border ultron-press whitespace-nowrap shrink-0 cursor-pointer"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            >
              <Download className="w-3.5 h-3.5" />
              HTML
            </button>
          </div>,
        )}
      </motion.div>

      {/* Full-Screen Interactive Live Canvas Modal */}
      <AnimatePresence>
        {canvasFullscreen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18 }}
            className="fixed inset-0 z-50 bg-black/92 backdrop-blur-md flex flex-col"
            role="dialog"
            aria-modal="true"
            aria-label="Full-screen Interactive Live Canvas"
          >
            <div className="px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3 border-b border-white/10 bg-[#0A0C12]">
              <div className="flex items-center gap-3 min-w-0">
                <span className="text-xs sm:text-sm font-semibold text-white/95 truncate">
                  {mediaBadge || 'Interactive Live Canvas'}
                </span>
                <div className="inline-flex items-center p-0.5 rounded-lg border border-white/15 bg-black/50">
                  <button
                    type="button"
                    onClick={() => setCanvasTab('preview')}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer transition-colors ${
                      canvasTab === 'preview' ? 'bg-white/15 text-white' : 'text-white/60 hover:text-white'
                    }`}
                  >
                    <Eye className="w-3.5 h-3.5" />
                    Preview
                  </button>
                  <button
                    type="button"
                    onClick={() => setCanvasTab('code')}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer transition-colors ${
                      canvasTab === 'code' ? 'bg-white/15 text-white' : 'text-white/60 hover:text-white'
                    }`}
                  >
                    <Code2 className="w-3.5 h-3.5" />
                    Code
                  </button>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                {canvasTab === 'preview' && (
                  <button
                    type="button"
                    onClick={handleReplayCanvas}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 text-white text-xs font-medium cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    Replay
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void handleCopyCanvasCode()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 text-white text-xs font-medium cursor-pointer"
                >
                  {copiedCanvasCode ? (
                    <Check className="w-3.5 h-3.5 text-emerald-400" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  {copiedCanvasCode ? 'Copied' : 'Copy Code'}
                </button>
                <button
                  type="button"
                  onClick={handleDownloadHtml}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 text-white text-xs font-medium cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  Download HTML
                </button>
                <button
                  type="button"
                  onClick={() => setCanvasFullscreen(false)}
                  aria-label="Close full-screen canvas"
                  className="p-2 rounded-lg bg-white/10 hover:bg-white/20 text-white cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="flex-1 min-h-0 bg-[#080A0F]">
              {canvasTab === 'preview' ? (
                <iframe
                  key={`fs-${replayNonce}`}
                  title={`${mediaBadge || 'Interactive Live Canvas'} (Full Screen)`}
                  sandbox="allow-scripts"
                  referrerPolicy="no-referrer"
                  srcDoc={mediaPayload}
                  className="w-full h-full border-0 block bg-[#080A0F]"
                />
              ) : (
                renderCanvasCodePane('h-full')
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
};
