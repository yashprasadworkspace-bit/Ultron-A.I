import { ChatMessage } from '../types/ultron';

export type SearchScope = 'all' | 'title' | 'content';
export type SearchSenderFilter = 'all' | 'user' | 'assistant';

export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Splits a search query into normalized lowercase tokens while preserving
 * double-quoted exact phrases (e.g. `"vector database" rag` -> `['vector database', 'rag']`).
 */
export function tokenizeSearchQuery(query: string): string[] {
  const trimmed = query.trim();
  if (!trimmed) return [];

  const tokens: string[] = [];
  const regex = /"([^"]+)"|(\S+)/g;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(trimmed)) !== null) {
    const raw = (match[1] ?? match[2] ?? '').trim().toLowerCase();
    if (raw && !tokens.includes(raw)) {
      tokens.push(raw);
    }
  }
  return tokens;
}

export function getMessageSearchableText(msg: ChatMessage): string {
  const parts: string[] = [];
  if (msg.content) parts.push(msg.content);
  if (msg.enhancedPrompt) parts.push(msg.enhancedPrompt);
  if (msg.mediaBadge) parts.push(msg.mediaBadge);
  if (msg.attachmentsMeta && msg.attachmentsMeta.length > 0) {
    parts.push(msg.attachmentsMeta.join(' '));
  }
  if (msg.thinkingSteps && msg.thinkingSteps.length > 0) {
    for (const step of msg.thinkingSteps) {
      if (step.summary) parts.push(step.summary);
    }
  }
  return parts.join(' ');
}

export function doesMessageMatchSearch(
  msg: ChatMessage,
  tokens: string[],
  senderFilter: SearchSenderFilter = 'all',
  matchMode: 'all' | 'any' = 'all',
): boolean {
  if (senderFilter !== 'all' && msg.sender !== senderFilter) {
    return false;
  }
  if (tokens.length === 0) return true;

  const lower = getMessageSearchableText(msg).toLowerCase();
  if (!lower) return false;

  return matchMode === 'all'
    ? tokens.every((tok) => lower.includes(tok))
    : tokens.some((tok) => lower.includes(tok));
}

export function stripMarkdownForSnippet(raw: string): string {
  return raw
    .replace(/```[a-zA-Z0-9_-]*\n?/g, ' ')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[`*_~>#|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractContentSnippet(text: string, tokens: string[], maxLen = 88): string {
  const clean = stripMarkdownForSnippet(text);
  if (!clean) return '';
  const lower = clean.toLowerCase();

  let firstIdx = -1;
  for (const tok of tokens) {
    const idx = lower.indexOf(tok);
    if (idx !== -1 && (firstIdx === -1 || idx < firstIdx)) {
      firstIdx = idx;
    }
  }

  if (firstIdx === -1) {
    return clean.length > maxLen ? `${clean.slice(0, maxLen).trimEnd()}…` : clean;
  }

  const leadingContext = 24;
  const start = Math.max(0, firstIdx - leadingContext);
  const end = Math.min(clean.length, start + maxLen);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < clean.length ? '…' : '';
  return `${prefix}${clean.slice(start, end).trim()}${suffix}`;
}

export function formatSearchMatchTime(timestamp: number): string {
  if (!timestamp || !Number.isFinite(timestamp)) return '';
  const now = new Date();
  const date = new Date(timestamp);
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfYesterday = startOfToday - 86_400_000;

  if (timestamp >= startOfToday) {
    return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  }
  if (timestamp >= startOfYesterday) {
    return 'Yesterday';
  }
  return date.toLocaleDateString([], { month: 'short', day: 'numeric' });
}
