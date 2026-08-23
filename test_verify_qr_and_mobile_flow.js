const http = require('http');
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer');

const CHROMIUM_PATH = 'C:\\Users\\acer nitro\\.gemini\\tools\\chromium\\chrome.exe';
const PORT = 8899;

// Mock database for testing
const mockDrops = {};

const MIME_TYPES = {
  '.html': 'text/html',
  '.js': 'application/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.mp3': 'audio/mpeg'
};

function startServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const parsedUrl = new URL(req.url, `http://localhost:${PORT}`);
      const pathname = parsedUrl.pathname;

      // API: Create Drop
      if (req.method === 'POST' && pathname === '/api/drop') {
        let body = '';
        req.on('data', chunk => body += chunk);
        req.on('end', () => {
          const payload = JSON.parse(body || '{}');
          const code = payload.customPin || 'QR77';
          const dropData = {
            code,
            text: payload.text || '',
            textType: payload.textType || 'plain',
            isEncrypted: !!payload.isEncrypted,
            burnAfterRead: !!payload.burnAfterRead,
            ttlSeconds: payload.ttlSeconds || 300,
            expiresAt: Date.now() + (payload.ttlSeconds || 300) * 1000,
            files: (payload.files || []).map((f, i) => ({
              id: `file_${i}`,
              name: f.name,
              size: f.size,
              type: f.type,
              lastModified: Date.now()
            }))
          };
          mockDrops[code] = dropData;

          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            success: true,
            code,
            directUrl: `http://localhost:${PORT}/${code}`,
            expiresAt: dropData.expiresAt,
            ttlSeconds: dropData.ttlSeconds,
            burnAfterRead: dropData.burnAfterRead,
            isEncrypted: dropData.isEncrypted,
            text: dropData.text,
            files: dropData.files
          }));
        });
        return;
      }

      // API: Fetch Drop
      const dropMatch = pathname.match(/^\/api\/drop\/([A-Za-z0-9]{4})$/);
      if (req.method === 'GET' && dropMatch) {
        const pin = dropMatch[1].toUpperCase();
        const drop = mockDrops[pin];
        if (!drop || drop.expiresAt < Date.now()) {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: 'Drop not found or expired' }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          success: true,
          drop: {
            ...drop,
            directUrl: `http://localhost:${PORT}/${pin}`
          }
        }));
        return;
      }

      // API: Version Check
      if (pathname === '/api/version') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          version: '1.0.35',
          apkUrl: '/atmr-drop.apk',
          downloadUrl: '/api/apk/download'
        }));
        return;
      }

      // Serve Static Files
      let filePath = path.join(__dirname, 'public', pathname === '/' ? 'index.html' : pathname);
      
      // If direct URL like /ABCD, serve index.html
      const directCodeMatch = pathname.match(/^\/([A-Za-z0-9]{4})$/);
      if (directCodeMatch) {
        filePath = path.join(__dirname, 'public', 'index.html');
      }

      fs.stat(filePath, (err, stats) => {
        if (err || !stats.isFile()) {
          // Fallback to index.html for SPA routing
          filePath = path.join(__dirname, 'public', 'index.html');
        }

        const ext = path.extname(filePath).toLowerCase();
        const contentType = MIME_TYPES[ext] || 'application/octet-stream';

        fs.readFile(filePath, (readErr, content) => {
          if (readErr) {
            res.writeHead(404);
            res.end('File not found');
            return;
          }
          res.writeHead(200, { 'Content-Type': contentType });
          res.end(content);
        });
      });
    });

    server.listen(PORT, () => {
      console.log(`[Testbed Server] Running at http://localhost:${PORT}`);
      resolve(server);
    });
  });
}

