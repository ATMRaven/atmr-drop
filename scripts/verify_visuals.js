const puppeteer = require('puppeteer');
const path = require('path');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: 'C:\\Users\\acer nitro\\.gemini\\tools\\chromium\\chrome.exe',
    headless: 'new',
    args: ['--no-sandbox', '--disable-setuid-sandbox']
  });

  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900, deviceScaleFactor: 2 });

  // 1. Home / Transfer UI
  await page.goto('http://127.0.0.1:8787/', { waitUntil: 'networkidle0' });
  await page.screenshot({ path: path.join(__dirname, '..', 'screenshot_home_upgraded.png') });
  console.log('Saved screenshot_home_upgraded.png');

  // 2. Metrics & Quota Dashboard
  await page.goto('http://127.0.0.1:8787/metrics', { waitUntil: 'networkidle0' });
  await page.screenshot({ path: path.join(__dirname, '..', 'screenshot_metrics_upgraded.png'), fullPage: true });
  console.log('Saved screenshot_metrics_upgraded.png');

  await browser.close();
  console.log('Visual inspection capture complete.');
})();
