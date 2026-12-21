import crypto from 'node:crypto';
import zlib from 'node:zlib';

// ============================================================================
// LIMITS & SECURITY CONSTANTS
// ============================================================================

export const MAX_ATTACHMENTS_PER_REQUEST = 8;
export const MAX_IMAGES_PER_REQUEST = 4;
export const MAX_IMAGE_BYTES = 4 * 1024 * 1024; // 4 MB decoded binary per image
export const MAX_TOTAL_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MB total decoded images per request
export const MAX_IMAGE_DIMENSION_PX = 8192;
export const MAX_IMAGE_PIXELS = 36_000_000; // 36 MP decompression-bomb cap

export const MAX_DOCUMENT_BINARY_BYTES = 5 * 1024 * 1024; // 5 MB for PDF / DOCX binary
export const MAX_TEXT_FILE_BYTES = 1 * 1024 * 1024; // 1 MB for plain text / code
export const MAX_PDF_PAGES = 60;
export const MAX_PDF_SINGLE_STREAM_BYTES = 2 * 1024 * 1024;
export const MAX_PDF_TOTAL_DECOMPRESSED_BYTES = 10 * 1024 * 1024;

export const MAX_DOCX_ENTRIES = 200;
export const MAX_DOCX_XML_DECOMPRESSED_BYTES = 2 * 1024 * 1024;
export const MAX_DOCX_COMPRESSION_RATIO = 100;

export const ATTACHMENT_STORE_TTL_MS = 10 * 60 * 1000; // 10 minutes
export const ATTACHMENT_STORE_MAX_ENTRIES = 40;
export const ATTACHMENT_STORE_MAX_TOTAL_BYTES = 32 * 1024 * 1024;

export type SupportedImageMimeType =
  | 'image/png'
  | 'image/jpeg'
  | 'image/webp'
  | 'image/gif';

export type SupportedDocumentFormat = 'pdf' | 'docx' | 'text' | 'code' | 'url';

export type AttachmentErrorCode =
  | 'invalid_attachment'
  | 'unsupported_format'
  | 'mime_mismatch'
  | 'corrupted_file'
  | 'file_too_large'
  | 'dimensions_exceeded'
  | 'encrypted_document'
  | 'unprocessable_document'
  | 'too_many_attachments'
  | 'security_rejected';

export class AttachmentIngestionError extends Error {
  readonly code: AttachmentErrorCode;
  readonly httpStatus: number;
  readonly attachmentName?: string;

  constructor(params: {
    code: AttachmentErrorCode;
    message: string;
    httpStatus?: number;
    attachmentName?: string;
  }) {
    super(params.message);
    this.name = 'AttachmentIngestionError';
    this.code = params.code;
    this.httpStatus =
      params.httpStatus ??
      (params.code === 'file_too_large'
        ? 413
        : params.code === 'encrypted_document' ||
            params.code === 'unprocessable_document' ||
            params.code === 'dimensions_exceeded'
          ? 422
          : 400);
    this.attachmentName = params.attachmentName;
  }
}

export interface ValidatedImageData {
  mimeType: SupportedImageMimeType;
  base64Data: string;
  byteSize: number;
  width: number;
  height: number;
  sha256Prefix: string;
}

export interface RawAttachmentInput {
  name?: unknown;
  content?: unknown;
  data?: unknown;
  type?: unknown;
  mimeType?: unknown;
  encoding?: unknown;
  isImage?: unknown;
  attachmentId?: unknown;
}

const INTERNAL_NORMALIZED_ATTACHMENT = Symbol('ultron.normalizedAttachment');

export interface NormalizedAttachment {
  name: string;
  type: 'file' | 'url';
  content: string;
  isImage?: boolean;
  mimeType?: string;
  format?: SupportedDocumentFormat | 'image';
  validatedImage?: ValidatedImageData;
  pageCount?: number;
  sectionCount?: number;
  originalBytes?: number;
  extractionWarnings?: string[];
  isPlaceholderOnly?: boolean;
  [INTERNAL_NORMALIZED_ATTACHMENT]?: true;
}

function summarizeNormalizedAttachment(
  normalized: NormalizedAttachment,
): AttachmentIngestionSummaryItem {
  return {
    name: normalized.name,
    kind: normalized.validatedImage
      ? 'image'
      : normalized.isPlaceholderOnly
        ? 'image_placeholder'
        : normalized.format === 'pdf' ||
            normalized.format === 'docx' ||
            normalized.format === 'code' ||
            normalized.format === 'url'
          ? normalized.format
          : 'text',
    mimeType: normalized.mimeType,
    byteSize: normalized.originalBytes ?? normalized.validatedImage?.byteSize,
    width: normalized.validatedImage?.width,
    height: normalized.validatedImage?.height,
    pageCount: normalized.pageCount,
    sectionCount: normalized.sectionCount,
    extractedChars: normalized.validatedImage ? undefined : normalized.content.length,
    imageBytesDelivered: normalized.validatedImage
      ? true
      : normalized.isPlaceholderOnly
        ? false
        : undefined,
    warnings: normalized.extractionWarnings?.length ? normalized.extractionWarnings : undefined,
  };
}

function brandNormalized(att: NormalizedAttachment): NormalizedAttachment {
  att[INTERNAL_NORMALIZED_ATTACHMENT] = true;
  return att;
}

export interface AttachmentIngestionSummaryItem {
  name: string;
  kind: 'image' | 'pdf' | 'docx' | 'text' | 'code' | 'url' | 'image_placeholder';
  mimeType?: string;
  byteSize?: number;
  width?: number;
  height?: number;
  pageCount?: number;
  sectionCount?: number;
  extractedChars?: number;
  imageBytesDelivered?: boolean;
  warnings?: string[];
}

export interface IngestedAttachmentsResult {
  attachments: NormalizedAttachment[];
  validatedImages: Array<{ name: string; image: ValidatedImageData }>;
  placeholderImageNames: string[];
  extractedDocumentCount: number;
  urlCount: number;
  warnings: string[];
  items: AttachmentIngestionSummaryItem[];
}

export interface ExtractedDocumentResult {
  format: 'pdf' | 'docx' | 'text' | 'code';
  mimeType: string;
  text: string;
  byteSize: number;
  pageCount?: number;
  sectionCount?: number;
  warnings: string[];
}

// ============================================================================
// EXTENSION & FILENAME SANITIZATION
// ============================================================================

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

const CODE_EXTENSIONS = new Set([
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

const TEXT_EXTENSIONS = new Set([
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
]);

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);

const IMAGE_PLACEHOLDER_RE = /^\[Attached image:\s*.+\]$/i;

/**
 * Sanitizes an untrusted client filename against path traversal, null bytes,
 * control characters, and excessive length.
 */
export function sanitizeAttachmentFilename(raw: unknown, fallback = 'attachment'): string {
  if (typeof raw !== 'string') return fallback;
  // Strip null bytes & ASCII control characters first
  let cleaned = raw.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  // Remove any directory path segments (POSIX and Windows)
  cleaned = cleaned.replace(/^.*[\\/]/, '');
  // Neutralize any residual traversal sequences or angle/quote delimiters
  cleaned = cleaned.replace(/\.\.+/g, '.').replace(/[<>:"|?*]/g, '_').trim();
  cleaned = cleaned.replace(/^\.+/, '');
  if (!cleaned) return fallback;
  if (cleaned.length > 120) {
    const dotIdx = cleaned.lastIndexOf('.');
    if (dotIdx > 0 && cleaned.length - dotIdx <= 12) {
      const ext = cleaned.slice(dotIdx);
      cleaned = `${cleaned.slice(0, 120 - ext.length)}${ext}`;
    } else {
      cleaned = cleaned.slice(0, 120);
    }
  }
  return cleaned;
}

function getLowerExtension(name: string): string {
  const lower = name.toLowerCase();
  if (lower === 'dockerfile') return '.dockerfile';
  if (lower === 'makefile') return '.makefile';
  const dot = lower.lastIndexOf('.');
  if (dot <= 0 || dot === lower.length - 1) return '';
  return lower.slice(dot);
}

// ============================================================================
// BASE64 & DATA-URL DECODING
// ============================================================================

const DATA_URL_RE = /^data:([^;,\s]*)(?:;[^,]*)?;base64,([\s\S]+)$/i;
const STRICT_BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

export function parseDataUrlOrBase64(
  raw: string,
  maxDecodedBytes: number,
  attachmentName?: string,
): { buffer: Buffer; declaredMime?: string; normalizedBase64: string } {
  const trimmed = raw.trim();
  let declaredMime: string | undefined;
  let b64Body = trimmed;

  const dataUrlMatch = DATA_URL_RE.exec(trimmed);
  if (dataUrlMatch) {
    const rawMime = dataUrlMatch[1]?.toLowerCase().trim();
    declaredMime = rawMime || undefined;
    b64Body = dataUrlMatch[2];
  } else if (trimmed.toLowerCase().startsWith('data:')) {
    throw new AttachmentIngestionError({
      code: 'invalid_attachment',
      message: `Attachment "${attachmentName || 'file'}" uses an unsupported non-base64 data URL.`,
      attachmentName,
    });
  }

  const compact = b64Body.replace(/\s+/g, '');
  if (!compact || compact.length % 4 === 1 || !STRICT_BASE64_RE.test(compact)) {
    throw new AttachmentIngestionError({
      code: 'corrupted_file',
      message: `Attachment "${attachmentName || 'file'}" contains invalid base64 data.`,
      attachmentName,
    });
  }

  // Estimate decoded byte size BEFORE allocating full Buffer
  const padding = compact.endsWith('==') ? 2 : compact.endsWith('=') ? 1 : 0;
  const estimatedBytes = Math.floor((compact.length * 3) / 4) - padding;
  if (estimatedBytes <= 0) {
    throw new AttachmentIngestionError({
      code: 'corrupted_file',
      message: `Attachment "${attachmentName || 'file'}" is empty.`,
      attachmentName,
    });
  }
  if (estimatedBytes > maxDecodedBytes) {
    throw new AttachmentIngestionError({
      code: 'file_too_large',
      message: `Attachment "${attachmentName || 'file'}" exceeds the maximum allowed size (${Math.round(maxDecodedBytes / (1024 * 1024))} MB).`,
      httpStatus: 413,
      attachmentName,
    });
  }

  const buffer = Buffer.from(compact, 'base64');
  if (buffer.length === 0) {
    throw new AttachmentIngestionError({
      code: 'corrupted_file',
      message: `Attachment "${attachmentName || 'file'}" decoded to 0 bytes.`,
      attachmentName,
    });
  }
  if (buffer.length > maxDecodedBytes) {
    throw new AttachmentIngestionError({
      code: 'file_too_large',
      message: `Attachment "${attachmentName || 'file'}" exceeds the maximum allowed size (${Math.round(maxDecodedBytes / (1024 * 1024))} MB).`,
      httpStatus: 413,
      attachmentName,
    });
  }

  return {
    buffer,
    declaredMime,
    normalizedBase64: buffer.toString('base64'),
  };
}

// ============================================================================
// SHARED IEEE 802.3 CRC32 (ZERO EXTERNAL DEPENDENCIES)
// ============================================================================

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function computeCrc32(buf: Buffer): number {
  const nativeCrc32 = (zlib as unknown as { crc32?: (data: Buffer) => number }).crc32;
  if (typeof nativeCrc32 === 'function') {
    return nativeCrc32(buf) >>> 0;
  }
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = (crc >>> 8) ^ CRC32_TABLE[(crc ^ buf[i]) & 0xff];
  }
  return (crc ^ 0xffffffff) >>> 0;
}

// ============================================================================
// IMAGE SIGNATURE, DIMENSION & STRUCTURAL INTEGRITY VALIDATION
// (NEVER TRUST CLIENT MIME — ZERO EXTERNAL DEPENDENCIES)
// ============================================================================

const MAX_PNG_CHUNKS = 2048;
const MAX_PNG_INFLATE_BYTES = 48 * 1024 * 1024; // 48 MB decompressed scanline ceiling
const MAX_WEBP_CHUNKS = 512;
const MAX_GIF_BLOCKS = 4096;

function looksLikeMarkupOrScript(buf: Buffer): boolean {
  const sample = buf
    .subarray(0, Math.min(buf.length, 512))
    .toString('utf8')
    .trimStart()
    .toLowerCase();
  return (
    sample.startsWith('<svg') ||
    sample.startsWith('<?xml') ||
    sample.startsWith('<!doctype') ||
    sample.startsWith('<html') ||
    sample.startsWith('<script')
  );
}

function detectImageSignature(buf: Buffer): SupportedImageMimeType | null {
  if (buf.length < 12) return null;

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'image/png';
  }

  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }

  // GIF: GIF87a or GIF89a
  if (
    buf[0] === 0x47 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x38 &&
    (buf[4] === 0x37 || buf[4] === 0x39) &&
    buf[5] === 0x61
  ) {
    return 'image/gif';
  }

  // WebP: RIFF....WEBP
  if (
    buf[0] === 0x52 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x46 &&
    buf[8] === 0x57 &&
    buf[9] === 0x45 &&
    buf[10] === 0x42 &&
    buf[11] === 0x50
  ) {
    return 'image/webp';
  }

  return null;
}

