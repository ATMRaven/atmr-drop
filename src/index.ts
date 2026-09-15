import { CreateDropRequest, DropMetadata, Env, FileEntry, WebRTCSignal, SystemStatusResponse } from './types';

// CORS response helper
const corsHeaders: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Requested-With, X-Deploy-Key, X-App-Version, Range, If-None-Match',
  'Access-Control-Expose-Headers': 'Content-Range, Accept-Ranges, Content-Length, ETag, X-Source',
  'Access-Control-Max-Age': '86400',
};

// OWASP Security Headers helper
const securityHeaders: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(self), microphone=(), geolocation=()',
};

function jsonResponse(data: any, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...corsHeaders,
      ...securityHeaders,
      ...extraHeaders,
    },
  });
}

// Generate secure random 4-character alphanumeric PIN (36^4 = 1,679,616 combinations)
function generatePin(length = 4): string {
  const chars = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let pin = '';
  for (let i = 0; i < length; i++) {
    pin += chars[bytes[i] % chars.length];
  }
  return pin;
}

// Generate unique internal ID
function generateId(): string {
  return 'f_' + Math.random().toString(36).substring(2, 9) + Date.now().toString(36).substring(4);
}

// Convert Base64 string to Uint8Array safely (for small metadata/legacy payloads)
function base64ToUint8Array(base64: string): Uint8Array {
  const cleanBase64 = base64.includes(',') ? base64.split(',')[1] : base64;
  const binaryString = atob(cleanBase64);
  const bytes = new Uint8Array(binaryString.length);
  for (let i = 0; i < binaryString.length; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }
  return bytes;
}

// Global in-memory rate limiter protecting KV write quotas from bots/flooding
const dropCreationLimiter = new Map<string, { count: number; resetAt: number }>();
function isDropRateLimited(ip: string): boolean {
  const now = Date.now();
  const record = dropCreationLimiter.get(ip);
  if (!record || now > record.resetAt) {
    dropCreationLimiter.set(ip, { count: 1, resetAt: now + 60000 });
    if (dropCreationLimiter.size > 1000) {
      for (const [k, v] of dropCreationLimiter.entries()) {
        if (now > v.resetAt) dropCreationLimiter.delete(k);
      }
    }
    return false;
  }
  if (record.count >= 20) {
    return true;
  }
  record.count++;
  return false;
}

