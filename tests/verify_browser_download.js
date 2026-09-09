const http = require('http');
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');
const assert = require('assert');

const CHROMIUM_PATH = 'C:\\Users\\acer nitro\\.gemini\\tools\\chromium\\chrome.exe';
const PORT = 3033;
const PUBLIC_DIR = path.join(__dirname, '../public');

// MIME types for static server
const MIME_TYPES = {
  '.html': 'text/html',
  '.js': 'application/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.mp3': 'audio/mpeg'
};

const server = http.createServer((req, res) => {
  let reqUrl = req.url.split('?')[0];
  if (reqUrl === '/') reqUrl = '/index.html';

  // Mock API endpoints for local testing
  if (reqUrl.startsWith('/api/drop/MOCK')) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      success: true,
      drop: {
        code: 'MOCK',
        text: 'Hello from Android Test',
        ttlSeconds: 900,
        createdAt: Date.now(),
        files: [
          {
            id: 'file_1',
            name: 'sample-report.pdf',
            size: 1024,
            type: 'application/pdf',
            dataBase64: Buffer.from('PDF Mock Data Content').toString('base64')
          },
          {
            id: 'img_1',
            name: 'snapshot.png',
            size: 2048,
            type: 'image/png',
            inlineDataBase64: Buffer.from('PNG Mock Image Data').toString('base64')
          }
        ]
      }
    }));
    return;
  }

  const filePath = path.join(PUBLIC_DIR, reqUrl);
  if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
    fs.createReadStream(filePath).pipe(res);
  } else {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not Found');
  }
});

