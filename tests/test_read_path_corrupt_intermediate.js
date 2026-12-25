'use strict';
const assert = require('assert');

// Test: Read-Path Corrupt Intermediate & Tail Chunk Abort (Defect 5 Item 4 / Defect 2)
async function testReadPathCorruptIntermediate() {
  console.log('🧪 Running Test: Read-Path Corrupt Chunk Abort (Intermediate & Tail)...');

  const MAX_CHUNK_SIZE = 24 * 1024 * 1024; // 24MB
  const TAIL_SIZE = 2 * 1024 * 1024;       // 2MB
  const TOTAL_SIZE = 2 * MAX_CHUNK_SIZE + TAIL_SIZE; // 50MB across 3 chunks (0, 1, 2)

  // Helper simulating KV get with real asynchronous I/O yield matching Cloudflare KV
  async function kvGetAsync(kv, key) {
    await new Promise((r) => setImmediate(r));
    return kv.get(key) || null;
  }

  // Helper to create a simulated handleGetFile ReadableStream
  function createGetFileStream(kv, metadata) {
    const authoritativeChunkSize = metadata.chunkSize;
    const trueTotalSize = metadata.totalSize;
    const declaredChunkCount = metadata.chunkCount;
    const lastDeclaredChunk = declaredChunkCount - 1;
    const expectedTailLen = trueTotalSize - lastDeclaredChunk * authoritativeChunkSize;

    const rangeStart = 0;
    const rangeEnd = trueTotalSize - 1;
    const bytesToEmit = rangeEnd - rangeStart + 1;
    const firstChunk = Math.floor(rangeStart / authoritativeChunkSize);
    const lastChunk = Math.min(
      lastDeclaredChunk,
      Math.floor(rangeEnd / authoritativeChunkSize)
    );

    // Initial chunk pre-fetched before committing 200/206 headers
    const initialChunk = kv.get(`chunk_${firstChunk}`);
    let tailChunk = null;
    if (lastChunk === lastDeclaredChunk && lastDeclaredChunk !== firstChunk) {
      tailChunk = kv.get(`chunk_${lastDeclaredChunk}`);
    }

    return new ReadableStream({
      async start(controller) {
        let emitted = 0;
        let settled = false;

        function safeError(c, err) {
          try {
            c.error(err);
          } catch (_) {}
        }

        try {
          for (let i = firstChunk; i <= lastChunk; i++) {
            let chunk;
            if (i === firstChunk && initialChunk) {
              chunk = initialChunk;
            } else if (i === lastDeclaredChunk && tailChunk) {
              chunk = tailChunk;
            } else {
              // Simulates async KV fetch in Cloudflare Workers:
              chunk = await kvGetAsync(kv, `chunk_${i}`);
            }

            if (settled) return;
            if (!chunk || chunk.byteLength === 0) {
              settled = true;
              safeError(controller, new Error(`Missing chunk ${i} for file test`));
              return;
            }

            // Verify authoritative chunk length at read time
            if (i < lastDeclaredChunk) {
              if (chunk.byteLength !== authoritativeChunkSize) {
                settled = true;
                safeError(
                  controller,
                  new Error(`Chunk ${i} length ${chunk.byteLength} != authoritative ${authoritativeChunkSize}`)
                );
                return;
              }
            } else {
              if (chunk.byteLength !== expectedTailLen) {
                settled = true;
                safeError(
                  controller,
                  new Error(`Tail chunk ${i} length ${chunk.byteLength} != expected ${expectedTailLen}`)
                );
                return;
              }
            }

            let view = new Uint8Array(chunk);
            const remaining = bytesToEmit - emitted;
            if (view.byteLength > remaining) {
              view = view.subarray(0, remaining);
            }
            if (view.byteLength > 0) {
              controller.enqueue(view);
              emitted += view.byteLength;
            }
            if (emitted >= bytesToEmit) break;
          }

          if (settled) return;
          if (emitted < bytesToEmit) {
            settled = true;
            safeError(controller, new Error(`Stream underflow: emitted ${emitted} of ${bytesToEmit} bytes`));
            return;
          }
          controller.close();
        } catch (err) {
          if (!settled) safeError(controller, err);
        }
      }
    });
  }

  // --- Scenario 1: Intermediate chunk 1 is short in KV (e.g. 10MB instead of 24MB) ---
  console.log('\n--- Scenario 1: Short Intermediate Chunk in Store (10MB != 24MB) ---');
  {
    const kv = new Map();
    kv.set('chunk_0', new Uint8Array(MAX_CHUNK_SIZE));
    kv.set('chunk_1', new Uint8Array(10 * 1024 * 1024)); // Corrupted: 10MB
    kv.set('chunk_2', new Uint8Array(TAIL_SIZE));

    const meta = {
      totalSize: TOTAL_SIZE,
      chunkSize: MAX_CHUNK_SIZE,
      chunkCount: 3,
      finalized: true
    };

    const stream = createGetFileStream(kv, meta);
    const reader = stream.getReader();

    // Read chunk 0: must succeed (24MB received by client)
    const res0 = await reader.read();
    assert.strictEqual(res0.done, false);
    assert.strictEqual(res0.value.byteLength, MAX_CHUNK_SIZE);
    console.log('  ✅ Chunk 0 read successfully by client (24MB received)');

    // Read chunk 1: must reject with error rather than completing silently
    let errorCaught = null;
    try {
      await reader.read();
    } catch (err) {
      errorCaught = err;
    }

    assert(errorCaught !== null, 'Reader MUST reject with error, never complete silently');
    assert(
      errorCaught.message.includes(`Chunk 1 length 10485760 != authoritative ${MAX_CHUNK_SIZE}`),
      `Expected chunk length mismatch error, got: ${errorCaught.message}`
    );
    console.log(`  ✅ Reader caught expected stream abort: "${errorCaught.message}"`);
  }

  // --- Scenario 2: Tail chunk 2 is short in KV (e.g. 1MB instead of 2MB) ---
  console.log('\n--- Scenario 2: Corrupted Tail Chunk in Store (1MB != 2MB) ---');
  {
    const kv = new Map();
    kv.set('chunk_0', new Uint8Array(MAX_CHUNK_SIZE));
    kv.set('chunk_1', new Uint8Array(MAX_CHUNK_SIZE));
    kv.set('chunk_2', new Uint8Array(1 * 1024 * 1024)); // Corrupted tail: 1MB instead of 2MB

    const meta = {
      totalSize: TOTAL_SIZE,
      chunkSize: MAX_CHUNK_SIZE,
      chunkCount: 3,
      finalized: true
    };

    const stream = createGetFileStream(kv, meta);
    const reader = stream.getReader();

    // Read chunk 0
    const res0 = await reader.read();
    assert.strictEqual(res0.done, false);
    assert.strictEqual(res0.value.byteLength, MAX_CHUNK_SIZE);
    console.log('  ✅ Chunk 0 read successfully (24MB)');

    // Read chunk 1
    const res1 = await reader.read();
    assert.strictEqual(res1.done, false);
    assert.strictEqual(res1.value.byteLength, MAX_CHUNK_SIZE);
    console.log('  ✅ Chunk 1 read successfully (24MB)');

    // Read chunk 2 (tail): should abort because length is 1MB instead of 2MB
    let errorCaught = null;
    try {
      await reader.read();
    } catch (err) {
      errorCaught = err;
    }

    assert(errorCaught !== null, 'Reader MUST reject on tail chunk length mismatch');
    assert(
      errorCaught.message.includes(`Tail chunk 2 length 1048576 != expected ${TAIL_SIZE}`),
      `Expected tail chunk length mismatch error, got: ${errorCaught.message}`
    );
    console.log(`  ✅ Reader caught expected tail abort: "${errorCaught.message}"`);
  }

  // --- Scenario 3: Healthy file with all valid chunks stream completes cleanly ---
  console.log('\n--- Scenario 3: All Valid Chunks Stream Cleanly ---');
  {
    const kv = new Map();
    kv.set('chunk_0', new Uint8Array(MAX_CHUNK_SIZE));
    kv.set('chunk_1', new Uint8Array(MAX_CHUNK_SIZE));
    kv.set('chunk_2', new Uint8Array(TAIL_SIZE));

    const meta = {
      totalSize: TOTAL_SIZE,
      chunkSize: MAX_CHUNK_SIZE,
      chunkCount: 3,
      finalized: true
    };

    const stream = createGetFileStream(kv, meta);
    const reader = stream.getReader();

    let totalRead = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalRead += value.byteLength;
    }

    assert.strictEqual(totalRead, TOTAL_SIZE, 'Total streamed bytes must match authoritative totalSize');
    console.log(`  ✅ Fully streamed ${totalRead} bytes matching totalSize cleanly`);
  }

  console.log('\n🎉 ALL READ-PATH CORRUPT CHUNK ABORT TESTS PASSED!');
}

testReadPathCorruptIntermediate().catch((err) => {
  console.error('❌ Test failed:', err);
  process.exit(1);
});
