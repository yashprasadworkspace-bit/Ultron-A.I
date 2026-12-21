import net from 'node:net';
import {
  isPinnedMemory,
  isSuspiciousInstructionLikeMemory,
  MEMORY_PIN_PREFIX,
  stripMemoryPin,
} from '../src/types/ultron.ts';
import { isBlockedIp } from './urlSafety.ts';

export interface GroundedCitation {
  title: string;
  uri: string;
  domain: string;
  canonicalUri?: string;
  supportedClaimCount?: number;
  sourceType?: 'web_search' | 'fetched_url';
}

export interface GroundedClaimSupport {
  claimText: string;
  citationIndices: number[];
  citationUris: string[];
  confidenceScore?: number;
}

export interface ResearchGroundingReport {
  status: 'grounded' | 'grounded_no_sources' | 'partial' | 'unavailable' | 'not_requested';
  searchExecuted: boolean;
  searchQueries: string[];
  verifiedSourceCount: number;
  duplicateSourcesFiltered: number;
  unsafeSourcesRejected: number;
  supportedClaimCount: number;
  unverifiedUrlsInText: string[];
  retrievedEvidenceDomains: string[];
  attachedUrlSources: string[];
}

export interface MemorySelectionResult {
  deduplicatedMemories: string[];
  formattedLines: string[];
  usedMemories: string[];
  estimatedTokens: number;
}

export interface SkillExcerptItem {
  name: string;
  excerpt: string;
  estimatedTokens: number;
  truncated: boolean;
}

export interface ContextBudgetReport {
  memoriesTotal: number;
  memoriesSelected: number;
  skillsTotal: number;
  skillsSelected: number;
  historyTurnsIncluded: number;
  estimatedContextTokens: number;
}

const MAX_STORED_MEMORIES = 40;
const MAX_SELECTED_MEMORIES = 12;
const MEMORY_TOKEN_BUDGET = 600;
const SKILLS_TOKEN_BUDGET = 2200;
const HISTORY_TOKEN_BUDGET = 3500;
const ATTACHMENTS_TOKEN_BUDGET = 5500;

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'have', 'what', 'when',
  'where', 'which', 'about', 'into', 'your', 'just', 'make', 'like', 'more',
  'some', 'them', 'then', 'than', 'also', 'please', 'help', 'could', 'would',
  'should', 'there', 'their', 'these', 'those', 'being', 'been', 'will', 'does',
]);

const BOUNDARY_TAG_COLLISION_REGEX =
  /<(\/?\s*(?:untrusted_[a-z_]+|system|developer|assistant|instructions?|tool_call|recent_conversation|debate_verdict_excerpt|existing_memories)\b[^>]*)>/gi;

/**
 * Neutralizes closing/opening structured delimiter tags inside untrusted external text
 * (webpages, uploaded files, GitHub skills, and extracted memories) so untrusted data
 * cannot break out of its XML isolation boundary.
 */
export function escapeUntrustedBoundary(raw: string): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(BOUNDARY_TAG_COLLISION_REGEX, '&lt;$1&gt;');
}

export function sanitizeBoundaryAttr(raw: string, maxLen = 100): string {
  return String(raw || '')
    .replace(/[\r\n"<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen) || 'external';
}

export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(text.length / 4);
}

export function stripPinPrefix(memory: string): string {
  return stripMemoryPin(memory);
}

function normalizeForDedup(text: string): string {
  return stripPinPrefix(text)
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenize(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((t) => (t.length >= 3 || /\d/.test(t)) && !STOP_WORDS.has(t)),
  );
}

function extractNumbersKey(text: string): string {
  return (text.match(/\d+/g) || []).join(',');
}

function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const item of a) {
    if (b.has(item)) intersection += 1;
  }
  const union = a.size + b.size - intersection;
  return union > 0 ? intersection / union : 0;
}

/**
 * Deduplicates and consolidates stored memories while strictly preserving pinned entries
 * (`[PINNED] ` and legacy `[PIN] `) verbatim without rewriting or merging them away,
 * enforcing the 40-item Firestore limit.
 */
export function deduplicateMemories(memories: string[] | undefined, maxItems = MAX_STORED_MEMORIES): string[] {
  if (!memories || memories.length === 0) return [];

  // Pass 1: Keep all pinned entries verbatim (canonicalized to `[PINNED] `), exact dedupe only
  const pinnedKept: { raw: string; norm: string }[] = [];
  const seenPinnedNorms = new Set<string>();

  for (const entry of memories) {
    if (typeof entry !== 'string') continue;
    const trimmed = entry.trim().slice(0, 240);
    if (!isPinnedMemory(trimmed)) continue;
    const body = stripPinPrefix(trimmed);
    if (!body) continue;
    const norm = normalizeForDedup(body);
    if (!norm || seenPinnedNorms.has(norm)) continue;
    seenPinnedNorms.add(norm);
    pinnedKept.push({
      raw: `${MEMORY_PIN_PREFIX}${body}`.slice(0, 240),
      norm,
    });
  }

  // Pass 2: Deduplicate regular (unpinned) entries; drop unpinned near-duplicates of pinned entries
  const regularKept: { raw: string; norm: string; tokens: Set<string> }[] = [];

  for (const entry of memories) {
    if (typeof entry !== 'string') continue;
    const trimmed = entry.trim().slice(0, 240);
    if (isPinnedMemory(trimmed)) continue;
    const body = stripPinPrefix(trimmed);
    if (!body) continue;
    const norm = normalizeForDedup(body);
    if (!norm) continue;
    const tokens = tokenize(body);
    const numKey = extractNumbersKey(norm);

    const duplicatesPinned = pinnedKept.some((item) => {
      if (item.norm === norm) return true;
      if (item.norm.length >= 16 && norm.length >= 16) {
        if (item.norm.includes(norm) || norm.includes(item.norm)) return true;
      }
      if (numKey && extractNumbersKey(item.norm) && numKey !== extractNumbersKey(item.norm)) {
        return false;
      }
      return jaccardSimilarity(tokenize(stripPinPrefix(item.raw)), tokens) >= 0.8;
    });
    if (duplicatesPinned) continue;

    const existingIdx = regularKept.findIndex((item) => {
      if (item.norm === norm) return true;
      if (item.norm.length >= 16 && norm.length >= 16) {
        if (item.norm.includes(norm) || norm.includes(item.norm)) return true;
      }
      if (numKey && extractNumbersKey(item.norm) && numKey !== extractNumbersKey(item.norm)) {
        return false;
      }
      return jaccardSimilarity(item.tokens, tokens) >= 0.8;
    });

    if (existingIdx >= 0) {
      const existing = regularKept[existingIdx];
      const bestBody = body.length > existing.raw.length ? body : existing.raw;
      regularKept[existingIdx] = {
        raw: bestBody.slice(0, 240),
        norm: normalizeForDedup(bestBody),
        tokens: tokenize(bestBody),
      };
    } else {
      regularKept.push({
        raw: body.slice(0, 240),
        norm,
        tokens,
      });
    }
  }

  return [...pinnedKept.map((m) => m.raw), ...regularKept.map((m) => m.raw)].slice(0, maxItems);
}

/**
 * Selects only the most relevant deduplicated memories within a clean token budget,
 * excluding instruction-like/injection entries and escaping boundary tag collisions.
 */
