/**
 * Structured Human Mentor Response Blocks:
 *  - `:::goal-card`   — Visual Goal / Core Takeaway highlight card
 *  - `:::clarify-card` — Interactive tappable multi-question radio clarification card
 *
 * Handles zero-flicker streaming concealment (never leaks raw `:::` tags or partial JSON),
 * resilient JSON extraction, plain-text/TTS conversion, and goal-oriented intent detection.
 */

export interface GoalCardData {
  eyebrow: string;
  headline: string;
  summary: string;
}

export interface ClarifyQuestion {
  id: string;
  question: string;
  options: string[];
  defaultIndex: number;
}

export interface ClarifyCardData {
  title: string;
  subtitle?: string;
  ctaLabel: string;
  questions: ClarifyQuestion[];
}

export type ParsedMentorSegment =
  | { type: 'markdown'; content: string; key: string }
  | { type: 'goal-card'; data: GoalCardData; key: string }
  | { type: 'clarify-card'; data: ClarifyCardData; key: string };

export interface ParsedMentorResult {
  segments: ParsedMentorSegment[];
  pendingBlock: 'goal-card' | 'clarify-card' | null;
  hasGoalCard: boolean;
  hasClarifyCard: boolean;
}

export type MentorIntentKind = 'mentor-goal' | 'clarification-followup' | 'direct';

/**
 * Cleans and parses slightly imperfect LLM JSON (optional code fences, smart quotes,
 * trailing commas) without throwing.
 */
function safeParseJsonObject(rawInner: string): Record<string, unknown> | null {
  if (!rawInner) return null;

  // Unwrap accidental ```json ... ``` wrapper inside a ::: block
  let candidate = rawInner
    .trim()
    .replace(/^```(?:json|JSON)?\s*\n?/, '')
    .replace(/\n?```\s*$/, '')
    .trim();

  const firstBrace = candidate.indexOf('{');
  const lastBrace = candidate.lastIndexOf('}');
  if (firstBrace === -1 || lastBrace <= firstBrace) {
    return null;
  }
  candidate = candidate.slice(firstBrace, lastBrace + 1);

  const attempt = (str: string): Record<string, unknown> | null => {
    try {
      const parsed = JSON.parse(str);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  };

  const direct = attempt(candidate);
  if (direct) return direct;

  // Repair trailing commas before } or ] and curly quotes
  const repaired = candidate
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/,\s*([}\]])/g, '$1');
  return attempt(repaired);
}

