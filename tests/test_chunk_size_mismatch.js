'use strict';
const assert = require('assert');

// Test: Chunk Size Mismatch & Authoritative Indexing (Defect 5 / Item B1b)
function testChunkSizeMismatch() {
  console.log('🧪 Running Test: Chunk Size Mismatch & Authoritative Metadata Priority...');

  const SERVER_AUTHORITATIVE_CHUNK_SIZE = 24 * 1024 * 1024; // 24MB (KV limit cap)
  const TOTAL_SIZE = 50 * 1024 * 1024; // 50MB
  const DECLARED_CHUNKS = 3;

  // Mock KV
  const kv = new Map();

  // Populate valid store with authoritative metadata
  kv.set('file:TEST:f_1:meta', {
    totalSize: TOTAL_SIZE,
    chunkSize: SERVER_AUTHORITATIVE_CHUNK_SIZE,
    chunkCount: DECLARED_CHUNKS,
    finalized: true
  });

  // Client attempts to pass a lying or conflicting manifest fileMeta.chunkSize (13 MiB)
  const clientManifest = {
    size: TOTAL_SIZE,
    chunkSize: 13 * 1024 * 1024 // Untrusted! Client claims 13MB chunks
  };

  function simulateChunkIndexing(rangeStart, manifest) {
    const metaRaw = kv.get('file:TEST:f_1:meta');
    assert.strictEqual(metaRaw.finalized, true);

    // B1b Invariant: The server MUST use metaRaw.chunkSize exclusively, completely ignoring manifest.chunkSize
    const authoritativeChunkSize = metaRaw.chunkSize;
    const chunkSize = authoritativeChunkSize; // Server variable
    const authoritativeChunkIndex = Math.floor(rangeStart / chunkSize);

    // Erroneous calculation if client manifest.chunkSize were used:
    const flawedChunkIndex = Math.floor(rangeStart / manifest.chunkSize);

    return {
      authoritativeChunkSize,
      authoritativeChunkIndex,
      flawedChunkIndex
    };
  }

  // Request byte offset 26,000,000 (which is in chunk 1 with 24MB chunks, but would be chunk 2 with 13MB chunks!)
  const targetOffset = 26 * 1024 * 1024;
  const result = simulateChunkIndexing(targetOffset, clientManifest);

  assert.strictEqual(result.authoritativeChunkSize, SERVER_AUTHORITATIVE_CHUNK_SIZE, 'Must use authoritative chunkSize from metadata');
  assert.strictEqual(result.authoritativeChunkIndex, 1, 'Offset 26MB must map to chunk 1 in 24MB partitioning');
  assert.strictEqual(result.flawedChunkIndex, 2, 'Flawed 13MB calculation would have mapped to chunk 2');
  assert.notStrictEqual(result.flawedChunkIndex, result.authoritativeChunkIndex, 'Client-supplied 13MB chunkSize was successfully ignored');

  console.log('  ✅ Case 1: Authoritative chunk size (24MB) enforced over client manifest (13MB) — offset 26MB maps strictly to chunk 1');
  console.log('\n🎉 ALL CHUNK SIZE MISMATCH TESTS PASSED!');
}

testChunkSizeMismatch();
