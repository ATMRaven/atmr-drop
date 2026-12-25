/**
 * The Daily Drop SDK - Programmatic Client
 * Seamless file, image, text, and note transfers via drop.atmr.workers.dev
 */

const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const http = require('http');
const https = require('https');
const crypto = require('crypto');

const DEFAULT_BASE_URL = 'https://drop.atmr.workers.dev';
const CHUNK_SIZE = 24 * 1024 * 1024; // 24 MB per chunk (streamed to Sanity CDN)

/**
 * Resolve the real (symlink-free) path of the deepest existing ancestor of
 * `p`, then re-append the non-existent remainder. This yields the path the OS
 * would actually write to, without requiring the leaf to exist yet.
 */
async function realpathOfDeepestExisting(p) {
  let current = path.resolve(p);
  const suffix = [];
  // Walk up until we find a component that exists.
  for (;;) {
    try {
      const real = await fsp.realpath(current);
      return suffix.length ? path.join(real, ...suffix.reverse()) : real;
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
      const parent = path.dirname(current);
      if (parent === current) {
        // Reached filesystem root without finding an existing component.
        return path.resolve(p);
      }
      suffix.push(path.basename(current));
      current = parent;
    }
  }
}

/**
 * Helper: Check path containment with cross-platform casing awareness
 */
function isContained(parentDir, candidatePath) {
  const p = process.platform === 'win32' ? parentDir.toLowerCase() : parentDir;
  const c = process.platform === 'win32' ? candidatePath.toLowerCase() : candidatePath;
  const prefix = p.endsWith(path.sep) ? p : p + path.sep;
  return c === p || c.startsWith(prefix);
}

/**
 * Assert that `relPath` resolves to a location strictly inside `targetDir`,
 * accounting for symlinks in every existing component.
 * Throws on traversal, absolute paths, and symlink escape.
 */
async function assertInsideJail(targetDir, relPath) {
  if (typeof relPath !== 'string' || relPath.length === 0) {
    throw new Error('Rejected manifest entry: empty path');
  }
  if (path.isAbsolute(relPath)) {
    throw new Error(`Rejected manifest entry: absolute path "${relPath}" (Refusing to write outside target directory)`);
  }
  if (relPath.includes('\0')) {
    throw new Error('Rejected manifest entry: NUL byte in path');
  }

  const resolvedTarget = path.resolve(targetDir);
  if (!fs.existsSync(resolvedTarget)) {
    await fsp.mkdir(resolvedTarget, { recursive: true });
  }
  const realTargetDir = await fsp.realpath(resolvedTarget);
  const candidate = path.resolve(realTargetDir, relPath);

  // Lexical containment check first (cheap, catches ../ traversal).
  if (!isContained(realTargetDir, candidate)) {
    throw new Error(`Rejected manifest entry: "${relPath}" escapes target directory (Refusing to write outside target directory)`);
  }

  // Symlink-aware containment check: resolve the real path of the deepest
  // existing ancestor and verify it is still inside the real target dir.
  const realCandidate = await realpathOfDeepestExisting(candidate);
  if (!isContained(realTargetDir, realCandidate)) {
    throw new Error(
      `Rejected manifest entry: "${relPath}" resolves outside target directory via symlink (Refusing to write through symlink escaping target directory)`
    );
  }

  return realCandidate;
}

/**
 * Open a file for writing with symlink-escape protection.
 * Uses O_NOFOLLOW on the final component and re-verifies the opened fd's
 * real path and descriptor properties, closing the TOCTOU window between check and open.
 */