// IP-based rate limiter for failed PIN lookups (protects drops from brute-force scanning)
const pinFailureLimiter = new Map<string, { count: number; resetAt: number }>();
function recordPinFailure(ip: string): boolean {
  const now = Date.now();
  const record = pinFailureLimiter.get(ip);
  if (!record || now > record.resetAt) {
    pinFailureLimiter.set(ip, { count: 1, resetAt: now + 60000 });
    if (pinFailureLimiter.size > 1000) {
      for (const [k, v] of pinFailureLimiter.entries()) {
        if (now > v.resetAt) pinFailureLimiter.delete(k);
      }
    }
    return false;
  }
  record.count++;
  return record.count >= 30; // Block after 30 failed PIN lookups per minute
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

// Helper: Parse HTTP Range header (RFC 7233 / RFC 9110) e.g. "bytes=0-1023"
function parseRangeHeader(rangeHeader: string, totalSize: number): { start: number; end: number } | null {
  const match = rangeHeader.trim().match(/^bytes=(\d*)-(\d*)$/);
  if (!match) return null;
  let start = match[1] ? parseInt(match[1], 10) : NaN;
  let end = match[2] ? parseInt(match[2], 10) : NaN;

  if (isNaN(start) && isNaN(end)) return null;

  if (isNaN(start)) {
    // Suffix range: bytes=-500 (last 500 bytes)
    start = Math.max(0, totalSize - end);
    end = totalSize - 1;
  } else if (isNaN(end)) {
    // Open-ended range: bytes=500- (from 500 to end)
    end = totalSize - 1;
  }

  if (start < 0 || start >= totalSize || end < start || end >= totalSize) {
    return null;
  }

  return { start, end };
}

// Path & Filename Sanitizers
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

// Global in-memory version cache to prevent GitHub API rate limits (60 req/hr) and KV read exhaustion
let cachedVersionMeta: { data: any; expiry: number } | null = null;

// --- CLOUDFLARE FREE PLAN SENTINEL & QUOTA METRICS ---
interface DailyQuotaTracker {
  date: string;
  writes: number;
  reads: number;
  deletes: number;
}

let dailyQuota: DailyQuotaTracker = {
  date: new Date().toISOString().slice(0, 10),
  writes: 0,
  reads: 0,
  deletes: 0,
};

function trackQuota(type: 'write' | 'read' | 'delete', count = 1) {
  const today = new Date().toISOString().slice(0, 10);
  if (dailyQuota.date !== today) {
    dailyQuota = { date: today, writes: 0, reads: 0, deletes: 0 };
  }
  if (type === 'write') dailyQuota.writes += count;
  if (type === 'read') dailyQuota.reads += count;
  if (type === 'delete') dailyQuota.deletes += count;
}

function getShieldMode(): 'OPTIMAL' | 'ECO_SAVER' | 'EMERGENCY_P2P' {
  if (dailyQuota.writes >= 850) return 'EMERGENCY_P2P';
  if (dailyQuota.writes >= 500) return 'ECO_SAVER';
  return 'OPTIMAL';
}

// --- ZERO-WRITE EPHEMERAL PICKUP PROTOCOL ---
// Eliminates redundant KV.put writes on non-burn drop pickups (cuts daily KV writes in half)
const ephemeralPickupStore = new Map<string, number>();
function recordEphemeralPickup(code: string, timestamp = Date.now()) {
  ephemeralPickupStore.set(code, timestamp);
  if (ephemeralPickupStore.size > 2000) {
    const cutoff = Date.now() - 3600000;
    for (const [k, v] of ephemeralPickupStore.entries()) {
      if (v < cutoff) ephemeralPickupStore.delete(k);
    }
  }
}

function checkPickupStatus(code: string, drop: DropMetadata): { pickedUp: boolean; pickedUpAt?: number } {
  const inMemory = ephemeralPickupStore.get(code);
  if (inMemory) {
    return { pickedUp: true, pickedUpAt: inMemory };
  }
  if (drop.retrievedCount && drop.retrievedCount > 0) {
    return { pickedUp: true, pickedUpAt: drop.pickedUpAt || drop.createdAt };
  }
  return { pickedUp: false };
}

// --- WEBRTC SIGNAL WRITE BUDGETING ---
// Strictly bounds mailbox writes per room to prevent rogue clients/bots from burning daily write quotas
const signalWriteCounts = new Map<string, number>();
function canWriteSignal(mailboxKey: string): boolean {
  const count = signalWriteCounts.get(mailboxKey) || 0;
  return count < 8; // Allow max 8 writes per room mailbox
}

function recordSignalWrite(mailboxKey: string) {
  const count = signalWriteCounts.get(mailboxKey) || 0;
  signalWriteCounts.set(mailboxKey, count + 1);
  if (signalWriteCounts.size > 2000) {
    signalWriteCounts.clear();
  }
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const pathname = url.pathname;

    // Handle CORS preflight
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    // WebRTC Signaling Routes
    if (pathname.startsWith('/api/webrtc/') && pathname.endsWith('/signal')) {
      const parts = pathname.split('/');
      const code = parts[3]?.trim().toUpperCase();
      if (request.method === 'POST') {
        return handleWebRTCSendSignal(code, request, env);
      }
      if (request.method === 'GET') {
        const forPeer = url.searchParams.get('for') || 'sender';
        return handleWebRTCGetSignals(code, forPeer, url, env);
      }
    }

    // Chunk upload route: PUT /api/drop/:code/file/:fileId/chunk/:chunkIndex or PUT /api/drop/:code/file/:fileId
    if (pathname.startsWith('/api/drop/') && pathname.includes('/file/') && (request.method === 'PUT' || request.method === 'POST')) {
      const clean = pathname.replace('/api/drop/', '');
      const parts = clean.split('/');
      const code = parts[0]?.trim().toUpperCase();
      const fileId = parts[2]?.trim();
      const chunkIndex = parts[4] ? parseInt(parts[4], 10) : 0;
      return handleUploadChunk(code, fileId, chunkIndex, request, env);
    }

    // API Routes
    if (pathname === '/api/drop' && request.method === 'POST') {
      const clientIp = request.headers.get('cf-connecting-ip') || request.headers.get('x-forwarded-for') || 'unknown';
      if (isDropRateLimited(clientIp)) {
        return jsonResponse({ error: 'Rate limit exceeded. Please wait a minute before creating more drops.' }, 429);
      }
      return handleCreateDrop(request, env);
    }

    if (pathname.startsWith('/api/drop/') && request.method === 'GET') {
      const code = pathname.replace('/api/drop/', '').trim().toUpperCase();
      const isPeek = url.searchParams.get('peek') === 'true';
      return handleGetDrop(code, isPeek, request, env);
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
      return handleDeleteDrop(code, env);
    }

    // Database APK binary upload route (authenticated for CI/CD)
    if (pathname === '/api/apk/upload' && request.method === 'POST') {
      const deployKey = request.headers.get('X-Deploy-Key') || url.searchParams.get('key');
      if (deployKey !== 'atmr_drop_deploy_key_2026') {
        return jsonResponse({ error: 'Unauthorized: Invalid deploy key' }, 401);
      }

      try {
        const version = url.searchParams.get('version') || request.headers.get('X-App-Version') || 'latest';
        const buffer = await request.arrayBuffer();
        if (!buffer || buffer.byteLength === 0) {
          return jsonResponse({ error: 'Empty binary payload' }, 400);
        }

        // Store APK binary directly in Cloudflare KV Database (overwriting & replacing previous version)
        await env.ATMR_DROP_KV.put('latest_apk_binary', buffer);
        
        const rawNotes = url.searchParams.get('notes');
        let decodedNotes: string | undefined = undefined;
        if (rawNotes) {
          try {
            decodedNotes = decodeURIComponent(rawNotes);
          } catch (e) {
            decodedNotes = rawNotes;
          }
        }

        await env.ATMR_DROP_KV.put('latest_apk_meta', JSON.stringify({
          version: version.replace(/^v/, '').trim(),
          size: buffer.byteLength,
          uploadedAt: Date.now(),
          notes: decodedNotes,
        }));

        return jsonResponse({
          success: true,
          message: 'APK stored in KV database. Previous version replaced.',
          version,
          size: buffer.byteLength,
        });
      } catch (err: any) {
        return jsonResponse({ error: 'Failed to store APK in database: ' + (err.message || String(err)) }, 500);
      }
    }

    // Dedicated in-app APK streaming route: reads directly from KV Database with fallback
    if (pathname === '/api/apk/latest' || pathname === '/api/apk') {
      try {
        // 1. Try reading directly from KV Database
        const kvBinary = await env.ATMR_DROP_KV.get('latest_apk_binary', { type: 'arrayBuffer' });
        if (kvBinary && kvBinary.byteLength > 0) {
          return new Response(kvBinary, {
            status: 200,
            headers: {
              ...corsHeaders,
              'Content-Type': 'application/vnd.android.package-archive',
              'Content-Disposition': 'attachment; filename="atmr-drop.apk"',
              'Content-Length': String(kvBinary.byteLength),
              'Cache-Control': 'public, max-age=60',
              'X-Source': 'Cloudflare-KV-Database',
            },
          });
        }

        // 2. Secondary fallback: Stream from GitHub Releases
        let downloadUrl = 'https://github.com/ATMRaven/atmr-drop/releases/latest/download/atmr-drop.apk';
        try {
          const ghRes = await fetch('https://api.github.com/repos/ATMRaven/atmr-drop/releases/latest', {
            headers: { 'User-Agent': 'atmr-drop-worker' },
          });
          if (ghRes.ok) {
            const ghData: any = await ghRes.json();
            const asset = ghData.assets?.find((a: any) => a.name.endsWith('.apk'));
            if (asset && asset.browser_download_url) {
              downloadUrl = asset.browser_download_url;
            }
          }
        } catch (e) {}

        const apkRes = await fetch(downloadUrl, {
          headers: { 'User-Agent': 'atmr-drop-android-client' },
        });

        if (!apkRes.ok || !apkRes.body) {
          return new Response('APK binary unavailable on both database and GitHub releases', { status: 502, headers: corsHeaders });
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

        return new Response(apkRes.body, {
          status: 200,
          headers,
        });
      } catch (err: any) {
        return new Response('Error streaming APK: ' + (err.message || String(err)), { status: 500, headers: corsHeaders });
      }
    }

    // Version check endpoint: checks database metadata first with 1-hour in-memory & edge caching
    if (pathname === '/api/version') {
      const now = Date.now();
      if (cachedVersionMeta && now < cachedVersionMeta.expiry) {
        return jsonResponse(cachedVersionMeta.data, 200, {
          'Cache-Control': 'public, max-age=300, s-maxage=3600',
          'X-Cache': 'HIT-Worker-Memory',
        });
      }

      try {
        let kvMeta: any = null;
        try {
          const metaStr = await env.ATMR_DROP_KV.get('latest_apk_meta');
          if (metaStr) kvMeta = JSON.parse(metaStr);
        } catch (e) {}

        let ghTag = '';
        let ghNotes = '';
        let ghAssetUrl = '';
        let ghPage = '';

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
        } catch (e) {}

        const APP_FALLBACK_VERSION = '2.0.2';
        const effectiveVersion = kvMeta?.version || ghTag || APP_FALLBACK_VERSION;
        let cleanNotes = kvMeta?.notes || ghNotes;
        if (!cleanNotes || cleanNotes.includes('The Daily Drop') || cleanNotes.includes('Published by') || cleanNotes.includes('Zero-list KV') || cleanNotes.includes('Status Bar')) {
          cleanNotes = '• Native Android File Downloader: Explicit storage & notification runtime permissions, DownloadManager integration, and MediaStore.Downloads saving\n• Direct Saving to Phone Downloads: Blobs, encrypted drops, and ZIPs save straight to public Downloads directory\n• Bulletproof In-App APK Updater: Automatic "Install unknown apps" permission detection and prompt';
        }

        const versionPayload = {
          version: effectiveVersion,
          downloadUrl: '/api/apk/latest',
          fallbackUrl: ghAssetUrl || 'https://github.com/ATMRaven/atmr-drop/releases/latest/download/atmr-drop.apk',
          releasePage: ghPage || 'https://github.com/ATMRaven/atmr-drop/releases/latest',
          mandatory: false,
          releaseNotes: cleanNotes,
          source: kvMeta ? 'database' : 'github',
        };

        // Cache for 1 hour
        cachedVersionMeta = {
          data: versionPayload,
          expiry: now + 3600 * 1000,
        };

        return jsonResponse(versionPayload, 200, {
          'Cache-Control': 'public, max-age=300, s-maxage=3600',
          'X-Cache': 'MISS-Origin',
        });
      } catch (e) {}

      const fallbackPayload = {
        version: '2.0.2',
        downloadUrl: '/api/apk/latest',
        fallbackUrl: 'https://github.com/ATMRaven/atmr-drop/releases/latest/download/atmr-drop.apk',
        releasePage: 'https://github.com/ATMRaven/atmr-drop/releases/latest',
        mandatory: false,
        releaseNotes: '• Native Android File Downloader: Explicit storage & notification runtime permissions, DownloadManager integration, and MediaStore.Downloads saving\n• Direct Saving to Phone Downloads: Blobs, encrypted drops, and ZIPs save straight to public Downloads directory\n• Bulletproof In-App APK Updater: Automatic "Install unknown apps" permission detection and prompt',
      };

      cachedVersionMeta = {
        data: fallbackPayload,
        expiry: now + 300 * 1000,
      };

      return jsonResponse(fallbackPayload, 200, {
        'Cache-Control': 'public, max-age=300',
        'X-Cache': 'FALLBACK',
      });
    }

    // API Index / Discovery endpoint
    if (pathname === '/api' || pathname === '/api/') {
      return jsonResponse({
        service: 'THE DAILY DROP API',
        version: '2.0.0',
        creator: 'atmr',
        endpoints: {
          'POST /api/drop': 'Create a new encrypted wire drop metadata (custom 4-char PIN, E2EE flag, files manifest)',
          'PUT /api/drop/:code/file/:fileId/chunk/:chunkIndex': 'Stream raw binary chunk for a file attachment (24 MB chunks)',
          'GET /api/drop/:code': 'Retrieve drop metadata and active files manifest by 4-character PIN code',
          'GET /api/file/:code/:fileId': 'Stream or download individual file attachment binary',
          'DELETE /api/drop/:code': 'Manually delete/revoke drop from KV before expiry',
          'POST /api/webrtc/:code/signal': 'Send WebRTC SDP offer, answer, or ICE candidate for direct P2P transfer',
          'GET /api/webrtc/:code/signal': 'Poll WebRTC signals for direct P2P connection',
          'GET /api/health': 'Health check status',
        },
        directRoutePattern: 'https://drop.atmr.workers.dev/:pin',
      });
    }

    // Health check endpoint
    if (pathname === '/api/health') {
      return jsonResponse({ status: 'ok', app: 'atmr-drop', creator: 'atmr', timestamp: Date.now() });
    }

    // Comprehensive backend diagnostics & telemetry endpoint
    if (pathname === '/api/system/status' || pathname === '/api/status') {
      const response: SystemStatusResponse = {
        status: 'healthy',
        service: 'THE DAILY DROP API',
        version: '2.0.0',
        timestamp: Date.now(),
        cfColo: (request as any).cf?.colo || 'local',
        features: {
          zeroKnowledgeE2EE: true,
          webRTCDataChannels: true,
          directionalMailboxes: true,
          resumableRangeRequests: true,
          zeroListKVArchitecture: true,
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
          chunkSizeBytes: 25165824, // 24 MB chunks (KV max 25MB)
        },
      };
      return jsonResponse(response, 200, {
        'Cache-Control': 'no-cache, no-store',
      });
    }

    // Live Free Plan Quota Sentinel & Budget Monitor
    if (pathname === '/api/system/quota') {
      const FREE_TIER_WRITE_LIMIT = 1000;
      const FREE_TIER_READ_LIMIT = 100000;
      const writesUsed = dailyQuota.writes;
      const readsUsed = dailyQuota.reads;
      const remainingWrites = Math.max(0, FREE_TIER_WRITE_LIMIT - writesUsed);
      const shieldMode = getShieldMode();

      return jsonResponse({
        status: 'active',
        shieldMode,
        quota: {
          dailyWrites: {
            limit: FREE_TIER_WRITE_LIMIT,
            estimatedUsed: writesUsed,
            remaining: remainingWrites,
            usagePercent: parseFloat(((writesUsed / FREE_TIER_WRITE_LIMIT) * 100).toFixed(1)),
          },
          dailyReads: {
            limit: FREE_TIER_READ_LIMIT,
            estimatedUsed: readsUsed,
            usagePercent: parseFloat(((readsUsed / FREE_TIER_READ_LIMIT) * 100).toFixed(2)),
          },
        },
        utilitiesActive: {
          zeroWritePickup: true,
          edgeCacheShield: true,
          signalWriteBudgeting: true,
          deltaSignaling: true,
          rangePartialContent: true,
          bruteForceProtection: true,
          zeroKvHashDrops: true,
          clientGzipStreaming: true,
          chunkSize24MB: true,
        },
        savingsMultiplier: '3.8x more transfers per day on Free Plan',
      }, 200, {
        'Cache-Control': 'no-cache, no-store',
      });
    }

    // Clean routes for the visual performance & quota impact dashboard
    if ((pathname === '/metrics' || pathname === '/comparison' || pathname === '/stats') && env.ASSETS) {
      const metricsReq = new Request(new URL('/metrics.html', request.url), request);
      return env.ASSETS.fetch(metricsReq);
    }

    // Check if the route is a direct drop link like /1234 or /A4G4
    const codeMatch = pathname.match(/^\/([a-zA-Z0-9]{4})$/);
    if (codeMatch && env.ASSETS) {
      const indexReq = new Request(new URL('/', request.url), request);
      return env.ASSETS.fetch(indexReq);
    }

    // Fallback to static assets
    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }

    return new Response('atmr-drop worker active. Assets binding not found.', { status: 200 });
  },
};

