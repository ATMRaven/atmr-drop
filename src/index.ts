import { CreateDropRequest, DropMetadata, Env, FileEntry, WebRTCSignal, SystemStatusResponse } from './types';
import { parseRangeHeader } from './range';
import {
  ChunkValidationError,
  PayloadTooLargeError,
  deleteSanityAssets,
  getSanityConfig,
  uploadBufferToSanity,
  uploadStreamToSanity,
} from './sanity';
import {
  buildB2ChunkKey,
  deleteB2Objects,
  fetchB2Object,
  getB2Config,
  headB2Object,
  presignB2PutUrl,
  uploadBufferToB2,
  uploadStreamToB2,
} from './b2';

// Compile-time only: fails tsc if FixedLengthStream resolves to `any`. Emits no JS.
type IsAny<T> = 0 extends 1 & T ? true : false;
type AssertFalse<T extends false> = T;
export type _FixedLengthStreamNotAny = AssertFalse<IsAny<typeof FixedLengthStream>>;

// Single source of truth for backend version
const APP_VERSION = '2.8.0';

// Storage thresholds & limits
const MAX_CHUNK_SIZE = 24 * 1024 * 1024; // 24 MiB (25,165,824 bytes) server-enforced chunk ceiling
const D1_INLINE_THRESHOLD_BYTES = 128 * 1024; // 128 KiB threshold for direct D1 inlining; larger files stream to Sanity CDN
const BURN_GRACE_PERIOD_MS = 120_000;

// CORS response helper
const corsHeaders: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
  'Access-Control-Allow-Headers':
    'Content-Type, Authorization, X-API-Key, X-Requested-With, X-Deploy-Key, X-App-Version, Range, If-None-Match, X-Upload-Token, X-Download-Token',
  'Access-Control-Expose-Headers': 'Content-Range, Accept-Ranges, Content-Length, ETag, X-Source',
  'Access-Control-Max-Age': '86400',
};

// OWASP Security Headers helper
const securityHeaders: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(self), microphone=(self), geolocation=()',
};

function jsonResponse(data: any, status = 200, extraHeaders: Record<string, string> = {}): Response {
  const defaultCache: Record<string, string> = status >= 400 ? { 'Cache-Control': 'no-store' } : {};
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...corsHeaders,
      ...securityHeaders,
      ...defaultCache,
      ...extraHeaders,
    },
  });
}

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (const b of bytes) out += b.toString(16).padStart(2, '0');
  return out;
}

function hexToBytes(hex: string): Uint8Array | null {
  if (!/^[0-9a-f]{64}$/.test(hex)) return null;
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

async function sha256(input: string | ArrayBuffer | Uint8Array): Promise<Uint8Array> {
  const data = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  return new Uint8Array(await crypto.subtle.digest('SHA-256', data));
}

async function issueUploadToken(): Promise<{ token: string; hash: string }> {
  const raw = crypto.getRandomValues(new Uint8Array(32));
  const token = btoa(String.fromCharCode(...raw))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
  return { token, hash: bytesToHex(await sha256(token)) };
}

function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

async function verifyUploadToken(request: Request, drop: DropMetadata): Promise<boolean> {
  const presented = request.headers.get('x-upload-token');
  if (!presented || presented.length > 128 || !drop.uploadTokenHash) return false;
  const expected = hexToBytes(drop.uploadTokenHash);
  if (!expected) return false;
  return timingSafeEqual(await sha256(presented), expected);
}

function generateDownloadToken(): string {
  const buf = new Uint8Array(32);
  crypto.getRandomValues(buf);
  return bytesToHex(buf);
}

async function verifyDownloadToken(request: Request, drop: DropMetadata): Promise<boolean> {
  const presented =
    request.headers.get('x-download-token') ?? new URL(request.url).searchParams.get('dt');
  if (!presented || !/^[0-9a-f]{64}$/.test(presented) || !drop.downloadTokenHash) return false;
  const expected = hexToBytes(drop.downloadTokenHash);
  if (!expected) return false;
  return timingSafeEqual(await sha256(presented), expected);
}

// Single choke point for anything returned to clients
function toPublicDrop(drop: DropMetadata) {
  const {
    uploadTokenHash: _u,
    storageId: _s,
    downloadTokenHash: _d,
    files,
    ...rest
  } = drop;
  return {
    ...rest,
    files: (files ?? []).map(({ inlineDataBase64: _i, ...f }) => f),
  };
}

function toWellFormedName(s: string): string {
  return s.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '\uFFFD');
}

const SAFE_CONTENT_TYPE = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/i;
const INLINE_SAFE_TYPE =
  /^(image\/(png|jpeg|gif|webp|avif)|video\/(mp4|webm)|audio\/(mpeg|ogg|wav|webm)|application\/pdf|text\/plain)$/i;

function sanitizeContentType(type: string | undefined): string {
  return type && type.length <= 127 && SAFE_CONTENT_TYPE.test(type) ? type : 'application/octet-stream';
}

const STORAGE_ID_RE = /^[0-9a-f]{32}$/;
const FILE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export class MissingStorageIdError extends Error {
  constructor(code: string) {
    super(`Invariant violation: Drop ${code} missing mandatory 128-bit storageId`);
    this.name = 'MissingStorageIdError';
  }
}

function generatePin(length = 4): string {
  const chars = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const limit = 256 - (256 % chars.length); // 252 for 36 chars
  let pin = '';
  while (pin.length < length) {
    const bytes = new Uint8Array(length * 2);
    crypto.getRandomValues(bytes);
    for (let i = 0; i < bytes.length && pin.length < length; i++) {
      if (bytes[i] < limit) {
        pin += chars[bytes[i] % chars.length];
      }
    }
  }
  return pin;
}

function generateId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return 'f_' + bytesToHex(bytes);
}

function base64ToUint8Array(base64: string): Uint8Array {
  let cleanBase64 = base64.includes(',') ? base64.split(',')[1] : base64;
  cleanBase64 = cleanBase64.replace(/-/g, '+').replace(/_/g, '/').trim();
  while (cleanBase64.length % 4) cleanBase64 += '=';
  const binaryString = atob(cleanBase64);
  const bytes = new Uint8Array(binaryString.length);
  for (let i = 0; i < binaryString.length; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }
  return bytes;
}

function uint8ArrayToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, Math.min(bytes.byteLength, i + chunkSize)));
  }
  return btoa(binary);
}

function evictOldest<K, V>(map: Map<K, V>, cap: number) {
  if (map.size <= cap) return;
  const excess = map.size - cap;
  let removed = 0;
  for (const k of map.keys()) {
    map.delete(k);
    if (++removed >= excess) break;
  }
}

const dropCreationLimiter = new Map<string, { count: number; resetAt: number }>();
function isDropRateLimited(ip: string, maxPerMin = 30): boolean {
  const now = Date.now();
  const record = dropCreationLimiter.get(ip);
  if (!record || now > record.resetAt) {
    dropCreationLimiter.set(ip, { count: 1, resetAt: now + 60000 });
    evictOldest(dropCreationLimiter, 1000);
    return false;
  }
  if (record.count >= maxPerMin) return true;
  record.count++;
  return false;
}

const pinFailureLimiter = new Map<string, { count: number; resetAt: number }>();
function recordPinFailure(ip: string): boolean {
  const now = Date.now();
  const record = pinFailureLimiter.get(ip);
  if (!record || now > record.resetAt) {
    pinFailureLimiter.set(ip, { count: 1, resetAt: now + 60000 });
    evictOldest(pinFailureLimiter, 1000);
    return false;
  }
  record.count++;
  return record.count >= 30;
}

function isPinLookupBlocked(ip: string): boolean {
  const now = Date.now();
  const record = pinFailureLimiter.get(ip);
  if (!record) return false;
  if (now > record.resetAt) {
    pinFailureLimiter.delete(ip);
    return false;
  }
  return record.count >= 30;
}

function sanitizePath(rawPath?: string): string {
  if (!rawPath) return '';
  return rawPath
    .replace(/\\/g, '/')
    .replace(/\.\./g, '')
    .replace(/^\/+/, '')
    .replace(/[\x00-\x1f\x7f]/g, '')
    .slice(0, 500);
}

function sanitizeName(rawName?: string): string {
  if (!rawName) return 'unnamed_file';
  return rawName.replace(/[\x00-\x1f\x7f]/g, '').slice(0, 255);
}

let cachedVersionMeta: { data: any; expiry: number } | null = null;
let lastLazyCleanupAt = 0;

// --- D1 QUOTA & TELEMETRY COUNTERS ---
async function recordQuotaMetrics(
  env: Env,
  deltas: {
    rowsWritten?: number;
    rowsRead?: number;
    sanityUploads?: number;
    sanityBytesStored?: number;
    sanityDeletes?: number;
  }
) {
  try {
    const today = new Date().toISOString().slice(0, 10);
    await env.DB.prepare(
      `INSERT INTO daily_quota (date, rows_written, rows_read, sanity_uploads, sanity_bytes_stored, sanity_deletes)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(date) DO UPDATE SET
         rows_written = rows_written + excluded.rows_written,
         rows_read = rows_read + excluded.rows_read,
         sanity_uploads = sanity_uploads + excluded.sanity_uploads,
         sanity_bytes_stored = sanity_bytes_stored + excluded.sanity_bytes_stored,
         sanity_deletes = sanity_deletes + excluded.sanity_deletes`
    )
      .bind(
        today,
        deltas.rowsWritten || 0,
        deltas.rowsRead || 0,
        deltas.sanityUploads || 0,
        deltas.sanityBytesStored || 0,
        deltas.sanityDeletes || 0
      )
      .run();
  } catch (err) {
    console.warn('recordQuotaMetrics warning:', err);
  }
}

// --- D1 DROP ROW MAPPER ---
interface DropRow {
  code: string;
  storage_id: string;
  created_at: number;
  expires_at: number;
  ttl_seconds: number;
  burn_after_read: number;
  retrieved_count: number;
  picked_up_at: number | null;
  burned: number;
  burn_at: number | null;
  text: string | null;
  text_type: string;
  is_encrypted: number;
  creator: string;
  upload_token_hash: string;
  download_token_hash: string | null;
  files_json: string;
}

function rowToDrop(row: DropRow): DropMetadata {
  let files: FileEntry[] = [];
  try {
    files = JSON.parse(row.files_json || '[]');
  } catch (_) {}
  return {
    code: row.code,
    storageId: row.storage_id,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    ttlSeconds: row.ttl_seconds,
    burnAfterRead: row.burn_after_read === 1,
    retrievedCount: row.retrieved_count || 0,
    pickedUp: Boolean(row.picked_up_at) || (row.retrieved_count || 0) > 0,
    pickedUpAt: row.picked_up_at ?? undefined,
    burned: row.burned === 1,
    burnAt: row.burn_at ?? undefined,
    text: row.text ?? undefined,
    textType: row.text_type || 'plain',
    isEncrypted: row.is_encrypted === 1,
    creator: row.creator || 'atmr',
    uploadTokenHash: row.upload_token_hash,
    downloadTokenHash: row.download_token_hash ?? undefined,
    files,
  };
}

function isDropExpired(drop: DropMetadata, now = Date.now()): boolean {
  if (drop.burned) {
    return Boolean(drop.burnAt && drop.burnAt <= now);
  }
  return drop.expiresAt <= now;
}

// --- AUTOMATIC EXPIRY & STORAGE ASSET GARBAGE COLLECTOR (B2 + SANITY) ---
async function purgeDropsByList(env: Env, targets: Array<{ code: string; storage_id: string }>): Promise<number> {
  if (targets.length === 0) return 0;

  const storageIds = targets.map((t) => t.storage_id).filter(Boolean);
  const assetIds: string[] = [];
  const b2Keys: string[] = [];

  if (storageIds.length > 0) {
    const placeholders = storageIds.map(() => '?').join(',');
    const assetRows = await env.DB.prepare(
      `SELECT sanity_asset_id, b2_key FROM file_chunks WHERE storage_id IN (${placeholders}) AND (sanity_asset_id IS NOT NULL OR b2_key IS NOT NULL)`
    )
      .bind(...storageIds)
      .all<{ sanity_asset_id: string | null; b2_key: string | null }>();

    for (const r of assetRows.results || []) {
      if (r.sanity_asset_id) assetIds.push(r.sanity_asset_id);
      if (r.b2_key) b2Keys.push(r.b2_key);
    }
  }

  let deletedAssets = 0;
  let deletedB2 = 0;
  if (assetIds.length > 0 || b2Keys.length > 0) {
    [deletedAssets, deletedB2] = await Promise.all([
      assetIds.length > 0 ? deleteSanityAssets(env, assetIds) : Promise.resolve(0),
      b2Keys.length > 0 ? deleteB2Objects(env, b2Keys) : Promise.resolve(0),
    ]);
  }

  const stmts: D1PreparedStatement[] = [];
  for (const t of targets) {
    stmts.push(env.DB.prepare('DELETE FROM file_chunks WHERE storage_id = ?').bind(t.storage_id));
    stmts.push(env.DB.prepare('DELETE FROM file_meta WHERE storage_id = ?').bind(t.storage_id));
    stmts.push(env.DB.prepare('DELETE FROM webrtc_signals WHERE code = ?').bind(t.code));
    stmts.push(env.DB.prepare('DELETE FROM drops WHERE code = ?').bind(t.code));
  }

  if (stmts.length > 0) {
    await env.DB.batch(stmts);
  }

  if (deletedAssets > 0 || deletedB2 > 0 || targets.length > 0) {
    await recordQuotaMetrics(env, {
      rowsWritten: targets.length * 4,
      sanityDeletes: deletedAssets + deletedB2,
    });
  }

  return targets.length;
}

async function cleanupExpiredResources(env: Env, batchLimit = 25): Promise<{ dropsPurged: number; signalsPurged: number }> {
  const now = Date.now();
  const expiredDrops = await env.DB.prepare(
    `SELECT code, storage_id FROM drops
     WHERE expires_at <= ? OR (burned = 1 AND burn_at IS NOT NULL AND burn_at <= ?)
     LIMIT ?`
  )
    .bind(now, now, batchLimit)
    .all<{ code: string; storage_id: string }>();

  const dropsPurged = await purgeDropsByList(env, expiredDrops.results || []);

  const sigDel = await env.DB.prepare('DELETE FROM webrtc_signals WHERE expires_at <= ?').bind(now).run();
  await env.DB.prepare('DELETE FROM api_keys WHERE expires_at IS NOT NULL AND expires_at <= ?').bind(now).run();

  return {
    dropsPurged,
    signalsPurged: sigDel.meta?.changes || 0,
  };
}

function maybeScheduleCleanup(env: Env, ctx: ExecutionContext) {
  const now = Date.now();
  if (now - lastLazyCleanupAt > 60_000) {
    lastLazyCleanupAt = now;
    ctx.waitUntil(
      cleanupExpiredResources(env, 15).catch((err) => console.warn('Lazy cleanup warning:', err))
    );
  }
}

