'use strict';
const assert = require('assert');

// Test: Metadata Eviction / Absence on Chunked File Request
function testMetaEviction() {
  console.log('🧪 Running Test: Metadata Eviction / Missing Finalized Metadata on Chunked Files...');

  const CHUNK_SIZE = 24 * 1024 * 1024;
  const TOTAL_SIZE = 50 * 1024 * 1024;
  const chunkCount = 3;
  const lastDeclaredChunk = chunkCount - 1;
  const tailChunkLen = TOTAL_SIZE - lastDeclaredChunk * CHUNK_SIZE;

  // Mock KV
  const kv = new Map();

  // Populate chunks
  kv.set('chunk_0', new Uint8Array(CHUNK_SIZE));
  kv.set('chunk_1', new Uint8Array(CHUNK_SIZE));
  kv.set('chunk_2', new Uint8Array(tailChunkLen));

  function simulateHandleGetFile(code, fileId) {
    const metaRaw = kv.get(`file:${code}:${fileId}:meta`);

    // Strict Item B1 Check: Metadata is REQUIRED for chunked files
    if (
      !metaRaw ||
      metaRaw.finalized !== true ||
      !Number.isSafeInteger(metaRaw.totalSize) ||
      metaRaw.totalSize <= 0 ||
      !Number.isSafeInteger(metaRaw.chunkSize) ||
      metaRaw.chunkSize <= 0 ||
      metaRaw.chunkCount !== chunkCount
    ) {
      return {
        status: 409,
        body: { error: 'File metadata missing or not finalized; cannot serve chunked file' }
      };
    }

    const trueTotalSize = metaRaw.totalSize;
    const authoritativeChunkSize = metaRaw.chunkSize;
    const tailChunk = kv.get(`chunk_${lastDeclaredChunk}`);

    if (!tailChunk || tailChunk.byteLength === 0) {
      return { status: 404, body: { error: 'Final chunk missing' } };
    }

    const expectedTailLen = trueTotalSize - lastDeclaredChunk * authoritativeChunkSize;
    if (expectedTailLen <= 0 || expectedTailLen > authoritativeChunkSize) {
      return { status: 500, body: { error: 'Metadata internally inconsistent' } };
    }
    if (tailChunk.byteLength !== expectedTailLen) {
      return { status: 500, body: { error: 'Chunk store inconsistent with metadata' } };
    }

    return {
      status: 200,
      trueTotalSize,
      authoritativeChunkSize,
      body: 'VALID_STREAM'
    };
  }

  // 1. Initial State: Valid finalized metadata present
  kv.set('file:TEST:f_1:meta', {
    totalSize: TOTAL_SIZE,
    chunkSize: CHUNK_SIZE,
    chunkCount: 3,
    finalized: true
  });

  const res1 = simulateHandleGetFile('TEST', 'f_1');
  assert.strictEqual(res1.status, 200, 'Must return 200 when finalized metadata exists');
  assert.strictEqual(res1.trueTotalSize, TOTAL_SIZE);
  console.log('  ✅ Case 1: Finalized metadata returns valid HTTP 200 stream');

  // 2. Metadata Evicted / Deleted (KV eviction, unfinalized upload)
  kv.delete('file:TEST:f_1:meta');

  const res2 = simulateHandleGetFile('TEST', 'f_1');
  assert.strictEqual(res2.status, 409, 'Must return HTTP 409 Conflict when metadata is missing');
  assert(res2.body.error.includes('File metadata missing or not finalized'));
  console.log('  ✅ Case 2: Evicted metadata returns HTTP 409 Conflict instead of reconstructing size');

  // 3. Unfinalized Metadata (upload aborted mid-way, finalized: false)
  kv.set('file:TEST:f_1:meta', {
    totalSize: TOTAL_SIZE,
    chunkSize: CHUNK_SIZE,
    chunkCount: 3,
    finalized: false // Not finalized!
  });

  const res3 = simulateHandleGetFile('TEST', 'f_1');
  assert.strictEqual(res3.status, 409, 'Must return HTTP 409 Conflict when upload was unfinalized');
  console.log('  ✅ Case 3: Unfinalized metadata (finalized: false) rejected with HTTP 409');

  console.log('\n🎉 ALL METADATA EVICTION & INTEGRITY TESTS PASSED!');
}

testMetaEviction();