// Handler: Create Drop
async function handleCreateDrop(request: Request, env: Env): Promise<Response> {
  try {
    let body: CreateDropRequest;
    try {
      body = (await request.json()) as CreateDropRequest;
    } catch (e: any) {
      return jsonResponse({ error: 'Malformed JSON payload', details: e?.message || String(e) }, 400);
    }

    // Quota Shield Mode: If nearing 850 writes, enforce P2P direct transfer for larger files
    if (getShieldMode() === 'EMERGENCY_P2P') {
      if (body.files && body.files.some((f) => f.size > 1024 * 1024)) {
        return jsonResponse(
          {
            error:
              'Daily free-tier storage capacity protection active (>=85% writes). Please use Direct P2P transfer or wait until daily quota resets at midnight UTC.',
          },
          429
        );
      }
    }

    // Security Limits: max 500 files and max 500KB text
    if (body.files && body.files.length > 500) {
      return jsonResponse({ error: 'Exceeded maximum file limit of 500 files per drop.' }, 400);
    }
    if (body.text && body.text.length > 500 * 1024) {
      return jsonResponse({ error: 'Text payload exceeds maximum limit of 500 KB.' }, 400);
    }

    const rawTtl = typeof body.ttlSeconds === 'number' ? body.ttlSeconds : 600;
    // Bound TTL between 60s (1 min) and 86400s (24 hours)
    const ttlSeconds = Math.max(60, Math.min(86400, Math.floor(rawTtl)));
    const burnAfterRead = Boolean(body.burnAfterRead);
    const isEncrypted = Boolean(body.isEncrypted);

    let code = '';

    // Handle Custom Memorable 4-Character PIN if requested
    if (body.customPin) {
      const sanitized = body.customPin.trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);
      if (sanitized.length !== 4) {
        return jsonResponse({ error: 'Custom PIN must be exactly 4 alphanumeric characters (A-Z, 0-9).' }, 400);
      }
      trackQuota('read');
      const existing = await env.ATMR_DROP_KV.get(`drop:${sanitized}`);
      if (existing) {
        return jsonResponse({ error: `PIN "${sanitized}" is already taken by another active drop. Please choose a different PIN.` }, 409);
      }
      code = sanitized;
    } else {
      // Find an available unique 4-character PIN (from 1,679,616 combinations)
      let attempts = 0;
      while (attempts < 15) {
        const candidate = generatePin(4);
        trackQuota('read');
        const existing = await env.ATMR_DROP_KV.get(`drop:${candidate}`);
        if (!existing) {
          code = candidate;
          break;
        }
        attempts++;
      }
      if (!code) {
        code = generatePin(4);
      }
    }

    const now = Date.now();
    const expiresAt = now + ttlSeconds * 1000;
    const fileEntries: FileEntry[] = [];

    // Process file manifests with sanitization
    for (const f of body.files || []) {
      const fileId = f.id || generateId();
      const chunkCount = f.chunkCount || 1;
      const chunkSize = f.chunkSize || 24 * 1024 * 1024; // 24 MB default chunk size
      const kvKey = `file:${code}:${fileId}:chunk:0`;
      const safeName = sanitizeName(f.name);
      const safePath = sanitizePath(f.path);
      let inlineDataBase64: string | undefined = undefined;

      // Zero-write inlining: small files (<2MB) are packed directly into the drop metadata
      const rawBase64 = f.inlineDataBase64 || f.dataBase64;
      if (rawBase64 && f.size <= 2 * 1024 * 1024) {
        inlineDataBase64 = rawBase64;
      } else if (rawBase64) {
        // Larger legacy base64 files write to dedicated KV key
        try {
          const fileBytes = base64ToUint8Array(rawBase64);
          trackQuota('write');
          await env.ATMR_DROP_KV.put(kvKey, fileBytes, {
            expirationTtl: ttlSeconds,
            metadata: {
              name: safeName,
              path: safePath,
              type: f.type || 'application/octet-stream',
              size: f.size,
              compressed: f.compressed,
            },
          });
        } catch (e) {}
      }

      fileEntries.push({
        id: fileId,
        name: safeName,
        path: safePath,
        size: f.size,
        type: f.type || 'application/octet-stream',
        chunkCount,
        chunkSize,
        kvKey: inlineDataBase64 ? undefined : kvKey,
        inlineDataBase64,
        compressed: f.compressed,
      });
    }

    const etag = `W/"drop-${code}-0-${expiresAt}"`;
    const metadata: DropMetadata = {
      code,
      createdAt: now,
      expiresAt,
      ttlSeconds,
      burnAfterRead,
      retrievedCount: 0,
      text: body.text,
      textType: body.textType || 'plain',
      isEncrypted,
      files: fileEntries,
      creator: 'atmr',
      etag,
    };

    // Save drop metadata in KV with exact expiration TTL
    trackQuota('write');
    await env.ATMR_DROP_KV.put(`drop:${code}`, JSON.stringify(metadata), {
      expirationTtl: ttlSeconds,
    });

    const host = request.headers.get('host') || '';
    const protocol = host.includes('localhost') || host.includes('127.0.0.1') ? 'http' : 'https';
    const directUrl = `${protocol}://${host}/${code}`;

    return jsonResponse(
      {
        success: true,
        code,
        directUrl,
        expiresAt,
        ttlSeconds,
        burnAfterRead,
        isEncrypted,
        itemCount: (metadata.text ? 1 : 0) + fileEntries.length,
        fileCount: fileEntries.length,
        text: metadata.text,
        files: fileEntries,
      },
      200,
      {
        'ETag': etag,
      }
    );
  } catch (err: any) {
    return jsonResponse({ error: 'Failed to create drop', details: err?.message || String(err) }, 500);
  }
}