// --- PROGRAMMATIC API KEY AUTHENTICATION ---
function generateApiKey(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return 'atmr_live_' + bytesToHex(bytes);
}

const apiKeyUsageLimiter = new Map<string, { count: number; resetAt: number }>();
function isApiKeyRateLimited(keyHash: string, limit = 120): boolean {
  const now = Date.now();
  const record = apiKeyUsageLimiter.get(keyHash);
  if (!record || now > record.resetAt) {
    apiKeyUsageLimiter.set(keyHash, { count: 1, resetAt: now + 60000 });
    evictOldest(apiKeyUsageLimiter, 2000);
    return false;
  }
  if (record.count >= limit) return true;
  record.count++;
  return false;
}

function extractApiKeyFromRequest(request: Request): string {
  let key = request.headers.get('X-API-Key') || '';
  if (!key) {
    const auth = request.headers.get('Authorization') || '';
    if (auth.startsWith('Bearer ')) {
      key = auth.substring(7).trim();
    }
  }
  if (!key) {
    const url = new URL(request.url);
    key = url.searchParams.get('api_key') || '';
  }
  return key.trim();
}

async function validateApiKey(
  request: Request,
  env: Env,
  ctx?: ExecutionContext
): Promise<{
  valid: boolean;
  keyInfo?: {
    name: string;
    createdAt: number;
    expiresAt: number | null;
    tier: string;
    rateLimit: number;
    permissions: string[];
  };
  error?: string;
}> {
  const key = extractApiKeyFromRequest(request);
  if (!key) return { valid: false };

  if (!key.startsWith('atmr_live_')) {
    return { valid: false, error: 'Invalid API key format. Expected prefix "atmr_live_"' };
  }

  try {
    const keyHash = bytesToHex(await sha256(key));
    const row = await env.DB.prepare(
      'SELECT key_hash, name, created_at, expires_at, tier, rate_limit, permissions_json FROM api_keys WHERE key_hash = ?'
    )
      .bind(keyHash)
      .first<{
        key_hash: string;
        name: string;
        created_at: number;
        expires_at: number | null;
        tier: string;
        rate_limit: number;
        permissions_json: string;
      }>();

    if (!row) {
      return { valid: false, error: 'API key not found, inactive, or revoked.' };
    }
    if (row.expires_at && Date.now() > row.expires_at) {
      return { valid: false, error: 'API key has expired.' };
    }

    const limit = row.rate_limit || 120;
    if (isApiKeyRateLimited(keyHash, limit)) {
      return { valid: false, error: `API key rate limit exceeded. Limit is ${limit} req/min.` };
    }

    if (ctx) {
      const now = Date.now();
      ctx.waitUntil(
        env.DB.prepare('UPDATE api_keys SET total_requests = total_requests + 1, last_used_at = ? WHERE key_hash = ?')
          .bind(now, keyHash)
          .run()
          .catch(() => {})
      );
    }

    let permissions: string[] = ['drop:create', 'drop:read', 'drop:delete', 'drop:upload'];
    try {
      permissions = JSON.parse(row.permissions_json);
    } catch (_) {}

    return {
      valid: true,
      keyInfo: {
        name: row.name,
        createdAt: row.created_at,
        expiresAt: row.expires_at,
        tier: row.tier,
        rateLimit: limit,
        permissions,
      },
    };
  } catch (err: any) {
    return { valid: false, error: 'Failed to validate API key: ' + (err?.message || String(err)) };
  }
}

