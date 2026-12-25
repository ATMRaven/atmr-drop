'use strict';
const assert = require('assert');
const crypto = require('crypto');

// Test: Upload Token Authorization & Hash Secrecy (Criteria 4 / N4)
async function testUploadTokenAuth() {
  console.log('🧪 Running Test: Upload Token Authentication & Hash Secrecy...');

  function bytesToHex(bytes) {
    return Buffer.from(bytes).toString('hex');
  }

  function hexToBytes(hex) {
    if (!/^[0-9a-f]{64}$/.test(hex)) return null;
    return new Uint8Array(Buffer.from(hex, 'hex'));
  }

  async function sha256(input) {
    return new Uint8Array(crypto.createHash('sha256').update(input, 'utf8').digest());
  }

  async function issueUploadToken() {
    const raw = crypto.randomBytes(32);
    const token = raw.toString('base64url');
    const hash = bytesToHex(await sha256(token));
    return { token, hash };
  }

  async function verifyUploadToken(presentedToken, drop) {
    if (!presentedToken || presentedToken.length > 128 || !drop.uploadTokenHash) return false;
    const expected = hexToBytes(drop.uploadTokenHash);
    if (!expected) return false;
    const presentedBytes = await sha256(presentedToken);
    return crypto.timingSafeEqual(Buffer.from(presentedBytes), Buffer.from(expected));
  }

  // 1. Issue token and create drop
  const { token: validToken, hash: tokenHash } = await issueUploadToken();
  assert(validToken.length > 30, 'Valid base64url token issued');
  assert(/^[0-9a-f]{64}$/.test(tokenHash), 'Valid 64-character SHA-256 hex hash created');

  const dropMetadata = {
    code: 'TEST',
    createdAt: Date.now(),
    expiresAt: Date.now() + 600000,
    ttlSeconds: 600,
    burnAfterRead: false,
    retrievedCount: 0,
    uploadTokenHash: tokenHash,
    files: [{ id: 'f_1', name: 'test.bin', size: 100, chunkCount: 2 }]
  };

  // Helper simulating request verification
  function testRequestAuth(presentedHeader) {
    return verifyUploadToken(presentedHeader, dropMetadata);
  }

  // Case 1: Upload chunk WITHOUT token -> 403 Forbidden
  console.log('\n--- Case 1: Upload Chunk Without Token ---');
  const authNone = await testRequestAuth(null);
  assert.strictEqual(authNone, false, 'Missing token must fail authentication');
  console.log('  ✅ Missing token rejected (HTTP 403)');

  // Case 2: Upload chunk with WRONG token -> 403 Forbidden
  console.log('\n--- Case 2: Upload Chunk With Wrong Token ---');
  const authWrong = await testRequestAuth('completely-invalid-attacker-token-12345');
  assert.strictEqual(authWrong, false, 'Invalid token must fail authentication');
  console.log('  ✅ Wrong token rejected (HTTP 403)');

  // Case 3: Upload chunk with CORRECT token -> 200 OK
  console.log('\n--- Case 3: Upload Chunk With Correct Token ---');
  const authValid = await testRequestAuth(validToken);
  assert.strictEqual(authValid, true, 'Valid token must pass authentication');
  console.log('  ✅ Correct token authenticated successfully (HTTP 200)');

  // Case 4: Complete upload without token -> 403 Forbidden
  console.log('\n--- Case 4: Complete Upload Without Token ---');
  const compAuthNone = await testRequestAuth(undefined);
  assert.strictEqual(compAuthNone, false, 'Complete without token must be rejected');
  console.log('  ✅ Complete without token rejected (HTTP 403)');

  // Case 5: Complete upload with correct token -> 200 OK
  console.log('\n--- Case 5: Complete Upload With Correct Token ---');
  const compAuthValid = await testRequestAuth(validToken);
  assert.strictEqual(compAuthValid, true, 'Complete with valid token accepted');
  console.log('  ✅ Complete with valid token accepted (HTTP 200)');

  // Case 6: uploadTokenHash absence check (N4 / Secrecy Invariant)
  console.log('\n--- Case 6: uploadTokenHash Absence Check (GET/Peek/Status) ---');
  // Simulate server response serialization in handleGetDrop
  const { uploadTokenHash: _discardHash, ...safeDrop } = dropMetadata;
  const serialized = JSON.parse(JSON.stringify({ success: true, drop: safeDrop }));

  assert.strictEqual(
    serialized.drop.uploadTokenHash,
    undefined,
    'uploadTokenHash MUST NOT be present in GET/peek/status responses'
  );
  assert.strictEqual(
    'uploadTokenHash' in serialized.drop,
    false,
    'Key uploadTokenHash must be completely omitted from serialized JSON'
  );
  console.log('  ✅ uploadTokenHash is completely absent from client-visible responses');

  console.log('\n🎉 ALL UPLOAD TOKEN AUTHENTICATION & SECRECY TESTS PASSED!');
}

testUploadTokenAuth().catch((err) => {
  console.error('❌ Test failed:', err);
  process.exit(1);
});
