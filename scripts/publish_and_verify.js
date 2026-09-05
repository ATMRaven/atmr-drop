const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');

const rootDir = path.join(__dirname, '..');
const apkPath = path.join(rootDir, 'android', 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk');
const version = '1.0.44';
const uploadKey = 'atmr_drop_deploy_key_2026';

async function main() {
  console.log('🚀 Step 1: Deploying Worker to Cloudflare edge...');
  const deployRes = spawnSync('npx.cmd', ['wrangler', 'deploy'], {
    cwd: rootDir,
    stdio: 'inherit',
    shell: true
  });

  if (deployRes.status !== 0) {
    console.error('❌ wrangler deploy failed with code:', deployRes.status);
    process.exit(deployRes.status || 1);
  }
  console.log('✅ Worker deployed successfully to https://drop.atmr.workers.dev');

  console.log('\n🚀 Step 2: Uploading Android APK binary to Cloudflare KV...');
  if (!fs.existsSync(apkPath)) {
    console.error('❌ APK not found at:', apkPath);
    process.exit(1);
  }

  const apkBuffer = fs.readFileSync(apkPath);
  console.log(`📦 Reading APK: ${(apkBuffer.length / (1024 * 1024)).toFixed(2)} MB (${apkBuffer.length} bytes)`);

  const notes = encodeURIComponent(
    '• Native Notification/Status Bar Restoration: Installed @capacitor/status-bar, configured fitsSystemWindows, solid #07080b bar, and light system icons to prevent app blending with notifications\n' +
    '• Non-Overlaid System Insets: Set overlaysWebView=false and safe-area clearance so app header and content render strictly below the status bar\n' +
    '• Fluid Vertical Touch Scrolling: Preserved 100% natural, smooth vertical touch drag gestures across Android APK and mobile browsers\n' +
    '• Native Android System Share Sheet: Full OS share dialog integration (@capacitor/share) with seamless fallback'
  );

  const uploadUrl = `https://drop.atmr.workers.dev/api/apk/upload?version=${version}&key=${uploadKey}&notes=${notes}`;

  const uploadRes = await fetch(uploadUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/vnd.android.package-archive',
      'Content-Length': apkBuffer.length.toString()
    },
    body: apkBuffer
  });

  const uploadJson = await uploadRes.json();
  console.log('📡 KV Upload Response:', uploadJson);

  if (!uploadRes.ok || !uploadJson.success) {
    console.error('❌ APK upload to KV failed:', uploadJson);
    process.exit(1);
  }
  console.log(`✅ Successfully published APK v${version} to Cloudflare KV!`);

  console.log('\n🚀 Step 3: Verifying live production endpoints...');
  const verRes = await fetch('https://drop.atmr.workers.dev/api/version');
  const verJson = await verRes.json();
  console.log('📡 Live /api/version:', verJson);

  const apkHeadRes = await fetch('https://drop.atmr.workers.dev/api/apk/latest', { method: 'HEAD' });
  console.log('📡 Live /api/apk/latest status:', apkHeadRes.status, 'Content-Length:', apkHeadRes.headers.get('content-length'));

  if (verJson.version === version && apkHeadRes.status === 200) {
    console.log(`\n🎉 ALL SYSTEMS GO! Drop v${version} is live and fully verified!`);
  } else {
    console.warn('⚠️ Verification check discrepancy:', { verJson, status: apkHeadRes.status });
  }
}

main().catch(err => {
  console.error('Fatal error in publish_and_verify:', err);
  process.exit(1);
});