export default {
  async scheduled(_event: ScheduledEvent, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(cleanupExpiredResources(env, 100));
  },

  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const pathname = url.pathname;

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    // Trigger periodic opportunistic cleanup (at most once per minute per isolate)
    if (pathname.startsWith('/api/')) {
      maybeScheduleCleanup(env, ctx);
    }

    // WebRTC Signaling Routes
    if (pathname.startsWith('/api/webrtc/') && pathname.endsWith('/signal')) {
      const parts = pathname.split('/');
      const code = parts[3]?.trim().toUpperCase();
      if (request.method === 'POST') {
        return handleWebRTCSendSignal(code, request, env, ctx);
      }
      if (request.method === 'GET') {
        const forPeer = url.searchParams.get('for') || 'sender';
        return handleWebRTCGetSignals(code, forPeer, url, env);
      }
    }

    // Direct B2 presign & commit routes
    if (pathname.startsWith('/api/drop/') && request.method === 'POST') {
      const presignMatch = pathname.match(/^\/api\/drop\/([A-Za-z0-9]{4})\/presign$/);
      if (presignMatch) {
        return handlePresignChunks(presignMatch[1].toUpperCase(), request, env);
      }
      const commitMatch = pathname.match(/^\/api\/drop\/([A-Za-z0-9]{4})\/commit-direct$/);
      if (commitMatch) {
        return handleCommitDirectChunks(commitMatch[1].toUpperCase(), request, env, ctx);
      }
    }

    // Chunk upload and file completion routes
    if (pathname.startsWith('/api/drop/') && (pathname.includes('/file/') || pathname.includes('/files/'))) {
      const clean = pathname.replace('/api/drop/', '');
      const parts = clean.split('/');
      const code = parts[0]?.trim().toUpperCase();
      const fileId = parts[2]?.trim();
      const actionOrChunk = parts[3]?.trim();
      if (actionOrChunk === 'complete' && request.method === 'POST') {
        return handleCompleteFile(code, fileId, request, env, ctx);
      }
      if (request.method === 'PUT' || request.method === 'POST') {
        const chunkIndexRaw = actionOrChunk === 'chunk' ? parts[4] : parts[3];
        const chunkIndex = chunkIndexRaw === undefined ? 0 : parseInt(chunkIndexRaw, 10);
        if (Number.isNaN(chunkIndex)) {
          return jsonResponse({ error: 'Invalid chunk index' }, 400);
        }
        return handleUploadChunk(code, fileId, chunkIndex, request, env, ctx);
      }
    }

    // --- DEVELOPER API KEY MANAGEMENT ROUTES ---
    if (pathname === '/api/keys/generate' && request.method === 'POST') {
      const clientIp = request.headers.get('cf-connecting-ip') || request.headers.get('x-forwarded-for') || 'unknown';
      if (isDropRateLimited(`key:${clientIp}`, 12)) {
        return jsonResponse({ error: 'API key generation rate limit exceeded. Please wait a minute.' }, 429);
      }
      try {
        let body: any = {};
        try {
          body = await request.json();
        } catch (_) {}
        const name = (body.name || 'Developer Key').toString().slice(0, 100);
        const expiresInDays = Number(body.expiresInDays) || 0;
        const key = generateApiKey();
        const keyHash = bytesToHex(await sha256(key));
        const keyPrefix = key.slice(0, 16) + '...';
        const now = Date.now();
        const expiresAt = expiresInDays > 0 ? now + expiresInDays * 86400 * 1000 : null;
        const permissions = ['drop:create', 'drop:read', 'drop:delete', 'drop:upload'];

        await env.DB.prepare(
          `INSERT INTO api_keys (key_hash, key_prefix, name, created_at, expires_at, tier, rate_limit, total_requests, permissions_json)
           VALUES (?, ?, ?, ?, ?, 'developer', 120, 0, ?)`
        )
          .bind(keyHash, keyPrefix, name, now, expiresAt, JSON.stringify(permissions))
          .run();

        ctx.waitUntil(recordQuotaMetrics(env, { rowsWritten: 1 }));

        return jsonResponse(
          {
            success: true,
            message: 'API key generated successfully. Store this key safely.',
            apiKey: key,
            name,
            createdAt: now,
            expiresAt,
            rateLimit: 120,
            permissions,
            headersExample: {
              Authorization: `Bearer ${key}`,
              'X-API-Key': key,
            },
            curlExample: `curl -X POST https://drop.atmr.workers.dev/api/drop -H "Authorization: Bearer ${key}" -H "Content-Type: application/json" -d '{"text":"Hello from ATMR Drop API!"}'`,
            documentationUrl: 'https://drop.atmr.workers.dev/api/docs',
          },
          201
        );
      } catch (err: any) {
        return jsonResponse({ error: 'Failed to generate API key: ' + (err?.message || String(err)) }, 500);
      }
    }

    if (pathname === '/api/keys/verify' && request.method === 'GET') {
      const auth = await validateApiKey(request, env, ctx);
      if (!auth.valid) {
        return jsonResponse({ valid: false, error: auth.error || 'No API key provided' }, 401);
      }
      return jsonResponse({
        valid: true,
        keyInfo: auth.keyInfo,
      });
    }

    if (pathname === '/api/keys/revoke' && request.method === 'DELETE') {
      const targetKey = extractApiKeyFromRequest(request);
      if (!targetKey.startsWith('atmr_live_')) {
        return jsonResponse({ error: 'Invalid or missing API key in Authorization / X-API-Key header' }, 400);
      }
      const keyHash = bytesToHex(await sha256(targetKey));
      await env.DB.prepare('DELETE FROM api_keys WHERE key_hash = ?').bind(keyHash).run();
      ctx.waitUntil(recordQuotaMetrics(env, { rowsWritten: 1 }));
      return jsonResponse({ success: true, message: 'API key successfully revoked' });
    }

    if (pathname.startsWith('/api/keys/') && request.method === 'DELETE') {
      const targetKey = pathname.replace('/api/keys/', '').trim();
      if (!targetKey.startsWith('atmr_live_')) {
        return jsonResponse({ error: 'Invalid API key format' }, 400);
      }
      const keyHash = bytesToHex(await sha256(targetKey));
      await env.DB.prepare('DELETE FROM api_keys WHERE key_hash = ?').bind(keyHash).run();
      ctx.waitUntil(recordQuotaMetrics(env, { rowsWritten: 1 }));
      return jsonResponse({ success: true, message: 'API key successfully revoked' });
    }

    // Interactive API Documentation endpoint
    if (pathname === '/api/docs' || pathname === '/api/documentation' || pathname === '/docs') {
      if ((request.headers.get('Accept')?.includes('text/html') || url.searchParams.get('format') === 'html') && env.ASSETS) {
        const docsReq = new Request(new URL('/api-docs.html', request.url), request);
        return env.ASSETS.fetch(docsReq);
      }
      return jsonResponse({
        title: 'ATMR Drop Programmatic Developer API',
        version: APP_VERSION,
        baseUrl: 'https://drop.atmr.workers.dev',
        storageBackbone: 'Cloudflare D1 (Metadata & ACID State) + Sanity CDN (Binary Streaming)',
        authentication: {
          type: 'Bearer Token or Header',
          headerOptions: ['Authorization: Bearer atmr_live_...', 'X-API-Key: atmr_live_...'],
          generationEndpoint: 'POST /api/keys/generate',
        },
        endpoints: [
          {
            path: 'POST /api/keys/generate',
            description: 'Generate a new developer API key',
            body: { name: 'string (optional)', expiresInDays: 'number (optional)' },
            response: { success: true, apiKey: 'atmr_live_...', permissions: ['drop:create', 'drop:read', 'drop:delete', 'drop:upload'] },
          },
          {
            path: 'GET /api/keys/verify',
            description: 'Verify and check status of an API key',
            headers: { Authorization: 'Bearer <API_KEY>' },
          },
          {
            path: 'DELETE /api/keys/revoke',
            description: 'Revoke an API key via header (recommended)',
            headers: { Authorization: 'Bearer <API_KEY>' },
          },
          {
            path: 'POST /api/drop',
            description: 'Create a new text or file drop (returns X-Upload-Token once)',
            headers: { Authorization: 'Bearer <API_KEY> (optional)' },
            body: {
              text: 'string (optional note, code, or URL)',
              customPin: 'string (optional 4-character code, e.g. "CODE")',
              ttlSeconds: 'number (60 to 86400, default: 600)',
              burnAfterRead: 'boolean (default: false)',
              isEncrypted: 'boolean (default: false)',
              files: 'array of FileEntry (optional for inline <=128KB or chunked uploads)',
            },
          },
          {
            path: 'PUT /api/drop/:code/file/:fileId/chunk/:chunkIndex',
            description: 'Stream raw binary chunk (up to 24 MiB) directly to Sanity CDN backbone',
            headers: { 'X-Upload-Token': '<uploadToken>' },
          },
          {
            path: 'POST /api/drop/:code/file/:fileId/complete',
            description: 'Verify all uploaded chunks and finalize multi-chunk file metadata in D1',
            headers: { 'X-Upload-Token': '<uploadToken>' },
          },
          {
            path: 'GET /api/drop/:code',
            description: 'Retrieve metadata and content of an existing drop by 4-char PIN (use ?peek=true to inspect without burning)',
          },
          {
            path: 'GET /api/file/:code/:fileId',
            description: 'Stream or download individual file attachment binary (RFC 9110 Range supported)',
            params: { download: 'true | false', dt: 'downloadToken for burnAfterRead drops' },
          },
          {
            path: 'DELETE /api/drop/:code',
            description: 'Immediately wipe a drop and purge all Sanity CDN assets',
            headers: { 'X-Upload-Token': '<uploadToken>' },
          },
        ],
        agentIntegration: 'See /AGENT.md or MCP server in mcp-server/',
      });
    }

    if ((pathname === '/AGENT.md' || pathname === '/agent.md' || pathname === '/agent') && env.ASSETS) {
      if (request.headers.get('Accept')?.includes('text/html') || url.searchParams.get('format') === 'html') {
        const specReq = new Request(new URL('/agent-spec.html', request.url), request);
        return env.ASSETS.fetch(specReq);
      }
      const rawReq = new Request(new URL('/AGENT.md', request.url), request);
      return env.ASSETS.fetch(rawReq);
    }

    // Core Drop API Routes
    if (pathname === '/api/drop' && request.method === 'POST') {
      const auth = await validateApiKey(request, env, ctx);
      if (auth.error) {
        return jsonResponse({ error: auth.error }, 401);
      }
      if (!auth.valid) {
        const clientIp = request.headers.get('cf-connecting-ip') || request.headers.get('x-forwarded-for') || 'unknown';
        if (isDropRateLimited(clientIp, 30)) {
          return jsonResponse(
            { error: 'Rate limit exceeded. Please wait a minute before creating more drops or authenticate with an API key.' },
            429
          );
        }
      }
      return handleCreateDrop(request, env, ctx);
    }

    if (pathname.startsWith('/api/drop/') && request.method === 'GET') {
      const code = pathname.replace('/api/drop/', '').trim().toUpperCase();
      const isPeek = url.searchParams.get('peek') === 'true';
      return handleGetDrop(code, isPeek, request, env, ctx);
    }

    if (pathname.startsWith('/api/file/') && request.method === 'GET') {
      const parts = pathname.replace('/api/file/', '').split('/');
      const code = parts[0]?.trim().toUpperCase();
      const fileId = parts[1]?.trim();
      const isDownload = url.searchParams.get('download') === 'true';
      return handleGetFile(code, fileId, isDownload, request, env, ctx);
    }

    if (pathname.startsWith('/api/drop/') && request.method === 'DELETE') {
      const code = pathname.replace('/api/drop/', '').trim().toUpperCase();
      return handleDeleteDrop(code, request, env, ctx);
    }

    // Authenticated APK binary upload route -> stored on Sanity CDN + indexed in D1 app_releases
    if (pathname === '/api/apk/upload' && request.method === 'POST') {
      const expectedKey = env.APK_DEPLOY_KEY;
      if (!expectedKey) {
        return jsonResponse({ error: 'Server misconfiguration: APK_DEPLOY_KEY secret not set' }, 500);
      }
      const deployKey = request.headers.get('X-Deploy-Key') || '';
      const a = await sha256(deployKey);
      const b = await sha256(expectedKey);
      if (!deployKey || !timingSafeEqual(a, b)) {
        return jsonResponse({ error: 'Unauthorized: Invalid or missing X-Deploy-Key header' }, 401);
      }

      try {
        const version = (url.searchParams.get('version') || request.headers.get('X-App-Version') || APP_VERSION)
          .replace(/^v/, '')
          .trim();
        const buffer = new Uint8Array(await request.arrayBuffer());
        if (!buffer || buffer.byteLength === 0) {
          return jsonResponse({ error: 'Empty binary payload' }, 400);
        }

        const hashHex = bytesToHex(await sha256(buffer));
        const asset = await uploadBufferToSanity(env, buffer, `atmr-drop-v${version}.apk`);

        const rawNotes = url.searchParams.get('notes');
        let decodedNotes: string | null = null;
        if (rawNotes) {
          try {
            decodedNotes = decodeURIComponent(rawNotes);
          } catch (_) {
            decodedNotes = rawNotes;
          }
        }

        const now = Date.now();
        await env.DB.prepare(
          `INSERT INTO app_releases (version, size, notes, sanity_asset_id, sanity_url, sha256, uploaded_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
          .bind(version, buffer.byteLength, decodedNotes, asset.assetId, asset.url, hashHex, now)
          .run();

        // Keep only the latest 2 APK builds on Sanity so old builds don't accumulate
        const oldRows = await env.DB.prepare(
          'SELECT id, sanity_asset_id FROM app_releases ORDER BY id DESC LIMIT -1 OFFSET 2'
        ).all<{ id: number; sanity_asset_id: string }>();

        if (oldRows.results && oldRows.results.length > 0) {
          await deleteSanityAssets(
            env,
            oldRows.results.map((r) => r.sanity_asset_id)
          );
          const ids = oldRows.results.map((r) => r.id);
          await env.DB.prepare(`DELETE FROM app_releases WHERE id IN (${ids.map(() => '?').join(',')})`)
            .bind(...ids)
            .run();
        }

        cachedVersionMeta = null;
        ctx.waitUntil(
          recordQuotaMetrics(env, {
            rowsWritten: 2,
            sanityUploads: 1,
            sanityBytesStored: buffer.byteLength,
          })
        );

        return jsonResponse({
          success: true,
          message: 'APK uploaded to Sanity CDN and registered in Cloudflare D1.',
          version,
          size: buffer.byteLength,
          sha256: hashHex,
        });
      } catch (err: any) {
        return jsonResponse({ error: 'Failed to store APK release: ' + (err?.message || String(err)) }, 500);
      }
    }

    // Dedicated in-app APK streaming route: streams from Sanity CDN via D1 metadata with Range support + GitHub fallback
    if (pathname === '/api/apk/latest' || pathname === '/api/apk') {
      try {
        const rel = await env.DB.prepare(
          'SELECT version, size, sanity_url, sha256 FROM app_releases ORDER BY id DESC LIMIT 1'
        ).first<{ version: string; size: number; sanity_url: string; sha256: string | null }>();

        if (rel?.sanity_url) {
          const rangeHeader = request.headers.get('Range');
          const upstreamHeaders: Record<string, string> = {};
          if (rangeHeader) upstreamHeaders['Range'] = rangeHeader;

          const upstream = await fetch(rel.sanity_url, {
            method: request.method === 'HEAD' ? 'HEAD' : 'GET',
            headers: upstreamHeaders,
          });

          if (upstream.ok || upstream.status === 206) {
            const headers: Record<string, string> = {
              ...corsHeaders,
              'Content-Type': 'application/vnd.android.package-archive',
              'Content-Disposition': 'attachment; filename="atmr-drop.apk"',
              'Accept-Ranges': 'bytes',
              'Cache-Control': 'public, max-age=60',
              'X-Source': 'Sanity-CDN-D1',
            };
            const cl = upstream.headers.get('content-length') || String(rel.size);
            if (cl) headers['Content-Length'] = cl;
            const cr = upstream.headers.get('content-range');
            if (cr) headers['Content-Range'] = cr;

            return new Response(request.method === 'HEAD' ? null : upstream.body, {
              status: upstream.status,
              headers,
            });
          }
        }

        // Secondary fallback: Stream from GitHub Releases
        let downloadUrl = 'https://github.com/ATMRaven/atmr-drop/releases/latest/download/atmr-drop.apk';
        try {
          const ghRes = await fetch('https://api.github.com/repos/ATMRaven/atmr-drop/releases/latest', {
            headers: { 'User-Agent': 'atmr-drop-worker' },
          });
          if (ghRes.ok) {
            const ghData: any = await ghRes.json();
            const asset = ghData.assets?.find((a: any) => a.name.endsWith('.apk'));
            if (asset?.browser_download_url) downloadUrl = asset.browser_download_url;
          }
        } catch (_) {}

        const apkRes = await fetch(downloadUrl, {
          method: request.method === 'HEAD' ? 'HEAD' : 'GET',
          headers: { 'User-Agent': 'atmr-drop-android-client' },
        });
        if (!apkRes.ok) {
          return new Response('APK binary unavailable on both D1/Sanity and GitHub releases', {
            status: 502,
            headers: corsHeaders,
          });
        }
        const headers: Record<string, string> = {
          ...corsHeaders,
          'Content-Type': 'application/vnd.android.package-archive',
          'Content-Disposition': 'attachment; filename="atmr-drop.apk"',
          'Cache-Control': 'public, max-age=300',
          'X-Source': 'GitHub-Releases-Stream',
        };
        const cl = apkRes.headers.get('content-length');
        if (cl) headers['Content-Length'] = cl;
        return new Response(request.method === 'HEAD' ? null : apkRes.body, { status: 200, headers });
      } catch (err: any) {
        return new Response('Error streaming APK: ' + (err?.message || String(err)), {
          status: 500,
          headers: corsHeaders,
        });
      }
    }

    // Dedicated Private GitHub Release Asset Proxy / Client Distribution Route
    if (pathname.startsWith('/dl/')) {
      const slug = pathname.slice(4).trim();
      if (!slug) {
        return jsonResponse({ error: 'Download token or slug required' }, 400);
      }

      const token = env.GITHUB_TOKEN;
      if (!token) {
        return jsonResponse({ error: 'Server misconfiguration: GITHUB_TOKEN missing' }, 500);
      }

      let assetConfig: {
        repo: string;
        assetId?: string | number;
        tag?: string;
        fileName?: string;
      } | null = null;

      try {
        const dlRow = await env.DB.prepare('SELECT config_json FROM dl_links WHERE slug = ?')
          .bind(slug)
          .first<{ config_json: string }>();
        if (dlRow?.config_json) {
          assetConfig = JSON.parse(dlRow.config_json);
        }
      } catch (_) {}

      if (!assetConfig) {
        const lowerSlug = slug.toLowerCase();
        if (
          lowerSlug === 'sig-marches-publics' ||
          lowerSlug === 'marches-publics' ||
          lowerSlug === 'secret-token' ||
          lowerSlug === 'setup' ||
          lowerSlug === 'latest'
        ) {
          assetConfig = {
            repo: 'ATMRaven/gestion-marches-publics',
            tag: 'v1.0.0',
            fileName: 'Gestion_Marches_Publics_Setup_1.0.0.exe',
          };
        }
      }

      if (!assetConfig) {
        return jsonResponse({ error: 'Invalid or expired download link' }, 404);
      }

      try {
        let targetAssetId = assetConfig.assetId;
        if (!targetAssetId) {
          const tagUrl = assetConfig.tag
            ? `https://api.github.com/repos/${assetConfig.repo}/releases/tags/${assetConfig.tag}`
            : `https://api.github.com/repos/${assetConfig.repo}/releases/latest`;
          const relRes = await fetch(tagUrl, {
            headers: {
              Authorization: `Bearer ${token}`,
              'User-Agent': 'atmr-drop-client-portal',
              Accept: 'application/vnd.github.v3+json',
            },
          });
          if (!relRes.ok) {
            return jsonResponse({ error: `Release not found on GitHub (${relRes.status})` }, 404);
          }
          const relData: any = await relRes.json();
          const targetAsset = assetConfig.fileName
            ? relData.assets?.find((a: any) => a.name === assetConfig.fileName)
            : relData.assets?.[0];
          if (!targetAsset) {
            return jsonResponse({ error: 'Release asset not found' }, 404);
          }
          targetAssetId = targetAsset.id;
        }

        const ghAssetUrl = `https://api.github.com/repos/${assetConfig.repo}/releases/assets/${targetAssetId}`;
        const ghRes = await fetch(ghAssetUrl, {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/octet-stream',
            'User-Agent': 'atmr-drop-client-portal',
          },
          redirect: 'manual',
        });

        const redirectUrl = ghRes.headers.get('location');
        if (redirectUrl && (ghRes.status === 302 || ghRes.status === 301 || ghRes.status === 307)) {
          return Response.redirect(redirectUrl, 302);
        }

        if (ghRes.ok && ghRes.body) {
          const headers: Record<string, string> = {
            ...corsHeaders,
            'Content-Type': 'application/octet-stream',
            'Content-Disposition': `attachment; filename="${assetConfig.fileName || 'installer.exe'}"`,
            'Cache-Control': 'no-cache, no-store, must-revalidate',
            'X-Source': 'GitHub-Release-Proxy',
          };
          const cl = ghRes.headers.get('content-length');
          if (cl) headers['Content-Length'] = cl;
          return new Response(ghRes.body, { status: 200, headers });
        }

        return jsonResponse({ error: 'Failed to retrieve asset from GitHub', status: ghRes.status }, 502);
      } catch (err: any) {
        return jsonResponse(
          { error: 'Internal gateway error during download resolution', details: err?.message || String(err) },
          500
        );
      }
    }

    // Version check endpoint: D1 app_releases first, GitHub fallback
    if (pathname === '/api/version') {
      const now = Date.now();
      if (cachedVersionMeta && now < cachedVersionMeta.expiry) {
        return jsonResponse(cachedVersionMeta.data, 200, {
          'Cache-Control': 'public, max-age=120, s-maxage=300',
          'X-Cache': 'HIT-Worker-Memory',
        });
      }

      try {
        const dbRel = await env.DB.prepare(
          'SELECT version, size, notes, sha256, uploaded_at FROM app_releases ORDER BY id DESC LIMIT 1'
        ).first<{ version: string; size: number; notes: string | null; sha256: string | null; uploaded_at: number }>();

        let ghTag = '';
        let ghNotes = '';
        let ghAssetUrl = '';
        let ghPage = '';
        if (!dbRel) {
          try {
            const ghRes = await fetch('https://api.github.com/repos/ATMRaven/atmr-drop/releases/latest', {
              headers: { 'User-Agent': 'atmr-drop-worker' },
            });
            if (ghRes.ok) {
              const ghData: any = await ghRes.json();
              ghTag = (ghData.tag_name || '').replace(/^v/, '').trim();
              ghNotes = ghData.body || '';
              ghAssetUrl = ghData.assets?.[0]?.browser_download_url || '';
              ghPage = ghData.html_url || '';
            }
          } catch (_) {}
        }

        const effectiveVersion = dbRel?.version || ghTag || APP_VERSION;
        const defaultNotes =
          '• Cloudflare D1 + Sanity CDN Backbone: 100x higher daily write quota with ACID burn protection and streaming file delivery\n' +
          '• Chunked E2EE v2 + Missing-Key Recovery: End-to-end encrypted multi-chunk large files and inline decryption prompt\n' +
          '• Flagship Apple-Grade UI/UX & Native Android Fixes: Adaptive Light/Dark theme, shared >10MB file fix, and resumable APK updates';

        const versionPayload = {
          version: effectiveVersion,
          downloadUrl: '/api/apk/latest',
          fallbackUrl: ghAssetUrl || 'https://github.com/ATMRaven/atmr-drop/releases/latest/download/atmr-drop.apk',
          releasePage: ghPage || 'https://github.com/ATMRaven/atmr-drop/releases/latest',
          mandatory: false,
          size: dbRel?.size || null,
          sha256: dbRel?.sha256 || null,
          releaseNotes: dbRel?.notes || ghNotes || defaultNotes,
          source: dbRel ? 'd1-sanity' : 'github',
        };

        cachedVersionMeta = { data: versionPayload, expiry: now + 300_000 };
        return jsonResponse(versionPayload, 200, {
          'Cache-Control': 'public, max-age=120, s-maxage=300',
          'X-Cache': 'MISS-Origin',
        });
      } catch (_) {}

      return jsonResponse(
        {
          version: APP_VERSION,
          downloadUrl: '/api/apk/latest',
          fallbackUrl: 'https://github.com/ATMRaven/atmr-drop/releases/latest/download/atmr-drop.apk',
          releasePage: 'https://github.com/ATMRaven/atmr-drop/releases/latest',
          mandatory: false,
          releaseNotes: 'Cloudflare D1 + Sanity CDN release',
        },
        200,
        { 'Cache-Control': 'public, max-age=60', 'X-Cache': 'FALLBACK' }
      );
    }

    if (pathname === '/api' || pathname === '/api/') {
      return jsonResponse({
        service: 'THE DAILY DROP API',
        version: APP_VERSION,
        creator: 'atmr',
        backbone: 'Cloudflare D1 + Sanity Asset CDN',
        endpoints: {
          'POST /api/drop': 'Create a new wire drop metadata (custom 4-char PIN, E2EE flag, files manifest)',
          'PUT /api/drop/:code/file/:fileId/chunk/:chunkIndex': 'Stream binary chunk (up to 24 MiB) to Sanity CDN',
          'POST /api/drop/:code/file/:fileId/complete': 'Commit authoritative multi-chunk metadata in D1',
          'GET /api/drop/:code': 'Retrieve drop metadata and active files manifest by 4-character PIN code',
          'GET /api/file/:code/:fileId': 'Stream or download individual file attachment binary (HTTP 206 Range)',
          'DELETE /api/drop/:code': 'Manually delete/revoke drop and purge Sanity CDN assets',
          'POST /api/webrtc/:code/signal': 'Send WebRTC SDP offer, answer, or ICE candidate for direct P2P transfer',
          'GET /api/webrtc/:code/signal': 'Poll WebRTC signals for direct P2P connection',
          'GET /api/health': 'Health check status',
        },
        directRoutePattern: 'https://drop.atmr.workers.dev/:pin',
      });
    }

    if (pathname === '/api/health') {
      let dbOk = false;
      try {
        await env.DB.prepare('SELECT 1').first();
        dbOk = true;
      } catch (_) {}
      const sanityCfg = getSanityConfig(env);
      const b2Cfg = getB2Config(env);
      return jsonResponse({
        status: dbOk ? 'ok' : 'degraded',
        app: 'atmr-drop',
        version: APP_VERSION,
        creator: 'atmr',
        d1: dbOk,
        b2: b2Cfg.configured,
        sanity: Boolean(sanityCfg.token),
        timestamp: Date.now(),
      });
    }

    if (pathname === '/api/system/status' || pathname === '/api/status') {
      const sanityCfg = getSanityConfig(env);
      const b2Cfg = getB2Config(env);
      const response: SystemStatusResponse = {
        status: 'healthy',
        service: 'THE DAILY DROP API',
        version: APP_VERSION,
        timestamp: Date.now(),
        cfColo: (request as any).cf?.colo || 'local',
        storageArchitecture: {
          metadataDatabase: 'Cloudflare D1 (SQLite Edge)',
          binaryStorage: b2Cfg.configured
            ? 'Backblaze B2 Direct S3 + D1 Inline (<128KB)'
            : 'Sanity Asset CDN + D1 Inline (<128KB)',
          sanityConfigured: Boolean(sanityCfg.token),
          b2Configured: b2Cfg.configured,
          d1Configured: Boolean(env.DB),
        },
        features: {
          zeroKnowledgeE2EE: true,
          chunkedE2EEv2: true,
          webRTCDataChannels: true,
          directionalMailboxes: true,
          resumableRangeRequests: true,
          acidD1Transactions: true,
          sanityBackboneStreaming: Boolean(sanityCfg.token),
          deltaSignaling: true,
          bruteForceProtection: true,
          zeroKvHashDrops: true,
          clientGzipStreaming: true,
        },
        limits: {
          maxDropTtlSeconds: 86400,
          minDropTtlSeconds: 60,
          maxFilesPerDrop: 500,
          maxTextPayloadBytes: 512000,
          chunkSizeBytes: MAX_CHUNK_SIZE,
          d1InlineThresholdBytes: D1_INLINE_THRESHOLD_BYTES,
        },
      };
      return jsonResponse(response, 200, { 'Cache-Control': 'no-cache, no-store' });
    }

    if (pathname === '/api/system/quota') {
      const today = new Date().toISOString().slice(0, 10);
      const FREE_D1_WRITE_LIMIT = 100_000;
      const FREE_D1_READ_LIMIT = 5_000_000;
      const FREE_SANITY_STORAGE_BYTES = 100 * 1024 * 1024 * 1024; // 100 GB

      let quotaRow: {
        rows_written: number;
        rows_read: number;
        sanity_uploads: number;
        sanity_bytes_stored: number;
        sanity_deletes: number;
      } | null = null;
      let activeStats: { activeDrops: number; activeChunks: number; activeBytes: number } | null = null;

      try {
        const now = Date.now();
        quotaRow = await env.DB.prepare(
          'SELECT rows_written, rows_read, sanity_uploads, sanity_bytes_stored, sanity_deletes FROM daily_quota WHERE date = ?'
        )
          .bind(today)
          .first();

        const dropsCount = await env.DB.prepare('SELECT COUNT(*) as cnt FROM drops WHERE expires_at > ? AND burned = 0')
          .bind(now)
          .first<{ cnt: number }>();
        const chunksAgg = await env.DB.prepare(
          'SELECT COUNT(*) as cnt, COALESCE(SUM(size), 0) as totalBytes FROM file_chunks WHERE expires_at > ? AND (b2_key IS NOT NULL OR sanity_asset_id IS NOT NULL)'
        )
          .bind(now)
          .first<{ cnt: number; totalBytes: number }>();

        activeStats = {
          activeDrops: dropsCount?.cnt || 0,
          activeChunks: chunksAgg?.cnt || 0,
          activeBytes: chunksAgg?.totalBytes || 0,
        };
      } catch (_) {}

      const writesUsed = quotaRow?.rows_written || 0;
      const readsUsed = quotaRow?.rows_read || 0;
      const remainingWrites = Math.max(0, FREE_D1_WRITE_LIMIT - writesUsed);
      const shieldMode =
        writesUsed >= 85_000 ? 'EMERGENCY_P2P' : writesUsed >= 50_000 ? 'ECO_SAVER' : 'OPTIMAL';

      return jsonResponse(
        {
          status: 'active',
          engine: getB2Config(env).configured ? 'Cloudflare D1 + Backblaze B2 Direct S3' : 'Cloudflare D1 + Sanity CDN',
          shieldMode,
          quota: {
            dailyWrites: {
              limit: FREE_D1_WRITE_LIMIT,
              estimatedUsed: writesUsed,
              remaining: remainingWrites,
              usagePercent: parseFloat(((writesUsed / FREE_D1_WRITE_LIMIT) * 100).toFixed(3)),
            },
            dailyReads: {
              limit: FREE_D1_READ_LIMIT,
              estimatedUsed: readsUsed,
              usagePercent: parseFloat(((readsUsed / FREE_D1_READ_LIMIT) * 100).toFixed(4)),
            },
            sanityStorage: {
              limitBytes: FREE_SANITY_STORAGE_BYTES,
              activeBytes: activeStats?.activeBytes || 0,
              activeAssets: activeStats?.activeChunks || 0,
              uploadsToday: quotaRow?.sanity_uploads || 0,
              deletesToday: quotaRow?.sanity_deletes || 0,
              usagePercent: parseFloat((((activeStats?.activeBytes || 0) / FREE_SANITY_STORAGE_BYTES) * 100).toFixed(4)),
            },
            activeDrops: activeStats?.activeDrops || 0,
          },
          utilitiesActive: {
            acidD1BurnGuard: true,
            sanityStreamingProxy: Boolean(env.SANITY_API_TOKEN),
            cronGarbageCollector: true,
            signalWriteBudgeting: true,
            deltaSignaling: true,
            rangePartialContent: true,
            bruteForceProtection: true,
            zeroKvHashDrops: true,
            clientGzipStreaming: true,
            chunkSize24MB: true,
          },
          savingsMultiplier: '100x daily writes vs KV + 100 GB Sanity CDN binary storage',
        },
        200,
        { 'Cache-Control': 'no-cache, no-store' }
      );
    }

    if ((pathname === '/metrics' || pathname === '/comparison' || pathname === '/stats') && env.ASSETS) {
      return env.ASSETS.fetch(new Request(new URL('/metrics.html', request.url), request));
    }

    if ((pathname === '/type' || pathname.startsWith('/type/')) && env.ASSETS) {
      const parts = pathname.split('/').filter(Boolean);
      if (parts.length >= 2) {
        const subPin = parts[1].toUpperCase();
        const extraSearch = url.search ? '&' + url.search.slice(1) : '';
        return Response.redirect(`${url.origin}/type?pin=${subPin}${extraSearch}`, 302);
      }
      return env.ASSETS.fetch(new Request(new URL('/type.html', request.url), request));
    }

    const codeMatch = pathname.match(/^\/([a-zA-Z0-9]{4})$/);
    if (codeMatch && env.ASSETS) {
      return env.ASSETS.fetch(new Request(new URL('/', request.url), request));
    }

    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }

    return new Response('atmr-drop worker active. Assets binding not found.', { status: 200 });
  },
};

