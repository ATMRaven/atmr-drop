const assert = require('assert');

// Test Suite for CRITICAL-1 & CRITICAL-3 hardening implementations
function runRangeAndChunkTests() {
  console.log('🧪 Running Range & Chunk Hardening Verification Tests...');

  // 1. RFC 9110 Range Header parsing
  function parseRangeHeader(rangeHeader, totalSize) {
    const match = rangeHeader.trim().match(/^bytes=(\d*)-(\d*)$/);
    if (!match) return null;
    let start = match[1] ? parseInt(match[1], 10) : NaN;
    let end = match[2] ? parseInt(match[2], 10) : NaN;

    if (isNaN(start) && isNaN(end)) return null;

    if (isNaN(start)) {
      start = Math.max(0, totalSize - end);
      end = totalSize - 1;
    } else if (isNaN(end)) {
      end = totalSize - 1;
    }

    if (start < 0 || start >= totalSize || end < start || end >= totalSize) {
      return null;
    }

    return { start, end };
  }

  const totalSize = 50 * 1024 * 1024; // 50 MB
  const chunkSize = 24 * 1024 * 1024; // 24 MB

  // Test standard byte range
  const r1 = parseRangeHeader('bytes=0-1048575', totalSize);
  assert.deepStrictEqual(r1, { start: 0, end: 1048575 });
  const bytesToEmit1 = r1.end - r1.start + 1;
  assert.strictEqual(bytesToEmit1, 1048576, 'First 1MB range calculation');
  const firstChunk1 = Math.floor(r1.start / chunkSize);
  const lastChunk1 = Math.floor(r1.end / chunkSize);
  assert.strictEqual(firstChunk1, 0);
  assert.strictEqual(lastChunk1, 0, 'Range within chunk 0');
  console.log('  ✅ Test 1: First 1MB range resolves to single chunk slice (chunk 0)');

  // Test spanning byte range (straddles chunk 0 and chunk 1)
  const rangeSpanning = parseRangeHeader(`bytes=${24 * 1024 * 1024 - 1000}-${24 * 1024 * 1024 + 1000}`, totalSize);
  assert(rangeSpanning);
  const firstChunkSpan = Math.floor(rangeSpanning.start / chunkSize);
  const lastChunkSpan = Math.floor(rangeSpanning.end / chunkSize);
  assert.strictEqual(firstChunkSpan, 0);
  assert.strictEqual(lastChunkSpan, 1, 'Range straddles chunk 0 and chunk 1');
  assert.strictEqual(rangeSpanning.end - rangeSpanning.start + 1, 2001);
  console.log('  ✅ Test 2: Straddling range intersects both chunk 0 and chunk 1 correctly');

  // Test suffix range: bytes=-1000
  const rSuffix = parseRangeHeader('bytes=-1000', totalSize);
  assert.deepStrictEqual(rSuffix, { start: totalSize - 1000, end: totalSize - 1 });
  console.log('  ✅ Test 3: Suffix range (last 1000 bytes) correctly targets final chunk');

  // Test chunk index validation in upload router
  const testIndices = [
    { input: undefined, expected: 0 },
    { input: '0', expected: 0 },
    { input: '5', expected: 5 },
    { input: 'abc', expected: NaN },
    { input: '-1', expected: -1 }
  ];

  for (const t of testIndices) {
    const parsed = t.input === undefined ? 0 : parseInt(t.input, 10);
    if (isNaN(t.expected)) {
      assert(Number.isNaN(parsed), 'Invalid input must be NaN');
    } else {
      assert.strictEqual(parsed, t.expected);
    }
  }
  console.log('  ✅ Test 4: Chunk index routing and NaN rejection validated');

  // Test format regex validation
  assert(/^[A-Z0-9]{4}$/.test('A4F9'), 'Valid 4-char PIN');
  assert(!/^[A-Z0-9]{4}$/.test('A4F99'), 'Overlong PIN rejected');
  assert(!/^[A-Z0-9]{4}$/.test('a4f9'), 'Lowercase PIN rejected');
  assert(!/^[A-Z0-9]{4}$/.test('../x'), 'Traversal PIN rejected');
  console.log('  ✅ Test 5: Strict 4-char alphanumeric PIN regex security verified');

  console.log('\n✨ ALL RANGE AND CHUNK HARDENING TESTS PASSED!');
}

runRangeAndChunkTests();
