import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Request } from 'express';
import {
  ALLOWED_PROFILE_PHOTO_MIMES,
  MAX_PROFILE_PHOTO_BYTES,
  type AllowedProfilePhotoMime,
} from '../../shared/profileRules.ts';

export interface ProfilePhotoStorageStatus {
  backend: 'local-disk';
  configuredViaEnv: boolean;
  directoryHint: string;
  persistentWarning: string | null;
}

export interface StoredPhotoResult {
  storageKey: string;
  mimeType: AllowedProfilePhotoMime;
  sizeBytes: number;
}

export interface IProfilePhotoStorage {
  getStatus(): ProfilePhotoStorageStatus;
  save(userId: string, buffer: Buffer, mimeType: AllowedProfilePhotoMime): Promise<StoredPhotoResult>;
  read(storageKey: string): Promise<Buffer | null>;
  remove(storageKey: string): Promise<void>;
}

const MIME_TO_EXT: Record<AllowedProfilePhotoMime, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

const SAFE_KEY_REGEX = /^[a-zA-Z0-9_-]{3,80}\.(jpg|png|webp)$/;

/**
 * Inspects actual image file magic bytes rather than trusting file extension or MIME header.
 */
export function detectImageMimeFromMagicBytes(buf: Buffer): AllowedProfilePhotoMime | null {
  if (!buf || buf.length < 12) return null;

  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }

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

export function normalizeDeclaredImageMime(raw: string | undefined): string {
  const clean = (raw ?? '').split(';')[0].trim().toLowerCase();
  if (clean === 'image/jpg') return 'image/jpeg';
  return clean;
}

export function validateUploadedPhotoBuffer(
  buffer: Buffer,
  declaredMime?: string,
): { ok: true; mimeType: AllowedProfilePhotoMime } | { ok: false; status: number; error: string } {
  if (!buffer || buffer.length === 0) {
    return { ok: false, status: 400, error: 'Please select an image file to upload.' };
  }
  if (buffer.length > MAX_PROFILE_PHOTO_BYTES) {
    return {
      ok: false,
      status: 413,
      error: 'Profile photo exceeds the 5 MB maximum upload size.',
    };
  }

  const detected = detectImageMimeFromMagicBytes(buffer);
  if (!detected) {
    return {
      ok: false,
      status: 400,
      error: 'Invalid image file. Only genuine JPG, JPEG, PNG, or WebP images are permitted.',
    };
  }

  const normalizedDeclared = normalizeDeclaredImageMime(declaredMime);
  if (
    normalizedDeclared &&
    normalizedDeclared !== 'application/octet-stream' &&
    !(ALLOWED_PROFILE_PHOTO_MIMES as readonly string[]).includes(normalizedDeclared)
  ) {
    return {
      ok: false,
      status: 400,
      error: 'Unsupported file type. Only JPG, JPEG, PNG, and WebP images are allowed.',
    };
  }
  if (
    normalizedDeclared &&
    normalizedDeclared !== 'application/octet-stream' &&
    normalizedDeclared !== detected
  ) {
    return {
      ok: false,
      status: 400,
      error: 'Uploaded file content does not match the declared image format.',
    };
  }

  return { ok: true, mimeType: detected };
}

export function isValidStorageKey(key: string): boolean {
  return SAFE_KEY_REGEX.test(key);
}

export class LocalDiskProfilePhotoStorage implements IProfilePhotoStorage {
  private baseDir: string;
  private configuredViaEnv: boolean;

  constructor(overrideDir?: string) {
    const envDir = process.env['PROFILE_PHOTO_STORAGE_DIR']?.trim();
    this.configuredViaEnv = Boolean(overrideDir || envDir);
    this.baseDir = path.resolve(
      overrideDir || envDir || path.resolve(process.cwd(), 'data/uploads/profile-photos'),
    );
  }

  getStatus(): ProfilePhotoStorageStatus {
    return {
      backend: 'local-disk',
      configuredViaEnv: this.configuredViaEnv,
      directoryHint: this.configuredViaEnv ? 'Configured persistent volume' : 'Local container disk',
      persistentWarning: this.configuredViaEnv
        ? null
        : 'Profile photos are stored on the local server disk. For multi-instance or ephemeral container deployments, mount a persistent volume via PROFILE_PHOTO_STORAGE_DIR or connect object storage.',
    };
  }

  private resolveSafePath(storageKey: string): string {
    if (!isValidStorageKey(storageKey)) {
      throw new Error('Invalid profile photo storage key.');
    }
    const resolved = path.resolve(this.baseDir, storageKey);
    const boundary = this.baseDir.endsWith(path.sep) ? this.baseDir : `${this.baseDir}${path.sep}`;
    if (!resolved.startsWith(boundary)) {
      throw new Error('Forbidden storage path outside profile photo directory.');
    }
    return resolved;
  }

  async save(
    userId: string,
    buffer: Buffer,
    mimeType: AllowedProfilePhotoMime,
  ): Promise<StoredPhotoResult> {
    const safeUserPrefix = userId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24) || 'usr';
    const ext = MIME_TO_EXT[mimeType];
    const storageKey = `${safeUserPrefix}_${crypto.randomUUID().replace(/-/g, '')}.${ext}`;
    const targetPath = this.resolveSafePath(storageKey);

