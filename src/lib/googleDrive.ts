export interface DriveFileItem {
  id: string;
  name: string;
  mimeType: string;
  size?: string;
  modifiedTime?: string;
  starred?: boolean;
  webViewLink?: string;
  iconLink?: string;
  parents?: string[];
  owners?: Array<{ displayName?: string; emailAddress?: string }>;
}

export interface DriveListResult {
  files: DriveFileItem[];
  nextPageToken?: string;
}

export type DriveCategoryFilter = 'all' | 'folders' | 'workspace' | 'text' | 'starred';

export const DRIVE_FOLDER_MIME = 'application/vnd.google-apps.folder';
export const GOOGLE_DOC_MIME = 'application/vnd.google-apps.document';
export const GOOGLE_SHEET_MIME = 'application/vnd.google-apps.spreadsheet';
export const GOOGLE_SLIDE_MIME = 'application/vnd.google-apps.presentation';

const DRIVE_API_BASE = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD_BASE = 'https://www.googleapis.com/upload/drive/v3';
const MAX_ATTACHMENT_CHARS = 16_000;

export class DriveAuthError extends Error {
  status: number;
  constructor(message: string, status = 401) {
    super(message);
    this.name = 'DriveAuthError';
    this.status = status;
  }
}

function escapeDriveQueryLiteral(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

async function parseDriveError(res: Response, fallback: string): Promise<Error> {
  let detail = fallback;
  let reason = '';
  try {
    const json = (await res.json()) as {
      error?: { message?: string; errors?: Array<{ reason?: string }> };
    };
    if (json?.error?.message) {
      detail = json.error.message;
    }
    if (json?.error?.errors?.[0]?.reason) {
      reason = String(json.error.errors[0].reason);
    }
  } catch {
    // Ignore parse failures
  }

  if (res.status === 401) {
    return new DriveAuthError(
      'Your Google Drive session expired. Please reconnect Google Drive.',
      res.status,
    );
  }

  if (res.status === 403) {
    const isFileLevelScopeLimit =
      reason === 'appNotAuthorizedToFile' ||
      reason === 'insufficientFilePermissions' ||
      reason === 'cannotModify' ||
      /not authorized to access this file|insufficient permissions for this file|does not have write access/i.test(
        detail,
      );
    if (isFileLevelScopeLimit) {
      return new Error(
        'Under least-privilege Google Drive permissions, Ultron can only edit, rename, or delete files created or uploaded through Ultron. Existing Drive files remain readable and attachable.',
      );
    }
    if (
      reason === 'insufficientPermissions' ||
      /insufficient|scope|auth|credential/i.test(detail)
    ) {
      return new DriveAuthError(
        'Your Google Drive session expired or needs permission. Please reconnect Google Drive.',
        res.status,
      );
    }
  }

  return new Error(detail);
}

export function isDriveFolder(file: Pick<DriveFileItem, 'mimeType'>): boolean {
  return file.mimeType === DRIVE_FOLDER_MIME;
}

export function isReadableDriveFile(file: Pick<DriveFileItem, 'mimeType' | 'name'>): boolean {
  const mime = (file.mimeType || '').toLowerCase();
  if (mime === DRIVE_FOLDER_MIME) return false;
  if (mime === GOOGLE_DOC_MIME || mime === GOOGLE_SHEET_MIME || mime === GOOGLE_SLIDE_MIME) {
    return true;
  }
  if (
    mime.startsWith('text/') ||
    mime === 'application/json' ||
    mime === 'application/javascript' ||
    mime === 'application/x-javascript' ||
    mime === 'application/xml' ||
    mime === 'application/x-yaml' ||
    mime === 'application/yaml' ||
    mime === 'application/sql' ||
    mime === 'application/csv'
  ) {
    return true;
  }
  return /\.(?:txt|md|markdown|json|csv|tsv|js|jsx|ts|tsx|py|html|htm|css|scss|sql|xml|yaml|yml|toml|ini|log|sh|env|go|rs|java|kt|c|cpp|h|rb|php)$/i.test(
    file.name || '',
  );
}

export function isEditableDriveTextFile(file: Pick<DriveFileItem, 'mimeType' | 'name'>): boolean {
  const mime = (file.mimeType || '').toLowerCase();
  if (
    mime === DRIVE_FOLDER_MIME ||
    mime === GOOGLE_DOC_MIME ||
    mime === GOOGLE_SHEET_MIME ||
    mime === GOOGLE_SLIDE_MIME
  ) {
    return false;
  }
  return isReadableDriveFile(file);
}

export function getDriveFileTypeLabel(mimeType: string): string {
  switch (mimeType) {
    case DRIVE_FOLDER_MIME:
      return 'Folder';
    case GOOGLE_DOC_MIME:
      return 'Google Doc';
    case GOOGLE_SHEET_MIME:
      return 'Google Sheet';
    case GOOGLE_SLIDE_MIME:
      return 'Google Slides';
    case 'application/pdf':
      return 'PDF';
    case 'application/json':
      return 'JSON';
    case 'text/markdown':
      return 'Markdown';
    case 'text/plain':
      return 'Text';
    case 'text/csv':
      return 'CSV';
    default:
      if (mimeType.startsWith('image/')) return 'Image';
      if (mimeType.startsWith('video/')) return 'Video';
      if (mimeType.startsWith('audio/')) return 'Audio';
      if (mimeType.startsWith('text/')) return 'Text';
      return 'File';
  }
}

export function formatDriveFileSize(sizeStr?: string): string {
  const bytes = Number(sizeStr);
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export async function listDriveFiles(
  accessToken: string,
  options: {
    query?: string;
    folderId?: string | null;
    filter?: DriveCategoryFilter;
    pageToken?: string;
    pageSize?: number;
  } = {},
): Promise<DriveListResult> {
  const clauses: string[] = ['trashed = false'];
  const trimmedQuery = (options.query || '').trim();
  const filter = options.filter || 'all';

  if (trimmedQuery) {
    const escaped = escapeDriveQueryLiteral(trimmedQuery);
    clauses.push(`(name contains '${escaped}' or fullText contains '${escaped}')`);
  } else if (options.folderId && filter !== 'starred') {
    clauses.push(`'${escapeDriveQueryLiteral(options.folderId)}' in parents`);
  }

  if (filter === 'folders') {
    clauses.push(`mimeType = '${DRIVE_FOLDER_MIME}'`);
  } else if (filter === 'workspace') {
    clauses.push(
      `(mimeType = '${GOOGLE_DOC_MIME}' or mimeType = '${GOOGLE_SHEET_MIME}' or mimeType = '${GOOGLE_SLIDE_MIME}')`,
    );
  } else if (filter === 'text') {
    clauses.push(
      `(mimeType contains 'text/' or mimeType = 'application/json' or mimeType = 'application/javascript' or mimeType = 'application/xml')`,
    );
  } else if (filter === 'starred') {
    clauses.push('starred = true');
  }

  const params = new URLSearchParams({
    q: clauses.join(' and '),
    pageSize: String(options.pageSize ?? 25),
    orderBy: 'folder,modifiedTime desc',
    fields:
      'nextPageToken,files(id,name,mimeType,size,modifiedTime,starred,webViewLink,iconLink,parents,owners(displayName,emailAddress))',
    supportsAllDrives: 'true',
    includeItemsFromAllDrives: 'true',
  });
  if (options.pageToken) {
    params.set('pageToken', options.pageToken);
  }

  const res = await fetch(`${DRIVE_API_BASE}/files?${params.toString()}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) {
    throw await parseDriveError(res, 'Could not load files from Google Drive.');
  }
  const data = (await res.json()) as { files?: DriveFileItem[]; nextPageToken?: string };
  return {
    files: Array.isArray(data.files) ? data.files : [],
    nextPageToken: data.nextPageToken,
  };
}

export async function readDriveFileContent(
  accessToken: string,
  file: Pick<DriveFileItem, 'id' | 'name' | 'mimeType' | 'size'>,
): Promise<{ content: string; exportedAs: string; truncated: boolean }> {
  const mime = (file.mimeType || '').toLowerCase();
  let url: string;
  let exportedAs = getDriveFileTypeLabel(file.mimeType);

  if (mime === GOOGLE_DOC_MIME) {
    url = `${DRIVE_API_BASE}/files/${encodeURIComponent(file.id)}/export?mimeType=${encodeURIComponent('text/plain')}`;
    exportedAs = 'Google Doc (text)';
  } else if (mime === GOOGLE_SHEET_MIME) {
    url = `${DRIVE_API_BASE}/files/${encodeURIComponent(file.id)}/export?mimeType=${encodeURIComponent('text/csv')}`;
    exportedAs = 'Google Sheet (CSV)';
  } else if (mime === GOOGLE_SLIDE_MIME) {
    url = `${DRIVE_API_BASE}/files/${encodeURIComponent(file.id)}/export?mimeType=${encodeURIComponent('text/plain')}`;
    exportedAs = 'Google Slides (text)';
  } else if (isReadableDriveFile(file)) {
    const byteSize = Number(file.size || 0);
    if (Number.isFinite(byteSize) && byteSize > 1_500_000) {
      throw new Error(`"${file.name}" is larger than 1.5 MB and cannot be attached directly as text.`);
    }
    url = `${DRIVE_API_BASE}/files/${encodeURIComponent(file.id)}?alt=media&supportsAllDrives=true`;
  } else {
    throw new Error(
      `Direct text preview is not supported for ${getDriveFileTypeLabel(file.mimeType)} files yet. Choose a Google Doc, Sheet, Slides, Markdown, CSV, JSON, code, or text file.`,
    );
  }

  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) {
    throw await parseDriveError(res, `Failed to read "${file.name}" from Google Drive.`);
  }
  const rawText = await res.text();
  const truncated = rawText.length > MAX_ATTACHMENT_CHARS;
  return {
    content: truncated ? rawText.slice(0, MAX_ATTACHMENT_CHARS) : rawText,
    exportedAs,
    truncated,
  };
}

export async function createDriveFolder(
  accessToken: string,
  options: { name: string; parentId?: string | null },
): Promise<DriveFileItem> {
  const metadata: Record<string, unknown> = {
    name: options.name.trim(),
    mimeType: DRIVE_FOLDER_MIME,
  };
  if (options.parentId && options.parentId !== 'root') {
    metadata.parents = [options.parentId];
  }

  const res = await fetch(
    `${DRIVE_API_BASE}/files?fields=id,name,mimeType,modifiedTime,webViewLink,parents`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(metadata),
    },
  );
  if (!res.ok) {
    throw await parseDriveError(res, 'Could not create folder in Google Drive.');
  }
  return (await res.json()) as DriveFileItem;
}

export async function createDriveTextFile(
  accessToken: string,
  options: {
    name: string;
    content: string;
    mimeType?: string;
    parentId?: string | null;
  },
): Promise<DriveFileItem> {
  const mimeType = options.mimeType || 'text/plain; charset=utf-8';
  const metadata: Record<string, unknown> = {
    name: options.name.trim(),
    mimeType: mimeType.split(';')[0],
  };
  if (options.parentId && options.parentId !== 'root') {
    metadata.parents = [options.parentId];
  }

  const boundary = `ultron_drive_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const body = [
    `--${boundary}`,
    'Content-Type: application/json; charset=UTF-8',
    '',
    JSON.stringify(metadata),
    `--${boundary}`,
    `Content-Type: ${mimeType}`,
    '',
    options.content,
    `--${boundary}--`,
  ].join('\r\n');

  const res = await fetch(
    `${DRIVE_UPLOAD_BASE}/files?uploadType=multipart&fields=id,name,mimeType,size,modifiedTime,webViewLink,parents`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': `multipart/related; boundary=${boundary}`,
      },
      body,
    },
  );
  if (!res.ok) {
    throw await parseDriveError(res, 'Could not save file to Google Drive.');
  }
  return (await res.json()) as DriveFileItem;
}

export async function uploadLocalFileToDrive(
  accessToken: string,
  file: File,
  parentId?: string | null,
): Promise<DriveFileItem> {
  const metadata: Record<string, unknown> = {
    name: file.name,
    mimeType: file.type || 'application/octet-stream',
  };
  if (parentId && parentId !== 'root') {
    metadata.parents = [parentId];
  }

  const form = new FormData();
  form.append(
    'metadata',
    new Blob([JSON.stringify(metadata)], { type: 'application/json' }),
  );
  form.append('file', file);

  const res = await fetch(
    `${DRIVE_UPLOAD_BASE}/files?uploadType=multipart&fields=id,name,mimeType,size,modifiedTime,webViewLink,parents`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
      body: form,
    },
  );
  if (!res.ok) {
    throw await parseDriveError(res, `Could not upload "${file.name}" to Google Drive.`);
  }
  return (await res.json()) as DriveFileItem;
}

