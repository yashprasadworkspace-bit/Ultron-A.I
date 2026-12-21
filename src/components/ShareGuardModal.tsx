import React, { useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertTriangle,
  Check,
  Clock,
  Copy,
  Link2,
  ShieldCheck,
  ShieldOff,
  X,
} from 'lucide-react';
import {
  ChatMessage,
  findPotentialPiiIssues,
  PublicShareSnapshot,
  ShareExpiryOption,
} from '../types/ultron';
import { MODAL_OVERLAY_VARIANTS, MODAL_PANEL_VARIANTS } from '../lib/motionPresets';

interface ShareGuardModalProps {
  open: boolean;
  threadTitle: string;
  messages: ChatMessage[];
  existingShare?: PublicShareSnapshot;
  onPublish: (options: { redactPii: boolean; expiry: ShareExpiryOption }) => Promise<string | null>;
  onRevoke: () => Promise<void>;
  onClose: () => void;
}

const EXPIRY_OPTIONS: { id: ShareExpiryOption; label: string }[] = [
  { id: '24h', label: '24 Hours' },
  { id: '7d', label: '7 Days' },
  { id: '30d', label: '30 Days' },
  { id: 'never', label: 'No Expiry' },
];

export const ShareGuardModal: React.FC<ShareGuardModalProps> = ({
  open,
  threadTitle,
  messages,
  existingShare,
  onPublish,
  onRevoke,
  onClose,
}) => {
  const [redactPii, setRedactPii] = useState(true);
  const [expiry, setExpiry] = useState<ShareExpiryOption>('7d');
  const [busy, setBusy] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);
  const [error, setError] = useState('');

  const piiFindings = useMemo(() => findPotentialPiiIssues(messages), [messages]);
  const isExpired = Boolean(existingShare?.expiresAt && existingShare.expiresAt < Date.now());
  const isCurrentlyLive = Boolean(existingShare?.active && !isExpired);

  useEffect(() => {
    if (open) {
      setError('');
      setCopiedUrl(null);
      setRedactPii(piiFindings.length > 0);
    }
  }, [open, piiFindings.length]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const handlePublish = async () => {
    setBusy(true);
    setError('');
    try {
      const url = await onPublish({ redactPii, expiry });
      if (url) {
        await navigator.clipboard.writeText(url).catch(() => {});
        setCopiedUrl(url);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create public link.');
    } finally {
      setBusy(false);
    }
  };

  const handleRevoke = async () => {
    setBusy(true);
    setError('');
    try {
      await onRevoke();
      setCopiedUrl(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to revoke public link.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          variants={MODAL_OVERLAY_VARIANTS}
          initial="hidden"
          animate="visible"
          exit="exit"
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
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
            aria-label="Share Privacy Guard"
            className="w-full max-w-lg rounded-2xl border shadow-2xl overflow-hidden"
            style={{
              backgroundColor: 'var(--bg-surface-solid)',
              borderColor: 'var(--border-strong)',
            }}
          >
            {/* Header */}
            <div
              className="px-5 py-4 border-b flex items-center justify-between"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <ShieldCheck className="w-4 h-4 shrink-0" style={{ color: 'var(--accent-primary)' }} />
                <div className="min-w-0">
                  <h2 className="text-[14.5px] font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                    Public Share Privacy Guard
                  </h2>
                  <p className="text-[11px] truncate" style={{ color: 'var(--text-muted)' }}>
                    {threadTitle || 'Current Conversation'} · {messages.length} messages
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close share modal"
                className="p-1.5 rounded-lg hover:bg-white/10 cursor-pointer"
                style={{ color: 'var(--text-muted)' }}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4">
              {/* Current Link Status */}
              <div
                className="rounded-xl border p-3.5 flex items-center justify-between gap-3"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-subtle)',
                }}
              >
                <div className="space-y-0.5">
                  <div className="flex items-center gap-2">
                    <span className="text-[12.5px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                      Link Status
                    </span>
                    <span
                      className={`text-[10.5px] font-mono px-2 py-0.5 rounded-md border ${
                        isCurrentlyLive
                          ? 'bg-emerald-500/15 text-emerald-300 border-emerald-400/30'
                          : isExpired
                            ? 'bg-amber-500/15 text-amber-300 border-amber-400/30'
                            : 'bg-white/5 text-slate-400 border-white/10'
                      }`}
                    >
                      {isCurrentlyLive ? 'Active Public Link' : isExpired ? 'Expired' : 'Private / Revoked'}
                    </span>
                  </div>
                  {existingShare?.expiresAt && existingShare.active && (
                    <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      {isExpired ? 'Expired on ' : 'Expires on '}
                      {new Date(existingShare.expiresAt).toLocaleString()}
                    </p>
                  )}
                </div>

                {existingShare?.active && (
                  <button
                    type="button"
                    onClick={handleRevoke}
                    disabled={busy}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-rose-500/35 bg-rose-500/10 text-rose-300 hover:bg-rose-500/20 text-[11.5px] font-medium ultron-press whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                  >
                    <ShieldOff className="w-3.5 h-3.5" />
                    Instant Revoke
                  </button>
                )}
              </div>

              {/* Pre-Share Privacy Scan */}
              {piiFindings.length > 0 ? (
                <div className="rounded-xl border border-amber-500/35 bg-amber-500/10 p-3.5 space-y-2.5">
                  <div className="flex items-start gap-2.5 text-amber-200 text-[12.5px]">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                    <div>
                      <div className="font-semibold">Sensitive patterns detected in this thread</div>
                      <ul className="mt-1 space-y-0.5 text-[11.5px] text-amber-200/85">
                        {piiFindings.map((f) => (
                          <li key={f.kind}>
                            • {f.count} {f.label}
                          </li>
                        ))}
                      </ul>
                    </div>
                  </div>
                  <label className="flex items-center gap-2 text-[12px] text-amber-100 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={redactPii}
                      onChange={(e) => setRedactPii(e.target.checked)}
                      className="rounded accent-amber-400"
                    />
                    Auto-redact emails, phone numbers, and API keys before publishing snapshot
                  </label>
                </div>
              ) : (
                <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 flex items-center gap-2.5 text-emerald-200 text-[12px]">
                  <ShieldCheck className="w-4 h-4 shrink-0" />
                  <span>Privacy scan passed — no emails, phone numbers, or API tokens detected.</span>
                </div>
              )}

              {/* Link Expiry Selector */}
              <div className="space-y-2">
                <label className="text-[11.5px] font-medium flex items-center gap-1.5" style={{ color: 'var(--text-secondary)' }}>
                  <Clock className="w-3.5 h-3.5" />
                  Snapshot Expiry Window
                </label>
                <div className="grid grid-cols-4 gap-2">
                  {EXPIRY_OPTIONS.map((opt) => {
                    const active = expiry === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setExpiry(opt.id)}
                        className="px-2 py-2 rounded-xl border text-[12px] font-medium ultron-press cursor-pointer"
                        style={{
                          backgroundColor: active ? 'var(--accent-soft)' : 'var(--bg-elevated)',
                          borderColor: active ? 'var(--accent-border)' : 'var(--border-subtle)',
                          color: active ? 'var(--text-primary)' : 'var(--text-secondary)',
                        }}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {copiedUrl && (
                <div
                  className="rounded-xl border p-3 flex items-center justify-between gap-2"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    borderColor: 'var(--accent-border)',
                  }}
                >
                  <span className="text-[11.5px] font-mono truncate" style={{ color: 'var(--text-primary)' }}>
                    {copiedUrl}
                  </span>
                  <button
                    type="button"
                    onClick={() => navigator.clipboard.writeText(copiedUrl)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium shrink-0 cursor-pointer"
                    style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent-primary)' }}
                  >
                    <Check className="w-3 h-3" />
                    Copied
                  </button>
                </div>
              )}

              {error && <p className="text-[12px] text-rose-400">{error}</p>}

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-3.5 py-2 rounded-xl border text-[12px] font-medium cursor-pointer"
                  style={{
                    borderColor: 'var(--border-strong)',
                    color: 'var(--text-secondary)',
                  }}
                >
                  Close
                </button>
                <button
                  type="button"
                  onClick={handlePublish}
                  disabled={busy || messages.length === 0}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-[12.5px] font-semibold ultron-press whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-45"
                  style={{ backgroundColor: 'var(--cta-bg)', color: 'var(--cta-text)' }}
                >
                  {copiedUrl ? <Copy className="w-3.5 h-3.5" /> : <Link2 className="w-3.5 h-3.5" />}
                  {busy
                    ? 'Publishing…'
                    : isCurrentlyLive
                      ? 'Update & Copy Link'
                      : 'Publish & Copy Link'}
                </button>
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
