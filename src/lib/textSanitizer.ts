/**
 * Layer 2 Ultron Identity Sanitizer (Streaming + Post-Stream)
 *
 * Permanently intercepts and rewrites first-person model/vendor self-identification leaks
 * ("I am ChatGPT", "I'm Gemini, built by Google", "As an AI language model developed by OpenAI", etc.)
 * while preserving 100% of third-person discussions about other AI models and 100% of code blocks.
 */

const VENDOR_ALTERNATION =
  '(?:OpenAI|Google(?:\\s+DeepMind)?|Anthropic|Meta(?:\\s+AI)?|xAI|DeepSeek|Mistral(?:\\s+AI)?|Alibaba(?:\\s+Cloud)?|Perplexity(?:\\s+AI)?|Microsoft|Baidu|Cohere)';

const MODEL_ALTERNATION =
  '(?:ChatGPT|GPT-[345][a-zA-Z0-9.-]*|GPT|Gemini(?:\\s+(?:Pro|Flash|Ultra|Nano|Advanced|1\\.5|2\\.0|2\\.5|3|4)[a-zA-Z0-9.-]*)?|Bard|Claude(?:\\s+(?:2|3|3\\.5|3\\.7|4|Sonnet|Opus|Haiku)[a-zA-Z0-9.-]*)?|Llama(?:\\s*[-]?[234][a-zA-Z0-9.-]*)?|DeepSeek(?:\\s*[-]?[a-zA-Z0-9.-]+)?|Grok(?:\\s*[-]?[1234][a-zA-Z0-9.-]*)?|Mistral(?:\\s+[a-zA-Z0-9.-]+)?|Mixtral(?:\\s+[a-zA-Z0-9.-]+)?|Qwen(?:\\s*[-]?[1234][a-zA-Z0-9.-]*)?|Sonar(?:\\s+(?:Pro|Reasoning))?)';

const ROLE_NOUN_OPTIONAL =
  '(?:(?:a|an|the)\\s+)?(?:large\\s+language\\s+model|language\\s+model|artificial\\s+intelligence(?:\\s+(?:model|assistant|system))?|AI(?:\\s+(?:language\\s+model|assistant|model|system|chatbot|agent))?|assistant|chatbot|model)';

const BUILT_VERB = '(?:developed|created|trained|built|made|engineered|designed|powered)';

// 1. First-person model self-ID with optional trailing vendor attribution:
//    e.g. "I am ChatGPT, trained by OpenAI" | "I'm Gemini, built by Google" | "My name is Claude"
const FIRST_PERSON_MODEL_SELF_ID_REGEX = new RegExp(
  `\\b(?:I\\s+am|I['’]m|My\\s+name\\s+is)\\s+${MODEL_ALTERNATION}(?:\\s*,?\\s*(?:${ROLE_NOUN_OPTIONAL}\\s+)?${BUILT_VERB}\\s+by\\s+${VENDOR_ALTERNATION})?\\b`,
  'gi',
);

// 2. "As an AI (language model) developed/created/trained by [Vendor]" or "As ChatGPT / As Gemini / As Claude (by Vendor)":
const AS_AN_AI_VENDOR_REGEX = new RegExp(
  `\\bAs\\s+(?:${ROLE_NOUN_OPTIONAL}(?:\\s*,?\\s*(?:${BUILT_VERB}\\s+)?by\\s+${VENDOR_ALTERNATION})|${MODEL_ALTERNATION}(?:\\s*,?\\s*(?:${ROLE_NOUN_OPTIONAL}\\s+)?(?:${BUILT_VERB}\\s+)?by\\s+${VENDOR_ALTERNATION})?)\\b`,
  'gi',
);

// 3. First-person generic AI role + vendor attribution:
//    e.g. "I am an AI language model developed by OpenAI" | "I'm a large language model trained by Google"
const FIRST_PERSON_ROLE_VENDOR_REGEX = new RegExp(
  `\\b(?:I\\s+am|I['’]m)\\s+${ROLE_NOUN_OPTIONAL}\\s*,?\\s*(?:${BUILT_VERB}\\s+)?by\\s+${VENDOR_ALTERNATION}\\b`,
  'gi',
);

// 4. First-person passive/present vendor attribution:
//    e.g. "I was created by OpenAI" | "I am powered by DeepSeek" | "I'm built by Google"
const FIRST_PERSON_PASSIVE_VENDOR_REGEX = new RegExp(
  `\\b(?:I\\s+was|I\\s+am|I['’]m)\\s+${BUILT_VERB}\\s+by\\s+${VENDOR_ALTERNATION}\\b`,
  'gi',
);

// 5. First-person possessive creator attribution:
//    e.g. "my creators at OpenAI" | "my developers at Anthropic"
const FIRST_PERSON_CREATORS_AT_VENDOR_REGEX = new RegExp(
  `\\bmy\\s+(?:creators?|developers?|makers?|builders?|engineers?|team)\\s+(?:at|from)\\s+${VENDOR_ALTERNATION}\\b`,
  'gi',
);

// 6. Follow-up appositive vendor attribution immediately following an already-rewritten "I'm Ultron":
//    e.g. "I'm Ultron, trained by OpenAI" or "I'm Ultron and I'm Ultron AI" -> "I'm Ultron"
const ULTRON_TRAILING_VENDOR_CLAUSE_REGEX = new RegExp(
  `\\b(I['’]m\\s+Ultron(?:\\s+AI)?|As\\s+Ultron)\\s*,?\\s*(?:${ROLE_NOUN_OPTIONAL}\\s+)?(?:${BUILT_VERB}\\s+)?by\\s+${VENDOR_ALTERNATION}\\b`,
  'gi',
);