async function safeOpenForWrite(targetDir, relPath) {
  const realTargetDir = await fsp.realpath(path.resolve(targetDir));
  const realCandidate = await assertInsideJail(realTargetDir, relPath);

  await fsp.mkdir(path.dirname(realCandidate), { recursive: true });

  // Re-assert after mkdir: a concurrent actor could have swapped a component
  // for a symlink between the check above and this point.
  const rechecked = await realpathOfDeepestExisting(realCandidate);
  if (!isContained(realTargetDir, rechecked)) {
    throw new Error(`Rejected manifest entry: "${relPath}" escaped jail during mkdir (Refusing to write outside target directory)`);
  }

  // Cross-platform O_NOFOLLOW definition (0 on Windows where undefined)
  const O_NOFOLLOW = typeof fs.constants.O_NOFOLLOW === 'number' ? fs.constants.O_NOFOLLOW : 0;
  // No O_TRUNC: truncation happens only after the descriptor is verified.
  const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | O_NOFOLLOW;

  let handle;
  try {
    handle = await fsp.open(rechecked, flags, 0o600);
  } catch (err) {
    if (err.code === 'ELOOP') {
      throw new Error(`Rejected manifest entry: "${relPath}" is a symlink`);
    }
    throw err;
  }

  try {
    const stat = await handle.stat();
    if (!stat.isFile()) {
      throw new Error(`Rejected manifest entry: "${relPath}" descriptor is not a regular file`);
    }
    if (stat.nlink > 1) {
      throw new Error(`Rejected manifest entry: "${relPath}" is a hard link (nlink=${stat.nlink})`);
    }

    let fdReal = null;
    try {
      fdReal = await fsp.realpath(`/proc/self/fd/${handle.fd}`);
    } catch (procErr) {
      if (procErr.code !== 'ENOENT') throw procErr;
    }
    if (fdReal !== null) {
      if (!isContained(realTargetDir, fdReal)) {
        throw new Error(`Rejected manifest entry: "${relPath}" fd escaped jail`);
      }
    } else {
      // No /proc (macOS/Windows): path-based parent check; residual race documented in SECURITY.md.
      const parentReal = await fsp.realpath(path.dirname(rechecked));
      if (!isContained(realTargetDir, parentReal)) {
        throw new Error(`Rejected manifest entry: "${relPath}" parent directory escaped jail`);
      }
    }

    await handle.truncate(0);
  } catch (err) {
    try { await handle.close(); } catch (_) { /* ignore */ }
    throw err;
  }

  return { handle, path: rechecked };
}