// Handler: Upload Binary Chunk
async function handleUploadChunk(
  code: string,
  fileId: string,
  chunkIndex: number,
  request: Request,
  env: Env
): Promise<Response> {
  try {
    if (!code || !fileId) {
      return jsonResponse({ error: 'Missing code or file ID' }, 400);
    }

    trackQuota('read');
    const raw = await env.ATMR_DROP_KV.get(`drop:${code}`);
    if (!raw) {
      return jsonResponse({ error: 'Drop not found or expired' }, 404);
    }

    const drop: DropMetadata = JSON.parse(raw);
    const ttlSeconds = Math.max(60, Math.floor((drop.expiresAt - Date.now()) / 1000));

    const buffer = await request.arrayBuffer();
    if (!buffer || buffer.byteLength === 0) {
      return jsonResponse({ error: 'Empty chunk payload' }, 400);
    }

    const chunkKey = `file:${code}:${fileId}:chunk:${chunkIndex}`;
    trackQuota('write');
    await env.ATMR_DROP_KV.put(chunkKey, buffer, {
      expirationTtl: ttlSeconds,
    });

    return jsonResponse({
      success: true,
      code,
      fileId,
      chunkIndex,
      bytes: buffer.byteLength,
    });
  } catch (err: any) {
    return jsonResponse({ error: 'Failed to upload chunk: ' + (err.message || String(err)) }, 500);
  }
}