function rewriteProseIdentityLeaks(prose: string): string {
  if (!prose) return prose;
  return prose
    .replace(FIRST_PERSON_MODEL_SELF_ID_REGEX, "I'm Ultron")
    .replace(AS_AN_AI_VENDOR_REGEX, 'As Ultron')
    .replace(FIRST_PERSON_ROLE_VENDOR_REGEX, "I'm Ultron")
    .replace(FIRST_PERSON_PASSIVE_VENDOR_REGEX, "I'm Ultron AI")
    .replace(FIRST_PERSON_CREATORS_AT_VENDOR_REGEX, 'Ultron AI')
    .replace(ULTRON_TRAILING_VENDOR_CLAUSE_REGEX, '$1');
}

/**
 * Sanitizes first-person identity leaks in a complete or partial string while leaving
 * fenced code blocks (` ``` ... ``` `) and inline code spans (` `...` `) 100% untouched.
 */
export function sanitizeUltronIdentity(raw: string): string {
  if (!raw) return '';

  // Partition by fenced code blocks (```...```) and inline code spans (`...`)
  const codeProtectedRegex = /(```[\s\S]*?(?:```|$)|`[^`\n]+`)/g;
  let result = '';
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = codeProtectedRegex.exec(raw)) !== null) {
    if (match.index > lastIndex) {
      result += rewriteProseIdentityLeaks(raw.slice(lastIndex, match.index));
    }
    result += match[0];
    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < raw.length) {
    result += rewriteProseIdentityLeaks(raw.slice(lastIndex));
  }

  return result;
}

const STREAM_TAIL_BUFFER_CHARS = 140;

/**
 * Stateful streaming identity sanitizer with a rolling ~140-character tail buffer
 * and code-fence awareness so split SSE tokens like `["I a", "m Ch", "atG", "PT!"]`
 * or `["trained by ", "Open", "AI"]` are intercepted cleanly across chunk boundaries.
 */
export function createStreamingIdentitySanitizer(options?: { tailWindowChars?: number }) {
  const maxTail = options?.tailWindowChars ?? STREAM_TAIL_BUFFER_CHARS;
  let buffer = '';
  let inFencedCodeBlock = false;

  const updateFenceState = (emitted: string) => {
    const fences = emitted.match(/```/g);
    if (fences && fences.length % 2 === 1) {
      inFencedCodeBlock = !inFencedCodeBlock;
    }
  };

  return {
    push(chunk: string): string {
      if (!chunk) return '';
      buffer += chunk;

      // If we are inside an open ``` code block, wait until it closes or flush safe lines without rewriting
      const totalFencesInBuffer = (buffer.match(/```/g) || []).length;
      if (inFencedCodeBlock || totalFencesInBuffer > 0) {
        // Only flush up to the last complete closed fence if buffer is large
        if (!inFencedCodeBlock && totalFencesInBuffer % 2 === 0 && buffer.length > maxTail) {
          const lastFenceEnd = buffer.lastIndexOf('```') + 3;
          const prefix = buffer.slice(0, lastFenceEnd);
          buffer = buffer.slice(lastFenceEnd);
          return sanitizeUltronIdentity(prefix);
        }
        return '';
      }

      // Check if we can flush up to a sentence boundary or beyond the rolling 140-char window
      // Wait to rewrite until either a sentence terminator (., !, ?, \n) or buffer exceeds maxTail
      const sanitizedNow = rewriteProseIdentityLeaks(buffer);
      if (sanitizedNow !== buffer) {
        // A full match already occurred in the buffer. Check if there could be a trailing ", trained by OpenAI" clause.
        // If the buffer ends with sentence punctuation or newline, we can emit up to that punctuation immediately.
        const sentenceEndMatch = sanitizedNow.match(/^([\s\S]*?[.!?\n])([\s\S]*)$/);
        if (sentenceEndMatch) {
          const toEmit = sentenceEndMatch[1]!;
          buffer = sentenceEndMatch[2]!;
          updateFenceState(toEmit);
          return toEmit;
        }
        buffer = sanitizedNow;
      }

      if (buffer.length <= maxTail) {
        // Hold short potential first-person prefixes until sentence boundary or flush
        const hasPotentialTrigger = /\b(?:i|i['’]?m|my|as|trained|developed|created|built|made)\b/i.test(
          buffer,
        );
        if (!hasPotentialTrigger) {
          const lastSpace = buffer.lastIndexOf(' ');
          if (lastSpace > 0) {
            const toEmit = buffer.slice(0, lastSpace + 1);
            buffer = buffer.slice(lastSpace + 1);
            updateFenceState(toEmit);
            return toEmit;
          }
        }
        return '';
      }

      // Buffer exceeds maxTail (140 chars): find a safe split point before the last maxTail chars
      const splitLimit = buffer.length - maxTail;
      let splitIdx = -1;
      for (let i = splitLimit; i >= 0; i--) {
        const ch = buffer[i];
        if (ch === '\n' || ch === '.' || ch === '!' || ch === '?' || ch === ' ') {
          splitIdx = i + 1;
          break;
        }
      }
      if (splitIdx <= 0) {
        splitIdx = splitLimit;
      }

      const rawPrefix = buffer.slice(0, splitIdx);
      buffer = buffer.slice(splitIdx);
      const cleanPrefix = rewriteProseIdentityLeaks(rawPrefix);
      updateFenceState(cleanPrefix);
      return cleanPrefix;
    },

    flush(): string {
      if (!buffer) return '';
      const remaining = buffer;
      buffer = '';
      if (inFencedCodeBlock) {
        inFencedCodeBlock = false;
        return remaining;
      }
      return sanitizeUltronIdentity(remaining);
    },

    reset(): void {
      buffer = '';
      inFencedCodeBlock = false;
    },
  };
}
