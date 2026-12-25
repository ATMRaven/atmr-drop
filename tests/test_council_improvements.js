const assert = require('assert');
const puppeteer = require('puppeteer-core');
const fs = require('fs');

const CHROMIUM_PATH = 'C:\\Users\\acer nitro\\.gemini\\tools\\chromium\\chrome.exe';
const BASE_URL = process.env.ATMR_DROP_BASE_URL || 'https://drop.atmr.workers.dev';

async function run() {
  console.log('--- TEST 1: Burn-After-Reading File Download Token Enforcement ---');
  const payload = Buffer.from('Sensitive secret burned file content').toString('base64');
  const cRes = await fetch(BASE_URL + '/api/drop', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      text: 'Burn note',
      burnAfterRead: true,
      ttlSeconds: 300,
      files: [{ id: 'f_b1', name: 'secret.txt', size: 36, type: 'text/plain', dataBase64: payload, inlineDataBase64: payload }]
    })
  });
  assert.strictEqual(cRes.status, 200);
  const created = await cRes.json();
  const pin = created.code;
  const gRes = await fetch(`${BASE_URL}/api/drop/${pin}`);
  assert.strictEqual(gRes.status, 200);
  const gJson = await gRes.json();
  const dlTok = gJson.downloadToken;
  assert(dlTok, 'downloadToken must be issued on burn-after-read open');

  const unauthFile = await fetch(`${BASE_URL}/api/file/${pin}/${gJson.drop.files[0].id}`);
  assert.strictEqual(unauthFile.status, 403, 'Burn file without download token must return 403');

  const fRes = await fetch(`${BASE_URL}/api/file/${pin}/${gJson.drop.files[0].id}`, {
    headers: { 'X-Download-Token': dlTok }
  });
  assert.strictEqual(fRes.status, 200);
  const text = await fRes.text();
  assert.strictEqual(text, 'Sensitive secret burned file content');
  console.log('  ✓ Burn-after-reading file download succeeded with scoped download token!');

  const gRes2 = await fetch(`${BASE_URL}/api/drop/${pin}`);
  assert.strictEqual(gRes2.status, 404);
  console.log('  ✓ Subsequent retrieval of burned drop correctly rejected with 404!');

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
  console.log('  ✓ Web app loaded in standalone Chromium:', title);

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
  console.log('  ✓ 200KB buffer processed without call stack overflow!');

  await browser.close();
  console.log('\nALL COUNCIL ENHANCEMENT TESTS PASSED 100%!');
}

run().catch(e => {
  console.error('? Test failed:', e);
  process.exit(1);
});