interface ParsedImageValidation {
  width: number;
  height: number;
  /** Optional post-dimension-cap deep verification (e.g. PNG IDAT zlib decompression) */
  verifyPayloadAfterDimensionCheck?: () => string | null;
}

function isValidPngBitDepth(colorType: number, bitDepth: number): boolean {
  switch (colorType) {
    case 0: // Grayscale
      return bitDepth === 1 || bitDepth === 2 || bitDepth === 4 || bitDepth === 8 || bitDepth === 16;
    case 2: // Truecolor (RGB)
    case 4: // Grayscale + Alpha
    case 6: // Truecolor + Alpha (RGBA)
      return bitDepth === 8 || bitDepth === 16;
    case 3: // Indexed-color
      return bitDepth === 1 || bitDepth === 2 || bitDepth === 4 || bitDepth === 8;
    default:
      return false;
  }
}

function pngChannelCount(colorType: number): number {
  switch (colorType) {
    case 0:
    case 3:
      return 1;
    case 2:
      return 3;
    case 4:
      return 2;
    case 6:
      return 4;
    default:
      return 0;
  }
}

function validatePngStructure(buf: Buffer): { ok: true; data: ParsedImageValidation } | { ok: false; reason: string } {
  // Minimum PNG: 8-byte signature + 25-byte IHDR + 12-byte IEND = 45 bytes
  if (buf.length < 45) {
    return { ok: false, reason: 'PNG file is truncated (too short to contain valid chunks).' };
  }

  let offset = 8;
  let chunkCount = 0;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlaceMethod = 0;
  let sawIhdr = false;
  let sawPlte = false;
  let sawIend = false;
  const idatBuffers: Buffer[] = [];
  let totalIdatBytes = 0;

  while (offset < buf.length) {
    chunkCount += 1;
    if (chunkCount > MAX_PNG_CHUNKS) {
      return { ok: false, reason: 'PNG exceeds maximum safe chunk count.' };
    }
    if (offset + 12 > buf.length) {
      return { ok: false, reason: 'PNG has a truncated chunk header.' };
    }

    const chunkLen = buf.readUInt32BE(offset);
    if (chunkLen > 0x7fffffff || offset + 12 + chunkLen > buf.length) {
      return { ok: false, reason: 'PNG chunk length extends beyond end of file.' };
    }

    const typeBytes = buf.subarray(offset + 4, offset + 8);
    for (let i = 0; i < 4; i++) {
      const c = typeBytes[i];
      const isAsciiLetter = (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a);
      if (!isAsciiLetter) {
        return { ok: false, reason: 'PNG contains a chunk with an invalid non-ASCII type.' };
      }
    }
    const chunkType = typeBytes.toString('ascii');

    // Verify chunk CRC32 over type + data
    const expectedCrc = buf.readUInt32BE(offset + 8 + chunkLen);
    const actualCrc = computeCrc32(buf.subarray(offset + 4, offset + 8 + chunkLen));
    if (actualCrc !== expectedCrc) {
      return { ok: false, reason: `PNG chunk "${chunkType}" failed CRC32 integrity verification.` };
    }

    const dataStart = offset + 8;
    const dataEnd = dataStart + chunkLen;

    if (chunkCount === 1) {
      if (chunkType !== 'IHDR' || chunkLen !== 13) {
        return { ok: false, reason: 'PNG must begin with a valid 13-byte IHDR chunk.' };
      }
      width = buf.readUInt32BE(dataStart);
      height = buf.readUInt32BE(dataStart + 4);
      bitDepth = buf[dataStart + 8];
      colorType = buf[dataStart + 9];
      const compressionMethod = buf[dataStart + 10];
      const filterMethod = buf[dataStart + 11];
      interlaceMethod = buf[dataStart + 12];

      if (width <= 0 || height <= 0) {
        return { ok: false, reason: 'PNG IHDR has invalid zero dimensions.' };
      }
      if (!isValidPngBitDepth(colorType, bitDepth)) {
        return { ok: false, reason: 'PNG IHDR specifies an invalid colorType/bitDepth combination.' };
      }
      if (compressionMethod !== 0 || filterMethod !== 0 || (interlaceMethod !== 0 && interlaceMethod !== 1)) {
        return { ok: false, reason: 'PNG IHDR specifies an unsupported compression, filter, or interlace method.' };
      }
      sawIhdr = true;
    } else if (chunkType === 'IHDR') {
      return { ok: false, reason: 'PNG contains duplicate IHDR chunks.' };
    } else if (chunkType === 'PLTE') {
      if (chunkLen === 0 || chunkLen % 3 !== 0 || chunkLen > 768) {
        return { ok: false, reason: 'PNG PLTE palette chunk has an invalid length.' };
      }
      sawPlte = true;
    } else if (chunkType === 'IDAT') {
      if (chunkLen > 0) {
        idatBuffers.push(buf.subarray(dataStart, dataEnd));
        totalIdatBytes += chunkLen;
      }
    } else if (chunkType === 'IEND') {
      if (chunkLen !== 0) {
        return { ok: false, reason: 'PNG IEND chunk must have 0-byte payload.' };
      }
      sawIend = true;
      offset = dataEnd + 4;
      break;
    }

    offset = dataEnd + 4;
  }

  if (!sawIhdr) {
    return { ok: false, reason: 'PNG is missing its IHDR header chunk.' };
  }
  if (colorType === 3 && !sawPlte) {
    return { ok: false, reason: 'Indexed-color PNG is missing its required PLTE palette chunk.' };
  }
  if (totalIdatBytes === 0) {
    return { ok: false, reason: 'PNG is missing image data (IDAT chunks).' };
  }
  if (!sawIend) {
    return { ok: false, reason: 'PNG is truncated or missing its closing IEND chunk.' };
  }
  if (offset < buf.length) {
    return { ok: false, reason: 'PNG contains unexpected trailing data after IEND.' };
  }

  return {
    ok: true,
    data: {
      width,
      height,
      verifyPayloadAfterDimensionCheck: () => {
        const channels = pngChannelCount(colorType);
        const bytesPerRow = Math.ceil((width * channels * bitDepth) / 8);
        const expectedNonInterlacedBytes = height * (1 + bytesPerRow);
        if (interlaceMethod === 0 && expectedNonInterlacedBytes > MAX_PNG_INFLATE_BYTES) {
          // Safe guard for very large high-bit-depth images within pixel cap
          return null;
        }
        const combinedIdat =
          idatBuffers.length === 1 ? idatBuffers[0] : Buffer.concat(idatBuffers, totalIdatBytes);
        let inflated: Buffer;
        try {
          inflated = zlib.inflateSync(combinedIdat, {
            maxOutputLength:
              interlaceMethod === 0
                ? Math.min(MAX_PNG_INFLATE_BYTES, expectedNonInterlacedBytes + 1024)
                : MAX_PNG_INFLATE_BYTES,
          });
        } catch {
          return 'PNG IDAT zlib stream is corrupted or failed decompression.';
        }

        if (interlaceMethod === 0) {
          if (inflated.length !== expectedNonInterlacedBytes) {
            return 'PNG decompressed IDAT scanline size does not match IHDR dimensions.';
          }
          const stride = 1 + bytesPerRow;
          for (let row = 0; row < height; row++) {
            const filterType = inflated[row * stride];
            if (filterType > 4) {
              return `PNG scanline ${row} uses an invalid filter type (${filterType}).`;
            }
          }
        } else if (inflated.length === 0) {
          return 'Interlaced PNG IDAT stream decompressed to empty data.';
        }
        return null;
      },
    },
  };
}

function validateJpegStructure(buf: Buffer): { ok: true; data: ParsedImageValidation } | { ok: false; reason: string } {
  if (buf.length < 20 || buf[0] !== 0xff || buf[1] !== 0xd8) {
    return { ok: false, reason: 'JPEG is truncated or missing SOI marker.' };
  }

  const sofMarkers = new Set([
    0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf,
  ]);

  let offset = 2;
  let steps = 0;
  let width = 0;
  let height = 0;
  let sawSof = false;
  let sawSos = false;
  let sawEoi = false;

  while (offset < buf.length && steps < 1024) {
    steps += 1;
    if (buf[offset] !== 0xff) {
      return { ok: false, reason: 'JPEG contains unexpected non-marker framing bytes.' };
    }
    while (offset < buf.length && buf[offset] === 0xff) {
      offset += 1;
    }
    if (offset >= buf.length) {
      return { ok: false, reason: 'JPEG ends with an incomplete marker.' };
    }

    const marker = buf[offset];
    offset += 1;

    // End of Image
    if (marker === 0xd9) {
      sawEoi = true;
      break;
    }
    // Standalone markers without length (TEM, RST0..RST7)
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      continue;
    }
    // Nested SOI is invalid in standard single-image JPEG
    if (marker === 0xd8) {
      return { ok: false, reason: 'JPEG contains an unexpected nested SOI marker.' };
    }

    if (offset + 2 > buf.length) {
      return { ok: false, reason: 'JPEG marker segment is truncated before length.' };
    }
    const segmentLength = buf.readUInt16BE(offset);
    if (segmentLength < 2 || offset + segmentLength > buf.length) {
      return { ok: false, reason: 'JPEG marker segment extends beyond end of file.' };
    }

    if (sofMarkers.has(marker)) {
      if (segmentLength < 8) {
        return { ok: false, reason: 'JPEG SOF frame header is too short.' };
      }
      const precision = buf[offset + 2];
      const frameHeight = buf.readUInt16BE(offset + 3);
      const frameWidth = buf.readUInt16BE(offset + 5);
      const numComponents = buf[offset + 7];
      if (
        (precision !== 8 && precision !== 12) ||
        frameWidth <= 0 ||
        frameHeight <= 0 ||
        (numComponents !== 1 && numComponents !== 3 && numComponents !== 4) ||
        segmentLength !== 8 + 3 * numComponents
      ) {
        return { ok: false, reason: 'JPEG SOF frame header parameters are malformed.' };
      }
      width = frameWidth;
      height = frameHeight;
      sawSof = true;
      offset += segmentLength;
      continue;
    }

    if (marker === 0xda) {
      // Start of Scan (SOS)
      if (!sawSof) {
        return { ok: false, reason: 'JPEG Start of Scan (SOS) appeared before frame header (SOF).' };
      }
      const numScanComponents = segmentLength >= 3 ? buf[offset + 2] : 0;
      if (numScanComponents < 1 || numScanComponents > 4 || segmentLength !== 6 + 2 * numScanComponents) {
        return { ok: false, reason: 'JPEG Start of Scan (SOS) header is malformed.' };
      }
      offset += segmentLength;
      sawSos = true;

      // Scan entropy-coded data respecting byte stuffing (FF 00) and restart markers (FF D0..FF D7)
      let scanBytes = 0;
      let foundNextMarker = false;
      while (offset < buf.length) {
        if (buf[offset] !== 0xff) {
          scanBytes += 1;
          offset += 1;
          continue;
        }
        // Skip fill 0xFF bytes
        let nextPos = offset + 1;
        while (nextPos < buf.length && buf[nextPos] === 0xff) {
          nextPos += 1;
        }
        if (nextPos >= buf.length) {
          return { ok: false, reason: 'JPEG entropy scan data is truncated before EOI.' };
        }
        const nextCode = buf[nextPos];
        if (nextCode === 0x00 || (nextCode >= 0xd0 && nextCode <= 0xd7)) {
          // Stuffed literal 0xFF or restart marker
          scanBytes += 2;
          offset = nextPos + 1;
          continue;
        }
        // Real marker encountered (e.g., EOI FF D9, or next progressive scan/DHT/SOS)
        offset = nextPos - 1;
        foundNextMarker = true;
        break;
      }

      if (scanBytes === 0 || !foundNextMarker) {
        return { ok: false, reason: 'JPEG scan payload is empty or missing terminating marker.' };
      }
      continue;
    }

    offset += segmentLength;
  }

  if (!sawSof || width <= 0 || height <= 0) {
    return { ok: false, reason: 'JPEG is missing a valid Start of Frame (SOF) header.' };
  }
  if (!sawSos) {
    return { ok: false, reason: 'JPEG is missing Start of Scan (SOS) image payload.' };
  }
  if (!sawEoi) {
    return { ok: false, reason: 'JPEG is truncated or missing its closing EOI (FF D9) marker.' };
  }

  return { ok: true, data: { width, height } };
}

