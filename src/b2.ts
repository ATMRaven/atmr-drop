import { Env } from './types';
import { ChunkValidationError, PayloadTooLargeError } from './sanity';

export interface B2Config {
  configured: boolean;
  endpoint: string;
  region: string;
  bucket: string;
  keyId: string;
  appKey: string;
}

const EMPTY_SHA256_HEX = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const encoder = new TextEncoder();

export function getB2Config(env: Env): B2Config {
  const endpoint = (env.B2_ENDPOINT || '').trim().replace(/\/+$/, '');
  const region = (env.B2_REGION || 'eu-central-003').trim();
  const bucket = (env.B2_BUCKET || '').trim();
  const keyId = (env.B2_KEY_ID || '').trim();
  const appKey = (env.B2_APP_KEY || '').trim();
  const configured = Boolean(endpoint && region && bucket && keyId && appKey);
  return { configured, endpoint, region, bucket, keyId, appKey };
}

export function buildB2ChunkKey(storageId: string, fileId: string, chunkIndex: number): string {
  return `drops/${storageId}/${fileId}/${chunkIndex}.bin`;
}

function encodeRfc3986(str: string): string {
  return encodeURIComponent(str).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

function encodeS3Path(key: string): string {
  return key
    .replace(/^\/+/, '')
    .split('/')
    .map((seg) => encodeRfc3986(seg))
    .join('/');
}

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (const b of bytes) out += b.toString(16).padStart(2, '0');
  return out;
}

async function sha256Hex(data: Uint8Array | string): Promise<string> {
  const buf = typeof data === 'string' ? encoder.encode(data) : data;
  const digest = await crypto.subtle.digest('SHA-256', buf);
  return bytesToHex(new Uint8Array(digest));
}

async function hmacSha256(key: ArrayBuffer | Uint8Array, msg: string): Promise<ArrayBuffer> {
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    key,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  return crypto.subtle.sign('HMAC', cryptoKey, encoder.encode(msg));
}

async function getSigningKey(
  secretKey: string,
  dateStamp: string,
  region: string,
  service = 's3'
): Promise<ArrayBuffer> {
  const kDate = await hmacSha256(encoder.encode(`AWS4${secretKey}`), dateStamp);
  const kRegion = await hmacSha256(kDate, region);
  const kService = await hmacSha256(kRegion, service);
  return hmacSha256(kService, 'aws4_request');
}

function formatAmzDates(date = new Date()): { amzDate: string; dateStamp: string } {
  const iso = date.toISOString().replace(/[:-]|\.\d{3}/g, '');
  return {
    amzDate: iso, // YYYYMMDDTHHMMSSZ
    dateStamp: iso.slice(0, 8), // YYYYMMDD
  };
}

/**
 * Generate an AWS SigV4 presigned PUT URL for direct browser-to-B2 uploads.
 * Signs ONLY `host` with payload hash `UNSIGNED-PAYLOAD` so browsers/XHR never
 * fail with SignatureDoesNotMatch when normalizing Content-Type headers.
 */
export async function presignB2PutUrl(
  env: Env,
  objectKey: string,
  expiresSeconds = 900
): Promise<string> {
  const cfg = getB2Config(env);
  if (!cfg.configured) {
    throw new Error('Backblaze B2 is not configured on Worker');
  }

  const endpointUrl = new URL(cfg.endpoint);
  const host = endpointUrl.host;
  const canonicalUri = `/${encodeRfc3986(cfg.bucket)}/${encodeS3Path(objectKey)}`;
  const { amzDate, dateStamp } = formatAmzDates();
  const credentialScope = `${dateStamp}/${cfg.region}/s3/aws4_request`;
  const clampedExpires = Math.max(60, Math.min(604800, Math.floor(expiresSeconds)));

  const queryParams: Array<[string, string]> = [
    ['X-Amz-Algorithm', 'AWS4-HMAC-SHA256'],
    ['X-Amz-Credential', `${cfg.keyId}/${credentialScope}`],
    ['X-Amz-Date', amzDate],
    ['X-Amz-Expires', String(clampedExpires)],
    ['X-Amz-SignedHeaders', 'host'],
  ];

  const canonicalQuery = queryParams
    .map(([k, v]) => [encodeRfc3986(k), encodeRfc3986(v)] as [string, string])
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join('&');

  const canonicalHeaders = `host:${host}\n`;
  const canonicalRequest = [
    'PUT',
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    'host',
    'UNSIGNED-PAYLOAD',
  ].join('\n');

  const canonicalRequestHash = await sha256Hex(canonicalRequest);
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    canonicalRequestHash,
  ].join('\n');

  const signingKey = await getSigningKey(cfg.appKey, dateStamp, cfg.region, 's3');
  const signature = bytesToHex(new Uint8Array(await hmacSha256(signingKey, stringToSign)));

  return `${cfg.endpoint}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}

/**
 * Perform an AWS SigV4 signed request against Backblaze B2 S3-compatible endpoint.
 * Signs sorted headers: host, x-amz-content-sha256, x-amz-date.
 */
export async function signedB2Fetch(
  env: Env,
  method: string,
  objectKey: string,
  options?: { range?: string; body?: Uint8Array; contentType?: string }
): Promise<Response> {
  const cfg = getB2Config(env);
  if (!cfg.configured) {
    throw new Error('Backblaze B2 is not configured on Worker');
  }

  const endpointUrl = new URL(cfg.endpoint);
  const host = endpointUrl.host;
  const canonicalUri = `/${encodeRfc3986(cfg.bucket)}/${encodeS3Path(objectKey)}`;
  const { amzDate, dateStamp } = formatAmzDates();
  const credentialScope = `${dateStamp}/${cfg.region}/s3/aws4_request`;

  const body = options?.body;
  const payloadHash = body && body.byteLength > 0 ? await sha256Hex(body) : EMPTY_SHA256_HEX;

  const canonicalHeaders =
    `host:${host}\n` +
    `x-amz-content-sha256:${payloadHash}\n` +
    `x-amz-date:${amzDate}\n`;
  const signedHeaders = 'host;x-amz-content-sha256;x-amz-date';

  const canonicalRequest = [
    method.toUpperCase(),
    canonicalUri,
    '',
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const canonicalRequestHash = await sha256Hex(canonicalRequest);
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    canonicalRequestHash,
  ].join('\n');

  const signingKey = await getSigningKey(cfg.appKey, dateStamp, cfg.region, 's3');
  const signature = bytesToHex(new Uint8Array(await hmacSha256(signingKey, stringToSign)));

  const authorization =
    `AWS4-HMAC-SHA256 Credential=${cfg.keyId}/${credentialScope}, ` +
    `SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const headers: Record<string, string> = {
    Authorization: authorization,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
  };
  if (options?.range) {
    headers['Range'] = options.range;
  }
  if (options?.contentType) {
    headers['Content-Type'] = options.contentType;
  }

  return fetch(`${cfg.endpoint}${canonicalUri}`, {
    method: method.toUpperCase(),
    headers,
    body: body ? body : undefined,
  });
}

