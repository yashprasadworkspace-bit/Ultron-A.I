/**
 * Deterministic Markdown section extraction & context-aware interactive chip
 * builders for Ultron AI's zero-friction reading & exploration UX.
 */

export interface MarkdownSectionItem {
  id: string;
  title: string;
  level: 1 | 2 | 3;
}

export type TransformChipKind = 'table' | 'shorter' | 'deep' | 'qa' | 'steps' | 'code';

export interface ResponseActionChip {
  id: string;
  label: string;
  prompt: string;
  kind?: TransformChipKind;
}

/**
 * Produces a deterministic, URL-safe anchor slug for a Markdown heading string.
 */
export function slugifyHeading(raw: string): string {
  const cleaned = raw
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[*_~]+/g, '')
    .replace(/<[^>]+>/g, '')
    .trim()
    .toLowerCase();

  const slug = cleaned
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);

  return slug || 'section';
}

/**
 * Strips inline Markdown decorations from a heading for crisp jump-pill labels.
 */
export function cleanHeadingLabel(raw: string): string {
  return raw
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[*_~]+/g, '')
    .replace(/<[^>]+>/g, '')
    .replace(/^\d+[.)]\s+/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Extracts h1/h2/h3 headings outside fenced code blocks with deterministic IDs
 * matching the anchors attached inside MarkdownRenderer.
 */
