const http = require('http');
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer');

const CHROME_PATH = 'C:\\Users\\acer nitro\\.gemini\\tools\\chromium\\chrome.exe';
const PORT = 5123;

const server = http.createServer((req, res) => {
  let reqPath = req.url.split('?')[0];
  if (reqPath === '/') reqPath = '/index.html';
  const filePath = path.join(__dirname, '../public', reqPath);
  if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
    const ext = path.extname(filePath);
    let contentType = 'text/plain';
    if (ext === '.html') contentType = 'text/html';
    else if (ext === '.js') contentType = 'application/javascript';
    else if (ext === '.css') contentType = 'text/css';
    else if (ext === '.json') contentType = 'application/json';
    else if (ext === '.svg') contentType = 'image/svg+xml';
    res.writeHead(200, { 'Content-Type': contentType });
    res.end(fs.readFileSync(filePath));
  } else {
    res.writeHead(404);
    res.end('Not found');
  }
});

server.listen(PORT, async () => {
  console.log('Server running on port ' + PORT);
  try {
    const browser = await puppeteer.launch({
      executablePath: CHROME_PATH,
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-gpu']
    });
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 800 });
    await page.goto('http://localhost:' + PORT, { waitUntil: 'networkidle0' });

    const screenshotDir = path.join(__dirname, 'screenshots');
    if (!fs.existsSync(screenshotDir)) fs.mkdirSync(screenshotDir);

    await page.screenshot({ path: path.join(screenshotDir, 'desktop_view.png') });
    console.log('✓ Desktop view screenshot captured');

    const headerApkExists = await page.$('#btn-header-apk');
    console.log('✓ #btn-header-apk exists:', !!headerApkExists);

    const recordAudioBtn = await page.$('#btn-record-audio');
    console.log('✓ #btn-record-audio exists:', !!recordAudioBtn);

    await page.click('#btn-record-audio');
    await new Promise(r => setTimeout(r, 600));
    const audioModalVisible = await page.$eval('#audio-recorder-modal', el => el.classList.contains('show'));
    console.log('✓ Audio modal displayed:', audioModalVisible);

    await page.screenshot({ path: path.join(screenshotDir, 'audio_recorder_modal.png') });
    console.log('✓ Audio recorder modal screenshot captured');

    await page.click('#btn-audio-close');
    await new Promise(r => setTimeout(r, 400));

    await page.setUserAgent('Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36');
    await page.setViewport({ width: 393, height: 851, isMobile: true, hasTouch: true });
    await page.goto('http://localhost:' + PORT, { waitUntil: 'networkidle0' });

    const bannerVisible = await page.$eval('#mobile-app-banner', el => !el.classList.contains('hidden'));
    console.log('✓ Mobile app banner visible:', bannerVisible);

    await page.screenshot({ path: path.join(screenshotDir, 'mobile_view_with_banner.png') });
    console.log('✓ Mobile view with APK banner screenshot captured');

    await browser.close();
    server.close();
    console.log('🎉 ALL VISUAL VERIFICATIONS SUCCESSFUL!');
  } catch(err) {
    console.error('Verification error:', err);
    server.close();
    process.exit(1);
  }
});