export async function renameDriveFile(
  accessToken: string,
  fileId: string,
  newName: string,
): Promise<DriveFileItem> {
  const res = await fetch(
    `${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?fields=id,name,mimeType,size,modifiedTime,webViewLink&supportsAllDrives=true`,
    {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name: newName.trim() }),
    },
  );
  if (!res.ok) {
    throw await parseDriveError(res, 'Could not rename file in Google Drive.');
  }
  return (await res.json()) as DriveFileItem;
}

export async function updateDriveFileContent(
  accessToken: string,
  fileId: string,
  content: string,
  mimeType = 'text/plain; charset=utf-8',
): Promise<DriveFileItem> {
  const res = await fetch(
    `${DRIVE_UPLOAD_BASE}/files/${encodeURIComponent(fileId)}?uploadType=media&fields=id,name,mimeType,size,modifiedTime,webViewLink&supportsAllDrives=true`,
    {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': mimeType,
      },
      body: content,
    },
  );
  if (!res.ok) {
    throw await parseDriveError(res, 'Could not update file content in Google Drive.');
  }
  return (await res.json()) as DriveFileItem;
}

export async function trashDriveFile(accessToken: string, fileId: string): Promise<void> {
  const res = await fetch(
    `${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?supportsAllDrives=true`,
    {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ trashed: true }),
    },
  );
  if (!res.ok) {
    throw await parseDriveError(res, 'Could not move file to Google Drive Trash.');
  }
}

export async function deleteDriveFilePermanently(
  accessToken: string,
  fileId: string,
): Promise<void> {
  const res = await fetch(
    `${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?supportsAllDrives=true`,
    {
      method: 'DELETE',
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    },
  );
  if (!res.ok) {
    throw await parseDriveError(res, 'Could not permanently delete file from Google Drive.');
  }
}
