export type UltronCommandSection =
  | 'workspace'
  | 'discovery'
  | 'creative'
  | 'development'
  | 'automation'
  | 'learning'
  | 'trading'
  | 'world';

export const ULTRON_COMMAND_SECTIONS: ReadonlyArray<{
  id: UltronCommandSection;
  label: string;
  shortLabel: string;
  description: string;
}> = [
  {
    id: 'workspace',
    label: 'AI Workspace',
    shortLabel: 'Workspace',
    description: 'Unified conversation, 5-agent Council Debate, and multimodal research',
  },
  {
    id: 'discovery',
    label: 'AI Discovery',
    shortLabel: 'Discovery',
    description: 'Verified 17-category AI tools directory, free alternatives & GitHub intelligence',
  },
  {
    id: 'creative',
    label: 'Creative Studio',
    shortLabel: 'Creative',
    description: 'Approved brand profile extraction, 7-format campaigns & visual direction boards',
  },
  {
    id: 'development',
    label: 'Development & Reverse Engineering Studio',
    shortLabel: 'Dev & Reverse Eng',
    description:
      'Reverse engineering intelligence, isolated workspace patching & tests, product comparison matrices, continuous improvement engine & sandboxed app builder',
  },
  {
    id: 'automation',
    label: 'Automation Studio',
    shortLabel: 'Automation',
    description: 'Natural-language workflow compiler backed by server-authoritative approval gates',
  },
  {
    id: 'learning',
    label: 'Learning Studio',
    shortLabel: 'Learning',
    description: 'Memory Palace trainer, SM-2 spaced repetition, skill roadmaps & focus utilities',
  },
  {
    id: 'trading',
    label: 'Trading Studio',
    shortLabel: 'Trading',
    description: 'Open-source engine audit, deterministic indicators, backtesting & paper trading',
  },
  {
    id: 'world',
    label: 'World Intelligence',
    shortLabel: 'World & Maps',
    description: 'Interactive place discovery, road-network routing & explicit route provenance',
  },
];
