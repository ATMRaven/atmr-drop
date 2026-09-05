const puppeteer = require('puppeteer-core');
const path = require('path');
const fs = require('fs');

const CHROMIUM_PATH = 'C:\\Users\\acer nitro\\.gemini\\tools\\chromium\\chrome.exe';
const ARTIFACTS_DIR = 'C:\\Users\\acer nitro\\.gemini\\antigravity-ide\\brain\\ce21e389-2248-4197-8239-b5e2ecc1fc73';

async function captureAllStates() {
  console.log('📸 Capturing all UI/UX states in Desktop and Mobile viewports...');

  const browser = await puppeteer.launch({
    executablePath: CHROMIUM_PATH,
    headless: true,
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream'
    ]
  });

  try {
    // 1. DESKTOP EMPTY SEND STATE
    const desktopPage = await browser.newPage();
    desktopPage.on('console', msg => console.log('PAGE LOG:', msg.text()));
    desktopPage.on('pageerror', err => console.error('PAGE ERROR:', err));

    await fetch('http://127.0.0.1:8787/api/drop/VIBE', { method: 'DELETE' }).catch(() => {});
    await desktopPage.setViewport({ width: 1280, height: 850 });
    await desktopPage.goto('http://127.0.0.1:8787', { waitUntil: 'networkidle0' });
    await desktopPage.screenshot({ path: path.join(ARTIFACTS_DIR, 'ui_state_1_desktop_empty.png') });
    console.log('  📸 Saved: ui_state_1_desktop_empty.png');

    // 2. DESKTOP ADVANCED DRAWER + STAGED FILES
    await desktopPage.click('#btn-toggle-advanced');
    await new Promise(r => setTimeout(r, 300));
    await desktopPage.type('#input-custom-pin', 'VIBE');
    await desktopPage.click('#check-e2ee');
    await desktopPage.type('#input-text', 'Check out the new design system at https://atmr.dev\n```javascript\nconsole.log("Art Deco Glassmorphic UI");\n```');
    
    // Stage realistic file
    await desktopPage.evaluate(() => {
      const dt = new DataTransfer();
      const f1 = new File(['const express = require("express");\nconst app = express();\napp.listen(8080);'], 'server.js', { type: 'application/javascript' });
      const f2 = new File(['Invoice #1042 - Paid in full.\nDate: 2026-08-24\nAmount: $4,500.00'], 'invoice.txt', { type: 'text/plain' });
      dt.items.add(f1);
      dt.items.add(f2);
      document.getElementById('dropzone').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
    });
    await new Promise(r => setTimeout(r, 400));
    await desktopPage.screenshot({ path: path.join(ARTIFACTS_DIR, 'ui_state_2_desktop_staged.png') });
    console.log('  📸 Saved: ui_state_2_desktop_staged.png');

    // 3. DESKTOP SHARE VIEW WITH QR CODE & ROOM PIN
    await desktopPage.click('#btn-send-drop');
    await desktopPage.waitForSelector('#view-share.active', { timeout: 10000 });
    await new Promise(r => setTimeout(r, 500));
    await desktopPage.screenshot({ path: path.join(ARTIFACTS_DIR, 'ui_state_3_desktop_share_qr.png') });
    console.log('  📸 Saved: ui_state_3_desktop_share_qr.png');

    // 4. DESKTOP VAULT VIEW (DECRYPTED PAYLOAD & FILE ROWS)
    await desktopPage.evaluate(() => {
      document.getElementById('btn-view-vault-sender').click();
    });
    await desktopPage.waitForSelector('#view-vault.active', { timeout: 10000 });
    await new Promise(r => setTimeout(r, 500));
    await desktopPage.screenshot({ path: path.join(ARTIFACTS_DIR, 'ui_state_4_desktop_vault.png') });
    console.log('  📸 Saved: ui_state_4_desktop_vault.png');

    // 5. DESKTOP FILE INSPECTOR LIGHTBOX
    const fileBtn = await desktopPage.$('.btn-inspect-file, .file-row-left');
    if (fileBtn) {
      await fileBtn.click();
      await desktopPage.waitForSelector('#inspector-modal.show', { timeout: 3000 });
      await new Promise(r => setTimeout(r, 400));
      await desktopPage.screenshot({ path: path.join(ARTIFACTS_DIR, 'ui_state_5_desktop_inspector.png') });
      console.log('  📸 Saved: ui_state_5_desktop_inspector.png');
      await desktopPage.evaluate(() => {
        document.getElementById('btn-close-inspector').click();
      });
      await desktopPage.waitForSelector('#inspector-modal.show', { hidden: true, timeout: 3000 });
      await new Promise(r => setTimeout(r, 300));
    }

    // 6. DESKTOP ABOUT & CHANGELOG MODAL
    await desktopPage.evaluate(() => {
      document.getElementById('btn-open-info').click();
    });
    await desktopPage.waitForSelector('#info-modal.show', { timeout: 3000 });
    await new Promise(r => setTimeout(r, 300));
    await desktopPage.screenshot({ path: path.join(ARTIFACTS_DIR, 'ui_state_6_desktop_info_about.png') });
    console.log('  📸 Saved: ui_state_6_desktop_info_about.png');

    await desktopPage.evaluate(() => {
      document.getElementById('tab-info-changelog').click();
    });
    await new Promise(r => setTimeout(r, 300));
    await desktopPage.screenshot({ path: path.join(ARTIFACTS_DIR, 'ui_state_7_desktop_info_changelog.png') });
    console.log('  📸 Saved: ui_state_7_desktop_info_changelog.png');
    await desktopPage.evaluate(() => {
      document.getElementById('btn-close-info').click();
    });
    await desktopPage.waitForSelector('#info-modal.show', { hidden: true, timeout: 3000 });
    await new Promise(r => setTimeout(r, 300));

    // 7. DESKTOP VAULT HISTORY MODAL
    await desktopPage.evaluate(() => {
      document.getElementById('btn-open-history').click();
    });
    await desktopPage.waitForSelector('#history-modal.show', { timeout: 3000 });
    await new Promise(r => setTimeout(r, 300));
    await desktopPage.screenshot({ path: path.join(ARTIFACTS_DIR, 'ui_state_8_desktop_vault_history.png') });
    console.log('  📸 Saved: ui_state_8_desktop_vault_history.png');
    await desktopPage.evaluate(() => {
      document.getElementById('btn-close-history').click();
    });
    await desktopPage.waitForSelector('#history-modal.show', { hidden: true, timeout: 3000 });
    await new Promise(r => setTimeout(r, 300));

    // 8. MOBILE VIEWPORT (390x844) - SEND & RECEIVE & QR SCANNER
    const mobilePage = await browser.newPage();
    await mobilePage.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
    await mobilePage.goto('http://127.0.0.1:8787', { waitUntil: 'networkidle0' });
    await new Promise(r => setTimeout(r, 400));
    await mobilePage.screenshot({ path: path.join(ARTIFACTS_DIR, 'ui_state_9_mobile_send.png') });
    console.log('  📸 Saved: ui_state_9_mobile_send.png');

    // Mobile Receive View
    await mobilePage.click('#tab-receive');
    await new Promise(r => setTimeout(r, 300));
    await mobilePage.screenshot({ path: path.join(ARTIFACTS_DIR, 'ui_state_10_mobile_receive.png') });
    console.log('  📸 Saved: ui_state_10_mobile_receive.png');

    // Mobile QR Scanner Modal
    await mobilePage.click('#btn-scan-qr');
    await mobilePage.waitForSelector('#qr-scanner-modal.show', { timeout: 3000 });
    await new Promise(r => setTimeout(r, 500));
    await mobilePage.screenshot({ path: path.join(ARTIFACTS_DIR, 'ui_state_11_mobile_qr_scanner.png') });
    console.log('  📸 Saved: ui_state_11_mobile_qr_scanner.png');

    console.log('\n✨ All 11 visual audit screenshots successfully captured to artifact directory!');
  } finally {
    await browser.close();
  }
}

captureAllStates().catch(err => {
  console.error('Audit failed:', err);
  process.exit(1);
});