// Handler: Create Drop
async function handleCreateDrop(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  try {
    let body: CreateDropRequest;
    try {
      body = (await request.json()) as CreateDropRequest;
    } catch (e: any) {
      return jsonResponse({ error: 'Malformed JSON payload', details: e?.message || String(e) }, 400);
    }

    if (body.files && body.files.length > 500) {
      return jsonResponse({ error: 'Exceeded maximum file limit of 500 files per drop.' }, 400);
    }
    if (body.files && body.files.some((f) => f.chunkCount && f.chunkCount > 500)) {
      return jsonResponse({ error: 'Exceeded maximum chunk count limit of 500 chunks per file.' }, 400);
    }
    if (body.text && body.text.length > 500 * 1024) {
      return jsonResponse({ error: 'Text payload exceeds maximum limit of 500 KB.' }, 400);
    }

    const now = Date.now();
    const rawTtl = typeof body.ttlSeconds === 'number' ? body.ttlSeconds : 600;
    const ttlSeconds = Math.max(60, Math.min(86400, Math.floor(rawTtl)));
    const expiresAt = now + ttlSeconds * 1000;
    const burnAfterRead = Boolean(body.burnAfterRead);
    const isEncrypted = Boolean(body.isEncrypted);

    // Validate client-provided file IDs upfront before doing any storage work
    for (const f of body.files || []) {
      if (f.id !== undefined && !FILE_ID_RE.test(f.id)) {
        return jsonResponse({ error: 'Invalid file ID format; must match /^[A-Za-z0-9_-]{1,64}$/' }, 400);
      }
    }

    let code = '';
    if (body.customPin) {
      const sanitized = body.customPin.trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);
      if (sanitized.length !== 4) {
        return jsonResponse({ error: 'Custom PIN must be exactly 4 alphanumeric characters (A-Z, 0-9).' }, 400);
      }

      const existing = await env.DB.prepare(
        'SELECT code, storage_id, expires_at, burned, burn_at FROM drops WHERE code = ?'
      )
        .bind(sanitized)
        .first<{ code: string; storage_id: string; expires_at: number; burned: number; burn_at: number | null }>();

      if (existing) {
        const expired = existing.burned === 1 ? Boolean(existing.burn_at && existing.burn_at <= now) : existing.expires_at <= now;
        if (!expired) {
          return jsonResponse(
            { error: `PIN "${sanitized}" is already taken by another active drop. Please choose a different PIN.` },
            409
          );
        }
        await purgeDropsByList(env, [{ code: existing.code, storage_id: existing.storage_id }]);
      }
      code = sanitized;
    } else {
      for (let attempt = 0; attempt < 15; attempt++) {
        const candidate = generatePin(4);
        const existing = await env.DB.prepare(
          'SELECT code, storage_id, expires_at, burned, burn_at FROM drops WHERE code = ?'
        )
          .bind(candidate)
          .first<{ code: string; storage_id: string; expires_at: number; burned: number; burn_at: number | null }>();

        if (!existing) {
          code = candidate;
          break;
        }
        const expired = existing.burned === 1 ? Boolean(existing.burn_at && existing.burn_at <= now) : existing.expires_at <= now;
        if (expired) {
          await purgeDropsByList(env, [{ code: existing.code, storage_id: existing.storage_id }]);
          code = candidate;
          break;
        }
      }
      if (!code) {
        code = generatePin(4);
      }
    }

    const storageId = bytesToHex(crypto.getRandomValues(new Uint8Array(16)));
    const { token: uploadToken, hash: uploadTokenHash } = await issueUploadToken();
    const b2Cfg = getB2Config(env);

    const fileEntries: FileEntry[] = [];
    const dbStmts: D1PreparedStatement[] = [];
    let sanityUploads = 0;
    let sanityBytes = 0;

    for (const f of body.files || []) {
      const fileId = f.id || generateId();
      let chunkCount = f.chunkCount || 1;
      let chunkSize = f.chunkSize || MAX_CHUNK_SIZE;
      const safeName = sanitizeName(f.name);
      const safePath = sanitizePath(f.path);
      const safeType = f.type || 'application/octet-stream';
      let storageBackend: 'd1-inline' | 'sanity-cdn' | 'b2-direct' = b2Cfg.configured ? 'b2-direct' : 'sanity-cdn';

      const rawBase64 = f.inlineDataBase64 ?? f.dataBase64;
      if (rawBase64 !== undefined) {
        let fileBytes: Uint8Array;
        try {
          fileBytes = rawBase64.length === 0 ? new Uint8Array(0) : base64ToUint8Array(rawBase64);
        } catch (_) {
          return jsonResponse({ error: `Invalid base64 payload for file ${safeName}` }, 400);
        }

        chunkCount = 1;
        chunkSize = fileBytes.byteLength;

        if (fileBytes.byteLength <= D1_INLINE_THRESHOLD_BYTES) {
          storageBackend = 'd1-inline';
          const normalizedB64 = fileBytes.byteLength === 0 ? '' : uint8ArrayToBase64(fileBytes);
          dbStmts.push(
            env.DB.prepare(
              `INSERT INTO file_chunks (storage_id, file_id, chunk_index, size, inline_b64, storage_provider, expires_at, created_at)
               VALUES (?, ?, 0, ?, ?, 'd1', ?, ?)`
            ).bind(storageId, fileId, fileBytes.byteLength, normalizedB64, expiresAt, now)
          );
        } else if (b2Cfg.configured) {
          storageBackend = 'b2-direct';
          const b2Key = buildB2ChunkKey(storageId, fileId, 0);
          const uploaded = await uploadBufferToB2(env, fileBytes, b2Key);
          sanityUploads++;
          sanityBytes += uploaded.size;
          dbStmts.push(
            env.DB.prepare(
              `INSERT INTO file_chunks (storage_id, file_id, chunk_index, size, storage_provider, b2_key, expires_at, created_at)
               VALUES (?, ?, 0, ?, 'b2', ?, ?, ?)`
            ).bind(storageId, fileId, uploaded.size, b2Key, expiresAt, now)
          );
        } else {
          storageBackend = 'sanity-cdn';
          const asset = await uploadBufferToSanity(env, fileBytes, `${storageId}_${fileId}_0.bin`);
          sanityUploads++;
          sanityBytes += asset.size;
          dbStmts.push(
            env.DB.prepare(
              `INSERT INTO file_chunks (storage_id, file_id, chunk_index, size, sanity_asset_id, sanity_url, storage_provider, expires_at, created_at)
               VALUES (?, ?, 0, ?, ?, ?, 'sanity', ?, ?)`
            ).bind(storageId, fileId, asset.size, asset.assetId, asset.url, expiresAt, now)
          );
        }

        dbStmts.push(
          env.DB.prepare(
            `INSERT INTO file_meta (storage_id, file_id, total_size, chunk_size, chunk_count, finalized)
             VALUES (?, ?, ?, ?, 1, 1)`
          ).bind(storageId, fileId, fileBytes.byteLength, fileBytes.byteLength)
        );
      }

      fileEntries.push({
        id: fileId,
        name: safeName,
        path: safePath,
        size: f.size,
        type: safeType,
        chunkCount,
        chunkSize,
        e2eeMode: f.e2eeMode,
        storageBackend,
        compressed: f.compressed,
      });
    }

    const insertDropStmt = env.DB.prepare(
      `INSERT INTO drops (
        code, storage_id, created_at, expires_at, ttl_seconds, burn_after_read,
        retrieved_count, burned, text, text_type, is_encrypted, creator, upload_token_hash, files_json
      ) VALUES (?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, 'atmr', ?, ?)`
    ).bind(
      code,
      storageId,
      now,
      expiresAt,
      ttlSeconds,
      burnAfterRead ? 1 : 0,
      body.text ?? null,
      body.textType || 'plain',
      isEncrypted ? 1 : 0,
      uploadTokenHash,
      JSON.stringify(fileEntries)
    );

    await env.DB.batch([insertDropStmt, ...dbStmts]);

    ctx.waitUntil(
      recordQuotaMetrics(env, {
        rowsWritten: 1 + dbStmts.length,
        sanityUploads,
        sanityBytesStored: sanityBytes,
      })
    );

    // Pre-issue S3 presigned PUT URLs for direct browser-to-B2 uploads (in-memory, zero network calls)
    let directUpload: {
      provider: 'b2';
      urls?: Record<string, string[]>;
      presignEndpoint: string;
      commitEndpoint: string;
    } | undefined;

    if (b2Cfg.configured) {
      const pendingFiles = fileEntries.filter((fe) => fe.storageBackend === 'b2-direct' && (fe.chunkCount || 0) > 0);
      const totalPendingChunks = pendingFiles.reduce((acc, fe) => acc + (fe.chunkCount || 0), 0);
      if (totalPendingChunks > 0) {
        directUpload = {
          provider: 'b2',
          presignEndpoint: `/api/drop/${code}/presign`,
          commitEndpoint: `/api/drop/${code}/commit-direct`,
        };
        if (totalPendingChunks <= 200) {
          const urlsByFile: Record<string, string[]> = {};
          for (const fe of pendingFiles) {
            const count = fe.chunkCount || 1;
            const urls: string[] = [];
            for (let c = 0; c < count; c++) {
              urls.push(await presignB2PutUrl(env, buildB2ChunkKey(storageId, fe.id, c), 900));
            }
            urlsByFile[fe.id] = urls;
          }
          directUpload.urls = urlsByFile;
        }
      }
    }

    const host = request.headers.get('host') || 'drop.atmr.workers.dev';
    const protocol = host.includes('localhost') || host.includes('127.0.0.1') ? 'http' : 'https';
    const directUrl = `${protocol}://${host}/${code}`;
    const etag = `W/"drop-${code}-0-w-${expiresAt}"`;

    return jsonResponse(
      {
        success: true,
        code,
        pin: code,
        url: directUrl,
        directUrl,
        uploadToken,
        expiresAt,
        ttlSeconds,
        burnAfterRead,
        isEncrypted,
        itemCount: (body.text ? 1 : 0) + fileEntries.length,
        fileCount: fileEntries.length,
        text: body.text,
        files: fileEntries,
        ...(directUpload ? { directUpload } : {}),
      },
      200,
      { ETag: etag }
    );
  } catch (err: any) {
    if (String(err?.message || '').includes('UNIQUE constraint failed: drops.code')) {
      return jsonResponse({ error: 'PIN collision occurred; please retry.' }, 409);
    }
    console.error('handleCreateDrop error:', err);
    return jsonResponse({ error: 'Failed to create drop', details: err?.message || String(err) }, 500);
  }
}

