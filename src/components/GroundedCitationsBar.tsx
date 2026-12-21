import React from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  FileWarning,
  Globe,
  ShieldAlert,
} from 'lucide-react';
import type {
  AttachmentContextReport,
  GroundedCitation,
  ResearchGroundingReport,
} from '../types/ultron';

interface GroundedCitationsBarProps {
  citations?: GroundedCitation[];
  groundingRequested?: boolean;
  groundingUsed?: boolean;
  groundingUnavailable?: boolean;
  judgeGroundingUnavailable?: boolean;
  groundingNotice?: string;
  researchReport?: ResearchGroundingReport;
  attachmentReport?: AttachmentContextReport;
  compact?: boolean;
}

function isSafeCitationUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function buildAttachmentWarningLines(
  attachmentReport?: AttachmentContextReport,
): string[] {
  if (!attachmentReport) return [];
  const lines: string[] = [];
  const seen = new Set<string>();
  const pushLine = (line: string) => {
    const clean = line.trim();
    if (!clean) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    lines.push(clean);
  };

  if (attachmentReport.placeholderImagesCount > 0) {
    const n = attachmentReport.placeholderImagesCount;
    pushLine(
      `${n} image ${n === 1 ? 'attachment was' : 'attachments were'} sent as a text placeholder without raw pixels and could not be visually inspected.`,
    );
  }

  if (attachmentReport.validatedImagesCount > 0 && !attachmentReport.imageUnderstandingUsed) {
    pushLine(
      'Image bytes were attached, but the active fallback model did not support visual inspection for this turn.',
    );
  }

  if (attachmentReport.truncatedCount > 0) {
    const truncatedNames = (attachmentReport.items || [])
      .filter((i) => i.truncated && !i.omittedCompletely)
      .map((i) => {
        const pct =
          i.originalChars > 0
            ? Math.max(1, Math.min(99, Math.round((i.includedChars / i.originalChars) * 100)))
            : null;
        return pct !== null ? `${i.name} (${pct}% included)` : i.name;
      });
    pushLine(
      truncatedNames.length > 0
        ? `Partial document extraction applied to fit context budget: ${truncatedNames.join(', ')}.`
        : `${attachmentReport.truncatedCount} uploaded ${attachmentReport.truncatedCount === 1 ? 'document was' : 'documents were'} truncated to fit the context budget.`,
    );
  }

  if (attachmentReport.omittedCount > 0) {
    const omittedNames = (attachmentReport.items || [])
      .filter((i) => i.omittedCompletely)
      .map((i) => i.name);
    pushLine(
      omittedNames.length > 0
        ? `Omitted due to context budget limit: ${omittedNames.join(', ')}.`
        : `${attachmentReport.omittedCount} uploaded ${attachmentReport.omittedCount === 1 ? 'attachment was' : 'attachments were'} omitted to fit the context budget.`,
    );
  }

  for (const w of attachmentReport.warnings || []) {
    pushLine(w);
  }

  for (const item of attachmentReport.items || []) {
    for (const w of item.warnings || []) {
      pushLine(w);
    }
  }

  return lines;
}

