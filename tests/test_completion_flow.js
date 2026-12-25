'use strict';
const assert = require('assert');

// Test: Explicit Multi-Chunk Completion Flow (Criteria 3 / N3)
async function testCompletionFlow() {
  console.log('🧪 Running Test: Explicit Completion Flow & Out-of-Order Upload Handling...');

  const MAX_CHUNK_SIZE = 24 * 1024 * 1024; // 24 MiB
  const TAIL_SIZE = 2 * 1024 * 1024;       // 2 MiB
  const TOTAL_SIZE = 2 * MAX_CHUNK_SIZE + TAIL_SIZE; // 50 MiB
  const DECLARED_CHUNKS = 3;

  // Mock KV store
  const kv = new Map();
  const kvMeta = new Map();

  function simulateHandleUploadChunk(chunkIndex, buffer, chunkSize = MAX_CHUNK_SIZE) {
    const isFinalChunk = chunkIndex === DECLARED_CHUNKS - 1;
    if (!isFinalChunk && buffer.byteLength !== chunkSize) {
      return { status: 400, error: `Non-final chunk ${chunkIndex} must be exactly ${chunkSize} bytes` };
    }
    if (isFinalChunk && (buffer.byteLength < 1 || buffer.byteLength > chunkSize)) {
      return { status: 400, error: `Final chunk ${chunkIndex} must be between 1 and ${chunkSize} bytes` };
    }

    // Persist chunk with length metadata (N3)
    kv.set(`chunk_${chunkIndex}`, buffer);
    kvMeta.set(`chunk_${chunkIndex}`, { len: buffer.byteLength });

    // Under N3: Uploading final chunk does NOT finalize metadata!
    return { status: 200, success: true };
  }

  function simulateHandleCompleteFile(chunkSize = MAX_CHUNK_SIZE) {
    const badChunks = [];
    for (let i = 0; i < DECLARED_CHUNKS; i++) {
      const metaEntry = kvMeta.get(`chunk_${i}`);
      const len = metaEntry?.len;
      const valid =
        len !== undefined &&
        (i < DECLARED_CHUNKS - 1 ? len === chunkSize : len >= 1 && len <= chunkSize);
      if (!valid) badChunks.push(i);
    }

    if (badChunks.length > 0) {
      return {
        status: 409,
        error: 'Upload incomplete',
        missingChunks: badChunks,
        retryable: true
      };
    }

    const tailLen = kvMeta.get(`chunk_${DECLARED_CHUNKS - 1}`).len;
    const totalSize = (DECLARED_CHUNKS - 1) * chunkSize + tailLen;

    const meta = { totalSize, chunkSize, chunkCount: DECLARED_CHUNKS, finalized: true };
    kv.set('meta', meta);

    return { status: 200, success: true, totalSize, chunkCount: DECLARED_CHUNKS };
  }

  function simulateHandleGetFile() {
    const meta = kv.get('meta');
    if (!meta || meta.finalized !== true) {
      return { status: 409, error: 'File metadata missing or not finalized' };
    }
    return { status: 200, totalSize: meta.totalSize };
  }

  // Step 1: Upload final chunk (chunk 2) FIRST (out-of-order parallel upload)
  console.log('\n--- Step 1: Upload Final Chunk 2 First ---');
  const chunk2 = new Uint8Array(TAIL_SIZE);
  const resUpload2 = simulateHandleUploadChunk(2, chunk2);
  assert.strictEqual(resUpload2.status, 200, 'Chunk 2 upload must succeed');
  assert.strictEqual(kv.has('meta'), false, 'N3 Invariant: Metadata must NOT be written when chunk 2 lands');
  console.log('  ✅ Final chunk 2 (2MB tail) uploaded; metadata remains strictly unfinalized');

  // Step 2: GET file while intermediate chunks are missing -> Must return HTTP 409 Conflict!
  console.log('\n--- Step 2: Request GET File Before Completion ---');
  const resGet1 = simulateHandleGetFile();
  assert.strictEqual(resGet1.status, 409, 'GET must return 409 Conflict before completion');
  console.log(`  ✅ GET correctly rejected with HTTP 409: "${resGet1.error}"`);

  // Step 3: Attempt complete while chunk 0 and 1 are still missing -> Must return 409 with missingChunks list
  console.log('\n--- Step 3: Call Complete Before Middle Chunks Uploaded ---');
  const resComp1 = simulateHandleCompleteFile();
  assert.strictEqual(resComp1.status, 409, 'Complete must reject incomplete upload');
  assert.deepStrictEqual(resComp1.missingChunks, [0, 1], 'Missing chunks list must accurately report [0, 1]');
  assert.strictEqual(resComp1.retryable, true);
  console.log(`  ✅ Complete returned HTTP 409 with missingChunks: [${resComp1.missingChunks.join(', ')}]`);

  // Step 4: Upload chunk 0 (24MB) and chunk 1 (24MB)
  console.log('\n--- Step 4: Upload Remaining Chunks 0 and 1 ---');
  const resUpload0 = simulateHandleUploadChunk(0, new Uint8Array(MAX_CHUNK_SIZE));
  const resUpload1 = simulateHandleUploadChunk(1, new Uint8Array(MAX_CHUNK_SIZE));
  assert.strictEqual(resUpload0.status, 200);
  assert.strictEqual(resUpload1.status, 200);
  console.log('  ✅ Chunks 0 and 1 uploaded successfully');

  // Step 5: Call complete now that all chunks are present
  console.log('\n--- Step 5: Call Complete With All Chunks Landed ---');
  const resComp2 = simulateHandleCompleteFile();
  assert.strictEqual(resComp2.status, 200, 'Complete must succeed');
  assert.strictEqual(resComp2.totalSize, TOTAL_SIZE);
  assert.strictEqual(kv.has('meta'), true, 'Authoritative metadata committed to store');
  console.log(`  ✅ Complete succeeded: authoritative totalSize=${resComp2.totalSize} bytes, chunkCount=${resComp2.chunkCount}`);

  // Step 6: Request GET file after completion -> Must return HTTP 200!
  console.log('\n--- Step 6: Request GET File After Completion ---');
  const resGet2 = simulateHandleGetFile();
  assert.strictEqual(resGet2.status, 200, 'GET must succeed after completion');
  assert.strictEqual(resGet2.totalSize, TOTAL_SIZE);
  console.log(`  ✅ GET succeeded with HTTP 200 and true totalSize=${resGet2.totalSize}`);

  console.log('\n🎉 ALL COMPLETION FLOW TESTS PASSED!');
}

testCompletionFlow().catch((err) => {
  console.error('❌ Test failed:', err);
  process.exit(1);
});
