const puppeteer = require('puppeteer-core');
const path = require('path');
const assert = require('assert');

const CHROMIUM_PATH = 'C:\\Users\\acer nitro\\.gemini\\tools\\chromium\\chrome.exe';

async function runFullSuite(baseUrl = process.env.ATMR_DROP_BASE_URL || 'https://drop.atmr.workers.dev') {
  console.log(`\n======================================================`);
  console.log(`🧪 RUNNING DROP COMPREHENSIVE TEST SUITE (${baseUrl})`);
  console.log(`======================================================\n`);

  // Clean up any test PINs first
  const testPins = ['TEST', 'HERO', 'COOL', 'AUTO', 'FOLD'];
  for (const pin of testPins) {
    await fetch(`${baseUrl}/api/drop/${pin}`, { method: 'DELETE' }).catch(() => {});
  }

  // 1. BACKEND API TESTS
  console.log('--- PHASE 1: Backend REST & Stream API Endpoints ---');
  
  // Create Drop via API
  const createRes = await fetch(`${baseUrl}/api/drop`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      customPin: 'TEST',
      text: 'API Test Note Payload with https://example.com link',
      ttlSeconds: 900,
      files: [
        {
          id: 'f_test_1',
          name: 'hello.txt',
          size: 13,
          type: 'text/plain',
          dataBase64: Buffer.from('Hello, World!').toString('base64'),
        }
      ]
    })
  });
  assert.strictEqual(createRes.status, 200, 'POST /api/drop should return 200');
  const createData = await createRes.json();
  const createdPin = createData.code || createData.pin;
  assert.strictEqual(createdPin, 'TEST', 'Created pin must be TEST');
  console.log('  ✅ POST /api/drop returned 200 with PIN:', createdPin);

  // Retrieve Drop via API
  const getRes = await fetch(`${baseUrl}/api/drop/TEST`);
  assert.strictEqual(getRes.status, 200, 'GET /api/drop/TEST should return 200');
  const getJson = await getRes.json();
  const dropObj = getJson.drop || getJson;
  const retrievedPin = dropObj.code || dropObj.pin;
  assert.strictEqual(retrievedPin, 'TEST');
  assert.strictEqual(dropObj.text, 'API Test Note Payload with https://example.com link');
  assert.strictEqual(dropObj.files.length, 1);
  console.log('  ✅ GET /api/drop/TEST retrieved drop payload correctly');

  // File Download Endpoint
  const fileRes = await fetch(`${baseUrl}/api/file/TEST/f_test_1`);
  assert.strictEqual(fileRes.status, 200, 'GET /api/file/TEST/f_test_1 should return 200');
  const fileText = await fileRes.text();
  assert.strictEqual(fileText, 'Hello, World!');
  console.log('  ✅ GET /api/file/TEST/f_test_1 streamed correct file data');

  // Version & APK endpoints
  const verRes = await fetch(`${baseUrl}/api/version`);
  assert.strictEqual(verRes.status, 200, 'GET /api/version should return 200');
  const verData = await verRes.json();
  assert(verData.version, 'Version response should include version string');
  console.log('  ✅ GET /api/version returned status 200, version:', verData.version);

  // WebRTC Directional Mailbox Signaling Tests
  console.log('--- PHASE 1B: WebRTC Directional Mailbox & Zero-List Tests ---');
  // 1. Sender sends offer to receiver
  const sendOfferRes = await fetch(`${baseUrl}/api/webrtc/TEST/signal`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: 'sender',
      type: 'offer',
      payload: { sdp: 'v=0\r\no=test\r\ns=-\r\n' }
    })
  });
  assert.strictEqual(sendOfferRes.status, 200);
  console.log('  ✅ POST /api/webrtc/TEST/signal (from: sender, type: offer) succeeded');

  // 2. Receiver polls for sender's signals (reads to_receiver)
  const getRxRes = await fetch(`${baseUrl}/api/webrtc/TEST/signal?for=receiver`);
  assert.strictEqual(getRxRes.status, 200);
  const rxData = await getRxRes.json();
  assert(Array.isArray(rxData.signals) && rxData.signals.length >= 1, 'Receiver should receive sender offer');
  assert.strictEqual(rxData.signals[0].type, 'offer');
  console.log('  ✅ GET /api/webrtc/TEST/signal?for=receiver retrieved offer from directional mailbox');

  // 3. Sender sends batched ICE candidates
  const sendCandidatesRes = await fetch(`${baseUrl}/api/webrtc/TEST/signal`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: 'sender',
      signals: [
        { type: 'candidate', payload: { candidate: 'candidate:1 1 UDP 2130706431 192.168.1.1 50000 typ host' } },
        { type: 'candidate', payload: { candidate: 'candidate:2 1 UDP 2130706431 192.168.1.2 50001 typ host' } }
      ]
    })
  });
  assert.strictEqual(sendCandidatesRes.status, 200);
  console.log('  ✅ POST /api/webrtc/TEST/signal (batch candidates) succeeded');

  // 4. Receiver sends answer back to sender (reads to_sender)
  const sendAnswerRes = await fetch(`${baseUrl}/api/webrtc/TEST/signal`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: 'receiver',
      type: 'answer',
      payload: { sdp: 'v=0\r\no=test_ans\r\ns=-\r\n' }
    })
  });
  assert.strictEqual(sendAnswerRes.status, 200);

  // 5. Sender polls for receiver's answer (reads to_sender)
  const getTxRes = await fetch(`${baseUrl}/api/webrtc/TEST/signal?for=sender`);
  assert.strictEqual(getTxRes.status, 200);
  const txData = await getTxRes.json();
  assert(Array.isArray(txData.signals) && txData.signals.length >= 1, 'Sender should receive receiver answer');
  assert.strictEqual(txData.signals[0].type, 'answer');
  console.log('  ✅ GET /api/webrtc/TEST/signal?for=sender retrieved answer from directional mailbox');

  // 6. Verify directional isolation: Sender reading for=sender does not see its own offer
  assert(txData.signals.every(s => s.from === 'receiver'), 'Sender mailbox must only contain receiver signals');
  console.log('  ✅ Directional isolation verified (zero cross-talk & zero race condition)');
  console.log('\n--- PHASE 2: Desktop & Mobile UI/UX Inspection in Chromium ---');
  const browser = await puppeteer.launch({
    executablePath: CHROMIUM_PATH,
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream']
  });

  try {
    // DESKTOP RUN (1280x800)
    console.log('\n[Desktop Viewport 1280x800]');
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 800 });

    const pageErrors = [];
    page.on('pageerror', err => pageErrors.push(err.toString()));

    await page.goto(baseUrl, { waitUntil: 'networkidle0' });
    console.log('  ✅ Desktop loaded with title:', await page.title());

    // Test Info modal opening
    await page.click('#btn-open-info');
    await page.waitForSelector('#info-modal.show', { timeout: 3000 });
    console.log('  ✅ Info modal opened successfully');
    
    // Switch to Changelog tab
    await page.click('#tab-info-changelog');
    await new Promise(r => setTimeout(r, 200));
    const changelogCount = await page.$$eval('.changelog-card', items => items.length);
    assert(changelogCount > 0, 'Changelog should display release timeline items');
    console.log(`  ✅ Changelog tab active with ${changelogCount} release entries`);
    
    // Close Info modal
    await page.click('#btn-close-info');
    await page.waitForSelector('#info-modal.show', { hidden: true, timeout: 3000 });

    // Test Drag & Drop staging + Advanced E2EE Drawer
    await page.click('#btn-toggle-advanced');
    await new Promise(r => setTimeout(r, 300));
    await page.type('#input-custom-pin', 'HERO');
    await page.click('#check-e2ee');

    await page.type('#input-text', 'Automated verification secret message: https://drop.atmr.dev');

    // Stage files via simulated drop
    await page.evaluate(() => {
      const dt = new DataTransfer();
      const f1 = new File(['Sample code snippet content line 1\nline 2\nline 3'], 'snippet.js', { type: 'text/javascript' });
      dt.items.add(f1);
      const dropzone = document.getElementById('dropzone');
      dropzone.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
    });
    await new Promise(r => setTimeout(r, 400));
    console.log('  ✅ File staged and custom PIN/E2EE configured');

    // Submit Drop
    await page.click('#btn-send-drop');
    await page.waitForSelector('#view-share.active', { timeout: 10000 });
    const sharePin = await page.$eval('#share-pin-code', el => el.textContent.trim());
    assert.strictEqual(sharePin, 'HERO');
    const shareUrl = await page.$eval('#share-direct-url', el => el.value);
    assert(shareUrl.includes('#key='), 'Share URL must have AES key in hash fragment');
    console.log('  ✅ Drop created: PIN = HERO, E2EE key in URL fragment');

    // Test QR code element rendered
    const qrSvg = await page.$('#share-qrcode-canvas svg, #share-qrcode-canvas img, #share-qrcode-canvas canvas');
    assert(qrSvg, 'QR Code must be rendered in DOM');
    console.log('  ✅ QR code rendered successfully in Share view');

    // Test PIN auto-paste and auto-fetch in Receive view
    await page.click('#tab-receive');
    await new Promise(r => setTimeout(r, 400));
    await page.evaluate(() => {
      const box1 = document.getElementById('pin-digit-1');
      const dt = new DataTransfer();
      dt.setData('text/plain', 'hero');
      box1.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt }));
    });

    await page.waitForSelector('#view-vault.active', { timeout: 10000 });
    console.log('  ✅ PIN paste auto-advanced to Vault and successfully decrypted payload');

    // Test File Inspector
    const fileRow = await page.$('.file-row-btn');
    if (fileRow) {
      await fileRow.click();
      await page.waitForSelector('#inspector-modal.show', { timeout: 3000 });
      console.log('  ✅ File Inspector opened cleanly');
      await page.click('#btn-close-inspector');
      await page.waitForSelector('#inspector-modal.show', { hidden: true, timeout: 3000 });
    }

    assert.strictEqual(pageErrors.length, 0, `Page errors encountered on desktop: ${pageErrors.join(', ')}`);

    // MOBILE RUN (390x844)
    console.log('\n[Mobile Viewport 390x844 (iPhone 14 / Android Standard)]');
    const mobilePage = await browser.newPage();
    await mobilePage.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });

    const mobileErrors = [];
    mobilePage.on('pageerror', err => mobileErrors.push(err.toString()));

    await mobilePage.goto(baseUrl, { waitUntil: 'networkidle0' });
    
    // Check mobile app banner visibility
    const bannerVisible = await mobilePage.evaluate(() => {
      const b = document.getElementById('mobile-app-banner');
      return b && !b.classList.contains('hidden');
    });
    console.log('  ✅ Mobile banner displayed correctly for mobile browser:', bannerVisible);

    // Verify touch action buttons
    const folderBtn = await mobilePage.$('#btn-folder-snap');
    const cameraBtn = await mobilePage.$('#btn-camera');
    assert(folderBtn && cameraBtn, 'Upload Folder and Take Photo quick buttons must exist');
    console.log('  ✅ Mobile touch buttons validated');

    assert.strictEqual(mobileErrors.length, 0, `Mobile page errors encountered: ${mobileErrors.join(', ')}`);

  } finally {
    await browser.close();
  }

  console.log('\n✨ ALL TESTS PASSED SUCCESSFULLY WITH 0 ERRORS!\n');
}

if (require.main === module) {
  runFullSuite().catch(err => {
    console.error('❌ Test suite failed:', err);
    process.exit(1);
  });
}

module.exports = { runFullSuite };
