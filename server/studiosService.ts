import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getDefaultOrchestrator, type RawTaskStepInput, type TaskPlan } from './aiEngine.ts';
import { loadStudioCallerStateCloud, saveStudioCallerStateCloud } from './cloudStore.ts';
import { BoundedTtlCache } from './boundedCache.ts';
import {
  analyzeSkillInjectionRisk,
  safeFetchText,
  stripHtmlToCleanText,
} from './urlSafety.ts';

export class StudioValidationError extends Error {
  public readonly httpStatus: number;
  public readonly code: string;

  constructor(message: string, httpStatus = 400, code = 'STUDIO_VALIDATION_ERROR') {
    super(message);
    this.name = 'StudioValidationError';
    this.httpStatus = httpStatus;
    this.code = code;
  }
}

// ============================================================================
// 1. AI TOOLS DISCOVERY STUDIO (SECTION 5)
// ============================================================================

export const AI_TOOL_CATEGORIES = [
  'chatbots',
  'coding',
  'website_generation',
  'app_development',
  'image_generation',
  'video_generation',
  'audio_music',
  'presentation_creation',
  'writing',
  'research',
  'marketing',
  'productivity',
  'automation',
  'design',
  'education',
  'finance',
  'data_analysis',
] as const;

export type AiToolCategory = (typeof AI_TOOL_CATEGORIES)[number];

export type AiToolTier = 'S' | 'A' | 'B' | 'C' | 'D';

export type AiToolPricingModel = 'free_open_source' | 'freemium' | 'paid' | 'unverified';

export interface VerifiedAiToolEntry {
  id: string;
  name: string;
  category: AiToolCategory;
  secondaryCategories: AiToolCategory[];
  summary: string;
  supportedTasks: string[];
  pricingModel: AiToolPricingModel;
  pricingDetails: string;
  freeTierAvailable: boolean;
  isOpenSource: boolean;
  license: string;
  officialUrl: string;
  repositoryUrl?: string;
  githubOwnerRepo?: string;
  supportedPlatforms: string[];
  strengths: string[];
  knownLimitations: string[];
  freeAlternatives: string[];
  lastVerifiedDate: string;
  sourceReferences: string[];
  availabilityStatus: 'verified_active' | 'self_hosted_only' | 'beta';
}

export interface CommunityToolVote {
  callerHash: string;
  toolId: string;
  tier: AiToolTier;
  numericScore: number;
  rationale?: string;
  updatedAt: number;
}

export interface CommunityToolReview {
  reviewId: string;
  callerHash: string;
  toolId: string;
  rating: number;
  pros: string;
  cons: string;
  useCase: string;
  body: string;
  moderationStatus: 'approved' | 'flagged_for_review';
  moderationNotes: string[];
  createdAt: number;
}

export interface ToolCommunityRankingSummary {
  toolId: string;
  voteCount: number;
  reviewCount: number;
  unranked: boolean;
  communityTier: AiToolTier | 'UNRANKED';
  averageScore: number | null;
  averageReviewRating: number | null;
  tierBreakdown: Record<AiToolTier, number>;
  calculationMethodology: string;
  reviews: CommunityToolReview[];
}

export interface GitHubRepoIntelligence {
  ownerRepo: string;
  htmlUrl: string;
  description: string;
  stars: number | null;
  forks: number | null;
  openIssues: number | null;
  licenseSpdx: string;
  lastPushedAt: string | null;
  archived: boolean;
  defaultBranch: string;
  fetchedAt: string;
  source: 'github_rest_api' | 'catalog_snapshot_fallback';
  qualityDisclaimer: string;
}