function validateWebpStructure(buf: Buffer): { ok: true; data: ParsedImageValidation } | { ok: false; reason: string } {
  if (buf.length < 24) {
    return { ok: false, reason: 'WebP file is truncated.' };
  }

  const riffSize = buf.readUInt32LE(4);
  if (riffSize < 12) {
    return { ok: false, reason: 'WebP RIFF container declares an invalid size.' };
  }
  const riffEnd = 8 + riffSize;
  if (riffEnd > buf.length) {
    return { ok: false, reason: 'WebP file is truncated relative to its declared RIFF size.' };
  }
  if (buf.length - riffEnd > 16) {
    return { ok: false, reason: 'WebP contains unexpected trailing data after RIFF container.' };
  }

  let offset = 12;
  let chunkCount = 0;
  let width = 0;
  let height = 0;
  let hasVp8xHeader = false;
  let hasImageBitstream = false;

  while (offset < riffEnd) {
    chunkCount += 1;
    if (chunkCount > MAX_WEBP_CHUNKS) {
      return { ok: false, reason: 'WebP exceeds maximum safe RIFF chunk count.' };
    }
    if (offset + 8 > riffEnd) {
      return { ok: false, reason: 'WebP has a truncated sub-chunk header.' };
    }

    // Verify printable ASCII FourCC
    for (let i = 0; i < 4; i++) {
      const c = buf[offset + i];
      if (c < 0x20 || c > 0x7e) {
        return { ok: false, reason: 'WebP contains a sub-chunk with an invalid FourCC.' };
      }
    }
    const tag = buf.toString('ascii', offset, offset + 4);
    const chunkSize = buf.readUInt32LE(offset + 4);
    const dataStart = offset + 8;
    const dataEnd = dataStart + chunkSize;
    if (dataEnd > riffEnd) {
      return { ok: false, reason: `WebP sub-chunk "${tag}" extends past end of RIFF container.` };
    }

    if (tag === 'VP8X') {
      if (chunkCount !== 1 || chunkSize !== 10) {
        return { ok: false, reason: 'WebP VP8X chunk must be the first chunk with exact 10-byte payload.' };
      }
      const flags = buf[dataStart];
      // Reserved bits (bits 6,7 and bit 0) must be 0 per RFC 9649
      if ((flags & 0xc1) !== 0) {
        return { ok: false, reason: 'WebP VP8X header sets invalid reserved flag bits.' };
      }
      width = 1 + (buf[dataStart + 4] | (buf[dataStart + 5] << 8) | (buf[dataStart + 6] << 16));
      height = 1 + (buf[dataStart + 7] | (buf[dataStart + 8] << 8) | (buf[dataStart + 9] << 16));
      hasVp8xHeader = true;
    } else if (tag === 'VP8 ') {
      if (chunkSize < 10) {
        return { ok: false, reason: 'WebP VP8 lossy chunk is truncated.' };
      }
      // Bit 0 of frame tag must be 0 for keyframe; start code 9D 01 2A at +3..+5
      if ((buf[dataStart] & 0x01) !== 0 || buf[dataStart + 3] !== 0x9d || buf[dataStart + 4] !== 0x01 || buf[dataStart + 5] !== 0x2a) {
        return { ok: false, reason: 'WebP VP8 chunk is missing a valid keyframe start code.' };
      }
      if (!hasVp8xHeader) {
        width = buf.readUInt16LE(dataStart + 6) & 0x3fff;
        height = buf.readUInt16LE(dataStart + 8) & 0x3fff;
      }
      hasImageBitstream = true;
    } else if (tag === 'VP8L') {
      if (chunkSize < 5 || buf[dataStart] !== 0x2f) {
        return { ok: false, reason: 'WebP VP8L lossless chunk is malformed or missing 0x2F signature.' };
      }
      const b0 = buf[dataStart + 1];
      const b1 = buf[dataStart + 2];
      const b2 = buf[dataStart + 3];
      const b3 = buf[dataStart + 4];
      const version = (b3 >> 5) & 0x07;
      if (version !== 0) {
        return { ok: false, reason: 'WebP VP8L header specifies an unsupported version.' };
      }
      if (!hasVp8xHeader) {
        width = 1 + (b0 | ((b1 & 0x3f) << 8));
        height = 1 + (((b1 & 0xc0) >> 6) | (b2 << 2) | ((b3 & 0x0f) << 10));
      }
      hasImageBitstream = true;
    } else if (tag === 'ANMF') {
      if (chunkSize < 16) {
        return { ok: false, reason: 'WebP ANMF animation frame chunk is truncated.' };
      }
      hasImageBitstream = true;
    }

    // RIFF chunks are padded to even byte boundaries
    const paddedSize = chunkSize + (chunkSize & 1);
    offset = dataStart + paddedSize;
    if (offset > riffEnd) {
      // Allow unpadded final odd chunk if dataEnd === riffEnd
      if (dataEnd === riffEnd) break;
      return { ok: false, reason: `WebP sub-chunk "${tag}" padding exceeds RIFF bounds.` };
    }
  }

  if (width <= 0 || height <= 0) {
    return { ok: false, reason: 'WebP does not declare valid positive dimensions.' };
  }
  if (!hasImageBitstream) {
    return { ok: false, reason: 'WebP container does not contain an image bitstream (VP8/VP8L/ANMF).' };
  }

  return { ok: true, data: { width, height } };
}

function skipGifSubBlocks(buf: Buffer, startOffset: number): number | null {
  let offset = startOffset;
  let blocks = 0;
  while (offset < buf.length && blocks < 65_536) {
    blocks += 1;
    const blockLen = buf[offset];
    offset += 1;
    if (blockLen === 0) {
      return offset;
    }
    if (offset + blockLen > buf.length) {
      return null;
    }
    offset += blockLen;
  }
  return null;
}

function validateGifStructure(buf: Buffer): { ok: true; data: ParsedImageValidation } | { ok: false; reason: string } {
  // Minimum GIF: 6-byte header + 7-byte Logical Screen Descriptor + image block + 0x3B trailer
  if (buf.length < 14) {
    return { ok: false, reason: 'GIF file is truncated.' };
  }

  const width = buf.readUInt16LE(6);
  const height = buf.readUInt16LE(8);
  if (width <= 0 || height <= 0) {
    return { ok: false, reason: 'GIF Logical Screen Descriptor has invalid zero dimensions.' };
  }

  const packed = buf[10];
  let offset = 13;
  if ((packed & 0x80) !== 0) {
    const gctEntries = 1 << ((packed & 0x07) + 1);
    const gctBytes = gctEntries * 3;
    if (offset + gctBytes > buf.length) {
      return { ok: false, reason: 'GIF Global Color Table is truncated.' };
    }
    offset += gctBytes;
  }

  let blockCount = 0;
  let imageFrameCount = 0;
  let sawTrailer = false;

  while (offset < buf.length) {
    blockCount += 1;
    if (blockCount > MAX_GIF_BLOCKS) {
      return { ok: false, reason: 'GIF exceeds maximum safe block count.' };
    }

    const introducer = buf[offset];
    offset += 1;

    if (introducer === 0x3b) {
      sawTrailer = true;
      break;
    }

    if (introducer === 0x21) {
      // Extension block: 1-byte label + sub-blocks
      if (offset >= buf.length) {
        return { ok: false, reason: 'GIF extension block is truncated.' };
      }
      offset += 1; // skip extension label
      const nextOffset = skipGifSubBlocks(buf, offset);
      if (nextOffset === null) {
        return { ok: false, reason: 'GIF extension sub-blocks are truncated or malformed.' };
      }
      offset = nextOffset;
      continue;
    }

    if (introducer === 0x2c) {
      // Image Descriptor: 9 bytes (left, top, width, height, packed)
      if (offset + 9 > buf.length) {
        return { ok: false, reason: 'GIF Image Descriptor is truncated.' };
      }
      const frameW = buf.readUInt16LE(offset + 4);
      const frameH = buf.readUInt16LE(offset + 6);
      const imgPacked = buf[offset + 8];
      offset += 9;

      if (frameW <= 0 || frameH <= 0) {
        return { ok: false, reason: 'GIF frame declares invalid zero dimensions.' };
      }

      if ((imgPacked & 0x80) !== 0) {
        const lctEntries = 1 << ((imgPacked & 0x07) + 1);
        const lctBytes = lctEntries * 3;
        if (offset + lctBytes > buf.length) {
          return { ok: false, reason: 'GIF Local Color Table is truncated.' };
        }
        offset += lctBytes;
      }

      // LZW Minimum Code Size (valid range 2..11 per GIF89a spec)
      if (offset >= buf.length) {
        return { ok: false, reason: 'GIF image frame is missing LZW minimum code size.' };
      }
      const lzwMinCodeSize = buf[offset];
      if (lzwMinCodeSize < 2 || lzwMinCodeSize > 11) {
        return { ok: false, reason: `GIF image frame has an invalid LZW minimum code size (${lzwMinCodeSize}).` };
      }
      offset += 1;

      const nextOffset = skipGifSubBlocks(buf, offset);
      if (nextOffset === null) {
        return { ok: false, reason: 'GIF LZW image data sub-blocks are truncated.' };
      }
      offset = nextOffset;
      imageFrameCount += 1;
      continue;
    }

    return { ok: false, reason: `GIF contains an unexpected block introducer (0x${introducer.toString(16)}).` };
  }

  if (imageFrameCount === 0) {
    return { ok: false, reason: 'GIF contains no image frames.' };
  }
  if (!sawTrailer) {
    return { ok: false, reason: 'GIF is truncated or missing its closing trailer (0x3B).' };
  }

  return { ok: true, data: { width, height } };
}

function validateImageStructure(
  buf: Buffer,
  mimeType: SupportedImageMimeType,
): { ok: true; data: ParsedImageValidation } | { ok: false; reason: string } {
  switch (mimeType) {
    case 'image/png':
      return validatePngStructure(buf);
    case 'image/jpeg':
      return validateJpegStructure(buf);
    case 'image/gif':
      return validateGifStructure(buf);
    case 'image/webp':
      return validateWebpStructure(buf);
  }
}

export function validateImageBuffer(
  buffer: Buffer,
  options?: {
    attachmentName?: string;
    declaredMime?: string;
    maxBytes?: number;
  },
): ValidatedImageData {
  const name = options?.attachmentName || 'image';
  const maxBytes = options?.maxBytes ?? MAX_IMAGE_BYTES;

  if (buffer.length === 0) {
    throw new AttachmentIngestionError({
      code: 'corrupted_file',
      message: `Image "${name}" is empty.`,
      attachmentName: name,
    });
  }

  if (buffer.length > maxBytes) {
    throw new AttachmentIngestionError({
      code: 'file_too_large',
      message: `Image "${name}" exceeds the ${Math.round(maxBytes / (1024 * 1024))} MB per-image size limit.`,
      httpStatus: 413,
      attachmentName: name,
    });
  }

  if (looksLikeMarkupOrScript(buffer)) {
    throw new AttachmentIngestionError({
      code: 'security_rejected',
      message: `Image "${name}" contains markup/SVG/script content, which is not permitted for image uploads. Use PNG, JPEG, WebP, or GIF.`,
      httpStatus: 400,
      attachmentName: name,
    });
  }

  const detectedMime = detectImageSignature(buffer);
  if (!detectedMime) {
    throw new AttachmentIngestionError({
      code: 'unsupported_format',
      message: `Image "${name}" has an unrecognized or unsupported binary signature. Supported image formats: PNG, JPEG, WebP, and GIF.`,
      httpStatus: 400,
      attachmentName: name,
    });
  }

  // If client declared an image MIME type that contradicts the real magic bytes, reject spoofing cleanly
  if (options?.declaredMime) {
    const normalizedDeclared = options.declaredMime.toLowerCase().trim();
    const mappedDeclared =
      normalizedDeclared === 'image/jpg' ? 'image/jpeg' : normalizedDeclared;
    if (
      mappedDeclared !== 'application/octet-stream' &&
      mappedDeclared !== detectedMime
    ) {
      throw new AttachmentIngestionError({
        code: 'mime_mismatch',
        message: `Image "${name}" declared MIME type "${options.declaredMime}" does not match its actual file signature ("${detectedMime}").`,
        httpStatus: 400,
        attachmentName: name,
      });
    }
  }

  const structure = validateImageStructure(buffer, detectedMime);
  if (!structure.ok) {
    throw new AttachmentIngestionError({
      code: 'corrupted_file',
      message: `Image "${name}" (${detectedMime}) failed structural validation: ${structure.reason}`,
      httpStatus: 400,
      attachmentName: name,
    });
  }

  const dims = structure.data;
  if (
    dims.width > MAX_IMAGE_DIMENSION_PX ||
    dims.height > MAX_IMAGE_DIMENSION_PX ||
    dims.width * dims.height > MAX_IMAGE_PIXELS
  ) {
    throw new AttachmentIngestionError({
      code: 'dimensions_exceeded',
      message: `Image "${name}" dimensions (${dims.width}x${dims.height}) exceed the safety limit (${MAX_IMAGE_DIMENSION_PX}px max side, ${Math.round(MAX_IMAGE_PIXELS / 1_000_000)} MP max).`,
      httpStatus: 422,
      attachmentName: name,
    });
  }

  if (dims.verifyPayloadAfterDimensionCheck) {
    const payloadError = dims.verifyPayloadAfterDimensionCheck();
    if (payloadError) {
      throw new AttachmentIngestionError({
        code: 'corrupted_file',
        message: `Image "${name}" (${detectedMime}) failed payload validation: ${payloadError}`,
        httpStatus: 400,
        attachmentName: name,
      });
    }
  }

  const sha256Prefix = crypto
    .createHash('sha256')
    .update(buffer)
    .digest('hex')
    .slice(0, 16);

  return {
    mimeType: detectedMime,
    base64Data: buffer.toString('base64'),
    byteSize: buffer.length,
    width: dims.width,
    height: dims.height,
    sha256Prefix,
  };
}