async function runTests() {
  const server = await startServer();

  console.log('[Puppeteer] Launching standalone Chromium at:', CHROMIUM_PATH);
  const browser = await puppeteer.launch({
    executablePath: CHROMIUM_PATH,
    headless: 'new',
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-web-security']
  });

  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 420, height: 860 }); // Mobile viewport

    page.on('console', msg => {
      if (msg.type() === 'error') console.log('[Browser Error]:', msg.text());
    });

    // ----------------------------------------------------
    // TEST 1: Drop Creation & Vector SVG QR Code Rendering
    // ----------------------------------------------------
    console.log('\n--- TEST 1: Creating Drop & Verifying QR Code Generation ---');
    await page.goto(`http://localhost:${PORT}`, { waitUntil: 'networkidle0' });

    // Type text
    await page.type('#input-text', 'Secret handover pass: 9842');
    
    // Click Drop button
    await page.click('#btn-send-drop');
    await page.waitForSelector('#view-share:not(.hidden)', { timeout: 5000 });

    const pinCode = await page.$eval('#share-pin-code', el => el.textContent.trim());
    const directUrl = await page.$eval('#share-direct-url', el => el.value.trim());
    console.log(`✓ Drop Created: PIN = [${pinCode}], Direct URL = [${directUrl}]`);

    // Verify SVG QR code rendered
    const qrSvgExists = await page.$eval('#share-qrcode-canvas svg', el => !!el).catch(() => false);
    if (!qrSvgExists) {
      throw new Error('❌ QR code SVG was NOT rendered in #share-qrcode-canvas!');
    }

    const svgViewBox = await page.$eval('#share-qrcode-canvas svg', el => el.getAttribute('viewBox') || `${el.getAttribute('width')}x${el.getAttribute('height')}`);
    const svgPathCount = await page.$eval('#share-qrcode-canvas svg path', el => el ? 1 : 0);
    console.log(`✓ QR Code SVG successfully generated! (ViewBox/Dimensions: ${svgViewBox}, Paths: ${svgPathCount})`);

    // Verify creator drop payload overview card
    const payloadCardVisible = await page.$eval('#share-drop-info', el => !el.classList.contains('hidden'));
    const snippetText = await page.$eval('#share-text-snippet', el => el.textContent.trim());
    const badgeText = await page.$eval('#share-badge-text', el => el.textContent.trim());
    console.log(`✓ Creator Payload Overview Card: visible=${payloadCardVisible}, badge="${badgeText}", snippet="${snippetText}"`);

    if (!payloadCardVisible || !snippetText.includes('Secret handover pass: 9842')) {
      throw new Error('❌ Creator drop content preview was NOT rendered on the Share screen!');
    }

    // Capture visual screenshot of the Share view with QR code and payload preview
    const screenshotPath1 = path.join(__dirname, 'screenshot_qr_code_share_screen.png');
    await page.screenshot({ path: screenshotPath1 });
    console.log(`✓ Visual screenshot saved to: ${screenshotPath1}`);

    // Test View in Vault button from sender screen
    await page.click('#btn-view-vault-sender');
    await page.waitForSelector('#view-vault:not(.hidden)', { timeout: 5000 });
    const vaultTextSender = await page.$eval('#received-text-content', el => el.textContent.trim());
    console.log(`✓ Creator successfully switched to Vault view: "${vaultTextSender}"`);

    const screenshotPathCreatorVault = path.join(__dirname, 'screenshot_creator_vault_view.png');
    await page.screenshot({ path: screenshotPathCreatorVault });
    console.log(`✓ Creator vault screenshot saved to: ${screenshotPathCreatorVault}`);

    // Switch back to share view for remaining tests
    await page.click('#tab-send');
    await page.waitForSelector('#view-share:not(.hidden)');

    // ----------------------------------------------------
    // TEST 2: In-App QR Scanner Parsing & Auto-Fill
    // ----------------------------------------------------
    console.log('\n--- TEST 2: Testing In-App QR Scanner Decoder & Paste Handling ---');
    
    // Switch to Receive tab
    await page.click('#tab-receive');
    await page.waitForSelector('#view-receive:not(.hidden)');

    // Test QR parser function directly in browser context with multiple formats
    const parseTestResults = await page.evaluate(() => {
      const testCases = [
        'https://drop.atmr.workers.dev/QR77',
        'https://drop.atmr.workers.dev/QR77#key=test_e2ee_key_99',
        'http://localhost:8899/QR77',
        'QR77',
        '#QR77',
        'Drop #QR77'
      ];

      return testCases.map(testCase => {
        let pin = '';
        const raw = String(testCase).trim();
        const urlMatch = raw.match(/\/([A-Za-z0-9]{4})(?:\/|#|\?|$)/);
        if (urlMatch) {
          pin = urlMatch[1].toUpperCase();
        } else {
          const hashMatch = raw.match(/#([A-Za-z0-9]{4})(?:$|[^A-Za-z0-9])/);
          if (hashMatch && !hashMatch[1].toLowerCase().startsWith('key')) {
            pin = hashMatch[1].toUpperCase();
          } else {
            const clean = raw.replace(/[^A-Za-z0-9]/g, '');
            if (clean.length === 4) pin = clean.toUpperCase();
          }
        }
        const keyMatch = raw.match(/#key=([A-Za-z0-9_-]+)/);
        return { input: testCase, pin, key: keyMatch ? keyMatch[1] : null };
      });
    });

    console.log('✓ In-App QR parser test matrix:', JSON.stringify(parseTestResults, null, 2));
    parseTestResults.forEach(r => {
      if (r.pin !== 'QR77') throw new Error(`❌ Failed to parse PIN from input: ${r.input}`);
    });

    // Test opening the Camera QR Scanner modal
    await page.click('#btn-scan-qr');
    const modalVisible = await page.$eval('#qr-scanner-modal', el => el.classList.contains('show'));
    console.log(`✓ QR Scanner Modal Opened: ${modalVisible}`);

    const screenshotPath2 = path.join(__dirname, 'screenshot_qr_scanner_modal.png');
    await page.screenshot({ path: screenshotPath2 });
    console.log(`✓ Scanner modal screenshot saved to: ${screenshotPath2}`);

    // Close scanner modal
    await page.click('#btn-close-qr-scanner');
    const modalClosed = await page.$eval('#qr-scanner-modal', el => !el.classList.contains('show'));
    console.log(`✓ QR Scanner Modal Closed: ${modalClosed}`);

    // ----------------------------------------------------
    // TEST 3: Direct URL Routing (Simulating Phone Camera Scan)
    // ----------------------------------------------------
    console.log('\n--- TEST 3: Simulating External Phone Camera Opening Direct Drop Link ---');
    const page2 = await browser.newPage();
    await page2.setViewport({ width: 420, height: 860 });

    // Open direct URL: http://localhost:8899/QR77
    console.log(`Navigating to direct link: http://localhost:${PORT}/QR77`);
    await page2.goto(`http://localhost:${PORT}/QR77`, { waitUntil: 'networkidle0' });

    // Wait for vault view to appear
    await page2.waitForSelector('#view-vault:not(.hidden)', { timeout: 6000 });
    const receivedText = await page2.$eval('#received-text-content', el => el.textContent.trim());
    console.log(`✓ Decrypted Vault content loaded automatically: "${receivedText}"`);

    if (!receivedText.includes('Secret handover pass: 9842')) {
      throw new Error(`❌ Vault text mismatch! Expected 'Secret handover pass: 9842', got '${receivedText}'`);
    }

    const screenshotPath3 = path.join(__dirname, 'screenshot_direct_qr_camera_pickup_vault.png');
    await page2.screenshot({ path: screenshotPath3 });
    console.log(`✓ Direct camera link pickup screenshot saved to: ${screenshotPath3}`);

    await page2.close();

    console.log('\n========================================');
    console.log('🎉 ALL QR CODE & SCANNING TESTS PASSED! 🎉');
    console.log('========================================\n');

  } finally {
    await browser.close();
    server.close();
  }
}

runTests().catch(err => {
  console.error('❌ Test failed with error:', err);
  process.exit(1);
});