function cleanCardText(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return '';
  const normalized = value
    .replace(/<[^>]+>/g, '')
    .replace(/[`*#]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const codePoints = Array.from(normalized);
  return codePoints.length > maxLen ? codePoints.slice(0, maxLen).join('').trim() : normalized;
}

function validateGoalCard(obj: Record<string, unknown> | null): GoalCardData | null {
  if (!obj) return null;
  const eyebrow =
    cleanCardText(obj.eyebrow ?? obj.label ?? obj.tag ?? 'YOUR GOAL', 48) || 'YOUR GOAL';
  const headline = cleanCardText(obj.headline ?? obj.title ?? obj.metric ?? obj.goal, 140);
  const summary = cleanCardText(obj.summary ?? obj.description ?? obj.subtitle ?? obj.takeaway, 320);

  if (!headline && !summary) return null;
  return {
    eyebrow,
    headline: headline || summary.slice(0, 90),
    summary: summary || headline,
  };
}

function validateClarifyCard(obj: Record<string, unknown> | null): ClarifyCardData | null {
  if (!obj) return null;
  const rawQuestions = Array.isArray(obj.questions) ? obj.questions : [];
  const questions: ClarifyQuestion[] = [];

  for (let i = 0; i < rawQuestions.length && questions.length < 3; i++) {
    const item = rawQuestions[i];
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const qText = cleanCardText(rec.question ?? rec.label ?? rec.prompt, 140);
    const rawOpts = Array.isArray(rec.options) ? rec.options : [];
    const options: string[] = [];
    const seen = new Set<string>();
    for (const opt of rawOpts) {
      const label =
        typeof opt === 'string'
          ? cleanCardText(opt, 68)
          : opt && typeof opt === 'object'
            ? cleanCardText((opt as Record<string, unknown>).label ?? (opt as Record<string, unknown>).text, 68)
            : '';
      if (label && !seen.has(label.toLowerCase())) {
        seen.add(label.toLowerCase());
        options.push(label);
      }
      if (options.length >= 4) break;
    }

    if (!qText || options.length < 2) continue;

    const rawDefault =
      typeof rec.defaultIndex === 'number' && Number.isFinite(rec.defaultIndex)
        ? Math.round(rec.defaultIndex)
        : 0;
    const defaultIndex = Math.max(0, Math.min(options.length - 1, rawDefault));
    const id = cleanCardText(rec.id, 32) || `q${questions.length + 1}`;

    questions.push({ id, question: qText, options, defaultIndex });
  }

  if (questions.length === 0) return null;

  const title =
    cleanCardText(obj.title ?? obj.heading ?? 'Tailor your next steps', 84) ||
    'Tailor your next steps';
  const subtitle = cleanCardText(obj.subtitle ?? obj.description, 150) || undefined;
  const ctaLabel =
    cleanCardText(obj.ctaLabel ?? obj.cta ?? obj.buttonLabel ?? 'Build my tailored plan', 56) ||
    'Build my tailored plan';

  return {
    title,
    subtitle,
    ctaLabel,
    questions,
  };
}

/**
 * Matches complete structured mentor blocks in either `:::goal-card ... :::`
 * or fallback fenced ```` ```goal-card ... ``` ```` syntax.
 */
const COMPLETE_BLOCK_REGEX =
  /(?:^|\n)[ \t]*(?::::(goal-card|clarify-card)[ \t]*\n([\s\S]*?)\n[ \t]*:::[ \t]*(?=\n|$)|```(goal-card|clarify-card)[ \t]*\n([\s\S]*?)\n[ \t]*```[ \t]*(?=\n|$))/g;

/**
 * Matches an unclosed block at the tail of text (mid-stream or truncated output).
 */
const UNCLOSED_BLOCK_REGEX =
  /(?:^|\n)[ \t]*(?::::|```)(goal-card|clarify-card)(?:[ \t]*\n[\s\S]*)?$/;

/**
 * Matches a partial opening delimiter right at the end of a streaming chunk
 * (e.g., `\n:`, `\n::`, `\n:::`, `\n:::g`, `\n:::goal-`, `\n:::clarif`) so raw
 * colons never flash for a single frame while streaming.
 */
const PARTIAL_OPENING_TAIL_REGEX =
  /(?:^|\n)[ \t]*:(?::(?::(?:g(?:o(?:a(?:l(?:-?(?:c(?:a(?:r(?:d)?)?)?)?)?)?)?)?|c(?:l(?:a(?:r(?:i(?:f(?:y(?:-?(?:c(?:a(?:r(?:d)?)?)?)?)?)?)?)?)?)?)?)?)?)?[ \t]*$/;

/**
 * Parses a Markdown response into ordered segments of standard prose/markdown
 * and structured mentor cards (`goal-card` and `clarify-card`).
 *
 * When `isStreaming` is true, any in-flight unclosed card block is hidden from
 * prose and reported via `pendingBlock` so zero raw tags or partial JSON ever appear.
 */
export function parseMentorBlocks(
  raw: string,
  options: { isStreaming?: boolean } = {},
): ParsedMentorResult {
  if (!raw) {
    return {
      segments: [],
      pendingBlock: null,
      hasGoalCard: false,
      hasClarifyCard: false,
    };
  }

  const isStreaming = Boolean(options.isStreaming);
  const normalized = raw.replace(/\r\n/g, '\n');

  const segments: ParsedMentorSegment[] = [];
  let pendingBlock: 'goal-card' | 'clarify-card' | null = null;
  let hasGoalCard = false;
  let hasClarifyCard = false;

  const pushMarkdown = (chunk: string) => {
    const trimmed = chunk.replace(/^\n+/, '').replace(/\n+$/, '');
    if (!trimmed) return;
    const prev = segments[segments.length - 1];
    if (prev && prev.type === 'markdown') {
      prev.content = `${prev.content}\n\n${trimmed}`;
    } else {
      segments.push({
        type: 'markdown',
        content: trimmed,
        key: `md-${segments.length}`,
      });
    }
  };

  COMPLETE_BLOCK_REGEX.lastIndex = 0;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = COMPLETE_BLOCK_REGEX.exec(normalized)) !== null) {
    if (match.index > lastIndex) {
      pushMarkdown(normalized.slice(lastIndex, match.index));
    }

    const kind = (match[1] || match[3]) as 'goal-card' | 'clarify-card';
    const inner = match[2] ?? match[4] ?? '';
    const parsedObj = safeParseJsonObject(inner);

    if (kind === 'goal-card') {
      const card = validateGoalCard(parsedObj);
      if (card) {
        hasGoalCard = true;
        segments.push({
          type: 'goal-card',
          data: card,
          key: `goal-${segments.length}`,
        });
      }
    } else if (kind === 'clarify-card') {
      const card = validateClarifyCard(parsedObj);
      if (card) {
        hasClarifyCard = true;
        segments.push({
          type: 'clarify-card',
          data: card,
          key: `clarify-${segments.length}`,
        });
      }
    }

    lastIndex = match.index + match[0].length;
  }

  let tail = normalized.slice(lastIndex);

  // Check for an unclosed `:::goal-card` / `:::clarify-card` block at the tail
  const unclosedMatch = UNCLOSED_BLOCK_REGEX.exec(tail);
  if (unclosedMatch) {
    const kind = unclosedMatch[1] as 'goal-card' | 'clarify-card';
    const beforeUnclosed = tail.slice(0, unclosedMatch.index);
    pushMarkdown(beforeUnclosed);
    if (isStreaming) {
      pendingBlock = kind;
    } else {
      // Completed message with an unclosed block: attempt graceful recovery, else drop cleanly
      const innerStart = tail.indexOf('\n', unclosedMatch.index);
      if (innerStart !== -1) {
        const inner = tail.slice(innerStart + 1);
        const parsedObj = safeParseJsonObject(inner);
        if (kind === 'goal-card') {
          const card = validateGoalCard(parsedObj);
          if (card) {
            hasGoalCard = true;
            segments.push({ type: 'goal-card', data: card, key: `goal-${segments.length}` });
          }
        } else if (kind === 'clarify-card') {
          const card = validateClarifyCard(parsedObj);
          if (card) {
            hasClarifyCard = true;
            segments.push({ type: 'clarify-card', data: card, key: `clarify-${segments.length}` });
          }
        }
      }
    }
    tail = '';
  } else if (isStreaming) {
    // Conceal partial trailing `:` / `::` / `:::goal` lines so delimiters never flash mid-stream
    const partialMatch = PARTIAL_OPENING_TAIL_REGEX.exec(tail);
    if (partialMatch) {
      tail = tail.slice(0, partialMatch.index);
    }
  }

  // Strip any stray lone `:::` lines that could remain from malformed output
  if (tail) {
    const cleanedTail = tail.replace(/^[ \t]*:::[ \t]*$/gm, '');
    pushMarkdown(cleanedTail);
  }

  return {
    segments,
    pendingBlock,
    hasGoalCard,
    hasClarifyCard,
  };
}

