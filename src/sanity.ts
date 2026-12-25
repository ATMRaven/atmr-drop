import { Env } from './types';

export interface SanityAssetDoc {
  assetId: string;
  url: string;
  size: number;
  sha1hash?: string;
}

export class PayloadTooLargeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PayloadTooLargeError';
  }
}

export class ChunkValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ChunkValidationError';
  }
}

export function getSanityConfig(env: Env): {
  token: string | null;
  projectId: string;
  dataset: string;
} {
  return {
    token: env.SANITY_API_TOKEN || null,
    projectId: env.SANITY_PROJECT_ID || 'euj2nlmm',
    dataset: env.SANITY_DATASET || 'atmr-drop',
  };
}

/**
 * Stream an incoming request body directly to Sanity's Asset API without buffering
 * the entire chunk in Worker V8 heap memory. Enforces strict byte cap and exact/min
 * size guarantees before committing.
 */
export async function uploadStreamToSanity(
  env: Env,
  bodyStream: ReadableStream<Uint8Array>,
  filename: string,
  maxBytes: number,
  exactBytes?: number
): Promise<SanityAssetDoc> {
  const cfg = getSanityConfig(env);
  if (!cfg.token) {
    throw new Error('SANITY_API_TOKEN secret is not configured on Worker');
  }

  let total = 0;
  let abortedReason: Error | null = null;

  const countingTransform = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      if (chunk && chunk.byteLength > 0) {
        total += chunk.byteLength;
        if (total > maxBytes) {
          abortedReason = new PayloadTooLargeError(`Chunk exceeds declared size of ${maxBytes} bytes`);
          controller.error(abortedReason);
          return;
        }
        controller.enqueue(chunk);
      }
    },
    flush(controller) {
      if (total === 0) {
        abortedReason = new ChunkValidationError('Empty chunk payload');
        controller.error(abortedReason);
        return;
      }
      if (exactBytes !== undefined && total !== exactBytes) {
        abortedReason = new ChunkValidationError(
          `Chunk size mismatch: expected exactly ${exactBytes} bytes, got ${total}`
        );
        controller.error(abortedReason);
        return;
      }
    },
  });

  const pipedStream = bodyStream.pipeThrough(countingTransform);
  const endpoint = `https://${cfg.projectId}.api.sanity.io/v2021-06-07/assets/files/${cfg.dataset}?filename=${encodeURIComponent(filename)}`;

  let res: Response;
  try {
    res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        'Content-Type': 'application/octet-stream',
      },
      body: pipedStream,
      // @ts-ignore - Cloudflare Workers / WinterCG streaming request body
      duplex: 'half',
    });
  } catch (err) {
    if (abortedReason) throw abortedReason;
    throw err;
  }

  if (abortedReason) {
    // Defensive cleanup if Sanity somehow returned a document despite stream abort
    try {
      if (res.ok) {
        const maybeJson: any = await res.json();
        if (maybeJson?.document?._id) {
          await deleteSanityAssets(env, [maybeJson.document._id]);
        }
      }
    } catch (_) {}
    throw abortedReason;
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Sanity upload failed (HTTP ${res.status}): ${errText.slice(0, 300)}`);
  }

  const data: any = await res.json();
  const doc = data?.document;
  if (!doc?._id || !doc?.url) {
    throw new Error('Sanity upload returned malformed asset document');
  }

  const committedSize = typeof doc.size === 'number' ? doc.size : total;
  if (committedSize === 0 || committedSize > maxBytes || (exactBytes !== undefined && committedSize !== exactBytes)) {
    await deleteSanityAssets(env, [doc._id]);
    throw new ChunkValidationError(
      `Committed asset size mismatch: expected ${exactBytes ?? `1..${maxBytes}`}, got ${committedSize}`
    );
  }

  return {
    assetId: doc._id,
    url: doc.url,
    size: committedSize,
    sha1hash: doc.sha1hash,
  };
}

/**
 * Upload an in-memory Uint8Array directly to Sanity Asset API.
 */
export async function uploadBufferToSanity(
  env: Env,
  bytes: Uint8Array,
  filename: string
): Promise<SanityAssetDoc> {
  const cfg = getSanityConfig(env);
  if (!cfg.token) {
    throw new Error('SANITY_API_TOKEN secret is not configured on Worker');
  }
  if (bytes.byteLength === 0) {
    throw new ChunkValidationError('Cannot upload empty payload to Sanity');
  }

  const endpoint = `https://${cfg.projectId}.api.sanity.io/v2021-06-07/assets/files/${cfg.dataset}?filename=${encodeURIComponent(filename)}`;
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cfg.token}`,
      'Content-Type': 'application/octet-stream',
    },
    body: bytes,
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Sanity buffer upload failed (HTTP ${res.status}): ${errText.slice(0, 300)}`);
  }

  const data: any = await res.json();
  const doc = data?.document;
  if (!doc?._id || !doc?.url) {
    throw new Error('Sanity buffer upload returned malformed asset document');
  }

  return {
    assetId: doc._id,
    url: doc.url,
    size: typeof doc.size === 'number' ? doc.size : bytes.byteLength,
    sha1hash: doc.sha1hash,
  };
}

/**
 * Delete Sanity asset documents in batches of 100 mutations per API request.
 */
export async function deleteSanityAssets(env: Env, assetIds: string[]): Promise<number> {
  const cfg = getSanityConfig(env);
  if (!cfg.token) return 0;

  const unique = Array.from(new Set(assetIds.filter((id) => typeof id === 'string' && id.length > 0)));
  if (unique.length === 0) return 0;

  const endpoint = `https://${cfg.projectId}.api.sanity.io/v2021-06-07/data/mutate/${cfg.dataset}`;
  let deleted = 0;

  for (let i = 0; i < unique.length; i += 100) {
    const batch = unique.slice(i, i + 100);
    const mutations = batch.map((id) => ({ delete: { id } }));
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${cfg.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ mutations }),
      });
      if (res.ok) {
        deleted += batch.length;
      }
    } catch (err) {
      console.error('deleteSanityAssets batch error:', err);
    }
  }

  return deleted;
}
