export interface ReadingTimeEstimate {
  wordCount: number;
  minutes: number;
  label: string;
  tooltip: string;
}

const DEFAULT_WPM = 220;

/**
 * Strips common Markdown/code syntax so reading-time estimates reflect
 * human-readable words rather than formatting characters.
 */
function extractReadableWords(raw: string): string[] {
  if (!raw || !raw.trim()) return [];

  const cleaned = raw
    // Remove fenced code delimiters while keeping code tokens inside
    .replace(/```[a-zA-Z0-9_-]*\n?/g, ' ')
    // Replace markdown images with alt text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    // Replace markdown links with visible anchor text
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    // Strip raw URLs
    .replace(/https?:\/\/\S+/g, ' ')
    // Remove inline markdown punctuation tokens
    .replace(/[`*_~>#|]/g, ' ')
    // Collapse whitespace
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) return [];
  return cleaned.split(' ').filter((token) => /[a-zA-Z0-9\u00C0-\u024F\u0900-\u097F]/.test(token));
}

export function estimateReadingTime(
  content: string,
  wordsPerMinute = DEFAULT_WPM,
): ReadingTimeEstimate | null {
  const words = extractReadableWords(content);
  const wordCount = words.length;
  if (wordCount === 0) return null;

  const exactMinutes = wordCount / wordsPerMinute;
  if (exactMinutes < 0.5) {
    return {
      wordCount,
      minutes: 1,
      label: '< 1 min read',
      tooltip: `${wordCount} ${wordCount === 1 ? 'word' : 'words'} · under 1 min read`,
    };
  }

  const minutes = Math.max(1, Math.round(exactMinutes));
  return {
    wordCount,
    minutes,
    label: `${minutes} min read`,
    tooltip: `${wordCount.toLocaleString()} words · ~${minutes} min read`,
  };
}

export const LONG_RESPONSE_CHAR_THRESHOLD = 600;
export const LONG_RESPONSE_WORD_THRESHOLD = 110;

/**
 * Determines whether a response qualifies as a long response warranting
 * generation-length and reading-progress visualization.
 */
export function isLongResponseContent(
  charCount: number,
  wordCount?: number,
): boolean {
  if (typeof wordCount === 'number' && wordCount >= LONG_RESPONSE_WORD_THRESHOLD) {
    return true;
  }
  return charCount >= LONG_RESPONSE_CHAR_THRESHOLD;
}

/**
 * Maps current streamed character count onto a smooth asymptotic 0..1 progress curve
 * so the progress bar advances organically as the AI generates longer responses.
 */
export function computeGenerationLengthProgress(
  charCount: number,
  isStreaming: boolean,
): number {
  const safeChars = Math.max(0, charCount);
  if (!isStreaming) {
    return safeChars > 0 ? 1 : 0;
  }
  if (safeChars === 0) {
    return 0.06;
  }
  // Smooth asymptotic curve: reaches ~40% at 500 chars, ~70% at 1,400 chars, ~92% at 3,200+ chars
  const normalized = 1 - Math.exp(-safeChars / 1250);
  return Math.min(0.96, Math.max(0.08, 0.08 + normalized * 0.88));
}