// ============================================================================
// DOCX EXTRACTION (PURE NODE.JS ZIP + SAFE XML PARSER — ZERO EXTERNAL DEPS)
// ============================================================================

interface ZipCentralEntry {
  name: string;
  generalPurposeBitFlag: number;
  compressionMethod: number;
  crc32: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

function isSafeZipEntryPath(entryName: string): boolean {
  if (!entryName || entryName.length > 260) return false;
  if (entryName.includes('\0') || entryName.includes('\\')) return false;
  if (entryName.startsWith('/') || entryName.startsWith('..')) return false;
  const segments = entryName.split('/');
  return segments.every((seg) => seg !== '..');
}

function parseZipCentralDirectory(buf: Buffer, attachmentName: string): ZipCentralEntry[] {
  // Verify ZIP magic bytes (PK\x03\x04 or PK\x05\x06)
  if (
    buf.length < 22 ||
    buf[0] !== 0x50 ||
    buf[1] !== 0x4b ||
    (buf[2] !== 0x03 && buf[2] !== 0x05)
  ) {
    throw new AttachmentIngestionError({
      code: 'corrupted_file',
      message: `Document "${attachmentName}" is not a valid DOCX/ZIP archive.`,
      attachmentName,
    });
  }

  // Locate End of Central Directory (EOCD) signature: 0x06054b50
  const minOffset = Math.max(0, buf.length - 65_557);
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= minOffset; i--) {
    if (
      buf[i] === 0x50 &&
      buf[i + 1] === 0x4b &&
      buf[i + 2] === 0x05 &&
      buf[i + 3] === 0x06
    ) {
      eocdOffset = i;
      break;
    }
  }

  if (eocdOffset < 0) {
    throw new AttachmentIngestionError({
      code: 'corrupted_file',
      message: `Document "${attachmentName}" is a truncated or corrupted DOCX archive (missing central directory).`,
      attachmentName,
    });
  }

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const centralDirSize = buf.readUInt32LE(eocdOffset + 12);
  const centralDirOffset = buf.readUInt32LE(eocdOffset + 16);

  if (totalEntries > MAX_DOCX_ENTRIES) {
    throw new AttachmentIngestionError({
      code: 'security_rejected',
      message: `Document "${attachmentName}" contains too many archive entries (${totalEntries} > ${MAX_DOCX_ENTRIES}).`,
      attachmentName,
    });
  }

  if (centralDirOffset + centralDirSize > buf.length) {
    throw new AttachmentIngestionError({
      code: 'corrupted_file',
      message: `Document "${attachmentName}" has an invalid archive central directory.`,
      attachmentName,
    });
  }

  const entries: ZipCentralEntry[] = [];
  let cursor = centralDirOffset;
  for (let i = 0; i < totalEntries; i++) {
    if (cursor + 46 > buf.length) {
      throw new AttachmentIngestionError({
        code: 'corrupted_file',
        message: `Document "${attachmentName}" has a truncated archive entry header.`,
        attachmentName,
      });
    }
    if (buf.readUInt32LE(cursor) !== 0x02014b50) {
      throw new AttachmentIngestionError({
        code: 'corrupted_file',
        message: `Document "${attachmentName}" has an invalid archive entry signature.`,
        attachmentName,
      });
    }

    const generalPurposeBitFlag = buf.readUInt16LE(cursor + 8);
    const compressionMethod = buf.readUInt16LE(cursor + 10);
    const crc32 = buf.readUInt32LE(cursor + 16);
    const compressedSize = buf.readUInt32LE(cursor + 20);
    const uncompressedSize = buf.readUInt32LE(cursor + 24);
    const fileNameLength = buf.readUInt16LE(cursor + 28);
    const extraLength = buf.readUInt16LE(cursor + 30);
    const commentLength = buf.readUInt16LE(cursor + 32);
    const localHeaderOffset = buf.readUInt32LE(cursor + 42);

    if (cursor + 46 + fileNameLength + extraLength + commentLength > buf.length) {
      throw new AttachmentIngestionError({
        code: 'corrupted_file',
        message: `Document "${attachmentName}" has an out-of-bounds archive entry.`,
        attachmentName,
      });
    }

    const name = buf.toString('utf8', cursor + 46, cursor + 46 + fileNameLength);
    if (!isSafeZipEntryPath(name)) {
      throw new AttachmentIngestionError({
        code: 'security_rejected',
        message: `Document "${attachmentName}" contains an unsafe archive path ("${name.slice(0, 48)}").`,
        attachmentName,
      });
    }

    entries.push({
      name,
      generalPurposeBitFlag,
      compressionMethod,
      crc32,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    });

    cursor += 46 + fileNameLength + extraLength + commentLength;
  }

  return entries;
}

function readZipEntryBuffer(
  buf: Buffer,
  entry: ZipCentralEntry,
  attachmentName: string,
): Buffer {
  if ((entry.generalPurposeBitFlag & 0x0001) !== 0) {
    throw new AttachmentIngestionError({
      code: 'encrypted_document',
      message: `Document "${attachmentName}" contains encrypted ZIP entry "${entry.name}" and cannot be extracted.`,
      httpStatus: 422,
      attachmentName,
    });
  }

  if (entry.uncompressedSize > MAX_DOCX_XML_DECOMPRESSED_BYTES) {
    throw new AttachmentIngestionError({
      code: 'security_rejected',
      message: `Document "${attachmentName}" entry "${entry.name}" exceeds the safe decompressed size limit.`,
      attachmentName,
    });
  }

  if (
    entry.compressedSize > 0 &&
    entry.uncompressedSize / entry.compressedSize > MAX_DOCX_COMPRESSION_RATIO
  ) {
    throw new AttachmentIngestionError({
      code: 'security_rejected',
      message: `Document "${attachmentName}" failed archive compression-ratio safety checks.`,
      attachmentName,
    });
  }

  const off = entry.localHeaderOffset;
  if (off + 30 > buf.length || buf.readUInt32LE(off) !== 0x04034b50) {
    throw new AttachmentIngestionError({
      code: 'corrupted_file',
      message: `Document "${attachmentName}" has a corrupted local file header for "${entry.name}".`,
      attachmentName,
    });
  }

  const localFlags = buf.readUInt16LE(off + 6);
  const localMethod = buf.readUInt16LE(off + 8);
  const localCrc32 = buf.readUInt32LE(off + 14);
  const localCompressedSize = buf.readUInt32LE(off + 18);
  const localUncompressedSize = buf.readUInt32LE(off + 22);
  const localNameLen = buf.readUInt16LE(off + 26);
  const localExtraLen = buf.readUInt16LE(off + 28);
  const dataStart = off + 30 + localNameLen + localExtraLen;
  const dataEnd = dataStart + entry.compressedSize;

  if (off + 30 + localNameLen > buf.length || dataEnd > buf.length) {
    throw new AttachmentIngestionError({
      code: 'corrupted_file',
      message: `Document "${attachmentName}" entry "${entry.name}" is truncated.`,
      attachmentName,
    });
  }

  if ((localFlags & 0x0001) !== 0) {
    throw new AttachmentIngestionError({
      code: 'encrypted_document',
      message: `Document "${attachmentName}" contains encrypted ZIP entry "${entry.name}" and cannot be extracted.`,
      httpStatus: 422,
      attachmentName,
    });
  }

  // Verify local header metadata agrees with Central Directory (blocks dual-interpretation archive spoofing)
  const localName = buf.toString('utf8', off + 30, off + 30 + localNameLen);
  if (localName !== entry.name) {
    throw new AttachmentIngestionError({
      code: 'corrupted_file',
      message: `Document "${attachmentName}" has mismatched ZIP entry headers for "${entry.name}".`,
      attachmentName,
    });
  }
  if (localMethod !== entry.compressionMethod) {
    throw new AttachmentIngestionError({
      code: 'corrupted_file',
      message: `Document "${attachmentName}" has mismatched compression metadata for "${entry.name}".`,
      attachmentName,
    });
  }
  const hasDataDescriptor = (localFlags & 0x0008) !== 0;
  if (!hasDataDescriptor) {
    if (localCrc32 !== entry.crc32) {
      throw new AttachmentIngestionError({
        code: 'corrupted_file',
        message: `Document "${attachmentName}" entry "${entry.name}" has mismatched local/central CRC32 headers.`,
        attachmentName,
      });
    }
    if (
      localCompressedSize !== entry.compressedSize ||
      localUncompressedSize !== entry.uncompressedSize
    ) {
      throw new AttachmentIngestionError({
        code: 'corrupted_file',
        message: `Document "${attachmentName}" entry "${entry.name}" has mismatched local/central size headers.`,
        attachmentName,
      });
    }
  }

  const compressedSlice = buf.subarray(dataStart, dataEnd);
  let extracted: Buffer;

  if (entry.compressionMethod === 0) {
    if (compressedSlice.length > MAX_DOCX_XML_DECOMPRESSED_BYTES) {
      throw new AttachmentIngestionError({
        code: 'security_rejected',
        message: `Document "${attachmentName}" entry exceeds safe size limits.`,
        attachmentName,
      });
    }
    extracted = compressedSlice;
  } else if (entry.compressionMethod === 8) {
    try {
      const inflated = zlib.inflateRawSync(compressedSlice, {
        maxOutputLength: MAX_DOCX_XML_DECOMPRESSED_BYTES,
      });
      if (
        compressedSlice.length > 0 &&
        inflated.length / compressedSlice.length > MAX_DOCX_COMPRESSION_RATIO
      ) {
        throw new AttachmentIngestionError({
          code: 'security_rejected',
          message: `Document "${attachmentName}" exceeded safe archive expansion ratio.`,
          attachmentName,
        });
      }
      extracted = inflated;
    } catch (err) {
      if (err instanceof AttachmentIngestionError) throw err;
      throw new AttachmentIngestionError({
        code: 'corrupted_file',
        message: `Document "${attachmentName}" failed DEFLATE decompression (${entry.name}).`,
        attachmentName,
      });
    }
  } else {
    throw new AttachmentIngestionError({
      code: 'unsupported_format',
      message: `Document "${attachmentName}" uses an unsupported ZIP compression method (${entry.compressionMethod}).`,
      attachmentName,
    });
  }

  // Verify decompressed byte length and CRC32 checksum before allowing XML extraction
  if (extracted.length !== entry.uncompressedSize) {
    throw new AttachmentIngestionError({
      code: 'corrupted_file',
      message: `Document "${attachmentName}" entry "${entry.name}" decompressed size (${extracted.length}) does not match expected size (${entry.uncompressedSize}).`,
      attachmentName,
    });
  }

  const actualCrc = computeCrc32(extracted);
  if (actualCrc !== entry.crc32) {
    throw new AttachmentIngestionError({
      code: 'corrupted_file',
      message: `Document "${attachmentName}" entry "${entry.name}" failed CRC32 integrity verification.`,
      attachmentName,
    });
  }

  return extracted;
}

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) => {
      const cp = parseInt(hex, 16);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff
        ? String.fromCodePoint(cp)
        : '';
    })
    .replace(/&#(\d+);/g, (_m, dec: string) => {
      const cp = parseInt(dec, 10);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff
        ? String.fromCodePoint(cp)
        : '';
    });
}

function extractParagraphTextFromWordXml(xmlParagraph: string): string {
  // Replace explicit tabs and line breaks inside runs before reading <w:t>
  const withBreaks = xmlParagraph
    .replace(/<w:tab\b[^>]*\/>/gi, '\t')
    .replace(/<w:(?:br|cr)\b[^>]*\/>/gi, '\n');

  const parts: string[] = [];
  const tokenRe = /<w:t\b[^>]*>([\s\S]*?)<\/w:t>|\n|\t/gi;
  let match: RegExpExecArray | null;
  while ((match = tokenRe.exec(withBreaks)) !== null) {
    if (match[1] !== undefined) {
      parts.push(decodeXmlEntities(match[1]));
    } else if (match[0] === '\n' || match[0] === '\t') {
      parts.push(match[0]);
    }
  }
  return parts.join('').replace(/[ \t]+\n/g, '\n').trim();
}

