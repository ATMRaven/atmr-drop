const http = require('http');
const https = require('https');

// Test against local dev server by default or target URL passed as arg
const baseUrl = process.argv[2] || 'http://127.0.0.1:8787';

console.log(`=======================================================`);
console.log(`🚀 RUNNING ATMR DROP BACKEND AUTOMATED TEST HARNESS`);
console.log(`Target Host: ${baseUrl}`);
console.log(`=======================================================\n`);

let passedTests = 0;
let totalTests = 0;

function assert(condition, message) {
  totalTests++;
  if (condition) {
    passedTests++;
    console.log(`  ✅ [PASS] ${message}`);
  } else {
    console.error(`  ❌ [FAIL] ${message}`);
    throw new Error(`Assertion failed: ${message}`);
  }
}

async function request(endpoint, options = {}) {
  const url = new URL(endpoint, baseUrl);
  const isHttps = url.protocol === 'https:';
  const client = isHttps ? https : http;

  return new Promise((resolve, reject) => {
    const req = client.request(url, {
      method: options.method || 'GET',
      headers: options.headers || {},
      timeout: 10000,
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const bodyBuffer = Buffer.concat(chunks);
        const bodyText = bodyBuffer.toString('utf8');
        let json = null;
        try {
          json = JSON.parse(bodyText);
        } catch (e) {}

        resolve({
          status: res.statusCode,
          headers: res.headers,
          bodyText,
          json,
          rawBuffer: bodyBuffer,
        });
      });
    });

    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error(`Request timed out to ${endpoint}`));
    });

    if (options.body) {
      if (typeof options.body === 'string' || Buffer.isBuffer(options.body)) {
        req.write(options.body);
      } else {
        req.write(JSON.stringify(options.body));
      }
    }
    req.end();
  });
}

