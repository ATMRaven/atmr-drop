'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');

// Test: File Path Cache-Control & Cache API Audit (Criteria 5 / N2)
function testFileCacheControl() {
  console.log('🧪 Running Test: File Cache-Control & Cache API Audit...');

  const indexPath = path.join(__dirname, '..', 'src', 'index.ts');
  const indexSource = fs.readFileSync(indexPath, 'utf8');

  // 1. Audit src/index.ts: verify handleGetFile contains ZERO caches.default usage
  const getFileStart = indexSource.indexOf('async function handleGetFile(');
  const getFileEnd = indexSource.indexOf('async function handleDeleteDrop(');
  assert(getFileStart !== -1, 'handleGetFile found');
  assert(getFileEnd !== -1, 'handleDeleteDrop found');
  const getFileCode = indexSource.slice(getFileStart, getFileEnd);

  assert(
    !getFileCode.includes('caches.default'),
    'FAIL: handleGetFile must NOT use caches.default (outlives drop deletion)'
  );
  assert(
    !getFileCode.includes('cache.put('),
    'FAIL: handleGetFile must NOT put files into Cache API'
  );
  assert(
    !getFileCode.includes('HIT-Edge-Cache'),
    'FAIL: handleGetFile must NOT return HIT-Edge-Cache'
  );
  console.log('  ✅ Code Audit: handleGetFile contains ZERO references to caches.default or cache.put');

  // 2. Audit all Cache-Control headers in handleGetFile: every single one must be 'private, no-store'
  const cacheControlMatches = getFileCode.match(/'Cache-Control':\s*['"`]([^'"`]+)['"`]/g) || [];
  assert(cacheControlMatches.length >= 3, `Expected at least 3 Cache-Control declarations, found ${cacheControlMatches.length}`);

  for (const match of cacheControlMatches) {
    const val = match.split(':')[1].trim().replace(/['"`]/g, '');
    assert.strictEqual(
      val,
      'private, no-store',
      `All file Cache-Control headers must be "private, no-store", found: "${val}"`
    );
  }
  console.log(`  ✅ Header Audit: All ${cacheControlMatches.length} file responses explicitly enforce "Cache-Control: private, no-store"`);

  // 3. Verify public caching is banned on files
  assert(!getFileCode.includes('public, max-age'), 'FAIL: handleGetFile must NOT use public caching');
  assert(!getFileCode.includes('immutable'), 'FAIL: handleGetFile must NOT mark ephemeral files as immutable');
  console.log('  ✅ Invariant Confirmed: Expiring, burnable, and deletable files can never be cached by edge or proxies');

  console.log('\n🎉 ALL CACHE-CONTROL & CACHE API AUDIT TESTS PASSED!');
}

testFileCacheControl();
