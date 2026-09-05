const puppeteer = require('puppeteer-core');
const path = require('path');
const fs = require('fs');

const chromePath = 'C:\\Users\\acer nitro\\.gemini\\tools\\chromium\\chrome.exe';
const artifactsDir = 'C:\\Users\\acer nitro\\.gemini\\antigravity-ide\\brain\\7a508fb4-63e4-4142-99df-8ca65df915ee';

async function main() {
  console.log('📱 Testing Status Bar, Safe-Area Clearance, and Mobile Touch Experience...');
  
  const browser = await puppeteer.launch({
    executablePath: chromePath,
    headless: 'new',
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--disable-gpu',
      '--window-size=360,800'
    ]
  });

  const page = await browser.newPage();

  // Emulate Android Device (360x800)
  await page.setViewport({
    width: 360,
    height: 800,
    deviceScaleFactor: 2.625,
    isMobile: true,
    hasTouch: true
  });

  console.log('🌐 Navigating to http://127.0.0.1:8787...');
  await page.goto('http://127.0.0.1:8787', { waitUntil: 'networkidle0', timeout: 15000 });

  // 1. Check Header Clearance and Safe Area styling
  const headerMetrics = await page.evaluate(() => {
    const header = document.querySelector('.app-header');
    const container = document.querySelector('.app-container');
    const headerRect = header ? header.getBoundingClientRect() : null;
    const containerStyle = container ? window.getComputedStyle(container) : null;
    const footerVer = document.getElementById('footer-version-val');

    return {
      containerPaddingTop: containerStyle ? containerStyle.paddingTop : null,
      headerTop: headerRect ? Math.round(headerRect.top) : null,
      headerHeight: headerRect ? Math.round(headerRect.height) : null,
      footerVersion: footerVer ? footerVer.textContent.trim() : null,
      windowWidth: window.innerWidth,
      docScrollWidth: document.documentElement.scrollWidth,
      hasHorizontalOverflow: document.documentElement.scrollWidth > window.innerWidth
    };
  });

  console.log('\n📊 Header & Inset Inspection:');
  console.log('Container Padding Top:', headerMetrics.containerPaddingTop);
  console.log('Header Top Position:', headerMetrics.headerTop, 'px');
  console.log('Header Height:', headerMetrics.headerHeight, 'px');
  console.log('App Footer Version Display:', headerMetrics.footerVersion);
  console.log('Horizontal Overflow:', headerMetrics.hasHorizontalOverflow ? '❌ YES' : '✅ NO');

  // Capture Home/Send Screen Screenshot
  const homeScreenshot = path.join(artifactsDir, '10_mobile_home_statusbar_clearance.png');
  await page.screenshot({ path: homeScreenshot, fullPage: false });
  console.log('📸 Captured Home Screen Screenshot:', homeScreenshot);

  // 2. Test Drop Creation and Share View
  console.log('\n🚀 Creating test drop...');
  await page.type('#input-text', 'Status bar restoration & mobile inspection test');
  await page.click('#btn-send-drop');
  await page.waitForSelector('#view-share.active', { timeout: 10000 });
  await new Promise(r => setTimeout(r, 600));

  // 3. Inspect Share View and Vertical Scrolling
  const shareMetrics = await page.evaluate(() => {
    const winWidth = window.innerWidth;
    const docScrollWidth = document.documentElement.scrollWidth;
    const visualScale = window.visualViewport ? window.visualViewport.scale : 1;
    const maxScroll = document.documentElement.scrollHeight - window.innerHeight;

    return {
      winWidth,
      docScrollWidth,
      hasHorizontalOverflow: docScrollWidth > winWidth,
      visualScale,
      maxScroll
    };
  });

  console.log('\n📊 Share View Metrics:');
  console.log('Visual Scale (Auto-zoom test):', shareMetrics.visualScale);
  console.log('Horizontal Overflow:', shareMetrics.hasHorizontalOverflow ? '❌ YES' : '✅ NO');
  console.log('Max Scrollable Distance Y:', shareMetrics.maxScroll, 'px');

  // Test touch drag / scroll
  console.log('\n👆 Simulating touch scroll down on share screen...');
  await page.touchscreen.tap(180, 500);
  await page.evaluate(() => {
    window.scrollTo({ top: 350, behavior: 'smooth' });
  });
  await new Promise(r => setTimeout(r, 500));

  const scrolledY = await page.evaluate(() => window.scrollY);
  console.log('Scrolled Y Position:', scrolledY, 'px');

  const shareScreenshot = path.join(artifactsDir, '11_mobile_share_scrolled_statusbar.png');
  await page.screenshot({ path: shareScreenshot, fullPage: false });
  console.log('📸 Captured Scrolled Share Screen Screenshot:', shareScreenshot);

  // Scroll back to top
  await page.evaluate(() => {
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });
  await new Promise(r => setTimeout(r, 400));

  await browser.close();

  console.log('\n🎉 Standalone Chromium Mobile Verification Complete!');
}

main().catch(err => {
  console.error('❌ Verification Error:', err);
  process.exit(1);
});
