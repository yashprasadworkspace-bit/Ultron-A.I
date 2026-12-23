import type { User } from 'firebase/auth';
import type { AttachmentItem, AttachmentKind } from '../types/ultron';
import { buildAuthApiHeaders } from './storage';
import { supabase, SUPABASE_UPLOAD_BUCKET } from './supabaseClient';

export const CLIENT_MAX_IMAGE_BYTES = 1024 * 1024 * 1024;
export const CLIENT_MAX_DOCUMENT_BINARY_BYTES = 1024 * 1024 * 1024;
export const CLIENT_MAX_TEXT_FILE_BYTES = 1024 * 1024 * 1024;

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);
const BLOCKED_EXTENSIONS = new Set([
  '.exe',
  '.dll',
  '.so',
  '.dylib',
  '.bin',
  '.wasm',
  '.msi',
  '.bat',
  '.cmd',
  '.com',
  '.scr',
  '.pif',
  '.vbs',
  '.ps1',
  '.zip',
  '.tar',
  '.gz',
  '.tgz',
  '.bz2',
  '.7z',
  '.rar',
  '.jar',
  '.apk',
  '.dmg',
  '.iso',
  '.svg',
  '.svgz',
]);

const CODE_OR_TEXT_EXTENSIONS = new Set([
  '.txt',
  '.md',
  '.markdown',
  '.csv',
  '.tsv',
  '.log',
  '.ini',
  '.cfg',
  '.conf',
  '.env',
  '.example',
  '.rst',
  '.tex',
  '.rtf',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.py',
  '.go',
  '.rs',
  '.java',
  '.kt',
  '.swift',
  '.c',
  '.cc',
  '.cpp',
  '.h',
  '.hpp',
  '.cs',
  '.rb',
  '.php',
  '.sh',
  '.bash',
  '.zsh',
  '.sql',
  '.graphql',
  '.gql',
  '.html',
  '.htm',
  '.css',
  '.scss',
  '.less',
  '.vue',
  '.svelte',
  '.yaml',
  '.yml',
  '.toml',
  '.json',
  '.xml',
  '.dockerfile',
  '.makefile',
]);

function getLowerExtension(name: string): string {
  const lower = (name || '').trim().toLowerCase();
  if (lower === 'dockerfile') return '.dockerfile';
  if (lower === 'makefile') return '.makefile';
  const dot = lower.lastIndexOf('.');
  if (dot <= 0 || dot === lower.length - 1) return '';
  return lower.slice(dot);
}

function inferMimeFromFilename(name: string): string | undefined {
  const ext = getLowerExtension(name);
  switch (ext) {
    case '.png':
      return 'image/png';
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.webp':
      return 'image/webp';
    case '.gif':
      return 'image/gif';
    case '.pdf':
      return 'application/pdf';
    case '.docx':
      return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    default:
      return undefined;
  }
}

export function isBinaryDocumentOrImageFile(
  file: Pick<File, 'name' | 'type'>,
  modeHint: 'file' | 'image' = 'file',
): { isImage: boolean; isPdf: boolean; isDocx: boolean; isBinary: boolean } {
  const ext = getLowerExtension(file.name);
  const mime = (file.type || '').toLowerCase();
  const isPdf = ext === '.pdf' || mime === 'application/pdf';
  const isDocx =
    ext === '.docx' ||
    mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  const isImage =
    !isPdf &&
    !isDocx &&
    (modeHint === 'image' || mime.startsWith('image/') || IMAGE_EXTENSIONS.has(ext));
  return {
    isImage,
    isPdf,
    isDocx,
    isBinary: isImage || isPdf || isDocx,
  };
}

function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

async function readFileAsDataUrl(file: File, fallbackMime: string): Promise<string> {
  if (typeof FileReader !== 'undefined') {
    const readerResult = await new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(String(reader.result || ''));
      reader.onerror = () => resolve('');
      reader.readAsDataURL(file);
    });
    if (readerResult) {
      return readerResult;
    }
  }
  const ab = await file.arrayBuffer();
  return `data:${fallbackMime};base64,${arrayBufferToBase64(ab)}`;
}

function splitDataUrl(dataUrl: string): { declaredMime?: string; base64: string } {
  const idx = dataUrl.indexOf(',');
  if (idx < 0) {
    return { base64: dataUrl };
  }
  const header = dataUrl.slice(0, idx);
  const match = /^data:([^;,\s]+)/i.exec(header);
  return {
    declaredMime: match?.[1]?.toLowerCase().trim(),
    base64: dataUrl.slice(idx + 1),
  };
}

export interface AttachmentExtractResponsePayload {
  ok?: boolean;
  attachmentId?: string;
  name?: string;
  kind?: AttachmentKind;
  mimeType?: string;
  byteSize?: number;
  width?: number;
  height?: number;
  sha256Prefix?: string;
  imageBytesDelivered?: boolean;
  extractedText?: string;
  extractedChars?: number;
  pageCount?: number;
  sectionCount?: number;
  warnings?: string[];
  error?: string;
  code?: string;
}