// Handler: Issue Presigned Backblaze B2 PUT URLs on demand (for drops > 200 chunks or expired URLs)
async function handlePresignChunks(
  code: string,
  request: Request,
  env: Env
): Promise<Response> {
  try {
    const b2Cfg = getB2Config(env);
    if (!b2Cfg.configured) {
      return jsonResponse({ error: 'Direct B2 uploads are not configured' }, 503);
    }
    if (!/^[A-Z0-9]{4}$/.test(code)) {
      return jsonResponse({ error: 'Invalid drop code format' }, 400);
    }

    let body: { chunks?: Array<{ fileId: string; chunkIndex: number }> };
    try {
      body = await request.json();
    } catch (_) {
      return jsonResponse({ error: 'Invalid JSON body' }, 400);
    }

    const chunks = Array.isArray(body.chunks) ? body.chunks : [];
    if (chunks.length === 0 || chunks.length > 100) {
      return jsonResponse({ error: 'Must request between 1 and 100 chunks per call' }, 400);
    }

    const row = await env.DB.prepare('SELECT * FROM drops WHERE code = ?').bind(code).first<DropRow>();
    if (!row) {
      return jsonResponse({ error: 'Drop not found or expired' }, 404);
    }
    const drop = rowToDrop(row);

    if (!(await verifyUploadToken(request, drop))) {
      return jsonResponse({ error: 'Invalid or missing upload token' }, 403);
    }
    if (!STORAGE_ID_RE.test(drop.storageId)) {
      throw new MissingStorageIdError(code);
    }

    const now = Date.now();
    if (!Number.isFinite(drop.expiresAt) || drop.expiresAt <= now) {
      return jsonResponse({ error: 'Drop has expired' }, 404);
    }

    const fileMap = new Map(drop.files.map((f) => [f.id, f]));
    const urls: Record<string, string> = {};

    for (const item of chunks) {
      const fileId = typeof item?.fileId === 'string' ? item.fileId.trim() : '';
      const chunkIndex = item?.chunkIndex;
      if (!FILE_ID_RE.test(fileId) || !Number.isInteger(chunkIndex) || chunkIndex < 0) {
        return jsonResponse({ error: 'Invalid chunk reference' }, 400);
      }
      const fMeta = fileMap.get(fileId);
      if (!fMeta) {
        return jsonResponse({ error: `File ID ${fileId} not found in drop manifest` }, 404);
      }
      const declaredChunks = fMeta.chunkCount || 1;
      if (chunkIndex >= declaredChunks) {
        return jsonResponse({ error: `Chunk index ${chunkIndex} exceeds declared chunk count ${declaredChunks}` }, 400);
      }
      const key = buildB2ChunkKey(drop.storageId, fileId, chunkIndex);
      urls[`${fileId}:${chunkIndex}`] = await presignB2PutUrl(env, key, 900);
    }

    return jsonResponse({ success: true, urls });
  } catch (err: any) {
    console.error('handlePresignChunks error:', err);
    return jsonResponse({ error: 'Failed to presign chunks' }, 500);
  }
}

// Handler: Verify & Commit Directly Uploaded B2 Chunks into D1 (batched HEAD checks <= 25 chunks/call)
async function handleCommitDirectChunks(
  code: string,
  request: Request,
  env: Env,
  ctx: ExecutionContext
): Promise<Response> {
  try {
    const b2Cfg = getB2Config(env);
    if (!b2Cfg.configured) {
      return jsonResponse({ error: 'Direct B2 uploads are not configured' }, 503);
    }
    if (!/^[A-Z0-9]{4}$/.test(code)) {
      return jsonResponse({ error: 'Invalid drop code format' }, 400);
    }

    const clientIp = request.headers.get('cf-connecting-ip') || request.headers.get('x-forwarded-for') || 'unknown';
    if (isDropRateLimited(`chunk:${clientIp}`, 300)) {
      return jsonResponse({ error: 'Rate limit exceeded. Please wait a minute.' }, 429);
    }

    let body: { chunks?: Array<{ fileId: string; chunkIndex: number }>; finalizeFiles?: string[] };
    try {
      body = await request.json();
    } catch (_) {
      return jsonResponse({ error: 'Invalid JSON body' }, 400);
    }

    const chunks = Array.isArray(body.chunks) ? body.chunks : [];
    const finalizeFiles = Array.isArray(body.finalizeFiles)
      ? Array.from(new Set(body.finalizeFiles.filter((id) => typeof id === 'string' && FILE_ID_RE.test(id))))
      : [];

    if (chunks.length === 0 && finalizeFiles.length === 0) {
      return jsonResponse({ error: 'No chunks or files specified' }, 400);
    }
    if (chunks.length > 25) {
      return jsonResponse({ error: 'Maximum 25 chunks per commit-direct request' }, 400);
    }

    const row = await env.DB.prepare('SELECT * FROM drops WHERE code = ?').bind(code).first<DropRow>();
    if (!row) {
      return jsonResponse({ error: 'Drop not found or expired' }, 404);
    }
    const drop = rowToDrop(row);

    if (!(await verifyUploadToken(request, drop))) {
      return jsonResponse({ error: 'Invalid or missing upload token' }, 403);
    }
    if (!STORAGE_ID_RE.test(drop.storageId)) {
      throw new MissingStorageIdError(code);
    }

    const now = Date.now();
    if (!Number.isFinite(drop.expiresAt) || drop.expiresAt <= now) {
      return jsonResponse({ error: 'Drop has expired' }, 404);
    }

    const fileMap = new Map(drop.files.map((f) => [f.id, f]));

    // Validate chunk references against manifest
    const validated: Array<{ fileId: string; chunkIndex: number; b2Key: string; expectedChunkSize: number; declaredChunks: number }> = [];
    const multiChunkFileIds = new Set<string>();
    for (const item of chunks) {
      const fileId = typeof item?.fileId === 'string' ? item.fileId.trim() : '';
      const chunkIndex = item?.chunkIndex;
      if (!FILE_ID_RE.test(fileId) || !Number.isInteger(chunkIndex) || chunkIndex < 0) {
        return jsonResponse({ error: 'Invalid chunk reference' }, 400);
      }
      const fMeta = fileMap.get(fileId);
      if (!fMeta) {
        return jsonResponse({ error: `File ID ${fileId} not found in drop manifest` }, 404);
      }
      const declaredChunks = fMeta.chunkCount || 1;
      if (chunkIndex >= declaredChunks) {
        return jsonResponse({ error: `Chunk index ${chunkIndex} exceeds declared chunk count ${declaredChunks}` }, 400);
      }
      const expectedChunkSize = fMeta.chunkSize || MAX_CHUNK_SIZE;
      if (!Number.isSafeInteger(expectedChunkSize) || expectedChunkSize <= 0 || expectedChunkSize > MAX_CHUNK_SIZE) {
        return jsonResponse({ error: `Invalid declared chunk size: must be 1..${MAX_CHUNK_SIZE} bytes` }, 400);
      }
      if (declaredChunks > 1) multiChunkFileIds.add(fileId);
      validated.push({
        fileId,
        chunkIndex,
        b2Key: buildB2ChunkKey(drop.storageId, fileId, chunkIndex),
        expectedChunkSize,
        declaredChunks,
      });
    }

    // Ensure no referenced multi-chunk file is already finalized
    if (multiChunkFileIds.size > 0) {
      const ids = Array.from(multiChunkFileIds);
      const placeholders = ids.map(() => '?').join(',');
      const finRows = await env.DB.prepare(
        `SELECT file_id FROM file_meta WHERE storage_id = ? AND file_id IN (${placeholders}) AND finalized = 1`
      )
        .bind(drop.storageId, ...ids)
        .all<{ file_id: string }>();
      if ((finRows.results || []).length > 0) {
        return jsonResponse({ error: 'File already finalized; chunks are immutable' }, 409);
      }
    }

    // Verify all chunks in parallel via HEAD against Backblaze B2
    const headResults = await Promise.all(
      validated.map(async (v) => ({ v, head: await headB2Object(env, v.b2Key) }))
    );

    const missing: Array<{ fileId: string; chunkIndex: number }> = [];
    const badKeys: string[] = [];
    let oversizedErr: string | null = null;
    let mismatchErr: string | null = null;

    for (const { v, head } of headResults) {
      if (!head.exists) {
        missing.push({ fileId: v.fileId, chunkIndex: v.chunkIndex });
        continue;
      }
      const isFinalChunk = v.chunkIndex === v.declaredChunks - 1;
      if (head.size > v.expectedChunkSize) {
        badKeys.push(v.b2Key);
        oversizedErr = `Chunk ${v.fileId}:${v.chunkIndex} exceeds declared size of ${v.expectedChunkSize} bytes`;
      } else if (head.size === 0 || (!isFinalChunk && head.size !== v.expectedChunkSize)) {
        badKeys.push(v.b2Key);
        mismatchErr = `Chunk ${v.fileId}:${v.chunkIndex} size mismatch: expected ${isFinalChunk ? `1..${v.expectedChunkSize}` : v.expectedChunkSize}, got ${head.size}`;
      }
    }

    if (badKeys.length > 0) {
      ctx.waitUntil(deleteB2Objects(env, badKeys));
      if (oversizedErr) return jsonResponse({ error: oversizedErr }, 413);
      return jsonResponse({ error: mismatchErr || 'Chunk size validation failed' }, 400);
    }

    if (missing.length > 0) {
      return jsonResponse({ error: 'One or more chunks missing from B2', missing, retryable: true }, 409);
    }

    // Upsert all verified chunks in one D1 batch
    let totalBytesCommitted = 0;
    if (headResults.length > 0) {
      const stmts = headResults.map(({ v, head }) => {
        totalBytesCommitted += head.size;
        return env.DB.prepare(
          `INSERT INTO file_chunks (storage_id, file_id, chunk_index, size, sanity_asset_id, sanity_url, storage_provider, b2_key, expires_at, created_at)
           VALUES (?, ?, ?, ?, NULL, NULL, 'b2', ?, ?, ?)
           ON CONFLICT(storage_id, file_id, chunk_index) DO UPDATE SET
             size = excluded.size,
             sanity_asset_id = NULL,
             sanity_url = NULL,
             storage_provider = 'b2',
             b2_key = excluded.b2_key,
             expires_at = excluded.expires_at`
        ).bind(drop.storageId, v.fileId, v.chunkIndex, head.size, v.b2Key, drop.expiresAt, now);
      });
      await env.DB.batch(stmts);
    }

    // Optionally finalize multi-chunk files in the same round-trip
    const finalized: string[] = [];
    if (finalizeFiles.length > 0) {
      const finStmts: D1PreparedStatement[] = [];
      for (const fId of finalizeFiles) {
        const fMeta = fileMap.get(fId);
        if (!fMeta) continue;
        const declaredChunks = fMeta.chunkCount || 1;
        if (declaredChunks <= 1) continue;
        const chunkSize = fMeta.chunkSize || MAX_CHUNK_SIZE;
        const chunkRows = await env.DB.prepare(
          'SELECT chunk_index, size FROM file_chunks WHERE storage_id = ? AND file_id = ? ORDER BY chunk_index ASC'
        )
          .bind(drop.storageId, fId)
          .all<{ chunk_index: number; size: number }>();

        const lengths = new Map<number, number>();
        for (const c of chunkRows.results || []) lengths.set(c.chunk_index, c.size);

        let allValid = true;
        for (let i = 0; i < declaredChunks; i++) {
          const len = lengths.get(i);
          if (len === undefined || (i < declaredChunks - 1 ? len !== chunkSize : len < 1 || len > chunkSize)) {
            allValid = false;
            break;
          }
        }
        if (!allValid) {
          return jsonResponse(
            { error: `Cannot finalize ${fId}: upload incomplete`, retryable: true, committedCount: headResults.length },
            409
          );
        }
        const tailLen = lengths.get(declaredChunks - 1) as number;
        const totalSize = (declaredChunks - 1) * chunkSize + tailLen;
        finStmts.push(
          env.DB.prepare(
            `INSERT INTO file_meta (storage_id, file_id, total_size, chunk_size, chunk_count, finalized)
             VALUES (?, ?, ?, ?, ?, 1)
             ON CONFLICT(storage_id, file_id) DO UPDATE SET
               total_size = excluded.total_size,
               chunk_size = excluded.chunk_size,
               chunk_count = excluded.chunk_count,
               finalized = 1`
          ).bind(drop.storageId, fId, totalSize, chunkSize, declaredChunks)
        );
        finalized.push(fId);
      }
      if (finStmts.length > 0) {
        await env.DB.batch(finStmts);
      }
    }

    ctx.waitUntil(
      recordQuotaMetrics(env, {
        rowsWritten: headResults.length + finalized.length,
        sanityUploads: headResults.length,
        sanityBytesStored: totalBytesCommitted,
      })
    );

    return jsonResponse({
      success: true,
      code,
      committedCount: headResults.length,
      finalized,
      storage: 'b2-direct',
    });
  } catch (err: any) {
    if (err instanceof MissingStorageIdError) {
      return jsonResponse({ error: 'Drop uses a retired storage format; re-upload required' }, 410);
    }
    console.error('handleCommitDirectChunks error:', err);
    return jsonResponse({ error: 'Failed to commit direct chunks' }, 500);
  }
}

