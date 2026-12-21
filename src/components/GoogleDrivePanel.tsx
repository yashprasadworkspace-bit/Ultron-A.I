import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronRight,
  Edit3,
  ExternalLink,
  FileCode2,
  FilePlus2,
  FileSpreadsheet,
  FileText,
  Folder,
  FolderPlus,
  HardDrive,
  Loader2,
  Paperclip,
  Presentation,
  RefreshCw,
  Save,
  Search,
  Star,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import type { AttachmentItem, ChatMessage, ChatThread } from '../types/ultron';
import { buildThreadExportText } from '../lib/exportThread';
import {
  createDriveFolder,
  createDriveTextFile,
  deleteDriveFilePermanently,
  DriveAuthError,
  formatDriveFileSize,
  getDriveFileTypeLabel,
  GOOGLE_DOC_MIME,
  GOOGLE_SHEET_MIME,
  GOOGLE_SLIDE_MIME,
  isDriveFolder,
  isEditableDriveTextFile,
  isReadableDriveFile,
  listDriveFiles,
  readDriveFileContent,
  renameDriveFile,
  trashDriveFile,
  updateDriveFileContent,
  uploadLocalFileToDrive,
  type DriveCategoryFilter,
  type DriveFileItem,
} from '../lib/googleDrive';

interface GoogleDrivePanelProps {
  user: User | null;
  accessToken: string | null;
  onConnectDrive: () => Promise<string | null>;
  onTokenExpired: () => void;
  attachments: AttachmentItem[];
  onAddAttachment: (item: AttachmentItem) => void;
  activeThread?: ChatThread | null;
  activeMessages?: ChatMessage[];
}

interface PendingMutationConfirm {
  kind: 'rename' | 'update-content' | 'trash' | 'delete-permanent';
  title: string;
  description: string;
  confirmLabel: string;
  destructive?: boolean;
  file: DriveFileItem;
  newName?: string;
  newContent?: string;
}

const FILTER_TABS: Array<{ id: DriveCategoryFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'folders', label: 'Folders' },
  { id: 'workspace', label: 'Docs & Sheets' },
  { id: 'text', label: 'Text & Code' },
  { id: 'starred', label: 'Starred' },
];

export const GoogleSignInButton: React.FC<{
  onClick: () => void;
  loading?: boolean;
  label?: string;
}> = ({ onClick, loading = false, label = 'Sign in with Google' }) => (
  <button
    type="button"
    onClick={onClick}
    disabled={loading}
    className="w-full flex items-center justify-center gap-3 px-4 py-2.5 rounded-xl bg-white text-[#1f1f1f] hover:bg-[#f8f9fa] active:bg-[#eef0f2] border border-[#dadce0] font-medium text-sm shadow-sm transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-wait"
  >
    {loading ? (
      <Loader2 className="w-4 h-4 animate-spin text-[#4285F4]" />
    ) : (
      <svg
        version="1.1"
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 48 48"
        className="w-[18px] h-[18px] shrink-0 block"
        aria-hidden="true"
      >
        <path
          fill="#EA4335"
          d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
        />
        <path
          fill="#4285F4"
          d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
        />
        <path
          fill="#FBBC05"
          d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
        />
        <path
          fill="#34A853"
          d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
        />
        <path fill="none" d="M0 0h48v48H0z" />
      </svg>
    )}
    <span>{loading ? 'Connecting to Google…' : label}</span>
  </button>
);

function renderDriveFileIcon(file: DriveFileItem) {
  if (isDriveFolder(file)) {
    return <Folder className="w-4 h-4 shrink-0 text-amber-400" />;
  }
  if (file.mimeType === GOOGLE_DOC_MIME) {
    return <FileText className="w-4 h-4 shrink-0 text-sky-400" />;
  }
  if (file.mimeType === GOOGLE_SHEET_MIME) {
    return <FileSpreadsheet className="w-4 h-4 shrink-0 text-emerald-400" />;
  }
  if (file.mimeType === GOOGLE_SLIDE_MIME) {
    return <Presentation className="w-4 h-4 shrink-0 text-amber-300" />;
  }
  if (isReadableDriveFile(file)) {
    return <FileCode2 className="w-4 h-4 shrink-0" style={{ color: 'var(--accent-primary)' }} />;
  }
  return <HardDrive className="w-4 h-4 shrink-0" style={{ color: 'var(--text-muted)' }} />;
}