export const VERIFIED_AI_TOOLS_CATALOG: readonly VerifiedAiToolEntry[] = [
  {
    id: 'ollama',
    name: 'Ollama',
    category: 'chatbots',
    secondaryCategories: ['coding', 'research', 'productivity'],
    summary: 'Run open-weight large language models (Llama, Qwen, Mistral, DeepSeek, Gemma) locally on macOS, Linux, and Windows with an OpenAI-compatible REST API.',
    supportedTasks: ['Local chat', 'Offline coding assistance', 'Embeddings', 'Local model serving'],
    pricingModel: 'free_open_source',
    pricingDetails: '100% Free and Open-Source (local hardware execution)',
    freeTierAvailable: true,
    isOpenSource: true,
    license: 'MIT',
    officialUrl: 'https://ollama.com',
    repositoryUrl: 'https://github.com/ollama/ollama',
    githubOwnerRepo: 'ollama/ollama',
    supportedPlatforms: ['macOS', 'Linux', 'Windows', 'Docker'],
    strengths: ['Zero API token cost', 'Complete local privacy', 'Simple CLI and local REST API'],
    knownLimitations: ['Requires sufficient local RAM/VRAM for larger parameter models'],
    freeAlternatives: ['open-webui', 'librechat'],
    lastVerifiedDate: '2026-03-15',
    sourceReferences: ['https://github.com/ollama/ollama', 'https://ollama.com'],
    availabilityStatus: 'verified_active',
  },
  {
    id: 'open-webui',
    name: 'Open WebUI',
    category: 'chatbots',
    secondaryCategories: ['research', 'productivity', 'education'],
    summary: 'Extensible, self-hosted AI interface supporting Ollama, OpenAI-compatible APIs, local RAG document ingestion, and multi-model conversations.',
    supportedTasks: ['Multi-model chat', 'Local document RAG', 'Voice chat', 'Model comparison'],
    pricingModel: 'free_open_source',
    pricingDetails: 'Free self-hosted open-source release',
    freeTierAvailable: true,
    isOpenSource: true,
    license: 'Open WebUI License / BSD-derived',
    officialUrl: 'https://openwebui.com',
    repositoryUrl: 'https://github.com/open-webui/open-webui',
    githubOwnerRepo: 'open-webui/open-webui',
    supportedPlatforms: ['Docker', 'Linux', 'macOS', 'Windows'],
    strengths: ['Offline-ready UI', 'Built-in document RAG pipelines', 'Multi-provider routing'],
    knownLimitations: ['Requires Docker or Python environment to self-host'],
    freeAlternatives: ['ollama', 'librechat'],
    lastVerifiedDate: '2026-03-15',
    sourceReferences: ['https://github.com/open-webui/open-webui'],
    availabilityStatus: 'verified_active',
  },
  {
    id: 'continue-dev',
    name: 'Continue.dev',
    category: 'coding',
    secondaryCategories: ['app_development', 'productivity'],
    summary: 'Open-source AI code assistant extension for VS Code and JetBrains that connects to local Ollama models or any cloud LLM API.',
    supportedTasks: ['IDE autocomplete', 'Codebase Q&A', 'Multi-file refactoring', 'Custom slash commands'],
    pricingModel: 'free_open_source',
    pricingDetails: 'Free open-source IDE extension (bring your own local or cloud model)',
    freeTierAvailable: true,
    isOpenSource: true,
    license: 'Apache-2.0',
    officialUrl: 'https://continue.dev',
    repositoryUrl: 'https://github.com/continuedev/continue',
    githubOwnerRepo: 'continuedev/continue',
    supportedPlatforms: ['VS Code', 'JetBrains IDEs'],
    strengths: ['Apache-2.0 open source', 'Works offline with Ollama', 'No vendor lock-in'],
    knownLimitations: ['Autocomplete latency depends on the configured model provider'],
    freeAlternatives: ['aider', 'ollama'],
    lastVerifiedDate: '2026-03-15',
    sourceReferences: ['https://github.com/continuedev/continue'],
    availabilityStatus: 'verified_active',
  },
  {
    id: 'aider',
    name: 'Aider',
    category: 'coding',
    secondaryCategories: ['app_development', 'automation'],
    summary: 'Terminal-based AI pair programming tool that edits code directly in local Git repositories with automatic commit generation and repo-map indexing.',
    supportedTasks: ['Multi-file code editing', 'Git commit automation', 'Repository-scale refactoring', 'Test fixing'],
    pricingModel: 'free_open_source',
    pricingDetails: 'Free open-source CLI (uses local models or user API keys)',
    freeTierAvailable: true,
    isOpenSource: true,
    license: 'Apache-2.0',
    officialUrl: 'https://aider.chat',
    repositoryUrl: 'https://github.com/Aider-AI/aider',
    githubOwnerRepo: 'Aider-AI/aider',
    supportedPlatforms: ['macOS', 'Linux', 'Windows (CLI)'],
    strengths: ['Deep Git integration', 'AST repository map for large codebases', 'Supports local and cloud models'],
    knownLimitations: ['CLI-first workflow rather than graphical IDE panel'],
    freeAlternatives: ['continue-dev'],
    lastVerifiedDate: '2026-03-15',
    sourceReferences: ['https://github.com/Aider-AI/aider'],
    availabilityStatus: 'verified_active',
  },
  {
    id: 'cursor-editor',
    name: 'Cursor',
    category: 'coding',
    secondaryCategories: ['app_development', 'website_generation'],
    summary: 'Proprietary AI-first code editor forked from VS Code featuring multi-file composer agents and inline predictive tab completion.',
    supportedTasks: ['AI code editing', 'Multi-file generation', 'Codebase indexing'],
    pricingModel: 'freemium',
    pricingDetails: 'Free tier with capped completions; paid Pro/Business subscriptions (Pricing not verified for regional tiers)',
    freeTierAvailable: true,
    isOpenSource: false,
    license: 'Proprietary',
    officialUrl: 'https://cursor.com',
    supportedPlatforms: ['macOS', 'Windows', 'Linux'],
    strengths: ['Integrated multi-file composer UX', 'Low-latency tab completion'],
    knownLimitations: ['Closed-source proprietary editor', 'Usage caps on free plan'],
    freeAlternatives: ['continue-dev', 'aider'],
    lastVerifiedDate: '2026-03-15',
    sourceReferences: ['https://cursor.com'],
    availabilityStatus: 'verified_active',
  },
  {
    id: 'grapesjs-studio',
    name: 'GrapesJS',
    category: 'website_generation',
    secondaryCategories: ['design', 'marketing'],
    summary: 'Free and open-source multi-purpose web builder framework for designing responsive HTML/CSS templates and landing pages without coding.',
    supportedTasks: ['Visual HTML/CSS building', 'Landing page layout', 'Email template export'],
    pricingModel: 'free_open_source',
    pricingDetails: '100% Free Open-Source Framework',
    freeTierAvailable: true,
    isOpenSource: true,
    license: 'BSD-3-Clause',
    officialUrl: 'https://grapesjs.com',
    repositoryUrl: 'https://github.com/GrapesJS/grapesjs',
    githubOwnerRepo: 'GrapesJS/grapesjs',
    supportedPlatforms: ['Web Browser', 'Node.js'],
    strengths: ['Clean HTML/CSS export', 'Embeddable in any web stack', 'Zero subscription lock-in'],
    knownLimitations: ['Focuses on frontend structure rather than backend database hosting'],
    freeAlternatives: ['penpot'],
    lastVerifiedDate: '2026-03-15',
    sourceReferences: ['https://github.com/GrapesJS/grapesjs'],
    availabilityStatus: 'verified_active',
  },
  {
    id: 'appflowy',
    name: 'AppFlowy',
    category: 'app_development',
    secondaryCategories: ['productivity', 'writing'],
    summary: 'Open-source AI collaborative workspace and application builder built with Flutter and Rust, offering local-first data ownership.',
    supportedTasks: ['Knowledge base construction', 'Project databases', 'Local AI writing assistance'],
    pricingModel: 'free_open_source',
    pricingDetails: 'Free open-source self-hosted & desktop core; optional cloud sync plans',
    freeTierAvailable: true,
    isOpenSource: true,
    license: 'AGPL-3.0',
    officialUrl: 'https://appflowy.io',
    repositoryUrl: 'https://github.com/AppFlowy-IO/AppFlowy',
    githubOwnerRepo: 'AppFlowy-IO/AppFlowy',
    supportedPlatforms: ['macOS', 'Windows', 'Linux', 'iOS', 'Android'],
    strengths: ['Local-first privacy', 'Cross-platform Rust + Flutter performance', 'Open-source Notion alternative'],
    knownLimitations: ['AGPL-3.0 copyleft license applies to modified network deployments'],
    freeAlternatives: ['open-webui'],
    lastVerifiedDate: '2026-03-15',
    sourceReferences: ['https://github.com/AppFlowy-IO/AppFlowy'],
    availabilityStatus: 'verified_active',
  },
  {
    id: 'comfyui',
    name: 'ComfyUI',
    category: 'image_generation',
    secondaryCategories: ['video_generation', 'design'],
    summary: 'Node-based modular diffusion GUI and backend for Stable Diffusion, Flux, SDXL, ControlNet, and local video diffusion workflows.',
    supportedTasks: ['Node-graph image generation', 'ControlNet conditioning', 'Inpainting & upscaling', 'Local video generation'],
    pricingModel: 'free_open_source',
    pricingDetails: '100% Free and Open-Source',
    freeTierAvailable: true,
    isOpenSource: true,
    license: 'GPL-3.0',
    officialUrl: 'https://www.comfy.org',
    repositoryUrl: 'https://github.com/comfyanonymous/ComfyUI',
    githubOwnerRepo: 'comfyanonymous/ComfyUI',
    supportedPlatforms: ['Windows', 'Linux', 'macOS'],
    strengths: ['Complete reproducible node workflows', 'Runs locally without cloud censorship or per-image fees', 'Memory-efficient execution'],
    knownLimitations: ['Steeper learning curve than simple text-prompt boxes', 'Requires discrete GPU for fast inference'],
    freeAlternatives: ['upscayl'],
    lastVerifiedDate: '2026-03-15',
    sourceReferences: ['https://github.com/comfyanonymous/ComfyUI'],
    availabilityStatus: 'verified_active',
  },
  {
    id: 'midjourney',
    name: 'Midjourney',
    category: 'image_generation',
    secondaryCategories: ['design', 'marketing'],
    summary: 'Proprietary cloud image generation service known for stylized artistic rendering and photographic aesthetics.',
    supportedTasks: ['Concept art', 'Marketing imagery', 'Stylized illustration'],
    pricingModel: 'paid',
    pricingDetails: 'Paid subscription required;Pricing not verified for current regional tiers',
    freeTierAvailable: false,
    isOpenSource: false,
    license: 'Proprietary',
    officialUrl: 'https://www.midjourney.com',
    supportedPlatforms: ['Web', 'Discord'],
    strengths: ['High out-of-the-box artistic coherence', 'No local GPU required'],
    knownLimitations: ['No permanent free tier', 'Closed weights and cloud-only processing'],
    freeAlternatives: ['comfyui'],
    lastVerifiedDate: '2026-03-15',
    sourceReferences: ['https://www.midjourney.com'],
    availabilityStatus: 'verified_active',
  },
  {
    id: 'kdenlive-open-video',
    name: 'Kdenlive + Open Video Diffusion',
    category: 'video_generation',
    secondaryCategories: ['audio_music', 'design'],
    summary: 'Open-source non-linear video editor featuring local Whisper subtitle generation, motion tracking, and integration with open video models.',
    supportedTasks: ['Multi-track video editing', 'Local AI auto-subtitling', 'Visual effects & compositing'],
    pricingModel: 'free_open_source',
    pricingDetails: '100% Free and Open-Source',
    freeTierAvailable: true,
    isOpenSource: true,
    license: 'GPL-3.0',
    officialUrl: 'https://kdenlive.org',
    repositoryUrl: 'https://github.com/KDE/kdenlive',
    githubOwnerRepo: 'KDE/kdenlive',
    supportedPlatforms: ['Linux', 'Windows', 'macOS'],
    strengths: ['No watermarks or export paywalls', 'Local Whisper speech-to-text subtitles', 'Full timeline control'],
    knownLimitations: ['Generative text-to-video requires pairing with ComfyUI or cloud diffusion models'],
    freeAlternatives: ['comfyui'],
    lastVerifiedDate: '2026-03-15',
    sourceReferences: ['https://kdenlive.org', 'https://github.com/KDE/kdenlive'],
    availabilityStatus: 'verified_active',
  },
  {
    id: 'whisper-cpp',
    name: 'whisper.cpp',
    category: 'audio_music',
    secondaryCategories: ['productivity', 'accessibility' as unknown as AiToolCategory].filter(
      (c): c is AiToolCategory => AI_TOOL_CATEGORIES.includes(c as AiToolCategory),
    ),
    summary: 'High-performance C/C++ port of OpenAI Whisper automatic speech recognition running locally on CPU, Apple Silicon, and GPU.',
    supportedTasks: ['Offline speech-to-text transcription', 'Multi-language audio translation', 'Timestamped subtitle generation'],
    pricingModel: 'free_open_source',
    pricingDetails: '100% Free and Open-Source',
    freeTierAvailable: true,
    isOpenSource: true,
    license: 'MIT',
    officialUrl: 'https://github.com/ggml-org/whisper.cpp',
    repositoryUrl: 'https://github.com/ggml-org/whisper.cpp',
    githubOwnerRepo: 'ggml-org/whisper.cpp',
    supportedPlatforms: ['macOS', 'Linux', 'Windows', 'iOS', 'Android', 'WebAssembly'],
    strengths: ['Zero dependencies', 'Runs offline on consumer CPUs', 'Permissive MIT license'],
    knownLimitations: ['Speech recognition only (does not synthesize music or TTS)'],
    freeAlternatives: ['ollama'],
    lastVerifiedDate: '2026-03-15',
    sourceReferences: ['https://github.com/ggml-org/whisper.cpp'],
    availabilityStatus: 'verified_active',
  },
  {
    id: 'marp-presentation',
    name: 'Marp',
    category: 'presentation_creation',
    secondaryCategories: ['writing', 'education'],
    summary: 'Open-source Markdown presentation ecosystem that converts structured AI-generated Markdown directly into HTML, PDF, and PowerPoint slide decks.',
    supportedTasks: ['Markdown-to-slide conversion', 'PDF/PPTX presentation export', 'Version-controlled slide authoring'],
    pricingModel: 'free_open_source',
    pricingDetails: '100% Free and Open-Source',
    freeTierAvailable: true,
    isOpenSource: true,
    license: 'MIT',
    officialUrl: 'https://marp.app',
    repositoryUrl: 'https://github.com/marp-team/marp',
    githubOwnerRepo: 'marp-team/marp',
    supportedPlatforms: ['VS Code', 'CLI', 'Web Browser'],
    strengths: ['Pairs seamlessly with any LLM Markdown output', 'Deterministic CSS themes', 'Exports standard PPTX and PDF'],
    knownLimitations: ['Uses Markdown syntax rather than freeform drag-and-drop canvas'],
    freeAlternatives: ['penpot'],
    lastVerifiedDate: '2026-03-15',
    sourceReferences: ['https://marp.app', 'https://github.com/marp-team/marp'],
    availabilityStatus: 'verified_active',
  },
  {
    id: 'quarto-publishing',
    name: 'Quarto',
    category: 'writing',
    secondaryCategories: ['research', 'presentation_creation', 'data_analysis'],
    summary: 'Open-source scientific and technical publishing system built on Pandoc for creating dynamic articles, reports, books, and presentations.',
    supportedTasks: ['Technical writing', 'Reproducible research reports', 'Citation management', 'Multi-format export (PDF, DOCX, HTML)'],
    pricingModel: 'free_open_source',
    pricingDetails: '100% Free and Open-Source',
    freeTierAvailable: true,
    isOpenSource: true,
    license: 'MIT',
    officialUrl: 'https://quarto.org',
    repositoryUrl: 'https://github.com/quarto-dev/quarto-cli',
    githubOwnerRepo: 'quarto-dev/quarto-cli',
    supportedPlatforms: ['macOS', 'Linux', 'Windows'],
    strengths: ['Publication-grade citations and equations', 'Executable Python/R/Julia code blocks', 'MIT licensed'],
    knownLimitations: ['Requires CLI installation for local PDF/LaTeX rendering'],
    freeAlternatives: ['marp-presentation', 'appflowy'],
    lastVerifiedDate: '2026-03-15',
    sourceReferences: ['https://quarto.org', 'https://github.com/quarto-dev/quarto-cli'],
    availabilityStatus: 'verified_active',
  },
  {
    id: 'perplexica',
    name: 'Perplexica',
    category: 'research',
    secondaryCategories: ['chatbots', 'writing'],
    summary: 'Open-source AI-powered search engine and research assistant using SearxNG meta-search and local or cloud LLMs with grounded citations.',
    supportedTasks: ['Cited web research', 'Academic search mode', 'Local LLM search synthesis'],
    pricingModel: 'free_open_source',
    pricingDetails: '100% Free and Open-Source (self-hosted)',
    freeTierAvailable: true,
    isOpenSource: true,
    license: 'MIT',
    officialUrl: 'https://github.com/ItzCrazyKns/Perplexica',
    repositoryUrl: 'https://github.com/ItzCrazyKns/Perplexica',
    githubOwnerRepo: 'ItzCrazyKns/Perplexica',
    supportedPlatforms: ['Docker', 'Linux', 'macOS', 'Windows'],
    strengths: ['Privacy-preserving SearxNG integration', 'Works with local Ollama models', 'Transparent source links'],
    knownLimitations: ['Requires self-hosting Docker container and SearxNG instance'],
    freeAlternatives: ['open-webui', 'ollama'],
    lastVerifiedDate: '2026-03-15',
    sourceReferences: ['https://github.com/ItzCrazyKns/Perplexica'],
    availabilityStatus: 'verified_active',
  },
  {
    id: 'mautic-open-marketing',
    name: 'Mautic',
    category: 'marketing',
    secondaryCategories: ['automation', 'writing'],
    summary: 'Open-source marketing automation platform providing campaign builders, audience segmentation, email templates, and analytics without SaaS lock-in.',
    supportedTasks: ['Campaign orchestration', 'Marketing email builders', 'Lead segmentation', 'Landing page forms'],
    pricingModel: 'free_open_source',
    pricingDetails: '100% Free and Open-Source (self-hosted)',
    freeTierAvailable: true,
    isOpenSource: true,
    license: 'GPL-3.0',
    officialUrl: 'https://www.mautic.org',
    repositoryUrl: 'https://github.com/mautic/mautic',
    githubOwnerRepo: 'mautic/mautic',
    supportedPlatforms: ['Linux', 'Docker', 'Web'],
    strengths: ['Full ownership of customer marketing data', 'No per-contact SaaS pricing escalation'],
    knownLimitations: ['Requires PHP/MySQL server hosting and SMTP provider configuration'],
    freeAlternatives: ['n8n-workflow'],
    lastVerifiedDate: '2026-03-15',
    sourceReferences: ['https://www.mautic.org', 'https://github.com/mautic/mautic'],
    availabilityStatus: 'verified_active',
  },
  {
    id: 'librechat',
    name: 'LibreChat',
    category: 'productivity',
    secondaryCategories: ['chatbots', 'research'],
    summary: 'Open-source multi-provider AI workspace supporting Assistants, Code Artifacts, MCP tools, presets, and conversation branching.',
    supportedTasks: ['Multi-provider AI workspace', 'Prompt presets', 'Conversation branching', 'Artifact preview'],
    pricingModel: 'free_open_source',
    pricingDetails: '100% Free and Open-Source',
    freeTierAvailable: true,
    isOpenSource: true,
    license: 'MIT',
    officialUrl: 'https://www.librechat.ai',
    repositoryUrl: 'https://github.com/danny-avila/LibreChat',
    githubOwnerRepo: 'danny-avila/LibreChat',
    supportedPlatforms: ['Docker', 'Linux', 'macOS', 'Windows'],
    strengths: ['MIT licensed', 'Supports local and cloud models', 'Rich artifact side-panel'],
    knownLimitations: ['Requires MongoDB and Node/Docker setup for self-hosting'],
    freeAlternatives: ['open-webui', 'appflowy'],
    lastVerifiedDate: '2026-03-15',
    sourceReferences: ['https://github.com/danny-avila/LibreChat'],
    availabilityStatus: 'verified_active',
  },
  {
    id: 'n8n-workflow',
    name: 'n8n',
    category: 'automation',
    secondaryCategories: ['productivity', 'marketing'],
    summary: 'Source-available workflow automation tool with 400+ integrations, native LangChain AI agent nodes, webhooks, and visual execution debugging.',
    supportedTasks: ['Multi-step workflow automation', 'Webhook triggers', 'AI agent tool chaining', 'Data transformation'],
    pricingModel: 'freemium',
    pricingDetails: 'Free self-hosted Community Edition (Sustainable Use License); paid n8n Cloud plans',
    freeTierAvailable: true,
    isOpenSource: false,
    license: 'Sustainable Use License (Fair-Code)',
    officialUrl: 'https://n8n.io',
    repositoryUrl: 'https://github.com/n8n-io/n8n',
    githubOwnerRepo: 'n8n-io/n8n',
    supportedPlatforms: ['Docker', 'Node.js', 'Cloud'],
    strengths: ['Visual DAG workflow editor', 'Self-hostable for free internal/personal use', 'Step-by-step payload inspection'],
    knownLimitations: ['Sustainable Use License is fair-code (not OSI-approved open source) and restricts commercial reselling'],
    freeAlternatives: ['activepieces'],
    lastVerifiedDate: '2026-03-15',
    sourceReferences: ['https://github.com/n8n-io/n8n', 'https://docs.n8n.io'],
    availabilityStatus: 'verified_active',
  },
  {
    id: 'activepieces',
    name: 'Activepieces',
    category: 'automation',
    secondaryCategories: ['productivity', 'marketing'],
    summary: 'MIT-licensed open-source no-code business & AI workflow automation alternative to Zapier.',
    supportedTasks: ['Automated task pipelines', 'Approval gates', 'Webhook & schedule triggers'],
    pricingModel: 'free_open_source',
    pricingDetails: 'Free MIT-licensed self-hosted core; optional cloud plans',
    freeTierAvailable: true,
    isOpenSource: true,
    license: 'MIT',
    officialUrl: 'https://www.activepieces.com',
    repositoryUrl: 'https://github.com/activepieces/activepieces',
    githubOwnerRepo: 'activepieces/activepieces',
    supportedPlatforms: ['Docker', 'Linux', 'Web'],
    strengths: ['Permissive MIT license on core', 'Clean TypeScript piece SDK'],
    knownLimitations: ['Requires persistent container hosting for 24/7 background triggers'],
    freeAlternatives: ['n8n-workflow'],
    lastVerifiedDate: '2026-03-15',
    sourceReferences: ['https://github.com/activepieces/activepieces'],
    availabilityStatus: 'verified_active',
  },
  {
    id: 'penpot',
    name: 'Penpot',
    category: 'design',
    secondaryCategories: ['website_generation', 'app_development'],
    summary: 'Open-source web-based UI/UX design and prototyping platform built on native web standards (SVG and CSS Grid/Flexbox) as a free alternative to Figma.',
    supportedTasks: ['UI/UX wireframing', 'Interactive prototyping', 'Design token systems', 'CSS Grid layout export'],
    pricingModel: 'free_open_source',
    pricingDetails: '100% Free and Open-Source (cloud & self-hosted)',
    freeTierAvailable: true,
    isOpenSource: true,
    license: 'MPL-2.0',
    officialUrl: 'https://penpot.app',
    repositoryUrl: 'https://github.com/penpot/penpot',
    githubOwnerRepo: 'penpot/penpot',
    supportedPlatforms: ['Web Browser', 'Docker'],
    strengths: ['MPL-2.0 open source', 'Native SVG file format', 'First-class CSS Grid layout support'],
    knownLimitations: ['Smaller third-party plugin marketplace compared to Figma'],
    freeAlternatives: ['excalidraw'],
    lastVerifiedDate: '2026-03-15',
    sourceReferences: ['https://penpot.app', 'https://github.com/penpot/penpot'],
    availabilityStatus: 'verified_active',
  },
  {
    id: 'excalidraw',
    name: 'Excalidraw',
    category: 'design',
    secondaryCategories: ['presentation_creation', 'education'],
    summary: 'Open-source virtual whiteboard for sketching architecture diagrams, wireframes, and visual workflows with Mermaid-to-diagram support.',
    supportedTasks: ['System architecture diagrams', 'Rapid wireframing', 'Mermaid diagram rendering'],
    pricingModel: 'free_open_source',
    pricingDetails: '100% Free and Open-Source',
    freeTierAvailable: true,
    isOpenSource: true,
    license: 'MIT',
    officialUrl: 'https://excalidraw.com',
    repositoryUrl: 'https://github.com/excalidraw/excalidraw',
    githubOwnerRepo: 'excalidraw/excalidraw',
    supportedPlatforms: ['Web Browser', 'npm package'],
    strengths: ['Instant browser startup without account', 'End-to-end encrypted sharing', 'MIT licensed'],
    knownLimitations: ['Low-fidelity sketching rather than pixel-precise UI design'],
    freeAlternatives: ['penpot'],
    lastVerifiedDate: '2026-03-15',
    sourceReferences: ['https://github.com/excalidraw/excalidraw'],
    availabilityStatus: 'verified_active',
  },
  {
    id: 'anki-spaced-repetition',
    name: 'Anki',
    category: 'education',
    secondaryCategories: ['productivity'],
    summary: 'Open-source spaced repetition flashcard program using SM-2 and FSRS scheduling algorithms for long-term memory retention.',
    supportedTasks: ['Spaced repetition flashcards', 'Cloze deletion quizzes', 'Long-term knowledge retention'],
    pricingModel: 'free_open_source',
    pricingDetails: 'Free and open-source on Desktop, Web (AnkiWeb), and Android (AnkiDroid)',
    freeTierAvailable: true,
    isOpenSource: true,
    license: 'AGPL-3.0',
    officialUrl: 'https://apps.ankiweb.net',
    repositoryUrl: 'https://github.com/ankitects/anki',
    githubOwnerRepo: 'ankitects/anki',
    supportedPlatforms: ['macOS', 'Windows', 'Linux', 'Android', 'Web'],
    strengths: ['Proven FSRS and SM-2 retention scheduling', 'Offline deck storage', 'Massive shared deck format support'],
    knownLimitations: ['iOS companion app is paid whereas desktop/Android/Web are free'],
    freeAlternatives: ['quarto-publishing'],
    lastVerifiedDate: '2026-03-15',
    sourceReferences: ['https://github.com/ankitects/anki', 'https://apps.ankiweb.net'],
    availabilityStatus: 'verified_active',
  },
  {
    id: 'quantconnect-lean',
    name: 'QuantConnect LEAN',
    category: 'finance',
    secondaryCategories: ['data_analysis', 'coding'],
    summary: 'Apache-2.0 open-source algorithmic trading and quantitative financial research engine supporting equities, forex, options, crypto, and futures backtesting.',
    supportedTasks: ['Quantitative strategy backtesting', 'Technical indicator modeling', 'Portfolio risk analytics'],
    pricingModel: 'free_open_source',
    pricingDetails: '100% Free Open-Source Engine (Apache-2.0); optional paid cloud compute nodes',
    freeTierAvailable: true,
    isOpenSource: true,
    license: 'Apache-2.0',
    officialUrl: 'https://www.lean.io',
    repositoryUrl: 'https://github.com/QuantConnect/Lean',
    githubOwnerRepo: 'QuantConnect/Lean',
    supportedPlatforms: ['Docker', 'Linux', 'macOS', 'Windows (.NET / Python)'],
    strengths: ['Permissive Apache-2.0 license', 'Institutional-grade event-driven backtester', 'Multi-asset support'],
    knownLimitations: ['Requires historical market data files for local backtesting'],
    freeAlternatives: ['jesse-trading'],
    lastVerifiedDate: '2026-03-15',
    sourceReferences: ['https://github.com/QuantConnect/Lean'],
    availabilityStatus: 'verified_active',
  },
  {
    id: 'jesse-trading',
    name: 'Jesse',
    category: 'finance',
    secondaryCategories: ['data_analysis'],
    summary: 'MIT-licensed open-source quantitative crypto research and strategy backtesting framework written in Python.',
    supportedTasks: ['Strategy backtesting', 'Technical indicator evaluation', 'Walk-forward optimization'],
    pricingModel: 'free_open_source',
    pricingDetails: '100% Free and Open-Source (MIT License)',
    freeTierAvailable: true,
    isOpenSource: true,
    license: 'MIT',
    officialUrl: 'https://jesse.trade',
    repositoryUrl: 'https://github.com/jesse-ai/jesse',
    githubOwnerRepo: 'jesse-ai/jesse',
    supportedPlatforms: ['Docker', 'Python (Linux, macOS, Windows)'],
    strengths: ['Permissive MIT license', 'Look-ahead bias prevention in backtests', 'Built-in technical indicator library'],
    knownLimitations: ['Focused on crypto candle time-series rather than multi-asset equities'],
    freeAlternatives: ['quantconnect-lean'],
    lastVerifiedDate: '2026-03-15',
    sourceReferences: ['https://github.com/jesse-ai/jesse'],
    availabilityStatus: 'verified_active',
  },
  {
    id: 'duckdb-analytics',
    name: 'DuckDB',
    category: 'data_analysis',
    secondaryCategories: ['research', 'finance', 'coding'],
    summary: 'Fast in-process analytical SQL database management system capable of querying CSV, Parquet, and JSON datasets directly in local memory or WebAssembly.',
    supportedTasks: ['In-process OLAP SQL queries', 'Parquet/CSV exploration', 'Local financial & scientific data analysis'],
    pricingModel: 'free_open_source',
    pricingDetails: '100% Free and Open-Source',
    freeTierAvailable: true,
    isOpenSource: true,
    license: 'MIT',
    officialUrl: 'https://duckdb.org',
    repositoryUrl: 'https://github.com/duckdb/duckdb',
    githubOwnerRepo: 'duckdb/duckdb',
    supportedPlatforms: ['macOS', 'Linux', 'Windows', 'WebAssembly', 'Python', 'Node.js'],
    strengths: ['Zero external database server setup', 'Runs in browser via DuckDB-Wasm', 'Permissive MIT license'],
    knownLimitations: ['Designed for analytical workloads rather than high-concurrency transactional writes'],
    freeAlternatives: ['quarto-publishing'],
    lastVerifiedDate: '2026-03-15',
    sourceReferences: ['https://duckdb.org', 'https://github.com/duckdb/duckdb'],
    availabilityStatus: 'verified_active',
  },
];

// ============================================================================
// PERSISTENT CALLER-SCOPED STUDIO STATE STORE
// ============================================================================

interface PersistedStudioState {
  schemaVersion: 1;
  toolVotes: Record<string, CommunityToolVote[]>;
  toolReviews: Record<string, CommunityToolReview[]>;
  creativeProjectsByCaller: Record<string, CreativeProjectRecord[]>;
  memoryPalacesByCaller: Record<string, MemoryPalaceRecord[]>;
  flashcardsByCaller: Record<string, SpacedRepetitionCard[]>;
  skillChallengesByCaller: Record<string, SkillLearningChallengeRecord[]>;
  habitsByCaller: Record<string, HabitTrackerRecord[]>;
  paperTradingByCaller: Record<string, PaperTradingAccountState>;
}

export interface CreativeProjectRevision {
  revisionNumber: number;
  createdAt: number;
  summary: string;
  html: string;
  css: string;
  javascript: string;
  combinedSandboxHtml: string;
  diffSummary: {
    addedLines: number;
    removedLines: number;
    changedSummary: string;
  };
}

export interface CreativeProjectRecord {
  projectId: string;
  ownerKey: string;
  title: string;
  studioKind: 'marketing' | 'development' | 'visual';
  projectType: string;
  targetStack: string;
  architectureSummary: string;
  componentBreakdown: string[];
  securityChecklist: string[];
  accessibilityNotes: string[];
  revisions: CreativeProjectRevision[];
  updatedAt: number;
}

export interface BrandProfileExtraction {
  brandName: string;
  sourceUrl?: string;
  extractionMethod: 'approved_public_url_fetch' | 'manual_brand_brief';
  title: string;
  description: string;
  extractedColorsHex: string[];
  inferredTone: string;
  targetAudience: string;
  messagingPillars: string[];
  retrievedAt: string;
}

export type MarketingAssetFormat =
  | 'instagram_post'
  | 'short_video_script'
  | 'youtube_description'
  | 'linkedin_post'
  | 'ad_copy'
  | 'marketing_email'
  | 'content_calendar';

export const MARKETING_ASSET_FORMATS: readonly MarketingAssetFormat[] = [
  'instagram_post',
  'short_video_script',
  'youtube_description',
  'linkedin_post',
  'ad_copy',
  'marketing_email',
  'content_calendar',
];

export interface GeneratedMarketingAsset {
  format: MarketingAssetFormat;
  title: string;
  headline: string;
  body: string;
  callToAction: string;
  channels: string[];
  characterCount: number;
}