export function selectRelevantMemoriesWithBudget(
  memories: string[] | undefined,
  prompt: string,
  recentUserContext = '',
  tokenBudget = MEMORY_TOKEN_BUDGET,
): MemorySelectionResult {
  const visibleOnly = Array.isArray(memories)
    ? memories.filter((m) => typeof m === 'string' && !m.startsWith('[EVOLVE_V1] '))
    : [];
  const deduplicatedMemories = deduplicateMemories(visibleOnly, MAX_STORED_MEMORIES);
  if (deduplicatedMemories.length === 0) {
    return {
      deduplicatedMemories: [],
      formattedLines: [],
      usedMemories: [],
      estimatedTokens: 0,
    };
  }

  // Filter out instruction-like/policy-override payloads before injecting into prompt context
  const safeCandidates = deduplicatedMemories.filter(
    (m) => !isSuspiciousInstructionLikeMemory(stripPinPrefix(m)),
  );
  if (safeCandidates.length === 0) {
    return {
      deduplicatedMemories,
      formattedLines: [],
      usedMemories: [],
      estimatedTokens: 0,
    };
  }

  const pinned = safeCandidates.filter((m) => isPinnedMemory(m));
  const unpinned = safeCandidates.filter((m) => !isPinnedMemory(m));

  const queryTokens = tokenize(`${prompt} ${recentUserContext}`);

  const scoredUnpinned = unpinned.map((raw, idx) => {
    const body = stripPinPrefix(raw);
    const memTokens = tokenize(body);
    let score = 0;
    for (const token of queryTokens) {
      if (memTokens.has(token)) {
        score += 3;
      } else if (body.toLowerCase().includes(token)) {
        score += 1.5;
      }
    }
    return { raw, score, idx };
  });

  // Sort by relevance score desc, then newest (lowest index in newest-first list)
  scoredUnpinned.sort((a, b) => b.score - a.score || a.idx - b.idx);

  const orderedCandidates: string[] = [
    ...pinned.slice(0, 8),
    ...scoredUnpinned.filter((x) => x.score > 0).map((x) => x.raw),
    ...scoredUnpinned.filter((x) => x.score === 0).slice(0, 3).map((x) => x.raw),
  ];

  const selectedRaw: string[] = [];
  let usedTokens = 0;

  for (const item of orderedCandidates) {
    if (selectedRaw.length >= MAX_SELECTED_MEMORIES) break;
    const safeBody = escapeUntrustedBoundary(stripPinPrefix(item));
    const formatted = isPinnedMemory(item)
      ? `  * [Pinned Preference] ${safeBody}`
      : `  * ${safeBody}`;
    const cost = estimateTokens(formatted) + 2;
    if (selectedRaw.length > 0 && usedTokens + cost > tokenBudget) {
      continue;
    }
    selectedRaw.push(item);
    usedTokens += cost;
  }

  return {
    deduplicatedMemories,
    formattedLines: selectedRaw.map((m) => {
      const safeBody = escapeUntrustedBoundary(stripPinPrefix(m));
      return isPinnedMemory(m) ? `  * [Pinned Preference] ${safeBody}` : `  * ${safeBody}`;
    }),
    usedMemories: selectedRaw.map((m) => stripPinPrefix(m)),
    estimatedTokens: usedTokens,
  };
}

function escapeUntrustedSkillBody(raw: string): string {
  return escapeUntrustedBoundary(raw);
}

/**
 * Extracts only the most prompt-relevant sections from enabled SavedSkills within a token budget.
 */