// Handler: Upload Binary Chunk (Legacy/Fallback Proxy -> B2 or Sanity CDN)
async function handleUploadChunk(
  code: string,
  fileId: string,
  chunkIndex: number,
  request: Request,
  env: Env,
  ctx: ExecutionContext
): Promise<Response> {
  try {
    if (!code || !fileId) {
      return jsonResponse({ error: 'Missing code or file ID' }, 400);
    }
    if (!/^[A-Z0-9]{4}$/.test(code)) {
      return jsonResponse({ error: 'Invalid drop code format' }, 400);
    }
    if (!FILE_ID_RE.test(fileId)) {
      return jsonResponse({ error: 'Invalid file ID format' }, 400);
    }
    if (!Number.isInteger(chunkIndex) || chunkIndex < 0 || chunkIndex > 10000) {
      return jsonResponse({ error: 'Invalid chunk index' }, 400);
    }

    const clientIp = request.headers.get('cf-connecting-ip') || request.headers.get('x-forwarded-for') || 'unknown';
    if (isDropRateLimited(`chunk:${clientIp}`, 300)) {
      return jsonResponse({ error: 'Rate limit exceeded. Please wait a minute.' }, 429);
    }

    const row = await env.DB.prepare('SELECT * FROM drops WHERE code = ?').bind(code).first<DropRow>();
    if (!row) {
      return jsonResponse({ error: 'Drop not found or expired' }, 404);
    }
    const drop = rowToDrop(row);

    if (!(await verifyUploadToken(request, drop))) {
      return jsonResponse({ error: 'Invalid or missing upload token' }, 403);
    }
    if (!STORAGE_ID_RE.test(drop.storageId)) {
      throw new MissingStorageIdError(code);
    }

    const fileMeta = drop.files.find((f) => f.id === fileId);
    if (!fileMeta) {
      return jsonResponse({ error: 'File ID not found in drop manifest' }, 404);
    }

    const declaredChunks = fileMeta.chunkCount || 1;
    if (chunkIndex >= declaredChunks) {
      return jsonResponse({ error: `Chunk index ${chunkIndex} exceeds declared chunk count ${declaredChunks}` }, 400);
    }

    if (declaredChunks > 1) {
      const metaRow = await env.DB.prepare(
        'SELECT finalized FROM file_meta WHERE storage_id = ? AND file_id = ?'
      )
        .bind(drop.storageId, fileId)
        .first<{ finalized: number }>();
      if (metaRow?.finalized === 1) {
        return jsonResponse({ error: 'File already finalized; chunks are immutable' }, 409);
      }
    }

    const expectedChunkSize = fileMeta.chunkSize || MAX_CHUNK_SIZE;
    if (!Number.isSafeInteger(expectedChunkSize) || expectedChunkSize <= 0 || expectedChunkSize > MAX_CHUNK_SIZE) {
      return jsonResponse({ error: `Invalid declared chunk size: must be 1..${MAX_CHUNK_SIZE} bytes` }, 400);
    }

    const now = Date.now();
    if (!Number.isFinite(drop.expiresAt) || drop.expiresAt <= now) {
      return jsonResponse({ error: 'Drop has expired' }, 404);
    }

    const declaredLength = parseInt(request.headers.get('content-length') || '0', 10);
    if (declaredLength > expectedChunkSize) {
      return jsonResponse({ error: `Chunk exceeds declared size of ${expectedChunkSize} bytes` }, 413);
    }

    if (!request.body) {
      return jsonResponse({ error: 'Empty chunk payload' }, 400);
    }

    const isFinalChunk = chunkIndex === declaredChunks - 1;
    const exactBytes = !isFinalChunk ? expectedChunkSize : undefined;
    const b2Cfg = getB2Config(env);

    if (b2Cfg.configured) {
      const b2Key = buildB2ChunkKey(drop.storageId, fileId, chunkIndex);
      const uploaded = await uploadStreamToB2(env, request.body, b2Key, expectedChunkSize, exactBytes);

      if (declaredChunks > 1) {
        const recheckMeta = await env.DB.prepare(
          'SELECT finalized FROM file_meta WHERE storage_id = ? AND file_id = ?'
        )
          .bind(drop.storageId, fileId)
          .first<{ finalized: number }>();
        if (recheckMeta?.finalized === 1) {
          ctx.waitUntil(deleteB2Objects(env, [b2Key]));
          return jsonResponse({ error: 'File already finalized; chunks are immutable' }, 409);
        }
      }

      const prevChunk = await env.DB.prepare(
        'SELECT sanity_asset_id FROM file_chunks WHERE storage_id = ? AND file_id = ? AND chunk_index = ?'
      )
        .bind(drop.storageId, fileId, chunkIndex)
        .first<{ sanity_asset_id: string | null }>();

      await env.DB.prepare(
        `INSERT INTO file_chunks (storage_id, file_id, chunk_index, size, sanity_asset_id, sanity_url, storage_provider, b2_key, expires_at, created_at)
         VALUES (?, ?, ?, ?, NULL, NULL, 'b2', ?, ?, ?)
         ON CONFLICT(storage_id, file_id, chunk_index) DO UPDATE SET
           size = excluded.size,
           sanity_asset_id = NULL,
           sanity_url = NULL,
           storage_provider = 'b2',
           b2_key = excluded.b2_key,
           expires_at = excluded.expires_at`
      )
        .bind(drop.storageId, fileId, chunkIndex, uploaded.size, b2Key, drop.expiresAt, now)
        .run();

      if (prevChunk?.sanity_asset_id) {
        ctx.waitUntil(deleteSanityAssets(env, [prevChunk.sanity_asset_id]));
      }

      ctx.waitUntil(
        recordQuotaMetrics(env, {
          rowsWritten: 1,
          sanityUploads: 1,
          sanityBytesStored: uploaded.size,
        })
      );

      return jsonResponse({
        success: true,
        code,
        fileId,
        chunkIndex,
        bytes: uploaded.size,
        storage: 'b2-direct',
      });
    }

    const asset = await uploadStreamToSanity(
      env,
      request.body,
      `${drop.storageId}_${fileId}_${chunkIndex}.bin`,
      expectedChunkSize,
      exactBytes
    );

    // Guard against concurrent finalization race before committing chunk metadata
    if (declaredChunks > 1) {
      const recheckMeta = await env.DB.prepare(
        'SELECT finalized FROM file_meta WHERE storage_id = ? AND file_id = ?'
      )
        .bind(drop.storageId, fileId)
        .first<{ finalized: number }>();
      if (recheckMeta?.finalized === 1) {
        ctx.waitUntil(deleteSanityAssets(env, [asset.assetId]));
        return jsonResponse({ error: 'File already finalized; chunks are immutable' }, 409);
      }
    }

    // If re-uploading a chunk index, clean up any replaced Sanity asset
    const prevChunk = await env.DB.prepare(
      'SELECT sanity_asset_id FROM file_chunks WHERE storage_id = ? AND file_id = ? AND chunk_index = ?'
    )
      .bind(drop.storageId, fileId, chunkIndex)
      .first<{ sanity_asset_id: string | null }>();

    await env.DB.prepare(
      `INSERT INTO file_chunks (storage_id, file_id, chunk_index, size, sanity_asset_id, sanity_url, storage_provider, b2_key, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'sanity', NULL, ?, ?)
       ON CONFLICT(storage_id, file_id, chunk_index) DO UPDATE SET
         size = excluded.size,
         sanity_asset_id = excluded.sanity_asset_id,
         sanity_url = excluded.sanity_url,
         storage_provider = 'sanity',
         b2_key = NULL,
         expires_at = excluded.expires_at`
    )
      .bind(drop.storageId, fileId, chunkIndex, asset.size, asset.assetId, asset.url, drop.expiresAt, now)
      .run();

    if (prevChunk?.sanity_asset_id && prevChunk.sanity_asset_id !== asset.assetId) {
      ctx.waitUntil(deleteSanityAssets(env, [prevChunk.sanity_asset_id]));
    }

    ctx.waitUntil(
      recordQuotaMetrics(env, {
        rowsWritten: 1,
        sanityUploads: 1,
        sanityBytesStored: asset.size,
      })
    );

    return jsonResponse({
      success: true,
      code,
      fileId,
      chunkIndex,
      bytes: asset.size,
      storage: 'sanity-cdn',
    });
  } catch (err: any) {
    if (err instanceof PayloadTooLargeError) {
      return jsonResponse({ error: err.message }, 413);
    }
    if (err instanceof ChunkValidationError) {
      return jsonResponse({ error: err.message }, 400);
    }
    if (err instanceof MissingStorageIdError) {
      return jsonResponse({ error: 'Drop uses a retired storage format; re-upload required' }, 410);
    }
    console.error('handleUploadChunk error:', err);
    return jsonResponse({ error: 'Failed to upload chunk' }, 500);
  }
}

// Handler: Complete Multi-Chunk File Upload
async function handleCompleteFile(
  code: string,
  fileId: string,
  request: Request,
  env: Env,
  ctx: ExecutionContext
): Promise<Response> {
  try {
    if (!code || !fileId) {
      return jsonResponse({ error: 'Missing code or file ID' }, 400);
    }
    if (!/^[A-Z0-9]{4}$/.test(code)) {
      return jsonResponse({ error: 'Invalid drop code format' }, 400);
    }
    if (!FILE_ID_RE.test(fileId)) {
      return jsonResponse({ error: 'Invalid file ID format' }, 400);
    }

    const row = await env.DB.prepare('SELECT * FROM drops WHERE code = ?').bind(code).first<DropRow>();
    if (!row) {
      return jsonResponse({ error: 'Drop not found or expired' }, 404);
    }
    const drop = rowToDrop(row);

    if (!(await verifyUploadToken(request, drop))) {
      return jsonResponse({ error: 'Invalid or missing upload token' }, 403);
    }

    const fileMeta = drop.files.find((f) => f.id === fileId);
    if (!fileMeta) {
      return jsonResponse({ error: 'File ID not found in drop manifest' }, 404);
    }

    const declaredChunks = fileMeta.chunkCount || 1;
    if (declaredChunks <= 1) {
      return jsonResponse({ error: 'Single-chunk files do not require completion' }, 400);
    }

    const chunkSize = fileMeta.chunkSize || MAX_CHUNK_SIZE;
    if (!Number.isSafeInteger(chunkSize) || chunkSize <= 0 || chunkSize > MAX_CHUNK_SIZE) {
      return jsonResponse({ error: `Invalid declared chunk size: must be 1..${MAX_CHUNK_SIZE} bytes` }, 400);
    }

    const now = Date.now();
    if (!Number.isFinite(drop.expiresAt) || drop.expiresAt <= now) {
      return jsonResponse({ error: 'Drop has expired' }, 404);
    }

    const chunkRows = await env.DB.prepare(
      'SELECT chunk_index, size FROM file_chunks WHERE storage_id = ? AND file_id = ? ORDER BY chunk_index ASC'
    )
      .bind(drop.storageId, fileId)
      .all<{ chunk_index: number; size: number }>();

    const lengths = new Map<number, number>();
    for (const c of chunkRows.results || []) {
      lengths.set(c.chunk_index, c.size);
    }

    const badChunks: number[] = [];
    for (let i = 0; i < declaredChunks; i++) {
      const len = lengths.get(i);
      const valid =
        len !== undefined &&
        (i < declaredChunks - 1 ? len === chunkSize : len >= 1 && len <= chunkSize);
      if (!valid) badChunks.push(i);
    }

    if (badChunks.length > 0) {
      return jsonResponse(
        { error: 'Upload incomplete', missingChunks: badChunks.slice(0, 100), retryable: true },
        409
      );
    }

    const tailLen = lengths.get(declaredChunks - 1) as number;
    const totalSize = (declaredChunks - 1) * chunkSize + tailLen;

    await env.DB.prepare(
      `INSERT INTO file_meta (storage_id, file_id, total_size, chunk_size, chunk_count, finalized)
       VALUES (?, ?, ?, ?, ?, 1)
       ON CONFLICT(storage_id, file_id) DO UPDATE SET
         total_size = excluded.total_size,
         chunk_size = excluded.chunk_size,
         chunk_count = excluded.chunk_count,
         finalized = 1`
    )
      .bind(drop.storageId, fileId, totalSize, chunkSize, declaredChunks)
      .run();

    ctx.waitUntil(recordQuotaMetrics(env, { rowsWritten: 1, rowsRead: declaredChunks }));

    return jsonResponse({ success: true, code, fileId, totalSize, chunkCount: declaredChunks });
  } catch (err: unknown) {
    if (err instanceof MissingStorageIdError) {
      return jsonResponse({ error: 'Drop uses a retired storage format; re-upload required' }, 410);
    }
    console.error('handleCompleteFile failed:', err);
    return jsonResponse({ error: 'Failed to complete upload' }, 500);
  }
}