export interface VisualStudioBoard {
  boardId: string;
  title: string;
  creativeDirection: string;
  aspectRatio: string;
  stylePreset: string;
  colorPalette: Array<{ hex: string; name: string; usageRole: string }>;
  typographyPairing: {
    headingFont: string;
    bodyFont: string;
    monospaceFont: string;
    rationale: string;
  };
  compositionGrid: string[];
  lightingAndTextureNotes: string[];
  structuredImagePrompts: Array<{
    targetUse: string;
    promptText: string;
    negativePromptHints: string;
    processingMode: 'local_svg_specification' | 'external_model_prompt_ready';
  }>;
  createdAt: string;
}

export interface AutomationWorkflowBlueprint {
  workflowId: string;
  taskId: string;
  threadId: string;
  name: string;
  description: string;
  trigger: {
    type: 'manual' | 'scheduled_recurring_blueprint' | 'document_analysis';
    scheduleExpression?: string;
    canExecuteImmediatelyOnDemand: boolean;
    backgroundExecutionStatus: 'on_demand_only_no_24x7_daemon';
    honestExecutionNotice: string;
  };
  steps: Array<{
    stepId: string;
    title: string;
    description: string;
    actionType: string;
    riskLevel: string;
    requiresApproval: boolean;
    status: string;
    dependsOn: string[];
  }>;
  dependencies: Array<{ fromStepId: string; toStepId: string }>;
  inputs: string[];
  outputs: string[];
  requiredPermissions: string[];
  riskClassification: 'low' | 'medium' | 'high' | 'critical';
  executionStatus: string;
  checkpoints: Array<{
    stepId: string;
    status: string;
    updatedAt: number;
    hasOutput: boolean;
  }>;
  failureInfo: Array<{
    stepId: string;
    error: string;
  }>;
  auditHistory: Array<{
    timestamp: number;
    event: string;
    stepId?: string;
    details: string;
  }>;
  taskPlan: TaskPlan;
}

export interface MemoryPalaceLocus {
  locusId: string;
  locationLabel: string;
  targetConcept: string;
  sensoryAssociation: string;
  recallCue: string;
}

