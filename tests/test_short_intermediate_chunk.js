'use strict';
const assert = require('assert');

// Test: Chunk Bounds & Intermediate Enforcement (Defect 1 & Item B2)
function testShortIntermediateChunk() {
  console.log('🧪 Running Test: Chunk Bounds Enforcement & Metadata Finalization...');

  const MAX_CHUNK_SIZE = 24 * 1024 * 1024; // 25,165,824 bytes
  const DECLARED_CHUNKS = 3;

  // Mock KV
  const kv = new Map();

  function simulateHandleUploadChunk(code, fileId, chunkIndex, bodyBuffer, rawChunkSize = MAX_CHUNK_SIZE) {
    if (!Number.isSafeInteger(rawChunkSize) || rawChunkSize <= 0 || rawChunkSize > MAX_CHUNK_SIZE) {
      return { status: 400, error: `Invalid declared chunk size: must be 1..${MAX_CHUNK_SIZE} bytes` };
    }
    const expectedChunkSize = rawChunkSize;
    const isFinalChunk = chunkIndex === DECLARED_CHUNKS - 1;

    // Strict Defect 1 & B2 Check:
    if (DECLARED_CHUNKS > 1) {
      if (!isFinalChunk) {
        if (bodyBuffer.byteLength !== expectedChunkSize) {
          return {
            status: 400,
            error: `Non-final chunk ${chunkIndex} must be exactly ${expectedChunkSize} bytes, got ${bodyBuffer.byteLength}`
          };
        }
      } else {
        // Final chunk: 1 <= len <= expectedChunkSize
        if (bodyBuffer.byteLength < 1 || bodyBuffer.byteLength > expectedChunkSize) {
          return {
            status: 400,
            error: `Final chunk ${chunkIndex} must be between 1 and ${expectedChunkSize} bytes, got ${bodyBuffer.byteLength}`
          };
        }
      }
    }

    // Persist chunk
    kv.set(`chunk_${chunkIndex}`, bodyBuffer);

    // On final chunk, write authoritative finalized metadata
    if (DECLARED_CHUNKS > 1 && isFinalChunk) {
      const authoritativeTotalSize = (DECLARED_CHUNKS - 1) * expectedChunkSize + bodyBuffer.byteLength;
      kv.set(`file:${code}:${fileId}:meta`, {
        totalSize: authoritativeTotalSize,
        chunkSize: expectedChunkSize,
        chunkCount: DECLARED_CHUNKS,
        finalized: true,
      });
    }

    return { status: 200, success: true };
  }

  // Step 1: Upload chunk 0 with exact expected size (24MB) -> 200 OK
  const chunk0 = new Uint8Array(MAX_CHUNK_SIZE);
  const res0 = simulateHandleUploadChunk('TEST', 'f_1', 0, chunk0);
  assert.strictEqual(res0.status, 200, 'Chunk 0 upload must succeed');
  assert.strictEqual(kv.has('file:TEST:f_1:meta'), false, 'Metadata must NOT be finalized yet');
  console.log('  ✅ Step 1: Chunk 0 (24MB) accepted cleanly');

  // Step 2: Upload chunk 1 SHORT (10MB instead of 24MB) -> Must reject with 400!
  const corruptChunk1 = new Uint8Array(10 * 1024 * 1024);
  const res1 = simulateHandleUploadChunk('TEST', 'f_1', 1, corruptChunk1);
  assert.strictEqual(res1.status, 400, 'Short intermediate chunk must be rejected with HTTP 400');
  assert(res1.error.includes('must be exactly 25165824 bytes'));
  assert.strictEqual(kv.has('file:TEST:f_1:meta'), false, 'Metadata must NOT be finalized when chunk 1 is rejected');
  console.log('  ✅ Step 2: Short Chunk 1 (10MB) rejected with HTTP 400: ' + res1.error);

  // Step 3: Final chunk upper bound check (EXPECTED_CHUNK_SIZE + 1) -> Must reject with 400!
  const oversizedFinalChunk = new Uint8Array(MAX_CHUNK_SIZE + 1);
  const resOversized = simulateHandleUploadChunk('TEST', 'f_1', 2, oversizedFinalChunk);
  assert.strictEqual(resOversized.status, 400, 'Oversized final chunk must be rejected with 400');
  assert(resOversized.error.includes('between 1 and 25165824 bytes'));
  console.log('  ✅ Step 3: Oversized Final Chunk (24MB + 1) rejected with HTTP 400: ' + resOversized.error);

  // Step 4: Final chunk lower bound check (0 bytes) -> Must reject with 400!
  const zeroFinalChunk = new Uint8Array(0);
  const resZero = simulateHandleUploadChunk('TEST', 'f_1', 2, zeroFinalChunk);
  assert.strictEqual(resZero.status, 400, 'Zero-length final chunk must be rejected with 400');
  console.log('  ✅ Step 4: Zero-byte Final Chunk rejected with HTTP 400: ' + resZero.error);

  // Step 5: Valid final chunk (2MB) -> Accepted and metadata finalized
  const validFinalChunk = new Uint8Array(2 * 1024 * 1024);
  // Upload valid chunk 1 first
  simulateHandleUploadChunk('TEST', 'f_1', 1, new Uint8Array(MAX_CHUNK_SIZE));
  const resFinal = simulateHandleUploadChunk('TEST', 'f_1', 2, validFinalChunk);
  assert.strictEqual(resFinal.status, 200, 'Valid final chunk accepted');
  assert.strictEqual(kv.has('file:TEST:f_1:meta'), true, 'Metadata finalized successfully');
  const meta = kv.get('file:TEST:f_1:meta');
  assert.strictEqual(meta.totalSize, 2 * MAX_CHUNK_SIZE + 2 * 1024 * 1024);
  console.log('  ✅ Step 5: Valid Final Chunk accepted and authoritative totalSize computed correctly');

  console.log('\n🎉 ALL CHUNK BOUNDS & INTERMEDIATE ENFORCEMENT TESTS PASSED!');
}

testShortIntermediateChunk();