export const GroundedCitationsBar: React.FC<GroundedCitationsBarProps> = React.memo(
  ({
    citations,
    groundingRequested,
    groundingUsed,
    groundingUnavailable,
    judgeGroundingUnavailable,
    groundingNotice,
    researchReport,
    attachmentReport,
    compact = false,
  }) => {
    const safeCitations = React.useMemo(
      () =>
        (citations || []).filter(
          (c) => c && typeof c.uri === 'string' && isSafeCitationUrl(c.uri),
        ),
      [citations],
    );

    const unverifiedUrls = React.useMemo(
      () =>
        Array.from(
          new Set(
            (researchReport?.unverifiedUrlsInText || [])
              .map((u) => String(u || '').trim())
              .filter(Boolean),
          ),
        ),
      [researchReport?.unverifiedUrlsInText],
    );

    const attachmentWarnings = React.useMemo(
      () => buildAttachmentWarningLines(attachmentReport),
      [attachmentReport],
    );

    const trimmedNotice = (groundingNotice || '').trim();
    const reportStatus = researchReport?.status;
    const isDegradedGrounding =
      Boolean(trimmedNotice) ||
      Boolean(groundingUnavailable) ||
      Boolean(judgeGroundingUnavailable) ||
      reportStatus === 'unavailable' ||
      reportStatus === 'grounded_no_sources' ||
      reportStatus === 'partial';

    const showResearchStatusStrip =
      Boolean(trimmedNotice) ||
      Boolean(unverifiedUrls.length > 0) ||
      Boolean(
        researchReport &&
          researchReport.status !== 'not_requested' &&
          (isDegradedGrounding ||
            researchReport.searchExecuted ||
            researchReport.supportedClaimCount > 0 ||
            researchReport.searchQueries.length > 0 ||
            researchReport.attachedUrlSources.length > 0),
      ) ||
      Boolean(groundingRequested && groundingUsed === false && safeCitations.length === 0);

    if (
      safeCitations.length === 0 &&
      !showResearchStatusStrip &&
      attachmentWarnings.length === 0
    ) {
      return null;
    }

    const statusBadgeText =
      reportStatus === 'grounded'
        ? `Web Grounded · ${researchReport?.verifiedSourceCount ?? safeCitations.length} verified ${(researchReport?.verifiedSourceCount ?? safeCitations.length) === 1 ? 'source' : 'sources'}`
        : reportStatus === 'partial'
          ? `Partial Web Grounding · ${researchReport?.verifiedSourceCount ?? safeCitations.length} verifier ${(researchReport?.verifiedSourceCount ?? safeCitations.length) === 1 ? 'source' : 'sources'}`
          : reportStatus === 'grounded_no_sources'
            ? 'Web Search · 0 Verified Sources'
            : reportStatus === 'unavailable' || groundingUnavailable
              ? 'Live Web Search Unavailable'
              : null;

    return (
      <div
        className={`min-w-0 max-w-full ${compact ? 'mt-3 pt-2.5' : 'mt-3.5 pt-3'} border-t space-y-2.5`}
        style={{ borderColor: 'var(--border-subtle)' }}
        aria-label="Grounded web citations and verification details"
        data-testid="grounded-citations-bar"
      >
        {safeCitations.length > 0 && (
          <div>
            <div className="flex items-center gap-1.5 mb-2">
              <Globe className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent-primary)' }} />
              <span
                className="text-[11px] font-semibold tracking-tight"
                style={{ color: 'var(--text-secondary)' }}
              >
                Live Web Sources
              </span>
              <span
                className="text-[10px] font-mono px-1.5 py-0.5 rounded border"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-muted)',
                }}
              >
                {safeCitations.length}
              </span>
            </div>

            <div className="flex flex-wrap gap-1.5 min-w-0">
              {safeCitations.map((citation, idx) => {
                const domain =
                  citation.domain ||
                  (() => {
                    try {
                      return new URL(citation.uri).hostname.replace(/^www\./i, '');
                    } catch {
                      return 'source';
                    }
                  })();

                return (
                  <a
                    key={`${citation.uri}-${idx}`}
                    href={citation.uri}
                    target="_blank"
                    rel="noopener noreferrer"
                    title={`${citation.title} (${domain})`}
                    className="group inline-flex items-center gap-1.5 max-w-full sm:max-w-[260px] px-2.5 py-1.5 rounded-lg border text-xs transition-all hover:border-[var(--accent-border)] hover:-translate-y-0.5 motion-reduce:hover:translate-y-0 focus-visible:outline-2 focus-visible:outline-offset-2"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-secondary)',
                    }}
                  >
                    <span
                      className="text-[10px] font-mono font-semibold w-4 h-4 rounded flex items-center justify-center shrink-0"
                      style={{
                        backgroundColor: 'var(--accent-soft)',
                        color: 'var(--accent-primary)',
                      }}
                    >
                      {idx + 1}
                    </span>
                    <span className="min-w-0 truncate">
                      <span className="font-medium" style={{ color: 'var(--text-primary)' }}>
                        {citation.title}
                      </span>
                      <span
                        className="ml-1.5 text-[10.5px] font-mono"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        {domain}
                      </span>
                    </span>
                    <ExternalLink
                      className="w-3 h-3 shrink-0 opacity-60 group-hover:opacity-100 transition-opacity"
                      style={{ color: 'var(--accent-primary)' }}
                    />
                  </a>
                );
              })}
            </div>
          </div>
        )}

        {showResearchStatusStrip && (
          <div
            data-testid="grounding-verification-report"
            className="rounded-xl border px-3 py-2 text-[11.5px] leading-relaxed space-y-1.5"
            style={{
              backgroundColor: isDegradedGrounding
                ? 'rgba(245, 158, 11, 0.08)'
                : 'var(--bg-elevated)',
              borderColor: isDegradedGrounding
                ? 'rgba(245, 158, 11, 0.28)'
                : 'var(--border-subtle)',
              color: 'var(--text-secondary)',
            }}
          >
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
              {statusBadgeText && (
                <span
                  className="inline-flex items-center gap-1.5 font-semibold"
                  style={{
                    color: isDegradedGrounding ? '#FBBF24' : '#34D399',
                  }}
                >
                  {isDegradedGrounding ? (
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                  ) : (
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                  )}
                  <span>{statusBadgeText}</span>
                </span>
              )}

              {researchReport && researchReport.supportedClaimCount > 0 && (
                <span className="text-[10.5px] font-mono" style={{ color: 'var(--text-muted)' }}>
                  · {researchReport.supportedClaimCount} cited{' '}
                  {researchReport.supportedClaimCount === 1 ? 'claim' : 'claims'}
                </span>
              )}

              {researchReport && researchReport.searchQueries.length > 0 && (
                <span
                  className="text-[10.5px] font-mono truncate max-w-full"
                  style={{ color: 'var(--text-muted)' }}
                >
                  · Queries: {researchReport.searchQueries.slice(0, 3).join(' · ')}
                </span>
              )}
            </div>

            {trimmedNotice && (
              <p data-testid="grounding-notice-text" style={{ color: 'var(--text-secondary)' }}>
                {trimmedNotice}
              </p>
            )}

            {unverifiedUrls.length > 0 && (
              <div
                data-testid="unverified-urls-warning"
                className="rounded-lg border px-2.5 py-2 space-y-1 text-[11px]"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'rgba(245, 158, 11, 0.30)',
                  color: 'var(--text-secondary)',
                }}
              >
                <div className="flex items-center gap-1.5 font-semibold text-amber-300">
                  <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
                  <span>
                    Unverified URLs in response ({unverifiedUrls.length} not confirmed by live
                    search):
                  </span>
                </div>
                <ul className="space-y-0.5 pl-5 list-disc">
                  {unverifiedUrls.map((rawUrl) => (
                    <li key={rawUrl} className="break-all font-mono text-[10.5px]">
                      <code>{rawUrl}</code>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}

        {attachmentWarnings.length > 0 && (
          <div
            data-testid="attachment-verification-warnings"
            className="rounded-xl border px-3 py-2 text-[11.5px] leading-relaxed space-y-1"
            style={{
              backgroundColor: 'rgba(245, 158, 11, 0.08)',
              borderColor: 'rgba(245, 158, 11, 0.28)',
              color: 'var(--text-secondary)',
            }}
          >
            <div className="flex items-center gap-1.5 font-semibold text-amber-300">
              <FileWarning className="w-3.5 h-3.5 shrink-0" />
              <span>Attachment Coverage Notice</span>
            </div>
            <ul className="space-y-0.5 pl-4 list-disc">
              {attachmentWarnings.map((warning) => (
                <li key={warning}>{warning}</li>
              ))}
            </ul>
          </div>
        )}
      </div>
    );
  },
);
GroundedCitationsBar.displayName = 'GroundedCitationsBar';