export const GoogleDrivePanel: React.FC<GoogleDrivePanelProps> = ({
  user,
  accessToken,
  onConnectDrive,
  onTokenExpired,
  attachments,
  onAddAttachment,
  activeThread,
  activeMessages = [],
}) => {
  const [connecting, setConnecting] = useState(false);
  const [files, setFiles] = useState<DriveFileItem[]>([]);
  const [nextPageToken, setNextPageToken] = useState<string | undefined>(undefined);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [searchInput, setSearchInput] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [filter, setFilter] = useState<DriveCategoryFilter>('all');
  const [breadcrumbs, setBreadcrumbs] = useState<Array<{ id: string; name: string }>>([
    { id: 'root', name: 'My Drive' },
  ]);

  const [busyFileId, setBusyFileId] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  // Create Note / Folder forms
  const [showCreateNote, setShowCreateNote] = useState(false);
  const [noteName, setNoteName] = useState('');
  const [noteContent, setNoteContent] = useState('');
  const [creatingNote, setCreatingNote] = useState(false);

  const [showCreateFolder, setShowCreateFolder] = useState(false);
  const [folderName, setFolderName] = useState('');
  const [creatingFolder, setCreatingFolder] = useState(false);

  const [uploadingFile, setUploadingFile] = useState(false);
  const uploadInputRef = useRef<HTMLInputElement | null>(null);

  // Edit / Rename state (always gated behind PendingMutationConfirm modal before mutating Drive)
  const [editingFile, setEditingFile] = useState<DriveFileItem | null>(null);
  const [editingContent, setEditingContent] = useState('');
  const [loadingEditBody, setLoadingEditBody] = useState(false);

  const [renamingFile, setRenamingFile] = useState<DriveFileItem | null>(null);
  const [renameDraft, setRenameDraft] = useState('');

  // Mandatory confirmation dialog for every update, rename, trash, or delete operation
  const [pendingConfirm, setPendingConfirm] = useState<PendingMutationConfirm | null>(null);
  const [executingConfirm, setExecutingConfirm] = useState(false);

  const currentFolder = breadcrumbs[breadcrumbs.length - 1] || { id: 'root', name: 'My Drive' };

  const handleApiError = useCallback(
    (err: unknown, fallback: string) => {
      if (err instanceof DriveAuthError) {
        onTokenExpired();
        setErrorMsg(err.message);
        return;
      }
      setErrorMsg(err instanceof Error ? err.message : fallback);
    },
    [onTokenExpired],
  );

  const fetchFiles = useCallback(
    async (opts?: { append?: boolean; pageToken?: string }) => {
      if (!accessToken) return;
      const append = Boolean(opts?.append);
      if (append) {
        setLoadingMore(true);
      } else {
        setLoadingFiles(true);
      }
      setErrorMsg('');
      try {
        const res = await listDriveFiles(accessToken, {
          query: appliedSearch,
          folderId: appliedSearch ? null : currentFolder.id,
          filter,
          pageToken: opts?.pageToken,
        });
        setFiles((prev) => (append ? [...prev, ...res.files] : res.files));
        setNextPageToken(res.nextPageToken);
      } catch (err) {
        handleApiError(err, 'Unable to load files from Google Drive.');
      } finally {
        setLoadingFiles(false);
        setLoadingMore(false);
      }
    },
    [accessToken, appliedSearch, currentFolder.id, filter, handleApiError],
  );

  useEffect(() => {
    if (!accessToken) {
      setFiles([]);
      setNextPageToken(undefined);
      return;
    }
    void fetchFiles();
  }, [accessToken, fetchFiles]);

  const handleConnect = async () => {
    setConnecting(true);
    setErrorMsg('');
    setStatusNotice('');
    try {
      await onConnectDrive();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Google sign-in could not be completed.';
      if (!msg.includes('popup-closed-by-user')) {
        setErrorMsg(msg);
      }
    } finally {
      setConnecting(false);
    }
  };

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setAppliedSearch(searchInput.trim());
  };

  const handleOpenFolder = (folder: DriveFileItem) => {
    setAppliedSearch('');
    setSearchInput('');
    setFilter('all');
    setBreadcrumbs((prev) => [...prev, { id: folder.id, name: folder.name }]);
  };

  const handleJumpBreadcrumb = (index: number) => {
    setAppliedSearch('');
    setSearchInput('');
    setBreadcrumbs((prev) => prev.slice(0, index + 1));
  };

  const handleAttachDriveFile = async (file: DriveFileItem) => {
    if (!accessToken) return;
    setBusyFileId(file.id);
    setErrorMsg('');
    setStatusNotice('');
    try {
      const { content, exportedAs, truncated } = await readDriveFileContent(accessToken, file);
      onAddAttachment({
        id: `gdrive_${file.id}`,
        name: file.name,
        type: 'file',
        content,
        meta: `Google Drive · ${exportedAs}${truncated ? ' (trimmed)' : ''}`,
      });
      setStatusNotice(`Attached "${file.name}" to your next prompt.`);
    } catch (err) {
      handleApiError(err, `Could not read "${file.name}".`);
    } finally {
      setBusyFileId(null);
    }
  };

  const handleOpenEditor = async (file: DriveFileItem) => {
    if (!accessToken) return;
    setEditingFile(file);
    setEditingContent('');
    setLoadingEditBody(true);
    setErrorMsg('');
    try {
      const { content } = await readDriveFileContent(accessToken, file);
      setEditingContent(content);
    } catch (err) {
      setEditingFile(null);
      handleApiError(err, `Could not open "${file.name}" for editing.`);
    } finally {
      setLoadingEditBody(false);
    }
  };

  const handleCreateNoteSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken || !noteName.trim()) return;
    setCreatingNote(true);
    setErrorMsg('');
    setStatusNotice('');
    try {
      const finalName = /\.[a-z0-9]{1,8}$/i.test(noteName.trim())
        ? noteName.trim()
        : `${noteName.trim()}.md`;
      const created = await createDriveTextFile(accessToken, {
        name: finalName,
        content: noteContent,
        mimeType: finalName.endsWith('.json')
          ? 'application/json; charset=utf-8'
          : 'text/plain; charset=utf-8',
        parentId: currentFolder.id,
      });
      setShowCreateNote(false);
      setNoteName('');
      setNoteContent('');
      setStatusNotice(`Created "${created.name}" in ${currentFolder.name}.`);
      void fetchFiles();
    } catch (err) {
      handleApiError(err, 'Could not create file in Google Drive.');
    } finally {
      setCreatingNote(false);
    }
  };

  const handleSaveCurrentChatToDrive = async () => {
    if (!accessToken || activeMessages.length === 0) return;
    setCreatingNote(true);
    setErrorMsg('');
    setStatusNotice('');
    try {
      const titleSlug = (activeThread?.title || 'ultron-chat')
        .replace(/[^a-zA-Z0-9\s-_]/g, '')
        .trim()
        .slice(0, 48);
      const stamp = new Date().toISOString().slice(0, 10);
      const filename = `${titleSlug || 'Ultron Chat'} (${stamp}).txt`;
      const transcript = buildThreadExportText(activeThread, activeMessages);
      const created = await createDriveTextFile(accessToken, {
        name: filename,
        content: transcript,
        mimeType: 'text/plain; charset=utf-8',
        parentId: currentFolder.id,
      });
      setStatusNotice(`Saved chat transcript "${created.name}" to ${currentFolder.name}.`);
      void fetchFiles();
    } catch (err) {
      handleApiError(err, 'Could not save conversation to Google Drive.');
    } finally {
      setCreatingNote(false);
    }
  };

  const handleCreateFolderSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken || !folderName.trim()) return;
    setCreatingFolder(true);
    setErrorMsg('');
    setStatusNotice('');
    try {
      const created = await createDriveFolder(accessToken, {
        name: folderName.trim(),
        parentId: currentFolder.id,
      });
      setShowCreateFolder(false);
      setFolderName('');
      setStatusNotice(`Created folder "${created.name}".`);
      void fetchFiles();
    } catch (err) {
      handleApiError(err, 'Could not create folder.');
    } finally {
      setCreatingFolder(false);
    }
  };

  const handleUploadLocalFiles = async (fileList: FileList | null) => {
    if (!accessToken || !fileList || fileList.length === 0) return;
    setUploadingFile(true);
    setErrorMsg('');
    setStatusNotice('');
    try {
      let uploaded = 0;
      for (const localFile of Array.from(fileList)) {
        await uploadLocalFileToDrive(accessToken, localFile, currentFolder.id);
        uploaded += 1;
      }
      setStatusNotice(
        `Uploaded ${uploaded} ${uploaded === 1 ? 'file' : 'files'} to ${currentFolder.name}.`,
      );
      void fetchFiles();
    } catch (err) {
      handleApiError(err, 'File upload to Google Drive failed.');
    } finally {
      setUploadingFile(false);
      if (uploadInputRef.current) uploadInputRef.current.value = '';
    }
  };

  const handleExecuteConfirmedMutation = async () => {
    if (!accessToken || !pendingConfirm) return;
    setExecutingConfirm(true);
    setErrorMsg('');
    setStatusNotice('');
    try {
      if (pendingConfirm.kind === 'rename' && pendingConfirm.newName) {
        const updated = await renameDriveFile(
          accessToken,
          pendingConfirm.file.id,
          pendingConfirm.newName,
        );
        setRenamingFile(null);
        setRenameDraft('');
        setStatusNotice(`Renamed to "${updated.name}".`);
      } else if (
        pendingConfirm.kind === 'update-content' &&
        typeof pendingConfirm.newContent === 'string'
      ) {
        await updateDriveFileContent(
          accessToken,
          pendingConfirm.file.id,
          pendingConfirm.newContent,
          pendingConfirm.file.mimeType || 'text/plain; charset=utf-8',
        );
        setEditingFile(null);
        setEditingContent('');
        setStatusNotice(`Updated contents of "${pendingConfirm.file.name}".`);
      } else if (pendingConfirm.kind === 'trash') {
        await trashDriveFile(accessToken, pendingConfirm.file.id);
        setStatusNotice(`Moved "${pendingConfirm.file.name}" to Google Drive Trash.`);
      } else if (pendingConfirm.kind === 'delete-permanent') {
        await deleteDriveFilePermanently(accessToken, pendingConfirm.file.id);
        setStatusNotice(`Permanently deleted "${pendingConfirm.file.name}".`);
      }
      setPendingConfirm(null);
      void fetchFiles();
    } catch (err) {
      setPendingConfirm(null);
      handleApiError(err, 'Google Drive action failed.');
    } finally {
      setExecutingConfirm(false);
    }
  };

  // Unauthenticated / token-unavailable state: render official Sign in with Google button
  if (!accessToken) {
    return (
      <div className="space-y-5">
        <div
          className="p-5 rounded-2xl border space-y-4"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <div className="flex items-center gap-3">
            <div
              className="w-10 h-10 rounded-xl border flex items-center justify-center shrink-0"
              style={{
                backgroundColor: 'var(--accent-soft)',
                borderColor: 'var(--accent-border)',
              }}
            >
              <HardDrive className="w-5 h-5" style={{ color: 'var(--accent-primary)' }} />
            </div>
            <div>
              <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                Connect Google Drive
              </h3>
              <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                {user
                  ? `Re-authorize ${user.email || 'your Google account'} for Drive access`
                  : 'Browse, attach, edit, and save files straight from your Drive'}
              </p>
            </div>
          </div>

          <ul className="space-y-1.5 text-xs" style={{ color: 'var(--text-secondary)' }}>
            <li className="flex items-center gap-2">
              <Paperclip className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent-primary)' }} />
              <span>Attach Google Docs, Sheets, Slides, Markdown, and code files to chat</span>
            </li>
            <li className="flex items-center gap-2">
              <Save className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent-primary)' }} />
              <span>Save Ultron conversations, notes, and uploads directly into your folders</span>
            </li>
            <li className="flex items-center gap-2">
              <Edit3 className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent-primary)' }} />
              <span>Rename, edit, or delete files with explicit confirmation every time</span>
            </li>
          </ul>

          <GoogleSignInButton
            onClick={() => void handleConnect()}
            loading={connecting}
            label={user ? 'Sign in with Google to Connect Drive' : 'Sign in with Google'}
          />

          {errorMsg && (
            <p className="text-xs text-rose-400 bg-rose-500/10 border border-rose-500/25 rounded-lg px-3 py-2">
              {errorMsg}
            </p>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Connected Account Strip + Quick Actions */}
      <div
        className="p-3.5 rounded-xl border space-y-3"
        style={{
          backgroundColor: 'var(--bg-elevated)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span className="w-2 h-2 rounded-full bg-emerald-400 shrink-0" />
            <span className="text-xs font-medium truncate" style={{ color: 'var(--text-primary)' }}>
              {user?.email || 'Google Drive connected'}
            </span>
          </div>
          <button
            type="button"
            onClick={() => void fetchFiles()}
            disabled={loadingFiles}
            title="Refresh Drive files"
            aria-label="Refresh Drive files"
            className="p-1.5 rounded-lg hover:bg-white/10 transition-colors cursor-pointer disabled:opacity-50"
            style={{ color: 'var(--text-muted)' }}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingFiles ? 'animate-spin' : ''}`} />
          </button>
        </div>

        {/* Action Toolbar */}
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => {
              setShowCreateNote((v) => !v);
              setShowCreateFolder(false);
            }}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-[11px] font-medium transition-colors hover:bg-white/10 cursor-pointer"
            style={{
              backgroundColor: showCreateNote ? 'var(--accent-soft)' : 'var(--bg-input)',
              borderColor: showCreateNote ? 'var(--accent-border)' : 'var(--border-subtle)',
              color: showCreateNote ? 'var(--accent-primary)' : 'var(--text-primary)',
            }}
          >
            <FilePlus2 className="w-3.5 h-3.5" />
            New Note
          </button>

          <button
            type="button"
            onClick={() => {
              setShowCreateFolder((v) => !v);
              setShowCreateNote(false);
            }}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-[11px] font-medium transition-colors hover:bg-white/10 cursor-pointer"
            style={{
              backgroundColor: showCreateFolder ? 'var(--accent-soft)' : 'var(--bg-input)',
              borderColor: showCreateFolder ? 'var(--accent-border)' : 'var(--border-subtle)',
              color: showCreateFolder ? 'var(--accent-primary)' : 'var(--text-primary)',
            }}
          >
            <FolderPlus className="w-3.5 h-3.5" />
            New Folder
          </button>

          <input
            ref={uploadInputRef}
            type="file"
            multiple
            className="hidden"
            onChange={(e) => void handleUploadLocalFiles(e.target.files)}
          />
          <button
            type="button"
            disabled={uploadingFile}
            onClick={() => uploadInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-[11px] font-medium transition-colors hover:bg-white/10 cursor-pointer disabled:opacity-50"
            style={{
              backgroundColor: 'var(--bg-input)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          >
            {uploadingFile ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Upload className="w-3.5 h-3.5" />
            )}
            Upload
          </button>

          {activeMessages.length > 0 && (
            <button
              type="button"
              disabled={creatingNote}
              onClick={() => void handleSaveCurrentChatToDrive()}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-[11px] font-medium transition-colors hover:opacity-90 cursor-pointer disabled:opacity-50"
              style={{
                backgroundColor: 'var(--accent-soft)',
                borderColor: 'var(--accent-border)',
                color: 'var(--accent-primary)',
              }}
            >
              <Save className="w-3.5 h-3.5" />
              Save Chat
            </button>
          )}
        </div>
      </div>

      {/* Create Note Form */}
      {showCreateNote && (
        <form
          onSubmit={handleCreateNoteSubmit}
          className="p-3.5 rounded-xl border space-y-2.5"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-strong)',
          }}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
              Create File in {currentFolder.name}
            </span>
            <button
              type="button"
              onClick={() => setShowCreateNote(false)}
              className="text-xs cursor-pointer"
              style={{ color: 'var(--text-muted)' }}
            >
              Cancel
            </button>
          </div>
          <input
            type="text"
            required
            value={noteName}
            onChange={(e) => setNoteName(e.target.value)}
            placeholder="File name (e.g. architecture-notes.md)"
            className="w-full px-3 py-2 rounded-lg border text-xs focus:outline-none"
            style={{
              backgroundColor: 'var(--bg-input)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          />
          <textarea
            rows={4}
            value={noteContent}
            onChange={(e) => setNoteContent(e.target.value)}
            placeholder="Write markdown, code, or notes…"
            className="w-full px-3 py-2 rounded-lg border text-xs focus:outline-none resize-y"
            style={{
              backgroundColor: 'var(--bg-input)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          />
          <button
            type="submit"
            disabled={creatingNote}
            className="w-full py-2 rounded-lg text-xs font-semibold transition-opacity hover:opacity-90 cursor-pointer disabled:opacity-60"
            style={{
              backgroundColor: 'var(--cta-bg)',
              color: 'var(--cta-text)',
            }}
          >
            {creatingNote ? 'Saving to Drive…' : 'Create File in Drive'}
          </button>
        </form>
      )}

      {/* Create Folder Form */}
      {showCreateFolder && (
        <form
          onSubmit={handleCreateFolderSubmit}
          className="p-3.5 rounded-xl border space-y-2.5"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-strong)',
          }}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
              New Folder in {currentFolder.name}
            </span>
            <button
              type="button"
              onClick={() => setShowCreateFolder(false)}
              className="text-xs cursor-pointer"
              style={{ color: 'var(--text-muted)' }}
            >
              Cancel
            </button>
          </div>
          <div className="flex gap-2">
            <input
              type="text"
              required
              value={folderName}
              onChange={(e) => setFolderName(e.target.value)}
              placeholder="Folder name"
              className="flex-1 min-w-0 px-3 py-2 rounded-lg border text-xs focus:outline-none"
              style={{
                backgroundColor: 'var(--bg-input)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            />
            <button
              type="submit"
              disabled={creatingFolder}
              className="px-3.5 py-2 rounded-lg text-xs font-semibold transition-opacity hover:opacity-90 cursor-pointer disabled:opacity-60"
              style={{
                backgroundColor: 'var(--cta-bg)',
                color: 'var(--cta-text)',
              }}
            >
              {creatingFolder ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : 'Create'}
            </button>
          </div>
        </form>
      )}

      {/* Search & Filter Controls */}
      <div className="space-y-2">
        <form onSubmit={handleSearchSubmit} className="flex gap-2">
          <div className="relative flex-1 min-w-0">
            <Search
              className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
              style={{ color: 'var(--text-muted)' }}
            />
            <input
              type="search"
              value={searchInput}
              onChange={(e) => {
                setSearchInput(e.target.value);
                if (!e.target.value.trim() && appliedSearch) {
                  setAppliedSearch('');
                }
              }}
              placeholder="Search Google Drive…"
              className="w-full pl-8 pr-3 py-2 rounded-lg border text-xs focus:outline-none"
              style={{
                backgroundColor: 'var(--bg-input)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            />
          </div>
          <button
            type="submit"
            className="px-3 py-2 rounded-lg border text-xs font-medium transition-colors hover:bg-white/10 cursor-pointer shrink-0"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          >
            Search
          </button>
        </form>

        <div className="flex flex-wrap items-center gap-1">
          {FILTER_TABS.map((tab) => {
            const active = filter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilter(tab.id)}
                className="px-2.5 py-1 rounded-lg border text-[11px] font-medium transition-colors cursor-pointer"
                style={{
                  backgroundColor: active ? 'var(--accent-soft)' : 'transparent',
                  borderColor: active ? 'var(--accent-border)' : 'var(--border-subtle)',
                  color: active ? 'var(--accent-primary)' : 'var(--text-muted)',
                }}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        {/* Folder Breadcrumbs */}
        {!appliedSearch && filter !== 'starred' && (
          <div className="flex items-center flex-wrap gap-1 text-[11px] pt-0.5">
            {breadcrumbs.map((crumb, idx) => (
              <React.Fragment key={crumb.id}>
                {idx > 0 && (
                  <ChevronRight className="w-3 h-3 shrink-0" style={{ color: 'var(--text-muted)' }} />
                )}
                <button
                  type="button"
                  onClick={() => handleJumpBreadcrumb(idx)}
                  className="hover:underline cursor-pointer truncate max-w-[140px]"
                  style={{
                    color:
                      idx === breadcrumbs.length - 1
                        ? 'var(--text-primary)'
                        : 'var(--text-muted)',
                    fontWeight: idx === breadcrumbs.length - 1 ? 600 : 400,
                  }}
                >
                  {crumb.name}
                </button>
              </React.Fragment>
            ))}
          </div>
        )}
      </div>

      {/* Inline Status / Error Feedback */}
      {statusNotice && (
        <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 text-emerald-300 text-xs">
          <span className="truncate">{statusNotice}</span>
          <button
            type="button"
            onClick={() => setStatusNotice('')}
            aria-label="Dismiss status"
            className="p-0.5 hover:opacity-80 cursor-pointer shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {errorMsg && (
        <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg border border-rose-500/30 bg-rose-500/10 text-rose-300 text-xs">
          <span>{errorMsg}</span>
          <button
            type="button"
            onClick={() => setErrorMsg('')}
            aria-label="Dismiss error"
            className="p-0.5 hover:opacity-80 cursor-pointer shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Inline Rename Panel (triggers confirmation dialog before calling PATCH) */}
      {renamingFile && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const trimmed = renameDraft.trim();
            if (!trimmed || trimmed === renamingFile.name) return;
            setPendingConfirm({
              kind: 'rename',
              title: 'Rename file in Google Drive?',
              description: `Rename "${renamingFile.name}" to "${trimmed}" in your Google Drive?`,
              confirmLabel: 'Confirm Rename',
              file: renamingFile,
              newName: trimmed,
            });
          }}
          className="p-3.5 rounded-xl border space-y-2.5"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--accent-border)',
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
              Rename “{renamingFile.name}”
            </span>
            <button
              type="button"
              onClick={() => {
                setRenamingFile(null);
                setRenameDraft('');
              }}
              className="text-xs cursor-pointer"
              style={{ color: 'var(--text-muted)' }}
            >
              Cancel
            </button>
          </div>
          <div className="flex gap-2">
            <input
              type="text"
              required
              value={renameDraft}
              onChange={(e) => setRenameDraft(e.target.value)}
              className="flex-1 min-w-0 px-3 py-1.5 rounded-lg border text-xs focus:outline-none"
              style={{
                backgroundColor: 'var(--bg-input)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            />
            <button
              type="submit"
              className="px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer"
              style={{
                backgroundColor: 'var(--cta-bg)',
                color: 'var(--cta-text)',
              }}
            >
              Review
            </button>
          </div>
        </form>
      )}

      {/* Inline Text File Editor (triggers confirmation dialog before overwriting) */}
      {editingFile && (
        <div
          className="p-3.5 rounded-xl border space-y-2.5"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--accent-border)',
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
              Editing “{editingFile.name}”
            </span>
            <button
              type="button"
              onClick={() => {
                setEditingFile(null);
                setEditingContent('');
              }}
              className="text-xs cursor-pointer"
              style={{ color: 'var(--text-muted)' }}
            >
              Close
            </button>
          </div>
          {loadingEditBody ? (
            <div className="py-6 flex items-center justify-center gap-2 text-xs" style={{ color: 'var(--text-muted)' }}>
              <Loader2 className="w-4 h-4 animate-spin" />
              Loading file content…
            </div>
          ) : (
            <>
              <textarea
                rows={7}
                value={editingContent}
                onChange={(e) => setEditingContent(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border text-xs font-mono focus:outline-none resize-y"
                style={{
                  backgroundColor: 'var(--bg-input)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              />
              <button
                type="button"
                onClick={() =>
                  setPendingConfirm({
                    kind: 'update-content',
                    title: `Update "${editingFile.name}"?`,
                    description: `Overwrite the contents of "${editingFile.name}" in your Google Drive with your edited text (${editingContent.length.toLocaleString()} characters)?`,
                    confirmLabel: 'Confirm Overwrite',
                    file: editingFile,
                    newContent: editingContent,
                  })
                }
                className="w-full py-2 rounded-lg text-xs font-semibold transition-opacity hover:opacity-90 cursor-pointer"
                style={{
                  backgroundColor: 'var(--cta-bg)',
                  color: 'var(--cta-text)',
                }}
              >
                Save Changes to Google Drive
              </button>
            </>
          )}
        </div>
      )}

      {/* Drive File List */}
      <div className="space-y-1.5">
        {loadingFiles && files.length === 0 ? (
          <div className="py-10 flex flex-col items-center justify-center gap-2 text-xs" style={{ color: 'var(--text-muted)' }}>
            <Loader2 className="w-5 h-5 animate-spin" style={{ color: 'var(--accent-primary)' }} />
            <span>Loading Google Drive files…</span>
          </div>
        ) : files.length === 0 ? (
          <div
            className="py-8 px-4 rounded-xl border text-center space-y-1"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <p className="text-xs font-medium" style={{ color: 'var(--text-primary)' }}>
              {appliedSearch ? `No Drive files matching “${appliedSearch}”` : 'This folder is empty'}
            </p>
            <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              Create a note, upload a file, or try another filter above.
            </p>
          </div>
        ) : (
          files.map((file) => {
            const folder = isDriveFolder(file);
            const readable = isReadableDriveFile(file);
            const editable = isEditableDriveTextFile(file);
            const isAttached = attachments.some((a) => a.id === `gdrive_${file.id}`);
            const isBusy = busyFileId === file.id;
            const sizeLabel = formatDriveFileSize(file.size);
            const dateLabel = file.modifiedTime
              ? new Date(file.modifiedTime).toLocaleDateString()
              : '';

            return (
              <div
                key={file.id}
                className="p-3 rounded-xl border transition-colors hover:bg-white/[0.03] space-y-2"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: isAttached ? 'var(--accent-border)' : 'var(--border-subtle)',
                }}
              >
                <div className="flex items-start justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      if (folder) {
                        handleOpenFolder(file);
                      } else if (readable) {
                        void handleAttachDriveFile(file);
                      }
                    }}
                    className="flex items-start gap-2.5 min-w-0 text-left flex-1 cursor-pointer"
                  >
                    <span className="mt-0.5">{renderDriveFileIcon(file)}</span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span
                          className="text-xs font-medium truncate"
                          style={{ color: 'var(--text-primary)' }}
                        >
                          {file.name}
                        </span>
                        {file.starred && (
                          <Star className="w-3 h-3 text-amber-400 fill-amber-400 shrink-0" />
                        )}
                      </div>
                      <div className="text-[10.5px] font-mono truncate" style={{ color: 'var(--text-muted)' }}>
                        {getDriveFileTypeLabel(file.mimeType)}
                        {sizeLabel ? ` · ${sizeLabel}` : ''}
                        {dateLabel ? ` · ${dateLabel}` : ''}
                      </div>
                    </div>
                  </button>

                  {/* Primary Action */}
                  <div className="flex items-center gap-1 shrink-0">
                    {folder ? (
                      <button
                        type="button"
                        onClick={() => handleOpenFolder(file)}
                        className="px-2 py-1 rounded-md border text-[11px] font-medium hover:bg-white/10 cursor-pointer"
                        style={{
                          borderColor: 'var(--border-subtle)',
                          color: 'var(--text-secondary)',
                        }}
                      >
                        Open
                      </button>
                    ) : readable ? (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleAttachDriveFile(file)}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-md border text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-50"
                        style={{
                          backgroundColor: isAttached ? 'var(--accent-soft)' : 'var(--bg-input)',
                          borderColor: isAttached ? 'var(--accent-border)' : 'var(--border-subtle)',
                          color: isAttached ? 'var(--accent-primary)' : 'var(--text-primary)',
                        }}
                      >
                        {isBusy ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : isAttached ? (
                          <Check className="w-3 h-3" />
                        ) : (
                          <Paperclip className="w-3 h-3" />
                        )}
                        {isAttached ? 'Attached' : 'Attach'}
                      </button>
                    ) : null}
                  </div>
                </div>

                {/* Secondary File Actions */}
                <div
                  className="flex items-center justify-between gap-2 pt-1.5 border-t text-[11px]"
                  style={{ borderColor: 'var(--border-subtle)' }}
                >
                  <div className="flex items-center gap-2">
                    {editable && (
                      <button
                        type="button"
                        onClick={() => void handleOpenEditor(file)}
                        className="inline-flex items-center gap-1 hover:underline cursor-pointer"
                        style={{ color: 'var(--text-secondary)' }}
                      >
                        <Edit3 className="w-3 h-3" />
                        Edit
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setRenamingFile(file);
                        setRenameDraft(file.name);
                      }}
                      className="inline-flex items-center gap-1 hover:underline cursor-pointer"
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      Rename
                    </button>
                    {file.webViewLink && (
                      <a
                        href={file.webViewLink}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 hover:underline"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        <ExternalLink className="w-3 h-3" />
                        Drive
                      </a>
                    )}
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        setPendingConfirm({
                          kind: 'trash',
                          title: `Move "${file.name}" to Trash?`,
                          description: `Move "${file.name}" to your Google Drive Trash? You can still restore it from Google Drive Trash later.`,
                          confirmLabel: 'Move to Trash',
                          destructive: true,
                          file,
                        })
                      }
                      className="inline-flex items-center gap-1 text-amber-300/90 hover:text-amber-200 cursor-pointer"
                    >
                      Trash
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setPendingConfirm({
                          kind: 'delete-permanent',
                          title: `Permanently delete "${file.name}"?`,
                          description: `Are you sure you want to permanently delete "${file.name}" from Google Drive? This action cannot be undone.`,
                          confirmLabel: 'Delete Permanently',
                          destructive: true,
                          file,
                        })
                      }
                      aria-label={`Delete ${file.name}`}
                      className="inline-flex items-center gap-1 text-rose-400 hover:text-rose-300 cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" />
                      Delete
                    </button>
                  </div>
                </div>
              </div>
            );
          })
        )}

        {nextPageToken && (
          <button
            type="button"
            disabled={loadingMore}
            onClick={() => void fetchFiles({ append: true, pageToken: nextPageToken })}
            className="w-full py-2 rounded-xl border text-xs font-medium transition-colors hover:bg-white/[0.04] cursor-pointer disabled:opacity-50"
            style={{
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-secondary)',
            }}
          >
            {loadingMore ? 'Loading more…' : 'Load more files'}
          </button>
        )}
      </div>

      {/* Explicit Confirmation Modal for Every Mutating / Destructive Drive Operation */}
      {pendingConfirm && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="drive-confirm-title"
          className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-black/70 backdrop-blur-[2px]"
          onClick={() => {
            if (!executingConfirm) setPendingConfirm(null);
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm rounded-2xl border p-5 shadow-2xl space-y-4"
            style={{
              backgroundColor: 'var(--bg-surface-solid)',
              borderColor: 'var(--border-strong)',
            }}
          >
            <div className="flex items-start gap-3">
              <div
                className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                  pendingConfirm.destructive
                    ? 'bg-rose-500/15 text-rose-400 border border-rose-500/30'
                    : 'border'
                }`}
                style={
                  pendingConfirm.destructive
                    ? undefined
                    : {
                        backgroundColor: 'var(--accent-soft)',
                        borderColor: 'var(--accent-border)',
                        color: 'var(--accent-primary)',
                      }
                }
              >
                <AlertTriangle className="w-4 h-4" />
              </div>
              <div className="space-y-1 min-w-0">
                <h4
                  id="drive-confirm-title"
                  className="text-sm font-semibold"
                  style={{ color: 'var(--text-primary)' }}
                >
                  {pendingConfirm.title}
                </h4>
                <p className="text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                  {pendingConfirm.description}
                </p>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={executingConfirm}
                onClick={() => setPendingConfirm(null)}
                className="px-3.5 py-2 rounded-lg border text-xs font-medium transition-colors hover:bg-white/10 cursor-pointer disabled:opacity-50"
                style={{
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-secondary)',
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={executingConfirm}
                onClick={() => void handleExecuteConfirmedMutation()}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold transition-opacity hover:opacity-90 cursor-pointer disabled:opacity-50 ${
                  pendingConfirm.destructive ? 'bg-rose-600 text-white' : ''
                }`}
                style={
                  pendingConfirm.destructive
                    ? undefined
                    : {
                        backgroundColor: 'var(--cta-bg)',
                        color: 'var(--cta-text)',
                      }
                }
              >
                {executingConfirm && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                {pendingConfirm.confirmLabel}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
