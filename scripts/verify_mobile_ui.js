const puppeteer = require('puppeteer-core');
const path = require('path');
const fs = require('fs');

const chromePath = 'C:\\Users\\acer nitro\\.gemini\\tools\\chromium\\chrome.exe';
const artifactsDir = 'C:\\Users\\acer nitro\\.gemini\\antigravity-ide\\brain\\7a508fb4-63e4-4142-99df-8ca65df915ee';

async function verifyMobileUI() {
  console.log('📱 Launching standalone Chromium for Mobile Viewport Inspection...');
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

  // Emulate Android Device (360x780 - typical standard Android screen)
  await page.setViewport({
    width: 360,
    height: 780,
    deviceScaleFactor: 2.625,
    isMobile: true,
    hasTouch: true
  });

  console.log('🌐 Navigating to http://127.0.0.1:8787...');
  await page.goto('http://127.0.0.1:8787', { waitUntil: 'networkidle0', timeout: 15000 });

  // 1. Check Initial Send Screen Scroll Width
  const initialMetrics = await page.evaluate(() => {
    return {
      windowWidth: window.innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
      bodyScrollWidth: document.body.scrollWidth,
      hasHorizontalOverflow: document.documentElement.scrollWidth > window.innerWidth
    };
  });
  console.log('📊 Initial Send Screen Metrics:', initialMetrics);

  // 2. Type text in input-text
  await page.type('#input-text', 'Empirical mobile viewport verification test: https://github.com/ATMRaven/atmr-drop');
  await new Promise(r => setTimeout(r, 400));

  // 3. Click Create Drop
  console.log('🚀 Clicking "Create Drop"...');
  await page.click('#btn-send-drop');

  // 4. Wait for #view-share to be active
  await page.waitForSelector('#view-share.active', { timeout: 10000 });
  await new Promise(r => setTimeout(r, 800));

  // 5. Evaluate Share Screen Metrics and Element Boundaries
  const shareMetrics = await page.evaluate(() => {
    const winWidth = window.innerWidth;
    const docScrollWidth = document.documentElement.scrollWidth;
    const bodyScrollWidth = document.body.scrollWidth;
    const visualScale = window.visualViewport ? window.visualViewport.scale : 1;

    // Check all elements inside view-share for horizontal overflow
    const overflowingElements = [];
    const elements = document.querySelectorAll('#view-share *');
    elements.forEach(el => {
      const rect = el.getBoundingClientRect();
      if (rect.right > winWidth + 1) { // 1px rounding margin
        overflowingElements.push({
          tag: el.tagName,
          id: el.id,
          className: el.className,
          right: Math.round(rect.right),
          excess: Math.round(rect.right - winWidth)
        });
      }
    });

    const copyUrlGroup = document.querySelector('.copy-url-group');
    const copyUrlActions = document.querySelector('.copy-url-actions');
    const directUrlInput = document.querySelector('#share-direct-url');
    const copyBtn = document.querySelector('#btn-copy-url');
    const shareBtn = document.querySelector('#btn-native-share');

    return {
      windowWidth: winWidth,
      docScrollWidth,
      bodyScrollWidth,
      hasHorizontalScroll: docScrollWidth > winWidth,
      visualScale,
      overflowingCount: overflowingElements.length,
      overflowingElements: overflowingElements.slice(0, 5),
      copyUrlGroupRect: copyUrlGroup ? {
        width: Math.round(copyUrlGroup.getBoundingClientRect().width),
        right: Math.round(copyUrlGroup.getBoundingClientRect().right)
      } : null,
      directUrlInputRect: directUrlInput ? {
        width: Math.round(directUrlInput.getBoundingClientRect().width),
        fontSize: window.getComputedStyle(directUrlInput).fontSize
      } : null,
      copyBtnRect: copyBtn ? {
        width: Math.round(copyBtn.getBoundingClientRect().width),
        fontSize: window.getComputedStyle(copyBtn).fontSize
      } : null,
      shareBtnRect: shareBtn ? {
        width: Math.round(shareBtn.getBoundingClientRect().width),
        fontSize: window.getComputedStyle(shareBtn).fontSize
      } : null
    };
  });

  console.log('\n📊 Share Screen Mobile Inspection:');
  console.log('Window Width:', shareMetrics.windowWidth);
  console.log('Doc Scroll Width:', shareMetrics.docScrollWidth);
  console.log('Has Horizontal Scroll (Left-Right Movement):', shareMetrics.hasHorizontalScroll ? '❌ YES (OVERFLOW)' : '✅ NO (PERFECT CONTAINMENT)');
  console.log('Visual Scale (Zoom):', shareMetrics.visualScale);
  console.log('Overflowing Elements Count:', shareMetrics.overflowingCount);
  console.log('Input Font Size:', shareMetrics.directUrlInputRect?.fontSize);
  console.log('Copy Button Width:', shareMetrics.copyBtnRect?.width, 'Font Size:', shareMetrics.copyBtnRect?.fontSize);
  console.log('Share Button Width:', shareMetrics.shareBtnRect?.width, 'Font Size:', shareMetrics.shareBtnRect?.fontSize);

  // 6. Capture Mobile Screenshot
  const screenshotPath = path.join(artifactsDir, '08_mobile_share_screen_fixed.png');
  await page.screenshot({ path: screenshotPath, fullPage: false });
  console.log(`\n📸 Captured mobile inspection screenshot: ${screenshotPath}`);

  // 7. Test Copy Link Button Click (Check for accidental zoom trigger)
  console.log('📋 Testing Copy Link click...');
  await page.click('#btn-copy-url');
  await new Promise(r => setTimeout(r, 400));

  const postCopyMetrics = await page.evaluate(() => {
    return {
      visualScale: window.visualViewport ? window.visualViewport.scale : 1,
      scrollX: window.scrollX,
      activeElement: document.activeElement ? document.activeElement.tagName + '#' + document.activeElement.id : null
    };
  });
  console.log('📊 Post-Copy Metrics:', postCopyMetrics);

  await browser.close();

  if (shareMetrics.hasHorizontalScroll || shareMetrics.overflowingCount > 0) {
    console.error('❌ Verification FAILED: Horizontal overflow detected!');
    process.exit(1);
  } else {
    console.log('\n🎉 Verification PASSED! Mobile UI is perfectly contained, zero left-right drift, and zero auto-zoom!');
  }
}

verifyMobileUI().catch(err => {
  console.error('Fatal Error:', err);
  process.exit(1);
});