/**
 * Converts a response containing `:::goal-card` / `:::clarify-card` blocks into clean
 * human-readable text suitable for clipboard copy, PDF export, or TTS speech synthesis.
 * Never leaks raw `:::` tags or JSON payloads.
 */
export function stripMentorBlocksForPlainText(
  raw: string,
  options: { forSpeech?: boolean } = {},
): string {
  if (!raw) return '';
  const { segments } = parseMentorBlocks(raw, { isStreaming: false });
  if (segments.length === 0) {
    return raw
      .replace(COMPLETE_BLOCK_REGEX, '')
      .replace(UNCLOSED_BLOCK_REGEX, '')
      .replace(/^[ \t]*:::[ \t]*$/gm, '')
      .trim();
  }

  const out: string[] = [];
  for (const seg of segments) {
    if (seg.type === 'markdown') {
      out.push(seg.content);
    } else if (seg.type === 'goal-card') {
      if (options.forSpeech) {
        out.push(`${seg.data.eyebrow}: ${seg.data.headline}. ${seg.data.summary}`);
      } else {
        out.push(`${seg.data.eyebrow} — ${seg.data.headline}\n${seg.data.summary}`);
      }
    }
    // `clarify-card` is an interactive on-screen widget; intentionally omitted from plain text & TTS
  }

  return out.join('\n\n').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Formats the user's chosen options from an Interactive Clarification Card into a
 * crisp, natural follow-up prompt that triggers a hyper-specific tailored response.
 */
export function formatClarificationFollowUp(
  card: ClarifyCardData,
  selections: Record<string, string>,
): string {
  const lines = card.questions.map((q) => {
    const chosen = selections[q.id] || q.options[q.defaultIndex] || q.options[0];
    const cleanQ = q.question.replace(/[?:]+$/, '').trim();
    return `- ${cleanQ}: ${chosen}`;
  });

  const actionVerb = card.ctaLabel.trim().replace(/[.!?]+$/, '');
  return `${actionVerb} based on my details:\n${lines.join('\n')}`;
}

/**
 * Detects whether the user's prompt should receive:
 *  - `'clarification-followup'`: User just submitted tailored choices from a Clarify Card
 *    (deliver a hyper-specific customized plan with NO second clarification card).
 *  - `'mentor-goal'`: Broad, goal-oriented, planning, learning, career, startup, fitness,
 *    exam-prep, architecture, or life/problem-solving prompt where the 4-part Human Mentor
 *    flow (warm opening + Goal Card + actionable guidance + Clarify Card) shines.
 *  - `'direct'`: Simple factual query, quick definition, translation, math, short snippet,
 *    or casual chat — answer directly and concisely with zero cards.
 */
export function detectMentorGoalIntent(
  prompt: string,
  history: Array<{ sender?: string; content?: string }> = [],
): MentorIntentKind {
  const trimmed = (prompt || '').trim();
  if (!trimmed) return 'direct';
  const lower = trimmed.toLowerCase();

  // 1. Detect follow-up triggered by submitting the Interactive Clarification Card
  if (
    /\bbased on my details\s*:/i.test(trimmed) ||
    /\bhere are my (?:details|specifics|preferences)\s*:/i.test(trimmed) ||
    (/\n\s*-\s+[^:\n]{2,80}:\s+\S/.test(trimmed) &&
      history.some(
        (h) => h.sender === 'assistant' && typeof h.content === 'string' && h.content.includes('clarify-card'),
      ))
  ) {
    return 'clarification-followup';
  }

  // 2. Immediately bypass cards for simple factual, quick-lookup, greeting, or micro-utility queries
  const wordCount = trimmed.split(/\s+/).filter(Boolean).length;
  if (wordCount <= 3) {
    return 'direct';
  }

  const directFactualPatterns = [
    /^(?:hi|hello|hey|yo|good\s+(?:morning|afternoon|evening)|thanks|thank\s+you|ok|okay)\b/i,
    /^(?:what|who|when|where)\s+(?:is|was|are|were|does|did)\s+(?:the\s+)?(?:capital|population|currency|president|ceo|founder|meaning|definition|formula|boiling\s+point|speed|distance|height|weight|date|year|inventor|author|http\s+\d{3}|status\s+code)/i,
    /^(?:define|translate|convert|calculate|solve|simplify|spell|summarize\s+this|fix\s+this\s+(?:bug|error|code|typo)|debug\s+this)\b/i,
    /^(?:what\s+does|what\s+is)\s+(?:http|dns|tcp|udp|json|html|css|sql|api|sdk|jwt|cors|ssl|tls|cpu|gpu|ram|rom|ai|llm|rag)\b/i,
    /\b(?:in\s+french|in\s+spanish|in\s+german|in\s+hindi|in\s+japanese|to\s+celsius|to\s+fahrenheit|to\s+km|to\s+miles|to\s+usd|to\s+inr)\b/i,
  ];
  if (directFactualPatterns.some((re) => re.test(lower)) && wordCount <= 16) {
    return 'direct';
  }

  // Pure short coding micro-tasks ("how do I reverse an array in js", "write a regex for email")
  if (
    wordCount <= 12 &&
    /\b(?:regex|snippet|one-?liner|syntax|reverse\s+(?:an?\s+)?(?:array|string)|sort\s+(?:an?\s+)?(?:array|list)|center\s+a\s+div|parse\s+json)\b/i.test(
      lower,
    )
  ) {
    return 'direct';
  }

  // 3. Detect broad, goal-oriented, planning, learning, problem-solving, or creation prompts
  const goalSignals = [
    // Personal ambition / goal statements
    /\b(?:i\s+want\s+to|i'd\s+like\s+to|i\s+am\s+trying\s+to|i'm\s+trying\s+to|i\s+need\s+to|my\s+goal\s+is|help\s+me\s+(?:build|create|launch|start|grow|scale|plan|design|learn|master|prepare|get|reach|achieve|transition|improve|fix|organize|manage))\b/i,
    // Roadmaps, strategies, business, career, wealth, study, fitness, finance
    /\b(?:roadmap|strategy|masterplan|action\s+plan|study\s+plan|workout\s+plan|meal\s+plan|business\s+plan|growth\s+plan|launch\s+plan|career\s+(?:switch|change|transition|path)|prep(?:are|aration)?\s+for)\b/i,
    /\b(?:mrr|arr|saas|startup|side\s+hustle|freelanc(?:e|ing)|agency|monetiz(?:e|ation)|youtube\s+channel|newsletter|portfolio|crore|lakh|financial(?:ly)?\s+independen|passive\s+income|bank\s+account|first\s+(?:client|job|customer|1000|10k|\$|₹))\b/i,
    /\b(?:lose\s+weight|build\s+muscle|get\s+(?:fit|in\s+shape|promoted|hired)|crack\s+(?:the\s+)?(?:interview|faang|jee|neet|upsc|sat|gre|gmat|cat|ielts)|pass\s+the\s+exam|(?:learn|master)\s+(?:coding|programming|python|javascript|typescript|ai|machine\s+learning|system\s+design|design|guitar|spanish|physics|calculus|organic\s+chemistry))\b/i,
    // Broad system/product building or problem solving
    /\b(?:how\s+(?:do|can|should|to)\s+(?:i\s+)?(?:start|build|grow|scale|learn|master|become|transition|launch|make|earn|save|invest|prepare|improve|overcome|architect|design)\s+(?:a|an|my|the)?\s*[a-z])/i,
    /\b(?:i'm\s+struggling|i\s+keep\s+procrastinating|feeling\s+(?:stuck|overwhelmed|burned\s+out)|don't\s+know\s+where\s+to\s+start|from\s+scratch)\b/i,
  ];

  const hasGoalSignal = goalSignals.some((re) => re.test(lower));
  if (!hasGoalSignal) {
    return 'direct';
  }

  // Avoid repeating clarification cards on consecutive turns if the immediately previous
  // assistant reply already presented an interactive clarification card
  const lastAssistant = [...history].reverse().find((h) => h.sender === 'assistant');
  if (
    lastAssistant &&
    typeof lastAssistant.content === 'string' &&
    lastAssistant.content.includes('clarify-card') &&
    wordCount <= 14
  ) {
    return 'clarification-followup';
  }

  return 'mentor-goal';
}
