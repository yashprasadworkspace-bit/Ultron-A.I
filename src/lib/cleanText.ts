/**
 * Shared deterministic clean-text sanitizer, speech normalizer, and tone-control
 * helpers used by both the backend AI orchestration engine and frontend renderers.
 */

import { stripMentorBlocksForPlainText } from './mentorBlocks.ts';
import { sanitizeUltronIdentity } from './textSanitizer.ts';

export type ResponseToneId = 'natural' | 'brief' | 'formal';

export interface ResponseTonePreset {
  id: ResponseToneId;
  shortLabel: string;
  label: string;
  settingsValue: string;
  description: string;
  promptDirective: string;
}

export const RESPONSE_TONE_PRESETS: ResponseTonePreset[] = [
  {
    id: 'natural',
    shortLabel: 'Natural',
    label: 'Natural & Human',
    settingsValue: 'Natural & Human',
    description: 'Warm, clear, conversational peer with zero robotic filler',
    promptDirective:
      'Write like a sharp, warm human colleague. Be natural, direct, and grounded—match the user’s depth organically without stiff corporate phrasing, robotic preambles, or filler sign-offs.',
  },
  {
    id: 'brief',
    shortLabel: 'Brief',
    label: 'Brief & Direct',
    settingsValue: 'Brief & Direct',
    description: 'Tight, scannable answers straight to the core point',
    promptDirective:
      'Keep responses tight, crisp, and scannable (typically 2–5 sharp sentences or a short bullet list unless the user asks for an exhaustive deep dive). Lead immediately with the direct answer or takeaway in as few words as needed while staying warm, clear, and accurate. Avoid fluff or repetition.',
  },
  {
    id: 'formal',
    shortLabel: 'Formal',
    label: 'Clear & Formal',
    settingsValue: 'Clear & Formal',
    description: 'Polished, structured clarity for professional or academic work',
    promptDirective:
      'Use a composed, polished, articulate register suited for professional, technical, or academic writing. Stay clear, human, and readable—never stuffy, bureaucratic, or robotic.',
  },
];

export function detectTonePresetId(preferredTone?: string): ResponseToneId {
  const lower = (preferredTone || '').trim().toLowerCase();
  if (!lower) return 'natural';
  if (/\b(brief|short|terse|compact|bullet|tl;?dr)\b/.test(lower)) {
    return 'brief';
  }
  if (/\b(formal|executive|academic|professional|polished|boardroom)\b/.test(lower)) {
    return 'formal';
  }
  return 'natural';
}

export function getTonePreset(id: ResponseToneId): ResponseTonePreset {
  return RESPONSE_TONE_PRESETS.find((t) => t.id === id) || RESPONSE_TONE_PRESETS[0];
}

export function cycleTonePresetId(current: ResponseToneId): ResponseToneId {
  if (current === 'natural') return 'brief';
  if (current === 'brief') return 'formal';
  return 'natural';
}

export function buildToneSystemDirective(preferredTone?: string): string {
  const trimmed = (preferredTone || '').trim().slice(0, 200);
  const preset = getTonePreset(detectTonePresetId(trimmed));
  const isCustomTone =
    Boolean(trimmed) &&
    trimmed.toLowerCase() !== 'warm, clear & concise' &&
    !RESPONSE_TONE_PRESETS.some(
      (p) =>
        p.settingsValue.toLowerCase() === trimmed.toLowerCase() ||
        p.shortLabel.toLowerCase() === trimmed.toLowerCase(),
    );

  if (isCustomTone) {
    return `${preset.promptDirective} Additional user tone preference: ${trimmed}.`;
  }
  return preset.promptDirective;
}

// --- Deterministic Junk & Control-Token Stripping ---

// Keep U+200D (ZWJ) intact in visible prose so compound emojis (e.g., 👨‍💻, 🧑‍🚀) render properly;
// sanitizeSpeechText strips U+200D and all emoji sequences before read-aloud TTS.
const CONTROL_AND_JUNK_CHARS_REGEX =
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\uFFFD\u200B\u200C\u200E\u200F\u2028-\u202F\uFEFF]/g;

const LEAKED_MODEL_TOKEN_REGEX =
  /<\|[^|\n]{1,40}\|>|<\/?(?:think|thought|thinking|reasoning|analysis|scratchpad|internal|system|assistant|user|tool_call|tool_response|untrusted_skill_reference)(?:\s+[^>\n]{0,120})?>|\[\/?(?:INST|SYS|ASSISTANT|USER)\]|\[PERSONA:[^\]]{1,120}\]|<\/?s>/gi;