class AtmrDropClient {
  constructor(options = {}) {
    this.baseUrl = (options.baseUrl || process.env.ATMR_DROP_BASE_URL || DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.apiKey = options.apiKey || process.env.ATMR_DROP_API_KEY || null;
    this._uploadTokens = new Map();
    this._downloadTokens = new Map();
  }

  /**
   * Helper: Send HTTP/HTTPS request
   */
  async _request(endpoint, options = {}, bodyBuffer = null) {
    const url = new URL(this.baseUrl + (endpoint.startsWith('/') ? endpoint : '/' + endpoint));
    const transport = url.protocol === 'https:' ? https : http;

    return new Promise((resolve, reject) => {
      const headers = Object.assign({}, options.headers || {});
      if (this.apiKey && !headers['Authorization'] && !headers['X-API-Key']) {
        headers['Authorization'] = `Bearer ${this.apiKey}`;
      }
      if (bodyBuffer && !headers['Content-Length']) {
        headers['Content-Length'] = bodyBuffer.length;
      }

      const reqOptions = {
        hostname: url.hostname,
        port: url.port || (url.protocol === 'https:' ? 443 : 80),
        path: url.pathname + url.search,
        method: options.method || 'GET',
        headers
      };

      const req = transport.request(reqOptions, (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const rawBuffer = Buffer.concat(chunks);
          const contentType = res.headers['content-type'] || '';
          let data = rawBuffer;

          if (contentType.includes('application/json')) {
            try {
              data = JSON.parse(rawBuffer.toString('utf8'));
            } catch (e) {
              data = rawBuffer.toString('utf8');
            }
          }

          resolve({
            status: res.statusCode,
            headers: res.headers,
            data,
            rawBuffer
          });
        });
      });

      req.on('error', (err) => reject(err));

      if (bodyBuffer) {
        req.write(bodyBuffer);
      }
      req.end();
    });
  }

  /**
   * Create a new drop (text and/or files)
   * @param {Object} params
   * @param {string} [params.text] Text note, code snippet, or link
   * @param {string[]} [params.files] List of local file paths
   * @param {number} [params.ttlSeconds=900] Expiration in seconds (default 15m)
   * @param {boolean} [params.burnAfterRead=false] Delete immediately upon retrieval
   * @param {string} [params.customPin] Custom 4-character alphanumeric PIN
   * @param {function} [params.onProgress] Upload progress callback (fileIndex, chunkIndex, percent)
   */
  async createDrop(params = {}) {
    const { text, files = [], ttlSeconds = 900, burnAfterRead = false, customPin, onProgress } = params;

    if (!text && (!files || files.length === 0)) {
      throw new Error('Drop must contain either text or at least one file.');
    }

    const fileObjects = [];
    const manifestFiles = [];

    for (let i = 0; i < files.length; i++) {
      const filePath = path.resolve(files[i]);
      if (!fs.existsSync(filePath)) {
        throw new Error(`File does not exist: ${filePath}`);
      }
      const stat = fs.statSync(filePath);
      const name = path.basename(filePath);
      const id = 'f_' + crypto.randomBytes(16).toString('hex');
      const isEmpty = stat.size === 0;
      const chunkCount = isEmpty ? 0 : Math.max(1, Math.ceil(stat.size / CHUNK_SIZE));
      const mimeType = this._guessMimeType(name);

      if (!isEmpty) {
        fileObjects.push({
          id,
          name,
          filePath,
          size: stat.size,
          chunkCount,
          mimeType
        });
      }

      manifestFiles.push({
        id,
        name,
        path: '',
        type: mimeType,
        size: stat.size,
        chunkCount,
        chunkSize: isEmpty ? 0 : CHUNK_SIZE,
        ...(isEmpty ? { inlineDataBase64: '' } : {})
      });
    }

    // 1. Post Manifest
    const payload = {
      customPin: customPin ? String(customPin).trim().toUpperCase() : undefined,
      text: text || undefined,
      textType: this._detectTextType(text),
      ttlSeconds: parseInt(ttlSeconds, 10) || 900,
      burnAfterRead: Boolean(burnAfterRead),
      isEncrypted: false,
      files: manifestFiles
    };

    const res = await this._request('/api/drop', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' }
    }, Buffer.from(JSON.stringify(payload), 'utf8'));

    if (res.status !== 200 || !res.data.success) {
      throw new Error(res.data.error || `Failed to create drop (HTTP ${res.status})`);
    }

    const dropData = res.data;
    if (dropData.uploadToken) {
      this._uploadTokens.set(dropData.code, dropData.uploadToken);
    }
    if (Array.isArray(dropData.files)) {
      dropData.files.forEach((sf, i) => {
        if (sf && sf.id) {
          if (manifestFiles[i]) manifestFiles[i].id = sf.id;
          const fo = fileObjects.find(x => x.name === sf.name);
          if (fo) fo.id = sf.id;
        }
      });
    }

    // 2. Stream File Chunks
    for (let fIdx = 0; fIdx < fileObjects.length; fIdx++) {
      const file = fileObjects[fIdx];
      const fd = fs.openSync(file.filePath, 'r');
      try {
        for (let cIdx = 0; cIdx < file.chunkCount; cIdx++) {
          const start = cIdx * CHUNK_SIZE;
          const end = Math.min(file.size, start + CHUNK_SIZE);
          const chunkLen = end - start;
          const buffer = Buffer.alloc(chunkLen);
          fs.readSync(fd, buffer, 0, chunkLen, start);

          const chunkHeaders = { 'Content-Type': 'application/octet-stream' };
          if (dropData.uploadToken) {
            chunkHeaders['X-Upload-Token'] = dropData.uploadToken;
          }

          const chunkRes = await this._request(
            `/api/drop/${dropData.code}/file/${file.id}/chunk/${cIdx}`,
            {
              method: 'PUT',
              headers: chunkHeaders
            },
            buffer
          );

          if (chunkRes.status < 200 || chunkRes.status >= 300) {
            throw new Error(`Failed uploading chunk ${cIdx + 1}/${file.chunkCount} for ${file.name}`);
          }

          if (typeof onProgress === 'function') {
            onProgress({
              fileIndex: fIdx,
              fileName: file.name,
              chunkIndex: cIdx,
              totalChunks: file.chunkCount,
              percent: Math.round(((cIdx + 1) / file.chunkCount) * 100)
            });
          }
        }

        // For multi-chunk files, call the complete endpoint to verify chunk integrity and commit metadata
        if (file.chunkCount > 1) {
          let completeSuccess = false;
          let completeAttempts = 0;
          const maxAttempts = 6;
          let backoffMs = 100;

          while (!completeSuccess && completeAttempts < maxAttempts) {
            completeAttempts++;
            const compHeaders = { 'Content-Type': 'application/json' };
            if (dropData.uploadToken) {
              compHeaders['X-Upload-Token'] = dropData.uploadToken;
            }

            const compRes = await this._request(
              `/api/drop/${dropData.code}/file/${file.id}/complete`,
              {
                method: 'POST',
                headers: compHeaders
              }
            );

            if (compRes.status === 200) {
              completeSuccess = true;
              break;
            }

            if (compRes.status === 409 && compRes.data?.retryable && completeAttempts < maxAttempts) {
              await new Promise((r) => setTimeout(r, backoffMs));
              backoffMs = Math.min(2000, backoffMs * 2);
              continue;
            }

            throw new Error(
              compRes.data?.error || `Failed completing upload for ${file.name} (HTTP ${compRes.status})`
            );
          }
        }
      } finally {
        fs.closeSync(fd);
      }
    }

    return {
      success: true,
      code: dropData.code,
      directUrl: dropData.directUrl || `${this.baseUrl}/${dropData.code}`,
      uploadToken: dropData.uploadToken || null,
      expiresAt: dropData.expiresAt,
      ttlSeconds: dropData.ttlSeconds,
      burnAfterRead: dropData.burnAfterRead,
      files: manifestFiles,
      text: dropData.text || text
    };
  }

  /**
   * Retrieve drop details & text by PIN
   * @param {string} code 4-character PIN
   * @param {Object} [options]
   * @param {boolean} [options.peek=false] If true, prevents burn-after-reading drop deletion
   */
  async getDrop(code, options = {}) {
    const cleanPin = String(code).trim().toUpperCase();
    const query = options.peek ? '?peek=true' : '';
    const res = await this._request(`/api/drop/${cleanPin}${query}`);

    if (res.status === 404) {
      return { success: false, error: 'Drop not found or expired' };
    }
    if (res.status !== 200 || !res.data.success) {
      return { success: false, error: res.data.error || `HTTP ${res.status}` };
    }

    if (res.data.downloadToken) {
      this._downloadTokens.set(cleanPin, res.data.downloadToken);
    }

    return res.data;
  }

  /**
   * Download a single file from a drop
   * @param {string} code 4-character PIN
   * @param {string} fileId File ID in manifest
   * @param {string} destPath Target destination file path
   * @param {Object} [options]
   */
  async downloadFile(code, fileId, destPath, options = {}) {
    const cleanPin = String(code).trim().toUpperCase();
    const dlToken = options.downloadToken || this._downloadTokens.get(cleanPin);
    const headers = dlToken ? { 'X-Download-Token': dlToken } : {};
    const res = await this._request(`/api/file/${cleanPin}/${fileId}`, { headers });

    if (res.status !== 200) {
      throw new Error(`Failed to download file ${fileId} (HTTP ${res.status})`);
    }

    const resolved = path.resolve(destPath);
    const parentDir = path.dirname(resolved);
    const fileName = path.basename(resolved);
    const { handle, path: writtenPath } = await safeOpenForWrite(parentDir, fileName);
    try {
      await handle.writeFile(res.rawBuffer);
    } finally {
      await handle.close();
    }

    return {
      success: true,
      path: writtenPath,
      size: res.rawBuffer.length
    };
  }

  /**
   * Download all files attached to a drop into a directory
   * @param {string} code 4-character PIN
   * @param {string} outputDir Target output directory
   */
  async downloadAllFiles(code, outputDir) {
    const cleanPin = String(code).trim().toUpperCase();
    let dropInfo = await this.getDrop(cleanPin, { peek: true });

    if (!dropInfo.success || !dropInfo.drop) {
      throw new Error(dropInfo.error || 'Drop not found');
    }

    if (dropInfo.drop.burnAfterRead && !dropInfo.downloadToken && !this._downloadTokens.get(cleanPin)) {
      dropInfo = await this.getDrop(cleanPin, { peek: false });
      if (!dropInfo.success || !dropInfo.drop) {
        throw new Error(dropInfo.error || 'Drop not found');
      }
    }

    const dlToken = dropInfo.downloadToken || this._downloadTokens.get(cleanPin);
    const dlHeaders = dlToken ? { 'X-Download-Token': dlToken } : {};

    const files = dropInfo.drop.files || [];
    if (files.length === 0) {
      return [];
    }

    const targetDir = path.resolve(outputDir);
    if (!fs.existsSync(targetDir)) {
      await fsp.mkdir(targetDir, { recursive: true });
    }

    const downloaded = [];
    for (const f of files) {
      const relPath = f.path || f.name;
      // Pre-check jail boundary to prevent unauthorized network fetches
      await assertInsideJail(targetDir, relPath);

      let res = await this._request(`/api/file/${cleanPin}/${f.id}`, { headers: dlHeaders });
      // Retry transient 404/409 up to 4 times with backoff
      if (res.status === 404 || res.status === 409) {
        for (let attempt = 0; attempt < 4 && (res.status === 404 || res.status === 409); attempt++) {
          await new Promise((r) => setTimeout(r, 200 * (attempt + 1)));
          res = await this._request(`/api/file/${cleanPin}/${f.id}`, { headers: dlHeaders });
        }
      }
      if (res.status !== 200) {
        throw new Error(`Failed to download file ${f.id} (HTTP ${res.status})`);
      }

      const { handle, path: writtenPath } = await safeOpenForWrite(targetDir, relPath);
      try {
        await handle.writeFile(res.rawBuffer);
      } finally {
        await handle.close();
      }

      downloaded.push({
        id: f.id,
        name: f.name,
        path: writtenPath,
        size: res.rawBuffer.length
      });
    }

    return downloaded;
  }

  /**
   * Check status of a drop (non-destructive)
   * @param {string} code 4-character PIN
   */
  async checkStatus(code) {
    const cleanPin = String(code).trim().toUpperCase();
    const res = await this._request(`/api/drop/${cleanPin}?peek=true`);

    if (res.status === 404 || !res.data || !res.data.success) {
      return { active: false, status: 'expired_or_not_found' };
    }

    const drop = res.data.drop;
    const remainingSeconds = Math.max(0, Math.floor((drop.expiresAt - Date.now()) / 1000));

    return {
      active: remainingSeconds > 0,
      code: drop.code,
      expiresAt: drop.expiresAt,
      remainingSeconds,
      pickedUp: Boolean(drop.pickedUp),
      burnAfterRead: Boolean(drop.burnAfterRead),
      isEncrypted: Boolean(drop.isEncrypted),
      hasText: Boolean(drop.text),
      fileCount: (drop.files || []).length,
      files: (drop.files || []).map(f => ({ name: f.name, size: f.size, type: f.type }))
    };
  }

  /**
   * Permanently delete / revoke a drop
   * @param {string} code 4-character PIN
   * @param {string} [uploadToken] Optional sender upload token override
   */
  async deleteDrop(code, uploadToken = null) {
    const cleanPin = String(code).trim().toUpperCase();
    const token = uploadToken || this._uploadTokens.get(cleanPin);
    const headers = token ? { 'X-Upload-Token': token } : {};
    const res = await this._request(`/api/drop/${cleanPin}`, { method: 'DELETE', headers });

    if (res.status !== 200 || !res.data.success) {
      return { success: false, error: res.data?.error || `HTTP ${res.status}` };
    }

    this._uploadTokens.delete(cleanPin);
    return { success: true, message: `Drop #${cleanPin} permanently deleted` };
  }

  _detectTextType(text) {
    if (!text) return 'plain';
    const trimmed = text.trim();
    if (/^https?:\/\/[^\s]+$/.test(trimmed)) return 'url';
    return 'plain';
  }

  _guessMimeType(filename) {
    const ext = path.extname(filename).toLowerCase();
    const map = {
      '.txt': 'text/plain',
      '.html': 'text/html',
      '.css': 'text/css',
      '.js': 'application/javascript',
      '.json': 'application/json',
      '.png': 'image/png',
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.gif': 'image/gif',
      '.svg': 'image/svg+xml',
      '.pdf': 'application/pdf',
      '.zip': 'application/zip',
      '.apk': 'application/vnd.android.package-archive',
      '.mp4': 'video/mp4',
      '.mp3': 'audio/mpeg'
    };
    return map[ext] || 'application/octet-stream';
  }

  /**
   * Generate a new Developer API Key
   */
  async generateApiKey(name = 'Developer Key', expiresInDays = 0) {
    const payload = JSON.stringify({ name, expiresInDays });
    const res = await this._request('/api/keys/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' }
    }, Buffer.from(payload));

    if (res.status !== 201 && res.status !== 200) {
      throw new Error(`Failed to generate API key (${res.status}): ${JSON.stringify(res.data)}`);
    }

    if (res.data?.apiKey) {
      this.apiKey = res.data.apiKey;
    }
    return res.data;
  }

  /**
   * Verify the current API key
   */
  async verifyApiKey() {
    const res = await this._request('/api/keys/verify', { method: 'GET' });
    if (res.status !== 200) {
      throw new Error(`API key verification failed (${res.status}): ${JSON.stringify(res.data)}`);
    }
    return res.data;
  }

  /**
   * Revoke an API key
   */
  async revokeApiKey(key) {
    const targetKey = key || this.apiKey;
    if (!targetKey) throw new Error('No API key specified to revoke');
    const res = await this._request('/api/keys/revoke', {
      method: 'DELETE',
      headers: { 'X-API-Key': targetKey }
    });
    if (res.status !== 200) {
      throw new Error(`Failed to revoke API key (${res.status}): ${JSON.stringify(res.data)}`);
    }
    return res.data;
  }

  /**
   * Fetch current system quota metrics
   */
  async getQuota() {
    const res = await this._request('/api/system/quota');
    if (res.status !== 200) {
      throw new Error(`Failed to fetch quota (HTTP ${res.status})`);
    }
    return res.data;
  }

  /**
   * Check backend health status
   */
  async getHealth() {
    const res = await this._request('/api/health');
    if (res.status !== 200) {
      throw new Error(`Health check failed (HTTP ${res.status})`);
    }
    return res.data;
  }

  /**
   * Retrieve backend system diagnostic status and limits
   */
  async getSystemStatus() {
    const res = await this._request('/api/system/status');
    if (res.status !== 200) {
      throw new Error(`Failed to fetch system status (HTTP ${res.status})`);
    }
    return res.data;
  }
}

module.exports = {
  AtmrDropClient,
  realpathOfDeepestExisting,
  assertInsideJail,
  safeOpenForWrite,
};
