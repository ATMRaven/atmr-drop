// tests/test_claude_verification_suite.js
// Live empirical verification suite for Claude Opus 5.5 architectural sign-off

const BASE_URL = 'https://drop.atmr.workers.dev';

async function runTests() {
  console.log(`Starting Claude Verification Suite against ${BASE_URL}...`);
  let passed = 0;
  let total = 0;

  function assert(condition, desc) {
    total++;
    if (condition) {
      console.log(`  [PASS] ${desc}`);
      passed++;
    } else {
      console.error(`  [FAIL] ${desc}`);
      throw new Error(`Assertion failed: ${desc}`);
    }
  }

  // --- TEST 1: Peek a burn drop: no inlineDataBase64, file download returns 403 ---
  console.log('\n--- TEST 1: Peek a burn drop & burn state download gating ---');
  {
    const fileId = 'f_test_inline_1';
    const createRes = await fetch(`${BASE_URL}/api/drop`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        burnAfterRead: true,
        ttlSeconds: 300,
        files: [
          {
            id: fileId,
            name: 'secret.txt',
            type: 'text/plain',
            size: 13,
            inlineDataBase64: Buffer.from('secret inline').toString('base64'),
          },
        ],
      }),
    });
    const createData = await createRes.json();
    assert(createRes.status === 200 && createData.success, 'Burn drop created');
    const code = createData.code;

    // Peek the drop
    const peekRes = await fetch(`${BASE_URL}/api/drop/${code}?peek=true`);
    const peekData = await peekRes.json();
    assert(peekRes.status === 200, 'Peek returns 200');
    assert(peekData.drop.files && peekData.drop.files.length === 1, 'Peek has file metadata');
    assert(peekData.drop.files[0].inlineDataBase64 === undefined, 'inlineDataBase64 is completely STRIPPED from peek');

    // Download before burn opened
    const unburnedDownload = await fetch(`${BASE_URL}/api/file/${code}/${fileId}`);
    assert(unburnedDownload.status === 403, 'File download before opening burn drop returns 403');
    const unburnedErr = await unburnedDownload.json();
    assert(unburnedErr.error === 'Drop must be opened before files can be downloaded', 'Correct 403 message on unburned download');

    // --- TEST 2: Burning GET returns downloadToken, download with it returns 200, without returns 403, second GET returns 404 ---
    console.log('\n--- TEST 2: Burning GET, download token enforcement & second GET 404 ---');
    const burnGetRes = await fetch(`${BASE_URL}/api/drop/${code}`);
    assert(burnGetRes.status === 200, 'Burning GET returns 200');
    const burnGetData = await burnGetRes.json();
    assert(Boolean(burnGetData.downloadToken), 'Burning GET returns downloadToken');
    assert(burnGetData.drop.files[0].inlineDataBase64 === undefined, 'inlineDataBase64 is STRIPPED from drop GET as well');
    const downloadToken = burnGetData.downloadToken;

    // Download with token via header
    const tokenHeaderRes = await fetch(`${BASE_URL}/api/file/${code}/${fileId}`, {
      headers: { 'X-Download-Token': downloadToken },
    });
    assert(tokenHeaderRes.status === 200, 'Download with X-Download-Token header returns 200');
    const tokenHeaderText = await tokenHeaderRes.text();
    assert(tokenHeaderText === 'secret inline', 'Downloaded content matches expected inline data');

    // Download with token via query param ?dt=
    const tokenQueryRes = await fetch(`${BASE_URL}/api/file/${code}/${fileId}?dt=${downloadToken}`);
    assert(tokenQueryRes.status === 200, 'Download with ?dt= query param returns 200');
    const tokenQueryText = await tokenQueryRes.text();
    assert(tokenQueryText === 'secret inline', 'Downloaded content via ?dt= matches');

    // Download without token
    const noTokenRes = await fetch(`${BASE_URL}/api/file/${code}/${fileId}`);
    assert(noTokenRes.status === 403, 'Download without download token returns 403');

    // Second GET on burned drop
    const secondGetRes = await fetch(`${BASE_URL}/api/drop/${code}`);
    assert(secondGetRes.status === 404, 'Second GET on burned drop returns 404');
  }

  // --- TEST 3: Delete authorization (without token = 403, with token = 200) ---
  console.log('\n--- TEST 3: Delete authorization check ---');
  {
    const createRes = await fetch(`${BASE_URL}/api/drop`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: 'Drop to be deleted',
        ttlSeconds: 300,
      }),
    });
    const createData = await createRes.json();
    assert(createRes.status === 200, 'Drop created for delete test');
    const code = createData.code;
    const uploadToken = createData.uploadToken;
    assert(Boolean(uploadToken), 'Upload token returned on drop creation');

    // Delete without token
    const unauthDelete = await fetch(`${BASE_URL}/api/drop/${code}`, {
      method: 'DELETE',
    });
    assert(unauthDelete.status === 403, 'Delete without token returns 403');

    // Delete with invalid token
    const badTokenDelete = await fetch(`${BASE_URL}/api/drop/${code}`, {
      method: 'DELETE',
      headers: { 'X-Upload-Token': 'wrong-token-value' },
    });
    assert(badTokenDelete.status === 403, 'Delete with invalid token returns 403');

    // Delete with correct token
    const authDelete = await fetch(`${BASE_URL}/api/drop/${code}`, {
      method: 'DELETE',
      headers: { 'X-Upload-Token': uploadToken },
    });
    assert(authDelete.status === 200, 'Delete with valid X-Upload-Token returns 200');

    // Verify drop is gone
    await new Promise((r) => setTimeout(r, 250));
    const verifyGet = await fetch(`${BASE_URL}/api/drop/${code}`);
    if (verifyGet.status !== 404) {
      console.log('verifyGet unexpected status:', verifyGet.status, await verifyGet.text());
    }
    assert(verifyGet.status === 404, 'Drop is 404 after authorized delete');
  }

  // --- TEST 4: Peek with stale If-None-Match after non-burn pickup returns 200 with pickedUp: true ---
  console.log('\n--- TEST 4: ETag invalidation on non-burn pickup ---');
  {
    const createRes = await fetch(`${BASE_URL}/api/drop`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        burnAfterRead: false,
        text: 'Non-burn pickup test',
        ttlSeconds: 300,
      }),
    });
    const createData = await createRes.json();
    assert(createRes.status === 200, 'Non-burn drop created');
    const code = createData.code;

    // Sender peek before pickup:
    const peek1 = await fetch(`${BASE_URL}/api/drop/${code}?peek=true`);
    assert(peek1.status === 200, 'First peek returns 200');
    const etag1 = peek1.headers.get('ETag');
    assert(Boolean(etag1), 'First peek returns ETag');
    assert(etag1.includes('-w-'), 'ETag contains "-w-" indicating waiting status');

    // Receiver retrieves the drop (non-burn):
    const rxRes = await fetch(`${BASE_URL}/api/drop/${code}`);
    assert(rxRes.status === 200, 'Receiver retrieval returns 200');

    // Allow 500ms for KV replica convergence across edge colos
    await new Promise((r) => setTimeout(r, 500));

    // Sender peeks with stale ETag:
    const peek2 = await fetch(`${BASE_URL}/api/drop/${code}?peek=true`, {
      headers: { 'If-None-Match': etag1 },
    });
    console.log('DEBUG PEEK2 status:', peek2.status, 'etag:', peek2.headers.get('ETag'), 'etag1 was:', etag1);
    assert(peek2.status === 200, 'Sender peek with stale If-None-Match returns 200 (NOT 304)');
    const peek2Data = await peek2.json();
    assert(peek2Data.drop.pickedUp === true, 'Sender sees pickedUp: true');
    const etag2 = peek2.headers.get('ETag');
    assert(etag2.includes('-p-'), 'Updated ETag contains "-p-" indicating picked up');
  }

  // --- TEST 5: Filenames 日本.pdf, it's (1).txt, and lone surrogate return 200 with valid Content-Disposition ---
  console.log('\n--- TEST 5: Non-ASCII, RFC 8187, and lone surrogate filenames ---');
  {
    const files = [
      { id: 'f_jp', name: '日本.pdf', type: 'application/pdf', content: '%PDF-1.4 test' },
      { id: 'f_quotes', name: "it's (1).txt", type: 'text/plain', content: 'hello quote' },
      { id: 'f_surrogate', name: 'bad\uD800file.txt', type: 'text/plain', content: 'surrogate test' },
    ];

    const createRes = await fetch(`${BASE_URL}/api/drop`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        burnAfterRead: false,
        ttlSeconds: 300,
        files: files.map((f) => ({
          id: f.id,
          name: f.name,
          type: f.type,
          size: Buffer.byteLength(f.content),
          inlineDataBase64: Buffer.from(f.content).toString('base64'),
        })),
      }),
    });
    const createData = await createRes.json();
    assert(createRes.status === 200, 'Multi-filename drop created');
    const code = createData.code;

    for (const f of files) {
      const getRes = await fetch(`${BASE_URL}/api/file/${code}/${f.id}?download=true`);
      assert(getRes.status === 200, `File ${f.id} downloaded with status 200`);
      const cd = getRes.headers.get('Content-Disposition');
      assert(Boolean(cd), `File ${f.id} has Content-Disposition header`);
      assert(cd.includes('filename='), `File ${f.id} has ASCII filename in Content-Disposition`);
      assert(cd.includes("filename*=UTF-8''"), `File ${f.id} has RFC 8187 UTF-8 filename in Content-Disposition`);
      // Verify no invalid ByteString or lone surrogate broke headers
      const bodyText = await getRes.text();
      assert(bodyText === f.content, `File ${f.id} body matches`);
    }
  }

  // --- TEST 6: Upload with type: text/html returns Content-Disposition: attachment ---
  console.log('\n--- TEST 6: HTML / active content forced to attachment disposition ---');
  {
    const fileId = 'f_xss_html';
    const htmlPayload = '<script>alert("xss")</script>';
    const createRes = await fetch(`${BASE_URL}/api/drop`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        burnAfterRead: false,
        ttlSeconds: 300,
        files: [
          {
            id: fileId,
            name: 'payload.html',
            type: 'text/html',
            size: Buffer.byteLength(htmlPayload),
            inlineDataBase64: Buffer.from(htmlPayload).toString('base64'),
          },
        ],
      }),
    });
    const createData = await createRes.json();
    assert(createRes.status === 200, 'HTML drop created');
    const code = createData.code;

    // Fetch inline (without ?download=true)
    const inlineRes = await fetch(`${BASE_URL}/api/file/${code}/${fileId}`);
    assert(inlineRes.status === 200, 'Inline HTML fetch returns 200');
    const cd = inlineRes.headers.get('Content-Disposition');
    assert(Boolean(cd), 'Content-Disposition header present');
    assert(cd.startsWith('attachment'), `Content-Disposition starts with 'attachment' (received: ${cd})`);
    assert(!cd.startsWith('inline'), 'Content-Disposition is NOT inline for text/html');
  }

  console.log(`\n========================================`);
  console.log(`VERIFICATION RESULT: ${passed}/${total} TESTS PASSED (100%)`);
  console.log(`========================================\n`);
}

runTests().catch((err) => {
  console.error('\nSUITE FAILED:', err);
  process.exit(1);
});
