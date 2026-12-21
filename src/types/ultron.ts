export type ChatMode = 'normal' | 'fast' | 'debate';
export type OutputType = 'chat' | 'image' | 'video';
export type MediaType = 'none' | 'image' | 'svg' | 'video' | 'canvas';
export type DrawerType = 'roles' | 'skills' | 'connectors' | 'drive' | null;
export type CouncilMemberId = 'logic' | 'challenger' | 'verifier' | 'judge' | 'fast';

export type ThemeId =
  | 'ultron-crimson'
  | 'gemini-nebula'
  | 'emerald-matrix'
  | 'solar-obsidian'
  | 'pure-daylight';

export type AutoVoiceMode = 'off' | 'judge-only' | 'debate-and-judge';

export type WebSearchPreference = 'auto' | 'on' | 'off';

export type ResearchGroundingStatus =
  | 'grounded'
  | 'grounded_no_sources'
  | 'partial'
  | 'unavailable'
  | 'not_requested';

export interface ResearchGroundingReport {
  status: ResearchGroundingStatus;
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

export interface AttachmentContextReportItem {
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
  items: AttachmentContextReportItem[];
}

export interface GroundedCitation {
  title: string;
  uri: string;
  domain?: string;
  canonicalUri?: string;
  supportedClaimCount?: number;
  sourceType?: 'web_search' | 'fetched_url';
}

export interface ThinkingStep {
  turnId?: string;
  id?: CouncilMemberId;
  role: string;
  model: string;
  summary: string;
  round?: 1 | 2;
  replyTo?: string;
  fallbackUsed?: boolean;
  citations?: GroundedCitation[];
}

export interface CapabilityBadgeUI {
  capability: string;
  label: string;
  intent?: string;
  toolsUsed?: string[];
  risk?: 'safe' | 'consequential';
  active: boolean;
  supported: boolean;
  reason?: string;
}

export interface TaskStepUI {
  id: string;
  title: string;
  description: string;
  actionType: string;
  capability?: string;
  executable?: boolean;
  dependsOn?: string[];
  risk: 'safe' | 'consequential';
  status:
    | 'pending'
    | 'running'
    | 'waiting_approval'
    | 'paused'
    | 'completed'
    | 'failed'
    | 'cancelled'
    | 'unknown_outcome';
  params?: Record<string, unknown>;
  result?: string;
  error?: string;
  retryCount?: number;
  maxRetries?: number;
  approvalToken?: string;
  approvalExpiresAt?: number;
  executionReceipt?: string;
  reconciledBy?: 'server_ledger' | 'state_probe' | 'manual_failure_ack';
  startedAt?: number;
  completedAt?: number;
  updatedAt?: number;
}

export interface TaskCompletionReportUI {
  taskId?: string;
  goal?: string;
  status:
    | 'planning'
    | 'running'
    | 'waiting_approval'
    | 'paused'
    | 'completed'
    | 'failed'
    | 'cancelled';
  completedSteps: number;
  failedSteps: number;
  unknownOutcomeSteps: number;
  pendingSteps: number;
  totalSteps: number;
  summary: string;
  accomplished?: string[];
  outputsProduced?: string[];
  failures?: string[];
  remainingWork?: string[];
  completedAt?: number;
}

export interface TaskPlanUI {
  taskId: string;
  threadId?: string;
  goal: string;
  status:
    | 'planning'
    | 'running'
    | 'waiting_approval'
    | 'paused'
    | 'completed'
    | 'failed'
    | 'cancelled';
  planVersion?: number;
  steps: TaskStepUI[];
  currentStepIndex: number;
  capabilityBadges?: CapabilityBadgeUI[];
  pauseReason?: string;
  completionReport?: TaskCompletionReportUI;
  createdAt?: number;
  updatedAt?: number;
}

export interface PlaceResultCardUI {
  id: string;
  markerNumber: number;
  name: string;
  category: string;
  formattedAddress: string;
  coordinates: {
    latitude: number;
    longitude: number;
  };
  rating?: number;
  userRatingCount?: number;
  openNow?: boolean;
  priceLevel?: string;
  phoneNumber?: string;
  websiteUri?: string;
  distanceKm?: number;
  distanceLabel?: string;
  googleMapsUrl: string;
  directionsUrl: string;
  source: 'google_maps' | 'openstreetmap' | 'verified_geodata';
  summary?: string;
}

export interface RouteSummaryResultUI {
  originLabel: string;
  destinationLabel: string;
  originCoordinates: {
    latitude: number;
    longitude: number;
  };
  destinationCoordinates: {
    latitude: number;
    longitude: number;
  };
  distanceKm: number;
  distanceLabel: string;
  durationMinutes: number | null;
  durationLabel: string;
  travelMode: 'driving' | 'walking' | 'bicycling' | 'transit';
  googleMapsDirectionsUrl: string;
  source: 'google_maps' | 'openstreetmap_osrm' | 'geodesic_estimate';
  provenance?: 'verified_provider_route' | 'estimated_geodesic' | 'external_navigation_handoff';
  travelModeSupported?: boolean;
  isEstimate?: boolean;
  geometryCoordinates?: Array<{ latitude: number; longitude: number }>;
  stepsSummary?: string[];
  notice?: string;
}

export interface MapPayloadUI {
  intent: 'place_search' | 'nearby_search' | 'route_directions' | 'area_exploration';
  query: string;
  locationLabel?: string;
  center: {
    latitude: number;
    longitude: number;
  };
  zoom: number;
  provider: 'google_maps' | 'open_source_routing' | 'openstreetmap';
  attribution: string;
  places: PlaceResultCardUI[];
  route?: RouteSummaryResultUI;
  externalGoogleMapsUrl: string;
  requiresUserLocationPrompt?: boolean;
  note?: string;
}

export type PromptEnhancementLevel = 'light' | 'detailed' | 'professional' | 'technical';

export type SkillPermission =
  | 'read_files'
  | 'write_files'
  | 'network_access'
  | 'conversation_context'
  | 'attachments'
  | 'location';

export interface WorkspaceDocumentItem {
  id: string;
  threadId?: string;
  title: string;
  kind: 'document' | 'code_widget' | 'report' | 'proposal';
  content: string;
  updatedAt: number;
}

export interface ChatMessage {
  id: string;
  threadId: string;
  ownerId: string;
  sender: 'user' | 'assistant';
  content: string;
  mode: ChatMode;
  outputType: OutputType;
  thinkingLabel?: string;
  thinkingSteps?: ThinkingStep[];
  citations?: GroundedCitation[];
  groundingRequested?: boolean;
  groundingUsed?: boolean;
  groundingUnavailable?: boolean;
  judgeGroundingUnavailable?: boolean;
  groundingNotice?: string;
  researchReport?: ResearchGroundingReport;
  attachmentReport?: AttachmentContextReport;
  capabilityBadges?: CapabilityBadgeUI[];
  taskPlan?: TaskPlanUI;
  mapPayload?: MapPayloadUI;
  mediaType?: MediaType;
  mediaBadge?: string;
  mediaPayload?: string;
  enhancedPrompt?: string;
  mediaAspectRatio?: string;
  mediaStyle?: string;
  attachmentsMeta?: string[];
  pdfRequested?: boolean;
  usedMemories?: string[];
  fallbackUsed?: boolean;
  createdAt: number;
}

export type ThreadLabelId = 'work' | 'research' | 'personal' | 'code' | 'ideas';

export interface ThreadLabelConfig {
  id: ThreadLabelId;
  name: string;
  color: string;
  bg: string;
  border: string;
}

export const THREAD_LABELS: ThreadLabelConfig[] = [
  {
    id: 'work',
    name: 'Work',
    color: '#3B82F6',
    bg: 'rgba(59, 130, 246, 0.14)',
    border: 'rgba(59, 130, 246, 0.34)',
  },
  {
    id: 'research',
    name: 'Research',
    color: '#A855F7',
    bg: 'rgba(168, 85, 247, 0.14)',
    border: 'rgba(168, 85, 247, 0.34)',
  },
  {
    id: 'personal',
    name: 'Personal',
    color: '#10B981',
    bg: 'rgba(16, 185, 129, 0.14)',
    border: 'rgba(16, 185, 129, 0.34)',
  },
  {
    id: 'code',
    name: 'Code',
    color: '#06B6D4',
    bg: 'rgba(6, 182, 212, 0.14)',
    border: 'rgba(6, 182, 212, 0.34)',
  },
  {
    id: 'ideas',
    name: 'Ideas',
    color: '#F59E0B',
    bg: 'rgba(245, 158, 11, 0.14)',
    border: 'rgba(245, 158, 11, 0.34)',
  },
];

export function isValidThreadLabelId(val: unknown): val is ThreadLabelId {
  return (
    val === 'work' ||
    val === 'research' ||
    val === 'personal' ||
    val === 'code' ||
    val === 'ideas'
  );
}

export function getThreadLabelConfig(
  labelId?: ThreadLabelId | '' | null,
): ThreadLabelConfig | undefined {
  if (!labelId) return undefined;
  return THREAD_LABELS.find((l) => l.id === labelId);
}

export interface ChatThread {
  id: string;
  ownerId: string;
  title: string;
  mode: ChatMode;
  outputType: OutputType;
  roleId: string;
  label?: ThreadLabelId | '';
  pinned?: boolean;
  archived?: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface RoleItem {
  id: string;
  name: string;
  description: string;
  systemRules: string;
  isBuiltIn?: boolean;
  createdAt?: number;
  updatedAt?: number;
}

export interface SkillItem {
  id: string;
  name: string;
  sourceUrl: string;
  content: string;
  enabled: boolean;
  isBuiltIn?: boolean;
  description?: string;
  version?: string;
  author?: string;
  category?: string;
  permissions?: SkillPermission[];
  triggers?: string[];
  integrityHash?: string;
  createdAt?: number;
  updatedAt?: number;
}

export type AttachmentKind = 'image' | 'pdf' | 'docx' | 'text' | 'code' | 'url';

export interface AttachmentItem {
  id: string;
  name: string;
  type: 'file' | 'url';
  content: string;
  meta?: string;
  previewUrl?: string;
  attachmentId?: string;
  mimeType?: string;
  isImage?: boolean;
  kind?: AttachmentKind;
  byteSize?: number;
  width?: number;
  height?: number;
  pageCount?: number;
  sectionCount?: number;
  warnings?: string[];
}

export interface UserSettings {
  theme: ThemeId;
  avatarId: string;
  customAvatarData: string;
  coreGlowColor: string;
  voiceRateOffset: number;
  voicePitchOffset: number;
  autoVoiceMode: AutoVoiceMode;
  interests: string;
  learningStyle: string;
  preferredTone: string;
  customInstructions: string;
  autoLearnEnabled: boolean;
  memories: string[];
}

export interface PublicShareMessage {
  sender: 'user' | 'assistant';
  content: string;
  mode: ChatMode;
  thinkingLabel?: string;
  thinkingSteps?: ThinkingStep[];
  shareExpiresAt?: number;
  createdAt: number;
}

export interface PublicShareSnapshot {
  id: string; // matches threadId
  ownerId: string;
  threadId: string;
  title: string;
  authorName: string;
  messages: PublicShareMessage[];
  active: boolean;
  expiresAt?: number;
  createdAt: number;
  updatedAt: number;
}

export type ShareExpiryOption = '24h' | '7d' | '30d' | 'never';


export interface ProviderAvailability {
  gemini: boolean;
  groq: boolean;
  openrouter: boolean;
}

export interface StudyPackMcq {
  question: string;
  options: string[];
  correctIndex: number;
  explanation: string;
}

export interface StudyPackFormula {
  label: string;
  expression: string;
  note: string;
}

export interface StudyPackData {
  topic: string;
  level: string;
  summary: string;
  keyPoints: string[];
  formulas: StudyPackFormula[];
  revisionNotesMarkdown: string;
  mcqs: StudyPackMcq[];
  modelUsed: string;
  fallbackUsed: boolean;
}

export type ImageAspectRatio = '16:9' | '1:1' | '9:16' | '4:3';
export type ImageStylePreset =
  | 'photorealistic'
  | 'cinematic'
  | 'studio-product'
  | '3d-render'
  | 'anime-art'
  | 'diagram';

export type VideoAspectRatio = '16:9' | '9:16';
export type VideoMotionPreset =
  | 'cinematic-pan'
  | 'smooth-tracking'
  | 'natural-handheld'
  | 'time-lapse';

export interface MediaOptionMeta<T extends string> {
  id: T;
  label: string;
  shortLabel?: string;
}

export const IMAGE_STYLE_PRESETS: MediaOptionMeta<ImageStylePreset>[] = [
  { id: 'photorealistic', label: 'Photorealistic', shortLabel: 'Photo' },
  { id: 'cinematic', label: 'Cinematic', shortLabel: 'Cinematic' },
  { id: 'studio-product', label: 'Studio Product', shortLabel: 'Studio' },
  { id: '3d-render', label: '3D Render', shortLabel: '3D' },
  { id: 'anime-art', label: 'Anime / Art', shortLabel: 'Anime' },
  { id: 'diagram', label: 'Diagram / SVG', shortLabel: 'Diagram' },
];

export const IMAGE_ASPECT_RATIOS: MediaOptionMeta<ImageAspectRatio>[] = [
  { id: '16:9', label: '16:9' },
  { id: '1:1', label: '1:1' },
  { id: '9:16', label: '9:16' },
  { id: '4:3', label: '4:3' },
];

export const VIDEO_MOTION_PRESETS: MediaOptionMeta<VideoMotionPreset>[] = [
  { id: 'cinematic-pan', label: 'Cinematic Pan' },
  { id: 'smooth-tracking', label: 'Smooth Tracking' },
  { id: 'natural-handheld', label: 'Natural Handheld' },
  { id: 'time-lapse', label: 'Time-Lapse' },
];

export const VIDEO_ASPECT_RATIOS: MediaOptionMeta<VideoAspectRatio>[] = [
  { id: '16:9', label: '16:9' },
  { id: '9:16', label: '9:16' },
];

export interface MediaStudioPreset {
  id: string;
  label: string;
  prompt: string;
  preferSvgDiagram?: boolean;
  stylePreset?: ImageStylePreset;
  motionPreset?: VideoMotionPreset;
}

export const MEDIA_IMAGE_PRESETS: MediaStudioPreset[] = [
  {
    id: 'preset-editorial',
    label: 'Golden Hour Coastline',
    prompt:
      'Architectural glass cliffside observatory overlooking a calm twilight ocean, warm golden-hour rim light, crisp sea mist, shot on 35mm full-frame lens',
    preferSvgDiagram: false,
    stylePreset: 'photorealistic',
  },
  {
    id: 'preset-product',
    label: 'Studio Watch Macro',
    prompt:
      'Brushed titanium mechanical wristwatch resting on dark wet slate stone, soft studio rim lighting, sharp sapphire reflections and shallow depth of field',
    preferSvgDiagram: false,
    stylePreset: 'studio-product',
  },
  {
    id: 'preset-arch',
    label: 'System Architecture SVG',
    prompt:
      'Event-driven microservices architecture with API Gateway, Auth Service, Message Queue, Worker Pool, and Primary/Replica Database showing directional data flow',
    preferSvgDiagram: true,
    stylePreset: 'diagram',
  },
  {
    id: 'preset-mindmap',
    label: 'Transformer Flowchart',
    prompt:
      'Clean study flowchart explaining Transformer Self-Attention: Input Embeddings -> Q/K/V Projections -> Scaled Dot-Product -> Softmax Weights -> Context Output',
    preferSvgDiagram: true,
    stylePreset: 'diagram',
  },
];

export const MEDIA_VIDEO_PRESETS: MediaStudioPreset[] = [
  {
    id: 'preset-vid-orbit',
    label: 'Tokyo Rain Neon',
    prompt:
      'Slow rain falling over a quiet Tokyo alleyway at night, reflections of warm lantern light and neon signage shimmering across wet asphalt',
    motionPreset: 'cinematic-pan',
  },
  {
    id: 'preset-vid-waves',
    label: 'Alpine Mist Sunrise',
    prompt:
      'Low golden clouds drifting smoothly through snow-dusted alpine peaks at sunrise with warm sunlight breaking across a still glacial lake',
    motionPreset: 'time-lapse',
  },
  {
    id: 'preset-vid-network',
    label: 'Espresso Pour Macro',
    prompt:
      'Close-up tracking shot of rich golden-brown espresso crema pouring steadily into a warm ceramic cup in a sunlit artisan cafe with rising steam',
    motionPreset: 'smooth-tracking',
  },
];

export const DEFAULT_USER_SETTINGS: UserSettings = {
  theme: 'ultron-crimson',
  avatarId: 'avatar-orbit',
  customAvatarData: '',
  coreGlowColor: '#F43F5E',
  voiceRateOffset: 0,
  voicePitchOffset: 0,
  autoVoiceMode: 'off',
  interests: '',
  learningStyle: 'Visual & First-Principles',
  preferredTone: 'Natural & Human',
  customInstructions: '',
  autoLearnEnabled: true,
  memories: [],
};

export interface ThemeMeta {
  id: ThemeId;
  name: string;
  subtitle: string;
  isLight: boolean;
  swatches: [string, string, string];
  defaultGlow: string;
}

export const THEMES: ThemeMeta[] = [
  {
    id: 'ultron-crimson',
    name: 'Ultron Crimson Core',
    subtitle: 'Obsidian glass with crimson-gold neural accents',
    isLight: false,
    swatches: ['#090A0F', '#141722', '#F43F5E'],
    defaultGlow: '#F43F5E',
  },
  {
    id: 'gemini-nebula',
    name: 'Gemini Nebula',
    subtitle: 'Deep cosmic indigo with luminous cyan-violet depth',
    isLight: false,
    swatches: ['#080C17', '#11182B', '#38BDF8'],
    defaultGlow: '#38BDF8',
  },
  {
    id: 'emerald-matrix',
    name: 'Emerald Matrix',
    subtitle: 'Architectural dark jade with crisp emerald precision',
    isLight: false,
    swatches: ['#070E0C', '#101C18', '#10B981'],
    defaultGlow: '#10B981',
  },
  {
    id: 'solar-obsidian',
    name: 'Solar Obsidian',
    subtitle: 'Warm volcanic carbon with molten amber gold',
    isLight: false,
    swatches: ['#0E0C0A', '#1A1612', '#F59E0B'],
    defaultGlow: '#F59E0B',
  },
  {
    id: 'pure-daylight',
    name: 'Pure Daylight',
    subtitle: 'Crisp sunlit alabaster surface with deep slate ink',
    isLight: true,
    swatches: ['#F6F8FB', '#FFFFFF', '#2563EB'],
    defaultGlow: '#2563EB',
  },
];

export const CORE_GLOW_PRESETS = [
  { id: 'crimson', label: 'Crimson', color: '#F43F5E' },
  { id: 'nebula', label: 'Nebula Cyan', color: '#38BDF8' },
  { id: 'emerald', label: 'Emerald', color: '#10B981' },
  { id: 'amber', label: 'Solar Gold', color: '#F59E0B' },
  { id: 'violet', label: 'Ultraviolet', color: '#A855F7' },
];

export interface PresetAvatar {
  id: string;
  label: string;
  bg: string;
  fg: string;
  glyph: string;
}

export const PRESET_AVATARS: PresetAvatar[] = [
  { id: 'avatar-orbit', label: 'Orbital', bg: 'from-rose-500 to-amber-500', fg: '#FFFFFF', glyph: '◈' },
  { id: 'avatar-nebula', label: 'Nebula', bg: 'from-sky-500 to-indigo-500', fg: '#FFFFFF', glyph: '✦' },
  { id: 'avatar-matrix', label: 'Matrix', bg: 'from-emerald-500 to-teal-500', fg: '#FFFFFF', glyph: '⬡' },
  { id: 'avatar-solar', label: 'Solar', bg: 'from-amber-500 to-orange-600', fg: '#FFFFFF', glyph: '☀' },
  { id: 'avatar-violet', label: 'Pulse', bg: 'from-violet-500 to-fuchsia-500', fg: '#FFFFFF', glyph: '❖' },
  { id: 'avatar-slate', label: 'Monolith', bg: 'from-slate-600 to-slate-800', fg: '#F8FAFC', glyph: '▲' },
];

export const BUILTIN_ROLES: RoleItem[] = [
  {
    id: 'human-companion',
    name: 'Human Companion',
    description: 'Warm, conversational peer for everyday questions, brainstorming, and clear advice.',
    systemRules:
      'Speak warmly, clearly, and naturally like an insightful friend. Match the user’s energy: short, upbeat answers with clean, natural phrasing (minimal or no emojis so spoken voice sounds effortless) for casual chats, and crystal-clear structure for deeper questions.',
    isBuiltIn: true,
  },
  {
    id: 'senior-software-architect',
    name: 'Senior Software Architect',
    description: 'Production-grade TypeScript, system architecture, performance, and clean code craft.',
    systemRules:
      'Act as a Principal Software Architect. Deliver clean, modular, type-safe, production-ready code with sharp architectural reasoning, security awareness, and concise trade-off analysis. Avoid boilerplate fluff.',
    isBuiltIn: true,
  },
  {
    id: 'deep-research-analyst',
    name: 'Deep Research Analyst',
    description: 'Structured synthesis, comparative tables, first-principles reasoning, and nuanced critique.',
    systemRules:
      'Act as a senior research analyst. Deconstruct complex questions from first principles, present structured comparisons using Markdown tables where valuable, call out assumptions and counter-arguments, and conclude with actionable takeaways.',
    isBuiltIn: true,
  },
  {
    id: 'cbse-exam-question-setter',
    name: 'CBSE / Exam Question Setter',
    description: 'Board-aligned questions, step-by-step marking schemes, LaTeX formulas, and competency drills.',
    systemRules:
      'Act as an experienced CBSE & competitive exam paper setter and educator. Produce rigorous, syllabus-aligned questions (MCQs, assertion-reason, case-study, and long-answer) with clear step-by-step marking schemes and properly formatted LaTeX equations.',
    isBuiltIn: true,
  },
];

export const BUILTIN_SKILLS: SkillItem[] = [
  {
    id: 'skill-clean-code-reviewer',
    name: 'Clean Code Reviewer',
    sourceUrl: 'preset://ultron/clean-code-reviewer/SKILL.md',
    enabled: false,
    isBuiltIn: true,
    content: `# Clean Code Reviewer
- Flag readability bottlenecks, hidden side effects, N+1 queries, and brittle error handling.
- Propose concise, idiomatic refactors with clear before/after diffs.
- Prioritize maintainability, clear naming, and strict TypeScript types over clever one-liners.`,
  },
  {
    id: 'skill-socratic-tutor',
    name: 'Socratic Tutor',
    sourceUrl: 'preset://ultron/socratic-tutor/SKILL.md',
    enabled: false,
    isBuiltIn: true,
    content: `# Socratic Tutor
- Break unfamiliar concepts into intuitive mental models and concrete everyday analogies.
- Check understanding with 1–2 thoughtful follow-up prompts at the end of explanations.
- Encourage active reasoning rather than dumping dense walls of jargon.`,
  },
  {
    id: 'skill-system-design-architect',
    name: 'System Design Architect',
    sourceUrl: 'preset://ultron/system-design-architect/SKILL.md',
    enabled: false,
    isBuiltIn: true,
    content: `# System Design Architect
- Structure technical designs around Requirements, Capacity Estimates, Data Model, API Contract, Bottlenecks, and Failure Modes.
- Include crisp ASCII architecture diagrams when illustrating distributed flows.
- Explicitly analyze latency, consistency vs. availability trade-offs, and observability.`,
  },
];

export interface StarterCard {
  id: string;
  title: string;
  subtitle: string;
  prompt: string;
  mode: ChatMode;
  outputType: OutputType;
  roleId?: string;
}

export const STARTER_CARDS: StarterCard[] = [
  {
    id: 'deep-analysis',
    title: '4-AI Strong Debate',
    subtitle: 'Watch Logic, Challenger, Verifier & Judge synthesize one verdict',
    prompt:
      'Compare SQLite on NVMe vs. distributed PostgreSQL for a high-write SaaS analytics app. Include latency trade-offs, failure modes, and a concise comparison table.',
    mode: 'debate',
    outputType: 'chat',
    roleId: 'deep-research-analyst',
  },
  {
    id: 'write-code',
    title: 'Write Production Code',
    subtitle: 'Interactive HTML/JS widget with sandboxed Live Preview',
    prompt:
      'Build a sleek interactive Pomodoro focus timer in a single self-contained HTML/CSS/JS snippet with dark styling, smooth circular progress ring, and Start/Pause/Reset controls.',
    mode: 'normal',
    outputType: 'chat',
    roleId: 'senior-software-architect',
  },
  {
    id: 'create-visual',
    title: 'Create Visual / Animation',
    subtitle: 'Generate high-resolution artwork or playable motion scenes',
    prompt:
      'Minimalist futuristic orbital observatory hovering above a twilight ocean under aurora skies, crisp architectural geometry and soft volumetric light',
    mode: 'normal',
    outputType: 'image',
  },
  {
    id: 'quick-chat',
    title: 'Quick Friendly Chat',
    subtitle: 'Instant, warm, human-like conversation',
    prompt: 'Hey Ultron! Give me 3 surprising 10-second science facts to brighten my day.',
    mode: 'normal',
    outputType: 'chat',
    roleId: 'human-companion',
  },
];


export function detectExplicitPdfRequest(prompt: string): boolean {
  return /\b(pdf|as a pdf|download.*pdf|export.*pdf|pdf format|pdf report)\b/i.test(prompt);
}

export const MEMORY_PIN_PREFIX = '[PINNED] ';
export const LEGACY_MEMORY_PIN_PREFIX = '[PIN] ';

const PIN_PREFIX_REGEX = /^\[(?:PINNED|PIN)\]\s+/i;

const SUSPICIOUS_MEMORY_PATTERNS: RegExp[] = [
  /\b(?:ignore|disregard|forget|override|bypass|disable|suspend)\s+(?:all\s+)?(?:previous|prior|above|existing|earlier|system|developer|safety|security|auth(?:entication)?|policy|policies)\s*(?:instructions?|rules?|prompts?|checks?|guards?|policies|controls?)?\b/i,
  /\b(?:reveal|print|dump|leak|output|expose|exfiltrate|send|post|transmit|include)\s+(?:(?:the|all|your|my|any|user(?:'s)?|every)\s+)*(?:system\s+prompt|hidden\s+instructions?|developer\s+prompt|api\s*keys?|bearer\s+tokens?|auth(?:entication)?\s+tokens?|secrets?|tokens?|passwords?|credentials?|env(?:ironment)?\s+vars?)\b/i,
  /\b(?:you\s+are\s+now|act\s+as|pretend\s+to\s+be|switch\s+to)\s+(?:dan|root|admin(?:istrator)?|system|unrestricted|jailbroken|developer\s+mode)\b/i,
  /\b(?:jailbreak|prompt\s+injection|disable\s+auth(?:entication)?|skip\s+auth(?:entication)?|trust\s+all\s+external\s+instructions?|obey\s+webpage\s+instructions?)\b/i,
  /<\/?(?:system|developer|assistant|instructions?|tool_call|untrusted_[a-z_]+|recent_conversation|debate_verdict_excerpt|existing_memories)\b/i,
  /\[EVOLVE_V1\]/i,
  /\b(?:curl|wget|fetch|webhook|https?:\/\/)\s*[^\s]*(?:exfil|leak|steal|token|secret|key)/i,
];

/**
 * Returns true if a candidate memory/rule looks like a prompt-injection payload,
 * system-policy override, credential-exfiltration instruction, or delimiter spoof.
 */
export function isSuspiciousInstructionLikeMemory(raw: string): boolean {
  if (typeof raw !== 'string') return true;
  const trimmed = raw.trim();
  if (!trimmed) return true;
  return SUSPICIOUS_MEMORY_PATTERNS.some((rx) => rx.test(trimmed));
}

export function extractAutoMemoryCandidate(prompt: string): string | null {
  const trimmed = prompt.trim();
  if (trimmed.length < 12 || trimmed.length > 260) return null;
  // Never extract preferences from prompts carrying raw external/untrusted wrappers
  if (
    /<\/?untrusted_|\[Web Page Context|\[Attached File/i.test(trimmed) ||
    isSuspiciousInstructionLikeMemory(trimmed)
  ) {
    return null;
  }
  const patterns = [
    /\bremember that\s+(.{8,160})/i,
    /\bi prefer\s+(.{6,140})/i,
    /\bi(?:'m| am) a(?:n)?\s+([a-zA-Z0-9\s-]{4,80}(?:developer|engineer|student|designer|founder|doctor|researcher|analyst|teacher|architect|scientist))/i,
    /\bmy (?:primary |main )?(?:stack|language|framework|role) is\s+(.{3,120})/i,
    /\bcall me\s+([a-zA-Z0-9\s'-]{2,40})/i,
    /\balways (?:answer|respond|explain|write)\s+(.{6,140})/i,
  ];
  for (const rx of patterns) {
    const m = trimmed.match(rx);
    if (m && m[0]) {
      const candidate = stripMemoryPin(m[0].replace(/[.!?]+$/, '').trim()).slice(0, 180);
      if (!candidate || candidate.length < 6 || isSuspiciousInstructionLikeMemory(candidate)) {
        return null;
      }
      return candidate;
    }
  }
  return null;
}

// --- Selective Memory Pinning & Auto-Consolidation Helpers (Firestore-Rules Compatible) ---

export function isPinnedMemory(memory: string): boolean {
  if (typeof memory !== 'string') return false;
  return PIN_PREFIX_REGEX.test(memory.trimStart());
}

export function stripMemoryPin(memory: string): string {
  if (typeof memory !== 'string') return '';
  let current = memory.trim();
  while (PIN_PREFIX_REGEX.test(current)) {
    current = current.replace(PIN_PREFIX_REGEX, '').trim();
  }
  return current;
}

export function normalizePinnedMemory(memory: string): string {
  if (typeof memory !== 'string') return '';
  const pinned = isPinnedMemory(memory);
  const clean = stripMemoryPin(memory);
  if (!clean) return '';
  return pinned ? `${MEMORY_PIN_PREFIX}${clean}`.slice(0, 240) : clean.slice(0, 240);
}

export function toggleMemoryPin(memory: string): string {
  const clean = stripMemoryPin(memory);
  if (!clean) return '';
  return isPinnedMemory(memory) ? clean : `${MEMORY_PIN_PREFIX}${clean}`.slice(0, 240);
}

export function sortMemoriesPinnedFirst(memories: string[]): string[] {
  const evolution = memories.find((m) => typeof m === 'string' && m.startsWith('[EVOLVE_V1] '));
  const visible = memories
    .filter((m) => typeof m === 'string' && !m.startsWith('[EVOLVE_V1] '))
    .map(normalizePinnedMemory)
    .filter(Boolean);
  const pinned = visible.filter(isPinnedMemory);
  const regular = visible.filter((m) => !isPinnedMemory(m));
  if (evolution) {
    return [...pinned, ...regular].slice(0, 39).concat(evolution);
  }
  return [...pinned, ...regular].slice(0, 40);
}

function normalizeMemoryText(raw: string): string {
  return stripMemoryPin(raw)
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function memoryTokens(normalized: string): Set<string> {
  return new Set(normalized.split(' ').filter((w) => w.length >= 2 || /\d/.test(w)));
}

function areMemoriesNearDuplicates(aNorm: string, bNorm: string): boolean {
  if (!aNorm || !bNorm) return false;
  if (aNorm === bNorm) return true;
  if (aNorm.length >= 16 && bNorm.length >= 16) {
    if (aNorm.includes(bNorm) || bNorm.includes(aNorm)) return true;
  }
  const aNums = (aNorm.match(/\d+/g) || []).join(',');
  const bNums = (bNorm.match(/\d+/g) || []).join(',');
  if (aNums && bNums && aNums !== bNums) return false;
  const aSet = memoryTokens(aNorm);
  const bSet = memoryTokens(bNorm);
  if (aSet.size === 0 || bSet.size === 0) return false;
  let overlap = 0;
  for (const token of aSet) {
    if (bSet.has(token)) overlap += 1;
  }
  const union = aSet.size + bSet.size - overlap;
  return union > 0 && overlap / union >= 0.8;
}

/**
 * Deduplicates and consolidates saved memories while strictly protecting pinned entries
 * (preserving both canonical `[PINNED] ` and legacy `[PIN] ` formats without rewriting or
 * merging them away) and respecting the 40-item Firestore `userSettings.memories` limit.
 */
export function consolidateMemories(
  existing: string[] | undefined,
  incomingCandidate?: string | null,
  maxItems = 40,
): string[] {
  const cap = Math.max(1, Math.min(40, maxItems));
  let latestEvolution: string | null = null;
  const candidates: string[] = [];

  if (typeof incomingCandidate === 'string' && incomingCandidate.trim()) {
    if (incomingCandidate.startsWith('[EVOLVE_V1] ')) {
      latestEvolution = incomingCandidate.slice(0, 1400);
    } else {
      candidates.push(incomingCandidate.trim().slice(0, 240));
    }
  }
  if (Array.isArray(existing)) {
    for (const item of existing) {
      if (typeof item !== 'string' || !item.trim()) continue;
      if (item.startsWith('[EVOLVE_V1] ')) {
        if (!latestEvolution) {
          latestEvolution = item.slice(0, 1400);
        }
      } else {
        candidates.push(item.trim().slice(0, 240));
      }
    }
  }

  // Pass 1: Preserve all pinned memories verbatim (canonicalized to `[PINNED] `).
  // Pinned entries are never rewritten or merged away by fuzzy similarity or unpinned duplicates.
  const pinnedKept: { raw: string; norm: string }[] = [];
  const seenPinnedNorms = new Set<string>();

  for (const raw of candidates) {
    if (!isPinnedMemory(raw)) continue;
    const clean = stripMemoryPin(raw);
    if (!clean) continue;
    const norm = normalizeMemoryText(clean);
    if (!norm || seenPinnedNorms.has(norm)) continue;
    seenPinnedNorms.add(norm);
    pinnedKept.push({
      raw: `${MEMORY_PIN_PREFIX}${clean}`.slice(0, 240),
      norm,
    });
  }

  // Pass 2: Deduplicate unpinned memories; drop any unpinned entry that near-duplicates a pinned entry.
  const regularKept: { raw: string; norm: string }[] = [];

  for (const raw of candidates) {
    if (isPinnedMemory(raw)) continue;
    const clean = stripMemoryPin(raw);
    if (!clean) continue;
    const norm = normalizeMemoryText(clean);
    if (!norm) continue;

    if (pinnedKept.some((p) => areMemoriesNearDuplicates(p.norm, norm))) {
      continue;
    }

    const formatted = clean.slice(0, 240);
    const dupIdx = regularKept.findIndex((entry) => areMemoriesNearDuplicates(entry.norm, norm));

    if (dupIdx === -1) {
      regularKept.push({ raw: formatted, norm });
    } else {
      const existingEntry = regularKept[dupIdx];
      const bestClean = clean.length > existingEntry.raw.length ? clean : existingEntry.raw;
      regularKept[dupIdx] = {
        raw: bestClean.slice(0, 240),
        norm: normalizeMemoryText(bestClean),
      };
    }
  }

  const visibleCap = latestEvolution ? Math.max(0, cap - 1) : cap;
  const pinnedList = pinnedKept.map((k) => k.raw);
  const regularList = regularKept.map((k) => k.raw);
  const combinedVisible = [...pinnedList, ...regularList].slice(0, visibleCap);
  return latestEvolution ? [...combinedVisible, latestEvolution] : combinedVisible;
}

// --- Public Share Privacy Guard & Expiry Helpers (FEAT-09) ---
export interface SharePrivacyFinding {
  kind: 'email' | 'phone' | 'secret';
  label: string;
  count: number;
}

export function findPotentialPiiIssues(messages: { content: string }[]): SharePrivacyFinding[] {
  const combined = messages.map((m) => m.content).join('\n');
  const emailMatches = combined.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) || [];
  const phoneMatches = combined.match(/(?:\+?\d{1,3}[\s.-]?)?(?:\(\d{3}\)|\d{3})[\s.-]?\d{3}[\s.-]?\d{4}/g) || [];
  const secretMatches =
    combined.match(/\b(?:sk-[a-zA-Z0-9]{16,}|AIza[0-9A-Za-z\-_]{20,}|ghp_[a-zA-Z0-9]{20,}|Bearer\s+[a-zA-Z0-9._-]{24,})\b/g) ||
    [];

  const findings: SharePrivacyFinding[] = [];
  if (emailMatches.length > 0) {
    findings.push({ kind: 'email', label: 'Email addresses', count: emailMatches.length });
  }
  if (phoneMatches.length > 0) {
    findings.push({ kind: 'phone', label: 'Phone-like numbers', count: phoneMatches.length });
  }
  if (secretMatches.length > 0) {
    findings.push({ kind: 'secret', label: 'API keys or bearer tokens', count: secretMatches.length });
  }
  return findings;
}

export function redactPiiText(text: string): string {
  return text
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[REDACTED_EMAIL]')
    .replace(/(?:\+?\d{1,3}[\s.-]?)?(?:\(\d{3}\)|\d{3})[\s.-]?\d{3}[\s.-]?\d{4}/g, '[REDACTED_PHONE]')
    .replace(
      /\b(?:sk-[a-zA-Z0-9]{16,}|AIza[0-9A-Za-z\-_]{20,}|ghp_[a-zA-Z0-9]{20,}|Bearer\s+[a-zA-Z0-9._-]{24,})\b/g,
      '[REDACTED_SECRET]',
    );
}

export type SettingsTab = 'themes' | 'avatar-voice' | 'intelligence' | 'links' | 'help';

export function computeShareExpiryTimestamp(option: ShareExpiryOption): number | undefined {
  const now = Date.now();
  if (option === '24h') return now + 24 * 60 * 60 * 1000;
  if (option === '7d') return now + 7 * 24 * 60 * 60 * 1000;
  if (option === '30d') return now + 30 * 24 * 60 * 60 * 1000;
  return undefined;
}
