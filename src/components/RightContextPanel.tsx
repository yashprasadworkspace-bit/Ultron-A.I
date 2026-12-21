import React, { useCallback, useMemo, useState } from 'react';
import { AnimatePresence, LayoutGroup, motion, useReducedMotion } from 'motion/react';
import {
  ArrowUpRight,
  Check,
  ChevronRight,
  Copy,
  Download,
  FileCode2,
  FileText,
  Folder,
  FolderOpen,
  PanelRightClose,
  Paperclip,
  Plus,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import type { AttachmentItem, WorkspaceDocumentItem } from '../types/ultron';
import {
  EASE_OUT_EXPO,
  STAGGER_ITEM_VARIANTS,
  STAGGER_LIST_VARIANTS,
  TAB_SPRING,
  TACTILE_TAP,
} from '../lib/motionPresets';

export interface WorkspaceFileDef {
  name: string;
  lang: string;
  lines: number;
  preview: string;
}

export interface WorkspaceFolderDef {
  id: string;
  name: string;
  accent: string;
  fileCount: number;
  summary: string;
  files: string[];
  fileEntries: WorkspaceFileDef[];
  contextSnippet: string;
}

export const WORKSPACE_FOLDERS: WorkspaceFolderDef[] = [
  {
    id: 'frontend-web',
    name: 'frontend-web',
    accent: '#DF5A2B',
    fileCount: 14,
    summary: 'React 19 workspace, spring motion & frosted glass surfaces',
    files: ['App.tsx', 'CommandDock.tsx', 'UltronLogo.tsx', 'StudioEmptyStage.tsx'],
    fileEntries: [
      {
        name: 'App.tsx',
        lang: 'tsx',
        lines: 248,
        preview: `export function StudioShell() {\n  const camera = useSpatialCamera({ stiffness: 120, damping: 22 });\n  return <ThreePaneWorkspace camera={camera} />;\n}`,
      },
      {
        name: 'CommandDock.tsx',
        lang: 'tsx',
        lines: 184,
        preview: `export const CommandDock = memo(({ mode, modelId, onSend }) => {\n  return <GlassComposer mode={mode} model={modelId} onSubmit={onSend} />;\n});`,
      },
      {
        name: 'UltronLogo.tsx',
        lang: 'tsx',
        lines: 112,
        preview: `// Ultron Prism Core vector emblem\n<motion.path d="M24 3.5L41.5 13.5V34.5L24 44.5L6.5 34.5V13.5Z"\n  vectorEffect="non-scaling-stroke" />`,
      },
      {
        name: 'StudioEmptyStage.tsx',
        lang: 'tsx',
        lines: 146,
        preview: `export const StudioEmptyStage = memo(({ onLaunchPrompt }) => (\n  <CanvasStage preview={STUDIO_PREVIEW_MARKDOWN} onRun={onLaunchPrompt} />\n));`,
      },
    ],
    contextSnippet:
      'Folder: frontend-web — React 19 SPA on Vite with Tailwind v4, motion/react spring choreography, Studio Warm + 5 theme palettes, and zero-blur streaming markdown rendering.',
  },
  {
    id: 'architecture',
    name: 'architecture',
    accent: '#C27832',
    fileCount: 8,
    summary: 'Three-pane studio shell, SSE pacing & context budgeting',
    files: ['spatial-camera.ts', 'sse-stream-pacer.ts', 'context-budget.ts'],
    fileEntries: [
      {
        name: 'spatial-camera.ts',
        lang: 'ts',
        lines: 64,
        preview: `export const SPATIAL_SPRING = {\n  type: 'spring',\n  stiffness: 120,\n  damping: 22,\n  mass: 0.92,\n} as const;`,
      },
      {
        name: 'sse-stream-pacer.ts',
        lang: 'ts',
        lines: 118,
        preview: `export class StreamRevealBuffer {\n  push(chunk: string) { this.queue += chunk; }\n  flushFrame() { return this.sliceNextToken(); }\n}`,
      },
      {
        name: 'context-budget.ts',
        lang: 'ts',
        lines: 92,
        preview: `export function allocateContextWindow(messages, maxTokens = 128_000) {\n  return trimOldestTurns(messages, maxTokens * 0.84);\n}`,
      },
    ],
    contextSnippet:
      'Folder: architecture — Three-pane workspace shell (Left Rail, Centre Stage, Right File Explorer), SSE stream pacer, and multi-model Strong Debate synthesis pipeline.',
  },
  {
    id: 'design-system',
    name: 'design-system',
    accent: '#D95D39',
    fileCount: 9,
    summary: 'Warm beige neutral tokens, 5 themes & motion presets',
    files: ['index.css', 'motionPresets.ts', 'themes.tokens.json'],
    fileEntries: [
      {
        name: 'index.css',
        lang: 'css',
        lines: 340,
        preview: `[data-studio-surface="warm"] {\n  --bg-canvas: #F5F2EB;\n  --bg-sidebar: #EDE8DF;\n  --accent-primary: #DF5A2B;\n}`,
      },
      {
        name: 'motionPresets.ts',
        lang: 'ts',
        lines: 143,
        preview: `export const EASE_PANEL = [0.22, 1, 0.36, 1] as const;\nexport const TAB_SPRING = { type: 'spring', stiffness: 460, damping: 34 };`,
      },
      {
        name: 'themes.tokens.json',
        lang: 'json',
        lines: 88,
        preview: `{\n  "surface": "studio-warm",\n  "themes": ["crimson", "nebula", "emerald", "obsidian", "daylight"]\n}`,
      },
    ],
    contextSnippet:
      'Folder: design-system — CSS custom properties across Studio Warm and 5 dark/light palettes with Plus Jakarta Sans + DM Sans + JetBrains Mono.',
  },
  {
    id: 'backend-services',
    name: 'backend-services',
    accent: '#2D8A68',
    fileCount: 11,
    summary: 'Express API, Gemini fallback routing & file extraction',
    files: ['server.ts', 'aiEngine.ts', 'router.ts', 'modelRegistry.ts'],
    fileEntries: [
      {
        name: 'server.ts',
        lang: 'ts',
        lines: 420,
        preview: `app.post('/api/chat', requireSafeInput, async (req, res) => {\n  await streamModelResponse(req.body, res);\n});`,
      },
      {
        name: 'aiEngine.ts',
        lang: 'ts',
        lines: 312,
        preview: `export async function runNormalMode(ctx: EngineContext) {\n  return streamWithFallback(ctx.models, ctx.prompt);\n}`,
      },
      {
        name: 'router.ts',
        lang: 'ts',
        lines: 164,
        preview: `export function selectFallbackChain(mode: ChatMode) {\n  return mode === 'fast' ? FAST_CHAIN : PRIMARY_CHAIN;\n}`,
      },
      {
        name: 'modelRegistry.ts',
        lang: 'ts',
        lines: 96,
        preview: `export const V1_CHAT_MODELS = [\n  'gemini-4-hydrogen', 'gemini-3.1-flash-lite',\n  'openai/gpt-oss-120b', 'openai/gpt-oss-20b',\n] as const;`,
      },
    ],
    contextSnippet:
      'Folder: backend-services — Express API routes, server-side multi-provider routing with automatic model fallbacks, task execution checkpoints, and safe URL/attachment extraction.',
  },
  {
    id: 'mobile-app',
    name: 'mobile-app',
    accent: '#B47B38',
    fileCount: 6,
    summary: 'Touch ergonomics & visualViewport keyboard sync',
    files: ['viewport-metrics.ts', 'touch-gestures.tsx'],
    fileEntries: [
      {
        name: 'viewport-metrics.ts',
        lang: 'ts',
        lines: 78,
        preview: `export function trackKeyboardOffset() {\n  const vv = window.visualViewport;\n  return vv ? Math.max(0, window.innerHeight - vv.height) : 0;\n}`,
      },
      {
        name: 'touch-gestures.tsx',
        lang: 'tsx',
        lines: 94,
        preview: `export function useEdgeSwipe(onOpen: () => void) {\n  // Smooth 44px touch-target edge gesture for mobile drawers\n}`,
      },
    ],
    contextSnippet:
      'Folder: mobile-app — Adaptive touch target sizing (>=44px mobile), dynamic visualViewport keyboard offset tracking, and responsive drawer navigation.',
  },
  {
    id: 'drafts',
    name: 'drafts',
    accent: '#78716C',
    fileCount: 4,
    summary: 'Prompt notes, architecture checklists & outlines',
    files: ['release-notes.md', 'prompt-patterns.md'],
    fileEntries: [
      {
        name: 'release-notes.md',
        lang: 'md',
        lines: 42,
        preview: `# Nexus Core Studio\n- Minimalist three-pane workspace\n- GPU-composited spatial camera\n- Interactive file explorer`,
      },
      {
        name: 'prompt-patterns.md',
        lang: 'md',
        lines: 56,
        preview: `## Code Review Pattern\n1. Inspect architecture & state flow\n2. Identify regressions & latency risks\n3. Ship minimal surgical patches`,
      },
    ],
    contextSnippet:
      'Folder: drafts — Working scratchpad notes, prompt templates, and active iteration checklists for the current session.',
  },
];

const DEFAULT_WORKSPACE_DOCS: WorkspaceDocumentItem[] = [
  {
    id: 'doc-proposal',
    title: 'Project Proposal Template',
    kind: 'proposal',
    content: `# Project Proposal: AI Product Transformation\n\n## 1. Executive Summary\nOutline the core problem, target users, and measurable impact.\n\n## 2. Architecture & Milestones\n- Phase 1: Research & Discovery\n- Phase 2: Core Engineering & Safety Hardening\n- Phase 3: Verification & Launch\n\n## 3. Success Metrics\n- Response latency < 1.5s P50\n- Zero unverified citations`,
    updatedAt: Date.now(),
  },
  {
    id: 'doc-calculator-widget',
    title: 'Interactive ROI Calculator',
    kind: 'code_widget',
    content: `<!DOCTYPE html>
<html>
<head>
<style>
  body { font-family: system-ui, sans-serif; background: #0f172a; color: #f8fafc; padding: 14px; margin: 0; }
  .card { background: #1e293b; border: 1px solid #334155; border-radius: 12px; padding: 14px; }
  label { display: block; font-size: 11px; color: #94a3b8; margin-top: 8px; }
  input { width: 100%; box-sizing: border-box; padding: 6px 8px; margin-top: 4px; border-radius: 6px; border: 1px solid #475569; background: #0f172a; color: #fff; }
  .out { margin-top: 12px; padding: 10px; border-radius: 8px; background: rgba(16,185,129,0.15); color: #34d399; font-weight: 600; font-size: 13px; }
</style>
</head>
<body>
  <div class="card">
    <div style="font-size:13px;font-weight:700;">Interactive Savings Estimator</div>
    <label>Team Size</label>
    <input id="team" type="number" value="12" oninput="calc()" />
    <label>Hours Saved / Week per Person</label>
    <input id="hrs" type="number" value="4" oninput="calc()" />
    <div class="out" id="res">Monthly Saved: 192 hrs</div>
  </div>
  <script>
    function calc() {
      const t = Number(document.getElementById('team').value || 0);
      const h = Number(document.getElementById('hrs').value || 0);
      document.getElementById('res').textContent = 'Monthly Saved: ' + (t * h * 4) + ' hrs';
    }
  </script>
</body>
</html>`,
    updatedAt: Date.now(),
  },
];

interface RightContextPanelProps {
  isOpen: boolean;
  onToggleOpen: () => void;
  attachments: AttachmentItem[];
  onAttachFolderContext: (folder: WorkspaceFolderDef) => void;
  onRemoveAttachment: (id: string) => void;
  onInspectFolderFocus?: (folder: WorkspaceFolderDef) => void;
  onAskAboutFile?: (folder: WorkspaceFolderDef, file: WorkspaceFileDef) => void;
  estimatedContextTokens: number;
  maxContextTokens?: number;
  activeModelLabel?: string;
  externalWorkspaceDoc?: WorkspaceDocumentItem | null;
  onRefineWorkspaceDoc?: (prompt: string) => void;
}

export const RightContextPanel: React.FC<RightContextPanelProps> = React.memo(
  ({
    isOpen,
    onToggleOpen,
    attachments,
    onAttachFolderContext,
    onRemoveAttachment,
    onInspectFolderFocus,
    onAskAboutFile,
    estimatedContextTokens,
    maxContextTokens = 128000,
    activeModelLabel = 'Gemini 4 Neon',
    externalWorkspaceDoc,
    onRefineWorkspaceDoc,
  }) => {
    const prefersReducedMotion = Boolean(useReducedMotion());
    const [activeTab, setActiveTab] = useState<'explorer' | 'workspace'>('explorer');
    const [workspaceDocs, setWorkspaceDocs] =
      useState<WorkspaceDocumentItem[]>(DEFAULT_WORKSPACE_DOCS);
    const [activeDocId, setActiveDocId] = useState<string>(DEFAULT_WORKSPACE_DOCS[0].id);
    const [widgetPreviewMode, setWidgetPreviewMode] = useState<boolean>(true);
    const [expandedFolderIds, setExpandedFolderIds] = useState<string[]>(['frontend-web']);
    const [selectedFile, setSelectedFile] = useState<{
      folderId: string;
      fileName: string;
    }>({ folderId: 'frontend-web', fileName: 'App.tsx' });
    const [filterQuery, setFilterQuery] = useState('');
    const [copiedSnippet, setCopiedSnippet] = useState(false);

    React.useEffect(() => {
      if (externalWorkspaceDoc) {
        setWorkspaceDocs((prev) => {
          const exists = prev.some((d) => d.id === externalWorkspaceDoc.id);
          if (exists) {
            return prev.map((d) =>
              d.id === externalWorkspaceDoc.id ? externalWorkspaceDoc : d,
            );
          }
          return [externalWorkspaceDoc, ...prev];
        });
        setActiveDocId(externalWorkspaceDoc.id);
        setActiveTab('workspace');
      }
    }, [externalWorkspaceDoc]);

    const activeWorkspaceDoc = useMemo(
      () => workspaceDocs.find((d) => d.id === activeDocId) || workspaceDocs[0],
      [workspaceDocs, activeDocId],
    );

    const attachedFolderIds = useMemo(() => {
      const set = new Set<string>();
      for (const att of attachments) {
        if (att.id.startsWith('folder-ctx-')) {
          set.add(att.id.replace('folder-ctx-', ''));
        }
      }
      return set;
    }, [attachments]);

    const normalizedFilter = filterQuery.trim().toLowerCase();

    const visibleFolders = useMemo(() => {
      if (!normalizedFilter) return WORKSPACE_FOLDERS;
      return WORKSPACE_FOLDERS.map((folder) => {
        const folderMatches = folder.name.toLowerCase().includes(normalizedFilter);
        const matchingEntries = folder.fileEntries.filter((f) =>
          f.name.toLowerCase().includes(normalizedFilter),
        );
        if (!folderMatches && matchingEntries.length === 0) return null;
        return {
          ...folder,
          fileEntries: folderMatches ? folder.fileEntries : matchingEntries,
        };
      }).filter((f): f is WorkspaceFolderDef => f !== null);
    }, [normalizedFilter]);

    const activeFileDetail = useMemo(() => {
      const folder =
        WORKSPACE_FOLDERS.find((f) => f.id === selectedFile.folderId) || WORKSPACE_FOLDERS[0];
      const file =
        folder.fileEntries.find((e) => e.name === selectedFile.fileName) || folder.fileEntries[0];
      return { folder, file };
    }, [selectedFile]);

    const toggleFolderExpanded = useCallback(
      (folder: WorkspaceFolderDef) => {
        setExpandedFolderIds((prev) =>
          prev.includes(folder.id) ? prev.filter((id) => id !== folder.id) : [...prev, folder.id],
        );
        onInspectFolderFocus?.(folder);
      },
      [onInspectFolderFocus],
    );

    const handleToggleFolderAttach = useCallback(
      (folder: WorkspaceFolderDef) => {
        const attId = `folder-ctx-${folder.id}`;
        if (attachedFolderIds.has(folder.id)) {
          onRemoveAttachment(attId);
        } else {
          onAttachFolderContext(folder);
        }
      },
      [attachedFolderIds, onAttachFolderContext, onRemoveAttachment],
    );

    const handleCopyPreview = useCallback(async () => {
      try {
        await navigator.clipboard.writeText(activeFileDetail.file.preview);
        setCopiedSnippet(true);
        window.setTimeout(() => setCopiedSnippet(false), 1600);
      } catch {
        // Ignore clipboard errors in restricted frames
      }
    }, [activeFileDetail.file.preview]);

    const tokenRatio = Math.min(1, Math.max(0.03, estimatedContextTokens / maxContextTokens));
    const tokenPercent = Math.min(100, Math.round((estimatedContextTokens / maxContextTokens) * 100));
    const formattedTokens =
      estimatedContextTokens >= 1000
        ? `${(estimatedContextTokens / 1000).toFixed(1)}k`
        : `${estimatedContextTokens}`;
    const formattedMax = `${Math.round(maxContextTokens / 1000)}k`;

    return (
      <>
        {/* Mobile & compact tablet overlay backdrop */}
        <AnimatePresence>
          {isOpen && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.18 }}
              onClick={onToggleOpen}
              className="fixed inset-0 bg-black/35 backdrop-blur-[2px] z-30 lg:hidden"
            />
          )}
        </AnimatePresence>

        <aside
          aria-label="Project file explorer"
          aria-hidden={!isOpen}
          className={`fixed lg:static inset-y-0 right-0 z-40 flex flex-col overflow-hidden transition-[width,transform,opacity] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] shrink-0 ${
            isOpen
              ? 'w-[276px] max-w-[86vw] translate-x-0 border-l shadow-2xl lg:shadow-none pointer-events-auto visible opacity-100'
              : 'w-[276px] max-w-[86vw] translate-x-full border-l-0 pointer-events-none invisible opacity-0 lg:w-0 lg:translate-x-0'
          }`}
          style={{
            backgroundColor: 'var(--bg-sidebar)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <motion.div
            initial={prefersReducedMotion ? false : { opacity: 0, x: 8 }}
            animate={isOpen ? { opacity: 1, x: 0 } : { opacity: 0, x: 8 }}
            transition={{ duration: 0.24, ease: EASE_OUT_EXPO }}
            className="w-[276px] max-w-[86vw] h-full flex flex-col"
          >
            {/* Minimalist Explorer & Creation Workspace Header */}
            <div
              className="h-13 px-3 border-b flex items-center justify-between gap-2 shrink-0"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              <div className="inline-flex items-center gap-1 p-0.5 rounded-xl border" style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-surface-solid)' }}>
                <button
                  type="button"
                  onClick={() => setActiveTab('explorer')}
                  className="px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors cursor-pointer"
                  style={{
                    backgroundColor: activeTab === 'explorer' ? 'var(--bg-elevated)' : 'transparent',
                    color: activeTab === 'explorer' ? 'var(--text-primary)' : 'var(--text-muted)',
                  }}
                >
                  Explorer
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('workspace')}
                  className="px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors cursor-pointer"
                  style={{
                    backgroundColor: activeTab === 'workspace' ? 'var(--bg-elevated)' : 'transparent',
                    color: activeTab === 'workspace' ? 'var(--text-primary)' : 'var(--text-muted)',
                  }}
                >
                  Workspace
                </button>
              </div>

              <motion.button
                type="button"
                onClick={onToggleOpen}
                whileHover={prefersReducedMotion ? undefined : { y: -0.5 }}
                whileTap={prefersReducedMotion ? undefined : TACTILE_TAP}
                aria-label="Hide file explorer"
                title="Hide file explorer"
                className="w-7 h-7 rounded-lg flex items-center justify-center transition-colors hover:bg-black/[0.045] cursor-pointer shrink-0"
                style={{ color: 'var(--text-muted)' }}
              >
                <PanelRightClose className="w-4 h-4" />
              </motion.button>
            </div>

            {activeTab === 'workspace' ? (
              <div className="flex-1 overflow-y-auto p-3 space-y-3 flex flex-col">
                <div className="flex items-center justify-between gap-1.5">
                  <select
                    value={activeWorkspaceDoc.id}
                    onChange={(e) => setActiveDocId(e.target.value)}
                    aria-label="Select workspace document"
                    className="flex-1 h-8 px-2.5 rounded-xl border text-xs font-medium focus:outline-none"
                    style={{
                      backgroundColor: 'var(--bg-surface-solid)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    {workspaceDocs.map((doc) => (
                      <option key={doc.id} value={doc.id}>
                        {doc.title}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => {
                      const newDoc: WorkspaceDocumentItem = {
                        id: `doc-${Date.now()}`,
                        title: `Untitled Document ${workspaceDocs.length + 1}`,
                        kind: 'document',
                        content: `# Untitled Document\n\nWrite or paste content here, or ask ULTRON to draft a proposal, report, or code artifact.`,
                        updatedAt: Date.now(),
                      };
                      setWorkspaceDocs((prev) => [newDoc, ...prev]);
                      setActiveDocId(newDoc.id);
                    }}
                    title="New workspace document"
                    className="h-8 px-2.5 rounded-xl border text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
                    style={{
                      backgroundColor: 'var(--bg-surface-solid)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>New</span>
                  </button>
                </div>

                <input
                  type="text"
                  value={activeWorkspaceDoc.title}
                  onChange={(e) => {
                    const nextTitle = e.target.value;
                    setWorkspaceDocs((prev) =>
                      prev.map((d) =>
                        d.id === activeWorkspaceDoc.id
                          ? { ...d, title: nextTitle, updatedAt: Date.now() }
                          : d,
                      ),
                    );
                  }}
                  aria-label="Workspace document title"
                  className="w-full px-2.5 py-1.5 rounded-xl border text-xs font-semibold focus:outline-none"
                  style={{
                    backgroundColor: 'var(--bg-surface-solid)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                />

                {activeWorkspaceDoc.kind === 'code_widget' && (
                  <div className="flex items-center justify-between text-[11px]">
                    <span style={{ color: 'var(--text-muted)' }}>Interactive Artifact</span>
                    <button
                      type="button"
                      onClick={() => setWidgetPreviewMode((p) => !p)}
                      className="px-2 py-0.5 rounded-md border text-[11px] font-medium cursor-pointer"
                      style={{
                        borderColor: 'var(--border-subtle)',
                        color: 'var(--accent-primary)',
                      }}
                    >
                      {widgetPreviewMode ? 'Edit Source' : 'Live Preview'}
                    </button>
                  </div>
                )}

                {activeWorkspaceDoc.kind === 'code_widget' && widgetPreviewMode ? (
                  <iframe
                    title={activeWorkspaceDoc.title}
                    sandbox="allow-scripts"
                    srcDoc={activeWorkspaceDoc.content}
                    className="w-full flex-1 min-h-[250px] rounded-xl border bg-[#0f172a]"
                    style={{ borderColor: 'var(--border-subtle)' }}
                  />
                ) : (
                  <textarea
                    value={activeWorkspaceDoc.content}
                    onChange={(e) => {
                      const nextContent = e.target.value;
                      setWorkspaceDocs((prev) =>
                        prev.map((d) =>
                          d.id === activeWorkspaceDoc.id
                            ? { ...d, content: nextContent, updatedAt: Date.now() }
                            : d,
                        ),
                      );
                    }}
                    rows={12}
                    aria-label="Workspace document editor"
                    className="w-full flex-1 min-h-[250px] p-2.5 rounded-xl border text-xs font-mono leading-relaxed resize-y focus:outline-none"
                    style={{
                      backgroundColor: 'var(--bg-surface-solid)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-primary)',
                    }}
                  />
                )}

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(activeWorkspaceDoc.content);
                        setCopiedSnippet(true);
                        window.setTimeout(() => setCopiedSnippet(false), 1600);
                      } catch {
                        // ignore
                      }
                    }}
                    className="flex-1 h-8 px-2.5 rounded-xl border text-xs font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer"
                    style={{
                      backgroundColor: 'var(--bg-surface-solid)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    {copiedSnippet ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copiedSnippet ? 'Copied' : 'Copy'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      const ext = activeWorkspaceDoc.kind === 'code_widget' ? 'html' : 'md';
                      const blob = new Blob([activeWorkspaceDoc.content], {
                        type: ext === 'html' ? 'text/html;charset=utf-8' : 'text/markdown;charset=utf-8',
                      });
                      const url = URL.createObjectURL(blob);
                      const a = document.createElement('a');
                      a.href = url;
                      a.download = `${activeWorkspaceDoc.title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.${ext}`;
                      a.click();
                      URL.revokeObjectURL(url);
                    }}
                    className="flex-1 h-8 px-2.5 rounded-xl border text-xs font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer"
                    style={{
                      backgroundColor: 'var(--bg-surface-solid)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Export</span>
                  </button>
                </div>

                {onRefineWorkspaceDoc && (
                  <button
                    type="button"
                    onClick={() =>
                      onRefineWorkspaceDoc(
                        `Review and expand my workspace document "${activeWorkspaceDoc.title}":\n\n${activeWorkspaceDoc.content.slice(0, 1800)}`,
                      )
                    }
                    className="w-full h-8.5 px-3 rounded-xl text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                    style={{
                      backgroundColor: 'var(--cta-bg)',
                      color: 'var(--cta-text)',
                    }}
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>Refine Document with ULTRON</span>
                  </button>
                )}
              </div>
            ) : (
              <>

            {/* Compact Live File Filter */}
            <div className="px-3 pt-3 pb-2 shrink-0">
              <div className="relative">
                <Search
                  className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                  style={{ color: filterQuery ? 'var(--accent-primary)' : 'var(--text-muted)' }}
                />
                <input
                  type="text"
                  value={filterQuery}
                  onChange={(e) => setFilterQuery(e.target.value)}
                  placeholder="Filter files…"
                  aria-label="Filter project files"
                  className="w-full h-8 pl-8 pr-7 rounded-xl border text-xs transition-colors focus:border-[var(--accent-border)] focus:outline-none"
                  style={{
                    backgroundColor: 'var(--bg-surface-solid)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                />
                {filterQuery && (
                  <button
                    type="button"
                    onClick={() => setFilterQuery('')}
                    aria-label="Clear file filter"
                    className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 rounded-md hover:bg-black/5 cursor-pointer"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>
            </div>

            {/* Interactive Expandable Folder & File Tree */}
            <div className="flex-1 overflow-y-auto px-2.5 py-1 space-y-3">
              <LayoutGroup id="right-explorer-tree" inherit={false}>
                <motion.div
                  variants={STAGGER_LIST_VARIANTS}
                  initial={prefersReducedMotion ? false : 'hidden'}
                  animate={isOpen ? 'visible' : 'hidden'}
                  className="space-y-0.5"
                  role="tree"
                  aria-label="Project folders and files"
                >
                  {visibleFolders.length === 0 ? (
                    <div
                      className="px-3 py-6 text-center text-xs"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      No files match “{filterQuery.trim()}”
                    </div>
                  ) : (
                    visibleFolders.map((folder) => {
                      const isExpanded =
                        Boolean(normalizedFilter) || expandedFolderIds.includes(folder.id);
                      const isAttached = attachedFolderIds.has(folder.id);

                      return (
                        <motion.div
                          key={folder.id}
                          role="treeitem"
                          aria-expanded={isExpanded}
                          variants={prefersReducedMotion ? undefined : STAGGER_ITEM_VARIANTS}
                        >
                          <div className="group flex items-center gap-1 rounded-xl pr-1 transition-colors hover:bg-black/[0.035]">
                            <motion.button
                              type="button"
                              onClick={() => toggleFolderExpanded(folder)}
                              whileTap={prefersReducedMotion ? undefined : { scale: 0.985 }}
                              className="flex-1 min-w-0 flex items-center gap-2 px-2 py-1.5 text-left cursor-pointer touch-manipulation select-none"
                              style={{
                                color: isExpanded
                                  ? 'var(--text-primary)'
                                  : 'var(--text-secondary)',
                              }}
                            >
                              <motion.span
                                animate={{ rotate: isExpanded ? 90 : 0 }}
                                transition={
                                  prefersReducedMotion
                                    ? { duration: 0.08 }
                                    : { duration: 0.18, ease: EASE_OUT_EXPO }
                                }
                                className="inline-flex shrink-0 opacity-60"
                                aria-hidden="true"
                              >
                                <ChevronRight className="w-3.5 h-3.5" />
                              </motion.span>
                              <span
                                className="inline-flex shrink-0"
                                style={{
                                  color: isExpanded || isAttached ? folder.accent : 'var(--text-muted)',
                                }}
                                aria-hidden="true"
                              >
                                {isExpanded ? (
                                  <FolderOpen className="w-3.5 h-3.5" />
                                ) : (
                                  <Folder className="w-3.5 h-3.5" />
                                )}
                              </span>
                              <span className="text-[12.5px] font-medium truncate">
                                {folder.name}
                              </span>
                              <span
                                className="ml-auto text-[10.5px] font-mono tabular-nums opacity-65 shrink-0"
                                style={{ color: 'var(--text-muted)' }}
                              >
                                {folder.fileCount}
                              </span>
                            </motion.button>

                            <motion.button
                              type="button"
                              onClick={() => handleToggleFolderAttach(folder)}
                              whileHover={prefersReducedMotion ? undefined : { scale: 1.08 }}
                              whileTap={prefersReducedMotion ? undefined : { scale: 0.92 }}
                              title={
                                isAttached
                                  ? `Remove /${folder.name} from chat context`
                                  : `Attach /${folder.name} to chat context`
                              }
                              aria-label={
                                isAttached
                                  ? `Remove ${folder.name} from context`
                                  : `Attach ${folder.name} to context`
                              }
                              className={`w-6 h-6 rounded-md inline-flex items-center justify-center transition-opacity cursor-pointer shrink-0 ${
                                isAttached
                                  ? 'opacity-100'
                                  : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100'
                              }`}
                              style={{
                                backgroundColor: isAttached ? 'var(--accent-soft)' : 'transparent',
                                color: isAttached
                                  ? 'var(--accent-primary)'
                                  : 'var(--text-muted)',
                              }}
                            >
                              {isAttached ? (
                                <Check className="w-3 h-3" />
                              ) : (
                                <Plus className="w-3 h-3" />
                              )}
                            </motion.button>
                          </div>

                          {/* Inline Animated Child Files */}
                          <AnimatePresence initial={false}>
                            {isExpanded && (
                              <motion.div
                                key={`${folder.id}-files`}
                                initial={
                                  prefersReducedMotion
                                    ? { opacity: 0 }
                                    : { opacity: 0, height: 0 }
                                }
                                animate={{ opacity: 1, height: 'auto' }}
                                exit={
                                  prefersReducedMotion
                                    ? { opacity: 0 }
                                    : { opacity: 0, height: 0 }
                                }
                                transition={{ duration: 0.22, ease: EASE_OUT_EXPO }}
                                className="overflow-hidden"
                              >
                                <div
                                  className="ml-4 pl-2.5 py-0.5 space-y-0.5 border-l"
                                  style={{ borderColor: 'var(--border-subtle)' }}
                                >
                                  {folder.fileEntries.map((file) => {
                                    const isFileSelected =
                                      selectedFile.folderId === folder.id &&
                                      selectedFile.fileName === file.name;
                                    return (
                                      <motion.button
                                        key={file.name}
                                        type="button"
                                        whileHover={prefersReducedMotion ? undefined : { x: 2 }}
                                        whileTap={prefersReducedMotion ? undefined : { scale: 0.985 }}
                                        transition={{ duration: 0.14 }}
                                        onClick={() =>
                                          setSelectedFile({
                                            folderId: folder.id,
                                            fileName: file.name,
                                          })
                                        }
                                        className="relative w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg text-left cursor-pointer touch-manipulation"
                                        style={{
                                          color: isFileSelected
                                            ? 'var(--text-primary)'
                                            : 'var(--text-secondary)',
                                        }}
                                      >
                                        {isFileSelected && (
                                          <motion.span
                                            layoutId="explorer-active-file"
                                            transition={
                                              prefersReducedMotion ? { duration: 0.08 } : TAB_SPRING
                                            }
                                            className="absolute inset-0 rounded-lg"
                                            style={{ backgroundColor: 'var(--bg-surface-solid)' }}
                                          />
                                        )}
                                        <span className="relative z-10 flex items-center gap-2 min-w-0">
                                          <FileCode2
                                            className="w-3.5 h-3.5 shrink-0"
                                            style={{
                                              color: isFileSelected
                                                ? 'var(--accent-primary)'
                                                : 'var(--text-muted)',
                                            }}
                                          />
                                          <span className="text-[12px] font-mono truncate">
                                            {file.name}
                                          </span>
                                        </span>
                                        <span
                                          className="relative z-10 text-[10px] font-mono tabular-nums opacity-55 shrink-0"
                                          style={{ color: 'var(--text-muted)' }}
                                        >
                                          {file.lines}L
                                        </span>
                                      </motion.button>
                                    );
                                  })}
                                </div>
                              </motion.div>
                            )}
                          </AnimatePresence>
                        </motion.div>
                      );
                    })
                  )}
                </motion.div>
              </LayoutGroup>

              {/* Sleek Interactive File Preview & Quick Actions */}
              <AnimatePresence mode="wait" initial={false}>
                <motion.div
                  key={`${activeFileDetail.folder.id}/${activeFileDetail.file.name}`}
                  initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: -4 }}
                  transition={{ duration: 0.18, ease: EASE_OUT_EXPO }}
                  className="mx-0.5 rounded-xl border overflow-hidden ultron-floating-card"
                  style={{ borderColor: 'var(--border-subtle)' }}
                >
                  <div
                    className="px-3 py-2 border-b flex items-center justify-between gap-2"
                    style={{ borderColor: 'var(--border-subtle)' }}
                  >
                    <div className="min-w-0">
                      <div
                        className="text-[11.5px] font-mono font-medium truncate"
                        style={{ color: 'var(--text-primary)' }}
                      >
                        {activeFileDetail.file.name}
                      </div>
                      <div
                        className="text-[10.5px] truncate"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        {activeFileDetail.folder.name} · {activeFileDetail.file.lines} lines
                      </div>
                    </div>
                    <motion.button
                      type="button"
                      onClick={() => void handleCopyPreview()}
                      whileTap={prefersReducedMotion ? undefined : { scale: 0.92 }}
                      title="Copy file snippet"
                      aria-label="Copy file snippet"
                      className="w-6.5 h-6.5 rounded-md inline-flex items-center justify-center hover:bg-black/[0.05] cursor-pointer shrink-0"
                      style={{ color: copiedSnippet ? '#16A34A' : 'var(--text-muted)' }}
                    >
                      {copiedSnippet ? (
                        <Check className="w-3.5 h-3.5" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                    </motion.button>
                  </div>

                  <pre className="m-0 px-3 py-2.5 bg-[#141211] text-[11px] leading-relaxed font-mono text-stone-300 overflow-x-auto no-scrollbar">
                    <code>{activeFileDetail.file.preview}</code>
                  </pre>

                  <div
                    className="p-2 flex items-center gap-1.5 border-t"
                    style={{ borderColor: 'var(--border-subtle)' }}
                  >
                    <motion.button
                      type="button"
                      onClick={() => handleToggleFolderAttach(activeFileDetail.folder)}
                      whileTap={prefersReducedMotion ? undefined : TACTILE_TAP}
                      className="flex-1 h-7.5 px-2.5 rounded-lg text-[11px] font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                      style={{
                        backgroundColor: attachedFolderIds.has(activeFileDetail.folder.id)
                          ? 'var(--accent-soft)'
                          : 'var(--bg-elevated)',
                        color: attachedFolderIds.has(activeFileDetail.folder.id)
                          ? 'var(--accent-primary)'
                          : 'var(--text-primary)',
                      }}
                    >
                      {attachedFolderIds.has(activeFileDetail.folder.id) ? (
                        <>
                          <Check className="w-3 h-3" />
                          <span>Attached</span>
                        </>
                      ) : (
                        <>
                          <Paperclip className="w-3 h-3" />
                          <span>Attach</span>
                        </>
                      )}
                    </motion.button>

                    {onAskAboutFile && (
                      <motion.button
                        type="button"
                        onClick={() =>
                          onAskAboutFile(activeFileDetail.folder, activeFileDetail.file)
                        }
                        whileTap={prefersReducedMotion ? undefined : TACTILE_TAP}
                        title={`Ask Ultron about ${activeFileDetail.file.name}`}
                        className="flex-1 h-7.5 px-2.5 rounded-lg text-[11px] font-medium inline-flex items-center justify-center gap-1 cursor-pointer transition-opacity hover:opacity-90"
                        style={{
                          backgroundColor: 'var(--cta-bg)',
                          color: 'var(--cta-text)',
                        }}
                      >
                        <span>Inspect</span>
                        <ArrowUpRight className="w-3 h-3" />
                      </motion.button>
                    )}
                  </div>
                </motion.div>
              </AnimatePresence>

              {/* Active Queued Context Items */}
              <AnimatePresence>
                {attachments.length > 0 && (
                  <motion.div
                    initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: 5 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: -4 }}
                    transition={{ duration: 0.16, ease: EASE_OUT_EXPO }}
                    className="px-1 space-y-1.5 pt-1"
                  >
                    <div
                      className="flex items-center justify-between text-[11px] font-medium"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      <span>Attached context</span>
                      <span className="font-mono tabular-nums">{attachments.length}</span>
                    </div>
                    <div className="space-y-1">
                      {attachments.map((att) => (
                        <div
                          key={att.id}
                          className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-xs"
                          style={{
                            backgroundColor: 'var(--bg-surface-solid)',
                            color: 'var(--text-secondary)',
                          }}
                        >
                          <span className="truncate font-mono text-[11px]">{att.name}</span>
                          <button
                            type="button"
                            onClick={() => onRemoveAttachment(att.id)}
                            aria-label={`Remove ${att.name} from context`}
                            className="p-0.5 rounded hover:bg-black/5 cursor-pointer shrink-0"
                            style={{ color: 'var(--text-muted)' }}
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </div>
                      ))}
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
            </>
            )}

            {/* Clean Flat Context Window Meter (No nested card-in-card) */}
            <div
              className="px-4 py-3 border-t shrink-0 space-y-2"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span className="font-medium truncate" style={{ color: 'var(--text-secondary)' }}>
                  {activeModelLabel}
                </span>
                <span
                  className="font-mono tabular-nums shrink-0"
                  style={{ color: 'var(--text-muted)' }}
                >
                  {formattedTokens} / {formattedMax}
                </span>
              </div>

              <div
                className="h-1 w-full rounded-full overflow-hidden"
                style={{ backgroundColor: 'var(--border-subtle)' }}
                role="progressbar"
                aria-label="Context token usage"
                aria-valuenow={tokenPercent}
                aria-valuemin={0}
                aria-valuemax={100}
              >
                <motion.div
                  initial={false}
                  animate={{ scaleX: tokenRatio }}
                  transition={
                    prefersReducedMotion
                      ? { duration: 0.08 }
                      : { type: 'spring', stiffness: 220, damping: 28 }
                  }
                  className="h-full w-full origin-left rounded-full"
                  style={{
                    background:
                      'linear-gradient(90deg, var(--accent-primary), var(--accent-secondary))',
                    willChange: 'transform',
                  }}
                />
              </div>
            </div>
          </motion.div>
        </aside>
      </>
    );
  },
);

RightContextPanel.displayName = 'RightContextPanel';