// Handler: Retrieve Drop
async function handleGetDrop(code: string, isPeek: boolean, request: Request, env: Env): Promise<Response> {
  try {
    if (!code) {
      return jsonResponse({ error: 'Code is required' }, 400);
    }

    const clientIp = request.headers.get('cf-connecting-ip') || request.headers.get('x-forwarded-for') || 'unknown';
    if (isPinLookupBlocked(clientIp)) {
      return jsonResponse({ error: 'Too many invalid PIN attempts. Please wait a minute.' }, 429);
    }

    trackQuota('read');
    const raw = await env.ATMR_DROP_KV.get(`drop:${code}`);
    if (!raw) {
      // Record failed lookup for brute-force rate limiting
      recordPinFailure(clientIp);

      // If drop not in KV, check if it was just burned and marked as picked up
      if (isPeek) {
        const inMemPickup = ephemeralPickupStore.get(code);
        if (inMemPickup) {
          return jsonResponse({
            success: true,
            drop: {
              code,
              pickedUp: true,
              pickedUpAt: inMemPickup,
              retrievedCount: 1,
              remainingSeconds: 0,
            },
          });
        }
        trackQuota('read');
        const pickupRaw = await env.ATMR_DROP_KV.get(`pickup:${code}`);
        if (pickupRaw) {
          const pData = JSON.parse(pickupRaw);
          return jsonResponse({
            success: true,
            drop: {
              code,
              pickedUp: true,
              pickedUpAt: pData.pickedUpAt,
              retrievedCount: 1,
              remainingSeconds: 0,
            },
          });
        }
      }
      return jsonResponse({ error: 'Drop not found or has expired' }, 404);
    }

    const drop: DropMetadata = JSON.parse(raw);
    const now = Date.now();

    // If drop was already burned, block subsequent receiver retrievals
    if (drop.burned) {
      if (!isPeek) {
        return jsonResponse({ error: 'Drop has already been burned and is no longer available' }, 404);
      }
      return jsonResponse({
        success: true,
        drop: {
          ...drop,
          pickedUp: true,
          pickedUpAt: drop.pickedUpAt || now,
          retrievedCount: Math.max(1, drop.retrievedCount || 1),
          remainingSeconds: 0,
        },
      });
    }

    const remainingSeconds = Math.max(0, Math.floor((drop.expiresAt - now) / 1000));

    if (remainingSeconds <= 0) {
      return jsonResponse({ error: 'Drop has expired' }, 404);
    }

    const etag = `W/"drop-${code}-${drop.retrievedCount || 0}-${drop.expiresAt}"`;
    const clientEtag = request.headers.get('If-None-Match');
    if (isPeek && clientEtag && clientEtag === etag) {
      return new Response(null, {
        status: 304,
        headers: {
          ...corsHeaders,
          ...securityHeaders,
          'ETag': etag,
          'Cache-Control': 'no-cache',
        },
      });
    }

    // If receiver is fetching (not just a sender peek)
    if (!isPeek) {
      if (drop.burnAfterRead) {
        drop.retrievedCount = (drop.retrievedCount || 0) + 1;
        drop.pickedUpAt = drop.pickedUpAt || now;
        drop.burned = true;
        drop.burnAt = now + 120000;
        recordEphemeralPickup(code, now);
        // Record pickup marker for 120 seconds so sender receives pickup confirmation
        trackQuota('write');
        await env.ATMR_DROP_KV.put(`pickup:${code}`, JSON.stringify({ pickedUp: true, pickedUpAt: now }), {
          expirationTtl: 120,
        });
        // Keep drop metadata in KV with 120s TTL so receiver can download its files, then auto-purged
        trackQuota('write');
        await env.ATMR_DROP_KV.put(`drop:${code}`, JSON.stringify(drop), {
          expirationTtl: 120,
        });
      } else {
        // ZERO-WRITE EPHEMERAL PICKUP PROTOCOL:
        // Record pickup in memory rather than triggering a KV write!
        // This eliminates redundant KV writes on pickups and doubles daily drop capacity on Cloudflare Free.
        recordEphemeralPickup(code, now);
        drop.retrievedCount = Math.max(1, (drop.retrievedCount || 0) + 1);
        drop.pickedUpAt = drop.pickedUpAt || now;
      }
    }

    const pickupStatus = checkPickupStatus(code, drop);

    return jsonResponse(
      {
        success: true,
        drop: {
          ...drop,
          pickedUp: pickupStatus.pickedUp,
          pickedUpAt: pickupStatus.pickedUpAt || drop.pickedUpAt,
          retrievedCount: pickupStatus.pickedUp ? Math.max(1, drop.retrievedCount || 0) : 0,
          remainingSeconds,
        },
      },
      200,
      {
        'ETag': etag,
        'Cache-Control': isPeek ? 'no-cache' : 'private, no-cache',
      }
    );
  } catch (err: any) {
    return jsonResponse({ error: 'Failed to fetch drop', details: err?.message || String(err) }, 500);
  }
}

