import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

export class MediaStorageUnavailableError extends Error {
  status = 503 as const;
  httpStatus = 503 as const;
  code = 'MEDIA_STORAGE_UNAVAILABLE' as const;
}

const MEDIA_CACHE_DIR = path.resolve(process.cwd(), '.ultron-media-cache');
const MAX_SINGLE_ASSET_BYTES = 45 * 1024 * 1024; // 45 MB
const MAX_CACHED_FILES = 120;
const MAX_TOTAL_CACHE_BYTES = 200 * 1024 * 1024; // 200 MB

const MIME_TO_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'video/mp4': 'mp4',
};

const EXT_TO_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  mp4: 'video/mp4',
};

const ASSET_ID_REGEX = /^[a-f0-9]{32}\.(png|jpg|jpeg|webp|mp4)$/;

interface MediaAssetMetadata {
  ownerKey?: string;
  mimeType: string;
  createdAt: number;
}

let activePrunePromise: Promise<void> | null = null;

async function ensureCacheDir(): Promise<void> {
  await fs.mkdir(MEDIA_CACHE_DIR, { recursive: true, mode: 0o700 });
  try {
    await fs.chmod(MEDIA_CACHE_DIR, 0o700);
  } catch {
    // Best-effort permission hardening on platforms that support POSIX modes
  }
}

function getMetadataPath(assetId: string): string {
  return path.resolve(MEDIA_CACHE_DIR, `${assetId}.meta.json`);
}

async function runPruneCache(): Promise<void> {
  try {
    await ensureCacheDir();
    const names = await fs.readdir(MEDIA_CACHE_DIR);
    const entries: { assetId: string; fullPath: string; size: number; mtimeMs: number }[] = [];
    let totalBytes = 0;

    for (const name of names) {
      if (!ASSET_ID_REGEX.test(name)) continue;
      const fullPath = path.resolve(MEDIA_CACHE_DIR, name);
      if (!fullPath.startsWith(MEDIA_CACHE_DIR + path.sep)) continue;
      try {
        const stat = await fs.stat(fullPath);
        if (stat.isFile()) {
          entries.push({ assetId: name, fullPath, size: stat.size, mtimeMs: stat.mtimeMs });
          totalBytes += stat.size;
        }
      } catch {
        // ignore transient stat failure
      }
    }

    if (entries.length <= MAX_CACHED_FILES && totalBytes <= MAX_TOTAL_CACHE_BYTES) {
      return;
    }

    // Oldest files first
    entries.sort((a, b) => a.mtimeMs - b.mtimeMs);
    let remainingCount = entries.length;
    for (const entry of entries) {
      if (remainingCount <= MAX_CACHED_FILES && totalBytes <= MAX_TOTAL_CACHE_BYTES) {
        break;
      }
      try {
        await fs.unlink(entry.fullPath);
        totalBytes -= entry.size;
        remainingCount -= 1;
      } catch {
        // ignore unlink errors
      }
      try {
        await fs.unlink(getMetadataPath(entry.assetId));
      } catch {
        // ignore missing sidecar
      }
    }
  } catch {
    // Non-fatal cache pruning error
  }
}

function schedulePruneCache(): Promise<void> {
  if (!activePrunePromise) {
    activePrunePromise = runPruneCache().finally(() => {
      activePrunePromise = null;
    });
  }
  return activePrunePromise;
}