function parseWordXmlToStructuredText(
  xml: string,
  attachmentName: string,
): { text: string; sectionCount: number } {
  // XXE / DTD defense: reject any XML DOCTYPE or ENTITY declarations
  if (/<!(?:DOCTYPE|ENTITY)\b/i.test(xml)) {
    throw new AttachmentIngestionError({
      code: 'security_rejected',
      message: `Document "${attachmentName}" contains disallowed XML DTD/ENTITY declarations.`,
      attachmentName,
    });
  }

  const lines: string[] = [];
  let sectionCount = 0;

  // Handle tables (<w:tbl>) and paragraphs (<w:p>) in document order
  const blockRe = /<w:tbl\b[^>]*>[\s\S]*?<\/w:tbl>|<w:p\b[^>]*>[\s\S]*?<\/w:p>/gi;
  let blockMatch: RegExpExecArray | null;
  while ((blockMatch = blockRe.exec(xml)) !== null) {
    const block = blockMatch[0];
    if (block.startsWith('<w:tbl')) {
      const rowRe = /<w:tr\b[^>]*>([\s\S]*?)<\/w:tr>/gi;
      let rowMatch: RegExpExecArray | null;
      while ((rowMatch = rowRe.exec(block)) !== null) {
        const cellRe = /<w:tc\b[^>]*>([\s\S]*?)<\/w:tc>/gi;
        const cells: string[] = [];
        let cellMatch: RegExpExecArray | null;
        while ((cellMatch = cellRe.exec(rowMatch[1])) !== null) {
          const cellText = extractParagraphTextFromWordXml(cellMatch[1]).replace(/\s+/g, ' ').trim();
          cells.push(cellText);
        }
        if (cells.some((c) => c.length > 0)) {
          lines.push(`| ${cells.join(' | ')} |`);
        }
      }
      lines.push('');
      continue;
    }

    const text = extractParagraphTextFromWordXml(block);
    if (!text) continue;

    // Detect Heading styles (<w:pStyle w:val="Heading1"/> or "Title")
    const styleMatch = /<w:pStyle\b[^>]*w:val="([^"]+)"/i.exec(block);
    const styleVal = styleMatch?.[1] || '';
    const headingLevelMatch = /^Heading([1-6])$/i.exec(styleVal);
    if (headingLevelMatch) {
      const level = Number(headingLevelMatch[1]);
      sectionCount += 1;
      lines.push(`${'#'.repeat(Math.min(6, Math.max(1, level)))} ${text}`);
    } else if (/^Title$/i.test(styleVal)) {
      sectionCount += 1;
      lines.push(`# ${text}`);
    } else {
      lines.push(text);
    }
  }

  const normalized = lines
    .join('\n')
    .replace(/\r\n?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return { text: normalized, sectionCount: Math.max(sectionCount, normalized ? 1 : 0) };
}

export function extractTextFromDocxBuffer(
  buffer: Buffer,
  attachmentName = 'document.docx',
): ExtractedDocumentResult {
  if (buffer.length > MAX_DOCUMENT_BINARY_BYTES) {
    throw new AttachmentIngestionError({
      code: 'file_too_large',
      message: `DOCX "${attachmentName}" exceeds the ${Math.round(MAX_DOCUMENT_BINARY_BYTES / (1024 * 1024))} MB size limit.`,
      httpStatus: 413,
      attachmentName,
    });
  }

  const entries = parseZipCentralDirectory(buffer, attachmentName);
  const docEntry = entries.find((e) => e.name === 'word/document.xml');
  if (!docEntry) {
    throw new AttachmentIngestionError({
      code: 'corrupted_file',
      message: `Document "${attachmentName}" is missing word/document.xml and is not a valid DOCX file.`,
      attachmentName,
    });
  }

  const warnings: string[] = [];
  const docXml = readZipEntryBuffer(buffer, docEntry, attachmentName).toString('utf8');
  const mainParsed = parseWordXmlToStructuredText(docXml, attachmentName);

  // Also include header/footer XML if present and non-empty
  const extraParts: string[] = [];
  const auxEntries = entries
    .filter((e) => /^word\/(?:header|footer)\d*\.xml$/i.test(e.name))
    .sort((a, b) => a.name.localeCompare(b.name))
    .slice(0, 6);

  for (const aux of auxEntries) {
    try {
      const auxXml = readZipEntryBuffer(buffer, aux, attachmentName).toString('utf8');
      const parsedAux = parseWordXmlToStructuredText(auxXml, attachmentName);
      if (parsedAux.text) {
        const label = aux.name.includes('header') ? 'Header' : 'Footer';
        extraParts.push(`[${label}] ${parsedAux.text}`);
      }
    } catch (err) {
      if (
        err instanceof AttachmentIngestionError &&
        (err.code === 'security_rejected' ||
          err.code === 'corrupted_file' ||
          err.code === 'encrypted_document')
      ) {
        throw err;
      }
      warnings.push(`Skipped unreadable auxiliary part ${aux.name}.`);
    }
  }

  const combinedText = [
    ...extraParts.filter((p) => p.startsWith('[Header]')),
    mainParsed.text,
    ...extraParts.filter((p) => p.startsWith('[Footer]')),
  ]
    .filter(Boolean)
    .join('\n\n')
    .trim();

  if (!combinedText) {
    throw new AttachmentIngestionError({
      code: 'unprocessable_document',
      message: `No extractable text was found in DOCX "${attachmentName}".`,
      httpStatus: 422,
      attachmentName,
    });
  }

  return {
    format: 'docx',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    text: combinedText,
    byteSize: buffer.length,
    sectionCount: mainParsed.sectionCount,
    warnings,
  };
}

// ============================================================================
// PDF EXTRACTION (PURE NODE.JS STREAM + CMAP + PAGE-BOUNDARY PARSER)
// ============================================================================

interface PdfIndirectObject {
  objNum: number;
  genNum: number;
  dict: string;
  body: string;
  streamRaw?: Buffer;
}

function parsePdfObjects(buf: Buffer): Map<number, PdfIndirectObject> {
  const latin1 = buf.toString('latin1');
  const objects = new Map<number, PdfIndirectObject>();
  const objHeaderRe = /(?:^|[\r\n\s])(\d+)\s+(\d+)\s+obj\b/g;

  let match: RegExpExecArray | null;
  while ((match = objHeaderRe.exec(latin1)) !== null) {
    const objNum = Number(match[1]);
    const genNum = Number(match[2]);
    const bodyStart = match.index + match[0].length;
    const endObjIdx = latin1.indexOf('endobj', bodyStart);
    if (endObjIdx < 0) break;

    const rawBody = latin1.slice(bodyStart, endObjIdx);
    const streamKwIdx = rawBody.indexOf('stream');
    let dict = rawBody;
    let streamRaw: Buffer | undefined;

    if (streamKwIdx >= 0) {
      dict = rawBody.slice(0, streamKwIdx);
      let dataStartOffset = bodyStart + streamKwIdx + 'stream'.length;
      if (buf[dataStartOffset] === 0x0d && buf[dataStartOffset + 1] === 0x0a) {
        dataStartOffset += 2;
      } else if (buf[dataStartOffset] === 0x0a || buf[dataStartOffset] === 0x0d) {
        dataStartOffset += 1;
      }
      const endStreamIdx = rawBody.lastIndexOf('endstream');
      if (endStreamIdx > streamKwIdx) {
        let dataEndOffset = bodyStart + endStreamIdx;
        // Strip single trailing CR/LF before endstream
        if (dataEndOffset > dataStartOffset && buf[dataEndOffset - 1] === 0x0a) {
          dataEndOffset -= 1;
        }
        if (dataEndOffset > dataStartOffset && buf[dataEndOffset - 1] === 0x0d) {
          dataEndOffset -= 1;
        }
        if (dataEndOffset >= dataStartOffset) {
          streamRaw = buf.subarray(dataStartOffset, dataEndOffset);
        }
      }
    }

    objects.set(objNum, {
      objNum,
      genNum,
      dict,
      body: rawBody,
      streamRaw,
    });
    objHeaderRe.lastIndex = endObjIdx + 'endobj'.length;
  }

  return objects;
}

function unfilterPngPredictor(raw: Buffer, columns: number): Buffer {
  if (columns <= 0) return raw;
  const rowSize = columns + 1;
  if (raw.length < rowSize) return raw;
  const rows = Math.floor(raw.length / rowSize);
  const out = Buffer.alloc(rows * columns);

  for (let r = 0; r < rows; r++) {
    const filter = raw[r * rowSize];
    const srcStart = r * rowSize + 1;
    const dstStart = r * columns;
    for (let c = 0; c < columns; c++) {
      const byte = raw[srcStart + c];
      const left = c > 0 ? out[dstStart + c - 1] : 0;
      const up = r > 0 ? out[dstStart - columns + c] : 0;
      const upLeft = r > 0 && c > 0 ? out[dstStart - columns + c - 1] : 0;
      let val = byte;
      if (filter === 1) {
        val = (byte + left) & 0xff;
      } else if (filter === 2) {
        val = (byte + up) & 0xff;
      } else if (filter === 3) {
        val = (byte + Math.floor((left + up) / 2)) & 0xff;
      } else if (filter === 4) {
        const p = left + up - upLeft;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - upLeft);
        const pr = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
        val = (byte + pr) & 0xff;
      }
      out[dstStart + c] = val;
    }
  }
  return out;
}

function decodePdfStream(
  obj: PdfIndirectObject,
  totalBudget: { used: number },
  attachmentName: string,
): Buffer | null {
  if (!obj.streamRaw || obj.streamRaw.length === 0) return null;
  const isFlate = /\/FlateDecode\b/.test(obj.dict);
  const hasUnsupportedFilter =
    /\/(?:DCTDecode|JPXDecode|JBIG2Decode|CCITTFaxDecode|LZWDecode|RunLengthDecode)\b/.test(
      obj.dict,
    );

  if (hasUnsupportedFilter && !isFlate) {
    return null;
  }

  let decoded: Buffer;
  if (isFlate) {
    try {
      decoded = zlib.inflateSync(obj.streamRaw, {
        maxOutputLength: MAX_PDF_SINGLE_STREAM_BYTES,
      });
    } catch {
      try {
        decoded = zlib.inflateRawSync(obj.streamRaw, {
          maxOutputLength: MAX_PDF_SINGLE_STREAM_BYTES,
        });
      } catch {
        return null;
      }
    }
    const predMatch = /\/Predictor\s+(\d+)/.exec(obj.dict);
    const colMatch = /\/Columns\s+(\d+)/.exec(obj.dict);
    if (predMatch && Number(predMatch[1]) >= 10 && colMatch) {
      decoded = unfilterPngPredictor(decoded, Number(colMatch[1]));
    }
  } else {
    if (obj.streamRaw.length > MAX_PDF_SINGLE_STREAM_BYTES) {
      throw new AttachmentIngestionError({
        code: 'security_rejected',
        message: `PDF "${attachmentName}" contains a stream exceeding safe memory limits.`,
        attachmentName,
      });
    }
    decoded = obj.streamRaw;
  }

  totalBudget.used += decoded.length;
  if (totalBudget.used > MAX_PDF_TOTAL_DECOMPRESSED_BYTES) {
    throw new AttachmentIngestionError({
      code: 'security_rejected',
      message: `PDF "${attachmentName}" exceeded total decompressed stream safety limits.`,
      attachmentName,
    });
  }

  return decoded;
}

function parseToUnicodeCMap(cmapText: string): Map<number, string> {
  const map = new Map<number, string>();

  const decodeHexUtf16 = (hex: string): string => {
    const clean = hex.replace(/\s+/g, '');
    if (clean.length === 0) return '';
    const padded = clean.length % 2 === 1 ? `0${clean}` : clean;
    const bytes = Buffer.from(padded, 'hex');
    if (bytes.length === 2) {
      return String.fromCharCode(bytes.readUInt16BE(0));
    }
    if (bytes.length >= 4 && bytes.length % 2 === 0) {
      let out = '';
      for (let i = 0; i < bytes.length; i += 2) {
        out += String.fromCharCode(bytes.readUInt16BE(i));
      }
      return out;
    }
    return bytes.toString('latin1');
  };

  // beginbfchar ... endbfchar
  const bfcharRe = /beginbfchar([\s\S]*?)endbfchar/g;
  let block: RegExpExecArray | null;
  while ((block = bfcharRe.exec(cmapText)) !== null) {
    const pairRe = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g;
    let pair: RegExpExecArray | null;
    while ((pair = pairRe.exec(block[1])) !== null) {
      const src = parseInt(pair[1], 16);
      const dst = decodeHexUtf16(pair[2]);
      if (Number.isFinite(src) && dst) {
        map.set(src, dst);
      }
    }
  }

  // beginbfrange ... endbfrange
  const bfrangeRe = /beginbfrange([\s\S]*?)endbfrange/g;
  while ((block = bfrangeRe.exec(cmapText)) !== null) {
    const rangeRe = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g;
    let range: RegExpExecArray | null;
    while ((range = rangeRe.exec(block[1])) !== null) {
      const start = parseInt(range[1], 16);
      const end = parseInt(range[2], 16);
      const dstStart = parseInt(range[3], 16);
      if (
        Number.isFinite(start) &&
        Number.isFinite(end) &&
        Number.isFinite(dstStart) &&
        end >= start &&
        end - start <= 512
      ) {
        for (let code = start; code <= end; code++) {
          const cp = dstStart + (code - start);
          if (cp > 0 && cp <= 0xffff) {
            map.set(code, String.fromCharCode(cp));
          }
        }
      }
    }
  }

  return map;
}

