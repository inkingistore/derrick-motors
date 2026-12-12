import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

const MEDIA_ROOT = path.resolve(process.cwd(), 'data', 'whatsapp-media');

const ALLOWED = {
  image: new Set(['image/jpeg', 'image/png', 'image/webp']),
  document: new Set([
    'application/pdf',
    'text/plain',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ]),
  audio: new Set(['audio/ogg', 'audio/mpeg', 'audio/mp4', 'audio/aac', 'audio/amr', 'audio/opus', 'audio/webm']),
} as const;

export type SupportedMediaKind = keyof typeof ALLOWED;

const MAX_BYTES: Record<SupportedMediaKind, number> = {
  image: 5 * 1024 * 1024,
  document: 16 * 1024 * 1024,
  audio: 16 * 1024 * 1024,
};

export function mediaRoot() {
  return MEDIA_ROOT;
}

export function isAllowedMime(kind: SupportedMediaKind, mimeType: string) {
  const normalized = String(mimeType || '').toLowerCase().split(';')[0].trim();
  return (ALLOWED[kind] as Set<string>).has(normalized);
}

export function maxBytesFor(kind: SupportedMediaKind) {
  return MAX_BYTES[kind];
}

export function detectMediaKind(mimeType: string, filename?: string | null): SupportedMediaKind | null {
  const mime = String(mimeType || '').toLowerCase().split(';')[0].trim();
  if ((ALLOWED.image as Set<string>).has(mime)) return 'image';
  if ((ALLOWED.audio as Set<string>).has(mime)) return 'audio';
  if ((ALLOWED.document as Set<string>).has(mime)) return 'document';
  const ext = String(filename || '').toLowerCase().split('.').pop() || '';
  if (['jpg', 'jpeg', 'png', 'webp'].includes(ext)) return 'image';
  if (['pdf', 'txt', 'doc', 'docx', 'xls', 'xlsx'].includes(ext)) return 'document';
  if (['ogg', 'opus', 'mp3', 'm4a', 'aac', 'amr', 'webm'].includes(ext)) return 'audio';
  return null;
}

export function extensionForMime(mimeType: string, filename?: string | null) {
  const safeName = String(filename || '').trim();
  const fromName = safeName.match(/\.([a-z0-9]{1,8})$/i)?.[1]?.toLowerCase();
  if (fromName) return fromName;
  const mime = String(mimeType || '').toLowerCase();
  if (mime.includes('jpeg') || mime.includes('jpg')) return 'jpg';
  if (mime.includes('png')) return 'png';
  if (mime.includes('webp')) return 'webp';
  if (mime.includes('pdf')) return 'pdf';
  if (mime.includes('ogg') || mime.includes('opus')) return 'ogg';
  if (mime.includes('mpeg') || mime.includes('mp3')) return 'mp3';
  if (mime.includes('mp4') || mime.includes('m4a')) return 'm4a';
  if (mime.includes('aac')) return 'aac';
  if (mime.includes('amr')) return 'amr';
  if (mime.includes('webm')) return 'webm';
  if (mime.includes('plain')) return 'txt';
  if (mime.includes('wordprocessingml')) return 'docx';
  if (mime.includes('spreadsheetml')) return 'xlsx';
  if (mime.includes('msword')) return 'doc';
  if (mime.includes('ms-excel')) return 'xls';
  return 'bin';
}

function safeNamePart(value: string) {
  return String(value || '').replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 80) || 'file';
}

export async function storeMediaBuffer(input: {
  conversationId: number;
  messageKey: string;
  buffer: Buffer;
  mimeType: string;
  filename?: string | null;
}) {
  const dir = path.join(MEDIA_ROOT, String(input.conversationId));
  await fs.mkdir(dir, { recursive: true });
  const ext = extensionForMime(input.mimeType, input.filename);
  const base = safeNamePart(input.messageKey);
  const name = `${base}.${ext}`;
  const abs = path.join(dir, name);
  await fs.writeFile(abs, input.buffer);
  const rel = path.relative(MEDIA_ROOT, abs).replace(/\\/g, '/');
  const sha256 = crypto.createHash('sha256').update(input.buffer).digest('hex');
  return { storagePath: rel, sha256, size: input.buffer.length, absolutePath: abs };
}

export async function readStoredMedia(storagePath: string) {
  const rel = String(storagePath || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!rel || rel.includes('..')) throw new Error('Invalid media path');
  const abs = path.resolve(MEDIA_ROOT, rel);
  const root = path.resolve(MEDIA_ROOT);
  if (!abs.startsWith(root + path.sep) && abs !== root) throw new Error('Invalid media path');
  const buffer = await fs.readFile(abs);
  return { absolutePath: abs, buffer };
}

export function validateOutboundMedia(input: { kind: SupportedMediaKind; mimeType: string; size: number; filename?: string | null }) {
  const mime = String(input.mimeType || '').toLowerCase().split(';')[0].trim();
  if (!isAllowedMime(input.kind, mime)) {
    return { ok: false as const, error: `Unsupported ${input.kind} type: ${mime || 'unknown'}` };
  }
  if (!Number.isFinite(input.size) || input.size <= 0) return { ok: false as const, error: 'Invalid file size' };
  const max = maxBytesFor(input.kind);
  if (input.size > max) return { ok: false as const, error: `File is too large. Max ${Math.floor(max / (1024 * 1024))}MB` };
  const name = String(input.filename || '').trim();
  if (name.length > 160) return { ok: false as const, error: 'Filename is too long' };
  return { ok: true as const, mime, size: input.size };
}
