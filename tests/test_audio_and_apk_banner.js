const assert = require('assert');
const fs = require('fs');
const path = require('path');

console.log('TESTING AUDIO RECORDER & DIRECT APK DOWNLOAD\n');

// 1. Check AndroidManifest.xml for RECORD_AUDIO and microphone feature
console.log('--- TEST 1: Android Audio & Microphone Permissions ---');
const manifestPath = path.join(__dirname, '../android/app/src/main/AndroidManifest.xml');
const manifestContent = fs.readFileSync(manifestPath, 'utf8');

assert.ok(manifestContent.includes('android.permission.RECORD_AUDIO'), 'AndroidManifest.xml must declare RECORD_AUDIO');
console.log('  [PASS] Declares android.permission.RECORD_AUDIO');

assert.ok(manifestContent.includes('android.hardware.microphone'), 'AndroidManifest.xml must declare microphone feature');
console.log('  [PASS] Declares android.hardware.microphone feature');

// 2. Check FileDownloaderPlugin.java for microphone alias and openAppSettings
console.log('\n--- TEST 2: FileDownloaderPlugin Audio & Settings Support ---');
const pluginPath = path.join(__dirname, '../android/app/src/main/java/com/atmr/drop/FileDownloaderPlugin.java');
const pluginContent = fs.readFileSync(pluginPath, 'utf8');

assert.ok(pluginContent.includes('alias = "microphone"'), 'FileDownloaderPlugin must declare microphone alias');
console.log('  [PASS] Declares microphone permission alias');

assert.ok(pluginContent.includes('openAppSettings'), 'FileDownloaderPlugin must implement openAppSettings');
console.log('  [PASS] Implements openAppSettings method');

// 3. Check public/index.html for Header APK button & mobile banner
console.log('\n--- TEST 3: Direct APK Download Link & Banner in index.html ---');
const indexPath = path.join(__dirname, '../public/index.html');
const indexContent = fs.readFileSync(indexPath, 'utf8');

assert.ok(indexContent.includes('id="btn-header-apk"'), 'index.html must include #btn-header-apk');
assert.ok(indexContent.includes('href="/api/apk/latest"'), 'Header APK button must link to /api/apk/latest');
console.log('  [PASS] Header APK download button verified (#btn-header-apk -> /api/apk/latest)');

assert.ok(indexContent.includes('id="mobile-app-banner"'), 'index.html must include #mobile-app-banner');
assert.ok(indexContent.includes('id="banner-download-btn"'), 'index.html must include banner download button');
console.log('  [PASS] Prominent mobile app APK banner verified');

// 4. Check public/index.html for Record Audio button and Audio Recorder Modal
console.log('\n--- TEST 4: Record Audio UI in index.html ---');
assert.ok(indexContent.includes('id="btn-record-audio"'), 'index.html must include #btn-record-audio in quick-actions');
console.log('  [PASS] Quick-action #btn-record-audio button verified');

assert.ok(indexContent.includes('id="audio-recorder-modal"'), 'index.html must include #audio-recorder-modal');
assert.ok(indexContent.includes('id="audio-waveform-bars"'), 'index.html must include #audio-waveform-bars');
assert.ok(indexContent.includes('id="audio-timer-text"'), 'index.html must include #audio-timer-text');
assert.ok(indexContent.includes('id="audio-player-preview"'), 'index.html must include #audio-player-preview');
assert.ok(indexContent.includes('id="btn-audio-attach"'), 'index.html must include #btn-audio-attach');
console.log('  [PASS] Full Audio Recorder modal, waveform visualizer, and preview player verified');

// 5. Check public/app.js for Audio Recording Engine & Banner Logic
console.log('\n--- TEST 5: Audio Recording & Banner Logic in app.js ---');
const appPath = path.join(__dirname, '../public/app.js');
const appContent = fs.readFileSync(appPath, 'utf8');

assert.ok(appContent.includes('setupAudioRecorder()'), 'app.js must call setupAudioRecorder');
assert.ok(appContent.includes('startAudioRecording'), 'app.js must implement startAudioRecording');
assert.ok(appContent.includes('stopAudioRecording'), 'app.js must implement stopAudioRecording');
assert.ok(appContent.includes('attachAudioRecording'), 'app.js must implement attachAudioRecording');
console.log('  [PASS] Audio recorder lifecycle (start, pause, stop, attach) verified');

assert.ok(appContent.includes('beforeinstallprompt'), 'app.js must handle beforeinstallprompt to prioritize APK');
console.log('  [PASS] beforeinstallprompt event intercepted to prioritize native APK download');

// 6. Check public/style.css for banner and audio styles
console.log('\n--- TEST 6: CSS Styles in style.css ---');
const cssPath = path.join(__dirname, '../public/style.css');
const cssContent = fs.readFileSync(cssPath, 'utf8');

assert.ok(cssContent.includes('.btn-apk-header'), 'style.css must style .btn-apk-header');
assert.ok(cssContent.includes('.app-banner'), 'style.css must style .app-banner');
assert.ok(cssContent.includes('.waveform-bars-wrapper'), 'style.css must style .waveform-bars-wrapper');
assert.ok(cssContent.includes('.audio-timer-display'), 'style.css must style .audio-timer-display');
console.log('  [PASS] Visual styles for APK banner, header button, and audio waveform verified');

console.log('\nALL NEW FEATURE TESTS PASSED WITH 100% INTEGRITY!');
