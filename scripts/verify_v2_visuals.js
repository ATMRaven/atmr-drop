const puppeteer = require('puppeteer');
const path = require('path');

const ARTIFACTS_DIR = 'C:\\Users\\acer nitro\\.gemini\\antigravity-ide\\brain\\7a508fb4-63e4-4142-99df-8ca65df915ee';
const targetUrl = process.argv[2] || 'https://drop.atmr.workers.dev';

(async () => {
  console.log(`Starting visual verification on ${targetUrl}...`);
  const browser = await puppeteer.launch({
    executablePath: 'C:\\Users\\acer nitro\\.gemini\\tools\\chromium\\chrome.exe',
    headless: 'new',
    args: ['--no-sandbox', '--disable-setuid-sandbox']
  });

  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900, deviceScaleFactor: 2 });

  // 1. Home screen showing v2.0.0 footer and input bar
  await page.goto(targetUrl, { waitUntil: 'networkidle0' });
  await page.waitForSelector('#footer-version-val');
  const footerVersion = await page.$eval('#footer-version-val', el => el.textContent);
  console.log(`Reported footer version: v${footerVersion}`);

  // Open Advanced Options to show Zero-DB Toggle
  const btnAdvanced = await page.$('#btn-toggle-advanced');
  if (btnAdvanced) {
    await btnAdvanced.click();
    await new Promise(r => setTimeout(r, 400));
  }

  const shot1 = path.join(ARTIFACTS_DIR, '12_v2_home_with_zerodb_toggle.png');
  await page.screenshot({ path: shot1 });
  console.log(`Saved screenshot: ${shot1}`);

  // 2. Toggle Zero-DB on and create a Zero-DB Drop
  await page.click('#check-zero-db');
  await page.type('#input-text', 'Quantum confidential launch token v2.0.0 🚀🔐');
  await page.click('#btn-send-drop');

  // Wait for Share Screen
  await page.waitForSelector('#view-share.active', { timeout: 10000 });
  await new Promise(r => setTimeout(r, 600));

  const shareUrl = await page.$eval('#share-direct-url', el => el.value);
  console.log(`Generated Zero-DB Direct URL: ${shareUrl.slice(0, 70)}...`);

  const shot2 = path.join(ARTIFACTS_DIR, '13_v2_zerodb_share_screen.png');
  await page.screenshot({ path: shot2 });
  console.log(`Saved screenshot: ${shot2}`);

  // 3. Open the Zero-DB URL in a fresh page and verify instant local decryption
  const receiverPage = await browser.newPage();
  await receiverPage.setViewport({ width: 1280, height: 900, deviceScaleFactor: 2 });
  await receiverPage.goto(shareUrl, { waitUntil: 'networkidle0' });

  // Wait for Vault screen
  await receiverPage.waitForSelector('#view-vault.active', { timeout: 10000 });
  await new Promise(r => setTimeout(r, 600));

  const decryptedText = await receiverPage.$eval('#received-text-content', el => el.textContent);
  console.log(`Vault Decrypted Text: "${decryptedText}"`);

  const shot3 = path.join(ARTIFACTS_DIR, '14_v2_zerodb_vault_decrypted.png');
  await receiverPage.screenshot({ path: shot3 });
  console.log(`Saved screenshot: ${shot3}`);

  // 4. Mobile Viewport (iPhone 14 / Android: 390x844)
  await receiverPage.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 });
  await new Promise(r => setTimeout(r, 400));
  const shot4 = path.join(ARTIFACTS_DIR, '15_v2_mobile_vault_decrypted.png');
  await receiverPage.screenshot({ path: shot4 });
  console.log(`Saved screenshot: ${shot4}`);

  await browser.close();
  console.log('✅ Visual verification complete across all screens and viewports!');
})().catch(err => {
  console.error('Visual verification failed:', err);
  process.exit(1);
});
