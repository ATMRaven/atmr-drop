'use strict';
const assert = require('assert');
const https = require('https');
const crypto = require('crypto');

// Test: Multi-Chunk End-to-End against Live Deployed Cloudflare Worker (Criteria 7)
async function testLiveMultiChunkE2E() {
  console.log('🧪 Running Multi-Chunk End-to-End Test against Live Worker...');

  const BASE_URL = process.env.ATMR_DROP_BASE_URL || 'https://drop.atmr.workers.dev';
  const CHUNK_SIZE = 64 * 1024; // 64 KiB
  const TAIL_SIZE = 32 * 1024;  // 32 KiB
  const TOTAL_SIZE = CHUNK_SIZE + TAIL_SIZE; // 96 KiB across 2 chunks

  function req(pathname, options = {}, bodyBuffer = null) {
    const url = new URL(BASE_URL + pathname);
    return new Promise((resolve, reject) => {
      const headers = Object.assign({}, options.headers || {});
      if (bodyBuffer && !headers['Content-Length']) {
        headers['Content-Length'] = bodyBuffer.length;
      }
      const reqOpts = {
        hostname: url.hostname,
        port: url.port || 443,
        path: url.pathname + url.search,
        method: options.method || 'GET',
        headers
      };
      const r = https.request(reqOpts, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const raw = Buffer.concat(chunks);
          let json = null;
          try { json = JSON.parse(raw.toString('utf8')); } catch (_) {}
          resolve({ status: res.statusCode, headers: res.headers, body: raw, json });
        });
      });
      r.on('error', reject);
      if (bodyBuffer) r.write(bodyBuffer);
      r.end();
    });
  }

  // Generate deterministic test payload
  const chunk0Bytes = crypto.randomBytes(CHUNK_SIZE);
  const chunk1Bytes = crypto.randomBytes(TAIL_SIZE);
  const fullPayload = Buffer.concat([chunk0Bytes, chunk1Bytes]);

  // Step 1: Create drop with 2-chunk file manifest (server-generated 128-bit fileId)
  console.log('\n--- Step 1: Create Multi-Chunk Drop ---');
  const createPayload = {
    ttlSeconds: 600,
    text: 'Live multi-chunk E2E test drop',
    files: [
      {
        name: 'e2e_multichunk.bin',
        size: TOTAL_SIZE,
        chunkCount: 2,
        chunkSize: CHUNK_SIZE,
        type: 'application/octet-stream'
      }
    ]
  };

  const createRes = await req('/api/drop', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' }
  }, Buffer.from(JSON.stringify(createPayload)));

  assert.strictEqual(createRes.status, 200, 'Drop creation must succeed');
  assert(createRes.json.success, 'Drop creation returned success: true');
  const code = createRes.json.code;
  const uploadToken = createRes.json.uploadToken;
  assert(code && code.length === 4, 'Valid 4-character code returned');
  assert(uploadToken && uploadToken.length > 30, 'Authoritative uploadToken returned to creator');

  // Verify server-generated 128-bit fileId
  const fileId = createRes.json.files[0].id;
  assert.match(fileId, /^f_[0-9a-f]{32}$/, `Server-generated fileId must match /^f_[0-9a-f]{32}$/`);
  console.log(`  ✅ assert.match(fileId, /^f_[0-9a-f]{32}$/) passed: fileId=${fileId}`);
  console.log(`  ✅ Drop #${code} created with server fileId: ${fileId} (128-bit entropy)`);
  console.log(`  ✅ uploadToken: ${uploadToken.slice(0, 8)}...`);

  // Step 1b: Negative Controls: Token Auth on Chunk Upload
  console.log('\n--- Step 1b: Negative Controls (Wrong & Missing Upload Token) ---');
  const badTokRes = await req(`/api/drop/${code}/file/${fileId}/chunk/0`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/octet-stream',
      'X-Upload-Token': 'bad_attacker_token_1234567890'
    }
  }, chunk0Bytes);
  assert.strictEqual(badTokRes.status, 403, 'Wrong upload token must return HTTP 403');
  console.log('  ✅ Negative control: Wrong upload token rejected with HTTP 403');

  const noTokRes = await req(`/api/drop/${code}/file/${fileId}/chunk/0`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/octet-stream' }
  }, chunk0Bytes);
  assert.strictEqual(noTokRes.status, 403, 'Missing upload token must return HTTP 403');
  console.log('  ✅ Negative control: Missing upload token rejected with HTTP 403');

  // Step 2: Upload chunk 0 (64 KiB) with X-Upload-Token
  console.log('\n--- Step 2: Upload Chunk 0 (Intermediate: 64 KiB) ---');
  const up0Res = await req(`/api/drop/${code}/file/${fileId}/chunk/0`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/octet-stream',
      'X-Upload-Token': uploadToken
    }
  }, chunk0Bytes);
  assert.strictEqual(up0Res.status, 200, 'Chunk 0 upload must succeed');
  console.log('  ✅ Positive control: Valid upload token accepted with HTTP 200');
  console.log('  ✅ Chunk 0 uploaded successfully');

  // Step 3: Upload chunk 1 (32 KiB tail) with X-Upload-Token
  console.log('\n--- Step 3: Upload Chunk 1 (Tail: 32 KiB) ---');
  const up1Res = await req(`/api/drop/${code}/file/${fileId}/chunk/1`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/octet-stream',
      'X-Upload-Token': uploadToken
    }
  }, chunk1Bytes);
  assert.strictEqual(up1Res.status, 200, 'Chunk 1 upload must succeed');
  console.log('  ✅ Chunk 1 uploaded successfully');

  // Step 4: Call Complete endpoint with X-Upload-Token (with retry for KV propagation)
  console.log('\n--- Step 4: Call Complete Endpoint ---');
  let compSuccess = false;
  let compRes = null;
  for (let attempt = 1; attempt <= 6; attempt++) {
    compRes = await req(`/api/drop/${code}/file/${fileId}/complete`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Upload-Token': uploadToken
      }
    });
    if (compRes.status === 200) {
      compSuccess = true;
      break;
    }
    console.log(`  ⏳ Complete returned ${compRes.status}, retrying attempt ${attempt}/6...`);
    await new Promise((r) => setTimeout(r, 400 * attempt));
  }
  assert.strictEqual(compRes.status, 200, 'Complete must succeed');
  assert.strictEqual(compRes.json.totalSize, TOTAL_SIZE, 'Authoritative totalSize matches payload');
  console.log('  ✅ Positive control: Valid upload token accepted for completion with HTTP 200');
  console.log(`  ✅ Complete endpoint confirmed: totalSize=${compRes.json.totalSize}, chunks=${compRes.json.chunkCount}`);

  // Step 5: Download the full file via GET /api/file/:code/:fileId (HTTP 200)
  console.log('\n--- Step 5: Download Full File via Stream (HTTP 200) ---');
  const getRes = await req(`/api/file/${code}/${fileId}`);
  assert.strictEqual(getRes.status, 200, 'File download must succeed with HTTP 200');
  assert.strictEqual(
    getRes.headers['cache-control'],
    'private, no-store',
    'Cache-Control must be private, no-store'
  );
  console.log('  Live 200 response headers:', {
    'cache-control': getRes.headers['cache-control'],
    'content-type': getRes.headers['content-type'],
    'content-length': getRes.headers['content-length'],
    'etag': getRes.headers['etag']
  });
  assert.strictEqual(
    getRes.headers['content-length'],
    String(TOTAL_SIZE),
    `R1 Invariant: FixedLengthStream must deliver exact Content-Length on full download (${TOTAL_SIZE})`
  );
  assert.strictEqual(getRes.body.length, TOTAL_SIZE, 'Received bytes must match total size');
  assert(getRes.body.equals(fullPayload), 'Downloaded content must match uploaded bytes byte-for-byte');
  console.log(`  ✅ 200 OK verified: Content-Length=${getRes.headers['content-length']}, byte-exact match`);

  // Step 5b: Range Request on Multi-Chunk Stream (HTTP 206 Partial Content)
  console.log('\n--- Step 5b: Range Request on Streamed File (HTTP 206) ---');
  const rangeStart = 1000;
  const rangeEnd = 4999;
  const expectedRangeLen = rangeEnd - rangeStart + 1; // 4000 bytes
  const rangeRes = await req(`/api/file/${code}/${fileId}`, {
    headers: { 'Range': `bytes=${rangeStart}-${rangeEnd}` }
  });
  assert.strictEqual(rangeRes.status, 206, 'Range request must succeed with HTTP 206 Partial Content');
  assert.strictEqual(
    rangeRes.headers['content-range'],
    `bytes ${rangeStart}-${rangeEnd}/${TOTAL_SIZE}`,
    'Content-Range must match requested window'
  );
  assert.strictEqual(
    rangeRes.headers['content-length'],
    String(expectedRangeLen),
    `R1 Invariant: FixedLengthStream must deliver exact Content-Length on 206 Range (${expectedRangeLen})`
  );
  assert.strictEqual(rangeRes.body.length, expectedRangeLen, 'Received range bytes must match expected length');
  assert(
    rangeRes.body.equals(fullPayload.subarray(rangeStart, rangeEnd + 1)),
    'Range slice must match full payload byte-for-byte'
  );
  console.log(`  ✅ 206 Partial Content verified: Content-Range=${rangeRes.headers['content-range']}, Content-Length=${rangeRes.headers['content-length']}, byte-exact match`);

  // Step 5c: Attempt chunk upload AFTER completion (Criterion 3 / R3 Immutability)
  console.log('\n--- Step 5c: Attempt Chunk Overwrite After Finalization (R3) ---');
  const overwriteRes = await req(`/api/drop/${code}/file/${fileId}/chunk/0`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/octet-stream',
      'X-Upload-Token': uploadToken
    }
  }, chunk0Bytes);
  assert.strictEqual(overwriteRes.status, 409, 'Chunk overwrite after completion MUST be rejected with HTTP 409 Conflict');
  assert(
    overwriteRes.json.error.includes('already finalized') || overwriteRes.json.error.includes('immutable'),
    `Expected immutability error, got: ${overwriteRes.json.error}`
  );
  console.log(`  ✅ R3 Invariant verified: Chunk overwrite rejected with HTTP 409: "${overwriteRes.json.error}"`);

  // Step 5d: Negative Control: Unsatisfiable Range Request (HTTP 416)
  console.log('\n--- Step 5d: Negative Control (Unsatisfiable Range: 416) ---');
  const badRangeRes = await req(`/api/file/${code}/${fileId}`, {
    headers: { 'Range': 'bytes=99999999-' }
  });
  assert.strictEqual(badRangeRes.status, 416, 'Unsatisfiable range must return HTTP 416');
  assert.strictEqual(
    badRangeRes.headers['content-range'],
    `bytes */${TOTAL_SIZE}`,
    'Content-Range must be bytes */<totalSize>'
  );
  console.log(`  ✅ Negative control: Unsatisfiable range rejected with HTTP 416 & Content-Range: ${badRangeRes.headers['content-range']}`);

  // Step 6: Verify uploadTokenHash and storageId are NEVER leaked in GET /api/drop/:code?peek=true
  console.log('\n--- Step 6: Verify Token & storageId Secrecy in Peek Response ---');
  const peekRes = await req(`/api/drop/${code}?peek=true`);
  assert.strictEqual(peekRes.status, 200);
  assert.strictEqual(peekRes.json.drop.storageId, undefined, 'storageId must be stripped from peek response');
  assert.strictEqual(peekRes.json.drop.uploadTokenHash, undefined, 'uploadTokenHash must be undefined');
  assert.strictEqual(peekRes.json.uploadToken, undefined, 'uploadToken must not appear in peek');
  console.log(`  ✅ peek.drop.storageId === undefined: ${peekRes.json.drop.storageId === undefined}`);
  console.log(`  ✅ peek.drop.uploadTokenHash === undefined: ${peekRes.json.drop.uploadTokenHash === undefined}`);
  console.log(`  ✅ peek.drop.uploadToken === undefined: ${peekRes.json.uploadToken === undefined}`);
  console.log('  ✅ Confirmed: uploadToken, uploadTokenHash, and storageId are completely absent from peek');

  // Step 7: Negative + Positive Control for Deletion
  console.log('\n--- Step 7: Clean Up Test Drop (With Upload Token Auth) ---');
  const unauthDel = await req(`/api/drop/${code}`, { method: 'DELETE' });
  assert.strictEqual(unauthDel.status, 403, 'Unauthenticated DELETE must return HTTP 403');
  const delRes = await req(`/api/drop/${code}`, {
    method: 'DELETE',
    headers: { 'X-Upload-Token': uploadToken }
  });
  assert.strictEqual(delRes.status, 200, 'Authenticated Delete must succeed');
  console.log('  ✅ Drop deleted successfully');

  console.log('\n🎉 ALL LIVE MULTI-CHUNK E2E INTEGRATION TESTS PASSED!');
}

testLiveMultiChunkE2E().catch((err) => {
  console.error('❌ Live E2E test failed:', err);
  process.exit(1);
});