async function runAllTests() {
  // --- TEST 1: Health & System Diagnostics ---
  console.log(`\n📋 Suite 1: Health & System Diagnostics`);
  {
    const health = await request('/api/health');
    assert(health.status === 200, 'Health endpoint returns HTTP 200');
    assert(health.json && health.json.status === 'ok', 'Health response has status ok');
    assert(health.headers['x-content-type-options'] === 'nosniff', 'Security header X-Content-Type-Options: nosniff present');
    assert(health.headers['x-frame-options'] === 'DENY', 'Security header X-Frame-Options: DENY present');

    const status = await request('/api/system/status');
    assert(status.status === 200, 'System status endpoint returns HTTP 200');
    assert(status.json.service === 'THE DAILY DROP API', 'System status returns service title');
    assert(status.json.features.resumableRangeRequests === true, 'Feature flag resumableRangeRequests is enabled');
    assert(status.json.features.bruteForceProtection === true, 'Feature flag bruteForceProtection is enabled');
    assert(status.json.features.deltaSignaling === true, 'Feature flag deltaSignaling is enabled');
  }

  // --- TEST 2: Input Validation & Sanitization ---
  console.log(`\n📋 Suite 2: Input Validation & Bounds`);
  {
    // Invalid Custom PIN length
    const invalidPinRes = await request('/api/drop', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: { customPin: '12', text: 'Hello' }
    });
    assert(invalidPinRes.status === 400, 'Rejects custom PIN of invalid length with 400');

    // Excessive text payload
    const bigText = 'A'.repeat(520 * 1024);
    const bigTextRes = await request('/api/drop', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: { text: bigText }
    });
    assert(bigTextRes.status === 400, 'Rejects excessive text payload (>500KB) with 400');
  }

  // --- TEST 3: Drop Creation with Custom PIN & Inlined File ---
  console.log(`\n📋 Suite 3: Drop Creation & Inline Storage`);
  const testPin = 'TST' + Math.floor(Math.random() * 9 + 1);
  const testFileContent = 'Hello World from ATMR Drop automated test harness! 1234567890';
  const testFileBase64 = Buffer.from(testFileContent, 'utf8').toString('base64');
  let dropFileId = '';
  {
    const createRes = await request('/api/drop', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: {
        customPin: testPin,
        text: 'Unit test secure note',
        ttlSeconds: 300,
        files: [{
          name: 'test_file.txt',
          type: 'text/plain',
          size: Buffer.byteLength(testFileContent),
          inlineDataBase64: testFileBase64,
        }]
      }
    });

    assert(createRes.status === 200, `Drop created successfully with PIN ${testPin}`);
    assert(createRes.json.code === testPin, `Returned code matches ${testPin}`);
    assert(createRes.json.files.length === 1, 'File entry registered in drop manifest');
    dropFileId = createRes.json.files[0].id;
    assert(Boolean(dropFileId), `File ID generated: ${dropFileId}`);
  }

  // --- TEST 4: ETag & Conditional 304 Requests ---
  console.log(`\n📋 Suite 4: ETag & Conditional 304 Not Modified`);
  {
    const getRes = await request(`/api/drop/${testPin}?peek=true`);
    assert(getRes.status === 200, 'Drop retrieval returns HTTP 200');
    const etag = getRes.headers['etag'];
    assert(Boolean(etag), `ETag header generated: ${etag}`);

    // Conditional GET with matching If-None-Match
    const ifNoneMatchRes = await request(`/api/drop/${testPin}?peek=true`, {
      headers: { 'If-None-Match': etag }
    });
    assert(ifNoneMatchRes.status === 304, 'Returns HTTP 304 Not Modified when ETag matches');
  }

  // --- TEST 5: HTTP Range Requests (RFC 7233) ---
  console.log(`\n📋 Suite 5: HTTP Range Streaming (RFC 7233)`);
  {
    // 1. Full content request (200)
    const fullRes = await request(`/api/file/${testPin}/${dropFileId}`);
    assert(fullRes.status === 200, 'Full file request returns HTTP 200');
    assert(fullRes.headers['accept-ranges'] === 'bytes', 'Accept-Ranges: bytes header present');
    assert(fullRes.bodyText === testFileContent, 'Full file payload matches original text');

    // 2. Partial Content: bytes=0-10 ("Hello World")
    const rangeRes = await request(`/api/file/${testPin}/${dropFileId}`, {
      headers: { 'Range': 'bytes=0-10' }
    });
    assert(rangeRes.status === 206, 'Range request returns HTTP 206 Partial Content');
    assert(rangeRes.headers['content-range'] === `bytes 0-10/${Buffer.byteLength(testFileContent)}`, 'Content-Range header formatted correctly');
    assert(rangeRes.bodyText === 'Hello World', `Partial slice matches expected substring: "${rangeRes.bodyText}"`);

    // 3. Open-Ended Range: bytes=12-
    const openRangeRes = await request(`/api/file/${testPin}/${dropFileId}`, {
      headers: { 'Range': 'bytes=12-' }
    });
    assert(openRangeRes.status === 206, 'Open-ended range returns HTTP 206 Partial Content');
    assert(openRangeRes.bodyText === testFileContent.slice(12), 'Open-ended slice matches substring from index 12');

    // 4. Invalid Range (Out of bounds)
    const invalidRangeRes = await request(`/api/file/${testPin}/${dropFileId}`, {
      headers: { 'Range': 'bytes=5000-9999' }
    });
    assert(invalidRangeRes.status === 416, 'Out of bounds range returns HTTP 416 Range Not Satisfiable');
    assert(Boolean(invalidRangeRes.headers['content-range']), 'Returns Content-Range on 416');
  }

  // --- TEST 6: WebRTC Directional Mailbox & Delta Signaling ---
  console.log(`\n📋 Suite 6: WebRTC Directional Mailbox & Delta Signaling`);
  const roomCode = 'RTC' + Math.floor(Math.random() * 9 + 1);
  {
    const t1 = Date.now();
    // 1. Sender sends offer
    const sig1Res = await request(`/api/webrtc/${roomCode}/signal`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: {
        from: 'sender',
        type: 'offer',
        payload: { sdp: 'fake_offer_sdp' },
        timestamp: t1
      }
    });
    assert(sig1Res.status === 200, 'Sender can push signal to receiver mailbox');

    // 2. Receiver polls signals
    const poll1Res = await request(`/api/webrtc/${roomCode}/signal?for=receiver`);
    assert(poll1Res.status === 200, 'Receiver polls mailbox successfully');
    assert(poll1Res.json.signals.length === 1, 'Receiver received 1 signal');
    assert(poll1Res.json.signals[0].type === 'offer', 'Signal type is offer');
    const latestTs = poll1Res.json.latestTimestamp;

    // 3. Receiver polls with ?since=<latestTs> (No new signals yet)
    const pollDeltaRes = await request(`/api/webrtc/${roomCode}/signal?for=receiver&since=${latestTs}`);
    assert(pollDeltaRes.status === 200, 'Delta poll succeeds');
    assert(pollDeltaRes.json.signals.length === 0, 'Delta poll returns 0 signals when none added since timestamp');

    // 4. Sender pushes second signal (candidate) with newer timestamp
    const t2 = t1 + 1000;
    await request(`/api/webrtc/${roomCode}/signal`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: {
        from: 'sender',
        type: 'candidate',
        payload: { candidate: 'fake_candidate_string' },
        timestamp: t2
      }
    });

    // 5. Receiver polls with ?since=<latestTs> -> should return strictly the 1 new signal!
    const pollDelta2Res = await request(`/api/webrtc/${roomCode}/signal?for=receiver&since=${latestTs}`);
    assert(pollDelta2Res.json.signals.length === 1, 'Delta poll correctly returned ONLY the 1 new signal');
    assert(pollDelta2Res.json.signals[0].type === 'candidate', 'Delta signal is the new candidate');
  }

  // --- TEST 7: Burn-After-Read Lifecycle ---
  console.log(`\n📋 Suite 7: Burn-After-Read Lifecycle`);
  const burnPin = 'BRN' + Math.floor(Math.random() * 9 + 1);
  {
    await request('/api/drop', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: {
        customPin: burnPin,
        text: 'Top Secret Payload',
        burnAfterRead: true,
        ttlSeconds: 120
      }
    });

    // Sender peek should not burn
    const peekRes = await request(`/api/drop/${burnPin}?peek=true`);
    assert(peekRes.status === 200, 'Sender peek does not burn the drop');

    // Receiver retrieves -> burns drop
    const retrieveRes = await request(`/api/drop/${burnPin}`);
    assert(retrieveRes.status === 200, 'Receiver successfully retrieves burn-after-read drop');

    // Immediate second retrieve must 404
    const secondRetrieveRes = await request(`/api/drop/${burnPin}`);
    assert(secondRetrieveRes.status === 404, 'Second retrieval is blocked with HTTP 404 (Burned)');

    // Sender peek now receives pickedUp: true confirmation marker
    const peekAfterBurnRes = await request(`/api/drop/${burnPin}?peek=true`);
    assert(peekAfterBurnRes.status === 200, 'Sender peek succeeds after burn');
    assert(peekAfterBurnRes.json.drop.pickedUp === true, 'Sender receives pickedUp confirmation');
  }

  // --- TEST 8: Drop Deletion & Cleanup ---
  console.log(`\n📋 Suite 8: Drop Deletion & Cleanup`);
  {
    const delRes = await request(`/api/drop/${testPin}`, { method: 'DELETE' });
    assert(delRes.status === 200, 'Delete drop endpoint returns HTTP 200');

    const verifyDel = await request(`/api/drop/${testPin}?peek=true`);
    assert(verifyDel.status === 404, 'Deleted drop returns HTTP 404');
  }

  // --- TEST 9: Free-Tier Quota Sentinel & Shield Mode ---
  console.log(`\n📋 Suite 9: Free-Tier Quota Sentinel & Self-Preserving Shield`);
  {
    const quotaRes = await request('/api/system/quota');
    assert(quotaRes.status === 200, 'Quota sentinel returns HTTP 200');
    assert(quotaRes.json.status === 'active', 'Quota sentinel status is active');
    assert(quotaRes.json.quota.dailyWrites.limit === 1000, 'Daily KV write limit tracked as 1,000');
    assert(quotaRes.json.quota.dailyReads.limit === 100000, 'Daily KV read limit tracked as 100,000');
    assert(['OPTIMAL', 'ECO_SAVER', 'EMERGENCY_P2P'].includes(quotaRes.json.shieldMode), `Shield mode valid: ${quotaRes.json.shieldMode}`);
    assert(quotaRes.json.utilitiesActive.zeroWritePickup === true, 'Zero-write pickup utility active');
    assert(quotaRes.json.utilitiesActive.edgeCacheShield === true, 'Edge-cache shield utility active');
    assert(quotaRes.json.utilitiesActive.signalWriteBudgeting === true, 'WebRTC signal write budgeting active');
  }

  // --- TEST 10: Zero-Write Ephemeral Pickup & Edge Cache Shield Verification ---
  console.log(`\n📋 Suite 10: Zero-Write Ephemeral Pickup Protocol & Cache Headers`);
  const ephemPin = 'ZRO' + Math.floor(Math.random() * 9 + 1);
  const ephemContent = 'Cloudflare free tier zero-write supercharger test payload';
  const ephemBase64 = Buffer.from(ephemContent, 'utf8').toString('base64');
  {
    // 1. Create drop
    const createRes = await request('/api/drop', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: {
        customPin: ephemPin,
        text: 'Zero write note',
        ttlSeconds: 180,
        files: [{
          name: 'zero_write.txt',
          type: 'text/plain',
          size: Buffer.byteLength(ephemContent),
          inlineDataBase64: ephemBase64,
        }]
      }
    });
    assert(createRes.status === 200, `Created non-burn drop with PIN ${ephemPin}`);
    const ephemFileId = createRes.json.files[0].id;

    // 2. Initial sender peek -> pickedUp must be false
    const initialPeek = await request(`/api/drop/${ephemPin}?peek=true`);
    assert(initialPeek.status === 200, 'Initial peek successful');
    assert(initialPeek.json.drop.pickedUp === false, 'Initial state: pickedUp is false before receiver connects');

    // 3. Receiver retrieves drop (consumes 0 KV writes via ephemeralPickupStore!)
    const receiverGet = await request(`/api/drop/${ephemPin}`);
    assert(receiverGet.status === 200, 'Receiver fetches drop successfully');
    assert(receiverGet.json.drop.pickedUp === true, 'Receiver response indicates pickedUp: true');

    // 4. Sender peek -> immediately sees pickedUp: true from ephemeral store without KV write
    const postPickupPeek = await request(`/api/drop/${ephemPin}?peek=true`);
    assert(postPickupPeek.status === 200, 'Sender peek after pickup succeeds');
    assert(postPickupPeek.json.drop.pickedUp === true, 'Sender confirms pickup in real-time via Zero-Write protocol');
    assert(Boolean(postPickupPeek.json.drop.pickedUpAt), 'Sender receives pickedUpAt timestamp');

    // 5. Test Edge Cache headers on file stream
    const file1Res = await request(`/api/file/${ephemPin}/${ephemFileId}`);
    assert(file1Res.status === 200, 'File retrieval returns HTTP 200');
    assert(file1Res.headers['cache-control'].includes('public'), 'Cache-Control header specifies public caching');
    assert(file1Res.headers['cache-control'].includes('immutable'), 'Cache-Control specifies immutable for free edge re-use');

    // 6. Clean up drop
    await request(`/api/drop/${ephemPin}`, { method: 'DELETE' });
  }

  console.log(`\n=======================================================`);
  console.log(`🎉 ALL ${passedTests}/${totalTests} TESTS PASSED WITH 100% SUCCESS!`);
  console.log(`=======================================================\n`);
}

runAllTests().catch((err) => {
  console.error('\n❌ Test Suite Aborted with Error:', err);
  process.exit(1);
});