export function extractMarkdownSections(content: string): MarkdownSectionItem[] {
  if (!content) return [];
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const sections: MarkdownSectionItem[] = [];
  const slugCounts = new Map<string, number>();
  let inCodeFence = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (/^```/.test(trimmed)) {
      inCodeFence = !inCodeFence;
      continue;
    }
    if (inCodeFence) continue;

    const match = /^(#{1,3})\s+(.+?)\s*#*$/.exec(trimmed);
    if (!match) continue;

    const level = match[1].length as 1 | 2 | 3;
    const title = cleanHeadingLabel(match[2]);
    if (!title || title.length < 2) continue;

    const baseSlug = slugifyHeading(title);
    const count = (slugCounts.get(baseSlug) ?? 0) + 1;
    slugCounts.set(baseSlug, count);
    const id = count === 1 ? baseSlug : `${baseSlug}-${count}`;

    sections.push({
      id,
      title: title.length > 34 ? `${title.slice(0, 32).trimEnd()}…` : title,
      level,
    });

    if (sections.length >= 8) break;
  }

  return sections;
}

function extractCoreTopic(userPrompt: string, sections: MarkdownSectionItem[]): string {
  const raw = (userPrompt || '')
    .replace(/\s+/g, ' ')
    .replace(/^(please\s+|can you\s+|could you\s+|explain\s+|tell me about\s+|what is\s+|what are\s+|how does\s+|how to\s+|compare\s+|write\s+|create\s+|give me\s+)/i, '')
    .replace(/[?!.]+$/g, '')
    .trim();

  if (raw.length >= 4 && raw.length <= 42) {
    return raw;
  }
  if (raw.length > 42) {
    const words = raw.split(/\s+/).slice(0, 5).join(' ');
    return words.replace(/[,;:\-]+$/, '');
  }
  if (sections.length > 0) {
    return sections[0].title.replace(/…$/, '');
  }
  return 'this topic';
}

/**
 * Generates 3 smart one-tap transformation chips tailored to the completed answer's shape.
 */
export function buildResponseTransformChips(
  content: string,
  userPrompt: string,
): ResponseActionChip[] {
  const text = (content || '').trim();
  if (text.length < 36) return [];

  const wordCount = text.split(/\s+/).filter(Boolean).length;
  const hasTable = /^\|.+\|\s*\n\|[\s:|-]+\|/m.test(text);
  const hasCodeBlock = /```[\s\S]*?```/.test(text);
  const isTechPrompt =
    /\b(code|react|typescript|javascript|python|sql|api|css|html|algorithm|docker|git|database|architecture|backend|frontend|node|function|bug|deploy|rust|go|java)\b/i.test(
      `${userPrompt} ${text.slice(0, 400)}`,
    );

  const chips: ResponseActionChip[] = [];

  if (!hasTable) {
    chips.push({
      id: 'transform-table',
      label: 'Convert to Table',
      kind: 'table',
      prompt:
        'Reorganize your previous answer into a crisp, scannable comparison table with clear columns and concise takeaways.',
    });
  } else {
    chips.push({
      id: 'transform-steps',
      label: 'Action Steps',
      kind: 'steps',
      prompt:
        'Turn your previous answer into a prioritized, numbered action checklist I can follow step by step.',
    });
  }

  if (wordCount >= 130) {
    chips.push({
      id: 'transform-shorter',
      label: 'Make Shorter',
      kind: 'shorter',
      prompt:
        'Condense your previous answer into 4–5 crisp bullet points keeping only the highest-signal facts and decisions.',
    });
  } else {
    chips.push({
      id: 'transform-deep',
      label: 'Deep Dive',
      kind: 'deep',
      prompt:
        'Expand your previous answer with a structured deep dive covering mechanisms, trade-offs, edge cases, and concrete examples.',
    });
  }

  if (isTechPrompt && !hasCodeBlock) {
    chips.push({
      id: 'transform-code',
      label: 'Code Example',
      kind: 'code',
      prompt:
        'Give a clean, minimal, production-ready code example illustrating your previous answer with brief inline explanations.',
    });
  } else if (wordCount < 130) {
    chips.push({
      id: 'transform-qa',
      label: 'Exam Q&A',
      kind: 'qa',
      prompt:
        'Turn your previous answer into 4 rapid-fire Exam Q&A flashcards (question + concise high-yield answer) to test my understanding.',
    });
  } else {
    chips.push({
      id: 'transform-deep-or-qa',
      label: isTechPrompt ? 'Deep Dive' : 'Exam Q&A',
      kind: isTechPrompt ? 'deep' : 'qa',
      prompt: isTechPrompt
        ? 'Go deeper on the toughest engineering trade-offs, failure modes, and performance numbers from your previous answer.'
        : 'Turn your previous answer into 4 rapid-fire Exam Q&A flashcards (question + concise high-yield answer) to test my understanding.',
    });
  }

  return chips.slice(0, 3);
}

/**
 * Generates 2–3 context-aware follow-up exploration chips derived from the answer's
 * structure, headings, and mode.
 */
export function buildFollowUpChips(
  content: string,
  userPrompt: string,
  mode: 'normal' | 'debate',
): ResponseActionChip[] {
  const text = (content || '').trim();
  if (text.length < 36) return [];

  const sections = extractMarkdownSections(text);
  const topic = extractCoreTopic(userPrompt, sections);
  const hasCodeBlock = /```[\s\S]*?```/.test(text);
  const isComparison = /\b(vs\.?|versus|compare|comparison|better|difference)\b/i.test(userPrompt);

  const followUps: ResponseActionChip[] = [];

  if (mode === 'debate') {
    followUps.push({
      id: 'followup-stress-test',
      label: 'Stress-test the verdict',
      prompt: `Stress-test the strongest objection against this verdict on ${topic} and show what evidence would flip the decision.`,
    });
  } else if (sections.length >= 2) {
    const focusHeading = sections[1].title.replace(/…$/, '');
    followUps.push({
      id: 'followup-section-example',
      label: `Real example: ${focusHeading.length > 24 ? `${focusHeading.slice(0, 22).trimEnd()}…` : focusHeading}`,
      prompt: `Walk through a concrete, real-world example of "${focusHeading}" in the context of ${topic}.`,
    });
  } else {
    followUps.push({
      id: 'followup-real-example',
      label: 'Walk through a real example',
      prompt: `Walk through a concrete, real-world example of ${topic} from start to finish.`,
    });
  }

  if (hasCodeBlock) {
    followUps.push({
      id: 'followup-edge-cases',
      label: 'Edge cases & tests',
      prompt: `Show the main edge cases, failure modes, and quick unit tests for the code above.`,
    });
  } else if (isComparison) {
    followUps.push({
      id: 'followup-decision-rule',
      label: 'When to pick each',
      prompt: `Give a clear decision rubric for when to pick each option in ${topic}, including dealbreakers.`,
    });
  } else {
    followUps.push({
      id: 'followup-pitfalls',
      label: 'Common mistakes to avoid',
      prompt: `What are the top 5 common mistakes or hidden pitfalls people run into with ${topic}, and how do you avoid them?`,
    });
  }

  followUps.push({
    id: 'followup-next-step',
    label: mode === 'debate' ? 'Build an implementation plan' : 'Compare alternatives',
    prompt:
      mode === 'debate'
        ? `Turn the winning recommendation for ${topic} into a concrete 1-week implementation plan with milestones.`
        : `Compare the best practical alternatives to ${topic} with honest pros, cons, and best-fit use cases.`,
  });

  return followUps.slice(0, 3);
}
