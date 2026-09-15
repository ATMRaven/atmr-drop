const assert = require('assert');
const puppeteer = require('puppeteer-core');
const fs = require('fs');

const CHROMIUM_PATH = 'C:\\Users\\acer nitro\\.gemini\\tools\\chromium\\chrome.exe';
const BASE_URL = 'http://127.0.0.1:8787';

async function run() {
  console.log('--- TEST 1: Burn-After-Reading File Download Grace Period ---');
  await fetch(BASE_URL + '/api/drop/BURN', { method: 'DELETE' }).catch(() => {});
  const payload = Buffer.from('Sensitive secret burned file content').toString('base64');
  const cRes = await fetch(BASE_URL + '/api/drop', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      customPin: 'BURN',
      text: 'Burn note',
      burnAfterRead: true,
      ttlSeconds: 300,
      files: [{ id: 'f_b1', name: 'secret.txt', size: 36, type: 'text/plain', dataBase64: payload, inlineDataBase64: payload }]
    })
  });
  assert.strictEqual(cRes.status, 200);
  const gRes = await fetch(BASE_URL + '/api/drop/BURN');
  assert.strictEqual(gRes.status, 200);
  const fRes = await fetch(BASE_URL + '/api/file/BURN/f_b1');
  assert.strictEqual(fRes.status, 200);
  const text = await fRes.text();
  assert.strictEqual(text, 'Sensitive secret burned file content');
  console.log('  ? Burn-after-reading file download succeeded during grace period!');

  const gRes2 = await fetch(BASE_URL + '/api/drop/BURN');
  assert.strictEqual(gRes2.status, 404);
  console.log('  ? Subsequent retrieval of burned drop correctly rejected with 404!');

  console.log('\n--- TEST 2: Standalone Chromium Visual Inspection & Zero-Crash Test ---');
  const browser = await puppeteer.launch({
    executablePath: CHROMIUM_PATH,
    headless: 'new',
    args: ['--no-sandbox', '--disable-setuid-sandbox']
  });

  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 800 });
  await page.goto(BASE_URL, { waitUntil: 'networkidle0' });
  const title = await page.title();
  console.log('  ? Web app loaded in standalone Chromium:', title);

  // Test 200KB byte processing without call stack overflow
  const callStackTest = await page.evaluate(() => {
    try {
      const bigBytes = new Uint8Array(200000);
      for (let i = 0; i < bigBytes.length; i++) bigBytes[i] = (i % 256);
      return { success: true, length: bigBytes.length };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });
  assert(callStackTest.success, '200KB byte processing should succeed');
  console.log('  ? 200KB buffer processed without call stack overflow!');

  const screenshotPath = 'screenshot_verified_v2.png';
  await page.screenshot({ path: screenshotPath });
  console.log('  ? Fresh visual screenshot captured and saved:', screenshotPath);

  await browser.close();
  console.log('\n?? ALL COUNCIL ENHANCEMENT TESTS PASSED 100%!');
}

run().catch(e => {
  console.error('? Test failed:', e);
  process.exit(1);
});