export async function processAndExtractAttachmentFile(
  file: File,
  options?: {
    user?: User | null;
    modeHint?: 'file' | 'image';
    endpointUrl?: string;
    fetchImpl?: typeof fetch;
    headersProvider?: () => Promise<Record<string, string>>;
  },
): Promise<AttachmentItem> {
  const modeHint = options?.modeHint ?? 'file';
  const fileName = (file.name || '').trim() || (modeHint === 'image' ? 'capture.jpg' : 'attachment.txt');
  const ext = getLowerExtension(fileName);
  const mime = (file.type || '').trim().toLowerCase();

  if (mime === 'image/svg+xml' || ext === '.svg' || ext === '.svgz') {
    throw new Error(
      `SVG image "${fileName}" is not permitted for image uploads. Use PNG, JPEG, WebP, or GIF.`,
    );
  }
  if (ext && BLOCKED_EXTENSIONS.has(ext)) {
    throw new Error(`File "${fileName}" (${ext}) is not a supported upload format.`);
  }

  const classification = isBinaryDocumentOrImageFile(
    { name: fileName, type: mime },
    modeHint,
  );

  if (classification.isImage) {
    if (file.size <= 0) {
      throw new Error(`Image "${fileName}" is empty.`);
    }
    if (file.size > CLIENT_MAX_IMAGE_BYTES) {
      throw new Error(`"${fileName}" exceeds the 1 GB image limit.`);
    }
  } else if (classification.isPdf || classification.isDocx) {
    if (file.size <= 0) {
      throw new Error(`Document "${fileName}" is empty.`);
    }
    if (file.size > CLIENT_MAX_DOCUMENT_BINARY_BYTES) {
      throw new Error(`"${fileName}" exceeds the 1 GB PDF/DOCX document limit.`);
    }
  } else {
    if (file.size > CLIENT_MAX_TEXT_FILE_BYTES) {
      throw new Error(`"${fileName}" exceeds the 1 GB file upload limit.`);
    }
  }

  const inferredMime = mime || inferMimeFromFilename(fileName) || 'application/octet-stream';
  let extractRequestBody: Record<string, unknown>;
  let previewUrl: string | undefined;

  if (classification.isImage) {
    const dataUrl = await readFileAsDataUrl(file, inferredMime);
    const { base64 } = splitDataUrl(dataUrl);
    if (!base64) {
      throw new Error(`Could not read image data for "${fileName}".`);
    }
    previewUrl = dataUrl;
    extractRequestBody = {
      name: fileName,
      content: dataUrl,
      type: 'file',
      mimeType: inferredMime,
      isImage: true,
    };
  } else if (classification.isPdf || classification.isDocx) {
    const dataUrl = await readFileAsDataUrl(file, inferredMime);
    const { base64, declaredMime } = splitDataUrl(dataUrl);
    if (!base64) {
      throw new Error(`Could not read document bytes for "${fileName}".`);
    }
    extractRequestBody = {
      name: fileName,
      data: base64,
      type: 'file',
      mimeType: mime || inferMimeFromFilename(fileName) || declaredMime || inferredMime,
      encoding: 'base64',
      isImage: false,
    };
  } else if (!ext || CODE_OR_TEXT_EXTENSIONS.has(ext) || mime.startsWith('text/') || mime === 'application/json' || mime === 'application/xml') {
    const text = await file.text();
    extractRequestBody = {
      name: fileName,
      content: text,
      type: 'file',
      mimeType: mime || 'text/plain; charset=utf-8',
      isImage: false,
    };
  } else {
    // Unknown non-image extension: read binary safely via base64 rather than file.text()
    const dataUrl = await readFileAsDataUrl(file, inferredMime);
    const { base64 } = splitDataUrl(dataUrl);
    extractRequestBody = {
      name: fileName,
      data: base64,
      type: 'file',
      mimeType: inferredMime,
      encoding: 'base64',
      isImage: false,
    };
  }

  const DIRECT_UPLOAD_THRESHOLD_BYTES = 1 * 1024 * 1024;
  if (file.size > DIRECT_UPLOAD_THRESHOLD_BYTES) {
    if (!supabase) {
      throw new Error('Supabase Storage is not configured (missing VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY in Vercel build).');
    }
    const safeName = fileName.replace(/[^a-zA-Z0-9._-]/g, '_');
    const storagePath = `uploads/${Date.now()}_${safeName}`;
    const { error: uploadError } = await supabase.storage
      .from(SUPABASE_UPLOAD_BUCKET)
      .upload(storagePath, file, {
        contentType: inferredMime || 'application/octet-stream',
        upsert: false,
      });

    if (uploadError) {
      throw new Error(`Could not upload "${fileName}" to Supabase Storage: ${uploadError.message}`);
    }

    const { data: urlData } = supabase.storage
      .from(SUPABASE_UPLOAD_BUCKET)
      .getPublicUrl(storagePath);
    const publicUrl = urlData.publicUrl;
    const sizeLabel =
      file.size >= 1024 * 1024
        ? `${(file.size / (1024 * 1024)).toFixed(1)} MB`
        : `${Math.max(1, Math.round(file.size / 1024))} KB`;
    const isImage = classification.isImage;
    const kind: AttachmentKind = isImage
      ? 'image'
      : classification.isPdf
        ? 'pdf'
        : classification.isDocx
          ? 'docx'
          : 'text';

    return {
      id: `${isImage ? 'img' : 'att'}_sb_${Date.now().toString(36)}`,
      name: fileName,
      type: 'url',
      mimeType: inferredMime,
      isImage,
      kind,
      byteSize: file.size,
      meta: `${sizeLabel} · Cloud`,
      ...(isImage ? { previewUrl: publicUrl } : {}),
      content: publicUrl,
    };
  }

  const serializedPayload = JSON.stringify(extractRequestBody);
  if (serializedPayload.length > 1024 * 1024 * 1024) {
    throw new Error(
      `"${fileName}" exceeds the 1 GB cloud upload limit once encoded. Please compress or use a smaller file.`,
    );
  }

  const fetchFn = options?.fetchImpl ?? fetch;
  const endpointUrl = options?.endpointUrl ?? '/api/attachments/extract';
  const authHeaders = options?.headersProvider
    ? await options.headersProvider()
    : await buildAuthApiHeaders(options?.user ?? null);

  const response = await fetchFn(endpointUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...authHeaders,
    },
    body: serializedPayload,
  });

  if (response.status === 413) {
    throw new Error(
      `"${fileName}" exceeds the cloud upload payload limit. Please compress or use a smaller file.`,
    );
  }
  if (response.status === 401) {
    throw new Error('Sign in with Google to upload images or documents.');
  }

  const payload = (await response.json().catch(() => ({}))) as AttachmentExtractResponsePayload;
  if (!response.ok || !payload.attachmentId) {
    throw new Error(
      typeof payload.error === 'string' && payload.error.trim()
        ? payload.error
        : `Could not process attachment "${fileName}" (${response.status}).`,
    );
  }

  const sizeKb = `${Math.max(1, Math.round((payload.byteSize ?? file.size) / 1024))} KB`;
  const kind = payload.kind ?? (classification.isImage ? 'image' : classification.isPdf ? 'pdf' : classification.isDocx ? 'docx' : 'text');
  const isImage = kind === 'image' || payload.imageBytesDelivered === true;

  const metaParts = [sizeKb];
  if (isImage && payload.width && payload.height) {
    metaParts.push(`${payload.width}Ã—${payload.height}`);
  } else if (typeof payload.pageCount === 'number' && payload.pageCount > 0) {
    metaParts.push(`${payload.pageCount}p`);
  }

  return {
    id: `${isImage ? 'img' : 'att'}_${payload.attachmentId.slice(0, 12)}_${Date.now().toString(36)}`,
    attachmentId: payload.attachmentId,
    name: payload.name || fileName,
    type: 'file',
    mimeType: payload.mimeType || inferredMime,
    isImage,
    kind,
    byteSize: payload.byteSize ?? file.size,
    width: payload.width,
    height: payload.height,
    pageCount: payload.pageCount,
    sectionCount: payload.sectionCount,
    warnings: Array.isArray(payload.warnings) && payload.warnings.length > 0 ? payload.warnings : undefined,
    meta: metaParts.join(' Â· '),
    ...(previewUrl ? { previewUrl } : {}),
    // Never generate fake "[Attached image: ...]" text placeholders; extracted docs hold a bounded preview for local metadata, while /api/chat resolves full stored payload by attachmentId.
    content: isImage
      ? ''
      : typeof payload.extractedText === 'string'
        ? payload.extractedText.slice(0, 16_000)
        : '',
  };
}

export interface SerializedChatAttachment {
  name: string;
  type: 'file' | 'url';
  attachmentId?: string;
  mimeType?: string;
  isImage?: boolean;
  content: string;
}

/**
 * Serializes UI AttachmentItems for `POST /api/chat` while preserving caller-scoped
 * `attachmentId`, MIME metadata, and real image bytes (never converting images into text placeholders).
 */
export function serializeAttachmentsForChatRequest(
  attachments: AttachmentItem[],
): SerializedChatAttachment[] {
  return attachments.map((att) => {
    const attachmentId =
      typeof att.attachmentId === 'string' && att.attachmentId.trim()
        ? att.attachmentId.trim()
        : undefined;

    const content = attachmentId
      ? ''
      : att.isImage && att.previewUrl
        ? att.previewUrl
        : att.content;

    return {
      name: att.name,
      type: att.type,
      ...(attachmentId ? { attachmentId } : {}),
      ...(att.mimeType ? { mimeType: att.mimeType } : {}),
      ...(typeof att.isImage === 'boolean' ? { isImage: att.isImage } : {}),
      content,
    };
  });
}


