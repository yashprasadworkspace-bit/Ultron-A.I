import type { ChatMessage, ChatThread } from '../types/ultron';

export type ThreadExportFormat = 'json' | 'txt';

function slugifyFilename(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return slug || 'conversation';
}

function formatIsoDateStamp(date: Date): string {
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

export function buildThreadExportJson(
  thread: ChatThread | null | undefined,
  messages: ChatMessage[],
): string {
  const exportedAt = new Date().toISOString();
  const payload = {
    app: 'Ultron AI',
    exportedAt,
    thread: {
      id: thread?.id || messages[0]?.threadId || 'current-thread',
      title: thread?.title || 'Ultron AI Conversation',
      mode: thread?.mode || 'normal',
      outputType: thread?.outputType || 'chat',
      createdAt: thread?.createdAt ? new Date(thread.createdAt).toISOString() : null,
      updatedAt: thread?.updatedAt ? new Date(thread.updatedAt).toISOString() : null,
    },
    messageCount: messages.length,
    messages: messages.map((msg) => ({
      id: msg.id,
      sender: msg.sender,
      timestamp: new Date(msg.createdAt).toISOString(),
      mode: msg.mode,
      outputType: msg.outputType,
      content: msg.content,
      ...(msg.thinkingLabel ? { thinkingLabel: msg.thinkingLabel } : {}),
      ...(msg.thinkingSteps && msg.thinkingSteps.length > 0
        ? {
            thinkingSteps: msg.thinkingSteps.map((s) => ({
              role: s.role,
              model: s.model,
              ...(s.round ? { round: s.round } : {}),
              ...(s.replyTo ? { replyTo: s.replyTo } : {}),
              summary: s.summary,
            })),
          }
        : {}),
      ...(msg.attachmentsMeta && msg.attachmentsMeta.length > 0
        ? { attachments: msg.attachmentsMeta }
        : {}),
      ...(msg.mediaType && msg.mediaType !== 'none'
        ? {
            media: {
              type: msg.mediaType,
              badge: msg.mediaBadge || null,
            },
          }
        : {}),
    })),
  };

  return JSON.stringify(payload, null, 2);
}

export function buildThreadExportText(
  thread: ChatThread | null | undefined,
  messages: ChatMessage[],
): string {
  const title = thread?.title || 'Ultron AI Conversation';
  const exportedAt = new Date().toLocaleString();
  const lines: string[] = [
    `ULTRON AI — CHAT TRANSCRIPT`,
    `Title: ${title}`,
    `Exported: ${exportedAt}`,
    `Messages: ${messages.length}`,
    '='.repeat(64),
    '',
  ];

  for (const msg of messages) {
    const timestamp = new Date(msg.createdAt).toLocaleString();
    const speaker = msg.sender === 'user' ? 'USER' : 'ULTRON AI';
    const modeTag =
      msg.sender === 'assistant' && msg.mode === 'debate'
        ? ' [Strong Debate]'
        : msg.outputType !== 'chat'
          ? ` [${msg.outputType.toUpperCase()}]`
          : '';

    lines.push(`[${timestamp}] ${speaker}${modeTag}`);

    if (msg.attachmentsMeta && msg.attachmentsMeta.length > 0) {
      lines.push(`Attachments: ${msg.attachmentsMeta.join(', ')}`);
    }

    if (
      msg.sender === 'assistant' &&
      msg.mode === 'debate' &&
      msg.thinkingSteps &&
      msg.thinkingSteps.length > 0
    ) {
      lines.push('--- Council Debate Notes ---');
      for (const step of msg.thinkingSteps) {
        const roundPrefix = step.round ? `Round ${step.round} · ` : '';
        const replySuffix = step.replyTo ? ` (replying to ${step.replyTo})` : '';
        lines.push(`${roundPrefix}${step.role}${replySuffix} [${step.model}]:`);
        lines.push(step.summary.trim());
        lines.push('');
      }
      lines.push('--- Final Verdict ---');
    }

    if (msg.content?.trim()) {
      lines.push(msg.content.trim());
    } else if (msg.mediaType && msg.mediaType !== 'none') {
      lines.push(`[Generated ${msg.mediaType}${msg.mediaBadge ? `: ${msg.mediaBadge}` : ''}]`);
    }

    lines.push('');
    lines.push('-'.repeat(64));
    lines.push('');
  }

  return lines.join('\n').trimEnd() + '\n';
}

export function downloadThreadExport(
  format: ThreadExportFormat,
  thread: ChatThread | null | undefined,
  messages: ChatMessage[],
): string {
  const now = new Date();
  const baseName = `ultron-${slugifyFilename(thread?.title || 'chat')}-${formatIsoDateStamp(now)}`;
  const filename = `${baseName}.${format}`;

  const content =
    format === 'json'
      ? buildThreadExportJson(thread, messages)
      : buildThreadExportText(thread, messages);

  const mimeType =
    format === 'json' ? 'application/json;charset=utf-8' : 'text/plain;charset=utf-8';

  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);

  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = 'noopener';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);

  window.setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 1500);

  return filename;
}