export interface MemoryPalaceRecord {
  palaceId: string;
  ownerKey: string;
  title: string;
  topic: string;
  loci: MemoryPalaceLocus[];
  lastScorePct: number | null;
  attemptsCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface SpacedRepetitionCard {
  cardId: string;
  ownerKey: string;
  deckTopic: string;
  frontPrompt: string;
  backAnswer: string;
  easinessFactor: number;
  intervalDays: number;
  repetitions: number;
  nextDueAt: number;
  lastReviewedAt: number | null;
}

export interface SkillLearningChallengeRecord {
  challengeId: string;
  ownerKey: string;
  skillName: string;
  currentLevel: string;
  weeklyHoursAvailable: number;
  learningGoal: string;
  learningObjectives: string[];
  requiredSubSkills: string[];
  exerciseSequence: Array<{
    phase: number;
    title: string;
    practiceTask: string;
    approximateHours: string;
    deliverable: string;
  }>;
  approximatePracticeHoursRange: string;
  honestPracticeDisclaimer: string;
  progressMilestones: string[];
  selfAssessmentPrompts: string[];
  createdAt: number;
}

export interface HabitTrackerRecord {
  habitId: string;
  ownerKey: string;
  name: string;
  category: 'learning' | 'memory' | 'mindfulness' | 'deep_work';
  targetFrequency: 'daily' | 'weekdays' | 'weekly';
  currentStreakDays: number;
  longestStreakDays: number;
  completedDatesIso: string[];
  lastCheckInAt: number | null;
}

export interface OpenSourceTradingEngineAudit {
  id: string;
  name: string;
  language: string;
  licenseSpdx: string;
  copyleftOrCommercialRestrictions: string;
  embeddedInUltron: boolean;
  architectureSummary: string;
  supportedCapabilities: string[];
  securityAndOperationalRisks: string[];
  officialRepository: string;
}

export const OPEN_SOURCE_TRADING_ENGINES: readonly OpenSourceTradingEngineAudit[] = [
  {
    id: 'freqtrade',
    name: 'Freqtrade',
    language: 'Python',
    licenseSpdx: 'GPL-3.0-only',
    copyleftOrCommercialRestrictions:
      'Strong copyleft (GPLv3). Derivative works distributed or linked directly must be licensed under GPLv3. NOT embedded in ULTRON AI to preserve clean license boundaries.',
    embeddedInUltron: false,
    architectureSummary: 'Python event/candle loop using CCXT exchange connectors, pandas/TA-Lib indicators, and SQLite trade persistence.',
    supportedCapabilities: ['Historical candle backtesting', 'Dry-run simulation', 'Hyperopt parameter tuning'],
    securityAndOperationalRisks: ['Live exchange API keys carry direct financial loss risk if exposed', 'Strategy overfitting during hyperopt'],
    officialRepository: 'https://github.com/freqtrade/freqtrade',
  },
  {
    id: 'hummingbot',
    name: 'Hummingbot',
    language: 'Python / Cython',
    licenseSpdx: 'Apache-2.0',
    copyleftOrCommercialRestrictions:
      'Permissive Apache-2.0 license allowing commercial and closed/open integration with attribution and patent grant.',
    embeddedInUltron: false,
    architectureSummary: 'Asynchronous market-making and arbitrage client with modular order-book connectors.',
    supportedCapabilities: ['Order-book market making', 'Cross-exchange spread analysis', 'Paper trading mode'],
    securityAndOperationalRisks: ['Requires high-frequency WebSocket state synchronization', 'Inventory and maker/taker fee drag'],
    officialRepository: 'https://github.com/hummingbot/hummingbot',
  },
  {
    id: 'quantconnect-lean',
    name: 'QuantConnect LEAN',
    language: 'C# (.NET) / Python',
    licenseSpdx: 'Apache-2.0',
    copyleftOrCommercialRestrictions:
      'Permissive Apache-2.0 license. Clean architectural reference for modular indicator pipelines, portfolio accounting, and slippage modeling.',
    embeddedInUltron: false,
    architectureSummary: 'Institutional modular algorithm framework separating DataFeeds, Alpha/Signal generation, Portfolio Construction, Risk Management, and Execution/Slippage models.',
    supportedCapabilities: ['Multi-asset event-driven backtesting', 'Fee & slippage modeling', 'Sharpe & drawdown risk reporting'],
    securityAndOperationalRisks: ['Requires validated historical data hygiene (split/dividend adjustments) to avoid inaccurate backtests'],
    officialRepository: 'https://github.com/QuantConnect/Lean',
  },
  {
    id: 'jesse',
    name: 'Jesse',
    language: 'Python',
    licenseSpdx: 'MIT',
    copyleftOrCommercialRestrictions:
      'Permissive MIT license with minimal restrictions (retain copyright notice).',
    embeddedInUltron: false,
    architectureSummary: 'Research-focused candle backtester enforcing strict look-ahead bias prevention on multi-timeframe series.',
    supportedCapabilities: ['Candle-based strategy simulation', 'Technical indicators', 'Risk-per-trade position sizing'],
    securityAndOperationalRisks: ['Look-ahead bias if custom indicators reference unclosed candles'],
    officialRepository: 'https://github.com/jesse-ai/jesse',
  },
];

export interface OhlcvCandle {
  timestamp: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface PaperTradingPosition {
  symbol: string;
  quantity: number;
  averageEntryPrice: number;
  lastMarkedPrice: number;
  unrealizedPnlUsd: number;
}

export interface PaperTradingTransaction {
  transactionId: string;
  timestamp: number;
  symbol: string;
  side: 'buy' | 'sell';
  quantity: number;
  requestedPrice: number;
  executedPriceWithSlippage: number;
  feePaidUsd: number;
  slippageBps: number;
  feeBps: number;
  realizedPnlUsd: number;
  simulationTag: '[SIMULATION / PAPER TRADING ONLY]';
}

export interface PaperTradingAccountState {
  ownerKey: string;
  simulationBanner: '[SIMULATION / PAPER TRADING ONLY — NO REAL FUNDS OR LIVE ORDERS]';
  liveTradingAllowed: false;
  initialVirtualBalanceUsd: number;
  cashBalanceUsd: number;
  positions: Record<string, PaperTradingPosition>;
  transactions: PaperTradingTransaction[];
  totalRealizedPnlUsd: number;
  totalFeesPaidUsd: number;
  updatedAt: number;
}

function getDefaultStudioStatePath(): string {
  const envOverride = (process.env.ULTRON_STUDIO_STATE_FILE || '').trim();
  if (envOverride) {
    return path.resolve(envOverride);
  }
  return path.resolve(process.cwd(), 'data', 'studio-state.json');
}

function createEmptyStudioState(): PersistedStudioState {
  return {
    schemaVersion: 1,
    toolVotes: {},
    toolReviews: {},
    creativeProjectsByCaller: {},
    memoryPalacesByCaller: {},
    flashcardsByCaller: {},
    skillChallengesByCaller: {},
    habitsByCaller: {},
    paperTradingByCaller: {},
  };
}

let inMemoryStudioState: PersistedStudioState | null = null;
let loadedStudioStatePath: string | null = null;

function loadStudioState(): PersistedStudioState {
  const filePath = getDefaultStudioStatePath();
  if (inMemoryStudioState && loadedStudioStatePath === filePath) {
    return inMemoryStudioState;
  }
  loadedStudioStatePath = filePath;
  try {
    if (fs.existsSync(filePath)) {
      const raw = fs.readFileSync(filePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<PersistedStudioState>;
      if (parsed && parsed.schemaVersion === 1) {
        inMemoryStudioState = {
          schemaVersion: 1,
          toolVotes: parsed.toolVotes && typeof parsed.toolVotes === 'object' ? parsed.toolVotes : {},
          toolReviews: parsed.toolReviews && typeof parsed.toolReviews === 'object' ? parsed.toolReviews : {},
          creativeProjectsByCaller:
            parsed.creativeProjectsByCaller && typeof parsed.creativeProjectsByCaller === 'object'
              ? parsed.creativeProjectsByCaller
              : {},
          memoryPalacesByCaller:
            parsed.memoryPalacesByCaller && typeof parsed.memoryPalacesByCaller === 'object'
              ? parsed.memoryPalacesByCaller
              : {},
          flashcardsByCaller:
            parsed.flashcardsByCaller && typeof parsed.flashcardsByCaller === 'object'
              ? parsed.flashcardsByCaller
              : {},
          skillChallengesByCaller:
            parsed.skillChallengesByCaller && typeof parsed.skillChallengesByCaller === 'object'
              ? parsed.skillChallengesByCaller
              : {},
          habitsByCaller:
            parsed.habitsByCaller && typeof parsed.habitsByCaller === 'object'
              ? parsed.habitsByCaller
              : {},
          paperTradingByCaller:
            parsed.paperTradingByCaller && typeof parsed.paperTradingByCaller === 'object'
              ? parsed.paperTradingByCaller
              : {},
        };
        return inMemoryStudioState;
      }
    }
  } catch {
    // Fall back to fresh state if file is unreadable
  }
  inMemoryStudioState = createEmptyStudioState();
  return inMemoryStudioState;
}

function persistStudioState(state: PersistedStudioState): void {
  const filePath = getDefaultStudioStatePath();
  inMemoryStudioState = state;
  loadedStudioStatePath = filePath;
  try {
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2), 'utf8');
    fs.renameSync(tmpPath, filePath);
  } catch {
    // Keep in-memory state authoritative if container filesystem is read-only
  }
}

export function resetStudioStateForTesting(): void {
  inMemoryStudioState = createEmptyStudioState();
  const filePath = getDefaultStudioStatePath();
  loadedStudioStatePath = filePath;
  try {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch {
    // ignore cleanup error
  }
  githubRepoCache.clear();
}

function hashCallerIdentity(callerKey: string): string {
  return crypto.createHash('sha256').update(`ultron-studio:${callerKey}`).digest('hex').slice(0, 16);
}

// ============================================================================
// AI TOOLS DISCOVERY SEARCH, RECOMMENDATION, VOTING & GITHUB INTELLIGENCE
// ============================================================================

const TIER_TO_NUMERIC: Record<AiToolTier, number> = {
  S: 5,
  A: 4,
  B: 3,
  C: 2,
  D: 1,
};

function numericScoreToTier(score: number): AiToolTier {
  if (score >= 4.5) return 'S';
  if (score >= 3.5) return 'A';
  if (score >= 2.5) return 'B';
  if (score >= 1.5) return 'C';
  return 'D';
}

export function getToolCommunityRanking(toolId: string): ToolCommunityRankingSummary {
  const state = loadStudioState();
  const votes = state.toolVotes[toolId] || [];
  const allReviews = state.toolReviews[toolId] || [];
  const approvedReviews = allReviews.filter((r) => r.moderationStatus === 'approved');

  const tierBreakdown: Record<AiToolTier, number> = { S: 0, A: 0, B: 0, C: 0, D: 0 };
  let sumScores = 0;
  for (const v of votes) {
    if (tierBreakdown[v.tier] !== undefined) {
      tierBreakdown[v.tier] += 1;
      sumScores += v.numericScore;
    }
  }

  const voteCount = votes.length;
  const averageScore = voteCount > 0 ? Number((sumScores / voteCount).toFixed(2)) : null;
  const communityTier: AiToolTier | 'UNRANKED' =
    averageScore !== null ? numericScoreToTier(averageScore) : 'UNRANKED';

  const reviewCount = approvedReviews.length;
  const averageReviewRating =
    reviewCount > 0
      ? Number(
          (
            approvedReviews.reduce((acc, r) => acc + r.rating, 0) / reviewCount
          ).toFixed(2),
        )
      : null;

  return {
    toolId,
    voteCount,
    reviewCount,
    unranked: voteCount === 0,
    communityTier,
    averageScore,
    averageReviewRating,
    tierBreakdown,
    calculationMethodology:
      'One vote per authenticated/session caller per tool. Tier weights: S=5.0, A=4.0, B=3.0, C=2.0, D=1.0. Tools with 0 user votes remain explicitly UNRANKED (never pre-seeded with fabricated ratings).',
    reviews: approvedReviews.slice(-25),
  };
}

export interface AiToolSearchInput {
  query?: string;
  category?: string;
  pricingFilter?: 'all' | 'free_only' | 'open_source_only' | 'freemium_or_free';
  platform?: string;
  requireFreeAlternativeForPaid?: boolean;
}

export interface RecommendedAiToolResult {
  tool: VerifiedAiToolEntry;
  suitabilityScore: number;
  suitabilityExplanation: string;
  matchedCriteria: string[];
  recommendedFreeAlternatives: Array<{
    id: string;
    name: string;
    license: string;
    officialUrl: string;
    pricingDetails: string;
  }>;
  communityRanking: ToolCommunityRankingSummary;
}

export function searchAndRecommendAiTools(input: AiToolSearchInput = {}): {
  totalMatched: number;
  categoriesAvailable: readonly AiToolCategory[];
  results: RecommendedAiToolResult[];
  honestRankingDisclosure: string;
} {
  const rawQuery = (input.query || '').trim().toLowerCase();
  const queryTokens = rawQuery
    .split(/[^a-z0-9_.-]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2);

  const categoryFilter =
    input.category && AI_TOOL_CATEGORIES.includes(input.category as AiToolCategory)
      ? (input.category as AiToolCategory)
      : null;
  const pricingFilter = input.pricingFilter || 'all';
  const platformFilter = (input.platform || '').trim().toLowerCase();

  const toolById = new Map<string, VerifiedAiToolEntry>(
    VERIFIED_AI_TOOLS_CATALOG.map((t) => [t.id, t]),
  );

  const results: RecommendedAiToolResult[] = [];

  for (const tool of VERIFIED_AI_TOOLS_CATALOG) {
    if (
      categoryFilter &&
      tool.category !== categoryFilter &&
      !tool.secondaryCategories.includes(categoryFilter)
    ) {
      continue;
    }

    if (pricingFilter === 'free_only' && tool.pricingModel !== 'free_open_source') {
      continue;
    }
    if (pricingFilter === 'open_source_only' && !tool.isOpenSource) {
      continue;
    }
    if (
      pricingFilter === 'freemium_or_free' &&
      !tool.freeTierAvailable &&
      tool.pricingModel !== 'free_open_source'
    ) {
      continue;
    }

    if (
      platformFilter &&
      !tool.supportedPlatforms.some((p) => p.toLowerCase().includes(platformFilter))
    ) {
      continue;
    }

    const matchedCriteria: string[] = [];
    let suitabilityScore = 50;

    if (categoryFilter) {
      if (tool.category === categoryFilter) {
        suitabilityScore += 22;
        matchedCriteria.push(`Primary category match (${categoryFilter.replace(/_/g, ' ')})`);
      } else {
        suitabilityScore += 12;
        matchedCriteria.push(`Secondary category support (${categoryFilter.replace(/_/g, ' ')})`);
      }
    }

    if (queryTokens.length > 0) {
      const searchableHaystack = [
        tool.name,
        tool.category,
        ...tool.secondaryCategories,
        tool.summary,
        ...tool.supportedTasks,
        ...tool.strengths,
        tool.license,
      ]
        .join(' ')
        .toLowerCase();

      let tokenHits = 0;
      for (const tok of queryTokens) {
        if (searchableHaystack.includes(tok)) {
          tokenHits += 1;
        }
      }

      if (tokenHits === 0) {
        continue;
      }

      suitabilityScore += Math.min(35, tokenHits * 12);
      matchedCriteria.push(`Matched ${tokenHits}/${queryTokens.length} task keywords`);
    }

    if (tool.isOpenSource && tool.pricingModel === 'free_open_source') {
      suitabilityScore += 10;
      matchedCriteria.push(`Free & Open-Source (${tool.license})`);
    } else if (tool.freeTierAvailable) {
      suitabilityScore += 4;
      matchedCriteria.push('Free tier available');
    }

    const freeAlts = tool.freeAlternatives
      .map((altId) => toolById.get(altId))
      .filter((alt): alt is VerifiedAiToolEntry => Boolean(alt))
      .map((alt) => ({
        id: alt.id,
        name: alt.name,
        license: alt.license,
        officialUrl: alt.officialUrl,
        pricingDetails: alt.pricingDetails,
      }));

    const explanationParts: string[] = [
      `${tool.name} is recommended for ${tool.supportedTasks.slice(0, 2).join(' and ')}`,
    ];
    if (tool.isOpenSource) {
      explanationParts.push(`licensed under ${tool.license} with zero recurring software fees`);
    } else {
      explanationParts.push(
        `offered as a ${tool.pricingModel} product (${tool.pricingDetails})`,
      );
    }
    if (tool.knownLimitations.length > 0) {
      explanationParts.push(`Trade-off to note: ${tool.knownLimitations[0]}`);
    }

    results.push({
      tool,
      suitabilityScore: Math.min(100, suitabilityScore),
      suitabilityExplanation: `${explanationParts.join('; ')}.`,
      matchedCriteria,
      recommendedFreeAlternatives: freeAlts,
      communityRanking: getToolCommunityRanking(tool.id),
    });
  }

  results.sort((a, b) => b.suitabilityScore - a.suitabilityScore || a.tool.name.localeCompare(b.tool.name));

  return {
    totalMatched: results.length,
    categoriesAvailable: AI_TOOL_CATEGORIES,
    results,
    honestRankingDisclosure:
      'Recommendations are scored deterministically by task keyword match, category fit, platform compatibility, and verified open-source licensing. Community tiers reflect only real caller-submitted votes.',
  };
}

export function submitToolTierVote(params: {
  callerKey: string;
  toolId: string;
  tier: string;
  rationale?: string;
}): ToolCommunityRankingSummary {
  const callerKey = (params.callerKey || '').trim();
  if (!callerKey) {
    throw new StudioValidationError('Authenticated or session caller key is required to vote.', 401, 'CALLER_REQUIRED');
  }

  const tool = VERIFIED_AI_TOOLS_CATALOG.find((t) => t.id === params.toolId);
  if (!tool) {
    throw new StudioValidationError(`Unknown AI tool ID "${params.toolId}".`, 404, 'TOOL_NOT_FOUND');
  }

  const normalizedTier = (params.tier || '').trim().toUpperCase() as AiToolTier;
  if (!['S', 'A', 'B', 'C', 'D'].includes(normalizedTier)) {
    throw new StudioValidationError('Tier vote must be one of S, A, B, C, or D.', 400, 'INVALID_TIER');
  }

  const rationale = typeof params.rationale === 'string' ? params.rationale.trim().slice(0, 400) : undefined;
  if (rationale && /<script\b|javascript:/i.test(rationale)) {
    throw new StudioValidationError('Vote rationale contains disallowed script markup.', 400, 'UNSAFE_VOTE_CONTENT');
  }

  const state = loadStudioState();
  const callerHash = hashCallerIdentity(callerKey);
  const existingVotes = state.toolVotes[tool.id] ? [...state.toolVotes[tool.id]] : [];
  const existingIdx = existingVotes.findIndex((v) => v.callerHash === callerHash);

  const voteEntry: CommunityToolVote = {
    callerHash,
    toolId: tool.id,
    tier: normalizedTier,
    numericScore: TIER_TO_NUMERIC[normalizedTier],
    ...(rationale ? { rationale } : {}),
    updatedAt: Date.now(),
  };

  if (existingIdx >= 0) {
    existingVotes[existingIdx] = voteEntry;
  } else {
    existingVotes.push(voteEntry);
  }

  state.toolVotes[tool.id] = existingVotes;
  persistStudioState(state);
  return getToolCommunityRanking(tool.id);
}

export function submitToolReview(params: {
  callerKey: string;
  toolId: string;
  rating: number;
  pros?: string;
  cons?: string;
  useCase?: string;
  body: string;
}): {
  review: CommunityToolReview;
  ranking: ToolCommunityRankingSummary;
} {
  const callerKey = (params.callerKey || '').trim();
  if (!callerKey) {
    throw new StudioValidationError('Caller identity is required to submit a review.', 401, 'CALLER_REQUIRED');
  }

  const tool = VERIFIED_AI_TOOLS_CATALOG.find((t) => t.id === params.toolId);
  if (!tool) {
    throw new StudioValidationError(`Unknown AI tool ID "${params.toolId}".`, 404, 'TOOL_NOT_FOUND');
  }

  const rating = Number(params.rating);
  if (!Number.isFinite(rating) || rating < 1 || rating > 5) {
    throw new StudioValidationError('Review rating must be a number between 1 and 5.', 400, 'INVALID_RATING');
  }

  const cleanText = (val: unknown, maxLen: number): string =>
    typeof val === 'string'
      ? val
          .replace(/<[^>]*>/g, '')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, maxLen)
      : '';

  const body = cleanText(params.body, 1200);
  const pros = cleanText(params.pros, 300);
  const cons = cleanText(params.cons, 300);
  const useCase = cleanText(params.useCase, 200);

  if (body.length < 10) {
    throw new StudioValidationError('Review body must be at least 10 characters long.', 400, 'REVIEW_TOO_SHORT');
  }

  const combinedText = `${pros} ${cons} ${useCase} ${body}`;
  const injectionWarnings = analyzeSkillInjectionRisk(combinedText);
  const urlMatches = combinedText.match(/https?:\/\//gi) || [];
  const moderationNotes: string[] = [...injectionWarnings];
  if (urlMatches.length > 1) {
    moderationNotes.push('Contains multiple external links (potential spam)');
  }
  if (/(?:buy cheap|crypto airdrop|casino|whatsapp me)/i.test(combinedText)) {
    moderationNotes.push('Matched promotional spam pattern');
  }

  const state = loadStudioState();
  const callerHash = hashCallerIdentity(callerKey);
  const existingReviews = state.toolReviews[tool.id] ? [...state.toolReviews[tool.id]] : [];

  // Abuse prevention: limit to 1 review per caller per tool (updates existing review)
  const existingIdx = existingReviews.findIndex((r) => r.callerHash === callerHash);
  const review: CommunityToolReview = {
    reviewId: existingIdx >= 0 ? existingReviews[existingIdx].reviewId : `rev_${crypto.randomBytes(6).toString('hex')}`,
    callerHash,
    toolId: tool.id,
    rating: Math.round(rating * 10) / 10,
    pros: pros || 'Not specified',
    cons: cons || 'Not specified',
    useCase: useCase || 'General usage',
    body,
    moderationStatus: moderationNotes.length === 0 ? 'approved' : 'flagged_for_review',
    moderationNotes,
    createdAt: Date.now(),
  };

  if (existingIdx >= 0) {
    existingReviews[existingIdx] = review;
  } else {
    existingReviews.push(review);
  }

  state.toolReviews[tool.id] = existingReviews;
  persistStudioState(state);

  return {
    review,
    ranking: getToolCommunityRanking(tool.id),
  };
}

const githubRepoCache = new BoundedTtlCache<string, GitHubRepoIntelligence>({
  maxEntries: 120,
  defaultTtlMs: 15 * 60_000,
});

export async function fetchGitHubRepoIntelligence(
  ownerRepoInput: string,
  options?: {
    fetchImpl?: typeof fetch;
    signal?: AbortSignal;
  },
): Promise<GitHubRepoIntelligence> {
  const cleaned = (ownerRepoInput || '')
    .trim()
    .replace(/^https?:\/\/github\.com\//i, '')
    .replace(/\/+$/, '');
  const parts = cleaned.split('/');
  if (
    parts.length !== 2 ||
    !/^[A-Za-z0-9_.-]{1,100}$/.test(parts[0]) ||
    !/^[A-Za-z0-9_.-]{1,100}$/.test(parts[1])
  ) {
    throw new StudioValidationError(
      'Repository must be in valid "owner/repo" format (alphanumeric, hyphens, underscores, dots).',
      400,
      'INVALID_GITHUB_REPO',
    );
  }

  const normalizedKey = `${parts[0].toLowerCase()}/${parts[1].toLowerCase()}`;
  const cached = githubRepoCache.get(normalizedKey);
  if (cached) {
    return cached;
  }

  const catalogMatch = VERIFIED_AI_TOOLS_CATALOG.find(
    (t) => t.githubOwnerRepo?.toLowerCase() === normalizedKey,
  );
  const fetchFn = options?.fetchImpl ?? ((...args: Parameters<typeof fetch>) => globalThis.fetch(...args));
  const apiUrl = `https://api.github.com/repos/${encodeURIComponent(parts[0])}/${encodeURIComponent(parts[1])}`;
  const qualityDisclaimer =
    'GitHub stars and fork counts reflect public visibility and community interest, not audited software security, license compatibility, or fitness for your workload.';

  try {
    const response = await fetchFn(apiUrl, {
      method: 'GET',
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'UltronAI-DiscoveryStudio/1.0',
      },
      signal: options?.signal,
    });

    if (response.ok) {
      const data = (await response.json()) as Record<string, unknown>;
      const licenseObj =
        data.license && typeof data.license === 'object'
          ? (data.license as Record<string, unknown>)
          : null;
      const info: GitHubRepoIntelligence = {
        ownerRepo: typeof data.full_name === 'string' ? data.full_name : `${parts[0]}/${parts[1]}`,
        htmlUrl:
          typeof data.html_url === 'string'
            ? data.html_url
            : `https://github.com/${parts[0]}/${parts[1]}`,
        description:
          typeof data.description === 'string'
            ? data.description
            : catalogMatch?.summary || 'No description provided.',
        stars: typeof data.stargazers_count === 'number' ? data.stargazers_count : null,
        forks: typeof data.forks_count === 'number' ? data.forks_count : null,
        openIssues: typeof data.open_issues_count === 'number' ? data.open_issues_count : null,
        licenseSpdx:
          typeof licenseObj?.spdx_id === 'string'
            ? licenseObj.spdx_id
            : catalogMatch?.license || 'Unverified',
        lastPushedAt: typeof data.pushed_at === 'string' ? data.pushed_at : null,
        archived: data.archived === true,
        defaultBranch: typeof data.default_branch === 'string' ? data.default_branch : 'main',
        fetchedAt: new Date().toISOString(),
        source: 'github_rest_api',
        qualityDisclaimer,
      };
      githubRepoCache.set(normalizedKey, info);
      return info;
    }
  } catch {
    // Fall through to verified catalog fallback when offline or rate-limited by GitHub API
  }

  if (catalogMatch) {
    const fallback: GitHubRepoIntelligence = {
      ownerRepo: catalogMatch.githubOwnerRepo || `${parts[0]}/${parts[1]}`,
      htmlUrl: catalogMatch.repositoryUrl || `https://github.com/${parts[0]}/${parts[1]}`,
      description: catalogMatch.summary,
      stars: null,
      forks: null,
      openIssues: null,
      licenseSpdx: catalogMatch.license,
      lastPushedAt: catalogMatch.lastVerifiedDate,
      archived: false,
      defaultBranch: 'main',
      fetchedAt: new Date().toISOString(),
      source: 'catalog_snapshot_fallback',
      qualityDisclaimer,
    };
    githubRepoCache.set(normalizedKey, fallback, 60_000);
    return fallback;
  }

  throw new StudioValidationError(
    `Unable to retrieve live GitHub metadata for "${parts[0]}/${parts[1]}" (repository not found or GitHub API rate limit reached).`,
    502,
    'GITHUB_REPO_UNAVAILABLE',
  );
}

// ============================================================================
// 2. CREATIVE STUDIO (SECTION 6: MARKETING, DEVELOPMENT & VISUAL STUDIOS)
// ============================================================================

export async function extractApprovedBrandProfile(params: {
  callerKey: string;
  brandName?: string;
  url?: string;
  userApprovedExternalFetch?: boolean;
  manualBrandNotes?: string;
  targetAudienceHint?: string;
  fetchTextFn?: typeof safeFetchText;
  signal?: AbortSignal;
}): Promise<BrandProfileExtraction> {
  const url = typeof params.url === 'string' ? params.url.trim() : '';
  const manualNotes = typeof params.manualBrandNotes === 'string' ? params.manualBrandNotes.trim() : '';
  const brandNameInput = typeof params.brandName === 'string' ? params.brandName.trim() : '';

  if (url) {
    if (params.userApprovedExternalFetch !== true) {
      throw new StudioValidationError(
        'Explicit user approval (userApprovedExternalFetch: true) is required before ULTRON fetches any external brand website URL.',
        403,
        'EXTERNAL_FETCH_APPROVAL_REQUIRED',
      );
    }

    const fetchFn = params.fetchTextFn ?? safeFetchText;
    const { text, finalUrl } = await fetchFn(url, {
      githubOnly: false,
      signal: params.signal,
      timeoutMs: 10_000,
    });

    const hexMatches = Array.from(
      new Set((text.match(/#[0-9a-fA-F]{6}\b/g) || []).map((h) => h.toUpperCase())),
    ).slice(0, 6);
    const parsedHtml = stripHtmlToCleanText(text);
    const cleanBody = parsedHtml.content.slice(0, 4000);
    const hostname = new URL(finalUrl).hostname.replace(/^www\./i, '');
    const resolvedBrandName =
      brandNameInput || (parsedHtml.title ? parsedHtml.title.split(/[|\-–—]/)[0].trim() : hostname);

    const inferredTone = /enterprise|security|compliance|infrastructure|platform/i.test(cleanBody)
      ? 'Authoritative, technical, and trust-focused'
      : /creative|design|studio|art|craft/i.test(cleanBody)
        ? 'Expressive, design-forward, and inspiring'
        : 'Clear, modern, and solution-oriented';

    const sentences = cleanBody
      .split(/[.!?]\s+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 25 && s.length <= 160)
      .slice(0, 4);

    return {
      brandName: resolvedBrandName.slice(0, 80),
      sourceUrl: finalUrl,
      extractionMethod: 'approved_public_url_fetch',
      title: parsedHtml.title || resolvedBrandName,
      description:
        parsedHtml.description ||
        sentences[0] ||
        `Public web profile extracted from ${hostname}.`,
      extractedColorsHex:
        hexMatches.length > 0 ? hexMatches : ['#0F172A', '#2563EB', '#10B981', '#F8FAFC'],
      inferredTone,
      targetAudience:
        params.targetAudienceHint?.trim() ||
        (/developer|api|sdk/i.test(cleanBody)
          ? 'Software engineers, technical founders, and product builders'
          : 'Decision-makers and active practitioners evaluating modern solutions'),
      messagingPillars:
        sentences.length > 0
          ? sentences
          : [
              `${resolvedBrandName} delivers verifiable value without unnecessary complexity.`,
              'Designed for reliability, speed, and transparent customer outcomes.',
            ],
      retrievedAt: new Date().toISOString(),
    };
  }

  if (!brandNameInput && !manualNotes) {
    throw new StudioValidationError(
      'Provide either an approved public URL or a brand name and manual brand brief.',
      400,
      'BRAND_INPUT_REQUIRED',
    );
  }

  const fallbackName = brandNameInput || 'Custom Brand';
  const hexMatches = Array.from(
    new Set((manualNotes.match(/#[0-9a-fA-F]{6}\b/g) || []).map((h) => h.toUpperCase())),
  ).slice(0, 6);

  return {
    brandName: fallbackName.slice(0, 80),
    extractionMethod: 'manual_brand_brief',
    title: fallbackName,
    description: manualNotes.slice(0, 400) || `${fallbackName} campaign brief.`,
    extractedColorsHex:
      hexMatches.length > 0 ? hexMatches : ['#111827', '#3B82F6', '#F59E0B', '#F9FAFB'],
    inferredTone: 'Direct, credible, and audience-focused',
    targetAudience:
      params.targetAudienceHint?.trim() || 'Target customers seeking high-impact, reliable solutions',
    messagingPillars: manualNotes
      .split(/\n|[.!?]\s+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 12)
      .slice(0, 4),
    retrievedAt: new Date().toISOString(),
  };
}

export function generateMarketingCampaignAssets(params: {
  brandProfile: BrandProfileExtraction;
  campaignGoal: string;
  productOffer: string;
  formats?: MarketingAssetFormat[];
}): {
  campaignId: string;
  brandName: string;
  campaignGoal: string;
  assets: GeneratedMarketingAsset[];
  generatedAt: string;
} {
  const brand = params.brandProfile;
  const goal = (params.campaignGoal || 'Product launch & qualified audience engagement').trim();
  const offer = (params.productOffer || brand.description || brand.brandName).trim();
  const requestedFormats =
    Array.isArray(params.formats) && params.formats.length > 0
      ? params.formats.filter((f): f is MarketingAssetFormat =>
          MARKETING_ASSET_FORMATS.includes(f),
        )
      : [...MARKETING_ASSET_FORMATS];

  const pillar1 = brand.messagingPillars[0] || offer;
  const pillar2 = brand.messagingPillars[1] || `Built for ${brand.targetAudience}`;
  const paletteTag = brand.extractedColorsHex.slice(0, 3).join(' · ');

  const assets: GeneratedMarketingAsset[] = requestedFormats.map((format) => {
    switch (format) {
      case 'instagram_post': {
        const body = [
          `Visual Direction: High-contrast split-frame carousel using brand palette (${paletteTag}).`,
          `Slide 1 Hook: Stop settling for fragmented workflows. Meet ${brand.brandName}.`,
          `Slide 2 Problem -> Mechanism: ${pillar1}`,
          `Slide 3 Proof & Outcome: ${pillar2}`,
          `Caption: ${offer} — designed specifically for ${brand.targetAudience}.`,
          `Tags: #${brand.brandName.replace(/[^A-Za-z0-9]/g, '')} #ProductStrategy #Innovation`,
        ].join('\n\n');
        return {
          format,
          title: 'Instagram Carousel & Caption Brief',
          headline: `${brand.brandName}: Built for Real Outcomes`,
          body,
          callToAction: `Explore ${brand.brandName} via the link in bio.`,
          channels: ['Instagram Feed', 'Instagram Carousel'],
          characterCount: body.length,
        };
      }
      case 'short_video_script': {
        const body = [
          `[00:00 - 00:03 | HOOK - On-Screen Text]: "Why most teams waste 6 hours a week on this..."`,
          `[00:03 - 00:12 | PROBLEM & FRICTION]: Show the exact bottleneck faced by ${brand.targetAudience}.`,
          `[00:12 - 00:28 | MECHANISM DEMO]: Introduce ${brand.brandName}. "${pillar1}"`,
          `[00:28 - 00:40 | CONCRETE RESULT]: "${offer}"`,
          `[00:40 - 00:45 | CTA]: Direct viewer to try the workflow today.`,
        ].join('\n');
        return {
          format,
          title: '45-Second Short-Form Video Script (Reels / Shorts / TikTok)',
          headline: `The 45-Second ${brand.brandName} Breakdown`,
          body,
          callToAction: 'Try the live workflow now — link in description.',
          channels: ['YouTube Shorts', 'Instagram Reels', 'TikTok'],
          characterCount: body.length,
        };
      }
      case 'youtube_description': {
        const body = [
          `In this walkthrough, we break down how ${brand.brandName} helps ${brand.targetAudience} achieve ${goal}.`,
          `Key Highlights:\n- ${pillar1}\n- ${pillar2}\n- Offer: ${offer}`,
          `Timestamps:\n00:00 Introduction & Core Problem\n01:30 Architecture & Live Walkthrough\n04:15 Real-World Benchmarks & Trade-offs\n06:40 Getting Started`,
          ...(brand.sourceUrl ? [`Official Resource: ${brand.sourceUrl}`] : []),
        ].join('\n\n');
        return {
          format,
          title: 'YouTube Video Description & Chapter Breakdown',
          headline: `${brand.brandName} Deep Dive: ${goal}`,
          body,
          callToAction: 'Subscribe and test the starter template linked below.',
          channels: ['YouTube Long-Form'],
          characterCount: body.length,
        };
      }
      case 'linkedin_post': {
        const body = [
          `We kept seeing ${brand.targetAudience} run into the same structural trade-off.`,
          `Here is what changed when we focused on verifiable execution with ${brand.brandName}:`,
          `1. ${pillar1}\n2. ${pillar2}\n3. Focus on ${goal} without bloated overhead.`,
          `Tone & Positioning: ${brand.inferredTone}.`,
          `What is the biggest bottleneck in your current stack?`,
        ].join('\n\n');
        return {
          format,
          title: 'LinkedIn Executive Thought-Leadership Post',
          headline: `How ${brand.brandName} rethinking ${goal}`,
          body,
          callToAction: 'Read the full technical breakdown in the comments.',
          channels: ['LinkedIn'],
          characterCount: body.length,
        };
      }
      case 'ad_copy': {
        const body = [
          `Primary Text: ${offer} Built for ${brand.targetAudience}. ${pillar1}`,
          `Headline Variant A: ${brand.brandName} — ${goal}`,
          `Headline Variant B: Replace guesswork with verifiable execution`,
          `Description: Palette-aligned visual asset (${paletteTag}). Zero lock-in.`,
        ].join('\n');
        return {
          format,
          title: 'Multi-Variant Performance Ad Copy',
          headline: `${brand.brandName}: ${goal}`,
          body,
          callToAction: 'Start Free Evaluation',
          channels: ['Search Ads', 'Paid Social'],
          characterCount: body.length,
        };
      }
      case 'marketing_email': {
        const body = [
          `Subject: A faster, verifiable approach to ${goal}`,
          `Preview Text: How ${brand.brandName} helps ${brand.targetAudience} ship with confidence.`,
          `Hi there,`,
          `If you are working on ${goal}, you have likely noticed how quickly complexity compounds.`,
          `With ${brand.brandName}, our focus is straightforward:\n• ${pillar1}\n• ${pillar2}\n• ${offer}`,
          `Reply directly to this email or explore the interactive workspace below.`,
        ].join('\n\n');
        return {
          format,
          title: 'Lifecycle Launch & Conversion Email',
          headline: `Subject: A faster, verifiable approach to ${goal}`,
          body,
          callToAction: `Launch ${brand.brandName}`,
          channels: ['Email Newsletter', 'Lifecycle Onboarding'],
          characterCount: body.length,
        };
      }
      case 'content_calendar':
      default: {
        const body = [
          `| Day | Channel | Format | Core Angle | Status |`,
          `| --- | --- | --- | --- | --- |`,
          `| Mon | LinkedIn | Technical Post | Problem & Architecture: ${pillar1.slice(0, 60)} | Draft Ready |`,
          `| Tue | YouTube Shorts | 45s Video | Live Mechanism Demo | Scripted |`,
          `| Wed | Email | Deep-Dive Note | ${offer.slice(0, 60)} | Draft Ready |`,
          `| Thu | Instagram | 4-Slide Carousel | Visual Comparison (${paletteTag}) | Draft Ready |`,
          `| Fri | Community / Blog | Q&A Synthesis | Addressing real user trade-offs | Planned |`,
        ].join('\n');
        return {
          format: 'content_calendar',
          title: '5-Day Multi-Channel Campaign Schedule',
          headline: `${brand.brandName} 5-Day Launch Matrix`,
          body,
          callToAction: 'Export calendar to Markdown or Workspace Document.',
          channels: ['Cross-Channel Schedule'],
          characterCount: body.length,
        };
      }
    }
  });

  return {
    campaignId: `camp_${crypto.randomBytes(6).toString('hex')}`,
    brandName: brand.brandName,
    campaignGoal: goal,
    assets,
    generatedAt: new Date().toISOString(),
  };
}

function buildCombinedSandboxHtml(title: string, html: string, css: string, javascript: string): string {
  const safeTitle = title.replace(/[<>&"]/g, '');
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${safeTitle}</title>
  <style>
${css}
  </style>
</head>
<body>
${html}
  <script>
${javascript}
  </script>
</body>
</html>`;
}

function computeLineDiffSummary(
  prevCode: string,
  nextCode: string,
): { addedLines: number; removedLines: number; changedSummary: string } {
  if (!prevCode) {
    const total = nextCode.split('\n').length;
    return {
      addedLines: total,
      removedLines: 0,
      changedSummary: `Initial revision (+${total} lines)`,
    };
  }
  const prevLines = prevCode.split('\n');
  const nextLines = nextCode.split('\n');
  const prevSet = new Set(prevLines);
  const nextSet = new Set(nextLines);
  let added = 0;
  let removed = 0;
  for (const line of nextLines) {
    if (!prevSet.has(line)) added += 1;
  }
  for (const line of prevLines) {
    if (!nextSet.has(line)) removed += 1;
  }
  return {
    addedLines: added,
    removedLines: removed,
    changedSummary: `+${added} lines / -${removed} lines modified`,
  };
}

export function generateAndSaveDevelopmentProject(params: {
  callerKey: string;
  projectId?: string;
  title?: string;
  prompt: string;
  projectType?: string;
  targetStack?: string;
  customHtml?: string;
  customCss?: string;
  customJs?: string;
}): CreativeProjectRecord {
  const callerKey = (params.callerKey || '').trim();
  if (!callerKey) {
    throw new StudioValidationError('Caller key is required.', 401, 'CALLER_REQUIRED');
  }
  const prompt = (params.prompt || '').trim();
  if (!prompt || prompt.length > 8000) {
    throw new StudioValidationError('Project prompt must be between 1 and 8,000 characters.', 400, 'INVALID_PROMPT');
  }

  const state = loadStudioState();
  const callerProjects = state.creativeProjectsByCaller[callerKey]
    ? [...state.creativeProjectsByCaller[callerKey]]
    : [];

  const existingIdx = params.projectId
    ? callerProjects.findIndex((p) => p.projectId === params.projectId)
    : -1;
  const existing = existingIdx >= 0 ? callerProjects[existingIdx] : null;

  const title = (params.title || existing?.title || prompt.slice(0, 56)).trim();
  const projectType = (params.projectType || existing?.projectType || 'Responsive Web Application').trim();
  const targetStack = (params.targetStack || existing?.targetStack || 'HTML5 + Modern CSS Grid + Vanilla TypeScript/JS').trim();

  const html =
    typeof params.customHtml === 'string' && params.customHtml.trim()
      ? params.customHtml
      : `<main class="app-shell">
  <header class="top-bar">
    <div>
      <span class="eyebrow">${projectType}</span>
      <h1>${title.replace(/[<>&]/g, '')}</h1>
    </div>
    <button id="actionBtn" type="button" class="primary-btn">Run Interactive Action</button>
  </header>
  <section class="content-grid">
    <article class="panel">
      <h2>Specification Brief</h2>
      <p>${prompt.replace(/[<>&]/g, '').slice(0, 280)}</p>
      <div id="statusOutput" class="status-readout" role="status">State: Ready for user interaction</div>
    </article>
    <article class="panel">
      <h2>Live Metrics</h2>
      <dl class="metric-list">
        <div><dt>Latency Target</dt><dd id="metricVal">&lt; 16ms frame budget</dd></div>
        <div><dt>Sandbox Mode</dt><dd>Isolated iframe preview</dd></div>
      </dl>
    </article>
  </section>
</main>`;

  const css =
    typeof params.customCss === 'string' && params.customCss.trim()
      ? params.customCss
      : `:root {
  --bg: #0f172a;
  --surface: #1e293b;
  --border: #334155;
  --text: #f8fafc;
  --muted: #94a3b8;
  --accent: #38bdf8;
}
* { box-sizing: border-box; margin: 0; padding: 0; }
body {
  font-family: system-ui, -apple-system, sans-serif;
  background: var(--bg);
  color: var(--text);
  padding: 24px;
  line-height: 1.5;
}
.app-shell { max-width: 880px; margin: 0 auto; display: grid; gap: 20px; }
.top-bar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding-bottom: 16px;
  border-bottom: 1px solid var(--border);
}
.eyebrow { font-size: 11px; text-transform: uppercase; letter-spacing: 0.08em; color: var(--accent); }
h1 { font-size: 22px; font-weight: 700; margin-top: 2px; }
h2 { font-size: 15px; font-weight: 600; margin-bottom: 8px; }
.content-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 16px; }
.panel {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 18px;
}
.panel p { color: var(--muted); font-size: 13.5px; margin-bottom: 14px; }
.primary-btn {
  background: var(--accent);
  color: #0f172a;
  border: none;
  border-radius: 8px;
  padding: 9px 14px;
  font-weight: 600;
  font-size: 13px;
  cursor: pointer;
}
.status-readout {
  font-family: monospace;
  font-size: 12px;
  padding: 10px;
  border-radius: 6px;
  background: rgba(15, 23, 42, 0.7);
  border: 1px solid var(--border);
}
.metric-list { display: grid; gap: 10px; font-size: 13px; }
.metric-list dt { color: var(--muted); font-size: 11.5px; }
.metric-list dd { font-family: monospace; font-weight: 600; margin-top: 2px; }`;

  const javascript =
    typeof params.customJs === 'string' && params.customJs.trim()
      ? params.customJs
      : `let counter = 0;
const btn = document.getElementById('actionBtn');
const statusEl = document.getElementById('statusOutput');
const metricEl = document.getElementById('metricVal');
if (btn && statusEl) {
  btn.addEventListener('click', () => {
    counter += 1;
    statusEl.textContent = 'State: Interactive event #' + counter + ' verified at ' + new Date().toLocaleTimeString();
    if (metricEl) {
      metricEl.textContent = counter + ' state transitions completed';
    }
  });
}`;

  const combinedSandboxHtml = buildCombinedSandboxHtml(title, html, css, javascript);
  const prevCombined =
    existing && existing.revisions.length > 0
      ? existing.revisions[existing.revisions.length - 1].combinedSandboxHtml
      : '';
  const diffSummary = computeLineDiffSummary(prevCombined, combinedSandboxHtml);
  const nextRevisionNum = existing ? existing.revisions.length + 1 : 1;

  const newRevision: CreativeProjectRevision = {
    revisionNumber: nextRevisionNum,
    createdAt: Date.now(),
    summary: `Revision ${nextRevisionNum}: ${prompt.slice(0, 90)}`,
    html,
    css,
    javascript,
    combinedSandboxHtml,
    diffSummary,
  };

  const record: CreativeProjectRecord = {
    projectId: existing ? existing.projectId : `proj_${crypto.randomBytes(6).toString('hex')}`,
    ownerKey: callerKey,
    title,
    studioKind: 'development',
    projectType,
    targetStack,
    architectureSummary: `Modular ${targetStack} frontend specification with isolated client-side state transitions and zero external runtime dependencies.`,
    componentBreakdown: [
      'AppShell Header & Primary CTA Trigger',
      'Specification Brief & Live Status Readout',
      'Tabular Telemetry & Responsive CSS Grid Layout',
    ],
    securityChecklist: [
      'Rendered strictly inside <iframe sandbox="allow-scripts"> without same-origin parent access',
      'No server-side arbitrary code execution',
      'HTML special characters escaped in interpolated prompt headers',
    ],
    accessibilityNotes: [
      'Semantic <main>, <header>, <section>, and <article> landmarks',
      'ARIA role="status" on live interactive readout',
      'WCAG AA contrast ratio on dark slate palette (#0F172A / #F8FAFC)',
    ],
    revisions: existing ? [...existing.revisions, newRevision].slice(-20) : [newRevision],
    updatedAt: Date.now(),
  };

  if (existingIdx >= 0) {
    callerProjects[existingIdx] = record;
  } else {
    callerProjects.push(record);
  }

  state.creativeProjectsByCaller[callerKey] = callerProjects;
  persistStudioState(state);
  return record;
}

export function listCreativeProjects(callerKey: string): CreativeProjectRecord[] {
  const state = loadStudioState();
  return [...(state.creativeProjectsByCaller[callerKey] || [])].sort(
    (a, b) => b.updatedAt - a.updatedAt,
  );
}

export function createVisualStudioBoard(params: {
  title: string;
  creativeDirection: string;
  aspectRatio?: string;
  stylePreset?: string;
}): VisualStudioBoard {
  const title = (params.title || 'Visual System Concept').trim().slice(0, 100);
  const direction = (params.creativeDirection || '').trim().slice(0, 1500);
  if (!direction) {
    throw new StudioValidationError('Creative direction is required to generate a visual board.', 400, 'DIRECTION_REQUIRED');
  }

  const aspectRatio = (params.aspectRatio || '16:9').trim();
  const stylePreset = (params.stylePreset || 'cinematic').trim();

  return {
    boardId: `vis_${crypto.randomBytes(6).toString('hex')}`,
    title,
    creativeDirection: direction,
    aspectRatio,
    stylePreset,
    colorPalette: [
      { hex: '#0F172A', name: 'Obsidian Slate', usageRole: 'Primary background canvas (65%)' },
      { hex: '#1E293B', name: 'Elevated Graphite', usageRole: 'Structural container surface (20%)' },
      { hex: '#F8FAFC', name: 'Alabaster Ink', usageRole: 'High-contrast typography & focal points (10%)' },
      { hex: '#38BDF8', name: 'Cerulean Signal', usageRole: 'Primary interactive accent (5%)' },
    ],
    typographyPairing: {
      headingFont: 'Plus Jakarta Sans (SemiBold / Bold, tight tracking -0.025em)',
      bodyFont: 'Public Sans (Regular / Medium, 1.60 line-height)',
      monospaceFont: 'JetBrains Mono (tabular-nums for metrics & coordinates)',
      rationale: 'Balances editorial authority with high-density technical scannability.',
    },
    compositionGrid: [
      '12-column responsive CSS Grid with 24px structural gutters',
      'Asymmetric 60/40 hero split anchoring primary visual artifact on the right',
      'Minimum 25% open canvas whitespace to prevent card clutter',
    ],
    lightingAndTextureNotes: [
      'Directional key lighting with soft specular highlights on 1px structural borders',
      'Matte surface hierarchy avoiding heavy drop shadows or neon blurs',
    ],
    structuredImagePrompts: [
      {
        targetUse: 'Primary Hero Visual Asset',
        promptText: `${direction}, ${stylePreset} composition, studio key lighting, crisp focal depth, high-resolution ${aspectRatio} framing, clean background separation.`,
        negativePromptHints: 'watermarks, text overlays, distorted hands, oversaturated neon clutter, device bezels',
        processingMode: 'external_model_prompt_ready',
      },
      {
        targetUse: 'Vector Architecture / Layout Wireframe',
        promptText: `Clean technical SVG diagram illustrating ${title}: ${direction}`,
        negativePromptHints: 'blurry raster artifacts',
        processingMode: 'local_svg_specification',
      },
    ],
    createdAt: new Date().toISOString(),
  };
}

// ============================================================================
// 3. AUTOMATION STUDIO (SECTION 7 — BACKED BY EXISTING INTELLIGENCEORCHESTRATOR)
// ============================================================================

export function buildWorkflowBlueprintFromTaskPlan(
  plan: TaskPlan,
  naturalLanguagePrompt?: string,
): AutomationWorkflowBlueprint {
  const promptText = naturalLanguagePrompt || plan.goal;
  const isRecurringScheduleRequest =
    /\b(every\s+(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|day|week|month|hour)|weekly|daily|monthly|cron|schedule)\b/i.test(
      promptText,
    );
  const isDocumentComparisonRequest =
    /\b(document|compare|comparison|pdf|report|analyze)\b/i.test(promptText);

  const triggerType: AutomationWorkflowBlueprint['trigger']['type'] = isRecurringScheduleRequest
    ? 'scheduled_recurring_blueprint'
    : isDocumentComparisonRequest
      ? 'document_analysis'
      : 'manual';

  const scheduleMatch = promptText.match(
    /\b(every\s+(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|day|week|month|hour)|weekly|daily|monthly)\b/i,
  );

  const dependencies: Array<{ fromStepId: string; toStepId: string }> = [];
  for (const step of plan.steps) {
    for (const depId of step.dependsOn || []) {
      dependencies.push({ fromStepId: depId, toStepId: step.id });
    }
  }

  let highestRisk: 'low' | 'medium' | 'high' | 'critical' = 'low';
  const requiredPermissions = new Set<string>(['orchestrator:task_execution']);

  for (const step of plan.steps) {
    const stepRequiresApproval = step.risk === 'consequential' || Boolean(step.approvalToken);
    if (step.risk === 'consequential') {
      highestRisk = 'high';
    }
    if (stepRequiresApproval) {
      requiredPermissions.add(`approval_gate:${step.actionType}`);
    }
    if (step.actionType === 'fetch_url') {
      requiredPermissions.add('network:safe_public_url_fetch');
    } else if (step.actionType === 'web_research') {
      requiredPermissions.add('research:grounded_synthesis');
    } else if (step.actionType === 'generate_document') {
      requiredPermissions.add('workspace:document_artifact_write');
    }
  }

  const checkpoints = plan.steps.map((s) => ({
    stepId: s.id,
    status: s.status,
    updatedAt: plan.updatedAt,
    hasOutput: Boolean(s.result),
  }));

  const failureInfo = plan.steps
    .filter((s) => s.status === 'failed' || Boolean(s.error))
    .map((s) => ({
      stepId: s.id,
      error: s.error || 'Step execution failed.',
    }));

  const auditHistory = [
    {
      timestamp: plan.createdAt,
      event: 'WORKFLOW_COMPILED',
      details: `Workflow compiled into ${plan.steps.length} DAG steps via unified IntelligenceOrchestrator.`,
    },
    ...plan.steps
      .filter((s) => s.status !== 'pending')
      .map((s) => ({
        timestamp: plan.updatedAt,
        event: `STEP_${s.status.toUpperCase()}`,
        stepId: s.id,
        details: `${s.title} (${s.actionType}) -> ${s.status}${
          s.risk === 'consequential' ? ' [Consequential Approval Gate]' : ''
        }`,
      })),
  ];

  return {
    workflowId: plan.taskId,
    taskId: plan.taskId,
    threadId: plan.threadId,
    name: plan.goal.slice(0, 90),
    description: promptText,
    trigger: {
      type: triggerType,
      ...(scheduleMatch ? { scheduleExpression: scheduleMatch[1] } : {}),
      canExecuteImmediatelyOnDemand: true,
      backgroundExecutionStatus: 'on_demand_only_no_24x7_daemon',
      honestExecutionNotice: isRecurringScheduleRequest
        ? `Schedule intent ("${scheduleMatch?.[1] || 'recurring'}") is captured in the workflow blueprint. Because ULTRON runs in an on-demand container without an always-on 24/7 cron daemon, unattended background triggers are not falsely claimed; you can execute, pause, resume, and approve steps on demand.`
        : 'On-demand interactive workflow execution backed by server-authoritative checkpoints and approval gates.',
    },
    steps: plan.steps.map((s) => ({
      stepId: s.id,
      title: s.title,
      description: s.description,
      actionType: s.actionType,
      riskLevel: s.risk === 'consequential' ? 'high' : 'low',
      requiresApproval: s.risk === 'consequential' || Boolean(s.approvalToken),
      status: s.status,
      dependsOn: s.dependsOn || [],
    })),
    dependencies,
    inputs: ['User natural-language goal', 'Thread context & uploaded documents'],
    outputs: plan.steps.map((s) => `${s.id}: ${s.title}`),
    requiredPermissions: Array.from(requiredPermissions),
    riskClassification: highestRisk,
    executionStatus: plan.status,
    checkpoints,
    failureInfo,
    auditHistory,
    taskPlan: plan,
  };
}

export async function compileAndPlanAutomationWorkflow(params: {
  callerKey: string;
  threadId?: string;
  naturalLanguagePrompt: string;
  customSteps?: RawTaskStepInput[];
  autoExecuteSafeSteps?: boolean;
  parentSignal?: AbortSignal;
}): Promise<AutomationWorkflowBlueprint> {
  const prompt = (params.naturalLanguagePrompt || '').trim();
  if (!prompt || prompt.length > 4000) {
    throw new StudioValidationError(
      'Automation workflow prompt must be between 1 and 4,000 characters.',
      400,
      'INVALID_WORKFLOW_PROMPT',
    );
  }

  const threadId = (params.threadId || 'automation_studio_thread').trim().slice(0, 128);
  const urlMatch = prompt.match(/https?:\/\/[^\s"'<>]+/i);

  const defaultCompiledSteps: RawTaskStepInput[] =
    Array.isArray(params.customSteps) && params.customSteps.length > 0
      ? params.customSteps
      : [
          {
            id: 'step_1',
            title: 'Scope & Research Domain Evidence',
            description: `Synthesize current findings and structured evidence for: ${prompt.slice(0, 240)}`,
            actionType: 'web_research',
            params: { query: prompt.slice(0, 240) },
          },
          ...(urlMatch
            ? [
                {
                  id: 'step_2',
                  title: 'Fetch External Reference URL (Requires Approval)',
                  description: `Fetch and inspect public URL ${urlMatch[0]} after explicit user approval.`,
                  actionType: 'fetch_url',
                  dependsOn: ['step_1'],
                  params: { url: urlMatch[0] },
                },
                {
                  id: 'step_3',
                  title: 'Synthesize Structured Deliverable Artifact',
                  description: `Compile final structured comparison and actionable report for: ${prompt.slice(0, 200)}`,
                  actionType: 'generate_document',
                  dependsOn: ['step_2'],
                  params: { title: prompt.slice(0, 80) },
                },
              ]
            : [
                {
                  id: 'step_2',
                  title: 'Analyze & Compare Key Findings',
                  description: `Evaluate trade-offs, risks, and structured comparisons for: ${prompt.slice(0, 200)}`,
                  actionType: 'analyze_prompt',
                  dependsOn: ['step_1'],
                  params: { focus: 'comparative_analysis' },
                },
                {
                  id: 'step_3',
                  title: 'Generate Deliverable Workspace Report',
                  description: `Produce structured Markdown/document artifact summarizing: ${prompt.slice(0, 200)}`,
                  actionType: 'generate_document',
                  dependsOn: ['step_2'],
                  params: { title: prompt.slice(0, 80) },
                },
              ]),
        ];

  const orchestrator = getDefaultOrchestrator();
  let plan = orchestrator.planTask({
    threadId,
    callerKey: params.callerKey,
    goal: prompt.slice(0, 300),
    steps: defaultCompiledSteps,
  });

  if (params.autoExecuteSafeSteps !== false) {
    plan = await orchestrator.executeTaskPlanBatch({
      taskId: plan.taskId,
      threadId,
      callerKey: params.callerKey,
      parentSignal: params.parentSignal,
    });
  }

  return buildWorkflowBlueprintFromTaskPlan(plan, prompt);
}

// ============================================================================
// 4. LEARNING STUDIO (SECTION 8 — MEMORY PALACE, SM-2, SKILL CHALLENGES, HABITS)
// ============================================================================

export const BOX_BREATHING_PROTOCOL = {
  id: 'box_breathing_4x4',
  name: 'Box Breathing (4-4-4-4 Focus Protocol)',
  phases: [
    { phase: 'inhale', label: 'Inhale slowly through nose', durationSeconds: 4 },
    { phase: 'hold_in', label: 'Hold breath calmly', durationSeconds: 4 },
    { phase: 'exhale', label: 'Exhale steadily', durationSeconds: 4 },
    { phase: 'hold_out', label: 'Rest at baseline', durationSeconds: 4 },
  ],
  recommendedCycles: 4,
  nonMedicalDisclaimer:
    'General wellness and study-focus utility only. This breathing timer is not a medical device and does not provide medical, psychological, or clinical treatment advice.',
} as const;

export function createMemoryPalaceExercise(params: {
  callerKey: string;
  title?: string;
  topic: string;
  concepts?: string[];
}): MemoryPalaceRecord {
  const callerKey = (params.callerKey || '').trim();
  if (!callerKey) {
    throw new StudioValidationError('Caller key is required.', 401, 'CALLER_REQUIRED');
  }
  const topic = (params.topic || '').trim();
  if (!topic || topic.length > 300) {
    throw new StudioValidationError('Memory Palace topic must be between 1 and 300 characters.', 400, 'INVALID_TOPIC');
  }

  const defaultLocations = [
    'Front Courtyard Gate',
    'Marble EntryFoyer',
    'Sunlit Library Desk',
    'Spiral Observatory Staircase',
    'Rooftop Botanical Archive',
  ];

  const rawConcepts =
    Array.isArray(params.concepts) && params.concepts.length > 0
      ? params.concepts
          .map((c) => (typeof c === 'string' ? c.trim() : ''))
          .filter(Boolean)
          .slice(0, 8)
      : [
          `${topic} — Core Definition & First Principle`,
          `${topic} — Primary Mechanism & Data Flow`,
          `${topic} — Boundary Conditions & Failure Modes`,
          `${topic} — Real-World Application & Verification`,
        ];

  const loci: MemoryPalaceLocus[] = rawConcepts.map((concept, idx) => {
    const loc = defaultLocations[idx % defaultLocations.length];
    return {
      locusId: `locus_${idx + 1}`,
      locationLabel: `Station ${idx + 1}: ${loc}`,
      targetConcept: concept.slice(0, 180),
      sensoryAssociation: `Visualize a luminous physical model of "${concept.slice(0, 70)}" anchored directly on the ${loc.toLowerCase()}.`,
      recallCue: `What concept is anchored at the ${loc}?`,
    };
  });

  const record: MemoryPalaceRecord = {
    palaceId: `pal_${crypto.randomBytes(6).toString('hex')}`,
    ownerKey: callerKey,
    title: (params.title || `${topic} Memory Palace`).trim().slice(0, 100),
    topic,
    loci,
    lastScorePct: null,
    attemptsCount: 0,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };

  const state = loadStudioState();
  const list = state.memoryPalacesByCaller[callerKey]
    ? [...state.memoryPalacesByCaller[callerKey]]
    : [];
  list.push(record);
  state.memoryPalacesByCaller[callerKey] = list.slice(-30);
  persistStudioState(state);
  return record;
}

export function evaluateMemoryPalaceRecall(params: {
  callerKey: string;
  palaceId: string;
  answersByLocusId: Record<string, string>;
}): {
  palace: MemoryPalaceRecord;
  scorePct: number;
  correctCount: number;
  totalLoci: number;
  feedbackByLocus: Array<{
    locusId: string;
    locationLabel: string;
    expectedConcept: string;
    userAnswer: string;
    matched: boolean;
  }>;
} {
  const state = loadStudioState();
  const list = state.memoryPalacesByCaller[params.callerKey] || [];
  const idx = list.findIndex((p) => p.palaceId === params.palaceId);
  if (idx < 0) {
    throw new StudioValidationError('Memory Palace not found for this caller.', 404, 'PALACE_NOT_FOUND');
  }

  const palace = list[idx];
  let correctCount = 0;
  const feedbackByLocus = palace.loci.map((locus) => {
    const rawAns = (params.answersByLocusId?.[locus.locusId] || '').trim();
    const expectedTokens = locus.targetConcept
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length >= 3);
    const ansLower = rawAns.toLowerCase();
    const matchedHits = expectedTokens.filter((t) => ansLower.includes(t)).length;
    const matched =
      rawAns.length >= 3 &&
      (matchedHits >= Math.max(1, Math.ceil(expectedTokens.length * 0.35)) ||
        ansLower.includes(locus.targetConcept.toLowerCase().slice(0, 10)));
    if (matched) correctCount += 1;
    return {
      locusId: locus.locusId,
      locationLabel: locus.locationLabel,
      expectedConcept: locus.targetConcept,
      userAnswer: rawAns,
      matched,
    };
  });

  const scorePct =
    palace.loci.length > 0 ? Math.round((correctCount / palace.loci.length) * 100) : 0;
  const updated: MemoryPalaceRecord = {
    ...palace,
    lastScorePct: scorePct,
    attemptsCount: palace.attemptsCount + 1,
    updatedAt: Date.now(),
  };

  list[idx] = updated;
  state.memoryPalacesByCaller[params.callerKey] = list;
  persistStudioState(state);

  return {
    palace: updated,
    scorePct,
    correctCount,
    totalLoci: palace.loci.length,
    feedbackByLocus,
  };
}

export function createSpacedRepetitionCard(params: {
  callerKey: string;
  deckTopic: string;
  frontPrompt: string;
  backAnswer: string;
}): SpacedRepetitionCard {
  const callerKey = (params.callerKey || '').trim();
  const frontPrompt = (params.frontPrompt || '').trim().slice(0, 500);
  const backAnswer = (params.backAnswer || '').trim().slice(0, 1000);
  if (!frontPrompt || !backAnswer) {
    throw new StudioValidationError('Both front prompt and back answer are required for a flashcard.', 400, 'INVALID_CARD');
  }

  const card: SpacedRepetitionCard = {
    cardId: `card_${crypto.randomBytes(6).toString('hex')}`,
    ownerKey: callerKey,
    deckTopic: (params.deckTopic || 'General Study').trim().slice(0, 120),
    frontPrompt,
    backAnswer,
    easinessFactor: 2.5,
    intervalDays: 0,
    repetitions: 0,
    nextDueAt: Date.now(),
    lastReviewedAt: null,
  };

  const state = loadStudioState();
  const list = state.flashcardsByCaller[callerKey]
    ? [...state.flashcardsByCaller[callerKey]]
    : [];
  list.push(card);
  state.flashcardsByCaller[callerKey] = list.slice(-200);
  persistStudioState(state);
  return card;
}

export function reviewSpacedRepetitionCard(params: {
  callerKey: string;
  cardId: string;
  quality: number;
  nowMs?: number;
}): SpacedRepetitionCard {
  const quality = Math.round(Number(params.quality));
  if (!Number.isFinite(quality) || quality < 0 || quality > 5) {
    throw new StudioValidationError('SM-2 recall quality must be an integer from 0 to 5.', 400, 'INVALID_SM2_QUALITY');
  }

  const state = loadStudioState();
  const list = state.flashcardsByCaller[params.callerKey]
    ? [...state.flashcardsByCaller[params.callerKey]]
    : [];
  const idx = list.findIndex((c) => c.cardId === params.cardId);
  if (idx < 0) {
    throw new StudioValidationError('Flashcard not found for this caller.', 404, 'CARD_NOT_FOUND');
  }

  const card = list[idx];
  const now = typeof params.nowMs === 'number' ? params.nowMs : Date.now();

  let repetitions = card.repetitions;
  let intervalDays = card.intervalDays;
  let easinessFactor = card.easinessFactor;

  if (quality >= 3) {
    if (repetitions === 0) {
      intervalDays = 1;
    } else if (repetitions === 1) {
      intervalDays = 6;
    } else {
      intervalDays = Math.round(intervalDays * easinessFactor);
    }
    repetitions += 1;
  } else {
    repetitions = 0;
    intervalDays = 1;
  }

  easinessFactor =
    easinessFactor + (0.1 - (5 - quality) * (0.08 + (5 - quality) * 0.02));
  if (easinessFactor < 1.3) {
    easinessFactor = 1.3;
  }
  easinessFactor = Number(easinessFactor.toFixed(2));

  const updated: SpacedRepetitionCard = {
    ...card,
    easinessFactor,
    intervalDays,
    repetitions,
    lastReviewedAt: now,
    nextDueAt: now + intervalDays * 24 * 60 * 60 * 1000,
  };

  list[idx] = updated;
  state.flashcardsByCaller[params.callerKey] = list;
  persistStudioState(state);
  return updated;
}

export function generateSkillLearningChallenge(params: {
  callerKey: string;
  skillName: string;
  currentLevel?: string;
  weeklyHoursAvailable?: number;
  learningGoal?: string;
}): SkillLearningChallengeRecord {
  const callerKey = (params.callerKey || '').trim();
  const skillName = (params.skillName || '').trim().slice(0, 120);
  if (!skillName) {
    throw new StudioValidationError('Skill name is required.', 400, 'SKILL_NAME_REQUIRED');
  }

  const currentLevel = (params.currentLevel || 'Beginner').trim().slice(0, 60);
  const weeklyHours = Math.max(1, Math.min(40, Number(params.weeklyHoursAvailable) || 5));
  const learningGoal = (params.learningGoal || `Build practical competence in ${skillName}`).trim().slice(0, 240);

  const record: SkillLearningChallengeRecord = {
    challengeId: `chal_${crypto.randomBytes(6).toString('hex')}`,
    ownerKey: callerKey,
    skillName,
    currentLevel,
    weeklyHoursAvailable: weeklyHours,
    learningGoal,
    learningObjectives: [
      `Understand the core mental models and vocabulary of ${skillName}.`,
      `Complete hands-on deliberate practice exercises with immediate feedback loops.`,
      `Produce a verifiable portfolio artifact or self-tested project demonstrating ${skillName}.`,
    ],
    requiredSubSkills: [
      `Foundational syntax / mechanics of ${skillName}`,
      'Error diagnosis and self-correction',
      'Applied problem decomposition',
      'Retention review via spaced repetition',
    ],
    exerciseSequence: [
      {
        phase: 1,
        title: 'Deconstruction & Core Mental Models',
        practiceTask: `Map the 20% highest-leverage building blocks of ${skillName} and complete 3 guided micro-drills.`,
        approximateHours: '4–6 hours (approximate)',
        deliverable: '1-page reference sheet + 10 SM-2 flashcards',
      },
      {
        phase: 2,
        title: 'Deliberate Practice & Constraint Drills',
        practiceTask: `Build 2 focused exercises in ${skillName} without copying boilerplate, logging every point of friction.`,
        approximateHours: '6–10 hours (approximate)',
        deliverable: 'Working practice exercises with self-graded rubric',
      },
      {
        phase: 3,
        title: 'Integrated Capstone Challenge',
        practiceTask: `Complete an end-to-end project applying ${skillName} to "${learningGoal}".`,
        approximateHours: '8–12 hours (approximate)',
        deliverable: 'Completed capstone artifact + retrospective notes',
      },
    ],
    approximatePracticeHoursRange: `18–28 total focused practice hours (~${Math.ceil(20 / weeklyHours)} weeks at ${weeklyHours} hrs/week)`,
    honestPracticeDisclaimer:
      'Practice time estimates are approximate planning guidelines for structured deliberate practice. ULTRON does not claim guaranteed mastery in a fixed number of hours; actual proficiency depends on prior background, task complexity, and practice quality.',
    progressMilestones: [
      'Milestone 1: Explain core concepts from memory without reference notes',
      'Milestone 2: Diagnose and fix 3 common failure modes independently',
      'Milestone 3: Complete the Phase 3 capstone artifact',
    ],
    selfAssessmentPrompts: [
      `Can I explain why each step in my ${skillName} workflow is necessary?`,
      'Where did I rely on trial-and-error instead of a clear mental model?',
      'What specific sub-skill needs another spaced-repetition cycle next week?',
    ],
    createdAt: Date.now(),
  };

  const state = loadStudioState();
  const list = state.skillChallengesByCaller[callerKey]
    ? [...state.skillChallengesByCaller[callerKey]]
    : [];
  list.push(record);
  state.skillChallengesByCaller[callerKey] = list.slice(-25);
  persistStudioState(state);
  return record;
}

export function recordHabitCheckIn(params: {
  callerKey: string;
  habitId?: string;
  name: string;
  category?: 'learning' | 'memory' | 'mindfulness' | 'deep_work';
  targetFrequency?: 'daily' | 'weekdays' | 'weekly';
  dateIso?: string;
}): HabitTrackerRecord {
  const callerKey = (params.callerKey || '').trim();
  const name = (params.name || '').trim().slice(0, 100);
  if (!name) {
    throw new StudioValidationError('Habit name is required.', 400, 'HABIT_NAME_REQUIRED');
  }

  const todayIso =
    typeof params.dateIso === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(params.dateIso)
      ? params.dateIso
      : new Date().toISOString().slice(0, 10);

  const state = loadStudioState();
  const list = state.habitsByCaller[callerKey] ? [...state.habitsByCaller[callerKey]] : [];
  const existingIdx = list.findIndex(
    (h) => (params.habitId && h.habitId === params.habitId) || h.name.toLowerCase() === name.toLowerCase(),
  );

  const existing = existingIdx >= 0 ? list[existingIdx] : null;
  const completedSet = new Set<string>(existing ? existing.completedDatesIso : []);
  completedSet.add(todayIso);
  const sortedDates = Array.from(completedSet).sort();

  // Compute consecutive daily streak ending at latest date
  let streak = 1;
  let longest = existing ? existing.longestStreakDays : 1;
  for (let i = sortedDates.length - 1; i > 0; i--) {
    const curr = new Date(`${sortedDates[i]}T00:00:00Z`).getTime();
    const prev = new Date(`${sortedDates[i - 1]}T00:00:00Z`).getTime();
    const diffDays = Math.round((curr - prev) / (24 * 60 * 60 * 1000));
    if (diffDays === 1) {
      streak += 1;
    } else {
      break;
    }
  }
  if (streak > longest) longest = streak;

  const record: HabitTrackerRecord = {
    habitId: existing ? existing.habitId : `hab_${crypto.randomBytes(6).toString('hex')}`,
    ownerKey: callerKey,
    name: existing ? existing.name : name,
    category: params.category || existing?.category || 'learning',
    targetFrequency: params.targetFrequency || existing?.targetFrequency || 'daily',
    currentStreakDays: streak,
    longestStreakDays: longest,
    completedDatesIso: sortedDates.slice(-90),
    lastCheckInAt: Date.now(),
  };

  if (existingIdx >= 0) {
    list[existingIdx] = record;
  } else {
    list.push(record);
  }

  state.habitsByCaller[callerKey] = list;
  persistStudioState(state);
  return record;
}

export function getLearningStudioSnapshot(callerKey: string): {
  memoryPalaces: MemoryPalaceRecord[];
  flashcards: SpacedRepetitionCard[];
  dueFlashcardsCount: number;
  skillChallenges: SkillLearningChallengeRecord[];
  habits: HabitTrackerRecord[];
  boxBreathingProtocol: typeof BOX_BREATHING_PROTOCOL;
} {
  const state = loadStudioState();
  const flashcards = state.flashcardsByCaller[callerKey] || [];
  const now = Date.now();
  return {
    memoryPalaces: state.memoryPalacesByCaller[callerKey] || [],
    flashcards,
    dueFlashcardsCount: flashcards.filter((c) => c.nextDueAt <= now).length,
    skillChallenges: state.skillChallengesByCaller[callerKey] || [],
    habits: state.habitsByCaller[callerKey] || [],
    boxBreathingProtocol: BOX_BREATHING_PROTOCOL,
  };
}

// ============================================================================
// 5. TRADING & FINANCIAL RESEARCH STUDIO (SECTION 9 — PAPER TRADING ONLY)
// ============================================================================

export const VERIFIED_HISTORICAL_DATASETS: Record<
  string,
  {
    symbol: string;
    name: string;
    assetClass: 'equity_index' | 'crypto_spot' | 'treasury_etf';
    timeframe: '1D';
    datasetSource: string;
    periodStart: string;
    periodEnd: string;
    isLiveFeed: false;
    provenanceNotice: string;
    candles: readonly OhlcvCandle[];
  }
> = {
  'BTC-USD-HIST': {
    symbol: 'BTC-USD-HIST',
    name: 'Bitcoin / USD Historical Reference Sample (30 Daily Bars)',
    assetClass: 'crypto_spot',
    timeframe: '1D',
    datasetSource: 'Static Audited Historical Reference Series (Non-Live)',
    periodStart: '2025-01-01',
    periodEnd: '2025-01-30',
    isLiveFeed: false,
    provenanceNotice:
      'Verified static historical daily OHLCV reference series for deterministic indicator and backtest verification. Not a live market price feed.',
    candles: [
      { timestamp: '2025-01-01', open: 93500, high: 94800, low: 92900, close: 94400, volume: 28400 },
      { timestamp: '2025-01-02', open: 94400, high: 96900, low: 94100, close: 96500, volume: 34100 },
      { timestamp: '2025-01-03', open: 96500, high: 98200, low: 95800, close: 97900, volume: 31900 },
      { timestamp: '2025-01-04', open: 97900, high: 98500, low: 97100, close: 98100, volume: 22500 },
      { timestamp: '2025-01-05', open: 98100, high: 99400, low: 97600, close: 99100, volume: 25600 },
      { timestamp: '2025-01-06', open: 99100, high: 102300, low: 98900, close: 101800, volume: 45200 },
      { timestamp: '2025-01-07', open: 101800, high: 102100, low: 96200, close: 96900, volume: 51800 },
      { timestamp: '2025-01-08', open: 96900, high: 97300, low: 94400, close: 95100, volume: 42900 },
      { timestamp: '2025-01-09', open: 95100, high: 95600, low: 92100, close: 92600, volume: 47100 },
      { timestamp: '2025-01-10', open: 92600, high: 95300, low: 92200, close: 94700, volume: 38900 },
      { timestamp: '2025-01-11', open: 94700, high: 95100, low: 93800, close: 94500, volume: 21400 },
      { timestamp: '2025-01-12', open: 94500, high: 95400, low: 93900, close: 94900, volume: 20800 },
      { timestamp: '2025-01-13', open: 94900, high: 95200, low: 90500, close: 93800, volume: 53400 },
      { timestamp: '2025-01-14', open: 93800, high: 97100, low: 93400, close: 96600, volume: 39600 },
      { timestamp: '2025-01-15', open: 96600, high: 100400, low: 96300, close: 99800, volume: 48700 },
      { timestamp: '2025-01-16', open: 99800, high: 100900, low: 98700, close: 100100, volume: 36200 },
      { timestamp: '2025-01-17', open: 100100, high: 104600, low: 99900, close: 104100, volume: 56100 },
      { timestamp: '2025-01-18', open: 104100, high: 105200, low: 102800, close: 104500, volume: 33400 },
      { timestamp: '2025-01-19', open: 104500, high: 106100, low: 100700, close: 101900, volume: 49800 },
      { timestamp: '2025-01-20', open: 101900, high: 108200, low: 101200, close: 106400, volume: 68200 },
      { timestamp: '2025-01-21', open: 106400, high: 107100, low: 103500, close: 105800, volume: 44100 },
      { timestamp: '2025-01-22', open: 105800, high: 106200, low: 103100, close: 103700, volume: 37500 },
      { timestamp: '2025-01-23', open: 103700, high: 105400, low: 102200, close: 104200, volume: 39100 },
      { timestamp: '2025-01-24', open: 104200, high: 106000, low: 103800, close: 104900, volume: 32800 },
      { timestamp: '2025-01-25', open: 104900, high: 105300, low: 104100, close: 104700, volume: 19900 },
      { timestamp: '2025-01-26', open: 104700, high: 105100, low: 102400, close: 102800, volume: 26300 },
      { timestamp: '2025-01-27', open: 102800, high: 103200, low: 98400, close: 101600, volume: 57900 },
      { timestamp: '2025-01-28', open: 101600, high: 103500, low: 100400, close: 101300, volume: 36800 },
      { timestamp: '2025-01-29', open: 101300, high: 104400, low: 101100, close: 103900, volume: 41200 },
      { timestamp: '2025-01-30', open: 103900, high: 105800, low: 103400, close: 104800, volume: 38400 },
    ],
  },
  'SPY-HIST': {
    symbol: 'SPY-HIST',
    name: 'S&P 500 ETF Historical Reference Sample (30 Daily Bars)',
    assetClass: 'equity_index',
    timeframe: '1D',
    datasetSource: 'Static Audited Historical Reference Series (Non-Live)',
    periodStart: '2025-01-02',
    periodEnd: '2025-02-13',
    isLiveFeed: false,
    provenanceNotice:
      'Verified static historical daily OHLCV reference series for deterministic indicator and backtest verification. Not a live market price feed.',
    candles: [
      { timestamp: '2025-01-02', open: 589.2, high: 591.4, low: 581.5, close: 584.6, volume: 51200000 },
      { timestamp: '2025-01-03', open: 587.1, high: 592.8, low: 586.4, close: 591.9, volume: 42100000 },
      { timestamp: '2025-01-06', open: 596.0, high: 599.7, low: 593.5, close: 595.4, volume: 47800000 },
      { timestamp: '2025-01-07', open: 597.2, high: 597.8, low: 586.9, close: 588.6, volume: 53900000 },
      { timestamp: '2025-01-08', open: 588.9, high: 590.6, low: 585.3, close: 589.5, volume: 44600000 },
      { timestamp: '2025-01-10', open: 585.1, high: 586.2, low: 578.8, close: 580.5, volume: 64100000 },
      { timestamp: '2025-01-13', open: 575.9, high: 581.9, low: 575.1, close: 581.4, volume: 49200000 },
      { timestamp: '2025-01-14', open: 583.4, high: 584.8, low: 578.6, close: 582.2, volume: 43800000 },
      { timestamp: '2025-01-15', open: 590.3, high: 593.9, low: 589.1, close: 592.8, volume: 55100000 },
      { timestamp: '2025-01-16', open: 594.1, high: 594.5, low: 590.2, close: 591.6, volume: 41700000 },
      { timestamp: '2025-01-17', open: 596.8, high: 599.4, low: 595.7, close: 597.6, volume: 48300000 },
      { timestamp: '2025-01-21', open: 600.4, high: 603.1, low: 598.8, close: 602.9, volume: 46500000 },
      { timestamp: '2025-01-22', open: 605.9, high: 607.8, low: 604.9, close: 606.4, volume: 45900000 },
      { timestamp: '2025-01-23', open: 605.7, high: 609.7, low: 605.1, close: 609.6, volume: 41200000 },
      { timestamp: '2025-01-24', open: 609.8, high: 610.8, low: 606.8, close: 607.9, volume: 39800000 },
      { timestamp: '2025-01-27', open: 594.8, high: 600.1, low: 594.1, close: 599.4, volume: 71400000 },
      { timestamp: '2025-01-28', open: 600.6, high: 605.4, low: 597.9, close: 604.5, volume: 44900000 },
      { timestamp: '2025-01-29', open: 603.7, high: 604.3, low: 599.2, close: 601.8, volume: 42300000 },
      { timestamp: '2025-01-30', open: 603.9, high: 606.6, low: 600.7, close: 605.0, volume: 39100000 },
      { timestamp: '2025-01-31', open: 607.5, high: 609.9, low: 601.1, close: 601.8, volume: 58700000 },
      { timestamp: '2025-02-03', open: 592.7, high: 600.3, low: 590.5, close: 597.8, volume: 63200000 },
      { timestamp: '2025-02-04', open: 598.4, high: 602.3, low: 597.4, close: 601.8, volume: 38400000 },
      { timestamp: '2025-02-05', open: 600.6, high: 604.4, low: 598.6, close: 604.2, volume: 37900000 },
      { timestamp: '2025-02-06', open: 605.0, high: 606.5, low: 602.7, close: 606.3, volume: 35600000 },
      { timestamp: '2025-02-07', open: 606.9, high: 608.1, low: 599.9, close: 600.8, volume: 51100000 },
      { timestamp: '2025-02-10', open: 604.0, high: 605.5, low: 602.7, close: 604.9, volume: 34200000 },
      { timestamp: '2025-02-11', open: 602.6, high: 605.7, low: 602.4, close: 605.3, volume: 32900000 },
      { timestamp: '2025-02-12', open: 599.2, high: 604.4, low: 598.5, close: 603.4, volume: 46700000 },
      { timestamp: '2025-02-13', open: 604.5, high: 610.2, low: 603.8, close: 609.7, volume: 44800000 },
      { timestamp: '2025-02-14', open: 609.9, high: 610.9, low: 608.6, close: 609.5, volume: 31500000 },
    ],
  },
};

function computeSmaSeries(closes: number[], period: number): Array<number | null> {
  const out: Array<number | null> = [];
  for (let i = 0; i < closes.length; i++) {
    if (i + 1 < period) {
      out.push(null);
      continue;
    }
    let sum = 0;
    for (let j = i - period + 1; j <= i; j++) {
      sum += closes[j];
    }
    out.push(Number((sum / period).toFixed(4)));
  }
  return out;
}

function computeEmaSeries(closes: number[], period: number): Array<number | null> {
  const out: Array<number | null> = [];
  const k = 2 / (period + 1);
  let ema: number | null = null;
  for (let i = 0; i < closes.length; i++) {
    if (i + 1 < period) {
      out.push(null);
      continue;
    }
    if (ema === null) {
      let sum = 0;
      for (let j = i - period + 1; j <= i; j++) sum += closes[j];
      ema = sum / period;
    } else {
      ema = closes[i] * k + ema * (1 - k);
    }
    out.push(Number(ema.toFixed(4)));
  }
  return out;
}

function computeRsiSeries(closes: number[], period = 14): Array<number | null> {
  if (closes.length <= period) {
    return closes.map(() => null);
  }
  const out: Array<number | null> = new Array(period).fill(null);
  let avgGain = 0;
  let avgLoss = 0;
  for (let i = 1; i <= period; i++) {
    const delta = closes[i] - closes[i - 1];
    if (delta >= 0) avgGain += delta;
    else avgLoss += Math.abs(delta);
  }
  avgGain /= period;
  avgLoss /= period;

  const calcRsi = (g: number, l: number) => {
    if (l === 0) return 100;
    const rs = g / l;
    return Number((100 - 100 / (1 + rs)).toFixed(2));
  };

  out.push(calcRsi(avgGain, avgLoss));

  for (let i = period + 1; i < closes.length; i++) {
    const delta = closes[i] - closes[i - 1];
    const gain = delta > 0 ? delta : 0;
    const loss = delta < 0 ? Math.abs(delta) : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    out.push(calcRsi(avgGain, avgLoss));
  }

  return out;
}

export function computeTechnicalIndicatorsAndRisk(params: {
  symbol: string;
  customCandles?: OhlcvCandle[];
}): {
  symbol: string;
  liveDataStatus: 'historical_reference_dataset' | 'user_supplied_series' | 'unavailable_unconfigured';
  isLiveFeed: false;
  datasetSource: string;
  provenanceNotice: string;
  candleCount: number;
  latestCandle: OhlcvCandle | null;
  indicators: {
    sma10: number | null;
    sma20: number | null;
    ema12: number | null;
    ema26: number | null;
    macdLine: number | null;
    rsi14: number | null;
    bollingerUpper20: number | null;
    bollingerLower20: number | null;
  } | null;
  riskMetrics: {
    cumulativeReturnPct: number;
    annualizedVolatilityPct: number;
    sharpeRatio: number;
    maxDrawdownPct: number;
  } | null;
} {
  const symbolKey = (params.symbol || '').trim().toUpperCase();
  const hasCustom = Array.isArray(params.customCandles) && params.customCandles.length >= 5;
  const builtin = VERIFIED_HISTORICAL_DATASETS[symbolKey];

  if (!hasCustom && !builtin) {
    return {
      symbol: symbolKey || 'UNKNOWN',
      liveDataStatus: 'unavailable_unconfigured',
      isLiveFeed: false,
      datasetSource: 'None (No live market data provider configured)',
      provenanceNotice: `Live market data for "${symbolKey}" is not configured. ULTRON never fabricates or hallucinates live market prices. Select a verified historical reference dataset (${Object.keys(VERIFIED_HISTORICAL_DATASETS).join(', ')}) or supply your own OHLCV series.`,
      candleCount: 0,
      latestCandle: null,
      indicators: null,
      riskMetrics: null,
    };
  }

  const candles: readonly OhlcvCandle[] = hasCustom
    ? params.customCandles!.map((c) => ({
        timestamp: String(c.timestamp || ''),
        open: Number(c.open),
        high: Number(c.high),
        low: Number(c.low),
        close: Number(c.close),
        volume: Number(c.volume || 0),
      }))
    : builtin.candles;

  const closes = candles.map((c) => c.close);
  const sma10Arr = computeSmaSeries(closes, 10);
  const sma20Arr = computeSmaSeries(closes, 20);
  const ema12Arr = computeEmaSeries(closes, 12);
  const ema26Arr = computeEmaSeries(closes, 26);
  const rsi14Arr = computeRsiSeries(closes, 14);

  const lastIdx = closes.length - 1;
  const sma20 = sma20Arr[lastIdx] ?? null;
  let bollingerUpper20: number | null = null;
  let bollingerLower20: number | null = null;
  if (sma20 !== null && closes.length >= 20) {
    const windowSlice = closes.slice(-20);
    const variance =
      windowSlice.reduce((acc, val) => acc + (val - sma20) ** 2, 0) / windowSlice.length;
    const stdDev = Math.sqrt(variance);
    bollingerUpper20 = Number((sma20 + 2 * stdDev).toFixed(4));
    bollingerLower20 = Number((sma20 - 2 * stdDev).toFixed(4));
  }

  const ema12 = ema12Arr[lastIdx] ?? null;
  const ema26 = ema26Arr[lastIdx] ?? null;
  const macdLine =
    ema12 !== null && ema26 !== null ? Number((ema12 - ema26).toFixed(4)) : null;

  // Risk metrics across the series
  const dailyReturns: number[] = [];
  let peak = closes[0];
  let maxDrawdown = 0;
  for (let i = 1; i < closes.length; i++) {
    const r = (closes[i] - closes[i - 1]) / closes[i - 1];
    dailyReturns.push(r);
    if (closes[i] > peak) peak = closes[i];
    const dd = (peak - closes[i]) / peak;
    if (dd > maxDrawdown) maxDrawdown = dd;
  }

  const meanReturn =
    dailyReturns.length > 0
      ? dailyReturns.reduce((a, b) => a + b, 0) / dailyReturns.length
      : 0;
  const returnVariance =
    dailyReturns.length > 1
      ? dailyReturns.reduce((acc, r) => acc + (r - meanReturn) ** 2, 0) /
        (dailyReturns.length - 1)
      : 0;
  const dailyStd = Math.sqrt(returnVariance);
  const annualizedVol = dailyStd * Math.sqrt(252) * 100;
  const sharpe = dailyStd > 0 ? (meanReturn / dailyStd) * Math.sqrt(252) : 0;
  const cumulativeReturnPct = ((closes[lastIdx] - closes[0]) / closes[0]) * 100;

  return {
    symbol: hasCustom ? symbolKey || 'CUSTOM-SERIES' : builtin.symbol,
    liveDataStatus: hasCustom ? 'user_supplied_series' : 'historical_reference_dataset',
    isLiveFeed: false,
    datasetSource: hasCustom
      ? 'Caller-Supplied Historical OHLCV Series'
      : builtin.datasetSource,
    provenanceNotice: hasCustom
      ? 'Indicators and risk metrics computed deterministically on caller-supplied OHLCV bars.'
      : builtin.provenanceNotice,
    candleCount: candles.length,
    latestCandle: candles[lastIdx] || null,
    indicators: {
      sma10: sma10Arr[lastIdx] ?? null,
      sma20,
      ema12,
      ema26,
      macdLine,
      rsi14: rsi14Arr[lastIdx] ?? null,
      bollingerUpper20,
      bollingerLower20,
    },
    riskMetrics: {
      cumulativeReturnPct: Number(cumulativeReturnPct.toFixed(2)),
      annualizedVolatilityPct: Number(annualizedVol.toFixed(2)),
      sharpeRatio: Number(sharpe.toFixed(2)),
      maxDrawdownPct: Number((maxDrawdown * 100).toFixed(2)),
    },
  };
}

export interface BacktestSimulationResult {
  simulationTag: '[SIMULATION / HISTORICAL BACKTEST ONLY]';
  symbol: string;
  strategyType: 'sma_crossover' | 'rsi_mean_reversion';
  datasetSource: string;
  initialCapitalUsd: number;
  finalEquityUsd: number;
  totalReturnPct: number;
  benchmarkBuyHoldReturnPct: number;
  maxDrawdownPct: number;
  sharpeRatio: number;
  totalTrades: number;
  winRatePct: number;
  feeBps: number;
  slippageBps: number;
  totalFeesPaidUsd: number;
  trades: Array<{
    entryDate: string;
    exitDate: string;
    entryPrice: number;
    exitPrice: number;
    quantity: number;
    netPnlUsd: number;
    returnPct: number;
  }>;
  equityCurve: Array<{ timestamp: string; equityUsd: number }>;
  riskDisclaimer: string;
}

export function runHistoricalStrategyBacktest(params: {
  symbol?: string;
  strategyType?: 'sma_crossover' | 'rsi_mean_reversion';
  fastPeriod?: number;
  slowPeriod?: number;
  initialCapitalUsd?: number;
  feeBps?: number;
  slippageBps?: number;
  customCandles?: OhlcvCandle[];
}): BacktestSimulationResult {
  const symbolKey = (params.symbol || 'BTC-USD-HIST').trim().toUpperCase();
  const hasCustom = Array.isArray(params.customCandles) && params.customCandles.length >= 10;
  const builtin = VERIFIED_HISTORICAL_DATASETS[symbolKey] || VERIFIED_HISTORICAL_DATASETS['BTC-USD-HIST'];
  const candles = hasCustom ? params.customCandles! : builtin.candles;

  const strategyType =
    params.strategyType === 'rsi_mean_reversion' ? 'rsi_mean_reversion' : 'sma_crossover';
  const fastPeriod = Math.max(2, Math.min(20, Number(params.fastPeriod) || 5));
  const slowPeriod = Math.max(fastPeriod + 1, Math.min(50, Number(params.slowPeriod) || 12));
  const initialCapitalUsd = Math.max(100, Math.min(10_000_000, Number(params.initialCapitalUsd) || 100_000));
  const feeBps = Math.max(0, Math.min(200, Number(params.feeBps ?? 10)));
  const slippageBps = Math.max(0, Math.min(200, Number(params.slippageBps ?? 5)));

  const closes = candles.map((c) => c.close);
  const fastSma = computeSmaSeries(closes, fastPeriod);
  const slowSma = computeSmaSeries(closes, slowPeriod);
  const rsiSeries = computeRsiSeries(closes, 10);

  let cash = initialCapitalUsd;
  let positionQty = 0;
  let entryPrice = 0;
  let entryDate = '';
  let totalFeesPaidUsd = 0;
  const trades: BacktestSimulationResult['trades'] = [];
  const equityCurve: Array<{ timestamp: string; equityUsd: number }> = [];

  for (let i = 0; i < candles.length; i++) {
    const bar = candles[i];
    const price = bar.close;

    let buySignal = false;
    let sellSignal = false;

    if (strategyType === 'sma_crossover') {
      const f = fastSma[i];
      const s = slowSma[i];
      if (f !== null && s !== null) {
        if (f > s && positionQty === 0) buySignal = true;
        else if (f < s && positionQty > 0) sellSignal = true;
      }
    } else {
      const r = rsiSeries[i];
      if (r !== null) {
        if (r < 42 && positionQty === 0) buySignal = true;
        else if (r > 58 && positionQty > 0) sellSignal = true;
      }
    }

    const isLastBar = i === candles.length - 1;
    if (buySignal && !isLastBar && positionQty === 0) {
      const execPrice = price * (1 + slippageBps / 10_000);
      const feeRate = feeBps / 10_000;
      const investableCash = cash / (1 + feeRate);
      const feeUsd = cash - investableCash;
      positionQty = investableCash / execPrice;
      entryPrice = execPrice;
      entryDate = bar.timestamp;
      totalFeesPaidUsd += feeUsd;
      cash = 0;
    } else if ((sellSignal || isLastBar) && positionQty > 0) {
      const execPrice = price * (1 - slippageBps / 10_000);
      const grossProceeds = positionQty * execPrice;
      const feeUsd = grossProceeds * (feeBps / 10_000);
      const netProceeds = grossProceeds - feeUsd;
      totalFeesPaidUsd += feeUsd;
      const costBasis = positionQty * entryPrice;
      const netPnlUsd = netProceeds - costBasis;
      const returnPct = ((netProceeds - costBasis) / costBasis) * 100;

      trades.push({
        entryDate,
        exitDate: bar.timestamp,
        entryPrice: Number(entryPrice.toFixed(2)),
        exitPrice: Number(execPrice.toFixed(2)),
        quantity: Number(positionQty.toFixed(6)),
        netPnlUsd: Number(netPnlUsd.toFixed(2)),
        returnPct: Number(returnPct.toFixed(2)),
      });

      cash = netProceeds;
      positionQty = 0;
    }

    const currentEquity = cash + positionQty * price;
    equityCurve.push({
      timestamp: bar.timestamp,
      equityUsd: Number(currentEquity.toFixed(2)),
    });
  }

  const finalEquityUsd = equityCurve[equityCurve.length - 1]?.equityUsd ?? initialCapitalUsd;
  const totalReturnPct = ((finalEquityUsd - initialCapitalUsd) / initialCapitalUsd) * 100;
  const benchmarkBuyHoldReturnPct =
    ((closes[closes.length - 1] - closes[0]) / closes[0]) * 100;

  let peakEq = initialCapitalUsd;
  let maxDd = 0;
  const eqReturns: number[] = [];
  for (let i = 0; i < equityCurve.length; i++) {
    const eq = equityCurve[i].equityUsd;
    if (eq > peakEq) peakEq = eq;
    const dd = (peakEq - eq) / peakEq;
    if (dd > maxDd) maxDd = dd;
    if (i > 0) {
      eqReturns.push((eq - equityCurve[i - 1].equityUsd) / equityCurve[i - 1].equityUsd);
    }
  }

  const meanEqRet =
    eqReturns.length > 0 ? eqReturns.reduce((a, b) => a + b, 0) / eqReturns.length : 0;
  const eqVar =
    eqReturns.length > 1
      ? eqReturns.reduce((acc, r) => acc + (r - meanEqRet) ** 2, 0) / (eqReturns.length - 1)
      : 0;
  const eqStd = Math.sqrt(eqVar);
  const sharpeRatio = eqStd > 0 ? (meanEqRet / eqStd) * Math.sqrt(252) : 0;
  const wins = trades.filter((t) => t.netPnlUsd > 0).length;
  const winRatePct = trades.length > 0 ? (wins / trades.length) * 100 : 0;

  return {
    simulationTag: '[SIMULATION / HISTORICAL BACKTEST ONLY]',
    symbol: hasCustom ? symbolKey : builtin.symbol,
    strategyType,
    datasetSource: hasCustom ? 'Caller-Supplied Historical Series' : builtin.datasetSource,
    initialCapitalUsd,
    finalEquityUsd: Number(finalEquityUsd.toFixed(2)),
    totalReturnPct: Number(totalReturnPct.toFixed(2)),
    benchmarkBuyHoldReturnPct: Number(benchmarkBuyHoldReturnPct.toFixed(2)),
    maxDrawdownPct: Number((maxDd * 100).toFixed(2)),
    sharpeRatio: Number(sharpeRatio.toFixed(2)),
    totalTrades: trades.length,
    winRatePct: Number(winRatePct.toFixed(2)),
    feeBps,
    slippageBps,
    totalFeesPaidUsd: Number(totalFeesPaidUsd.toFixed(2)),
    trades,
    equityCurve,
    riskDisclaimer:
      'HISTORICAL SIMULATION ONLY: Backtest results are computed on historical reference data with simulated fee and slippage assumptions. Past performance does not guarantee future results, and this tool does not constitute financial or investment advice.',
  };
}

function createInitialPaperAccount(callerKey: string): PaperTradingAccountState {
  return {
    ownerKey: callerKey,
    simulationBanner: '[SIMULATION / PAPER TRADING ONLY — NO REAL FUNDS OR LIVE ORDERS]',
    liveTradingAllowed: false,
    initialVirtualBalanceUsd: 100_000,
    cashBalanceUsd: 100_000,
    positions: {},
    transactions: [],
    totalRealizedPnlUsd: 0,
    totalFeesPaidUsd: 0,
    updatedAt: Date.now(),
  };
}

export function getPaperTradingAccount(callerKey: string): PaperTradingAccountState {
  const state = loadStudioState();
  if (!state.paperTradingByCaller[callerKey]) {
    state.paperTradingByCaller[callerKey] = createInitialPaperAccount(callerKey);
    persistStudioState(state);
  }
  return state.paperTradingByCaller[callerKey];
}

export function resetPaperTradingAccount(callerKey: string): PaperTradingAccountState {
  const state = loadStudioState();
  const fresh = createInitialPaperAccount(callerKey);
  state.paperTradingByCaller[callerKey] = fresh;
  persistStudioState(state);
  return fresh;
}

export function submitPaperTradingOrder(params: {
  callerKey: string;
  symbol: string;
  side: 'buy' | 'sell';
  quantity: number;
  referencePrice?: number;
  feeBps?: number;
  slippageBps?: number;
  executionMode?: string;
  realMoney?: boolean;
  brokerApiKey?: string;
  exchangeSecret?: string;
}): {
  account: PaperTradingAccountState;
  transaction: PaperTradingTransaction;
} {
  // NON-NEGOTIABLE SECURITY GATE (Section 9): Hard block any attempt at live trading or broker credentials
  if (
    params.executionMode === 'live' ||
    params.realMoney === true ||
    Boolean(params.brokerApiKey) ||
    Boolean(params.exchangeSecret)
  ) {
    throw new StudioValidationError(
      'Live trading, real-money order routing, and broker/exchange credential storage are strictly disabled in ULTRON AI. Only [SIMULATION / PAPER TRADING ONLY] is permitted.',
      403,
      'LIVE_TRADING_DISABLED',
    );
  }

  const callerKey = (params.callerKey || '').trim();
  if (!callerKey) {
    throw new StudioValidationError('Caller key is required.', 401, 'CALLER_REQUIRED');
  }

  const symbol = (params.symbol || '').trim().toUpperCase().slice(0, 24);
  if (!symbol) {
    throw new StudioValidationError('Ticker symbol is required.', 400, 'SYMBOL_REQUIRED');
  }

  const side = params.side;
  if (side !== 'buy' && side !== 'sell') {
    throw new StudioValidationError('Order side must be "buy" or "sell".', 400, 'INVALID_ORDER_SIDE');
  }

  const quantity = Number(params.quantity);
  if (!Number.isFinite(quantity) || quantity <= 0) {
    throw new StudioValidationError('Order quantity must be a positive number.', 400, 'INVALID_QUANTITY');
  }

  const builtin = VERIFIED_HISTORICAL_DATASETS[symbol];
  const latestDatasetPrice = builtin?.candles[builtin.candles.length - 1]?.close;
  const requestedPrice =
    typeof params.referencePrice === 'number' && Number.isFinite(params.referencePrice) && params.referencePrice > 0
      ? params.referencePrice
      : latestDatasetPrice;

  if (!requestedPrice || requestedPrice <= 0) {
    throw new StudioValidationError(
      `Reference simulation price is required for "${symbol}" because no live price feed is connected and ULTRON never fabricates market prices.`,
      400,
      'SIMULATION_PRICE_REQUIRED',
    );
  }

  const feeBps = Math.max(0, Math.min(200, Number(params.feeBps ?? 10)));
  const slippageBps = Math.max(0, Math.min(200, Number(params.slippageBps ?? 5)));

  const state = loadStudioState();
  const account = state.paperTradingByCaller[callerKey]
    ? {
        ...state.paperTradingByCaller[callerKey],
        positions: { ...state.paperTradingByCaller[callerKey].positions },
        transactions: [...state.paperTradingByCaller[callerKey].transactions],
      }
    : createInitialPaperAccount(callerKey);

  const executedPriceWithSlippage =
    side === 'buy'
      ? Number((requestedPrice * (1 + slippageBps / 10_000)).toFixed(4))
      : Number((requestedPrice * (1 - slippageBps / 10_000)).toFixed(4));

  const notionalUsd = quantity * executedPriceWithSlippage;
  const feePaidUsd = Number((notionalUsd * (feeBps / 10_000)).toFixed(2));
  let realizedPnlUsd = 0;

  if (side === 'buy') {
    const totalCostUsd = notionalUsd + feePaidUsd;
    if (totalCostUsd > account.cashBalanceUsd) {
      throw new StudioValidationError(
        `Insufficient virtual cash balance ($${account.cashBalanceUsd.toFixed(2)} available, order requires $${totalCostUsd.toFixed(2)} including fees & slippage).`,
        400,
        'INSUFFICIENT_VIRTUAL_BALANCE',
      );
    }

    const existingPos = account.positions[symbol];
    const prevQty = existingPos ? existingPos.quantity : 0;
    const prevCost = existingPos ? existingPos.quantity * existingPos.averageEntryPrice : 0;
    const newQty = prevQty + quantity;
    const newAvgEntry = (prevCost + notionalUsd) / newQty;

    account.cashBalanceUsd = Number((account.cashBalanceUsd - totalCostUsd).toFixed(2));
    account.positions[symbol] = {
      symbol,
      quantity: Number(newQty.toFixed(6)),
      averageEntryPrice: Number(newAvgEntry.toFixed(4)),
      lastMarkedPrice: requestedPrice,
      unrealizedPnlUsd: Number(((requestedPrice - newAvgEntry) * newQty).toFixed(2)),
    };
  } else {
    const existingPos = account.positions[symbol];
    if (!existingPos || existingPos.quantity < quantity) {
      throw new StudioValidationError(
        `Insufficient simulated position in ${symbol} to sell ${quantity} units (current position: ${existingPos?.quantity ?? 0}).`,
        400,
        'INSUFFICIENT_POSITION_QUANTITY',
      );
    }

    const costBasisOfSold = quantity * existingPos.averageEntryPrice;
    const netProceeds = notionalUsd - feePaidUsd;
    realizedPnlUsd = Number((netProceeds - costBasisOfSold).toFixed(2));

    account.cashBalanceUsd = Number((account.cashBalanceUsd + netProceeds).toFixed(2));
    account.totalRealizedPnlUsd = Number((account.totalRealizedPnlUsd + realizedPnlUsd).toFixed(2));

    const remainingQty = Number((existingPos.quantity - quantity).toFixed(6));
    if (remainingQty <= 0.000001) {
      delete account.positions[symbol];
    } else {
      account.positions[symbol] = {
        ...existingPos,
        quantity: remainingQty,
        lastMarkedPrice: requestedPrice,
        unrealizedPnlUsd: Number(
          ((requestedPrice - existingPos.averageEntryPrice) * remainingQty).toFixed(2),
        ),
      };
    }
  }

  account.totalFeesPaidUsd = Number((account.totalFeesPaidUsd + feePaidUsd).toFixed(2));
  account.updatedAt = Date.now();

  const transaction: PaperTradingTransaction = {
    transactionId: `simtx_${crypto.randomBytes(6).toString('hex')}`,
    timestamp: account.updatedAt,
    symbol,
    side,
    quantity,
    requestedPrice,
    executedPriceWithSlippage,
    feePaidUsd,
    slippageBps,
    feeBps,
    realizedPnlUsd,
    simulationTag: '[SIMULATION / PAPER TRADING ONLY]',
  };

  account.transactions = [...account.transactions, transaction].slice(-100);
  state.paperTradingByCaller[callerKey] = account;
  persistStudioState(state);

  return {
    account,
    transaction,
  };
}

export async function hydrateStudioStateForCallerFromCloud(callerKey: string): Promise<void> {
  const data = await loadStudioCallerStateCloud<PersistedStudioState>(callerKey);
  if (!data) return;
  const state = loadStudioState();
  if (data.toolVotes) state.toolVotes = data.toolVotes;
  if (data.toolReviews) state.toolReviews = data.toolReviews;
  if (data.creativeProjectsByCaller) state.creativeProjectsByCaller = data.creativeProjectsByCaller;
  if (data.memoryPalacesByCaller) state.memoryPalacesByCaller = data.memoryPalacesByCaller;
  if (data.flashcardsByCaller) state.flashcardsByCaller = data.flashcardsByCaller;
  if (data.skillChallengesByCaller) state.skillChallengesByCaller = data.skillChallengesByCaller;
  if (data.habitsByCaller) state.habitsByCaller = data.habitsByCaller;
  if (data.paperTradingByCaller) state.paperTradingByCaller = data.paperTradingByCaller;
}

export async function persistStudioStateForCallerToCloud(callerKey: string): Promise<void> {
  const state = loadStudioState();
  await saveStudioCallerStateCloud(callerKey, state);
}