export async function uploadBufferToB2(
  env: Env,
  bytes: Uint8Array,
  objectKey: string
): Promise<{ key: string; size: number }> {
  if (bytes.byteLength === 0) {
    throw new ChunkValidationError('Cannot upload empty payload to Backblaze B2');
  }

  const res = await signedB2Fetch(env, 'PUT', objectKey, {
    body: bytes,
    contentType: 'application/octet-stream',
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Backblaze B2 upload failed (HTTP ${res.status}): ${errText.slice(0, 300)}`);
  }

  return { key: objectKey, size: bytes.byteLength };
}

/**
 * Consume an incoming chunk stream with strict byte caps and exact-size validation,
 * then upload to Backblaze B2 with a known Content-Length header.
 */
export async function uploadStreamToB2(
  env: Env,
  bodyStream: ReadableStream<Uint8Array>,
  objectKey: string,
  maxBytes: number,
  exactBytes?: number
): Promise<{ key: string; size: number }> {
  const reader = bodyStream.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value || value.byteLength === 0) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      try {
        await reader.cancel();
      } catch (_) {}
      throw new PayloadTooLargeError(`Chunk exceeds declared size of ${maxBytes} bytes`);
    }
    parts.push(value);
  }

  if (total === 0) {
    throw new ChunkValidationError('Empty chunk payload');
  }
  if (exactBytes !== undefined && total !== exactBytes) {
    throw new ChunkValidationError(
      `Chunk size mismatch: expected exactly ${exactBytes} bytes, got ${total}`
    );
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    merged.set(p, offset);
    offset += p.byteLength;
  }

  return uploadBufferToB2(env, merged, objectKey);
}

export async function headB2Object(
  env: Env,
  objectKey: string
): Promise<{ exists: boolean; size: number; etag?: string }> {
  // Use GET with Range: bytes=0-0 instead of HEAD because Cloudflare Workers' outbound HEAD
  // requests can be converted/normalized by the edge runtime, causing SigV4 403 mismatch on B2.
  const res = await signedB2Fetch(env, 'GET', objectKey, { range: 'bytes=0-0' });
  const etag = res.headers.get('etag') || undefined;
  try {
    await res.body?.cancel();
  } catch (_) {}

  if (res.status === 404) {
    return { exists: false, size: 0 };
  }
  if (res.status === 206 || res.status === 416) {
    const contentRange = res.headers.get('content-range') || '';
    const m = contentRange.match(/\/(\d+)$/);
    const total = m ? parseInt(m[1], 10) : 0;
    return {
      exists: true,
      size: Number.isFinite(total) && total >= 0 ? total : 0,
      etag,
    };
  }
  if (res.status === 200) {
    const lenHeader = res.headers.get('content-length') || '0';
    const size = parseInt(lenHeader, 10);
    return {
      exists: true,
      size: Number.isFinite(size) && size >= 0 ? size : 0,
      etag,
    };
  }
  throw new Error(`Backblaze B2 object check failed (HTTP ${res.status}) for ${objectKey}`);
}

export async function fetchB2Object(
  env: Env,
  objectKey: string,
  rangeHeader?: string
): Promise<Response> {
  return signedB2Fetch(env, 'GET', objectKey, rangeHeader ? { range: rangeHeader } : undefined);
}

export async function deleteB2Objects(env: Env, objectKeys: string[]): Promise<number> {
  const cfg = getB2Config(env);
  if (!cfg.configured) return 0;

  const unique = Array.from(new Set(objectKeys.filter((k) => typeof k === 'string' && k.length > 0)));
  if (unique.length === 0) return 0;

  let deleted = 0;
  const BATCH = 10;
  for (let i = 0; i < unique.length; i += BATCH) {
    const slice = unique.slice(i, i + BATCH);
    const results = await Promise.all(
      slice.map(async (key) => {
        try {
          const res = await signedB2Fetch(env, 'DELETE', key);
          return res.ok || res.status === 204 || res.status === 404 ? 1 : 0;
        } catch (err) {
          console.error('deleteB2Objects error:', key, err);
          return 0;
        }
      })
    );
    for (const r of results) deleted += r;
  }

  return deleted;
}