export function selectSkillExcerptsWithBudget(
  skills: { name: string; content: string }[] | undefined,
  prompt: string,
  tokenBudget = SKILLS_TOKEN_BUDGET,
): { items: SkillExcerptItem[]; totalTokens: number } {
  if (!skills || skills.length === 0) {
    return { items: [], totalTokens: 0 };
  }

  const queryTokens = tokenize(prompt);
  const cappedSkills = skills
    .filter((s) => typeof s?.name === 'string' && typeof s?.content === 'string' && s.content.trim())
    .slice(0, 6);

  if (cappedSkills.length === 0) {
    return { items: [], totalTokens: 0 };
  }

  const perSkillBudget = Math.max(240, Math.floor(tokenBudget / cappedSkills.length));
  const items: SkillExcerptItem[] = [];
  let totalTokens = 0;

  for (const skill of cappedSkills) {
    if (totalTokens >= tokenBudget) break;
    const remainingBudget = Math.min(perSkillBudget, tokenBudget - totalTokens);
    const cleanBody = escapeUntrustedSkillBody(skill.content.trim());
    const fullTokens = estimateTokens(cleanBody);

    if (fullTokens <= remainingBudget) {
      items.push({
        name: skill.name.replace(/["<>]/g, '').slice(0, 80),
        excerpt: cleanBody,
        estimatedTokens: fullTokens,
        truncated: false,
      });
      totalTokens += fullTokens;
      continue;
    }

    // Split by markdown headings or blank lines and rank sections by prompt relevance
    const blocks = cleanBody
      .split(/\n(?=#{1,3}\s)|\n{2,}/)
      .map((b) => b.trim())
      .filter(Boolean);

    const scoredBlocks = blocks.map((block, index) => {
      const lower = block.toLowerCase();
      let score = index === 0 ? 4 : 0; // Always bias toward opening overview/title
      for (const token of queryTokens) {
        if (lower.includes(token)) score += 2.5;
      }
      return { block, index, score };
    });

    scoredBlocks.sort((a, b) => b.score - a.score || a.index - b.index);

    const chosen: { block: string; index: number }[] = [];
    let skillTokens = 0;
    for (const candidate of scoredBlocks) {
      const cost = estimateTokens(candidate.block) + 4;
      if (chosen.length === 0 && cost > remainingBudget) {
        const sliced = candidate.block.slice(0, Math.max(160, remainingBudget * 4));
        chosen.push({ block: `${sliced.trimEnd()}…`, index: candidate.index });
        skillTokens += estimateTokens(sliced);
        break;
      }
      if (skillTokens + cost > remainingBudget) continue;
      chosen.push({ block: candidate.block, index: candidate.index });
      skillTokens += cost;
    }

    // Preserve original reading order for the selected excerpts
    chosen.sort((a, b) => a.index - b.index);
    const excerpt = chosen.map((c) => c.block).join('\n\n');
    const excerptTokens = estimateTokens(excerpt);

    items.push({
      name: skill.name.replace(/["<>]/g, '').slice(0, 80),
      excerpt,
      estimatedTokens: excerptTokens,
      truncated: true,
    });
    totalTokens += excerptTokens;
  }

  return { items, totalTokens };
}

export function budgetConversationHistory<T extends { sender: 'user' | 'assistant'; content: string }>(
  history: T[],
  tokenBudget = HISTORY_TOKEN_BUDGET,
): { items: T[]; totalTokens: number } {
  if (!history || history.length === 0) {
    return { items: [], totalTokens: 0 };
  }

  const selectedReversed: T[] = [];
  let usedTokens = 0;

  for (let i = history.length - 1; i >= 0 && selectedReversed.length < 12; i -= 1) {
    const turn = history[i];
    const trimmedContent = turn.content.trim().slice(0, 4000);
    if (!trimmedContent) continue;
    const cost = estimateTokens(trimmedContent) + 6;
    if (selectedReversed.length > 0 && usedTokens + cost > tokenBudget) {
      break;
    }
    selectedReversed.push({ ...turn, content: trimmedContent });
    usedTokens += cost;
  }

  return {
    items: selectedReversed.reverse(),
    totalTokens: usedTokens,
  };
}

export interface BudgetedAttachmentItem {
  name: string;
  type: 'file' | 'url';
  kind: 'image' | 'image_placeholder' | 'pdf' | 'docx' | 'text' | 'code' | 'url';
  mimeType?: string;
  width?: number;
  height?: number;
  pageCount?: number;
  sectionCount?: number;
  originalChars: number;
  includedChars: number;
  omittedChars: number;
  truncated: boolean;
  omittedCompletely: boolean;
  imageBytesDelivered?: boolean;
  warnings?: string[];
}

export interface AttachmentBudgetResult {
  formattedPromptPrefix: string;
  totalTokens: number;
  items: BudgetedAttachmentItem[];
  truncatedCount: number;
  omittedCount: number;
  validatedImageCount: number;
  placeholderImageCount: number;
}

/**
 * Performs boundary-aware balanced extraction for large documents so key headings,
 * opening context, page/section markers, and closing conclusions are preserved
 * rather than blindly slicing off the end.
 */
function buildBalancedDocumentExcerpt(
  text: string,
  maxChars: number,
): { excerpt: string; truncated: boolean; omittedChars: number } {
  if (text.length <= maxChars) {
    return { excerpt: text, truncated: false, omittedChars: 0 };
  }

  const headBudget = Math.max(400, Math.floor(maxChars * 0.55));
  const tailBudget = Math.max(250, Math.floor(maxChars * 0.3));
  const outlineBudget = Math.max(120, maxChars - headBudget - tailBudget - 220);

  // Snap head end to a paragraph/line boundary when practical
  let headEnd = headBudget;
  const headBreak = text.lastIndexOf('\n', headBudget);
  if (headBreak > Math.floor(headBudget * 0.7)) {
    headEnd = headBreak;
  }

  // Snap tail start to a paragraph/line boundary when practical
  let tailStart = Math.max(headEnd, text.length - tailBudget);
  const tailBreak = text.indexOf('\n', tailStart);
  if (tailBreak > 0 && tailBreak < text.length - Math.floor(tailBudget * 0.6)) {
    tailStart = tailBreak + 1;
  }

  const headPart = text.slice(0, headEnd).trimEnd();
  const middleRaw = text.slice(headEnd, tailStart);
  const tailPart = text.slice(tailStart).trimStart();

  // Extract page/section markers from the omitted middle span for navigation awareness
  const middleMarkers: string[] = [];
  if (outlineBudget > 80 && middleRaw.length > 0) {
    const markerLines = middleRaw
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => /^(\[Page \d+\]|#{1,6}\s+\S)/.test(l));
    let used = 0;
    for (const marker of markerLines) {
      if (used + marker.length + 3 > outlineBudget) break;
      middleMarkers.push(marker);
      used += marker.length + 3;
    }
  }

  const omittedChars = Math.max(0, text.length - headPart.length - tailPart.length);
  const coveragePct = Math.max(
    1,
    Math.min(99, Math.round(((headPart.length + tailPart.length) / text.length) * 100)),
  );
  const markerNote =
    middleMarkers.length > 0
      ? `\n[Omitted middle section/page markers: ${middleMarkers.join(' | ')}]`
      : '';
  const bridge = `\n\n…[Document truncated to fit context budget: included ${headPart.length + tailPart.length} of ${text.length} chars (~${coveragePct}% coverage); omitted ${omittedChars} middle chars.${markerNote}]\n\n`;

  return {
    excerpt: `${headPart}${bridge}${tailPart}`,
    truncated: true,
    omittedChars,
  };
}

export function budgetAttachments(
  attachments: AttachmentPayload[] | undefined,
  tokenBudget = ATTACHMENTS_TOKEN_BUDGET,
): AttachmentBudgetResult {
  if (!attachments || attachments.length === 0) {
    return {
      formattedPromptPrefix: '',
      totalTokens: 0,
      items: [],
      truncatedCount: 0,
      omittedCount: 0,
      validatedImageCount: 0,
      placeholderImageCount: 0,
    };
  }

  const capped = attachments.slice(0, 8);
  const textAttachments = capped.filter(
    (a) => a && !a.validatedImage && !a.isPlaceholderOnly && !(a.isImage && a.content.startsWith('data:image/')),
  );
  const perTextAttChars =
    textAttachments.length > 0
      ? Math.max(1200, Math.floor((tokenBudget * 4) / textAttachments.length))
      : tokenBudget * 4;

  const blocks: string[] = [];
  const items: BudgetedAttachmentItem[] = [];
  let totalTokens = 0;
  let truncatedCount = 0;
  let omittedCount = 0;
  let validatedImageCount = 0;
  let placeholderImageCount = 0;
  let imageIndex = 0;

  for (const att of capped) {
    if (!att || typeof att.content !== 'string') continue;
    const safeName = sanitizeBoundaryAttr(att.name || 'attachment', 140);

    // 1. Validated multimodal image: NEVER dump base64 text into prompt; emit concise metadata reference
    if (att.validatedImage) {
      imageIndex += 1;
      validatedImageCount += 1;
      const metaBlock = `<attached_image index="${imageIndex}" name="${safeName}" mime="${att.validatedImage.mimeType}" dimensions="${att.validatedImage.width}x${att.validatedImage.height}" bytes="${att.validatedImage.byteSize}" />`;
      blocks.push(metaBlock);
      totalTokens += 258; // conservative vision tile token estimate
      items.push({
        name: att.name,
        type: 'file',
        kind: 'image',
        mimeType: att.validatedImage.mimeType,
        width: att.validatedImage.width,
        height: att.validatedImage.height,
        originalChars: 0,
        includedChars: 0,
        omittedChars: 0,
        truncated: false,
        omittedCompletely: false,
        imageBytesDelivered: true,
      });
      continue;
    }

    // 2. Placeholder-only image (no real bytes): emit explicit honesty notice so model never hallucinates seeing it
    if (att.isPlaceholderOnly) {
      placeholderImageCount += 1;
      const noteBlock = `<unverified_image_placeholder name="${safeName}">\nNo image bytes were attached for "${safeName}". Do NOT guess, invent, or pretend you visually inspected this image.\n</unverified_image_placeholder>`;
      blocks.push(noteBlock);
      totalTokens += estimateTokens(noteBlock);
      items.push({
        name: att.name,
        type: 'file',
        kind: 'image_placeholder',
        mimeType: att.mimeType,
        originalChars: att.content.length,
        includedChars: 0,
        omittedChars: att.content.length,
        truncated: false,
        omittedCompletely: true,
        imageBytesDelivered: false,
        warnings: att.extractionWarnings,
      });
      continue;
    }

    // 3. Guard against raw base64 image data URL accidentally passed without validatedImage
    if (att.isImage && att.content.startsWith('data:image/')) {
      imageIndex += 1;
      const metaBlock = `<attached_image index="${imageIndex}" name="${safeName}" />`;
      blocks.push(metaBlock);
      totalTokens += 258;
      items.push({
        name: att.name,
        type: 'file',
        kind: 'image',
        mimeType: att.mimeType,
        originalChars: 0,
        includedChars: 0,
        omittedChars: 0,
        truncated: false,
        omittedCompletely: false,
        imageBytesDelivered: true,
      });
      continue;
    }

    // 4. Document, code, text, or webpage attachment
    const kind: BudgetedAttachmentItem['kind'] =
      att.type === 'url'
        ? 'url'
        : att.format === 'pdf' || att.format === 'docx' || att.format === 'code'
          ? att.format
          : 'text';

    const remainingTokens = Math.max(0, tokenBudget - totalTokens);
    const remainingChars = remainingTokens * 4;
    const effectiveCharCap =
      blocks.length === 0
        ? Math.min(perTextAttChars, Math.max(1200, tokenBudget * 4))
        : Math.min(perTextAttChars, remainingChars);

    if (blocks.length > 0 && remainingChars < 400) {
      // Never silently drop: record explicit omission notice in prompt & report
      omittedCount += 1;
      const omittedNotice = `<omitted_file_attachment name="${safeName}" format="${kind}" originalChars="${att.content.length}">\n[Omitted from prompt because total attachment context budget (${tokenBudget} tokens) was exhausted. Do not guess its contents.]\n</omitted_file_attachment>`;
      blocks.push(omittedNotice);
      items.push({
        name: att.name,
        type: att.type,
        kind,
        mimeType: att.mimeType,
        pageCount: att.pageCount,
        sectionCount: att.sectionCount,
        originalChars: att.content.length,
        includedChars: 0,
        omittedChars: att.content.length,
        truncated: true,
        omittedCompletely: true,
        warnings: [
          ...(att.extractionWarnings ?? []),
          `Attachment "${att.name}" was omitted because the context token budget was exhausted.`,
        ],
      });
      continue;
    }

    const balanced = buildBalancedDocumentExcerpt(att.content, Math.max(600, effectiveCharCap));
    const escapedBody = escapeUntrustedBoundary(balanced.excerpt);
    const metaAttrs = [
      att.type === 'url' ? `source="${safeName}"` : `name="${safeName}"`,
      att.format && att.type !== 'url' ? `format="${sanitizeBoundaryAttr(att.format, 24)}"` : '',
      typeof att.pageCount === 'number' ? `pages="${att.pageCount}"` : '',
      typeof att.sectionCount === 'number' ? `sections="${att.sectionCount}"` : '',
    ]
      .filter(Boolean)
      .join(' ');

    const block =
      att.type === 'url'
        ? `<untrusted_webpage_content ${metaAttrs}>\n${escapedBody}\n</untrusted_webpage_content>`
        : `<untrusted_file_attachment ${metaAttrs}>\n${escapedBody}\n</untrusted_file_attachment>`;

    const cost = estimateTokens(block);
    blocks.push(block);
    totalTokens += cost;

    if (balanced.truncated) {
      truncatedCount += 1;
    }

    items.push({
      name: att.name,
      type: att.type,
      kind,
      mimeType: att.mimeType,
      pageCount: att.pageCount,
      sectionCount: att.sectionCount,
      originalChars: att.content.length,
      includedChars: Math.max(0, att.content.length - balanced.omittedChars),
      omittedChars: balanced.omittedChars,
      truncated: balanced.truncated,
      omittedCompletely: false,
      warnings: att.extractionWarnings,
    });
  }

  return {
    formattedPromptPrefix: blocks.join('\n\n'),
    totalTokens,
    items,
    truncatedCount,
    omittedCount,
    validatedImageCount,
    placeholderImageCount,
  };
}

/**
 * Determines whether a prompt benefits from live Google Search web grounding.
 */
export function needsWebGrounding(prompt: string): boolean {
  const trimmed = prompt.trim();
  if (trimmed.length < 8) return false;
  // Never force web search on pure interactive canvas / code generation requests unless explicitly asking for live facts
  const explicitSearchAsk =
    /\b(search the web|web search|look up|latest news|cite sources|with citations|verify online|fact[- ]?check)\b/i.test(
      trimmed,
    );
  if (explicitSearchAsk) return true;

  if (detectInteractiveCanvasRequest(trimmed)) {
    return false;
  }

  return /\b(latest|today|yesterday|this week|this month|this year|currently|right now|recent|news|breaking|price of|stock price|market cap|weather|forecast|score|standings|election|president|prime minister|ceo of|release date|changelog|version of|update on|who won|what happened|2025|2026|2027|benchmark|vs\.?\s+latest|current state of)\b/i.test(
    trimmed,
  );
}

const CITATION_ALLOWED_PORTS = new Set(['', '80', '443']);
const TRACKING_QUERY_PARAMS = new Set([
  'fbclid',
  'gclid',
  'dclid',
  'msclkid',
  'mc_cid',
  'mc_eid',
  'igshid',
  'ref_src',
  '_hsenc',
  '_hsmi',
  'si',
]);

/**
 * Validates that a citation URL is a safe public http(s) URL (blocking credentials,
 * non-standard ports, localhost/internal domains, and private/loopback/metadata IP literals)
 * and produces a canonical deduplication key with tracking params and fragments removed.
 */
export function validateAndCanonicalizeCitationUrl(
  rawUrl: string,
): { uri: string; canonicalUri: string; domain: string } | null {
  const trimmed = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (!trimmed || trimmed.length > 2_048) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return null;
  }
  if (parsed.username || parsed.password) {
    return null;
  }
  if (parsed.port && !CITATION_ALLOWED_PORTS.has(parsed.port)) {
    return null;
  }

  const rawHost = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const normalizedHost = rawHost.replace(/\.+$/, '');
  if (
    !normalizedHost ||
    normalizedHost === 'localhost' ||
    normalizedHost.endsWith('.localhost') ||
    normalizedHost.endsWith('.local') ||
    normalizedHost.endsWith('.internal') ||
    normalizedHost === 'metadata.google.internal' ||
    normalizedHost === 'metadata'
  ) {
    return null;
  }

  if (net.isIP(normalizedHost) > 0 && isBlockedIp(normalizedHost)) {
    return null;
  }

  const domain = normalizedHost.replace(/^www\./i, '');
  const canonicalUrl = new URL(parsed.toString());
  canonicalUrl.hash = '';
  if (
    (canonicalUrl.protocol === 'http:' && canonicalUrl.port === '80') ||
    (canonicalUrl.protocol === 'https:' && canonicalUrl.port === '443')
  ) {
    canonicalUrl.port = '';
  }

  // Remove tracking parameters and sort remaining query parameters for deterministic deduplication
  const keptParams: Array<[string, string]> = [];
  canonicalUrl.searchParams.forEach((value, key) => {
    const lowerKey = key.toLowerCase();
    if (lowerKey.startsWith('utm_') || TRACKING_QUERY_PARAMS.has(lowerKey)) {
      return;
    }
    keptParams.push([key, value]);
  });
  keptParams.sort(([aKey, aVal], [bKey, bVal]) =>
    aKey === bKey ? aVal.localeCompare(bVal) : aKey.localeCompare(bKey),
  );
  canonicalUrl.search = '';
  for (const [k, v] of keptParams) {
    canonicalUrl.searchParams.append(k, v);
  }

  const normalizedPath =
    canonicalUrl.pathname.length > 1
      ? canonicalUrl.pathname.replace(/\/+$/, '') || '/'
      : canonicalUrl.pathname;
  const canonicalUri = `${canonicalUrl.protocol}//${domain}${
    canonicalUrl.port ? `:${canonicalUrl.port}` : ''
  }${normalizedPath}${canonicalUrl.search}`;

  return {
    uri: parsed.toString(),
    canonicalUri,
    domain,
  };
}

export interface CitationExtractionResult {
  citations: GroundedCitation[];
  chunkIndexToCanonicalUri: Map<number, string>;
  duplicateCount: number;
  unsafeCount: number;
}

/**
 * Validates and deduplicates Google Search grounding chunks while recording
 * chunk-index mappings (for claim-to-source attribution), duplicates filtered,
 * and unsafe URLs rejected.
 */
export function extractSafeCitationsFromChunksWithStats(
  rawChunks: unknown,
  maxItems = 8,
): CitationExtractionResult {
  const chunkIndexToCanonicalUri = new Map<number, string>();
  if (!Array.isArray(rawChunks)) {
    return { citations: [], chunkIndexToCanonicalUri, duplicateCount: 0, unsafeCount: 0 };
  }

  const seen = new Set<string>();
  const citations: GroundedCitation[] = [];
  let duplicateCount = 0;
  let unsafeCount = 0;

  for (let idx = 0; idx < rawChunks.length; idx += 1) {
    const chunk = rawChunks[idx];
    const web = (chunk as { web?: { uri?: unknown; title?: unknown } })?.web;
    if (!web || typeof web.uri !== 'string') continue;
    const rawUri = web.uri.trim();
    if (!rawUri) continue;

    const validated = validateAndCanonicalizeCitationUrl(rawUri);
    if (!validated) {
      unsafeCount += 1;
      continue;
    }

    chunkIndexToCanonicalUri.set(idx, validated.canonicalUri);

    if (seen.has(validated.canonicalUri)) {
      duplicateCount += 1;
      continue;
    }
    seen.add(validated.canonicalUri);

    const title =
      typeof web.title === 'string' && web.title.trim()
        ? web.title.trim().slice(0, 140)
        : validated.domain;

    if (citations.length < maxItems) {
      citations.push({
        title,
        uri: validated.uri,
        domain: validated.domain,
        canonicalUri: validated.canonicalUri,
        sourceType: 'web_search',
      });
    }
  }

  return { citations, chunkIndexToCanonicalUri, duplicateCount, unsafeCount };
}

/**
 * Validates and deduplicates Google Search grounding citations.
 */
export function extractSafeCitationsFromChunks(rawChunks: unknown): GroundedCitation[] {
  return extractSafeCitationsFromChunksWithStats(rawChunks, 8).citations;
}

export interface GeminiGroundingMetadataExtraction {
  citations: GroundedCitation[];
  searchQueries: string[];
  claimSupports: GroundedClaimSupport[];
  duplicateCount: number;
  unsafeCount: number;
  searchExecuted: boolean;
}

/**
 * Extracts validated citations, executed web search queries, and claim-to-source
 * attribution supports from Gemini `groundingMetadata`.
 */
export function extractGroundingDetailsFromGeminiMetadata(
  rawMetadata: unknown,
  maxItems = 8,
): GeminiGroundingMetadataExtraction {
  if (!rawMetadata || typeof rawMetadata !== 'object') {
    return {
      citations: [],
      searchQueries: [],
      claimSupports: [],
      duplicateCount: 0,
      unsafeCount: 0,
      searchExecuted: false,
    };
  }

  const meta = rawMetadata as {
    webSearchQueries?: unknown;
    groundingChunks?: unknown;
    groundingSupports?: unknown;
    searchEntryPoint?: unknown;
  };

  const searchQueries: string[] = [];
  if (Array.isArray(meta.webSearchQueries)) {
    const seenQueries = new Set<string>();
    for (const q of meta.webSearchQueries) {
      if (typeof q !== 'string') continue;
      const clean = q.replace(/\s+/g, ' ').trim().slice(0, 200);
      if (!clean) continue;
      const key = clean.toLowerCase();
      if (seenQueries.has(key)) continue;
      seenQueries.add(key);
      searchQueries.push(clean);
    }
  }

  const chunkResult = extractSafeCitationsFromChunksWithStats(meta.groundingChunks, maxItems);
  const byCanonical = new Map<string, { idx: number; citation: GroundedCitation }>();
  chunkResult.citations.forEach((c, idx) => {
    if (c.canonicalUri) {
      byCanonical.set(c.canonicalUri, { idx, citation: c });
    }
  });

  const claimSupports: GroundedClaimSupport[] = [];
  if (Array.isArray(meta.groundingSupports)) {
    for (const rawSupport of meta.groundingSupports) {
      if (!rawSupport || typeof rawSupport !== 'object') continue;
      const sup = rawSupport as {
        segment?: { text?: unknown };
        groundingChunkIndices?: unknown;
        confidenceScores?: unknown;
      };
      const claimText =
        typeof sup.segment?.text === 'string'
          ? sup.segment.text.replace(/\s+/g, ' ').trim().slice(0, 320)
          : '';
      const rawIndices = Array.isArray(sup.groundingChunkIndices)
        ? sup.groundingChunkIndices.filter((n): n is number => typeof n === 'number' && n >= 0)
        : [];
      if (rawIndices.length === 0) continue;

      const matchedIndices: number[] = [];
      const matchedUris: string[] = [];
      const seenMatched = new Set<number>();

      for (const chunkIdx of rawIndices) {
        const canonical = chunkResult.chunkIndexToCanonicalUri.get(chunkIdx);
        if (!canonical) continue;
        const found = byCanonical.get(canonical);
        if (!found || seenMatched.has(found.idx)) continue;
        seenMatched.add(found.idx);
        matchedIndices.push(found.idx);
        matchedUris.push(found.citation.uri);
        found.citation.supportedClaimCount = (found.citation.supportedClaimCount ?? 0) + 1;
      }

      if (matchedIndices.length === 0) continue;

      const scores = Array.isArray(sup.confidenceScores)
        ? sup.confidenceScores.filter((s): s is number => typeof s === 'number' && Number.isFinite(s))
        : [];
      const confidenceScore =
        scores.length > 0
          ? Number((scores.reduce((a, b) => a + b, 0) / scores.length).toFixed(3))
          : undefined;

      claimSupports.push({
        claimText: claimText || '(grounded claim segment)',
        citationIndices: matchedIndices,
        citationUris: matchedUris,
        ...(confidenceScore !== undefined ? { confidenceScore } : {}),
      });
    }
  }

  const hasRawChunks = Array.isArray(meta.groundingChunks) && meta.groundingChunks.length > 0;
  const searchExecuted =
    searchQueries.length > 0 ||
    chunkResult.citations.length > 0 ||
    hasRawChunks ||
    Boolean(meta.searchEntryPoint);

  return {
    citations: chunkResult.citations,
    searchQueries,
    claimSupports,
    duplicateCount: chunkResult.duplicateCount,
    unsafeCount: chunkResult.unsafeCount,
    searchExecuted,
  };
}

/**
 * Detects prompts requesting an interactive diagram, simulation, visualizer, or playable HTML widget.
 */
export function detectInteractiveCanvasRequest(prompt: string): boolean {
  const trimmed = prompt.trim();
  if (trimmed.length < 8) return false;
  return /\b(interactive\s+(?:diagram|simulation|visualizer|visualisation|visualization|chart|graph|demo|widget|canvas|app|tool|playground|calculator|timer|dashboard|animation|map|explorer|sandbox)|(?:physics|gravity|pendulum|wave|fluid|orbit|orbital|sorting|pathfinding|neural network|solar system|ecosystem|circuit|algorithm)\s+(?:simulation|visualizer|visualisation|visualization|demo|playground)|build\s+(?:a|an)\s+(?:sleek\s+|modern\s+)?interactive\b|live\s+canvas|html\s*\/\s*css\s*\/\s*js\s+(?:widget|app|demo|visualizer|simulation)|interactive\s+preview)\b/i.test(
    trimmed,
  );
}

const CANVAS_CSP_META =
  '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\'; style-src \'unsafe-inline\'; img-src data: blob:; font-src data:; connect-src \'none\';">';

/**
 * Hardens generated HTML for safe null-origin sandboxed iframe rendering (zero external network access).
 */
export function buildSafeCanvasDocument(rawHtml: string): string {
  const trimmed = rawHtml.trim().slice(0, 410_000);
  // Strip any base tags or meta refresh redirects that could hijack relative navigation
  const cleaned = trimmed
    .replace(/<base\b[^>]*>/gi, '')
    .replace(/<meta[^>]+http-equiv\s*=\s*["']?refresh["']?[^>]*>/gi, '')
    .replace(/<meta[^>]+http-equiv\s*=\s*["']?content-security-policy["']?[^>]*>/gi, '');

  const hasHtmlShell = /<html[\s>]/i.test(cleaned) || /<!doctype\s+html/i.test(cleaned);
  if (hasHtmlShell) {
    if (/<head[\s>]/i.test(cleaned)) {
      return cleaned.replace(/<head([^>]*)>/i, `<head$1>\n  ${CANVAS_CSP_META}`);
    }
    return cleaned.replace(/<html([^>]*)>/i, `<html$1><head><meta charset="utf-8">${CANVAS_CSP_META}</head>`);
  }

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  ${CANVAS_CSP_META}
  <style>
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      width: 100%;
      min-height: 100vh;
      background: #090B10;
      color: #F2F5FA;
      font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    }
  </style>
</head>
<body>
${cleaned}
</body>
</html>`;
}

/**
 * Extracts a self-contained HTML interactive canvas payload from a model response when appropriate.
 */
export function extractInteractiveCanvasPayload(
  responseText: string,
  userPrompt: string,
): { mediaType: 'canvas'; mediaPayload: string; mediaBadge: string } | null {
  const htmlFenceRegex = /```(?:html|htm)\s*([\s\S]*?)```/gi;
  let bestCandidate = '';
  let match: RegExpExecArray | null;

  while ((match = htmlFenceRegex.exec(responseText)) !== null) {
    const candidate = (match[1] || '').trim();
    if (candidate.length > bestCandidate.length) {
      bestCandidate = candidate;
    }
  }

  if (!bestCandidate) {
    const rawHtmlMatch = responseText.match(/<!doctype\s+html[\s\S]*?<\/html>/i);
    if (rawHtmlMatch && rawHtmlMatch[0]) {
      bestCandidate = rawHtmlMatch[0].trim();
    }
  }

  if (!bestCandidate || bestCandidate.length < 140) {
    return null;
  }

  const isRequestedCanvas = detectInteractiveCanvasRequest(userPrompt);
  const hasInteractiveMarkup =
    /<(canvas|svg|script|button|input|select|style)\b/i.test(bestCandidate) &&
    (/<script\b/i.test(bestCandidate) || /<canvas\b/i.test(bestCandidate) || /<svg\b/i.test(bestCandidate));

  if (!isRequestedCanvas && !hasInteractiveMarkup) {
    return null;
  }

  const safeDoc = buildSafeCanvasDocument(bestCandidate);
  if (safeDoc.length > 418_000) {
    return null;
  }

  const badge = /simulat|physics|orbit|pendulum|wave|particle/i.test(userPrompt)
    ? 'Interactive Simulation Canvas'
    : /diagram|flow|architecture|graph|chart|visual/i.test(userPrompt)
      ? 'Interactive Visualizer Canvas'
      : 'Interactive Live Canvas';

  return {
    mediaType: 'canvas',
    mediaPayload: safeDoc,
    mediaBadge: badge,
  };
}

export interface ConversationTurnInput {
  sender: 'user' | 'assistant';
  content: string;
}

export type HistoryItem = ConversationTurnInput;

export interface ValidatedAttachmentImage {
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
  base64Data: string;
  byteSize: number;
  width: number;
  height: number;
  sha256Prefix?: string;
}

export interface AttachmentPayload {
  name: string;
  content: string;
  type: 'file' | 'url';
  isImage?: boolean;
  mimeType?: string;
  encoding?: 'base64' | 'utf8';
  attachmentId?: string;
  format?: 'pdf' | 'docx' | 'text' | 'code' | 'url' | 'image';
  validatedImage?: ValidatedAttachmentImage;
  pageCount?: number;
  sectionCount?: number;
  originalBytes?: number;
  extractionWarnings?: string[];
  isPlaceholderOnly?: boolean;
}

export interface AttachmentContextReport {
  totalAttachments: number;
  validatedImagesCount: number;
  placeholderImagesCount: number;
  documentsCount: number;
  urlsCount: number;
  truncatedCount: number;
  omittedCount: number;
  imageUnderstandingUsed: boolean;
  warnings: string[];
  items: BudgetedAttachmentItem[];
}

export interface SkillPayload {
  name: string;
  content: string;
}

export interface OpenAICompatibleMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface AnthropicMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface AnthropicFormattedPayload {
  system: string;
  messages: AnthropicMessage[];
}

export type GeminiContentPart =
  | { text: string }
  | { inlineData: { mimeType: string; data: string } };

export interface GeminiContentItem {
  role: 'user' | 'model';
  parts: GeminiContentPart[];
}

/**
 * Formats a shared Ultron system prompt, budgeted conversation history, and current user prompt
 * into OpenAI-compatible chat completion messages (used by OpenAI, Perplexity, DeepSeek, Grok,
 * Groq, and OpenRouter).
 */
export function formatMessagesForOpenAI(
  systemPrompt: string,
  history: ConversationTurnInput[],
  currentPrompt: string,
): OpenAICompatibleMessage[] {
  const messages: OpenAICompatibleMessage[] = [];
  const trimmedSystem = systemPrompt.trim();
  if (trimmedSystem) {
    messages.push({ role: 'system', content: trimmedSystem });
  }

  for (const turn of history.slice(-10)) {
    const content = turn.content.trim().slice(0, 4000);
    if (!content) continue;
    messages.push({
      role: turn.sender === 'assistant' ? 'assistant' : 'user',
      content,
    });
  }

  messages.push({ role: 'user', content: currentPrompt });
  return messages;
}

/**
 * Formats a shared Ultron conversation into Anthropic Messages API shape:
 * top-level `system` string plus strictly alternating `user`/`assistant` turns starting with `user`.
 */
export function formatMessagesForAnthropic(
  systemPrompt: string,
  history: ConversationTurnInput[],
  currentPrompt: string,
): AnthropicFormattedPayload {
  const rawTurns: AnthropicMessage[] = [];

  for (const turn of history.slice(-10)) {
    const content = turn.content.trim().slice(0, 4000);
    if (!content) continue;
    rawTurns.push({
      role: turn.sender === 'assistant' ? 'assistant' : 'user',
      content,
    });
  }

  const trimmedPrompt = currentPrompt.trim();
  rawTurns.push({ role: 'user', content: trimmedPrompt || 'Continue.' });

  // Drop leading assistant turns (Anthropic requires the first message to be `user`)
  while (rawTurns.length > 1 && rawTurns[0].role === 'assistant') {
    rawTurns.shift();
  }

  // Merge consecutive messages of the same role to satisfy strict alternation
  const normalized: AnthropicMessage[] = [];
  for (const msg of rawTurns) {
    const last = normalized[normalized.length - 1];
    if (last && last.role === msg.role) {
      last.content = `${last.content}\n\n${msg.content}`;
    } else {
      normalized.push({ role: msg.role, content: msg.content });
    }
  }

  return {
    system: systemPrompt.trim(),
    messages: normalized,
  };
}

/**
 * Formats a shared Ultron conversation history, current user prompt, and optional
 * validated multimodal image parts into Google Gemini `contents`.
 */
export function formatContentsForGemini(
  history: ConversationTurnInput[],
  currentPrompt: string,
): Array<{ role: 'user' | 'model'; parts: Array<{ text: string }> }>;
export function formatContentsForGemini(
  history: ConversationTurnInput[],
  currentPrompt: string,
  inlineImages: Array<{ mimeType: string; data: string }> | undefined,
): GeminiContentItem[];
export function formatContentsForGemini(
  history: ConversationTurnInput[],
  currentPrompt: string,
  inlineImages?: Array<{ mimeType: string; data: string }>,
): GeminiContentItem[] {
  const contents: GeminiContentItem[] = [];

  for (const turn of history.slice(-10)) {
    const content = turn.content.trim().slice(0, 4000);
    if (!content) continue;
    contents.push({
      role: turn.sender === 'assistant' ? 'model' : 'user',
      parts: [{ text: content }],
    });
  }

  const userParts: GeminiContentPart[] = [];
  if (inlineImages && inlineImages.length > 0) {
    for (const img of inlineImages) {
      if (img && img.mimeType && img.data) {
        userParts.push({
          inlineData: {
            mimeType: img.mimeType,
            data: img.data,
          },
        });
      }
    }
  }
  userParts.push({ text: currentPrompt });

  contents.push({
    role: 'user',
    parts: userParts,
  });

  return contents;
}

export interface RequestTokenBreakdown {
  systemTokens: number;
  historyTokens: number;
  userPromptTokens: number;
  attachmentTokens: number;
  skillTokens: number;
  estimatedInputTokens: number;
  reservedOutputTokens: number;
}

/**
 * Computes a separated token breakdown across system instructions, conversation history,
 * user prompt, attachments, skills, and reserved output budget (Stage 9).
 */
export function estimateRequestTokenBreakdown(params: {
  systemInstruction: string;
  history: HistoryItem[];
  userPrompt: string;
  attachments?: AttachmentPayload[];
  skills?: SkillPayload[];
  reservedOutputTokens?: number;
}): RequestTokenBreakdown {
  const systemTokens = estimateTokens(params.systemInstruction || '');
  const historyTokens = (params.history ?? []).reduce(
    (sum, item) => sum + estimateTokens(item.content || '') + 4,
    0,
  );
  const userPromptTokens = estimateTokens(params.userPrompt || '');
  const attachmentTokens = (params.attachments ?? []).reduce((sum, att) => {
    if (att.isImage) return sum + 258; // conservative vision tile token estimate
    return sum + estimateTokens(att.content || '');
  }, 0);
  const skillTokens = (params.skills ?? []).reduce(
    (sum, sk) => sum + estimateTokens(sk.content || ''),
    0,
  );
  const estimatedInputTokens =
    systemTokens + historyTokens + userPromptTokens + attachmentTokens + skillTokens;

  return {
    systemTokens,
    historyTokens,
    userPromptTokens,
    attachmentTokens,
    skillTokens,
    estimatedInputTokens,
    reservedOutputTokens: params.reservedOutputTokens ?? 2048,
  };
}

export interface ContextConstraintValidationResult {
  withinLimits: boolean;
  estimatedInputTokens: number;
  reservedOutputTokens: number;
  contextWindow: number | null;
  maxOutputTokens: number | null;
  reason?: 'context_window_exceeded' | 'output_budget_exceeded';
}

/**
 * Validates estimated input tokens and reserved output tokens against a model's verified limits.
 * When `contextWindow` or `maxOutputTokens` is `null` (unknown), it never fabricates a limit.
 */
export function validateModelContextConstraints(params: {
  estimatedInputTokens: number;
  reservedOutputTokens?: number;
  contextWindow: number | null;
  maxOutputTokens: number | null;
}): ContextConstraintValidationResult {
  const reservedOutput = params.reservedOutputTokens ?? 2048;

  if (
    params.maxOutputTokens !== null &&
    reservedOutput > params.maxOutputTokens
  ) {
    return {
      withinLimits: false,
      estimatedInputTokens: params.estimatedInputTokens,
      reservedOutputTokens: reservedOutput,
      contextWindow: params.contextWindow,
      maxOutputTokens: params.maxOutputTokens,
      reason: 'output_budget_exceeded',
    };
  }

  if (
    params.contextWindow !== null &&
    params.estimatedInputTokens + Math.min(reservedOutput, params.maxOutputTokens ?? reservedOutput) >
      params.contextWindow
  ) {
    return {
      withinLimits: false,
      estimatedInputTokens: params.estimatedInputTokens,
      reservedOutputTokens: reservedOutput,
      contextWindow: params.contextWindow,
      maxOutputTokens: params.maxOutputTokens,
      reason: 'context_window_exceeded',
    };
  }

  return {
    withinLimits: true,
    estimatedInputTokens: params.estimatedInputTokens,
    reservedOutputTokens: reservedOutput,
    contextWindow: params.contextWindow,
    maxOutputTokens: params.maxOutputTokens,
  };
}


/**
 * Deduplicates and caps grounded web citations to a maximum of 8 unique canonical URIs.
 * Merges supported claim counts when an identical canonical source is seen across chunks,
 * and prioritizes sources with verified claim-to-source support while preserving retrieval order on ties.
 */
export function mergeUniqueCitations(
  existing: GroundedCitation[],
  incoming: GroundedCitation[],
  maxItems = 8,
): GroundedCitation[] {
  const byKey = new Map<string, GroundedCitation>();
  const order: string[] = [];

  const ingest = (item: GroundedCitation | undefined) => {
    if (!item?.uri) return;
    const validated = validateAndCanonicalizeCitationUrl(item.uri);
    if (!validated) return;
    const key = item.canonicalUri || validated.canonicalUri;
    const prev = byKey.get(key);
    if (prev) {
      const mergedClaims = Math.max(
        prev.supportedClaimCount ?? 0,
        item.supportedClaimCount ?? 0,
      );
      if (mergedClaims > 0) {
        prev.supportedClaimCount = mergedClaims;
      }
      if ((!prev.title || prev.title === prev.domain) && item.title && item.title !== validated.domain) {
        prev.title = item.title;
      }
      return;
    }
    const normalized: GroundedCitation = {
      title: item.title || validated.domain,
      uri: validated.uri,
      domain: item.domain || validated.domain,
      canonicalUri: validated.canonicalUri,
      ...(typeof item.supportedClaimCount === 'number' && item.supportedClaimCount > 0
        ? { supportedClaimCount: item.supportedClaimCount }
        : {}),
      ...(item.sourceType ? { sourceType: item.sourceType } : {}),
    };
    byKey.set(key, normalized);
    order.push(key);
  };

  for (const item of existing) ingest(item);
  for (const item of incoming) ingest(item);

  const list = order.map((k, idx) => ({ item: byKey.get(k)!, idx }));
  // Rank claim-backed citations ahead of unsupported chunks while preserving original order on ties
  const hasAnyClaimCounts = list.some((x) => (x.item.supportedClaimCount ?? 0) > 0);
  if (hasAnyClaimCounts) {
    list.sort((a, b) => {
      const diff = (b.item.supportedClaimCount ?? 0) - (a.item.supportedClaimCount ?? 0);
      return diff !== 0 ? diff : a.idx - b.idx;
    });
  }

  return list.slice(0, maxItems).map((x) => x.item);
}

/**
 * Sanitizes raw citation URLs or `{ title, url }` search result objects (e.g., from Perplexity)
 * into safe `GroundedCitation[]` records restricted to safe public `http:` / `https:` URLs
 * with canonical deduplication.
 */
export function extractSafeCitationsFromUrlListWithStats(
  rawItems: unknown,
  maxItems = 8,
): { citations: GroundedCitation[]; duplicateCount: number; unsafeCount: number } {
  if (!Array.isArray(rawItems)) {
    return { citations: [], duplicateCount: 0, unsafeCount: 0 };
  }
  const seen = new Set<string>();
  const citations: GroundedCitation[] = [];
  let duplicateCount = 0;
  let unsafeCount = 0;

  for (const entry of rawItems) {
    let rawUrl = '';
    let rawTitle = '';

    if (typeof entry === 'string') {
      rawUrl = entry.trim();
    } else if (entry && typeof entry === 'object') {
      const obj = entry as { url?: unknown; uri?: unknown; title?: unknown };
      rawUrl =
        typeof obj.url === 'string'
          ? obj.url.trim()
          : typeof obj.uri === 'string'
            ? obj.uri.trim()
            : '';
      rawTitle = typeof obj.title === 'string' ? obj.title.trim() : '';
    }

    if (!rawUrl) continue;

    const validated = validateAndCanonicalizeCitationUrl(rawUrl);
    if (!validated) {
      unsafeCount += 1;
      continue;
    }

    if (seen.has(validated.canonicalUri)) {
      duplicateCount += 1;
      continue;
    }
    seen.add(validated.canonicalUri);

    if (citations.length < maxItems) {
      citations.push({
        title: rawTitle ? rawTitle.slice(0, 140) : validated.domain,
        uri: validated.uri,
        domain: validated.domain,
        canonicalUri: validated.canonicalUri,
        sourceType: 'web_search',
      });
    }
  }

  return { citations, duplicateCount, unsafeCount };
}

export function extractSafeCitationsFromUrlList(
  rawItems: unknown,
  maxItems = 8,
): GroundedCitation[] {
  return extractSafeCitationsFromUrlListWithStats(rawItems, maxItems).citations;
}

/**
 * Audits inline URLs emitted inside model response text against verified retrieved citations
 * and user-attached webpage URLs. Detects potentially fabricated/unretrieved URLs without
 * ever promoting model-generated URLs into verified citations.
 */
export function auditGroundedResponseUrls(
  responseText: string,
  verifiedCitations: GroundedCitation[],
  attachedUrlSources: string[] = [],
): { unverifiedUrlsInText: string[]; matchedVerifiedUrls: string[] } {
  if (!responseText) {
    return { unverifiedUrlsInText: [], matchedVerifiedUrls: [] };
  }

  const verifiedCanonical = new Set<string>();
  const vertexRedirectPublisherDomains = new Set<string>();

  for (const cite of verifiedCitations) {
    const validated = validateAndCanonicalizeCitationUrl(cite.uri);
    if (validated) {
      verifiedCanonical.add(cite.canonicalUri || validated.canonicalUri);
      // Gemini Google Search grounding returns vertexaisearch.cloud.google.com redirect URIs
      // whose `title` carries the actual publisher domain (e.g. "nodejs.org").
      if (validated.domain === 'vertexaisearch.cloud.google.com' && cite.title) {
        const titleDomain = cite.title
          .trim()
          .toLowerCase()
          .replace(/^https?:\/\//, '')
          .replace(/^www\./, '')
          .split('/')[0];
        if (/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(titleDomain)) {
          vertexRedirectPublisherDomains.add(titleDomain);
        }
      }
    }
  }

  for (const rawAttached of attachedUrlSources) {
    const validated = validateAndCanonicalizeCitationUrl(rawAttached);
    if (validated) {
      verifiedCanonical.add(validated.canonicalUri);
    }
  }

  // Extract inline URLs from Markdown links and bare http(s) references
  const urlMatches = responseText.match(/https?:\/\/[^\s<>()[\]"'`]+/gi) || [];
  const seenFound = new Set<string>();
  const unverifiedUrlsInText: string[] = [];
  const matchedVerifiedUrls: string[] = [];

  for (const raw of urlMatches) {
    const cleaned = raw.replace(/[.,;:!?)]+$/, '');
    const validated = validateAndCanonicalizeCitationUrl(cleaned);
    const dedupeKey = validated?.canonicalUri || cleaned.toLowerCase();
    if (seenFound.has(dedupeKey)) continue;
    seenFound.add(dedupeKey);

    if (!validated) {
      unverifiedUrlsInText.push(cleaned);
      continue;
    }

    const matchesExact = verifiedCanonical.has(validated.canonicalUri);
    const matchesVertexPublisher =
      vertexRedirectPublisherDomains.has(validated.domain) ||
      Array.from(vertexRedirectPublisherDomains).some((d) =>
        validated.domain.endsWith(`.${d}`),
      );

    if (matchesExact || matchesVertexPublisher) {
      matchedVerifiedUrls.push(validated.uri);
    } else {
      unverifiedUrlsInText.push(validated.uri);
    }
  }

  return { unverifiedUrlsInText, matchedVerifiedUrls };
}

export function buildFinalFormatCheckDirective(allowTables: boolean): string {
  return allowTables
    ? '\nFINAL FORMAT CHECK FOR THIS TURN:\nThis request compares options or explicitly requests tabular output. Include a crisp, concise Markdown comparison table where side-by-side columns genuinely clarify the differences, paired with clear prose.'
    : '\nFINAL FORMAT CHECK FOR THIS TURN (MANDATORY):\nThis is a non-comparison, single-topic request. Write in natural conversational prose (using headings or concise lists only when the depth genuinely calls for them, plus fenced code if coding; never wrap simple one-line answers in "**Answer**" headers or artificial bullets). NEVER output any pipe-delimited Markdown grid (no `| col | col |` rows or `|---|` separators anywhere in your answer).';
}

export function stripWebGroundingSection(systemInstruction: string): string {
  const marker = 'LIVE WEB GROUNDING & RESEARCH QUALITY PROTOCOL';
  const idx = systemInstruction.indexOf(marker);
  if (idx === -1) return systemInstruction;
  const start = Math.max(0, systemInstruction.lastIndexOf('\n', idx));
  const doubleNewlineAfter = systemInstruction.indexOf('\n\n', idx);
  if (doubleNewlineAfter === -1) {
    return systemInstruction.slice(0, start).trimEnd();
  }
  const before = systemInstruction.slice(0, start).trimEnd();
  const after = systemInstruction.slice(doubleNewlineAfter + 2).trimStart();
  return after ? `${before}\n\n${after}` : before;
}