// Handler: Retrieve Drop (ACID atomic burn-after-read via D1 UPDATE ... RETURNING)
async function handleGetDrop(
  code: string,
  isPeek: boolean,
  request: Request,
  env: Env,
  ctx: ExecutionContext
): Promise<Response> {
  try {
    if (!code) {
      return jsonResponse({ error: 'Code is required' }, 400);
    }

    const clientIp = request.headers.get('cf-connecting-ip') || 'unknown';
    if (isPinLookupBlocked(clientIp)) {
      return jsonResponse({ error: 'Too many invalid PIN attempts. Please wait a minute.' }, 429);
    }

    const now = Date.now();

    if (isPeek) {
      const row = await env.DB.prepare('SELECT * FROM drops WHERE code = ?').bind(code).first<DropRow>();

      if (!row) {
        recordPinFailure(clientIp);
        return jsonResponse({ error: 'Drop not found or has expired' }, 404);
      }

      const drop = rowToDrop(row);

      if (drop.burned) {
        if (drop.burnAt && drop.burnAt <= now) {
          return jsonResponse({ error: 'Drop has expired' }, 404);
        }
        return jsonResponse({
          success: true,
          drop: {
            ...toPublicDrop(drop),
            pickedUp: true,
            pickedUpAt: drop.pickedUpAt || now,
            retrievedCount: Math.max(1, drop.retrievedCount || 1),
            remainingSeconds: 0,
          },
        });
      }

      if (drop.expiresAt <= now) {
        return jsonResponse({ error: 'Drop has expired' }, 404);
      }

      const isPickedUp = Boolean(drop.pickedUpAt) || drop.retrievedCount > 0;
      const etag = `W/"drop-${code}-${drop.retrievedCount}-${isPickedUp ? 'p' : 'w'}-${drop.expiresAt}"`;
      if (request.headers.get('If-None-Match') === etag) {
        return new Response(null, {
          status: 304,
          headers: { ...corsHeaders, ...securityHeaders, ETag: etag, 'Cache-Control': 'no-cache' },
        });
      }

      const remainingSeconds = Math.max(0, Math.floor((drop.expiresAt - now) / 1000));
      return jsonResponse(
        {
          success: true,
          drop: {
            ...toPublicDrop(drop),
            pickedUp: isPickedUp,
            pickedUpAt: drop.pickedUpAt,
            retrievedCount: isPickedUp ? Math.max(1, drop.retrievedCount) : 0,
            remainingSeconds,
          },
        },
        200,
        { ETag: etag, 'Cache-Control': 'no-cache' }
      );
    }

    // Active retrieval (!isPeek): single atomic D1 round-trip handling both normal and burn-after-read drops
    const candidateDownloadToken = generateDownloadToken();
    const candidateDownloadTokenHash = bytesToHex(await sha256(candidateDownloadToken));
    const burnAt = now + BURN_GRACE_PERIOD_MS;

    const updatedRow = await env.DB.prepare(
      `UPDATE drops
       SET burned = CASE WHEN burn_after_read = 1 THEN 1 ELSE burned END,
           retrieved_count = retrieved_count + 1,
           picked_up_at = COALESCE(picked_up_at, ?),
           burn_at = CASE WHEN burn_after_read = 1 THEN ? ELSE burn_at END,
           download_token_hash = CASE WHEN burn_after_read = 1 THEN ? ELSE download_token_hash END
       WHERE code = ? AND burned = 0 AND expires_at > ?
       RETURNING *`
    )
      .bind(now, burnAt, candidateDownloadTokenHash, code, now)
      .first<DropRow>();

    if (!updatedRow) {
      const fallbackRow = await env.DB.prepare('SELECT burned, expires_at FROM drops WHERE code = ?')
        .bind(code)
        .first<{ burned: number; expires_at: number }>();

      if (!fallbackRow) {
        recordPinFailure(clientIp);
        return jsonResponse({ error: 'Drop not found or has expired' }, 404);
      }
      if (fallbackRow.burned === 1) {
        return jsonResponse({ error: 'Drop has already been burned and is no longer available' }, 404);
      }
      return jsonResponse({ error: 'Drop has expired' }, 404);
    }

    ctx.waitUntil(recordQuotaMetrics(env, { rowsWritten: 1, rowsRead: 1 }));

    const updatedDrop = rowToDrop(updatedRow);
    const downloadToken = updatedDrop.burnAfterRead ? candidateDownloadToken : undefined;
    const effectiveExpiry = updatedDrop.burned && updatedDrop.burnAt ? updatedDrop.burnAt : updatedDrop.expiresAt;
    const effectiveRemainingSeconds = Math.max(0, Math.floor((effectiveExpiry - now) / 1000));

    return jsonResponse(
      {
        success: true,
        drop: {
          ...toPublicDrop(updatedDrop),
          pickedUp: true,
          pickedUpAt: updatedDrop.pickedUpAt || now,
          retrievedCount: Math.max(1, updatedDrop.retrievedCount),
          remainingSeconds: effectiveRemainingSeconds,
        },
        ...(downloadToken ? { downloadToken } : {}),
      },
      200,
      { 'Cache-Control': 'private, no-store' }
    );
  } catch (err: unknown) {
    console.error('handleGetDrop error:', err);
    return jsonResponse({ error: 'Failed to fetch drop' }, 500);
  }
}

// Helper: fetch a chunk from either Backblaze B2 (SigV4 signed GET) or legacy Sanity CDN
async function fetchChunkUpstream(
  env: Env,
  chunk: { b2_key?: string | null; sanity_url?: string | null },
  rangeHeader?: string
): Promise<Response> {
  if (chunk.b2_key) {
    return fetchB2Object(env, chunk.b2_key, rangeHeader);
  }
  if (chunk.sanity_url) {
    return rangeHeader
      ? fetch(chunk.sanity_url, { headers: { Range: rangeHeader } })
      : fetch(chunk.sanity_url);
  }
  throw new Error('Chunk has neither b2_key nor sanity_url');
}