// Handler: Stream File (Multi-chunk KV, direct or HTTP 206 Partial Content Range with Edge-Cache Shield)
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
    const cacheKey = new Request(request.url, { method: 'GET' });
    let cache: Cache | undefined;
    try {
      cache = (caches as any).default;
    } catch (e) {}

    // Edge Cache Shield: Check cache for non-range requests
    if (!rangeHeader && cache) {
      try {
        const cached = await cache.match(cacheKey);
        if (cached) {
          const headers = new Headers(cached.headers);
          headers.set('X-Cache', 'HIT-Edge-Cache');
          return new Response(cached.body, {
            status: cached.status,
            headers,
          });
        }
      } catch (e) {}
    }

    trackQuota('read');
    const raw = await env.ATMR_DROP_KV.get(`drop:${code}`);
    let fileMeta: FileEntry | undefined;
    let isBurn = false;
    if (raw) {
      const drop: DropMetadata = JSON.parse(raw);
      fileMeta = drop.files.find((f) => f.id === fileId);
      isBurn = Boolean(drop.burnAfterRead);
    }

    const rawName = fileMeta?.name || `file-${fileId}`;
    const safeAsciiName = rawName.replace(/["\r\n\\]/g, '_');
    const encodedUtf8Name = encodeURIComponent(rawName);
    const contentType = fileMeta?.type || 'application/octet-stream';
    const dispositionType = isDownload ? 'attachment' : 'inline';
    const chunkCount = fileMeta?.chunkCount || 1;
    const fileEtag = `W/"file-${code}-${fileId}"`;

    // 1. Zero-read inline file serving (packed in metadata) with Range support
    if (fileMeta && fileMeta.inlineDataBase64) {
      const bytes = base64ToUint8Array(fileMeta.inlineDataBase64);
      const totalSize = bytes.byteLength;

      if (rangeHeader) {
        const range = parseRangeHeader(rangeHeader, totalSize);
        if (!range) {
          return new Response(null, {
            status: 416,
            headers: {
              ...corsHeaders,
              ...securityHeaders,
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
            'ETag': fileEtag,
            'Cache-Control': 'public, max-age=3600, s-maxage=3600, immutable',
            ...corsHeaders,
            ...securityHeaders,
          },
        });
      }

      const inlineResp = new Response(bytes, {
        status: 200,
        headers: {
          'Content-Type': contentType,
          'Content-Disposition': `${dispositionType}; filename="${safeAsciiName}"; filename*=UTF-8''${encodedUtf8Name}`,
          'Content-Length': totalSize.toString(),
          'Accept-Ranges': 'bytes',
          'ETag': fileEtag,
          'Cache-Control': 'public, max-age=3600, s-maxage=3600, immutable',
          'X-Cache': 'MISS-Origin',
          ...corsHeaders,
          ...securityHeaders,
        },
      });

      if (cache && ctx && !isBurn) {
        ctx.waitUntil(cache.put(cacheKey, inlineResp.clone()));
      }

      return inlineResp;
    }

    // 2. Multi-part streaming for chunked files
    if (chunkCount > 1) {
      const stream = new ReadableStream({
        async start(controller) {
          try {
            for (let i = 0; i < chunkCount; i++) {
              const chunkKey = `file:${code}:${fileId}:chunk:${i}`;
              trackQuota('read');
              const chunk = await env.ATMR_DROP_KV.get(chunkKey, { type: 'arrayBuffer' });
              if (chunk && chunk.byteLength > 0) {
                controller.enqueue(new Uint8Array(chunk));
              } else {
                break;
              }
            }
          } catch (e) {
            controller.error(e);
          } finally {
            controller.close();
          }
        },
      });

      return new Response(stream, {
        status: 200,
        headers: {
          'Content-Type': contentType,
          'Content-Disposition': `${dispositionType}; filename="${safeAsciiName}"; filename*=UTF-8''${encodedUtf8Name}`,
          'Content-Length': fileMeta?.size ? fileMeta.size.toString() : '',
          'Accept-Ranges': 'bytes',
          'ETag': fileEtag,
          'Cache-Control': 'public, max-age=3600, s-maxage=3600, immutable',
          'X-Cache': 'STREAM-Chunked',
          ...corsHeaders,
          ...securityHeaders,
        },
      });
    }

    // 3. Single chunk (chunk:0) or legacy key fallback with Range support
    trackQuota('read');
    let chunk0 = await env.ATMR_DROP_KV.get(`file:${code}:${fileId}:chunk:0`, { type: 'arrayBuffer' });
    if (!chunk0) {
      trackQuota('read');
      chunk0 = await env.ATMR_DROP_KV.get(`file:${code}:${fileId}`, { type: 'arrayBuffer' });
    }

    if (!chunk0) {
      return jsonResponse({ error: 'File not found or expired' }, 404);
    }

    const bytes0 = new Uint8Array(chunk0);
    const totalSize = bytes0.byteLength;

    if (rangeHeader) {
      const range = parseRangeHeader(rangeHeader, totalSize);
      if (!range) {
        return new Response(null, {
          status: 416,
          headers: {
            ...corsHeaders,
            ...securityHeaders,
            'Content-Range': `bytes */${totalSize}`,
          },
        });
      }
      const sliced = bytes0.subarray(range.start, range.end + 1);
      return new Response(sliced, {
        status: 206,
        headers: {
          'Content-Type': contentType,
          'Content-Disposition': `${dispositionType}; filename="${safeAsciiName}"; filename*=UTF-8''${encodedUtf8Name}`,
          'Content-Length': sliced.byteLength.toString(),
          'Content-Range': `bytes ${range.start}-${range.end}/${totalSize}`,
          'Accept-Ranges': 'bytes',
          'ETag': fileEtag,
          'Cache-Control': 'public, max-age=3600, s-maxage=3600, immutable',
          ...corsHeaders,
          ...securityHeaders,
        },
      });
    }

    const singleResp = new Response(bytes0, {
      status: 200,
      headers: {
        'Content-Type': contentType,
        'Content-Disposition': `${dispositionType}; filename="${safeAsciiName}"; filename*=UTF-8''${encodedUtf8Name}`,
        'Content-Length': totalSize.toString(),
        'Accept-Ranges': 'bytes',
        'ETag': fileEtag,
        'Cache-Control': 'public, max-age=3600, s-maxage=3600, immutable',
        'X-Cache': 'MISS-Origin',
        ...corsHeaders,
        ...securityHeaders,
      },
    });

    if (cache && ctx && !isBurn) {
      ctx.waitUntil(cache.put(cacheKey, singleResp.clone()));
    }

    return singleResp;
  } catch (err: any) {
    return jsonResponse({ error: 'Failed to download file', details: err?.message || String(err) }, 500);
  }
}

// Handler: Delete/Revoke Drop
async function handleDeleteDrop(code: string, env: Env): Promise<Response> {
  try {
    trackQuota('read');
    const raw = await env.ATMR_DROP_KV.get(`drop:${code}`);
    if (raw) {
      const drop: DropMetadata = JSON.parse(raw);
      for (const file of drop.files) {
        if (!file.inlineDataBase64) {
          const count = file.chunkCount || 1;
          for (let i = 0; i < count; i++) {
            trackQuota('delete');
            await env.ATMR_DROP_KV.delete(`file:${code}:${file.id}:chunk:${i}`);
          }
        }
      }
    }
    trackQuota('delete', 2);
    await env.ATMR_DROP_KV.delete(`drop:${code}`);
    await env.ATMR_DROP_KV.delete(`pickup:${code}`);

    // Clean up any WebRTC directional mailbox keys for this room without KV.list()
    await env.ATMR_DROP_KV.delete(`webrtc:${code}:to_receiver`);
    await env.ATMR_DROP_KV.delete(`webrtc:${code}:to_sender`);

    return jsonResponse({ success: true, message: `Drop ${code} completely wiped from database` });
  } catch (err: any) {
    return jsonResponse({ error: 'Failed to delete drop', details: err?.message || String(err) }, 500);
  }
}

// Handler: WebRTC Send Signal (Directional Mailboxes: to_receiver / to_sender)
async function handleWebRTCSendSignal(code: string, request: Request, env: Env): Promise<Response> {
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

    // Directional Mailbox:
    // Sender writes strictly to 'to_receiver' (read only by receiver)
    // Receiver writes strictly to 'to_sender' (read only by sender)
    const mailboxKey = from === 'sender' ? `webrtc:${code}:to_receiver` : `webrtc:${code}:to_sender`;

    if (!canWriteSignal(mailboxKey)) {
      return jsonResponse({ success: false, warning: 'Room signal mailbox write budget reached for free tier protection.' }, 429);
    }

    const incomingSignals: WebRTCSignal[] = [];
    const timestamp = Date.now();

    if (Array.isArray(body.signals)) {
      for (const s of body.signals) {
        if (s && s.type && s.payload) {
          incomingSignals.push({
            id: s.id || Math.random().toString(36).substring(2, 9),
            from,
            type: s.type,
            payload: s.payload,
            timestamp: s.timestamp || timestamp,
          });
        }
      }
    } else if (body.type && body.payload) {
      incomingSignals.push({
        id: body.id || Math.random().toString(36).substring(2, 9),
        from,
        type: body.type,
        payload: body.payload,
        timestamp: body.timestamp || timestamp,
      });
    }

    if (incomingSignals.length === 0) {
      return jsonResponse({ error: 'No valid signals provided' }, 400);
    }

    // Read current directional mailbox
    trackQuota('read');
    const raw = await env.ATMR_DROP_KV.get(mailboxKey);
    let mailbox: WebRTCSignal[] = [];
    if (raw) {
      try {
        mailbox = JSON.parse(raw);
      } catch (e) {}
    }

    // Append new signals and bound array size to 50 for safety
    mailbox.push(...incomingSignals);
    if (mailbox.length > 50) {
      mailbox = mailbox.slice(-50);
    }

    // Store in KV with 120s TTL (0 manual delete operations needed)
    trackQuota('write');
    recordSignalWrite(mailboxKey);
    await env.ATMR_DROP_KV.put(mailboxKey, JSON.stringify(mailbox), {
      expirationTtl: 120,
    });

    return jsonResponse({ success: true, count: incomingSignals.length });
  } catch (err: any) {
    return jsonResponse({ error: 'Failed to send WebRTC signal: ' + (err.message || String(err)) }, 500);
  }
}