async function writeAtomicFile(targetPath: string, data: Buffer | string): Promise<void> {
  const tempPath = `${targetPath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  await fs.writeFile(tempPath, data, { mode: 0o600 });
  try {
    await fs.rename(tempPath, targetPath);
  } catch (err) {
    try {
      await fs.unlink(tempPath);
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}

export interface StoredMediaAsset {
  assetId: string;
  url: string;
  mimeType: string;
  ext: string;
  bytes: number;
  ownerKey?: string;
}

export async function saveMediaBuffer(
  buffer: Buffer,
  rawMimeType: string,
  ownerKey?: string,
): Promise<StoredMediaAsset> {
  if (
    process.env.VERCEL === '1' ||
    process.env.VERCEL === 'true' ||
    Boolean(process.env.VERCEL_URL)
  ) {
    throw new MediaStorageUnavailableError(
      'Media binary storage cache is unavailable on serverless Vercel runtime.',
    );
  }
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new Error('Generated media buffer was empty.');
  }
  if (buffer.length > MAX_SINGLE_ASSET_BYTES) {
    throw new Error('Generated media exceeded maximum asset size limit.');
  }

  const normalizedMime = rawMimeType.split(';')[0].trim().toLowerCase();
  const ext = MIME_TO_EXT[normalizedMime] || (normalizedMime.startsWith('video/') ? 'mp4' : 'png');
  const safeMime = EXT_TO_MIME[ext] || 'application/octet-stream';

  await ensureCacheDir();
  const token = crypto.randomBytes(16).toString('hex');
  const assetId = `${token}.${ext}`;
  const targetPath = path.resolve(MEDIA_CACHE_DIR, assetId);

  if (!targetPath.startsWith(MEDIA_CACHE_DIR + path.sep)) {
    throw new Error('Invalid media cache target path.');
  }

  await writeAtomicFile(targetPath, buffer);

  const cleanOwnerKey = typeof ownerKey === 'string' && ownerKey.trim() ? ownerKey.trim() : undefined;
  const meta: MediaAssetMetadata = {
    ...(cleanOwnerKey ? { ownerKey: cleanOwnerKey } : {}),
    mimeType: safeMime,
    createdAt: Date.now(),
  };
  try {
    await writeAtomicFile(getMetadataPath(assetId), JSON.stringify(meta));
  } catch (err) {
    try {
      await fs.unlink(targetPath);
    } catch {
      // Ignore cleanup error
    }
    throw err;
  }

  // Run serialized pruning without blocking caller unnecessarily
  void schedulePruneCache();

  return {
    assetId,
    url: `/api/media/assets/${assetId}`,
    mimeType: safeMime,
    ext,
    bytes: buffer.length,
    ...(cleanOwnerKey ? { ownerKey: cleanOwnerKey } : {}),
  };
}

export interface ResolvedMediaAsset {
  assetId: string;
  filePath: string;
  mimeType: string;
  ext: string;
  size: number;
  ownerKey?: string;
  metadataStatus?: 'valid' | 'missing' | 'corrupted';
}

export async function resolveMediaAssetPath(
  rawAssetId: string,
): Promise<ResolvedMediaAsset | null> {
  if (typeof rawAssetId !== 'string') return null;
  const assetId = rawAssetId.trim().toLowerCase();
  if (!ASSET_ID_REGEX.test(assetId)) return null;

  await ensureCacheDir();
  const filePath = path.resolve(MEDIA_CACHE_DIR, assetId);
  if (!filePath.startsWith(MEDIA_CACHE_DIR + path.sep)) {
    return null;
  }

  try {
    const stat = await fs.stat(filePath);
    if (!stat.isFile()) return null;
    const ext = assetId.split('.').pop() || 'png';
    const mimeType = EXT_TO_MIME[ext];
    if (!mimeType) return null;

    let ownerKey: string | undefined;
    let metadataStatus: 'valid' | 'missing' | 'corrupted' = 'missing';
    try {
      const metaRaw = await fs.readFile(getMetadataPath(assetId), 'utf8');
      const parsed = JSON.parse(metaRaw) as Partial<MediaAssetMetadata>;
      if (parsed && typeof parsed === 'object' && typeof parsed.ownerKey === 'string' && parsed.ownerKey.trim()) {
        ownerKey = parsed.ownerKey.trim();
        metadataStatus = 'valid';
      } else {
        metadataStatus = 'corrupted';
      }
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      metadataStatus = code === 'ENOENT' ? 'missing' : 'corrupted';
    }

    return {
      assetId,
      filePath,
      mimeType,
      ext,
      size: stat.size,
      metadataStatus,
      ...(ownerKey ? { ownerKey } : {}),
    };
  } catch {
    return null;
  }
}
