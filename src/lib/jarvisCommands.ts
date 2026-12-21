import type { ChatMode, WebSearchPreference } from '../types/ultron';
import type { UltronCommandSection } from './commandSections';

export type JarvisSlashCommandResult =
  | { type: 'none' }
  | { type: 'open_voice' }
  | { type: 'new_session' }
  | { type: 'open_palette' }
  | { type: 'switch_mode'; mode: ChatMode; prompt?: string }
  | { type: 'enable_plan'; prompt?: string }
  | { type: 'switch_studio'; section: UltronCommandSection }
  | { type: 'set_web_search'; preference: WebSearchPreference }
  | { type: 'set_theme'; target: 'dark' | 'light' | 'toggle' }
  | { type: 'dispatch_prompt'; mode: ChatMode; prompt: string; enableTaskPlanning?: boolean };

const STUDIO_ALIASES: Record<string, UltronCommandSection> = {
  workspace: 'workspace',
  chat: 'workspace',
  home: 'workspace',
  tools: 'discovery',
  discovery: 'discovery',
  ai: 'discovery',
  creative: 'creative',
  media: 'creative',
  studio: 'creative',
  dev: 'development',
  development: 'development',
  engineering: 'development',
  reverse: 'development',
  code: 'development',
  automation: 'automation',
  workflow: 'automation',
  workflows: 'automation',
  learning: 'learning',
  study: 'learning',
  learn: 'learning',
  trading: 'trading',
  market: 'trading',
  markets: 'trading',
  world: 'world',
  maps: 'world',
};

/**
 * Parses J.A.R.V.I.S.-style executive slash commands typed directly into the ULTRON prompt composer.
 * Always returns `{ type: 'none' }` for ordinary prose or unrecognized `/paths` so code snippets
 * and URLs are never accidentally hijacked.
 */
export function parseJarvisSlashCommand(rawInput: string): JarvisSlashCommandResult {
  const trimmed = rawInput.trim();
  if (!trimmed.startsWith('/')) return { type: 'none' };

  const match = trimmed.match(/^\/([a-z][a-z0-9_-]*)(?:\s+([\s\S]+))?$/i);
  if (!match) return { type: 'none' };

  const cmd = match[1].toLowerCase();
  const arg = (match[2] || '').trim();

  switch (cmd) {
    case 'voice':
    case 'orb':
    case 'jarvis':
      return { type: 'open_voice' };

    case 'clear':
    case 'new':
    case 'reset':
      return { type: 'new_session' };

    case 'cmd':
    case 'commands':
    case 'help':
      return { type: 'open_palette' };

    case 'fast':
      return { type: 'switch_mode', mode: 'fast', ...(arg ? { prompt: arg } : {}) };

    case 'normal':
      return { type: 'switch_mode', mode: 'normal', ...(arg ? { prompt: arg } : {}) };

    case 'debate':
    case 'council':
      return { type: 'switch_mode', mode: 'debate', ...(arg ? { prompt: arg } : {}) };

    case 'plan':
      return { type: 'enable_plan', ...(arg ? { prompt: arg } : {}) };

    case 'brief':
    case 'briefing':
      return {
        type: 'dispatch_prompt',
        mode: 'normal',
        prompt: arg
          ? `Deliver a crisp executive briefing on: ${arg}\n\nStructure strictly as: (1) Bottom Line Up Front, (2) Key Constraints & Risks, (3) Recommended Decision, and (4) Immediate Next 3 Moves.`
          : 'Deliver a crisp executive status briefing template for my current priorities: Bottom Line Up Front, Top 3 Blockers, Decisions Needed Today, and Immediate Next 3 Moves.',
      };

    case 'audit':
      return {
        type: 'dispatch_prompt',
        mode: 'debate',
        prompt: arg
          ? `Run a ruthless principal-engineer and security audit on: ${arg}\n\nIdentify concrete failure modes, security vulnerabilities, architectural bottlenecks, and exact fixes ordered by severity.`
          : 'Outline a rapid high-signal engineering and security audit checklist covering authentication, input boundaries, failure isolation, latency hotspots, and release verification.',
      };

    case 'studio':
    case 'go': {
      const target = STUDIO_ALIASES[arg.toLowerCase()];
      if (!target) return { type: 'open_palette' };
      return { type: 'switch_studio', section: target };
    }

    case 'search':
    case 'web': {
      const lower = arg.toLowerCase();
      if (lower === 'on' || lower === 'true' || lower === 'enable') {
        return { type: 'set_web_search', preference: 'on' };
      }
      if (lower === 'off' || lower === 'false' || lower === 'disable') {
        return { type: 'set_web_search', preference: 'off' };
      }
      return { type: 'set_web_search', preference: 'auto' };
    }

    case 'theme': {
      const lower = arg.toLowerCase();
      if (lower === 'dark' || lower === 'light') {
        return { type: 'set_theme', target: lower };
      }
      return { type: 'set_theme', target: 'toggle' };
    }

    default:
      return { type: 'none' };
  }
}

export interface JarvisCommandItem {
  id: string;
  label: string;
  description: string;
  category: 'Command' | 'Mode' | 'Model' | 'Studio' | 'Briefing' | 'Workspace';
  shortcut?: string;
  keywords?: string[];
  active?: boolean;
  onSelect: () => void;
}

/**
 * Deterministically filters and ranks Command Palette actions for instant keyboard dispatch.
 */
export function filterJarvisCommands<T extends Pick<JarvisCommandItem, 'label' | 'description' | 'category' | 'keywords'>>(
  items: T[],
  rawQuery: string,
): T[] {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return items;

  const tokens = q.split(/\s+/).filter(Boolean);
  const scored: Array<{ item: T; score: number; index: number }> = [];

  items.forEach((item, index) => {
    const label = item.label.toLowerCase();
    const desc = item.description.toLowerCase();
    const cat = item.category.toLowerCase();
    const keywords = (item.keywords || []).join(' ').toLowerCase();
    const haystack = `${label} ${desc} ${cat} ${keywords}`;

    if (!tokens.every((tok) => haystack.includes(tok))) {
      return;
    }

    let score = 10;
    if (label === q) score += 100;
    else if (label.startsWith(q)) score += 60;
    else if (label.includes(q)) score += 35;

    for (const tok of tokens) {
      if (label.startsWith(tok)) score += 20;
      else if (label.includes(tok)) score += 12;
      if (keywords.includes(tok)) score += 8;
      if (cat.includes(tok)) score += 5;
    }

    scored.push({ item, score, index });
  });

  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  return scored.map((s) => s.item);
}