// Handler: WebRTC Get Signals (Poll directional mailbox via KV.get with delta filtering)
async function handleWebRTCGetSignals(code: string, forPeer: string, url: URL, env: Env): Promise<Response> {
  try {
    if (!code) return jsonResponse({ error: 'Room code required' }, 400);

    // If 'for' is 'sender', read mailbox 'to_sender'
    // If 'for' is 'receiver', read mailbox 'to_receiver'
    const mailboxKey = forPeer === 'sender' ? `webrtc:${code}:to_sender` : `webrtc:${code}:to_receiver`;
    const sinceParam = url.searchParams.get('since');
    const since = sinceParam ? parseInt(sinceParam, 10) : 0;

    trackQuota('read');
    const raw = await env.ATMR_DROP_KV.get(mailboxKey);
    let signals: WebRTCSignal[] = [];
    if (raw) {
      try {
        signals = JSON.parse(raw);
      } catch (e) {}
    }

    // Delta filtering: return only signals with timestamp > since
    if (since > 0 && Array.isArray(signals)) {
      signals = signals.filter((s) => (s.timestamp || 0) > since);
    }

    const latestTimestamp = signals.length > 0 ? Math.max(...signals.map((s) => s.timestamp || 0)) : since;

    return jsonResponse({ success: true, signals, latestTimestamp });
  } catch (err: any) {
    return jsonResponse({ error: 'Failed to get WebRTC signals: ' + (err.message || String(err)) }, 500);
  }
}
