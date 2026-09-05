const puppeteer = require('puppeteer-core');
const path = require('path');
const fs = require('fs');

const CHROMIUM_PATH = 'C:\\Users\\acer nitro\\.gemini\\tools\\chromium\\chrome.exe';
const ARTIFACT_DIR = 'C:\\Users\\acer nitro\\.gemini\\antigravity-ide\\brain\\7a508fb4-63e4-4142-99df-8ca65df915ee';

async function runVisualAudit() {
  console.log('🚀 Launching Visual Audit with standalone Chromium...');
  const browser = await puppeteer.launch({
    executablePath: CHROMIUM_PATH,
    headless: 'new',
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-web-security']
  });

  const page = await browser.newPage();
  await page.setViewport({ width: 1200, height: 900 });

  // 1. Visit Send view
  console.log('--- 1. Capturing Send View with Sound Toggle & Thumbnail Previews ---');
  await page.goto('http://127.0.0.1:8787', { waitUntil: 'networkidle0' });

  // Create temporary image and file for staging
  const testImgPath = path.join(__dirname, 'test_sample_image.png');
  // Simple 1x1 png or small png buffer
  const samplePng = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mNk+M9Qz0AEYBxVSF+FAAhKDveksOjuAAAAAElFTkSuQmCC',
    'base64'
  );
  fs.writeFileSync(testImgPath, samplePng);

  const testCodePath = path.join(__dirname, 'test_sample_script.js');
  fs.writeFileSync(testCodePath, 'console.log("Ultra-boost file preview test");');

  // Upload files via file-input
  const fileInput = await page.$('#file-input');
  await fileInput.uploadFile(testImgPath, testCodePath);

  // Type note into textarea
  await page.type('#input-text', 'Check out this screenshot and code snippet! https://github.com/ATMRaven/atmr-drop');

  await new Promise(r => setTimeout(r, 600));

  const screenshot1 = path.join(ARTIFACT_DIR, '01_send_screen_with_thumbnails.png');
  await page.screenshot({ path: screenshot1, fullPage: false });
  console.log('  📸 Screenshot saved:', screenshot1);

  // Toggle sound mute to verify UI
  const soundBtn = await page.$('#btn-toggle-sound');
  if (soundBtn) {
    await soundBtn.click();
    await new Promise(r => setTimeout(r, 200));
    await soundBtn.click(); // toggle back on
  }

  // 2. Create Drop -> Share View
  console.log('--- 2. Capturing Share View with Native Share Button & Room PIN ---');
  await page.click('#btn-send-drop');

  await page.waitForSelector('#view-share.active', { timeout: 10000 });
  await new Promise(r => setTimeout(r, 800));

  const screenshot2 = path.join(ARTIFACT_DIR, '02_share_screen_with_native_share.png');
  await page.screenshot({ path: screenshot2, fullPage: false });
  console.log('  📸 Screenshot saved:', screenshot2);

  // Grab the created PIN
  const pin = await page.$eval('#share-pin-code', el => el.textContent.trim());
  console.log('  Created Drop PIN:', pin);

  // 3. Receive View with Smart PIN Helper
  console.log('--- 3. Capturing Receive View with 4-Box PIN Input ---');
  await page.click('#tab-receive');
  await page.waitForSelector('#view-receive.active');
  await new Promise(r => setTimeout(r, 500));

  const screenshot3 = path.join(ARTIFACT_DIR, '03_receive_screen_pin_boxes.png');
  await page.screenshot({ path: screenshot3, fullPage: false });
  console.log('  📸 Screenshot saved:', screenshot3);

  // 4. Retrieve Drop -> Vault View
  console.log('--- 4. Capturing Decrypted Vault View ---');
  // Type PIN into boxes
  for (let i = 0; i < 4; i++) {
    await page.type(`#pin-digit-${i + 1}`, pin[i]);
    await new Promise(r => setTimeout(r, 50));
  }

  await page.waitForSelector('#view-vault.active', { timeout: 10000 });
  await new Promise(r => setTimeout(r, 800));

  const screenshot4 = path.join(ARTIFACT_DIR, '04_vault_decrypted_view.png');
  await page.screenshot({ path: screenshot4, fullPage: false });
  console.log('  📸 Screenshot saved:', screenshot4);

  // Clean up test files
  try {
    fs.unlinkSync(testImgPath);
    fs.unlinkSync(testCodePath);
  } catch (e) {}

  await browser.close();
  console.log('✨ VISUAL AUDIT COMPLETED SUCCESSFULLY! All screenshots captured.');
}

runVisualAudit().catch(err => {
  console.error('Visual audit failed:', err);
  process.exit(1);
});