server.listen(PORT, async () => {
  console.log(`Local test server running on http://127.0.0.1:${PORT}`);

  let browser;
  try {
    browser = await puppeteer.launch({
      executablePath: CHROMIUM_PATH,
      headless: 'new',
      args: ['--no-sandbox', '--disable-setuid-sandbox']
    });

    const page = await browser.newPage();
    await page.setViewport({ width: 393, height: 851, isMobile: true, hasTouch: true }); // Pixel 7 viewport

    // Intercept and inject Capacitor mock BEFORE scripts load
    await page.evaluateOnNewDocument(() => {
      window._downloadInvocations = [];
      window._permissionRequests = [];

      window.Capacitor = {
        isNativePlatform: () => true,
        getPlatform: () => 'android',
        Plugins: {
          FileDownloader: {
            checkPermissions: async () => ({ storage: 'prompt', notifications: 'prompt' }),
            requestFilePermissions: async () => {
              window._permissionRequests.push('requestFilePermissions');
              return { granted: true };
            },
            requestPermissions: async (opts) => {
              window._permissionRequests.push(opts);
              return { storage: 'granted', notifications: 'granted' };
            },
            saveFile: async (opts) => {
              window._downloadInvocations.push(opts);
              return { success: true, path: 'Download/' + opts.filename };
            },
            downloadUrl: async (opts) => {
              window._downloadInvocations.push(opts);
              return { success: true, downloadId: 101, path: 'Download/' + opts.filename };
            }
          }
        }
      };
    });

    page.on('console', msg => console.log('BROWSER CONSOLE:', msg.text()));
    page.on('pageerror', err => console.log('BROWSER ERROR:', err.message));

    await page.setRequestInterception(true);
    page.on('request', req => {
      console.log('REQ:', req.url());
      if (req.method() === 'OPTIONS') {
        req.respond({
          status: 204,
          headers: {
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
            'Access-Control-Allow-Headers': '*'
          }
        });
        return;
      }
      if (req.url().includes('/api/drop/MOCK')) {
        req.respond({
          status: 200,
          contentType: 'application/json',
          headers: {
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
            'Access-Control-Allow-Headers': '*'
          },
          body: JSON.stringify({
            success: true,
            drop: {
              code: 'MOCK',
              text: 'Hello from Android Test',
              ttlSeconds: 900,
              createdAt: Date.now(),
              files: [
                {
                  id: 'file_1',
                  name: 'sample-report.pdf',
                  size: 1024,
                  type: 'application/pdf',
                  dataBase64: Buffer.from('PDF Mock Data Content').toString('base64')
                },
                {
                  id: 'img_1',
                  name: 'snapshot.png',
                  size: 2048,
                  type: 'image/png',
                  inlineDataBase64: Buffer.from('PNG Mock Image Data').toString('base64')
                }
              ]
            }
          })
        });
      } else {
        req.continue();
      }
    });

    console.log('Navigating to app with Android mobile viewport...');
    await page.goto(`http://127.0.0.1:${PORT}`, { waitUntil: 'networkidle0' });

    // Open Receive tab and fetch MOCK drop
    console.log('Switching to Receive tab and typing PIN MOCK...');
    await page.click('#tab-receive');
    await new Promise(r => setTimeout(r, 200));

    await page.type('#pin-digit-1', 'M');
    await page.type('#pin-digit-2', 'O');
    await page.type('#pin-digit-3', 'C');
    await page.type('#pin-digit-4', 'K');

    // Wait for vault view to appear
    await page.waitForSelector('#view-vault.active', { timeout: 5000 });
    console.log('Vault view rendered successfully with received files.');

    // Click Download button on the received PDF file
    console.log('Triggering file download on mobile...');
    await page.waitForSelector('.btn-download-file', { timeout: 3000 });
    await page.click('.btn-download-file');

    // Wait for download handling
    await new Promise(r => setTimeout(r, 600));

    // Verify invocations in page
    const invocations = await page.evaluate(() => window._downloadInvocations);
    const permissions = await page.evaluate(() => window._permissionRequests);

    console.log('Permission requests intercepted:', permissions);
    console.log('FileDownloader invocations intercepted:', invocations);

    assert.ok(permissions.length > 0, 'Must request permissions before downloading');
    assert.strictEqual(invocations.length, 1, 'Must invoke FileDownloader.saveFile');
    assert.strictEqual(invocations[0].filename, 'sample-report.pdf', 'Filename must match');
    assert.strictEqual(invocations[0].mimeType, 'application/pdf', 'MIME type must match');
    assert.ok(invocations[0].data && invocations[0].data.length > 0, 'Base64 data must be present');

    console.log('✅ Mobile file download and permission prompt verified successfully!');

    // Test 2: Click image save action
    console.log('Testing image save action on mobile...');
    await page.waitForSelector('.btn-save-action', { timeout: 3000 });
    await page.click('.btn-save-action');
    await new Promise(r => setTimeout(r, 600));

    const invocations2 = await page.evaluate(() => window._downloadInvocations);
    assert.strictEqual(invocations2.length, 2, 'Must invoke FileDownloader.saveFile for image');
    assert.strictEqual(invocations2[1].filename, 'snapshot.png', 'Image filename must match');
    assert.strictEqual(invocations2[1].mimeType, 'image/png', 'Image MIME type must match');
    console.log('✅ Image save verified successfully!');

    // Test 3: Click Download All (.zip) button
    console.log('Testing Download All (.zip) on mobile...');
    await page.waitForSelector('#btn-download-all-zip', { timeout: 3000 });
    await page.click('#btn-download-all-zip');
    await new Promise(r => setTimeout(r, 800));

    const invocations3 = await page.evaluate(() => window._downloadInvocations);
    assert.strictEqual(invocations3.length, 3, 'Must invoke FileDownloader.saveFile for ZIP');
    assert.strictEqual(invocations3[2].filename, 'drop-MOCK-files.zip', 'ZIP filename must match');
    assert.ok(invocations3[2].data && invocations3[2].data.length > 0, 'ZIP base64 data must be present');
    console.log('✅ ZIP archive download verified successfully!');

    // Take screenshot for visual inspection
    const screenshotPath = path.join(__dirname, '../screenshot_mobile_download.png');
    await page.screenshot({ path: screenshotPath });
    console.log(`Saved verification screenshot to ${screenshotPath}`);

  } catch (err) {
    console.error('Test failed:', err);
    process.exit(1);
  } finally {
    if (browser) await browser.close();
    server.close();
  }
});
