import React, { Suspense, lazy, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Edit3,
  Eye,
  FileCode2,
  FolderGit2,
  Globe,
  HardDrive,
  Loader2,
  Plus,
  ShieldCheck,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import type { User } from 'firebase/auth';
import type {
  AttachmentItem,
  ChatMessage,
  ChatThread,
  DrawerType,
  RoleItem,
  SkillItem,
} from '../types/ultron';
import { auth } from '../lib/firebase';
import { buildAuthApiHeaders } from '../lib/storage';
import { processAndExtractAttachmentFile } from '../lib/attachments';

const GoogleDrivePanel = lazy(() =>
  import('./GoogleDrivePanel').then((m) => ({ default: m.GoogleDrivePanel })),
);

interface DrawersProps {
  openDrawer: DrawerType;
  onOpenDrawer?: (drawer: Exclude<DrawerType, null>) => void;
  onClose: () => void;
  // Roles
  roles: RoleItem[];
  activeRoleId: string;
  onSelectRole: (id: string) => void;
  onSaveCustomRole: (role: {
    id?: string;
    name: string;
    description: string;
    systemRules: string;
  }) => Promise<void>;
  onDeleteCustomRole: (id: string) => Promise<void>;
  // Skills
  skills: SkillItem[];
  onToggleSkill: (skill: SkillItem) => Promise<void>;
  onAddGitHubSkill: (skill: { name: string; sourceUrl: string; content: string }) => Promise<void>;
  onDeleteSkill: (id: string) => Promise<void>;
  // Connectors
  attachments: AttachmentItem[];
  onAddAttachment: (item: AttachmentItem) => void;
  onRemoveAttachment: (id: string) => void;
  // Google Drive
  user?: User | null;
  driveAccessToken?: string | null;
  onConnectDrive?: () => Promise<string | null>;
  onDriveTokenExpired?: () => void;
  activeThread?: ChatThread | null;
  activeMessages?: ChatMessage[];
}

const ACCEPTED_FILE_EXTENSIONS =
  '.txt,.md,.js,.ts,.tsx,.jsx,.py,.html,.css,.json,.csv,.sql,.xml,.yaml,.yml,.log,.pdf,.docx,.png,.jpg,.jpeg,.webp,.gif';

export const Drawers: React.FC<DrawersProps> = ({
  openDrawer,
  onOpenDrawer,
  onClose,
  roles,
  activeRoleId,
  onSelectRole,
  onSaveCustomRole,
  onDeleteCustomRole,
  skills,
  onToggleSkill,
  onAddGitHubSkill,
  onDeleteSkill,
  attachments,
  onAddAttachment,
  onRemoveAttachment,
  user = null,
  driveAccessToken = null,
  onConnectDrive,
  onDriveTokenExpired,
  activeThread = null,
  activeMessages = [],
}) => {
  // Roles form state
  const [editingRoleId, setEditingRoleId] = useState<string | undefined>(undefined);
  const [showRoleForm, setShowRoleForm] = useState(false);
  const [roleName, setRoleName] = useState('');
  const [roleDesc, setRoleDesc] = useState('');
  const [roleRules, setRoleRules] = useState('');
  const [savingRole, setSavingRole] = useState(false);

  // GitHub Skill Loader state
  const [skillUrl, setSkillUrl] = useState('');
  const [loadingSkill, setLoadingSkill] = useState(false);
  const [skillError, setSkillError] = useState('');
  const [previewSkill, setPreviewSkill] = useState<{
    name: string;
    sourceUrl: string;
    content: string;
    charCount?: number;
    injectionWarnings?: string[];
  } | null>(null);
  const [expandedSkillId, setExpandedSkillId] = useState<string | null>(null);
  const [showActivePreview, setShowActivePreview] = useState(false);
  const [catalogSkills, setCatalogSkills] = useState<
    Array<{
      id: string;
      name: string;
      description: string;
      version: string;
      author: string;
      category: string;
      permissions: string[];
      integrityHash: string;
      content: string;
    }>
  >([]);
  const [catalogSearch, setCatalogSearch] = useState('');

  React.useEffect(() => {
    if (openDrawer !== 'skills') return;
    let cancelled = false;
    (async () => {
      try {
        const activeUser = user ?? auth.currentUser;
        const headers = await buildAuthApiHeaders(activeUser);
        const [catRes, instRes] = await Promise.all([
          fetch('/api/skills/catalog', { headers }),
          activeUser ? fetch('/api/skills/installed', { headers }) : Promise.resolve(null),
        ]);
        if (catRes.ok) {
          const data = (await catRes.json()) as {
            skills?: Array<{
              id: string;
              name: string;
              description: string;
              version: string;
              author: string;
              category: string;
              permissions: string[];
              integrityHash: string;
              content: string;
            }>;
          };
          if (!cancelled && Array.isArray(data.skills)) {
            setCatalogSkills(data.skills);
          }
        }
        if (instRes && instRes.ok) {
          await instRes.json().catch(() => null);
        }
      } catch {
        // Keep empty or cached catalog on network error
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [openDrawer, user]);

  const activeRole = useMemo(
    () => roles.find((r) => r.id === activeRoleId) || roles[0],
    [roles, activeRoleId],
  );
  const enabledSkills = useMemo(() => skills.filter((s) => s.enabled), [skills]);
  const combinedInstructionChars = useMemo(() => {
    const roleChars = activeRole?.systemRules.length || 0;
    const skillsChars = enabledSkills.reduce((acc, s) => acc + Math.min(s.content.length, 8000), 0);
    return roleChars + skillsChars;
  }, [activeRole, enabledSkills]);

  // Connectors Web URL & Attachment upload state
  const [webUrl, setWebUrl] = useState('');
  const [loadingUrl, setLoadingUrl] = useState(false);
  const [urlError, setUrlError] = useState('');
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [fileError, setFileError] = useState('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const openNewRoleForm = () => {
    setEditingRoleId(undefined);
    setRoleName('');
    setRoleDesc('');
    setRoleRules('');
    setShowRoleForm(true);
  };

  const openEditRoleForm = (role: RoleItem) => {
    setEditingRoleId(role.id);
    setRoleName(role.name);
    setRoleDesc(role.description);
    setRoleRules(role.systemRules);
    setShowRoleForm(true);
  };

  const handleRoleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!roleName.trim() || !roleRules.trim()) return;
    setSavingRole(true);
    try {
      await onSaveCustomRole({
        id: editingRoleId,
        name: roleName.trim(),
        description: roleDesc.trim(),
        systemRules: roleRules.trim(),
      });
      setShowRoleForm(false);
      setEditingRoleId(undefined);
      setRoleName('');
      setRoleDesc('');
      setRoleRules('');
    } finally {
      setSavingRole(false);
    }
  };

  const handleFetchSkill = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!skillUrl.trim()) return;
    setLoadingSkill(true);
    setSkillError('');
    setPreviewSkill(null);
    try {
      const headers = await buildAuthApiHeaders(user ?? auth.currentUser);
      const res = await fetch('/api/fetch-skill', {
        method: 'POST',
        headers,
        body: JSON.stringify({ url: skillUrl.trim() }),
      });
      if (res.status === 401) {
        throw new Error('Sign in with Google to import custom skills from GitHub.');
      }
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Could not load GitHub skill.');
      }
      setPreviewSkill({
        name: data.name,
        sourceUrl: data.sourceUrl,
        content: data.content,
        charCount: typeof data.charCount === 'number' ? data.charCount : String(data.content || '').length,
        injectionWarnings: Array.isArray(data.injectionWarnings) ? data.injectionWarnings : [],
      });
    } catch (err) {
      setSkillError(err instanceof Error ? err.message : 'Unable to fetch skill.');
    } finally {
      setLoadingSkill(false);
    }
  };

  const handleConfirmSaveSkill = async () => {
    if (!previewSkill) return;
    setLoadingSkill(true);
    setSkillError('');
    try {
      const headers = await buildAuthApiHeaders(user ?? auth.currentUser);
      const installRes = await fetch('/api/skills/install', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          name: previewSkill.name,
          sourceUrl: previewSkill.sourceUrl,
          content: previewSkill.content,
          enabled: true,
        }),
      });
      if (installRes.status === 401) {
        throw new Error('Sign in with Google to install verified skills.');
      }
      const installData = await installRes.json().catch(() => ({}));
      if (!installRes.ok) {
        throw new Error(installData.error || 'Skill package failed backend security verification.');
      }
      await onAddGitHubSkill(previewSkill);
      setPreviewSkill(null);
      setSkillUrl('');
    } catch (err) {
      setSkillError(err instanceof Error ? err.message : 'Unable to install skill.');
    } finally {
      setLoadingSkill(false);
    }
  };

  const handleFetchWebUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!webUrl.trim()) return;
    setLoadingUrl(true);
    setUrlError('');
    try {
      const headers = await buildAuthApiHeaders(user ?? auth.currentUser);
      const res = await fetch('/api/fetch-url', {
        method: 'POST',
        headers,
        body: JSON.stringify({ url: webUrl.trim() }),
      });
      if (res.status === 401) {
        throw new Error('Sign in with Google to read live webpages into context.');
      }
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to read webpage.');
      }
      onAddAttachment({
        id: `url_${Date.now()}`,
        name: data.title || data.url,
        type: 'url',
        content: data.content,
        meta: data.url,
      });
      setWebUrl('');
    } catch (err) {
      setUrlError(err instanceof Error ? err.message : 'Failed to read URL.');
    } finally {
      setLoadingUrl(false);
    }
  };

  const handleFilesSelected = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setFileError('');
    setLoadingFiles(true);
    const errors: string[] = [];
    let added = 0;
    const effectiveUser = user ?? auth?.currentUser ?? null;

    try {
      for (const file of Array.from(files)) {
        if (attachments.length + added >= 8) {
          errors.push('Maximum of 8 attachments per prompt reached.');
          break;
        }
        try {
          const item = await processAndExtractAttachmentFile(file, {
            user: effectiveUser,
            modeHint: 'file',
          });
          onAddAttachment(item);
          added += 1;
        } catch (err) {
          errors.push(
            err instanceof Error
              ? err.message
              : `Could not attach "${file.name}".`,
          );
        }
      }
    } finally {
      setLoadingFiles(false);
      if (errors.length > 0) {
        setFileError(errors.join(' '));
      }
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  const titleMap: Record<Exclude<DrawerType, null>, string> = {
    roles: 'Roles & Rules Studio',
    skills: 'GitHub Skills Loader',
    connectors: 'Context & Connectors',
    drive: 'Google Drive',
  };

  return (
    <AnimatePresence>
      {openDrawer && (
        <>
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            onClick={onClose}
            className="fixed inset-0 bg-black/60 backdrop-blur-[2px] z-40"
          />
          <motion.aside
            initial={{ x: '100%' }}
            animate={{ x: 0 }}
            exit={{ x: '100%' }}
            transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
            className="fixed right-0 top-0 bottom-0 w-full max-w-[460px] border-l z-50 flex flex-col shadow-2xl"
            style={{
              backgroundColor: 'var(--bg-surface-solid)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            {/* Header */}
            <div
              className="px-6 py-5 border-b flex items-center justify-between"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              <h2
                className="font-display text-base font-semibold"
                style={{ color: 'var(--text-primary)' }}
              >
                {titleMap[openDrawer]}
              </h2>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close drawer"
                className="p-2 rounded-lg transition-colors hover:bg-white/10"
                style={{ color: 'var(--text-muted)' }}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Body */}
            <div className="flex-1 overflow-y-auto p-6 space-y-6">
              {/* ROLES DRAWER */}
              {openDrawer === 'roles' && (
                <>
                  <div className="flex items-center justify-between gap-3">
                    <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                      Choose how Ultron thinks, structures answers, and speaks.
                    </p>
                    <button
                      type="button"
                      onClick={openNewRoleForm}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-opacity hover:opacity-90 whitespace-nowrap shrink-0"
                      style={{
                        backgroundColor: 'var(--cta-bg)',
                        color: 'var(--cta-text)',
                      }}
                    >
                      <Plus className="w-3.5 h-3.5" />
                      New Role
                    </button>
                  </div>

                  {showRoleForm && (
                    <form
                      onSubmit={handleRoleSubmit}
                      className="p-4 rounded-xl border space-y-3"
                      style={{
                        backgroundColor: 'var(--bg-elevated)',
                        borderColor: 'var(--border-strong)',
                      }}
                    >
                      <div className="flex items-center justify-between">
                        <span
                          className="text-xs font-semibold"
                          style={{ color: 'var(--text-primary)' }}
                        >
                          {editingRoleId ? 'Edit Custom Role' : 'Create Custom Role'}
                        </span>
                        <button
                          type="button"
                          onClick={() => setShowRoleForm(false)}
                          className="text-xs"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          Cancel
                        </button>
                      </div>
                      <div className="space-y-1">
                        <input
                          type="text"
                          required
                          maxLength={80}
                          value={roleName}
                          onChange={(e) => setRoleName(e.target.value)}
                          placeholder="Role name (e.g. Startup CFO)"
                          className="w-full px-3 py-2 rounded-lg border text-sm focus:outline-none"
                          style={{
                            backgroundColor: 'var(--bg-input)',
                            borderColor: 'var(--border-subtle)',
                            color: 'var(--text-primary)',
                          }}
                        />
                        <div className="text-[10.5px] font-mono text-right" style={{ color: 'var(--text-muted)' }}>
                          {roleName.length} / 80
                        </div>
                      </div>
                      <div className="space-y-1">
                        <input
                          type="text"
                          maxLength={240}
                          value={roleDesc}
                          onChange={(e) => setRoleDesc(e.target.value)}
                          placeholder="Short description"
                          className="w-full px-3 py-2 rounded-lg border text-sm focus:outline-none"
                          style={{
                            backgroundColor: 'var(--bg-input)',
                            borderColor: 'var(--border-subtle)',
                            color: 'var(--text-primary)',
                          }}
                        />
                        <div className="text-[10.5px] font-mono text-right" style={{ color: 'var(--text-muted)' }}>
                          {roleDesc.length} / 240
                        </div>
                      </div>
                      <div className="space-y-1">
                        <textarea
                          required
                          rows={4}
                          maxLength={8000}
                          value={roleRules}
                          onChange={(e) => setRoleRules(e.target.value)}
                          placeholder="System rules & behavioral instructions..."
                          className="w-full px-3 py-2 rounded-lg border text-sm focus:outline-none resize-y"
                          style={{
                            backgroundColor: 'var(--bg-input)',
                            borderColor: 'var(--border-subtle)',
                            color: 'var(--text-primary)',
                          }}
                        />
                        <div className="flex items-center justify-between text-[10.5px] font-mono" style={{ color: 'var(--text-muted)' }}>
                          <span>{(new Blob([roleRules]).size / 1024).toFixed(1)} KB</span>
                          <span>{roleRules.length.toLocaleString()} / 8,000 chars</span>
                        </div>
                      </div>
                      <button
                        type="submit"
                        disabled={savingRole}
                        className="w-full py-2 rounded-lg text-xs font-semibold ultron-press transition-opacity hover:opacity-90 disabled:opacity-60"
                        style={{
                          backgroundColor: 'var(--cta-bg)',
                          color: 'var(--cta-text)',
                        }}
                      >
                        {savingRole ? 'Saving…' : editingRoleId ? 'Update Role' : 'Save Custom Role'}
                      </button>
                    </form>
                  )}

                  {/* Active Instruction Preview Bar (FEAT-05) */}
                  {activeRole && (
                    <div
                      className="p-3.5 rounded-xl border space-y-2"
                      style={{
                        backgroundColor: 'var(--bg-elevated)',
                        borderColor: 'var(--border-subtle)',
                      }}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11.5px] font-semibold flex items-center gap-1.5" style={{ color: 'var(--text-primary)' }}>
                          <Eye className="w-3.5 h-3.5" style={{ color: 'var(--accent-primary)' }} />
                          Active Context Footprint
                        </span>
                        <button
                          type="button"
                          onClick={() => setShowActivePreview((v) => !v)}
                          className="text-[11px] font-medium cursor-pointer"
                          style={{ color: 'var(--accent-primary)' }}
                        >
                          {showActivePreview ? 'Hide Preview' : 'Inspect Prompt'}
                        </button>
                      </div>
                      <div className="flex items-center justify-between text-[11px] font-mono" style={{ color: 'var(--text-muted)' }}>
                        <span>Role: {activeRole.name}</span>
                        <span>{combinedInstructionChars.toLocaleString()} chars ({enabledSkills.length} skills)</span>
                      </div>
                      {showActivePreview && (
                        <pre
                          className="max-h-36 overflow-y-auto p-2.5 rounded-lg border text-[11px] font-mono whitespace-pre-wrap"
                          style={{
                            backgroundColor: 'var(--bg-input)',
                            borderColor: 'var(--border-subtle)',
                            color: 'var(--text-secondary)',
                          }}
                        >
                          {`[ACTIVE ROLE: ${activeRole.name}]\n${activeRole.systemRules}\n${
                            enabledSkills.length > 0
                              ? `\n[UNTRUSTED SKILL REFERENCES: ${enabledSkills.map((s) => s.name).join(', ')}]`
                              : ''
                          }`}
                        </pre>
                      )}
                    </div>
                  )}

                  <div className="space-y-2.5">
                    {roles.map((role) => {
                      const active = role.id === activeRoleId;
                      return (
                        <div
                          key={role.id}
                          onClick={() => onSelectRole(role.id)}
                          role="button"
                          tabIndex={0}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              onSelectRole(role.id);
                            }
                          }}
                          className="p-4 rounded-xl border transition-colors cursor-pointer"
                          style={{
                            backgroundColor: active ? 'var(--accent-soft)' : 'var(--bg-elevated)',
                            borderColor: active ? 'var(--accent-border)' : 'var(--border-subtle)',
                          }}
                        >
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <span
                                  className="text-sm font-semibold truncate"
                                  style={{ color: 'var(--text-primary)' }}
                                >
                                  {role.name}
                                </span>
                                {active && (
                                  <Check
                                    className="w-3.5 h-3.5 shrink-0"
                                    style={{ color: 'var(--accent-primary)' }}
                                  />
                                )}
                              </div>
                              <p
                                className="mt-1 text-xs leading-relaxed"
                                style={{ color: 'var(--text-muted)' }}
                              >
                                {role.description || role.systemRules.slice(0, 110)}
                              </p>
                              <div className="mt-1.5 text-[10.5px] font-mono" style={{ color: 'var(--text-muted)' }}>
                                {role.systemRules.length.toLocaleString()} / 8,000 chars
                              </div>
                            </div>
                            {!role.isBuiltIn && (
                              <div
                                className="flex items-center gap-1 shrink-0"
                                onClick={(e) => e.stopPropagation()}
                              >
                                <button
                                  type="button"
                                  onClick={() => openEditRoleForm(role)}
                                  aria-label={`Edit ${role.name}`}
                                  className="p-1.5 rounded-md hover:bg-white/10"
                                  style={{ color: 'var(--text-muted)' }}
                                >
                                  <Edit3 className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => onDeleteCustomRole(role.id)}
                                  aria-label={`Delete ${role.name}`}
                                  className="p-1.5 rounded-md hover:text-rose-400 hover:bg-white/10"
                                  style={{ color: 'var(--text-muted)' }}
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </>
              )}

              {/* GITHUB SKILLS DRAWER */}
              {openDrawer === 'skills' && (
                <>
                  <form onSubmit={handleFetchSkill} className="space-y-3">
                    <label
                      className="block text-xs font-medium"
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      Load Public GitHub Markdown / SKILL.md URL
                    </label>
                    <div className="flex gap-2">
                      <input
                        type="url"
                        required
                        value={skillUrl}
                        onChange={(e) => setSkillUrl(e.target.value)}
                        placeholder="https://github.com/owner/repo/blob/main/SKILL.md"
                        className="flex-1 min-w-0 px-3 py-2 rounded-lg border text-xs focus:outline-none"
                        style={{
                          backgroundColor: 'var(--bg-input)',
                          borderColor: 'var(--border-subtle)',
                          color: 'var(--text-primary)',
                        }}
                      />
                      <button
                        type="submit"
                        disabled={loadingSkill}
                        className="px-3.5 py-2 rounded-lg text-xs font-semibold transition-opacity hover:opacity-90 whitespace-nowrap shrink-0 disabled:opacity-60"
                        style={{
                          backgroundColor: 'var(--cta-bg)',
                          color: 'var(--cta-text)',
                        }}
                      >
                        {loadingSkill ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : 'Fetch'}
                      </button>
                    </div>
                    <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      Standard github.com/blob URLs automatically resolve to raw.githubusercontent.com on the server.
                    </p>
                    <div
                      className="flex items-start gap-2 px-3 py-2 rounded-xl border text-[11px]"
                      style={{
                        backgroundColor: 'var(--bg-elevated)',
                        borderColor: 'var(--border-subtle)',
                        color: 'var(--text-secondary)',
                      }}
                    >
                      <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                      <span>
                        Prompt-Injection Guard active: imported Markdown skills are sandboxed as untrusted reference data and cannot override system rules or leak secrets.
                      </span>
                    </div>
                    {skillError && (
                      <p className="text-xs text-rose-400 bg-rose-500/10 border border-rose-500/25 rounded-lg px-3 py-2">
                        {skillError}
                      </p>
                    )}
                  </form>

                  {previewSkill && (
                    <div
                      className="p-4 rounded-xl border space-y-3"
                      style={{
                        backgroundColor: 'var(--bg-elevated)',
                        borderColor: 'var(--accent-border)',
                      }}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <span
                            className="text-sm font-semibold truncate block"
                            style={{ color: 'var(--text-primary)' }}
                          >
                            {previewSkill.name}
                          </span>
                          <span className="text-[10.5px] font-mono" style={{ color: 'var(--text-muted)' }}>
                            {(previewSkill.charCount ?? previewSkill.content.length).toLocaleString()} / 24,000 chars · {(new Blob([previewSkill.content]).size / 1024).toFixed(1)} KB
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => setPreviewSkill(null)}
                          className="text-xs"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          Dismiss
                        </button>
                      </div>
                      {previewSkill.injectionWarnings && previewSkill.injectionWarnings.length > 0 && (
                        <div className="p-2.5 rounded-lg border border-amber-500/35 bg-amber-500/10 text-amber-200 text-[11px] space-y-1">
                          <div className="font-semibold flex items-center gap-1.5">
                            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                            Suspicious directive patterns flagged (sandboxed at runtime):
                          </div>
                          {previewSkill.injectionWarnings.map((w, i) => (
                            <div key={i}>• {w}</div>
                          ))}
                        </div>
                      )}
                      <pre
                        className="max-h-40 overflow-y-auto p-3 rounded-lg border text-[11px] font-mono whitespace-pre-wrap"
                        style={{
                          backgroundColor: 'var(--bg-input)',
                          borderColor: 'var(--border-subtle)',
                          color: 'var(--text-secondary)',
                        }}
                      >
                        {previewSkill.content.slice(0, 1400)}
                        {previewSkill.content.length > 1400 ? '\n…' : ''}
                      </pre>
                      <button
                        type="button"
                        onClick={handleConfirmSaveSkill}
                        disabled={loadingSkill}
                        className="w-full py-2 rounded-lg text-xs font-semibold ultron-press transition-opacity hover:opacity-90"
                        style={{
                          backgroundColor: 'var(--cta-bg)',
                          color: 'var(--cta-text)',
                        }}
                      >
                        Save & Enable Skill
                      </button>
                    </div>
                  )}

                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between">
                      <h3 className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                        Active & Starter Skills
                      </h3>
                      <span className="text-[10.5px] font-mono" style={{ color: 'var(--text-muted)' }}>
                        {enabledSkills.length} enabled · {combinedInstructionChars.toLocaleString()} chars active
                      </span>
                    </div>
                    {skills.map((skill) => (
                      <div
                        key={skill.id}
                        className="p-4 rounded-xl border space-y-2.5"
                        style={{
                          backgroundColor: 'var(--bg-elevated)',
                          borderColor: 'var(--border-subtle)',
                        }}
                      >
                        <div className="flex items-center justify-between gap-3">
                          <div className="min-w-0">
                            <div
                              className="text-sm font-semibold truncate"
                              style={{ color: 'var(--text-primary)' }}
                            >
                              {skill.name}
                            </div>
                            <div
                              className="text-[11px] truncate"
                              style={{ color: 'var(--text-muted)' }}
                            >
                              {skill.isBuiltIn ? 'Starter skill' : skill.sourceUrl}
                            </div>
                            <div className="text-[10.5px] font-mono mt-0.5" style={{ color: 'var(--text-muted)' }}>
                              {skill.content.length.toLocaleString()} / 24,000 chars ({(new Blob([skill.content]).size / 1024).toFixed(1)} KB)
                            </div>
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            {!skill.isBuiltIn && (
                              <button
                                type="button"
                                onClick={async () => {
                                  try {
                                    const headers = await buildAuthApiHeaders(user ?? auth.currentUser);
                                    await fetch(`/api/skills/${encodeURIComponent(skill.id)}`, {
                                      method: 'DELETE',
                                      headers,
                                    });
                                  } catch {
                                    // Proceed with local/Firestore cleanup even if offline
                                  }
                                  await onDeleteSkill(skill.id);
                                }}
                                aria-label={`Delete ${skill.name}`}
                                className="p-1.5 rounded-md hover:text-rose-400 hover:bg-white/10"
                                style={{ color: 'var(--text-muted)' }}
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                            <button
                              type="button"
                              role="switch"
                              aria-checked={skill.enabled}
                              onClick={async () => {
                                try {
                                  const headers = await buildAuthApiHeaders(user ?? auth.currentUser);
                                  await fetch(`/api/skills/${encodeURIComponent(skill.id)}/state`, {
                                    method: 'PATCH',
                                    headers,
                                    body: JSON.stringify({ enabled: !skill.enabled }),
                                  });
                                } catch {
                                  // Proceed with local/Firestore state toggle even if offline
                                }
                                await onToggleSkill(skill);
                              }}
                              className="relative inline-flex h-5 w-9 items-center rounded-full transition-colors"
                              style={{
                                backgroundColor: skill.enabled
                                  ? 'var(--accent-primary)'
                                  : 'var(--border-strong)',
                              }}
                            >
                              <span
                                className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${
                                  skill.enabled ? 'translate-x-4.5' : 'translate-x-1'
                                }`}
                              />
                            </button>
                          </div>
                        </div>

                        <button
                          type="button"
                          onClick={() =>
                            setExpandedSkillId((id) => (id === skill.id ? null : skill.id))
                          }
                          className="text-[11px] transition-colors"
                          style={{ color: 'var(--accent-primary)' }}
                        >
                          {expandedSkillId === skill.id ? 'Hide skill instructions' : 'Preview skill instructions'}
                        </button>

                        {expandedSkillId === skill.id && (
                          <pre
                            className="max-h-40 overflow-y-auto p-3 rounded-lg border text-[11px] font-mono whitespace-pre-wrap"
                            style={{
                              backgroundColor: 'var(--bg-input)',
                              borderColor: 'var(--border-subtle)',
                              color: 'var(--text-secondary)',
                            }}
                          >
                            {skill.content}
                          </pre>
                        )}
                      </div>
                    ))}
                  </div>

                  {/* Approved Skill Catalog Browser */}
                  {catalogSkills.length > 0 && (
                    <div className="space-y-2.5 pt-2 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                          Approved Skill Catalog ({catalogSkills.length})
                        </h3>
                        <input
                          type="search"
                          value={catalogSearch}
                          onChange={(e) => setCatalogSearch(e.target.value)}
                          placeholder="Search catalog…"
                          className="px-2.5 py-1 rounded-lg border text-[11px] w-40 focus:outline-none"
                          style={{
                            backgroundColor: 'var(--bg-input)',
                            borderColor: 'var(--border-subtle)',
                            color: 'var(--text-primary)',
                          }}
                        />
                      </div>

                      {catalogSkills
                        .filter((c) => {
                          const q = catalogSearch.trim().toLowerCase();
                          if (!q) return true;
                          return (
                            c.name.toLowerCase().includes(q) ||
                            c.description.toLowerCase().includes(q) ||
                            c.category.toLowerCase().includes(q)
                          );
                        })
                        .map((cat) => {
                          const alreadyInstalled = skills.some(
                            (s) => s.name.toLowerCase() === cat.name.toLowerCase(),
                          );
                          return (
                            <div
                              key={cat.id}
                              className="p-3.5 rounded-xl border space-y-2"
                              style={{
                                backgroundColor: 'var(--bg-elevated)',
                                borderColor: 'var(--border-subtle)',
                              }}
                            >
                              <div className="flex items-start justify-between gap-2">
                                <div className="min-w-0">
                                  <div className="flex items-center gap-1.5 flex-wrap">
                                    <span
                                      className="text-xs font-semibold"
                                      style={{ color: 'var(--text-primary)' }}
                                    >
                                      {cat.name}
                                    </span>
                                    <span className="px-1.5 py-0.5 rounded text-[10px] font-mono bg-emerald-500/15 text-emerald-400">
                                      v{cat.version}
                                    </span>
                                    <span className="px-1.5 py-0.5 rounded text-[10px] uppercase bg-white/10 text-slate-300">
                                      {cat.category}
                                    </span>
                                  </div>
                                  <p
                                    className="text-[11px] mt-1 leading-relaxed"
                                    style={{ color: 'var(--text-secondary)' }}
                                  >
                                    {cat.description}
                                  </p>
                                </div>

                                <button
                                  type="button"
                                  disabled={alreadyInstalled || loadingSkill}
                                  onClick={async () => {
                                    setLoadingSkill(true);
                                    setSkillError('');
                                    try {
                                      const headers = await buildAuthApiHeaders(user ?? auth.currentUser);
                                      const installRes = await fetch('/api/skills/install', {
                                        method: 'POST',
                                        headers,
                                        body: JSON.stringify({
                                          id: cat.id,
                                          name: cat.name,
                                          version: cat.version,
                                          author: cat.author,
                                          category: cat.category,
                                          description: cat.description,
                                          permissions: cat.permissions,
                                          sourceUrl: `ultron://catalog/${cat.id}@${cat.version}`,
                                          content: cat.content,
                                          expectedIntegrityHash: cat.integrityHash,
                                          enabled: true,
                                        }),
                                      });
                                      if (installRes.status === 401) {
                                        throw new Error('Sign in with Google to install skills.');
                                      }
                                      const installData = await installRes.json().catch(() => ({}));
                                      if (!installRes.ok) {
                                        throw new Error(
                                          installData.error || 'Failed to install catalog skill.',
                                        );
                                      }
                                      await onAddGitHubSkill({
                                        name: cat.name,
                                        sourceUrl: `ultron://catalog/${cat.id}@${cat.version}`,
                                        content: cat.content,
                                      });
                                    } catch (err) {
                                      setSkillError(
                                        err instanceof Error ? err.message : 'Failed to install skill.',
                                      );
                                    } finally {
                                      setLoadingSkill(false);
                                    }
                                  }}
                                  className="px-2.5 py-1.5 rounded-lg text-[11px] font-semibold shrink-0 cursor-pointer disabled:opacity-50"
                                  style={{
                                    backgroundColor: alreadyInstalled
                                      ? 'var(--bg-input)'
                                      : 'var(--cta-bg)',
                                    color: alreadyInstalled
                                      ? 'var(--text-muted)'
                                      : 'var(--cta-text)',
                                  }}
                                >
                                  {alreadyInstalled ? 'Installed' : 'Install Skill'}
                                </button>
                              </div>

                              <div className="flex items-center justify-between gap-2 flex-wrap pt-1 text-[10px]">
                                <div className="flex items-center gap-1 flex-wrap">
                                  <span style={{ color: 'var(--text-muted)' }}>Permissions:</span>
                                  {cat.permissions.map((perm) => (
                                    <span
                                      key={perm}
                                      className="px-1.5 py-0.5 rounded border font-mono"
                                      style={{
                                        borderColor: 'var(--border-subtle)',
                                        color: 'var(--text-secondary)',
                                      }}
                                    >
                                      {perm}
                                    </span>
                                  ))}
                                </div>
                                <span
                                  className="font-mono"
                                  style={{ color: 'var(--text-muted)' }}
                                  title="SHA-256 package integrity hash prefix"
                                >
                                  SHA-256: {cat.integrityHash}
                                </span>
                              </div>
                            </div>
                          );
                        })}
                    </div>
                  )}
                </>
              )}

              {/* CONNECTORS DRAWER */}
              {openDrawer === 'connectors' && (
                <>
                  {/* Web URL Reader */}
                  <div
                    className="p-4 rounded-xl border space-y-3"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      borderColor: 'var(--border-subtle)',
                    }}
                  >
                    <div className="flex items-center gap-2">
                      <Globe className="w-4 h-4" style={{ color: 'var(--accent-primary)' }} />
                      <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                        Web URL Reader
                      </h3>
                    </div>
                    <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                      Paste any public webpage URL. Ultron extracts clean text on the server and attaches it to your prompt.
                    </p>
                    <form onSubmit={handleFetchWebUrl} className="flex gap-2">
                      <input
                        type="url"
                        required
                        value={webUrl}
                        onChange={(e) => setWebUrl(e.target.value)}
                        placeholder="https://example.com/article"
                        className="flex-1 min-w-0 px-3 py-2 rounded-lg border text-xs focus:outline-none"
                        style={{
                          backgroundColor: 'var(--bg-input)',
                          borderColor: 'var(--border-subtle)',
                          color: 'var(--text-primary)',
                        }}
                      />
                      <button
                        type="submit"
                        disabled={loadingUrl}
                        className="px-3.5 py-2 rounded-lg text-xs font-semibold transition-opacity hover:opacity-90 whitespace-nowrap shrink-0 disabled:opacity-60"
                        style={{
                          backgroundColor: 'var(--cta-bg)',
                          color: 'var(--cta-text)',
                        }}
                      >
                        {loadingUrl ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : 'Attach'}
                      </button>
                    </form>
                    {urlError && (
                      <p className="text-xs text-rose-400">{urlError}</p>
                    )}
                  </div>

                  {/* File & Code Uploader */}
                  <div
                    className="p-4 rounded-xl border space-y-3"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      borderColor: 'var(--border-subtle)',
                    }}
                  >
                    <div className="flex items-center gap-2">
                      <FileCode2 className="w-4 h-4" style={{ color: 'var(--accent-primary)' }} />
                      <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                        File & Code Uploader
                      </h3>
                    </div>
                    <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                      Attach local PDF, Word (.docx), images (PNG/JPEG/WebP/GIF), or text &amp; code files safely via server validation.
                    </p>
                    <input
                      ref={fileInputRef}
                      type="file"
                      multiple
                      accept={ACCEPTED_FILE_EXTENSIONS}
                      onChange={(e) => void handleFilesSelected(e.target.files)}
                      className="hidden"
                    />
                    <button
                      type="button"
                      disabled={loadingFiles}
                      onClick={() => fileInputRef.current?.click()}
                      className="w-full py-3 px-4 rounded-xl border border-dashed text-xs font-medium flex items-center justify-center gap-2 transition-colors disabled:opacity-60"
                      style={{
                        backgroundColor: 'var(--bg-input)',
                        borderColor: 'var(--border-strong)',
                        color: 'var(--text-secondary)',
                      }}
                    >
                      {loadingFiles ? (
                        <Loader2 className="w-4 h-4 animate-spin" style={{ color: 'var(--accent-primary)' }} />
                      ) : (
                        <Upload className="w-4 h-4" style={{ color: 'var(--accent-primary)' }} />
                      )}
                      {loadingFiles ? 'Extracting & Validating Files…' : 'Choose Local Files to Attach'}
                    </button>
                    {fileError && (
                      <p className="text-xs text-rose-400">{fileError}</p>
                    )}
                  </div>

                  {/* Active Attachments List */}
                  {attachments.length > 0 && (
                    <div className="space-y-2">
                      <h3 className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                        Attached to Next Prompt ({attachments.length})
                      </h3>
                      <div className="space-y-1.5">
                        {attachments.map((att) => (
                          <div
                            key={att.id}
                            className="px-3 py-2 rounded-lg border space-y-1.5"
                            style={{
                              backgroundColor: 'var(--bg-elevated)',
                              borderColor:
                                att.warnings && att.warnings.length > 0
                                  ? 'rgba(245, 158, 11, 0.35)'
                                  : 'var(--border-subtle)',
                            }}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex items-center gap-2 min-w-0">
                                {att.type === 'url' ? (
                                  <Globe className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent-primary)' }} />
                                ) : (
                                  <FileCode2 className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent-primary)' }} />
                                )}
                                <span
                                  className="text-xs truncate"
                                  style={{ color: 'var(--text-primary)' }}
                                >
                                  {att.name}
                                </span>
                              </div>
                              <button
                                type="button"
                                onClick={() => onRemoveAttachment(att.id)}
                                aria-label={`Remove ${att.name}`}
                                className="p-1 hover:text-rose-400"
                                style={{ color: 'var(--text-muted)' }}
                              >
                                <X className="w-3.5 h-3.5" />
                              </button>
                            </div>
                            {att.warnings && att.warnings.length > 0 && (
                              <div className="flex items-start gap-1.5 text-[11px] text-amber-300 leading-snug">
                                <AlertTriangle className="w-3 h-3 shrink-0 mt-0.5" />
                                <span>{att.warnings.join(' ')}</span>
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Workspace V2 Cards */}
                  <div
                    className="space-y-2.5 pt-2 border-t"
                    style={{ borderColor: 'var(--border-subtle)' }}
                  >
                    <h3 className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                      Workspace Integrations
                    </h3>
                    <div
                      className="p-4 rounded-xl border flex items-center justify-between gap-3"
                      style={{
                        backgroundColor: 'var(--bg-elevated)',
                        borderColor: 'var(--border-subtle)',
                      }}
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <FolderGit2 className="w-4 h-4 shrink-0" style={{ color: 'var(--text-muted)' }} />
                        <div className="min-w-0">
                          <div
                            className="text-sm font-medium truncate"
                            style={{ color: 'var(--text-primary)' }}
                          >
                            GitHub Repository Sync
                          </div>
                          <div
                            className="text-xs truncate"
                            style={{ color: 'var(--text-muted)' }}
                          >
                            Live codebase indexing & PR reviews
                          </div>
                        </div>
                      </div>
                      <span
                        className="text-[11px] font-medium whitespace-nowrap shrink-0"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        Connect in V2
                      </span>
                    </div>

                    <button
                      type="button"
                      onClick={() => onOpenDrawer?.('drive')}
                      className="w-full p-4 rounded-xl border flex items-center justify-between gap-3 text-left transition-colors hover:bg-white/[0.04] cursor-pointer"
                      style={{
                        backgroundColor: driveAccessToken ? 'var(--accent-soft)' : 'var(--bg-elevated)',
                        borderColor: driveAccessToken ? 'var(--accent-border)' : 'var(--border-subtle)',
                      }}
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <HardDrive
                          className="w-4 h-4 shrink-0"
                          style={{ color: driveAccessToken ? 'var(--accent-primary)' : 'var(--text-secondary)' }}
                        />
                        <div className="min-w-0">
                          <div
                            className="text-sm font-medium truncate"
                            style={{ color: 'var(--text-primary)' }}
                          >
                            Google Drive &amp; Docs
                          </div>
                          <div
                            className="text-xs truncate"
                            style={{ color: 'var(--text-muted)' }}
                          >
                            Browse, attach, edit &amp; save Drive files
                          </div>
                        </div>
                      </div>
                      <span
                        className="inline-flex items-center gap-1.5 text-[11px] font-semibold whitespace-nowrap shrink-0"
                        style={{ color: driveAccessToken ? '#34D399' : 'var(--accent-primary)' }}
                      >
                        {driveAccessToken && <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />}
                        {driveAccessToken ? 'Open Drive' : 'Connect'}
                      </span>
                    </button>
                  </div>
                </>
              )}

              {/* GOOGLE DRIVE DRAWER */}
              {openDrawer === 'drive' && (
                <Suspense
                  fallback={
                    <div className="py-12 flex items-center justify-center text-xs text-slate-400">
                      Loading Google Drive…
                    </div>
                  }
                >
                  <GoogleDrivePanel
                    user={user}
                    accessToken={driveAccessToken}
                    onConnectDrive={onConnectDrive || (async () => null)}
                    onTokenExpired={onDriveTokenExpired || (() => {})}
                    attachments={attachments}
                    onAddAttachment={onAddAttachment}
                    activeThread={activeThread}
                    activeMessages={activeMessages}
                  />
                </Suspense>
              )}
            </div>
          </motion.aside>
        </>
      )}
    </AnimatePresence>
  );
};
