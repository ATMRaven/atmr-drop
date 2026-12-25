const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

function loadCredential(name) {
  if (process.env[name]) return process.env[name];
  const envFile = path.join('C:\\Users\\acer nitro\\.gemini\\config\\credentials.env');
  if (fs.existsSync(envFile)) {
    const lines = fs.readFileSync(envFile, 'utf8').split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq > 0 && trimmed.slice(0, eq).trim() === name) {
        return trimmed.slice(eq + 1).trim();
      }
    }
  }
  return '';
}

const rootDir = path.join(__dirname, '..');
const apkPath = path.join(rootDir, 'android', 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk');
const pkg = require(path.join(rootDir, 'package.json'));
const version = pkg.version || '2.1.0';
const uploadKey = loadCredential('ATMR_APK_DEPLOY_KEY');

async function main() {
  if (!uploadKey) {
    console.error('Missing ATMR_APK_DEPLOY_KEY in environment or credentials.env');
    process.exit(1);
  }

  console.log('Step 1: Deploying Worker to Cloudflare edge...');
  const deployRes = spawnSync('npx.cmd', ['wrangler', 'deploy'], {
    cwd: rootDir,
    stdio: 'inherit',
    shell: true
  });

  if (deployRes.status !== 0) {
    console.error('wrangler deploy failed with code:', deployRes.status);
    process.exit(deployRes.status || 1);
  }
  console.log('Worker deployed successfully to https://drop.atmr.workers.dev');

  console.log('\nStep 2: Uploading Android APK binary to D1 + Sanity Storage...');
  if (!fs.existsSync(apkPath)) {
    console.error('APK not found at:', apkPath);
    process.exit(1);
  }

  const apkBuffer = fs.readFileSync(apkPath);
  console.log(`Reading APK: ${(apkBuffer.length / (1024 * 1024)).toFixed(2)} MB (${apkBuffer.length} bytes)`);

  const notes = encodeURIComponent(
    '• Cloudflare D1 + Sanity CDN Backbone: 100x daily DB writes, atomic burn-after-read SQL locks, and 100 GB Sanity CDN streaming\n' +
    '• Swiss Light & Pro Graphite Themes: Light mode default with theme toggle synced to Android status bar\n' +
    '• Chunked E2EE v2 & Android Share Fix: Fixed multi-chunk AES-256-GCM encryption and >10 MB Share Sheet transfers'
  );

  const uploadUrl = `https://drop.atmr.workers.dev/api/apk/upload?version=${encodeURIComponent(version)}&notes=${notes}`;

  const uploadRes = await fetch(uploadUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/vnd.android.package-archive',
      'Content-Length': apkBuffer.length.toString(),
      'X-Deploy-Key': uploadKey
    },
    body: apkBuffer
  });

  const uploadJson = await uploadRes.json();
  console.log('APK Upload Response:', uploadJson);

  if (!uploadRes.ok || !uploadJson.success) {
    console.error('APK upload failed:', uploadJson);
    process.exit(1);
  }
  console.log(`Successfully published APK v${version}!`);

  console.log('\nStep 3: Verifying live production endpoints...');
  const verRes = await fetch('https://drop.atmr.workers.dev/api/version');
  const verJson = await verRes.json();
  console.log('Live /api/version:', verJson);

  const apkHeadRes = await fetch('https://drop.atmr.workers.dev/api/apk/latest', { method: 'HEAD' });
  console.log('Live /api/apk/latest status:', apkHeadRes.status, 'Content-Length:', apkHeadRes.headers.get('content-length'));

  if (verJson.version === version && apkHeadRes.status === 200) {
    console.log(`\nALL SYSTEMS GO! Drop v${version} is live and verified.`);
  } else {
    console.error('Verification discrepancy:', { verJson, status: apkHeadRes.status });
    process.exit(1);
  }
}

main().catch(err => {
  console.error('Fatal error in publish_and_verify:', err);
  process.exit(1);
});