function decodePdfLiteralString(raw: string, cmap?: Map<number, string>): string {
  const bytes: number[] = [];
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '\\' && i + 1 < raw.length) {
      const next = raw[i + 1];
      if (next === 'n') {
        bytes.push(0x0a);
        i += 1;
      } else if (next === 'r') {
        bytes.push(0x0d);
        i += 1;
      } else if (next === 't') {
        bytes.push(0x09);
        i += 1;
      } else if (next === 'b') {
        bytes.push(0x08);
        i += 1;
      } else if (next === 'f') {
        bytes.push(0x0c);
        i += 1;
      } else if (next === '(' || next === ')' || next === '\\') {
        bytes.push(next.charCodeAt(0));
        i += 1;
      } else if (next === '\r' || next === '\n') {
        // Line continuation backslash
        i += 1;
        if (next === '\r' && raw[i + 1] === '\n') i += 1;
      } else if (next >= '0' && next <= '7') {
        let oct = next;
        if (i + 2 < raw.length && raw[i + 2] >= '0' && raw[i + 2] <= '7') {
          oct += raw[i + 2];
          if (i + 3 < raw.length && raw[i + 3] >= '0' && raw[i + 3] <= '7') {
            oct += raw[i + 3];
          }
        }
        bytes.push(parseInt(oct, 8) & 0xff);
        i += oct.length;
      } else {
        bytes.push(next.charCodeAt(0));
        i += 1;
      }
    } else {
      bytes.push(ch.charCodeAt(0) & 0xff);
    }
  }

  const buf = Buffer.from(bytes);
  // UTF-16BE BOM check
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    let out = '';
    for (let i = 2; i + 1 < buf.length; i += 2) {
      out += String.fromCharCode(buf.readUInt16BE(i));
    }
    return out;
  }

  if (cmap && cmap.size > 0) {
    let mapped = '';
    for (let i = 0; i < buf.length; i++) {
      const b = buf[i];
      mapped += cmap.get(b) ?? String.fromCharCode(b);
    }
    return mapped;
  }

  return buf.toString('latin1');
}

function decodePdfHexString(hexRaw: string, cmap?: Map<number, string>): string {
  const clean = hexRaw.replace(/\s+/g, '');
  if (!clean) return '';
  const padded = clean.length % 2 === 1 ? `${clean}0` : clean;
  const buf = Buffer.from(padded, 'hex');

  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    let out = '';
    for (let i = 2; i + 1 < buf.length; i += 2) {
      out += String.fromCharCode(buf.readUInt16BE(i));
    }
    return out;
  }

  if (cmap && cmap.size > 0) {
    // Try 2-byte codes first if buffer length is even and any 2-byte code matches
    if (buf.length >= 2 && buf.length % 2 === 0) {
      let twoByteHits = 0;
      let out2 = '';
      for (let i = 0; i < buf.length; i += 2) {
        const code = buf.readUInt16BE(i);
        const mapped = cmap.get(code);
        if (mapped) {
          twoByteHits += 1;
          out2 += mapped;
        } else {
          out2 += String.fromCharCode(code);
        }
      }
      if (twoByteHits > 0) return out2;
    }
    let out1 = '';
    for (let i = 0; i < buf.length; i++) {
      out1 += cmap.get(buf[i]) ?? String.fromCharCode(buf[i]);
    }
    return out1;
  }

  return buf.toString('latin1');
}

