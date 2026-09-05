const puppeteer = require('puppeteer-core');
const path = require('path');

const CHROMIUM_PATH = 'C:\\Users\\acer nitro\\.gemini\\tools\\chromium\\chrome.exe';
const ARTIFACT_DIR = 'C:\\Users\\acer nitro\\.gemini\\antigravity-ide\\brain\\7a508fb4-63e4-4142-99df-8ca65df915ee';

async function runMetricsVisualAudit() {
  console.log('🚀 Launching Metrics Visual Audit with standalone Chromium...');
  const browser = await puppeteer.launch({
    executablePath: CHROMIUM_PATH,
    headless: 'new',
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-web-security']
  });

  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 950 });

  console.log('--- 1. Navigating to /metrics ---');
  await page.goto('http://127.0.0.1:8787/metrics', { waitUntil: 'networkidle0' });
  await new Promise(r => setTimeout(r, 600));

  // Screenshot 1: Hero & KPI Grid
  const ss1 = path.join(ARTIFACT_DIR, '05_metrics_hero_and_kpis.png');
  await page.screenshot({ path: ss1 });
  console.log('  📸 Screenshot 1 saved:', ss1);

  // Scroll down to Simulator
  console.log('--- 2. Interacting with Quota Simulator ---');
  const simElement = await page.$('#simulator');
  if (simElement) {
    await simElement.scrollIntoView();
  }
  await new Promise(r => setTimeout(r, 400));

  // Change sliders to simulate high traffic (e.g. 250 drops, 6 files) to see the danger banner trigger
  await page.evaluate(() => {
    const inputDrops = document.getElementById('input-drops');
    const inputFiles = document.getElementById('input-files');
    inputDrops.value = 250;
    inputFiles.value = 6;
    inputDrops.dispatchEvent(new Event('input'));
    inputFiles.dispatchEvent(new Event('input'));
  });
  await new Promise(r => setTimeout(r, 500));

  const ss2 = path.join(ARTIFACT_DIR, '06_metrics_simulator_danger_warning.png');
  await page.screenshot({ path: ss2 });
  console.log('  📸 Screenshot 2 saved (Danger warning triggered):', ss2);

  // Scroll down to detailed comparison cards
  console.log('--- 3. Capturing Detailed Comparison Cards ---');
  await page.evaluate(() => {
    window.scrollBy(0, 750);
  });
  await new Promise(r => setTimeout(r, 500));

  const ss3 = path.join(ARTIFACT_DIR, '07_metrics_detailed_cards_and_faq.png');
  await page.screenshot({ path: ss3 });
  console.log('  📸 Screenshot 3 saved:', ss3);

  await browser.close();
  console.log('✨ ALL METRICS SCREENSHOTS CAPTURED SUCCESSFULLY!');
}

runMetricsVisualAudit().catch(err => {
  console.error('Metrics visual audit failed:', err);
  process.exit(1);
});
