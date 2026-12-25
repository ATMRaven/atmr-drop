const assert = require('assert');

// BLOCKER-4: Chunk Body Stream Hard Cap & Lying Header Defense Test
async function testChunkCapLyingHeader() {
  console.log('🧪 Running BLOCKER-4: Chunk Body Hard Cap & Lying Header Tests...');

  const MAX_CHUNK_BYTES = 25 * 1024 * 1024; // 25 MB

  // Simulate an adversarial ReadableStream that claims 100 bytes but sends 30MB
  function createLyingStream(actualSize) {
    let sent = 0;
    const chunkSize = 64 * 1024; // 64 KB chunks
    return {
      cancelled: false,
      getReader() {
        return {
          read: async () => {
            if (this.cancelled || sent >= actualSize) {
              return { done: true, value: undefined };
            }
            const toSend = Math.min(chunkSize, actualSize - sent);
            sent += toSend;
            return { done: false, value: new Uint8Array(toSend) };
          },
          cancel: async () => {
            this.cancelled = true;
          }
        };
      }
    };
  }

  // Simulate server-side reader consumption with hard cap
  async function simulateServerRead(mockRequest) {
    const declaredLength = parseInt(mockRequest.headers['content-length'] || '0', 10);
    if (declaredLength > MAX_CHUNK_BYTES) {
      return { status: 413, error: `Chunk exceeds maximum size of ${MAX_CHUNK_BYTES} bytes` };
    }

    const reader = mockRequest.body.getReader();
    const parts = [];
    let total = 0;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > MAX_CHUNK_BYTES) {
          try { await reader.cancel(); } catch (e) {}
          return {
            status: 413,
            error: `Chunk exceeds maximum size of ${MAX_CHUNK_BYTES} bytes`,
            totalReadBeforeCancel: total,
            streamCancelled: mockRequest.body.cancelled
          };
        }
        parts.push(value);
      }
    }

    return { status: 200, totalBytes: total };
  }

  // Case 1: Client declares 30MB upfront -> Rejected immediately before reading body
  console.log('\n--- Case 1: Declared Content-Length > 25MB ---');
  const res1 = await simulateServerRead({
    headers: { 'content-length': String(30 * 1024 * 1024) },
    body: createLyingStream(30 * 1024 * 1024)
  });
  assert.strictEqual(res1.status, 413, 'Must reject with 413');
  console.log('  ✅ Case 1: Pre-buffering check rejected 30MB Content-Length with HTTP 413');

  // Case 2: Lying Header: Client declares 100 bytes but streams 30MB
  console.log('\n--- Case 2: Lying Content-Length (claims 100 B, sends 30 MB) ---');
  const lyingStream = createLyingStream(30 * 1024 * 1024);
  const res2 = await simulateServerRead({
    headers: { 'content-length': '100' }, // Lying header
    body: lyingStream
  });
  assert.strictEqual(res2.status, 413, 'Must reject with 413');
  assert.strictEqual(res2.streamCancelled, true, 'Stream reader must be cancelled immediately');
  assert(res2.totalReadBeforeCancel <= MAX_CHUNK_BYTES + 65536, 'Aborted immediately upon exceeding 25MB boundary');
  console.log(`  ✅ Case 2: Stream aborted at ${res2.totalReadBeforeCancel} bytes without buffering remaining ~5MB`);

  // Case 3: Legitimate 10MB chunk upload -> Accepted
  console.log('\n--- Case 3: Legitimate 10MB chunk upload ---');
  const legitimateStream = createLyingStream(10 * 1024 * 1024);
  const res3 = await simulateServerRead({
    headers: { 'content-length': String(10 * 1024 * 1024) },
    body: legitimateStream
  });
  assert.strictEqual(res3.status, 200, 'Must accept valid 10MB chunk');
  assert.strictEqual(res3.totalBytes, 10 * 1024 * 1024);
  console.log('  ✅ Case 3: Legitimate 10MB stream consumed cleanly');

  console.log('\n🎉 ALL CHUNK CAP & LYING HEADER TESTS PASSED!');
}

testChunkCapLyingHeader();