// Handler: Stream File (D1 Inline, Backblaze B2 Direct S3, or legacy Sanity CDN with RFC 9110 Range & Backpressure)
async function handleGetFile(
  code: string,
  fileId: string,
  isDownload: boolean,
  request: Request,
  env: Env,
  ctx: ExecutionContext
): Promise<Response> {
  try {
    if (!code || !fileId) {
      return jsonResponse({ error: 'Missing code or file ID' }, 400);
    }

    const rangeHeader = request.headers.get('Range');
    const now = Date.now();

    const row = await env.DB.prepare(
      `SELECT d.*,
              fc.size AS c0_size,
              fc.sanity_url AS c0_sanity_url,
              fc.b2_key AS c0_b2_key,
              fc.inline_b64 AS c0_inline_b64
       FROM drops d
       LEFT JOIN file_chunks fc
         ON fc.storage_id = d.storage_id AND fc.file_id = ? AND fc.chunk_index = 0
       WHERE d.code = ?`
    )
      .bind(fileId, code)
      .first<DropRow & { c0_size: number | null; c0_sanity_url: string | null; c0_b2_key: string | null; c0_inline_b64: string | null }>();
    if (!row) {
      return jsonResponse({ error: 'Drop not found or expired' }, 404);
    }
    const drop = rowToDrop(row);
    const fileMeta: FileEntry | undefined = drop.files?.find((f) => f.id === fileId);
    if (!fileMeta) {
      return jsonResponse({ error: 'File not found or expired' }, 404);
    }

    if (isDropExpired(drop, now)) {
      return jsonResponse({ error: 'Drop has expired' }, 404);
    }

    if (drop.burnAfterRead) {
      if (!drop.burned) {
        return jsonResponse({ error: 'Drop must be opened before files can be downloaded' }, 403);
      }
      if (!(await verifyDownloadToken(request, drop))) {
        return jsonResponse({ error: 'Invalid or missing download token' }, 403);
      }
    }

    if (!STORAGE_ID_RE.test(drop.storageId)) {
      throw new MissingStorageIdError(code);
    }

    const rawName = toWellFormedName(fileMeta.name || `file-${fileId}`);
    const safeAsciiName = rawName.replace(/[^\x20-\x7E]/g, '_').replace(/["\\]/g, '_') || 'download';
    const encodedUtf8Name = encodeURIComponent(rawName).replace(
      /['()*]/g,
      (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
    );
    const contentType = sanitizeContentType(fileMeta.type);
    const dispositionType = isDownload || !INLINE_SAFE_TYPE.test(contentType) ? 'attachment' : 'inline';
    const chunkCount = fileMeta.chunkCount || 1;
    const fileEtag = `W/"file-${code}-${fileId}"`;

    // Safe stream termination helpers
    function safeClose(ctrl: ReadableStreamDefaultController<Uint8Array>) {
      try {
        ctrl.close();
      } catch (_) {}
    }
    function safeError(ctrl: ReadableStreamDefaultController<Uint8Array>, e: unknown) {
      try {
        ctrl.error(e);
      } catch (_) {}
    }

    // 1. Multi-part streaming (chunkCount > 1)
    if (chunkCount > 1) {
      const [metaBatch, chunkListBatch] = await env.DB.batch([
        env.DB.prepare(
          'SELECT total_size, chunk_size, chunk_count, finalized FROM file_meta WHERE storage_id = ? AND file_id = ?'
        ).bind(drop.storageId, fileId),
        env.DB.prepare(
          'SELECT chunk_index, size, sanity_url, b2_key FROM file_chunks WHERE storage_id = ? AND file_id = ? ORDER BY chunk_index ASC'
        ).bind(drop.storageId, fileId),
      ]);

      const metaRow = (metaBatch.results?.[0] as { total_size: number; chunk_size: number; chunk_count: number; finalized: number } | undefined) || null;

      const declaredChunkSize = fileMeta.chunkSize || MAX_CHUNK_SIZE;
      if (
        !metaRow ||
        metaRow.finalized !== 1 ||
        !Number.isSafeInteger(metaRow.total_size) ||
        metaRow.total_size <= 0 ||
        !Number.isSafeInteger(metaRow.chunk_size) ||
        metaRow.chunk_size <= 0 ||
        metaRow.chunk_count !== chunkCount ||
        metaRow.chunk_size !== declaredChunkSize
      ) {
        return jsonResponse(
          { error: 'File metadata missing or not finalized; cannot serve chunked file' },
          409
        );
      }

      const trueTotalSize = metaRow.total_size;
      const chunkSize = metaRow.chunk_size;
      const lastDeclaredChunk = chunkCount - 1;
      const expectedTailLen = trueTotalSize - lastDeclaredChunk * chunkSize;
      if (expectedTailLen <= 0 || expectedTailLen > chunkSize) {
        return jsonResponse({ error: 'Metadata internally inconsistent' }, 500);
      }

      const chunkList = chunkListBatch as { results?: Array<{ chunk_index: number; size: number; sanity_url: string | null; b2_key: string | null }> };

      const chunkMap = new Map<number, { size: number; sanity_url: string | null; b2_key: string | null }>();
      let hasB2Chunk = false;
      for (const c of chunkList.results || []) {
        if (c.b2_key) hasB2Chunk = true;
        chunkMap.set(c.chunk_index, { size: c.size, sanity_url: c.sanity_url, b2_key: c.b2_key });
      }

      const tailRow = chunkMap.get(lastDeclaredChunk);
      if (!tailRow || (!tailRow.b2_key && !tailRow.sanity_url) || tailRow.size === 0) {
        return jsonResponse({ error: `Final chunk ${lastDeclaredChunk} missing or expired` }, 404);
      }
      if (tailRow.size !== expectedTailLen) {
        return jsonResponse({ error: 'Chunk store inconsistent with metadata' }, 500);
      }

      let rangeStart = 0;
      let rangeEnd = trueTotalSize - 1;
      let isPartial = false;

      if (rangeHeader) {
        const parsed = parseRangeHeader(rangeHeader, trueTotalSize);
        if (!parsed) {
          return new Response(null, {
            status: 416,
            headers: {
              ...corsHeaders,
              ...securityHeaders,
              'Cache-Control': 'private, no-store',
              'Content-Range': `bytes */${trueTotalSize}`,
            },
          });
        }
        rangeStart = parsed.start;
        rangeEnd = parsed.end;
        isPartial = true;
      }

      const firstChunk = Math.floor(rangeStart / chunkSize);
      const lastChunk = Math.floor(rangeEnd / chunkSize);
      const bytesToEmit = rangeEnd - rangeStart + 1;

      const firstRow = chunkMap.get(firstChunk);
      const expectedFirstLen = firstChunk < lastDeclaredChunk ? chunkSize : expectedTailLen;
      if (!firstRow || (!firstRow.b2_key && !firstRow.sanity_url) || firstRow.size === 0) {
        return jsonResponse({ error: `Initial chunk ${firstChunk} missing or expired` }, 404);
      }
      if (firstRow.size !== expectedFirstLen) {
        return jsonResponse(
          { error: `Initial chunk ${firstChunk} corrupted: length ${firstRow.size} != expected ${expectedFirstLen}` },
          500
        );
      }

      // Pre-flight verify initial chunk availability before committing headers
      const firstSegStart = Math.max(rangeStart, firstChunk * chunkSize) - firstChunk * chunkSize;
      const firstSegEnd = Math.min(rangeEnd, firstChunk * chunkSize + expectedFirstLen - 1) - firstChunk * chunkSize;
      const firstFetch = await fetchChunkUpstream(env, firstRow, `bytes=${firstSegStart}-${firstSegEnd}`);
      if ((!firstFetch.ok && firstFetch.status !== 206) || !firstFetch.body) {
        return jsonResponse({ error: `Initial chunk ${firstChunk} unavailable on storage backend` }, 404);
      }

      // Stream multi-chunk files chunk-by-chunk using zero-buffering ReadableStream readers
      let cancelled = false;
      let nextChunkIdx = firstChunk;
      let currentReader: ReadableStreamDefaultReader<Uint8Array> | null = null;
      let currentSkipBytes = 0;
      let currentChunkRemaining = 0;
      let emitted = 0;
      let prefetchedFirst: Response | null = firstFetch;

      const stream = new ReadableStream<Uint8Array>(
        {
          async pull(controller) {
            try {
              while (!cancelled) {
                if (!currentReader) {
                  if (nextChunkIdx > lastChunk) {
                    if (emitted >= bytesToEmit) {
                      safeClose(controller);
                    } else {
                      safeError(controller, new Error(`Short read for file ${fileId}: emitted ${emitted} of ${bytesToEmit}`));
                    }
                    return;
                  }

                  const idx = nextChunkIdx++;
                  const cMeta = chunkMap.get(idx);
                  const expectedLen = idx < lastDeclaredChunk ? chunkSize : expectedTailLen;
                  if (!cMeta || (!cMeta.b2_key && !cMeta.sanity_url)) {
                    safeError(controller, new Error(`Missing chunk ${idx} for file ${fileId}`));
                    return;
                  }
                  if (cMeta.size !== expectedLen) {
                    safeError(controller, new Error(`Chunk ${idx} length ${cMeta.size} != expected ${expectedLen}`));
                    return;
                  }

                  const segLocalStart = Math.max(rangeStart, idx * chunkSize) - idx * chunkSize;
                  const segLocalEnd = Math.min(rangeEnd, idx * chunkSize + expectedLen - 1) - idx * chunkSize;
                  const segLen = segLocalEnd - segLocalStart + 1;

                  let res: Response;
                  if (idx === firstChunk && prefetchedFirst) {
                    res = prefetchedFirst;
                    prefetchedFirst = null;
                  } else {
                    res = await fetchChunkUpstream(env, cMeta, `bytes=${segLocalStart}-${segLocalEnd}`);
                  }

                  if (cancelled) {
                    try { await res.body?.cancel(); } catch (_) {}
                    return;
                  }
                  if ((!res.ok && res.status !== 206) || !res.body) {
                    safeError(controller, new Error(`CDN chunk ${idx} unavailable (HTTP ${res.status})`));
                    return;
                  }

                  currentReader = res.body.getReader();
                  // If CDN honored 206 Partial Content, start offset is already applied; if 200, skip leading bytes
                  currentSkipBytes = res.status === 206 ? 0 : segLocalStart;
                  currentChunkRemaining = segLen;
                }

                const { done, value } = await currentReader.read();
                if (cancelled) return;

                if (done) {
                  currentReader = null;
                  if (currentChunkRemaining > 0) {
                    safeError(controller, new Error(`Truncated chunk stream for file ${fileId}`));
                    return;
                  }
                  continue;
                }

                if (!value || value.byteLength === 0) continue;

                let view = value;
                if (currentSkipBytes > 0) {
                  if (view.byteLength <= currentSkipBytes) {
                    currentSkipBytes -= view.byteLength;
                    continue;
                  }
                  view = view.subarray(currentSkipBytes);
                  currentSkipBytes = 0;
                }

                const maxTake = Math.min(currentChunkRemaining, bytesToEmit - emitted);
                if (view.byteLength > maxTake) {
                  view = view.subarray(0, maxTake);
                }

                if (view.byteLength > 0) {
                  controller.enqueue(view);
                  emitted += view.byteLength;
                  currentChunkRemaining -= view.byteLength;
                }

                if (currentChunkRemaining <= 0) {
                  try { await currentReader.cancel(); } catch (_) {}
                  currentReader = null;
                }

                if (emitted >= bytesToEmit) {
                  safeClose(controller);
                }
                return;
              }
            } catch (e) {
              safeError(controller, e);
            }
          },
          async cancel() {
            cancelled = true;
            prefetchedFirst = null;
            if (currentReader) {
              try { await currentReader.cancel(); } catch (_) {}
              currentReader = null;
            }
          },
        },
        { highWaterMark: 0 }
      );

      const headers: Record<string, string> = {
        'Content-Type': contentType,
        'Content-Disposition': `${dispositionType}; filename="${safeAsciiName}"; filename*=UTF-8''${encodedUtf8Name}`,
        'Accept-Ranges': 'bytes',
        ETag: fileEtag,
        'Cache-Control': 'private, no-store',
        'X-Source': hasB2Chunk ? 'Backblaze-B2-Stream' : 'Sanity-CDN-Stream',
        ...corsHeaders,
        ...securityHeaders,
      };
      if (isPartial) {
        headers['Content-Range'] = `bytes ${rangeStart}-${rangeEnd}/${trueTotalSize}`;
      }

      const { readable, writable } = new FixedLengthStream(bytesToEmit);
      ctx.waitUntil(
        stream.pipeTo(writable).catch((e) => {
          console.error(`handleGetFile stream aborted for ${fileId}:`, e);
        })
      );

      return new Response(readable, {
        status: isPartial ? 206 : 200,
        headers,
      });
    }

    // 2. Single chunk (chunk_index = 0): already fetched via LEFT JOIN with drop
    if (row.c0_size === null && row.c0_sanity_url === null && row.c0_b2_key === null && row.c0_inline_b64 === null) {
      return jsonResponse({ error: 'File not found or expired' }, 404);
    }
    const chunk0Row = {
      size: row.c0_size ?? 0,
      sanity_url: row.c0_sanity_url,
      b2_key: row.c0_b2_key,
      inline_b64: row.c0_inline_b64,
    };

    // 2A. D1 Inline bytes (<= 128 KB)
    if (chunk0Row.inline_b64 !== null) {
      const bytes = base64ToUint8Array(chunk0Row.inline_b64);
      const totalSize = bytes.byteLength;

      if (rangeHeader) {
        const range = parseRangeHeader(rangeHeader, totalSize);
        if (!range) {
          return new Response(null, {
            status: 416,
            headers: {
              ...corsHeaders,
              ...securityHeaders,
              'Cache-Control': 'private, no-store',
              'Content-Range': `bytes */${totalSize}`,
            },
          });
        }
        const sliced = bytes.subarray(range.start, range.end + 1);
        return new Response(sliced, {
          status: 206,
          headers: {
            'Content-Type': contentType,
            'Content-Disposition': `${dispositionType}; filename="${safeAsciiName}"; filename*=UTF-8''${encodedUtf8Name}`,
            'Content-Length': sliced.byteLength.toString(),
            'Content-Range': `bytes ${range.start}-${range.end}/${totalSize}`,
            'Accept-Ranges': 'bytes',
            ETag: fileEtag,
            'Cache-Control': 'private, no-store',
            'X-Source': 'Cloudflare-D1-Inline',
            ...corsHeaders,
            ...securityHeaders,
          },
        });
      }

      return new Response(bytes, {
        status: 200,
        headers: {
          'Content-Type': contentType,
          'Content-Disposition': `${dispositionType}; filename="${safeAsciiName}"; filename*=UTF-8''${encodedUtf8Name}`,
          'Content-Length': totalSize.toString(),
          'Accept-Ranges': 'bytes',
          ETag: fileEtag,
          'Cache-Control': 'private, no-store',
          'X-Source': 'Cloudflare-D1-Inline',
          ...corsHeaders,
          ...securityHeaders,
        },
      });
    }

    // 2B. Backblaze B2 or legacy Sanity CDN Single Asset
    if (!chunk0Row.b2_key && !chunk0Row.sanity_url) {
      return jsonResponse({ error: 'File asset location missing' }, 404);
    }

    const singleSourceHeader = chunk0Row.b2_key ? 'Backblaze-B2-Stream' : 'Sanity-CDN-Stream';
    const totalSize = chunk0Row.size;
    if (rangeHeader) {
      const range = parseRangeHeader(rangeHeader, totalSize);
      if (!range) {
        return new Response(null, {
          status: 416,
          headers: {
            ...corsHeaders,
            ...securityHeaders,
            'Cache-Control': 'private, no-store',
            'Content-Range': `bytes */${totalSize}`,
          },
        });
      }
      const cdnRes = await fetchChunkUpstream(env, chunk0Row, `bytes=${range.start}-${range.end}`);
      if ((!cdnRes.ok && cdnRes.status !== 206) || !cdnRes.body) {
        return jsonResponse({ error: 'Upstream file missing from storage backend' }, 404);
      }
      const expectedLen = range.end - range.start + 1;
      const { readable, writable } = new FixedLengthStream(expectedLen);
      if (cdnRes.status === 206) {
        ctx.waitUntil(cdnRes.body.pipeTo(writable).catch(() => {}));
      } else {
        // Fallback if CDN returned full 200 instead of 206: slice exact byte window
        let skip = range.start;
        let rem = expectedLen;
        const slicer = new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, controller) {
            if (rem <= 0) {
              controller.terminate();
              return;
            }
            let view = chunk;
            if (skip > 0) {
              if (view.byteLength <= skip) {
                skip -= view.byteLength;
                return;
              }
              view = view.subarray(skip);
              skip = 0;
            }
            if (view.byteLength > rem) view = view.subarray(0, rem);
            rem -= view.byteLength;
            if (view.byteLength > 0) controller.enqueue(view);
          },
        });
        ctx.waitUntil(cdnRes.body.pipeThrough(slicer).pipeTo(writable).catch(() => {}));
      }

      return new Response(readable, {
        status: 206,
        headers: {
          'Content-Type': contentType,
          'Content-Disposition': `${dispositionType}; filename="${safeAsciiName}"; filename*=UTF-8''${encodedUtf8Name}`,
          'Content-Range': `bytes ${range.start}-${range.end}/${totalSize}`,
          'Accept-Ranges': 'bytes',
          ETag: fileEtag,
          'Cache-Control': 'private, no-store',
          'X-Source': singleSourceHeader,
          ...corsHeaders,
          ...securityHeaders,
        },
      });
    }

    const cdnRes = await fetchChunkUpstream(env, chunk0Row);
    if (!cdnRes.ok || !cdnRes.body) {
      return jsonResponse({ error: 'Upstream file missing from storage backend' }, 404);
    }

    const { readable, writable } = new FixedLengthStream(totalSize);
    ctx.waitUntil(cdnRes.body.pipeTo(writable).catch(() => {}));

    return new Response(readable, {
      status: 200,
      headers: {
        'Content-Type': contentType,
        'Content-Disposition': `${dispositionType}; filename="${safeAsciiName}"; filename*=UTF-8''${encodedUtf8Name}`,
        'Accept-Ranges': 'bytes',
        ETag: fileEtag,
        'Cache-Control': 'private, no-store',
        'X-Source': singleSourceHeader,
        ...corsHeaders,
        ...securityHeaders,
      },
    });
  } catch (err: any) {
    if (err instanceof MissingStorageIdError) {
      return jsonResponse({ error: 'Drop uses a retired storage format; re-upload required' }, 410);
    }
    console.error('handleGetFile error:', err);
    return jsonResponse({ error: 'Failed to download file' }, 500);
  }
}

// Handler: Delete/Revoke Drop
async function handleDeleteDrop(
  code: string,
  request: Request,
  env: Env,
  ctx: ExecutionContext
): Promise<Response> {
  try {
    if (!code) {
      return jsonResponse({ error: 'Code is required' }, 400);
    }

    const row = await env.DB.prepare('SELECT * FROM drops WHERE code = ?').bind(code).first<DropRow>();
    if (!row) {
      return jsonResponse({ error: 'Drop not found or has expired' }, 404);
    }

    const drop = rowToDrop(row);
    if (!(await verifyUploadToken(request, drop))) {
      return jsonResponse({ error: 'Invalid or missing upload token' }, 403);
    }

    await purgeDropsByList(env, [{ code, storage_id: drop.storageId }]);
    ctx.waitUntil(recordQuotaMetrics(env, { rowsRead: 1 }));
    return jsonResponse({ success: true, message: `Drop ${code} deleted` });
  } catch (err: unknown) {
    console.error('handleDeleteDrop error:', err);
    return jsonResponse({ error: 'Failed to delete drop' }, 500);
  }
}

// Handler: WebRTC Send Signal (D1 Directional Mailboxes)
async function handleWebRTCSendSignal(
  code: string,
  request: Request,
  env: Env,
  ctx: ExecutionContext
): Promise<Response> {
  try {
    if (!code) return jsonResponse({ error: 'Room code required' }, 400);
    let body: any;
    try {
      body = (await request.json()) as any;
    } catch (e: any) {
      return jsonResponse({ error: 'Malformed JSON payload', details: e?.message || String(e) }, 400);
    }
    const from = body.from;
    if (!from || (from !== 'sender' && from !== 'receiver')) {
      return jsonResponse({ error: 'Invalid sender identity (must be "sender" or "receiver")' }, 400);
    }

    const targetPeer = from === 'sender' ? 'to_receiver' : 'to_sender';
    const incomingSignals: WebRTCSignal[] = [];
    const now = Date.now();

    if (Array.isArray(body.signals)) {
      for (const s of body.signals) {
        if (s && s.type && s.payload) {
          incomingSignals.push({
            id: s.id || `${s.type}_${now}_${Math.random().toString(36).substring(2, 9)}`,
            from,
            type: s.type,
            payload: s.payload,
            timestamp: s.timestamp || now,
          });
        }
      }
    } else if (body.type && body.payload) {
      incomingSignals.push({
        id: body.id || `${body.type}_${now}_${Math.random().toString(36).substring(2, 9)}`,
        from,
        type: body.type,
        payload: body.payload,
        timestamp: body.timestamp || now,
      });
    }

    if (incomingSignals.length === 0) {
      return jsonResponse({ error: 'No valid signals provided' }, 400);
    }

    const existingCountRow = await env.DB.prepare(
      'SELECT COUNT(*) as cnt FROM webrtc_signals WHERE code = ? AND target_peer = ? AND expires_at > ?'
    )
      .bind(code, targetPeer, now)
      .first<{ cnt: number }>();

    if ((existingCountRow?.cnt || 0) >= 60) {
      return jsonResponse(
        { success: false, warning: 'Room signal mailbox write budget reached for free tier protection.' },
        429
      );
    }

    const expiresAt = now + 120_000;
    const stmts = incomingSignals.slice(0, 25).map((sig) =>
      env.DB.prepare(
        `INSERT OR REPLACE INTO webrtc_signals (id, code, target_peer, from_peer, type, payload_json, timestamp, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        String(sig.id).slice(0, 80),
        code,
        targetPeer,
        from,
        String(sig.type).slice(0, 24),
        JSON.stringify(sig.payload),
        sig.timestamp,
        expiresAt
      )
    );

    await env.DB.batch(stmts);
    ctx.waitUntil(recordQuotaMetrics(env, { rowsWritten: stmts.length }));

    return jsonResponse({ success: true, count: stmts.length });
  } catch (err: any) {
    return jsonResponse({ error: 'Failed to send WebRTC signal: ' + (err?.message || String(err)) }, 500);
  }
}

// Handler: WebRTC Get Signals (D1 Delta Query)
async function handleWebRTCGetSignals(
  code: string,
  forPeer: string,
  url: URL,
  env: Env
): Promise<Response> {
  try {
    if (!code) return jsonResponse({ error: 'Room code required' }, 400);

    const targetPeer = forPeer === 'sender' ? 'to_sender' : 'to_receiver';
    const sinceParam = url.searchParams.get('since');
    const since = sinceParam ? parseInt(sinceParam, 10) || 0 : 0;
    const now = Date.now();

    const rows = await env.DB.prepare(
      `SELECT id, from_peer, type, payload_json, timestamp
       FROM webrtc_signals
       WHERE code = ? AND target_peer = ? AND timestamp > ? AND expires_at > ?
       ORDER BY timestamp ASC
       LIMIT 50`
    )
      .bind(code, targetPeer, since, now)
      .all<{ id: string; from_peer: 'sender' | 'receiver'; type: string; payload_json: string; timestamp: number }>();

    const signals: WebRTCSignal[] = [];
    for (const r of rows.results || []) {
      try {
        signals.push({
          id: r.id,
          from: r.from_peer,
          type: r.type as WebRTCSignal['type'],
          payload: JSON.parse(r.payload_json),
          timestamp: r.timestamp,
        });
      } catch (_) {}
    }

    const latestTimestamp = signals.length > 0 ? Math.max(...signals.map((s) => s.timestamp || 0)) : since;
    return jsonResponse({ success: true, signals, latestTimestamp });
  } catch (err: any) {
    return jsonResponse({ error: 'Failed to get WebRTC signals: ' + (err?.message || String(err)) }, 500);
  }
}
