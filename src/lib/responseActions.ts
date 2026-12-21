export interface SectionHeading {
  level: 1 | 2 | 3;
  text: string;
  slug: string;
}

export type ChipIconKind =
  | 'table'
  | 'shorter'
  | 'deep-dive'
  | 'exam'
  | 'steps'
  | 'code'
  | 'visual'
  | 'explore';

export interface ResponseChip {
  id: string;
  label: string;
  prompt: string;
  icon: ChipIconKind;
  kind: 'transform' | 'followup';
}

export function slugifyHeading(raw: string): string {
  const cleaned = raw
    .replace(/[`*_~[\]()]/g, '')
    .replace(/<[^>]+>/g, '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  return cleaned || 'section';
}

/**
 * Extract Markdown H1/H2/H3 headings outside fenced code blocks with deterministic slugs.
 */
export function extractMarkdownHeadings(markdown: string): SectionHeading[] {
  if (!markdown) return [];
  const lines = markdown.split('\n');
  const headings: SectionHeading[] = [];
  const slugCounts = new Map<string, number>();
  let inFence = false;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (/^(`{3,}|~{3,})/.test(trimmed)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;

    const match = /^(#{1,3})\s+(.+?)\s*#*$/.exec(trimmed);
    if (!match) continue;

    const level = match[1].length as 1 | 2 | 3;
    const text = match[2]
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .replace(/[`*_~]/g, '')
      .trim();

    if (!text || text.length < 2) continue;

    const baseSlug = slugifyHeading(text);
    const seen = slugCounts.get(baseSlug) || 0;
    slugCounts.set(baseSlug, seen + 1);
    const slug = seen === 0 ? baseSlug : `${baseSlug}-${seen + 1}`;

    headings.push({ level, text, slug });
    if (headings.length >= 10) break;
  }

  return headings;
}

function stripMarkdownForSummary(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`]+`/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[#*_~>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function hasMarkdownTable(content: string): boolean {
  return /\|[^\n]+\|\s*\n\s*\|?\s*:?-{3,}:?\s*\|/.test(content);
}

function hasCodeBlock(content: string): boolean {
  return /```[\w-]*\n[\s\S]+?```/.test(content);
}

function extractFirstCodeLanguage(content: string): string | null {
  const m = /```([\w-]+)/.exec(content);
  return m?.[1]?.toLowerCase() || null;
}

function shortenLabel(text: string, maxLen = 36): string {
  const clean = text.replace(/[:?.,;!-]+$/g, '').trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1).trimEnd()}…`;
}

function extractTopicHint(userPrompt?: string, content?: string): string {
  const src = (userPrompt || '').trim();
  if (src) {
    const cleaned = src
      .replace(/^(please|can you|could you|help me|tell me|explain|compare|write|create|build|make|give me|what is|what are|how does|how to|why is|why does)\s+/i, '')
      .replace(/[?!.]+$/g, '')
      .trim();
    if (cleaned.length >= 4) {
      return shortenLabel(cleaned, 44);
    }
  }
  const headings = extractMarkdownHeadings(content || '');
  if (headings.length > 0) {
    return shortenLabel(headings[0].text, 40);
  }
  return 'this topic';
}

/**
 * Returns true only when a user prompt genuinely asks to compare multiple options,
 * tools, models, specs, approaches, trade-offs, or explicitly requests a table.
 */
export function needsComparisonTable(prompt?: string): boolean {
  const text = (prompt || '').trim();
  if (!text) return false;
  return /\b(table|tabular|matrix|spreadsheet|compare|comparing|comparison|vs\.?|versus|difference between|differences between|differ from|contrast|side[\s-]by[\s-]side|trade[\s-]?offs? between|which is better|which should i (use|choose|pick)|alternatives? to|pros and cons of .+ (vs|or|and)|benchmark|pricing (tiers?|plans?)|spec(s|ifications?) comparison|feature comparison)\b/i.test(
    text,
  );
}

function isComparisonFriendly(userPrompt?: string, content?: string): boolean {
  const combined = `${userPrompt || ''} ${(content || '').slice(0, 1200)}`;
  return /\b(vs\.?|versus|compare|comparison|difference|differences|trade[\s-]?offs?|alternatives?|pros and cons|options?|approaches|plans?|tiers?|frameworks?|databases?|models?|architectures?|better than|choose between|benchmark)\b/i.test(
    combined,
  );
}

/**
 * Generates 2–3 lightweight one-tap transformation chips tailored to the answer's structure.
 */
export function buildTransformationChips(
  content: string,
  userPrompt?: string,
  mode: 'normal' | 'debate' = 'normal',
): ResponseChip[] {
  const plain = stripMarkdownForSummary(content);
  const wordCount = plain ? plain.split(/\s+/).length : 0;
  const alreadyHasTable = hasMarkdownTable(content);
  const alreadyHasCode = hasCodeBlock(content);
  const comparisonRelevant = isComparisonFriendly(userPrompt, content);
  const topicHint = extractTopicHint(userPrompt, content);

  const candidates: ResponseChip[] = [];

  if (!alreadyHasTable && (comparisonRelevant || mode === 'debate')) {
    candidates.push({
      id: 'transform-table',
      label: 'Compare in Table',
      icon: 'table',
      kind: 'transform',
      prompt: `Convert the key options and trade-offs from your previous answer about "${topicHint}" into a crisp, side-by-side Markdown comparison table with concise cells. Deliver the table directly with no follow-up questions.`,
    });
  } else {
    candidates.push({
      id: 'transform-steps',
      label: 'Step-by-Step',
      icon: 'steps',
      kind: 'transform',
      prompt: `Turn your previous answer about "${topicHint}" into a clear, numbered step-by-step action checklist in clean prose without using a table.`,
    });
  }

  if (wordCount >= 110) {
    candidates.push({
      id: 'transform-shorter',
      label: 'Make Shorter',
      icon: 'shorter',
      kind: 'transform',
      prompt: `Condense your previous answer about "${topicHint}" into a punchy TL;DR summary under 90 words in clean prose or compact bullets—no tables.`,
    });
  } else {
    candidates.push({
      id: 'transform-deep-dive',
      label: 'Deep Dive',
      icon: 'deep-dive',
      kind: 'transform',
      prompt: `Give a thorough deep dive into "${topicHint}" covering underlying mechanics, concrete real-world examples, and practical nuances in clear prose.`,
    });
  }

  if (alreadyHasCode) {
    const lang = extractFirstCodeLanguage(content) || 'code';
    candidates.push({
      id: 'transform-code-tests',
      label: 'Add Edge Cases',
      icon: 'code',
      kind: 'transform',
      prompt: `Expand your previous ${lang} solution with production error handling, edge-case guards, and concise unit tests.`,
    });
  } else if (wordCount >= 110 && mode !== 'debate') {
    candidates.push({
      id: 'transform-deep-dive-2',
      label: 'Deep Dive',
      icon: 'deep-dive',
      kind: 'transform',
      prompt: `Go deeper on "${topicHint}" with concrete technical examples, real-world numbers, and subtle edge cases in clean prose.`,
    });
  } else {
    candidates.push({
      id: 'transform-exam',
      label: 'Exam Q&A',
      icon: 'exam',
      kind: 'transform',
      prompt: `Turn your previous answer about "${topicHint}" into 5 crisp exam-style practice questions with concise model answers in clean numbered format—no tables.`,
    });
  }

  return candidates.slice(0, 3);
}

/**
 * Generates 2–3 lightweight context-aware follow-up chips grounded in the response's headings/content.
 */
export function buildFollowUpChips(
  content: string,
  userPrompt?: string,
  mode: 'normal' | 'debate' = 'normal',
): ResponseChip[] {
  const headings = extractMarkdownHeadings(content);
  const topicHint = extractTopicHint(userPrompt, content);
  const codeLang = extractFirstCodeLanguage(content);
  const comparisonRelevant = isComparisonFriendly(userPrompt, content);
  const lower = `${userPrompt || ''} ${content}`.toLowerCase();
  const chips: ResponseChip[] = [];

  if (mode === 'debate') {
    chips.push({
      id: 'followup-debate-action',
      label: 'Turn verdict into an execution roadmap',
      icon: 'steps',
      kind: 'followup',
      prompt: `Turn the Final Verdict on "${topicHint}" into a concrete numbered execution roadmap with milestones and risks to monitor.`,
    });
    chips.push({
      id: 'followup-debate-stress',
      label: 'Stress-test the strongest counter-argument',
      icon: 'explore',
      kind: 'followup',
      prompt: `Steelman the strongest counter-argument against the Final Verdict on "${topicHint}" and explain what conditions would flip the decision.`,
    });
    if (comparisonRelevant) {
      chips.push({
        id: 'followup-debate-table',
        label: 'Score options in a decision matrix',
        icon: 'table',
        kind: 'followup',
        prompt: `Build a weighted decision matrix table comparing the main options debated for "${topicHint}" across cost, speed, risk, and long-term upside.`,
      });
    }
    return chips.slice(0, 3);
  }

  // Location & Maps Intelligence follow-up suggestions
  const isLocationContext =
    /\b(restaurants?|cafes?|hospitals?|clinics?|pharmacies|hotels?|attractions?|places? to visit|near me|nearby|directions?|route from|how far is|travel time|connaught place|jaipur|delhi|agra|paris|tokyo|itinerary)\b/i.test(
      lower,
    );
  if (isLocationContext) {
    chips.push({
      id: 'followup-location-compare',
      label: 'Compare these places in a side-by-side table',
      icon: 'table',
      kind: 'followup',
      prompt: `Compare the top recommended places for "${topicHint}" in a crisp side-by-side Markdown table covering category, distance/neighborhood, rating highlights, and best time to visit.`,
    });
    chips.push({
      id: 'followup-location-route',
      label: 'Plan an optimal half-day route across these spots',
      icon: 'steps',
      kind: 'followup',
      prompt: `Create a practical, sequenced half-day itinerary visiting the best spots from "${topicHint}" in geographical order to minimize travel time, including estimated stop durations.`,
    });
    chips.push({
      id: 'followup-location-tips',
      label: 'Local transit, parking & peak-hour tips',
      icon: 'explore',
      kind: 'followup',
      prompt: `What are the most important local transit, metro/parking access, and peak-hour crowd tips to know before visiting "${topicHint}"?`,
    });
    return chips.slice(0, 3);
  }

  // Uploaded Document / File analysis follow-up suggestions
  const isDocumentContext =
    /\b(attached document|uploaded file|pdf|docx|section \d|page \d|clause|contract|manuscript|transcript|spreadsheet)\b/i.test(
      lower,
    );
  if (isDocumentContext) {
    chips.push({
      id: 'followup-doc-actions',
      label: 'Extract action items, owners & deadlines',
      icon: 'steps',
      kind: 'followup',
      prompt: `Extract all concrete action items, key obligations, dates, and open questions from "${topicHint}" into a structured checklist.`,
    });
    chips.push({
      id: 'followup-doc-risks',
      label: 'Identify risks, gaps & ambiguous clauses',
      icon: 'explore',
      kind: 'followup',
      prompt: `Review "${topicHint}" for any hidden risks, missing assumptions, contradictions, or ambiguous sections that require clarification.`,
    });
    chips.push({
      id: 'followup-doc-summary-table',
      label: 'Summarize key sections in a structured table',
      icon: 'table',
      kind: 'followup',
      prompt: `Create a concise section-by-section summary table of "${topicHint}" highlighting the core takeaway and evidence from each part.`,
    });
    return chips.slice(0, 3);
  }

  // If the answer has multiple distinct headings, build a targeted drill-down on a substantive section
  const meaningfulHeading = headings.find(
    (h) =>
      h.text.length >= 4 &&
      !/^(summary|overview|conclusion|introduction|tl;?dr|verdict|key takeaways?)$/i.test(h.text),
  );

  if (meaningfulHeading) {
    const shortHeading = shortenLabel(meaningfulHeading.text, 30);
    chips.push({
      id: 'followup-heading-drill',
      label: `Walk through "${shortHeading}" with an example`,
      icon: 'explore',
      kind: 'followup',
      prompt: `Give a concrete, step-by-step real-world example illustrating "${meaningfulHeading.text}" from your previous answer about "${topicHint}".`,
    });
  } else if (codeLang) {
    chips.push({
      id: 'followup-code-perf',
      label: `Optimize this ${codeLang} implementation`,
      icon: 'code',
      kind: 'followup',
      prompt: `Review your previous ${codeLang} code for performance, readability, and security improvements, and provide the upgraded version directly.`,
    });
  } else {
    chips.push({
      id: 'followup-example',
      label: `Real-world example of ${shortenLabel(topicHint, 24)}`,
      icon: 'explore',
      kind: 'followup',
      prompt: `Show a concrete real-world example or case study of "${topicHint}" and explain why it works in practice.`,
    });
  }

  // Offer an interactive visual simulation chip for conceptual, scientific, algorithmic, or architectural topics
  const looksVisualizable =
    /(algorithm|architecture|physics|graph|tree|sort|orbit|wave|circuit|neural|network|system|pipeline|flowchart|diagram|economics|math|equation|simulation|visualizer|animation)/i.test(
      lower,
    );

  if (looksVisualizable) {
    chips.push({
      id: 'followup-canvas',
      label: 'Build an interactive visual diagram',
      icon: 'visual',
      kind: 'followup',
      prompt: `Build a clean, self-contained interactive HTML5 visual simulation or diagram that lets me explore "${topicHint}" hands-on with controls.`,
    });
  } else {
    chips.push({
      id: 'followup-pitfalls',
      label: 'Common mistakes & edge cases to avoid',
      icon: 'explore',
      kind: 'followup',
      prompt: `What are the top 5 common mistakes, misconceptions, or hidden edge cases with "${topicHint}", and how do you avoid each one? Answer in crisp bullets.`,
    });
  }

  if (comparisonRelevant) {
    chips.push({
      id: 'followup-compare',
      label: 'Compare top alternatives & trade-offs',
      icon: 'table',
      kind: 'followup',
      prompt: `Compare "${topicHint}" against its top 3 alternatives in a crisp Markdown comparison table covering pros, cons, and best-fit use cases.`,
    });
  } else {
    chips.push({
      id: 'followup-apply',
      label: 'Practical checklist to apply this',
      icon: 'steps',
      kind: 'followup',
      prompt: `Give me a concise, practical checklist for applying "${topicHint}" right away, written in clean numbered steps.`,
    });
  }

  return chips.slice(0, 3);
}