function extractTextFromPdfContentStream(
  contentLatin1: string,
  cmap?: Map<number, string>,
): string {
  const lines: string[] = [];
  let currentLine = '';

  const flushLine = () => {
    const trimmed = currentLine.replace(/[ \t]+/g, ' ').trim();
    if (trimmed) {
      lines.push(trimmed);
    }
    currentLine = '';
  };

  // Extract BT ... ET text object sections (or fall back to entire stream if BT/ET omitted)
  const btBlocks: string[] = [];
  const btRe = /\bBT\b([\s\S]*?)\bET\b/g;
  let btMatch: RegExpExecArray | null;
  while ((btMatch = btRe.exec(contentLatin1)) !== null) {
    btBlocks.push(btMatch[1]);
  }
  const sections = btBlocks.length > 0 ? btBlocks : [contentLatin1];

  for (const block of sections) {
    let i = 0;
    const len = block.length;
    while (i < len) {
      const ch = block[i];

      // Skip whitespace & comments
      if (ch === '%') {
        while (i < len && block[i] !== '\n' && block[i] !== '\r') i++;
        continue;
      }
      if (/\s/.test(ch)) {
        i++;
        continue;
      }

      // Literal string (...) followed by Tj / ' / "
      if (ch === '(') {
        let depth = 1;
        let j = i + 1;
        while (j < len && depth > 0) {
          if (block[j] === '\\') {
            j += 2;
            continue;
          }
          if (block[j] === '(') depth++;
          else if (block[j] === ')') depth--;
          j++;
        }
        const rawStr = block.slice(i + 1, Math.max(i + 1, j - 1));
        i = j;
        // Peek operator
        const opMatch = /^\s*(Tj|'|")/.exec(block.slice(i, i + 12));
        if (opMatch) {
          if (opMatch[1] === "'" || opMatch[1] === '"') {
            flushLine();
          }
          currentLine += decodePdfLiteralString(rawStr, cmap);
          i += opMatch[0].length;
        }
        continue;
      }

      // Hex string <...> followed by Tj / ' / "
      if (ch === '<' && block[i + 1] !== '<') {
        const endHex = block.indexOf('>', i + 1);
        if (endHex < 0) break;
        const hexBody = block.slice(i + 1, endHex);
        i = endHex + 1;
        const opMatch = /^\s*(Tj|'|")/.exec(block.slice(i, i + 12));
        if (opMatch) {
          if (opMatch[1] === "'" || opMatch[1] === '"') {
            flushLine();
          }
          currentLine += decodePdfHexString(hexBody, cmap);
          i += opMatch[0].length;
        }
        continue;
      }

      // Array [...] TJ
      if (ch === '[') {
        let j = i + 1;
        let arrayText = '';
        let inParen = 0;
        let strStart = -1;
        while (j < len) {
          const c = block[j];
          if (inParen > 0) {
            if (c === '\\') {
              j += 2;
              continue;
            }
            if (c === '(') inParen++;
            else if (c === ')') {
              inParen--;
              if (inParen === 0) {
                arrayText += decodePdfLiteralString(block.slice(strStart, j), cmap);
              }
            }
            j++;
            continue;
          }
          if (c === ']') {
            j++;
            break;
          }
          if (c === '(') {
            inParen = 1;
            strStart = j + 1;
            j++;
            continue;
          }
          if (c === '<' && block[j + 1] !== '<') {
            const endHex = block.indexOf('>', j + 1);
            if (endHex < 0) break;
            arrayText += decodePdfHexString(block.slice(j + 1, endHex), cmap);
            j = endHex + 1;
            continue;
          }
          // Kerning offset number: large negative number (<= -160) represents a word space
          const numMatch = /^(-?\d+(?:\.\d+)?)/.exec(block.slice(j, j + 16));
          if (numMatch) {
            const kern = Number(numMatch[1]);
            if (kern <= -160 && arrayText && !arrayText.endsWith(' ')) {
              arrayText += ' ';
            }
            j += numMatch[0].length;
            continue;
          }
          j++;
        }
        i = j;
        const tjMatch = /^\s*TJ\b/.exec(block.slice(i, i + 12));
        if (tjMatch) {
          currentLine += arrayText;
          i += tjMatch[0].length;
        }
        continue;
      }

      // Text positioning operators indicating line breaks: T*, Td, TD, Tm
      const wordMatch = /^[A-Za-z*']+/.exec(block.slice(i, i + 12));
      if (wordMatch) {
        const op = wordMatch[0];
        if (op === 'T*' || op === 'Td' || op === 'TD' || op === 'Tm') {
          flushLine();
        }
        i += op.length;
        continue;
      }

      i++;
    }
    flushLine();
  }

  // Strip non-printable control characters except newlines and tabs
  return lines
    .join('\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .trim();
}

function collectPdfPageObjectNumbers(objects: Map<number, PdfIndirectObject>): number[] {
  const ordered: number[] = [];
  const visited = new Set<number>();

  // Find root /Catalog -> /Pages, or root /Type /Pages without /Parent
  let pagesRootNum: number | null = null;
  for (const obj of objects.values()) {
    if (/\/Type\s*\/Catalog\b/.test(obj.dict)) {
      const pagesRef = /\/Pages\s+(\d+)\s+\d+\s+R/.exec(obj.dict);
      if (pagesRef) {
        pagesRootNum = Number(pagesRef[1]);
        break;
      }
    }
  }
  if (pagesRootNum === null) {
    for (const obj of objects.values()) {
      if (/\/Type\s*\/Pages\b/.test(obj.dict) && !/\/Parent\b/.test(obj.dict)) {
        pagesRootNum = obj.objNum;
        break;
      }
    }
  }

  const walkNode = (objNum: number, depth: number) => {
    if (depth > 25 || visited.has(objNum) || ordered.length >= MAX_PDF_PAGES + 1) return;
    visited.add(objNum);
    const obj = objects.get(objNum);
    if (!obj) return;

    if (/\/Type\s*\/Page\b(?!s)/.test(obj.dict)) {
      ordered.push(objNum);
      return;
    }

    const kidsMatch = /\/Kids\s*\[([\s\S]*?)\]/.exec(obj.dict);
    if (kidsMatch) {
      const refRe = /(\d+)\s+\d+\s+R/g;
      let ref: RegExpExecArray | null;
      while ((ref = refRe.exec(kidsMatch[1])) !== null) {
        walkNode(Number(ref[1]), depth + 1);
      }
    }
  };

  if (pagesRootNum !== null) {
    walkNode(pagesRootNum, 0);
  }

  // Fallback: collect all /Type /Page objects in object-number order
  if (ordered.length === 0) {
    const pageNums = Array.from(objects.values())
      .filter((o) => /\/Type\s*\/Page\b(?!s)/.test(o.dict))
      .map((o) => o.objNum)
      .sort((a, b) => a - b);
    ordered.push(...pageNums);
  }

  return ordered;
}

export function extractTextFromPdfBuffer(
  buffer: Buffer,
  attachmentName = 'document.pdf',
): ExtractedDocumentResult {
  if (buffer.length > MAX_DOCUMENT_BINARY_BYTES) {
    throw new AttachmentIngestionError({
      code: 'file_too_large',
      message: `PDF "${attachmentName}" exceeds the ${Math.round(MAX_DOCUMENT_BINARY_BYTES / (1024 * 1024))} MB size limit.`,
      httpStatus: 413,
      attachmentName,
    });
  }

  // Verify %PDF- header within first 1024 bytes (per PDF spec)
  const headerProbe = buffer.subarray(0, Math.min(buffer.length, 1024)).toString('latin1');
  if (!headerProbe.includes('%PDF-')) {
    throw new AttachmentIngestionError({
      code: 'corrupted_file',
      message: `Document "${attachmentName}" does not have a valid %PDF- file header.`,
      attachmentName,
    });
  }

  const fullLatin1 = buffer.toString('latin1');
  // Detect encrypted PDFs cleanly before parsing streams
  if (/\/Encrypt\s+\d+\s+\d+\s+R\b|\/Encrypt\s*<</.test(fullLatin1)) {
    throw new AttachmentIngestionError({
      code: 'encrypted_document',
      message: `PDF "${attachmentName}" is password-protected or encrypted and cannot be extracted.`,
      httpStatus: 422,
      attachmentName,
    });
  }

  const objects = parsePdfObjects(buffer);
  if (objects.size === 0) {
    throw new AttachmentIngestionError({
      code: 'corrupted_file',
      message: `PDF "${attachmentName}" could not be parsed (no valid PDF objects found).`,
      attachmentName,
    });
  }

  const warnings: string[] = [];
  const totalBudget = { used: 0 };

  // Build merged ToUnicode CMap across any font CMap streams
  const mergedCMap = new Map<number, string>();
  for (const obj of objects.values()) {
    if (!obj.streamRaw) continue;
    const isToUnicodeCandidate =
      /\/ToUnicode\b/.test(obj.dict) ||
      obj.streamRaw.includes(Buffer.from('beginbfchar')) ||
      obj.streamRaw.includes(Buffer.from('begincmap'));
    if (isToUnicodeCandidate || /\/FlateDecode\b/.test(obj.dict)) {
      const decoded = decodePdfStream(obj, totalBudget, attachmentName);
      if (decoded) {
        const text = decoded.toString('latin1');
        if (text.includes('beginbfchar') || text.includes('beginbfrange')) {
          const parsed = parseToUnicodeCMap(text);
          for (const [k, v] of parsed.entries()) {
            mergedCMap.set(k, v);
          }
        }
      }
    }
  }

  // Reset budget counter before page stream extraction so CMap scan doesn't double-count
  totalBudget.used = 0;

  const pageObjNums = collectPdfPageObjectNumbers(objects);
  const totalPageCount = pageObjNums.length;
  const pagesToRead = pageObjNums.slice(0, MAX_PDF_PAGES);
  if (totalPageCount > MAX_PDF_PAGES) {
    warnings.push(
      `PDF has ${totalPageCount} pages; extraction was capped at the first ${MAX_PDF_PAGES} pages.`,
    );
  }

  const pageTexts: Array<{ pageNumber: number; text: string }> = [];

  if (pagesToRead.length > 0) {
    for (let idx = 0; idx < pagesToRead.length; idx++) {
      const pageObj = objects.get(pagesToRead[idx]);
      if (!pageObj) continue;

      const contentObjNums: number[] = [];
      const singleRef = /\/Contents\s+(\d+)\s+\d+\s+R\b/.exec(pageObj.dict);
      if (singleRef) {
        contentObjNums.push(Number(singleRef[1]));
      } else {
        const arrayRef = /\/Contents\s*\[([\s\S]*?)\]/.exec(pageObj.dict);
        if (arrayRef) {
          const refRe = /(\d+)\s+\d+\s+R/g;
          let r: RegExpExecArray | null;
          while ((r = refRe.exec(arrayRef[1])) !== null) {
            contentObjNums.push(Number(r[1]));
          }
        }
      }

      const chunks: string[] = [];
      for (const cNum of contentObjNums) {
        const cObj = objects.get(cNum);
        if (!cObj?.streamRaw) continue;
        const decoded = decodePdfStream(cObj, totalBudget, attachmentName);
        if (!decoded) continue;
        const extracted = extractTextFromPdfContentStream(
          decoded.toString('latin1'),
          mergedCMap.size > 0 ? mergedCMap : undefined,
        );
        if (extracted) chunks.push(extracted);
      }

      const pageJoined = chunks.join('\n').trim();
      if (pageJoined) {
        pageTexts.push({ pageNumber: idx + 1, text: pageJoined });
      }
    }
  } else {
    // Fallback for flat PDFs without an explicit /Pages tree: scan non-image streams
    let fallbackPage = 1;
    for (const obj of objects.values()) {
      if (!obj.streamRaw) continue;
      if (/\/Subtype\s*\/Image\b/.test(obj.dict)) continue;
      const decoded = decodePdfStream(obj, totalBudget, attachmentName);
      if (!decoded) continue;
      const str = decoded.toString('latin1');
      if (str.includes('begincmap')) continue;
      const extracted = extractTextFromPdfContentStream(
        str,
        mergedCMap.size > 0 ? mergedCMap : undefined,
      );
      if (extracted) {
        pageTexts.push({ pageNumber: fallbackPage++, text: extracted });
      }
    }
  }

  if (pageTexts.length === 0) {
    throw new AttachmentIngestionError({
      code: 'unprocessable_document',
      message: `No extractable text was found in PDF "${attachmentName}". It may be a scanned/image-only PDF or use an unsupported font encoding.`,
      httpStatus: 422,
      attachmentName,
    });
  }

  const formattedPages = pageTexts
    .map((p) => `[Page ${p.pageNumber}]\n${p.text}`)
    .join('\n\n');

  return {
    format: 'pdf',
    mimeType: 'application/pdf',
    text: formattedPages,
    byteSize: buffer.length,
    pageCount: Math.max(totalPageCount, pageTexts.length),
    warnings,
  };
}

// ============================================================================
// PLAIN TEXT & CODE FILE VALIDATION
// ============================================================================

export function validateTextOrCodeContent(
  rawText: string,
  attachmentName: string,
): ExtractedDocumentResult {
  const byteSize = Buffer.byteLength(rawText, 'utf8');
  if (byteSize > MAX_TEXT_FILE_BYTES) {
    throw new AttachmentIngestionError({
      code: 'file_too_large',
      message: `Text file "${attachmentName}" exceeds the ${Math.round(MAX_TEXT_FILE_BYTES / (1024 * 1024))} MB size limit.`,
      httpStatus: 413,
      attachmentName,
    });
  }

  if (rawText.includes('\0')) {
    throw new AttachmentIngestionError({
      code: 'unsupported_format',
      message: `File "${attachmentName}" appears to contain binary data rather than readable text.`,
      httpStatus: 400,
      attachmentName,
    });
  }

  const ext = getLowerExtension(attachmentName);
  const format: 'code' | 'text' = CODE_EXTENSIONS.has(ext) ? 'code' : 'text';
  const normalized = rawText
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');

  return {
    format,
    mimeType: format === 'code' ? 'text/plain; charset=utf-8' : 'text/plain; charset=utf-8',
    text: normalized,
    byteSize,
    warnings: [],
  };
}

// ============================================================================
// CALLER-SCOPED IN-MEMORY ATTACHMENT STORE (FOR LARGE /api/attachments/extract)
// ============================================================================

interface StoredAttachmentRecord {
  id: string;
  callerKey: string;
  createdAt: number;
  expiresAt: number;
  byteSize: number;
  normalized: NormalizedAttachment;
}

class EphemeralAttachmentStore {
  private readonly records = new Map<string, StoredAttachmentRecord>();
  private totalBytes = 0;

  private pruneExpired(now = Date.now()): void {
    for (const [id, rec] of this.records.entries()) {
      if (rec.expiresAt <= now) {
        this.totalBytes = Math.max(0, this.totalBytes - rec.byteSize);
        this.records.delete(id);
      }
    }
  }

  put(callerKey: string, normalized: NormalizedAttachment, byteSize: number): string {
    const now = Date.now();
    this.pruneExpired(now);

    // Evict oldest entries if memory or count cap would be exceeded
    while (
      this.records.size >= ATTACHMENT_STORE_MAX_ENTRIES ||
      this.totalBytes + byteSize > ATTACHMENT_STORE_MAX_TOTAL_BYTES
    ) {
      const oldestKey = this.records.keys().next().value;
      if (!oldestKey) break;
      const oldest = this.records.get(oldestKey);
      if (oldest) {
        this.totalBytes = Math.max(0, this.totalBytes - oldest.byteSize);
      }
      this.records.delete(oldestKey);
    }

    const id = crypto.randomBytes(16).toString('hex');
    this.records.set(id, {
      id,
      callerKey,
      createdAt: now,
      expiresAt: now + ATTACHMENT_STORE_TTL_MS,
      byteSize,
      normalized,
    });
    this.totalBytes += byteSize;
    return id;
  }

  getForCaller(id: string, callerKey: string): NormalizedAttachment | null {
    const now = Date.now();
    this.pruneExpired(now);
    const rec = this.records.get(id);
    if (!rec) return null;
    if (rec.callerKey !== callerKey) return null;
    return rec.normalized;
  }

  async putAsync(callerKey: string, normalized: NormalizedAttachment, byteSize: number): Promise<string> {
    return this.put(callerKey, normalized, byteSize);
  }

  async hydrateReferencesForCaller(_raws: RawAttachmentInput[], _callerKey: string): Promise<void> {
    // no-op ephemeral hydration
  }

  clearForTesting(): void {
    this.records.clear();
    this.totalBytes = 0;
  }
}

export const ephemeralAttachmentStore = new EphemeralAttachmentStore();

// ============================================================================
// UNIFIED SINGLE-ATTACHMENT & BATCH INGESTION PIPELINE
// ============================================================================

export function ingestSingleAttachment(
  raw: RawAttachmentInput,
  options?: {
    callerKey?: string;
    allowPlaceholderImages?: boolean;
  },
): {
  normalized: NormalizedAttachment;
  summary: AttachmentIngestionSummaryItem;
} {
  if (!raw || typeof raw !== 'object') {
    throw new AttachmentIngestionError({
      code: 'invalid_attachment',
      message: 'Attachment payload must be an object.',
    });
  }

  // Idempotent pass-through ONLY for objects already produced by this module in-process (unforgeable Symbol)
  if ((raw as NormalizedAttachment)[INTERNAL_NORMALIZED_ATTACHMENT] === true) {
    const already = raw as NormalizedAttachment;
    return {
      normalized: already,
      summary: summarizeNormalizedAttachment(already),
    };
  }

  // Resolve pre-extracted caller-scoped attachment handle if provided
  if (typeof raw.attachmentId === 'string' && raw.attachmentId.trim()) {
    const callerKey = options?.callerKey;
    if (!callerKey) {
      throw new AttachmentIngestionError({
        code: 'invalid_attachment',
        message: 'Attachment reference cannot be resolved without caller context.',
      });
    }
    const stored = ephemeralAttachmentStore.getForCaller(raw.attachmentId.trim(), callerKey);
    if (!stored) {
      throw new AttachmentIngestionError({
        code: 'invalid_attachment',
        message: 'Referenced attachment was not found, expired, or does not belong to this caller.',
        httpStatus: 404,
      });
    }
    return {
      normalized: stored,
      summary: {
        name: stored.name,
        kind: stored.validatedImage
          ? 'image'
          : stored.format === 'pdf' ||
              stored.format === 'docx' ||
              stored.format === 'code' ||
              stored.format === 'url'
            ? stored.format
            : 'text',
        mimeType: stored.mimeType,
        byteSize: stored.originalBytes ?? stored.validatedImage?.byteSize,
        width: stored.validatedImage?.width,
        height: stored.validatedImage?.height,
        pageCount: stored.pageCount,
        sectionCount: stored.sectionCount,
        extractedChars: stored.validatedImage ? undefined : stored.content.length,
        imageBytesDelivered: Boolean(stored.validatedImage),
        warnings: stored.extractionWarnings,
      },
    };
  }

  const rawType = raw.type === 'url' ? 'url' : 'file';
  const rawName = typeof raw.name === 'string' ? raw.name : '';
  const name =
    rawType === 'url'
      ? rawName.trim().slice(0, 300) || 'webpage'
      : sanitizeAttachmentFilename(rawName, 'attachment.txt');
  const ext = rawType === 'file' ? getLowerExtension(name) : '';

  const declaredMime =
    typeof raw.mimeType === 'string' ? raw.mimeType.trim().toLowerCase() : undefined;
  const encoding =
    typeof raw.encoding === 'string' ? raw.encoding.trim().toLowerCase() : undefined;

  const rawContent =
    typeof raw.content === 'string'
      ? raw.content
      : typeof raw.data === 'string'
        ? raw.data
        : '';

  if (rawType === 'url') {
    const validatedUrlText = validateTextOrCodeContent(rawContent, name);
    const normalized: NormalizedAttachment = {
      name,
      type: 'url',
      content: validatedUrlText.text,
      format: 'url',
      mimeType: 'text/plain; charset=utf-8',
      originalBytes: validatedUrlText.byteSize,
    };
    return {
      normalized,
      summary: {
        name,
        kind: 'url',
        mimeType: normalized.mimeType,
        byteSize: validatedUrlText.byteSize,
        extractedChars: normalized.content.length,
      },
    };
  }

  // Block dangerous executable/archive/SVG extensions early
  if (ext && BLOCKED_EXTENSIONS.has(ext)) {
    throw new AttachmentIngestionError({
      code: 'unsupported_format',
      message: `File "${name}" (${ext}) is not a supported upload format.`,
      attachmentName: name,
    });
  }

  // Reject explicit SVG/HTML-as-image declarations
  if (declaredMime === 'image/svg+xml') {
    throw new AttachmentIngestionError({
      code: 'security_rejected',
      message: `SVG image "${name}" is not permitted for image uploads. Use PNG, JPEG, WebP, or GIF.`,
      attachmentName: name,
    });
  }

  const trimmedContent = rawContent.trim();
  const isDataUrl = /^data:(?:[^;,\s]*(?:;[^,]*)?)?;base64,/i.test(trimmedContent);
  const dataUrlMime = isDataUrl
    ? DATA_URL_RE.exec(trimmedContent)?.[1]?.toLowerCase().trim() || undefined
    : undefined;
  const effectiveDeclaredMime = dataUrlMime || declaredMime;

  // Detect text-only image placeholder (e.g. "[Attached image: photo.jpg (120 KB, image/jpeg)]")
  if (
    !isDataUrl &&
    encoding !== 'base64' &&
    IMAGE_PLACEHOLDER_RE.test(trimmedContent)
  ) {
    const warning = `Image "${name}" was provided only as a text placeholder without image bytes; the model cannot visually inspect this image.`;
    if (options?.allowPlaceholderImages === false) {
      throw new AttachmentIngestionError({
        code: 'invalid_attachment',
        message: warning,
        attachmentName: name,
      });
    }
    const normalized: NormalizedAttachment = {
      name,
      type: 'file',
      content: trimmedContent,
      isImage: false,
      isPlaceholderOnly: true,
      mimeType: effectiveDeclaredMime,
      extractionWarnings: [warning],
    };
    return {
      normalized,
      summary: {
        name,
        kind: 'image_placeholder',
        mimeType: effectiveDeclaredMime,
        imageBytesDelivered: false,
        warnings: [warning],
      },
    };
  }

  // 1. IMAGE PATH: explicit isImage, image data URL, image MIME, or image file extension with base64
  const wantsImagePath =
    raw.isImage === true ||
    Boolean(effectiveDeclaredMime?.startsWith('image/')) ||
    (IMAGE_EXTENSIONS.has(ext) && (isDataUrl || encoding === 'base64'));

  if (wantsImagePath) {
    if (!trimmedContent) {
      throw new AttachmentIngestionError({
        code: 'corrupted_file',
        message: `Image "${name}" is missing image data.`,
        attachmentName: name,
      });
    }
    const decoded = parseDataUrlOrBase64(trimmedContent, MAX_IMAGE_BYTES, name);
    const validated = validateImageBuffer(decoded.buffer, {
      attachmentName: name,
      declaredMime: decoded.declaredMime ?? declaredMime,
      maxBytes: MAX_IMAGE_BYTES,
    });
    const normalized: NormalizedAttachment = {
      name,
      type: 'file',
      content: `data:${validated.mimeType};base64,${validated.base64Data}`,
      isImage: true,
      mimeType: validated.mimeType,
      format: 'image',
      validatedImage: validated,
      originalBytes: validated.byteSize,
    };
    return {
      normalized,
      summary: {
        name,
        kind: 'image',
        mimeType: validated.mimeType,
        byteSize: validated.byteSize,
        width: validated.width,
        height: validated.height,
        imageBytesDelivered: true,
      },
    };
  }

  // 2. PDF PATH
  const wantsPdfPath =
    ext === '.pdf' ||
    effectiveDeclaredMime === 'application/pdf' ||
    trimmedContent.startsWith('%PDF-');

  if (wantsPdfPath) {
    if (!trimmedContent) {
      throw new AttachmentIngestionError({
        code: 'corrupted_file',
        message: `PDF "${name}" is empty.`,
        attachmentName: name,
      });
    }
    const buffer =
      isDataUrl || encoding === 'base64'
        ? parseDataUrlOrBase64(trimmedContent, MAX_DOCUMENT_BINARY_BYTES, name).buffer
        : Buffer.from(rawContent, 'latin1');
    const extracted = extractTextFromPdfBuffer(buffer, name);
    const normalized: NormalizedAttachment = {
      name,
      type: 'file',
      content: extracted.text,
      isImage: false,
      mimeType: extracted.mimeType,
      format: 'pdf',
      pageCount: extracted.pageCount,
      originalBytes: extracted.byteSize,
      extractionWarnings: extracted.warnings,
    };
    return {
      normalized,
      summary: {
        name,
        kind: 'pdf',
        mimeType: extracted.mimeType,
        byteSize: extracted.byteSize,
        pageCount: extracted.pageCount,
        extractedChars: extracted.text.length,
        warnings: extracted.warnings.length > 0 ? extracted.warnings : undefined,
      },
    };
  }

  // 3. DOCX PATH
  const wantsDocxPath =
    ext === '.docx' ||
    effectiveDeclaredMime ===
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

  if (wantsDocxPath) {
    if (!trimmedContent) {
      throw new AttachmentIngestionError({
        code: 'corrupted_file',
        message: `DOCX "${name}" is empty.`,
        attachmentName: name,
      });
    }
    if (!isDataUrl && encoding !== 'base64') {
      throw new AttachmentIngestionError({
        code: 'corrupted_file',
        message: `DOCX "${name}" must be uploaded as base64 or a base64 data URL.`,
        attachmentName: name,
      });
    }
    const decoded = parseDataUrlOrBase64(trimmedContent, MAX_DOCUMENT_BINARY_BYTES, name);
    const extracted = extractTextFromDocxBuffer(decoded.buffer, name);
    const normalized: NormalizedAttachment = {
      name,
      type: 'file',
      content: extracted.text,
      isImage: false,
      mimeType: extracted.mimeType,
      format: 'docx',
      sectionCount: extracted.sectionCount,
      originalBytes: extracted.byteSize,
      extractionWarnings: extracted.warnings,
    };
    return {
      normalized,
      summary: {
        name,
        kind: 'docx',
        mimeType: extracted.mimeType,
        byteSize: extracted.byteSize,
        sectionCount: extracted.sectionCount,
        extractedChars: extracted.text.length,
        warnings: extracted.warnings.length > 0 ? extracted.warnings : undefined,
      },
    };
  }

  // 4. Reject unknown binary data URLs (e.g. application/octet-stream, video/*, audio/*)
  if (isDataUrl) {
    const decoded = parseDataUrlOrBase64(trimmedContent, MAX_DOCUMENT_BINARY_BYTES, name);
    // Auto-detect magic bytes for unlabeled binary uploads: PNG/JPEG/WebP/GIF, PDF, or text
    const detectedImg = detectImageSignature(decoded.buffer);
    if (detectedImg) {
      const validated = validateImageBuffer(decoded.buffer, {
        attachmentName: name,
        declaredMime: decoded.declaredMime,
        maxBytes: MAX_IMAGE_BYTES,
      });
      const normalized: NormalizedAttachment = {
        name,
        type: 'file',
        content: `data:${validated.mimeType};base64,${validated.base64Data}`,
        isImage: true,
        mimeType: validated.mimeType,
        format: 'image',
        validatedImage: validated,
        originalBytes: validated.byteSize,
      };
      return {
        normalized,
        summary: {
          name,
          kind: 'image',
          mimeType: validated.mimeType,
          byteSize: validated.byteSize,
          width: validated.width,
          height: validated.height,
          imageBytesDelivered: true,
        },
      };
    }
    if (decoded.buffer.subarray(0, 5).toString('latin1') === '%PDF-') {
      const extracted = extractTextFromPdfBuffer(decoded.buffer, name);
      const normalized: NormalizedAttachment = {
        name,
        type: 'file',
        content: extracted.text,
        isImage: false,
        mimeType: extracted.mimeType,
        format: 'pdf',
        pageCount: extracted.pageCount,
        originalBytes: extracted.byteSize,
        extractionWarnings: extracted.warnings,
      };
      return {
        normalized,
        summary: {
          name,
          kind: 'pdf',
          mimeType: extracted.mimeType,
          byteSize: extracted.byteSize,
          pageCount: extracted.pageCount,
          extractedChars: extracted.text.length,
          warnings: extracted.warnings.length > 0 ? extracted.warnings : undefined,
        },
      };
    }
    // Check if it's plain UTF-8 text inside a text/* or application/json data URL
    if (
      decoded.declaredMime &&
      (decoded.declaredMime.startsWith('text/') ||
        decoded.declaredMime === 'application/json' ||
        decoded.declaredMime === 'application/xml')
    ) {
      const asText = decoded.buffer.toString('utf8');
      const extracted = validateTextOrCodeContent(asText, name);
      const normalized: NormalizedAttachment = {
        name,
        type: 'file',
        content: extracted.text,
        isImage: false,
        mimeType: extracted.mimeType,
        format: extracted.format,
        originalBytes: extracted.byteSize,
      };
      return {
        normalized,
        summary: {
          name,
          kind: extracted.format,
          mimeType: extracted.mimeType,
          byteSize: extracted.byteSize,
          extractedChars: extracted.text.length,
        },
      };
    }
    throw new AttachmentIngestionError({
      code: 'unsupported_format',
      message: `File "${name}" (${decoded.declaredMime || 'binary'}) is not a supported image or document format.`,
      attachmentName: name,
    });
  }

  // 5. Reject unencoded image files (e.g. photo.png containing arbitrary text)
  if (IMAGE_EXTENSIONS.has(ext) && !TEXT_EXTENSIONS.has(ext) && !CODE_EXTENSIONS.has(ext)) {
    throw new AttachmentIngestionError({
      code: 'corrupted_file',
      message: `Image "${name}" must be provided as base64 image data (PNG, JPEG, WebP, or GIF).`,
      attachmentName: name,
    });
  }

  // 6. Plain text / code attachment
  const textPayload =
    encoding === 'base64'
      ? parseDataUrlOrBase64(trimmedContent, MAX_TEXT_FILE_BYTES, name).buffer.toString('utf8')
      : rawContent;
  const extracted = validateTextOrCodeContent(textPayload, name);
  const normalized: NormalizedAttachment = {
    name,
    type: 'file',
    content: extracted.text,
    isImage: false,
    mimeType: extracted.mimeType,
    format: extracted.format,
    originalBytes: extracted.byteSize,
  };
  return {
    normalized,
    summary: {
      name,
      kind: extracted.format,
      mimeType: extracted.mimeType,
      byteSize: extracted.byteSize,
      extractedChars: extracted.text.length,
    },
  };
}

/**
 * Validates and ingests all attachments for a chat request in one pass.
 * Enforces per-request attachment counts, total image byte budgets, magic-byte
 * validation, PDF/DOCX extraction, and safe error reporting.
 */
export function ingestChatAttachments(
  rawAttachments: unknown,
  options?: {
    callerKey?: string;
    allowPlaceholderImages?: boolean;
  },
): IngestedAttachmentsResult {
  if (!Array.isArray(rawAttachments) || rawAttachments.length === 0) {
    return {
      attachments: [],
      validatedImages: [],
      placeholderImageNames: [],
      extractedDocumentCount: 0,
      urlCount: 0,
      warnings: [],
      items: [],
    };
  }

  if (rawAttachments.length > MAX_ATTACHMENTS_PER_REQUEST) {
    throw new AttachmentIngestionError({
      code: 'too_many_attachments',
      message: `Too many attachments (${rawAttachments.length}). Maximum allowed per request is ${MAX_ATTACHMENTS_PER_REQUEST}.`,
      httpStatus: 400,
    });
  }

  const attachments: NormalizedAttachment[] = [];
  const validatedImages: Array<{ name: string; image: ValidatedImageData }> = [];
  const placeholderImageNames: string[] = [];
  const warnings: string[] = [];
  const items: AttachmentIngestionSummaryItem[] = [];
  let totalImageBytes = 0;
  let extractedDocumentCount = 0;
  let urlCount = 0;

  for (const raw of rawAttachments) {
    const { normalized: rawNormalized, summary } = ingestSingleAttachment(
      raw as RawAttachmentInput,
      options,
    );
    const normalized = brandNormalized(rawNormalized);

    if (normalized.validatedImage) {
      if (validatedImages.length >= MAX_IMAGES_PER_REQUEST) {
        throw new AttachmentIngestionError({
          code: 'too_many_attachments',
          message: `Too many images attached. Maximum allowed per request is ${MAX_IMAGES_PER_REQUEST}.`,
          httpStatus: 400,
          attachmentName: normalized.name,
        });
      }
      totalImageBytes += normalized.validatedImage.byteSize;
      if (totalImageBytes > MAX_TOTAL_IMAGE_BYTES) {
        throw new AttachmentIngestionError({
          code: 'file_too_large',
          message: `Total image attachment size exceeds the ${Math.round(MAX_TOTAL_IMAGE_BYTES / (1024 * 1024))} MB per-request limit.`,
          httpStatus: 413,
          attachmentName: normalized.name,
        });
      }
      validatedImages.push({ name: normalized.name, image: normalized.validatedImage });
    } else if (normalized.isPlaceholderOnly) {
      placeholderImageNames.push(normalized.name);
    } else if (normalized.type === 'url') {
      urlCount += 1;
    } else {
      extractedDocumentCount += 1;
    }

    if (normalized.extractionWarnings?.length) {
      warnings.push(...normalized.extractionWarnings);
    }

    attachments.push(normalized);
    items.push(summary);
  }

  return {
    attachments,
    validatedImages,
    placeholderImageNames,
    extractedDocumentCount,
    urlCount,
    warnings,
    items,
  };
}