    await fs.mkdir(this.baseDir, { recursive: true, mode: 0o750 });
    await fs.writeFile(targetPath, buffer, { mode: 0o640 });

    return {
      storageKey,
      mimeType,
      sizeBytes: buffer.length,
    };
  }

  async read(storageKey: string): Promise<Buffer | null> {
    try {
      const targetPath = this.resolveSafePath(storageKey);
      return await fs.readFile(targetPath);
    } catch {
      return null;
    }
  }

  async remove(storageKey: string): Promise<void> {
    if (!isValidStorageKey(storageKey)) return;
    try {
      const targetPath = this.resolveSafePath(storageKey);
      await fs.unlink(targetPath);
    } catch {
      // File may already be missing on ephemeral restarts
    }
  }
}

let activePhotoStorage: IProfilePhotoStorage | null = null;

export function getProfilePhotoStorage(): IProfilePhotoStorage {
  if (!activePhotoStorage) {
    activePhotoStorage = new LocalDiskProfilePhotoStorage();
  }
  return activePhotoStorage;
}

export function setProfilePhotoStorageForTesting(storage: IProfilePhotoStorage | null): void {
  activePhotoStorage = storage;
}

const MAX_RAW_REQUEST_BYTES = MAX_PROFILE_PHOTO_BYTES + 128 * 1024; // 5 MB + multipart overhead

function readRequestStreamBounded(req: Request, maxBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      req.pause();
      reject(err);
    };

    req.on('data', (chunk: Buffer | string) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > maxBytes) {
        const err = new Error('Profile photo exceeds the 5 MB maximum upload size.');
        (err as Error & { statusCode?: number }).statusCode = 413;
        fail(err);
        return;
      }
      chunks.push(buf);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks, total));
    });

    req.on('error', (err) => fail(err));
  });
}

function parseMultipartSingleFile(
  body: Buffer,
  boundary: string,
): { buffer: Buffer; declaredMime: string } | null {
  const delimiter = Buffer.from(`--${boundary}`);
  const headerSep = Buffer.from('\r\n\r\n');
  let pos = body.indexOf(delimiter);

  while (pos !== -1) {
    pos += delimiter.length;
    // Check closing "--"
    if (body[pos] === 0x2d && body[pos + 1] === 0x2d) {
      break;
    }
    if (body[pos] === 0x0d && body[pos + 1] === 0x0a) {
      pos += 2;
    }
    const nextPos = body.indexOf(delimiter, pos);
    if (nextPos === -1) break;

    const part = body.subarray(pos, nextPos);
    const sepIdx = part.indexOf(headerSep);
    if (sepIdx !== -1) {
      const headersRaw = part.subarray(0, sepIdx).toString('utf8');
      let content = part.subarray(sepIdx + 4);
      // Trim trailing CRLF before boundary
      if (content.length >= 2 && content[content.length - 2] === 0x0d && content[content.length - 1] === 0x0a) {
        content = content.subarray(0, content.length - 2);
      }

      if (/content-disposition:[^\r\n]*filename=/i.test(headersRaw)) {
        const ctMatch = /content-type:\s*([^\r\n;]+)/i.exec(headersRaw);
        return {
          buffer: Buffer.from(content),
          declaredMime: ctMatch ? ctMatch[1].trim().toLowerCase() : '',
        };
      }
    }
    pos = nextPos;
  }

  return null;
}

export async function extractUploadedPhotoFromRequest(
  req: Request,
): Promise<{ ok: true; buffer: Buffer; mimeType: AllowedProfilePhotoMime } | { ok: false; status: number; error: string }> {
  const contentType = String(req.headers['content-type'] ?? '');
  const contentLength = Number(req.headers['content-length'] ?? 0);
  if (Number.isFinite(contentLength) && contentLength > MAX_RAW_REQUEST_BYTES) {
    return { ok: false, status: 413, error: 'Profile photo exceeds the 5 MB maximum upload size.' };
  }

  let rawBody: Buffer;
  try {
    rawBody = await readRequestStreamBounded(req, MAX_RAW_REQUEST_BYTES);
  } catch (err) {
    const status = (err as Error & { statusCode?: number })?.statusCode ?? 400;
    return {
      ok: false,
      status,
      error: err instanceof Error ? err.message : 'Unable to read uploaded file.',
    };
  }

  let fileBuffer: Buffer;
  let declaredMime = '';

  if (/^multipart\/form-data/i.test(contentType)) {
    const boundaryMatch = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType);
    const boundary = boundaryMatch?.[1] || boundaryMatch?.[2];
    if (!boundary) {
      return { ok: false, status: 400, error: 'Malformed multipart upload boundary.' };
    }
    const extracted = parseMultipartSingleFile(rawBody, boundary);
    if (!extracted) {
      return { ok: false, status: 400, error: 'No image file field found in upload payload.' };
    }
    fileBuffer = extracted.buffer;
    declaredMime = extracted.declaredMime;
  } else {
    fileBuffer = rawBody;
    declaredMime = normalizeDeclaredImageMime(contentType);
  }

  const validated = validateUploadedPhotoBuffer(fileBuffer, declaredMime);
  if (!validated.ok) {
    return validated;
  }
  return { ok: true, buffer: fileBuffer, mimeType: validated.mimeType };
}
