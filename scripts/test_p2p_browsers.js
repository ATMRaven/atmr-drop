const puppeteer = require('puppeteer-core');
const CHROMIUM_PATH = 'C:\\Users\\acer nitro\\.gemini\\tools\\chromium\\chrome.exe';
const LIVE_URL = 'https://drop.atmr.workers.dev';

async function testRealBrowserP2P() {
  console.log('🧪 Testing Real Browser-to-Browser WebRTC P2P against Production...');

  // Launch 2 independent browser instances (simulating 2 separate physical devices)
  const browserSender = await puppeteer.launch({
    executablePath: CHROMIUM_PATH,
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream']
  });

  const browserReceiver = await puppeteer.launch({
    executablePath: CHROMIUM_PATH,
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream']
  });

  try {
    const pageSender = await browserSender.newPage();
    const pageReceiver = await browserReceiver.newPage();

    pageSender.on('console', msg => console.log('  [SENDER LOG]:', msg.text()));
    pageReceiver.on('console', msg => console.log('  [RECEIVER LOG]:', msg.text()));

    // 1. Device A (Sender) opens app
    console.log('1. Device A opens app...');
    await pageSender.goto(LIVE_URL, { waitUntil: 'networkidle0' });

    // Device A enters note & stages file
    await pageSender.type('#input-text', 'Real browser-to-browser P2P test payload');
    await pageSender.evaluate(() => {
      const dt = new DataTransfer();
      const f = new File(['Hello from real browser sender over live Cloudflare production!'], 'p2p_sample.txt', { type: 'text/plain' });
      dt.items.add(f);
      document.getElementById('dropzone').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
    });

    // Device A creates drop
    console.log('2. Device A submits drop...');
    await pageSender.click('#btn-send-drop');
    await pageSender.waitForSelector('#view-share.active', { timeout: 15000 });

    const pin = await pageSender.$eval('#share-pin-code', el => el.textContent.trim());
    console.log(`  ✅ Drop created on live production with PIN: ${pin}`);

    // 2. Device B (Receiver) opens app
    console.log('3. Device B opens app and retrieves PIN...');
    await pageReceiver.goto(LIVE_URL, { waitUntil: 'networkidle0' });
    await pageReceiver.click('#tab-receive');
    await new Promise(r => setTimeout(r, 300));

    // Paste PIN into Device B
    await pageReceiver.evaluate((pinCode) => {
      const box1 = document.getElementById('pin-digit-1');
      const dt = new DataTransfer();
      dt.setData('text/plain', pinCode);
      box1.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt }));
    }, pin);

    await pageReceiver.waitForSelector('#view-vault.active', { timeout: 15000 });
    console.log('  ✅ Device B fetched drop metadata and entered Vault');

    // 3. Wait for real P2P WebRTC connection to establish between Browser A and Browser B
    console.log('4. Waiting for real browser WebRTC P2P DataChannel connection...');
    
    let p2pConnected = false;
    for (let i = 0; i < 30; i++) {
      await new Promise(r => setTimeout(r, 500));
      const senderConnected = await pageSender.evaluate(() => window.isP2PConnected || (window.activeDataChannel && window.activeDataChannel.readyState === 'open'));
      const receiverConnected = await pageReceiver.evaluate(() => window.isP2PConnected || (window.activeDataChannel && window.activeDataChannel.readyState === 'open'));
      
      if (senderConnected || receiverConnected) {
        p2pConnected = true;
        console.log(`  ⚡ Real Browser P2P Connected at iteration ${i + 1} (${(i + 1) * 500}ms)!`);
        break;
      }
    }

    // Check sender status text and badges
    const senderBadgeVisible = await pageSender.evaluate(() => {
      const b = document.getElementById('share-p2p-badge');
      return b && !b.classList.contains('hidden');
    });

    console.log(`  • Sender P2P Badge Visible: ${senderBadgeVisible}`);
    console.log(`  • P2P Connected State: ${p2pConnected}`);

    // Clean up
    await pageSender.evaluate((pinCode) => {
      return fetch(`/api/drop/${pinCode}`, { method: 'DELETE' });
    }, pin);

    return { success: true, pin, p2pConnected };
  } finally {
    await browserSender.close();
    await browserReceiver.close();
  }
}

testRealBrowserP2P().catch(console.error);