// Strip full hidden reasoning blocks if a model emits <think>...</think>
const REASONING_BLOCK_REGEX =
  /<(think|thought|thinking|scratchpad|internal_reasoning)\b[^>]*>[\s\S]*?<\/\1>/gi;

// Matches HTML/XML tags in prose (requires tag name starting with a letter so math like `x < 5` or `a > b` stays intact)
const RAW_HTML_TAG_REGEX = /<\/?[a-zA-Z][a-zA-Z0-9:-]{0,24}(?:\s+[^<>\n]{0,200})?\/?>/g;

// Matches robotic AI opener preambles when followed by real content
const ROBOTIC_PREAMBLE_REGEX =
  /^(?:(?:certainly|absolutely|of course|sure thing|great question|that's a great question|excellent question|i'd be happy to help(?: with that)?|happy to help|here(?:'s| is) (?:a |the )?(?:comprehensive |detailed |complete )?(?:breakdown|overview|explanation|answer|guide)(?: of [^:\n.]{2,60})?)[!.:,–—\s]*)+/i;

const AS_AN_AI_REGEX = /^as an ai(?: language model| assistant)?[,:\s]+/i;

// Matches generic robotic sign-off sentences at the very end of a reply
const ROBOTIC_SIGNOFF_REGEX =
  /(?:^|\n{1,2}|\s+)(?:i hope this helps[!.]?|hope that helps[!.]?)(?:\s+(?:please\s+)?(?:let me know|feel free to ask)[^.\n!?]{0,100}[.!?])?\s*$/i;

const ROBOTIC_CLOSER_ONLY_REGEX =
  /(?:^|\n{1,2})(?:(?:please\s+)?(?:let me know if you (?:have any (?:other |further |more )?questions|need (?:any )?(?:more |further )?(?:help|assistance|clarification)|want (?:me to |this in )?(?:a table|bullet points|shorter|more detail|a deeper dive)[^.\n!?]{0,80})|feel free to (?:ask|reach out) if you need anything else|would you like (?:me to )?(?:convert|format|put|summarize|expand|turn) this into[^?\n]{0,90})[.!?]?)\s*$/i;

/**
 * Lightweight streaming chunk cleaner applied on every SSE delta piece.
 * Strips garbled replacement glyphs, control chars, and leaked model tokens without breaking partial words.
 */
export function sanitizeStreamDeltaChunk(piece: string): string {
  if (!piece) return '';
  return piece
    .replace(CONTROL_AND_JUNK_CHARS_REGEX, '')
    .replace(LEAKED_MODEL_TOKEN_REGEX, '');
}

function cleanProseSegment(
  segment: string,
  options: {
    stripLeadingPreamble?: boolean;
    isFirstSegment?: boolean;
    isLastSegment?: boolean;
    hasPriorContent?: boolean;
  } = {},
): string {
  let text = segment
    .replace(/\r\n/g, '\n')
    .replace(CONTROL_AND_JUNK_CHARS_REGEX, '')
    .replace(REASONING_BLOCK_REGEX, '')
    .replace(LEAKED_MODEL_TOKEN_REGEX, '')
    // Convert <br> / <br/> to clean line breaks before stripping other tags
    .replace(/<br\s*\/?>/gi, '\n')
    // Strip raw HTML/XML tags while leaving math comparisons (`x < 5`, `a > b`) intact
    .replace(RAW_HTML_TAG_REGEX, '')
    // Decode common HTML entities that occasionally leak from web-grounded answers
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    // Fix unspaced markdown headings at line start (`###Heading` -> `### Heading`)
    .replace(/^(#{1,6})([^\s#])/gm, '$1 $2')
    // Remove stray hashes sitting mid-sentence on the same line or alone on a line
    .replace(/^#{1,6}[ \t]*$/gm, '')
    .replace(/([^\s\n])[ \t]+#{2,6}[ \t]+([^\s\n])/g, '$1 — $2')
    .replace(/[ \t]+#{1,6}[ \t]*$/gm, '')
    // Clean orphaned/broken emphasis markers (`****`, `***` alone, empty backticks)
    .replace(/\*{4,}/g, '')
    .replace(/_{4,}/g, '')
    .replace(/`{2,}(?!`)/g, '')
    // Remove dangling unclosed `<think` style partial tags if any
    .replace(/<\/?(?:think|thought|scratchpad|system|assistant)\b[^\n>]*/gi, '')
    // Clean excessive spaces per line without destroying indentation
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n');

  if (options.stripLeadingPreamble && options.isFirstSegment) {
    const trimmedStart = text.trimStart();
    const afterAi = trimmedStart.replace(AS_AN_AI_REGEX, '');
    const afterPreamble = afterAi.replace(ROBOTIC_PREAMBLE_REGEX, '');
    // Only apply preamble stripping if meaningful content remains afterward
    if (afterPreamble.trim().length >= 24 && afterPreamble !== trimmedStart) {
      const firstChar = afterPreamble.trimStart();
      text = firstChar.charAt(0).toUpperCase() + firstChar.slice(1);
    }
  }

  if (options.stripLeadingPreamble && options.isLastSegment) {
    const withoutSignoff = text
      .replace(ROBOTIC_SIGNOFF_REGEX, '')
      .replace(ROBOTIC_CLOSER_ONLY_REGEX, '');
    if (options.hasPriorContent || withoutSignoff.trim().length >= 24) {
      text = withoutSignoff;
    }
  }

  return sanitizeUltronIdentity(text);
}

function parseMarkdownTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split(/(?<!\\)\|/).map((cell) => cell.replace(/\\\|/g, '|').trim());
}

function isTableSeparatorLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('-')) return false;
  return /^\|?(\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?$/.test(trimmed);
}

/**
 * Converts stray pipe-delimited Markdown tables in non-comparison prose into clean,
 * natural Markdown bullet points with zero data loss.
 */
export function convertMarkdownTablesToBullets(prose: string): string {
  if (!prose || !prose.includes('|')) return prose;
  const lines = prose.split('\n');
  const out: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const headerLine = lines[i];
    const sepLine = lines[i + 1];

    if (
      sepLine !== undefined &&
      headerLine.includes('|') &&
      isTableSeparatorLine(sepLine)
    ) {
      const headers = parseMarkdownTableRow(headerLine).map((h) =>
        h.replace(/[*_`]/g, '').trim(),
      );
      i += 2;
      const bullets: string[] = [];

      while (i < lines.length) {
        const rowLine = lines[i];
        if (!rowLine.trim() || !rowLine.includes('|') || isTableSeparatorLine(rowLine)) {
          break;
        }
        const cells = parseMarkdownTableRow(rowLine);
        const nonEmpty = cells.filter(Boolean);
        if (nonEmpty.length > 0) {
          if (cells.length === 1) {
            bullets.push(`- ${cells[0]}`);
          } else if (cells.length === 2) {
            const first = cells[0].replace(/^\*\*(.+)\*\*$/, '$1').trim();
            const second = cells[1].trim();
            bullets.push(first && second ? `- **${first}:** ${second}` : `- ${first || second}`);
          } else {
            const lead = (cells[0] || '').replace(/^\*\*(.+)\*\*$/, '$1').trim();
            const details: string[] = [];
            for (let c = 1; c < cells.length; c++) {
              const val = (cells[c] || '').trim();
              if (!val || val === '-' || val === '—') continue;
              const colName = headers[c];
              details.push(colName ? `${colName}: ${val}` : val);
            }
            if (lead && details.length > 0) {
              bullets.push(`- **${lead}** — ${details.join(' · ')}`);
            } else {
              bullets.push(`- ${nonEmpty.join(' — ')}`);
            }
          }
        }
        i++;
      }

      if (bullets.length > 0) {
        out.push(bullets.join('\n'));
      }
      continue;
    }

    out.push(headerLine);
    i++;
  }

  return out.join('\n');
}

/**
 * Deterministically cleans assistant Markdown responses while keeping fenced code
 * blocks (` ``` `) untouched when programming code is present.
 */
export function sanitizeResponseMarkdown(
  raw: string,
  options: {
    preserveCodeBlocks?: boolean;
    stripLeadingPreamble?: boolean;
    allowTables?: boolean;
  } = {},
): string {
  if (!raw) return '';
  const preserveCodeBlocks = options.preserveCodeBlocks !== false;
  const stripLeadingPreamble = Boolean(options.stripLeadingPreamble);
  const allowTables = options.allowTables !== false;

  // Strip full <think>...</think> blocks up front even if they contain fences
  const preCleaned = raw
    .replace(/\r\n/g, '\n')
    .replace(CONTROL_AND_JUNK_CHARS_REGEX, '')
    .replace(REASONING_BLOCK_REGEX, '');

  if (!preserveCodeBlocks) {
    const cleaned = cleanProseSegment(preCleaned, {
      stripLeadingPreamble,
      isFirstSegment: true,
      isLastSegment: true,
    });
    return (allowTables ? cleaned : convertMarkdownTablesToBullets(cleaned)).trim();
  }

  // Partition into alternating prose, fenced code blocks, and :::goal-card / :::clarify-card
  // structured mentor directives (supporting streaming unclosed blocks without mangling JSON)
  const parts: { type: 'prose' | 'code' | 'directive'; text: string }[] = [];
  const protectedBlockRegex =
    /(?:```[^\n]*\n[\s\S]*?(?:```|$)|(?:^|\n)[ \t]*:::(?:goal-card|clarify-card)[ \t]*\n[\s\S]*?(?:\n[ \t]*:::[ \t]*(?=\n|$)|$))/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = protectedBlockRegex.exec(preCleaned)) !== null) {
    if (match.index > lastIndex) {
      parts.push({ type: 'prose', text: preCleaned.slice(lastIndex, match.index) });
    }
    const block = match[0].replace(CONTROL_AND_JUNK_CHARS_REGEX, '');
    if (/^\s*```/.test(block)) {
      // Skip empty meaningless ``` ``` fences
      const inner = block.replace(/^```[^\n]*\n?/, '').replace(/```$/, '').trim();
      if (inner.length > 0) {
        parts.push({ type: 'code', text: block });
      }
    } else {
      parts.push({ type: 'directive', text: block });
    }
    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < preCleaned.length) {
    parts.push({ type: 'prose', text: preCleaned.slice(lastIndex) });
  }

  if (parts.length === 0) {
    return '';
  }

  const firstProseIdx = parts.findIndex((p) => p.type === 'prose' && p.text.trim().length > 0);
  let lastProseIdx = -1;
  for (let i = parts.length - 1; i >= 0; i--) {
    if (parts[i].type === 'prose' && parts[i].text.trim().length > 0) {
      lastProseIdx = i;
      break;
    }
  }

  const rebuilt = parts
    .map((part, idx) => {
      if (part.type === 'code') return part.text;
      if (part.type === 'directive') return `\n\n${part.text.trim()}\n\n`;
      const cleanedProse = cleanProseSegment(part.text, {
        stripLeadingPreamble,
        isFirstSegment: idx === firstProseIdx,
        isLastSegment: idx === lastProseIdx,
        hasPriorContent: idx > 0,
      });
      return allowTables ? cleanedProse : convertMarkdownTablesToBullets(cleanedProse);
    })
    .join('');

  return rebuilt.replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Cleans debate council bubble prose (rendered as natural conversational plain text,
 * never raw markdown headers, asterisks, backticks, HTML tags, or leaked control tokens).
 */
export function sanitizeDebateBubbleText(raw: string): string {
  if (!raw) return '';

  let text = raw
    .replace(/\r\n/g, '\n')
    .replace(CONTROL_AND_JUNK_CHARS_REGEX, '')
    .replace(REASONING_BLOCK_REGEX, '')
    .replace(LEAKED_MODEL_TOKEN_REGEX, '')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(RAW_HTML_TAG_REGEX, '')
    // Flatten fenced code blocks cleanly if a debate turn accidentally emits one
    .replace(/```[a-zA-Z0-9_-]*\n?([\s\S]*?)```/g, ' $1 ')
    // Unwrap markdown links [label](url) -> label
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    // Strip markdown headings, bullets, blockquotes, and emphasis symbols
    .replace(/^\s*#{1,6}\s*/gm, '')
    .replace(/^\s*[-*+•]\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/\*([^*\n]+)\*/g, '$1')
    .replace(/`([^`\n]+)`/g, '$1')
    // Remove leftover stray markdown/junk characters in plain prose
    .replace(/[#*`~|]/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    // Strip robotic lead-ins inside debate bubbles
    .replace(/^(?:as the (?:proposer|challenger|analyst|logic checker|critical skeptic|fact verifier)[,:\s-]+)/i, '')
    .replace(/\s*\n+\s*/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();

  // Remove wrapping outer quotes if the model quoted its own bubble
  if (
    text.length > 2 &&
    ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith('“') && text.endsWith('”')))
  ) {
    text = text.slice(1, -1).trim();
  }

  return sanitizeUltronIdentity(text);
}

// Precompile Unicode property emoji regex with safe fallback for older runtimes
let unicodeEmojiPropertyRegex: RegExp | null = null;
try {
  unicodeEmojiPropertyRegex = new RegExp('\\p{Extended_Pictographic}|\\p{Emoji_Presentation}', 'gu');
} catch {
  unicodeEmojiPropertyRegex = null;
}

/**
 * Strips markdown syntax, raw tags, emojis, URLs, table pipes, and special symbols
 * so both browser TTS and Gemini Neural TTS sound completely smooth and natural.
 */
export function sanitizeSpeechText(raw: string): string {
  if (!raw) return '';

  // Convert :::goal-card to natural spoken prose and omit interactive :::clarify-card JSON
  const withoutMentorDirectives = sanitizeUltronIdentity(
    stripMentorBlocksForPlainText(raw, { forSpeech: true }),
  );

  let cleaned = withoutMentorDirectives
    .replace(/\r\n/g, '\n')
    .replace(CONTROL_AND_JUNK_CHARS_REGEX, '')
    .replace(REASONING_BLOCK_REGEX, '')
    .replace(LEAKED_MODEL_TOKEN_REGEX, '')
    // Replace fenced code blocks and display math with natural spoken cues
    .replace(/```[\s\S]*?```/g, '. I have placed the code snippet on your screen. ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\$\$[\s\S]*?\$\$/g, ' the mathematical formula shown on screen ')
    .replace(/\$([^$]+)\$/g, '$1')
    // Strip markdown images and unwrap links to readable anchor labels
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    // Strip raw HTML/XML tags and entities
    .replace(/<br\s*\/?>/gi, '. ')
    .replace(RAW_HTML_TAG_REGEX, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, ' and ')
    .replace(/&quot;/gi, ' ')
    .replace(/&#39;|&apos;/gi, "'")
    // Strip raw URLs and bare www links
    .replace(/https?:\/\/[^\s)]+/gi, ' ')
    .replace(/\bwww\.[^\s)]+/gi, ' ')
    // Strip markdown table alignment dividers (|---|---|) and horizontal rules
    .replace(/^\s*\|?(?:\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?\s*$/gm, ' ')
    .replace(/^\s*[-*_]{3,}\s*$/gm, '. ')
    // Strip keycap emoji sequences (e.g., 1️⃣, 2️⃣, #️⃣) before general emoji stripping so stray digits aren't spoken
    .replace(/[0-9#*]\uFE0F?\u20E3/gu, ' ')
    // Strip explicit Unicode emoji, pictograph, skin-tone modifiers, tag subtags, variation selectors, ZWJ, and flags
    .replace(
      /[\u{1F300}-\u{1FAFF}\u{1F1E6}-\u{1F1FF}\u{1F000}-\u{1F02F}\u{1F3FB}-\u{1F3FF}\u{E0020}-\u{E007F}\u{2600}-\u{27BF}\u{2300}-\u{23FF}\u{2B00}-\u{2BFF}\u{FE00}-\u{FE0F}\u{200D}\u{20E3}\u{00A9}\u{00AE}\u{2122}\u{2139}\u{2190}-\u{21FF}]/gu,
      ' ',
    );

  if (unicodeEmojiPropertyRegex) {
    cleaned = cleaned.replace(unicodeEmojiPropertyRegex, ' ');
  }

  cleaned = cleaned
    // Strip common ASCII emoticons
    .replace(/(?:^|\s)(?:[:;=8][-o*']?[)D([\]{}pP/\\|@3]|<3|\^_\^|T_T|;-;)(?=\s|$)/g, ' ')
    // Strip markdown headers, blockquotes, bullets, and formatting symbols
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*[-*+•▪◦▸▹►]\s+/gm, '')
    .replace(/^\s*\d+\.\s+/gm, '')
    .replace(/[-]{2,}/g, ', ')
    .replace(/\s*—\s*/g, ', ')
    .replace(/\s*–\s*/g, ', ')
    // Strip remaining raw formatting/code/non-speech symbols so TTS never spells them out
    .replace(/[*#`~|_<>^{}\[\]\\]/g, ' ')
    .replace(/[•▪◦▸▹►★☆✦✧❖◈⬡▲▼◆◇●○■□✓✔✕✖✗✘➜➤➔→←↑↓↔]/g, ' ')
    // Expand common written shorthands into natural spoken words
    .replace(/\be\.g\.,?/gi, 'for example,')
    .replace(/\bi\.e\.,?/gi, 'that is,')
    .replace(/\bvs\.?\b/gi, 'versus')
    .replace(/\betc\./gi, 'and so on.')
    .replace(/\bapprox\./gi, 'approximately')
    .replace(/\bw\/\s*/gi, 'with ')
    // Convert paragraph & line breaks into natural breath pauses
    .replace(/\r?\n{2,}/g, '. ')
    .replace(/\r?\n+/g, '. ')
    // Clean up repeated punctuation and stray spaces before punctuation
    .replace(/\s+([.,!?;:])/g, '$1')
    .replace(/([.,!?;:])\1+/g, '$1')
    .replace(/\.\s*\./g, '.')
    .replace(/,\s*\./g, '.')
    .replace(/^\s*[.,;:]+\s*/, '')
    .replace(/\s+/g, ' ')
    .trim();

  return cleaned;
}
