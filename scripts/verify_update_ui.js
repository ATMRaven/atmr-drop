const puppeteer = require('puppeteer-core');
const path = require('path');
const fs = require('fs');

async function main() {
  console.log('🚀 Verifying In-App & Web Update UI in standalone Chromium...');
  const browser = await puppeteer.launch({
    executablePath: 'C:\\Users\\acer nitro\\.gemini\\tools\\chromium\\chrome.exe',
    headless: 'new',
    args: ['--no-sandbox', '--disable-setuid-sandbox']
  });

  const page = await browser.newPage();
  await page.setViewport({ width: 360, height: 780, isMobile: true, hasTouch: true });
  await page.goto('https://drop.atmr.workers.dev', { waitUntil: 'networkidle2' });

  // 1. Open About Modal
  await page.click('#btn-open-info');
  await new Promise(r => setTimeout(r, 600));

  // Check direct APK download button
  const downloadBtn = await page.$('a[href="/api/apk/latest"]');
  console.log('✅ Direct APK download link present in About Modal:', Boolean(downloadBtn));

  const screenshotDir = 'C:\\Users\\acer nitro\\.gemini\\antigravity-ide\\brain\\7a508fb4-63e4-4142-99df-8ca65df915ee';
  const aboutShotPath = path.join(screenshotDir, '16_about_modal_with_apk_download.png');
  await page.screenshot({ path: aboutShotPath });
  console.log('📸 Saved About modal screenshot:', aboutShotPath);

  // 2. Test Changelog tab
  await page.click('#tab-info-changelog');
  await new Promise(r => setTimeout(r, 500));
  const changelogShotPath = path.join(screenshotDir, '17_changelog_modal_v201.png');
  await page.screenshot({ path: changelogShotPath });
  console.log('📸 Saved Changelog modal screenshot:', changelogShotPath);

  await browser.close();
  console.log('🎉 Verification complete!');
}

main().catch(err => {
  console.error('Verification failed:', err);
  process.exit(1);
});
