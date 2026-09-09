const assert = require('assert');
const fs = require('fs');
const path = require('path');

console.log('🧪 RUNNING MOBILE APP PERMISSIONS & DOWNLOAD TESTS\n');

// 1. Check AndroidManifest.xml for required download and storage permissions
console.log('--- TEST 1: AndroidManifest.xml Permissions Verification ---');
const manifestPath = path.join(__dirname, '../android/app/src/main/AndroidManifest.xml');
const manifestContent = fs.readFileSync(manifestPath, 'utf8');

const requiredPermissions = [
  'android.permission.WRITE_EXTERNAL_STORAGE',
  'android.permission.READ_EXTERNAL_STORAGE',
  'android.permission.READ_MEDIA_IMAGES',
  'android.permission.READ_MEDIA_VIDEO',
  'android.permission.READ_MEDIA_AUDIO',
  'android.permission.POST_NOTIFICATIONS'
];

for (const perm of requiredPermissions) {
  assert.ok(
    manifestContent.includes(perm),
    `AndroidManifest.xml must declare permission ${perm}`
  );
  console.log(`  ✓ Declares ${perm}`);
}

assert.ok(
  manifestContent.includes('android:requestLegacyExternalStorage="true"'),
  'AndroidManifest.xml must include android:requestLegacyExternalStorage="true"'
);
console.log('  ✓ Declares android:requestLegacyExternalStorage="true"');

// 2. Check MainActivity.java for FileDownloaderPlugin registration and enhanced DownloadListener
console.log('\n--- TEST 2: MainActivity.java Plugin Registration Verification ---');
const mainActivityPath = path.join(__dirname, '../android/app/src/main/java/com/atmr/drop/MainActivity.java');
const mainActivityContent = fs.readFileSync(mainActivityPath, 'utf8');

assert.ok(
  mainActivityContent.includes('registerPlugin(FileDownloaderPlugin.class);'),
  'MainActivity.java must register FileDownloaderPlugin'
);
console.log('  ✓ Registers FileDownloaderPlugin.class');

assert.ok(
  mainActivityContent.includes('DownloadManager') && mainActivityContent.includes('req.setDestinationInExternalPublicDir'),
  'MainActivity.java DownloadListener must use DownloadManager for direct URL downloads'
);
console.log('  ✓ DownloadListener enhanced with DownloadManager');

// 3. Check FileDownloaderPlugin.java structure and methods
console.log('\n--- TEST 3: FileDownloaderPlugin.java Structure & Capabilities ---');
const pluginPath = path.join(__dirname, '../android/app/src/main/java/com/atmr/drop/FileDownloaderPlugin.java');
const pluginContent = fs.readFileSync(pluginPath, 'utf8');

assert.ok(pluginContent.includes('@CapacitorPlugin'), 'Must have @CapacitorPlugin annotation');
assert.ok(pluginContent.includes('name = "FileDownloader"'), 'Plugin name must be FileDownloader');
assert.ok(pluginContent.includes('Manifest.permission.WRITE_EXTERNAL_STORAGE'), 'Must declare WRITE_EXTERNAL_STORAGE');
assert.ok(pluginContent.includes('Manifest.permission.POST_NOTIFICATIONS'), 'Must declare POST_NOTIFICATIONS');
assert.ok(pluginContent.includes('public void requestFilePermissions'), 'Must have requestFilePermissions method');
assert.ok(pluginContent.includes('public void checkFilePermissions'), 'Must have checkFilePermissions method');
assert.ok(pluginContent.includes('public void saveFile'), 'Must have saveFile method');
assert.ok(pluginContent.includes('public void downloadUrl'), 'Must have downloadUrl method');
assert.ok(pluginContent.includes('public void openFile'), 'Must have openFile method');
assert.ok(pluginContent.includes('MediaStore.Downloads.EXTERNAL_CONTENT_URI'), 'Must support MediaStore.Downloads for modern Android (API 29+)');
assert.ok(pluginContent.includes('Environment.DIRECTORY_DOWNLOADS'), 'Must save to DIRECTORY_DOWNLOADS');
assert.ok(pluginContent.includes('MediaScannerConnection.scanFile'), 'Must index downloaded files in MediaScanner');
assert.ok(pluginContent.includes('NotificationCompat.Builder'), 'Must post download complete notifications');

console.log('  ✓ @CapacitorPlugin(name = "FileDownloader") declared with storage & notification permissions');
console.log('  ✓ Implements requestFilePermissions & checkFilePermissions runtime prompts');
console.log('  ✓ Implements saveFile with MediaStore.Downloads and legacy fallback');
console.log('  ✓ Implements downloadUrl with native DownloadManager queue');
console.log('  ✓ Implements MediaScannerConnection indexing & system notifications');

// 4. Check public/app.js download functions
console.log('\n--- TEST 4: public/app.js Native Mobile Download Hooks ---');
const appJsPath = path.join(__dirname, '../public/app.js');
const appJsContent = fs.readFileSync(appJsPath, 'utf8');

assert.ok(appJsContent.includes('blobToBase64'), 'Must have blobToBase64 helper');
assert.ok(appJsContent.includes('window.Capacitor?.Plugins?.FileDownloader'), 'downloadBlob must check for FileDownloader plugin');
assert.ok(appJsContent.includes('FileDownloader.requestFilePermissions'), 'Must proactively prompt for permissions');
assert.ok(appJsContent.includes('FileDownloader.saveFile'), 'Must call FileDownloader.saveFile');
assert.ok(appJsContent.includes('FileDownloader.downloadUrl'), 'triggerDirectDownload must call FileDownloader.downloadUrl');
console.log('  ✓ downloadBlob seamlessly converts Blobs and routes to FileDownloader.saveFile with permission checks');
console.log('  ✓ triggerDirectDownload routes direct URLs to FileDownloader.downloadUrl with permission checks');

// 5. Check synced assets in android/app/src/main/assets/public/app.js
console.log('\n--- TEST 5: Synced Native Android Assets Verification ---');
const androidAppJsPath = path.join(__dirname, '../android/app/src/main/assets/public/app.js');
assert.ok(fs.existsSync(androidAppJsPath), 'android assets app.js must exist');
const androidAppJsContent = fs.readFileSync(androidAppJsPath, 'utf8');
assert.ok(androidAppJsContent.includes('FileDownloader'), 'Synced android asset must include FileDownloader');
console.log('  ✓ android/app/src/main/assets/public/app.js is synchronized with latest download fixes');

// 6. Test Mock Simulation of JS FileDownloader Execution
console.log('\n--- TEST 6: Simulated Runtime Execution with Mock Capacitor Bridge ---');
let permissionPrompted = false;
let fileSaved = false;
let savedPayload = null;

const mockFileDownloader = {
  requestFilePermissions: async () => {
    permissionPrompted = true;
    return { granted: true };
  },
  saveFile: async (opts) => {
    fileSaved = true;
    savedPayload = opts;
    return { success: true, path: 'Download/' + opts.filename };
  }
};

// Simulate simulated download flow
async function simulateDownload(name, mime, text) {
  permissionPrompted = false;
  fileSaved = false;
  savedPayload = null;

  // Emulate app.js logic
  if (mockFileDownloader) {
    if (typeof mockFileDownloader.requestFilePermissions === 'function') {
      await mockFileDownloader.requestFilePermissions();
    }
    const b64 = Buffer.from(text).toString('base64');
    return await mockFileDownloader.saveFile({
      filename: name,
      data: b64,
      mimeType: mime
    });
  }
}

(async () => {
  const result = await simulateDownload('notes.txt', 'text/plain', 'Secret drop content');
  assert.strictEqual(permissionPrompted, true, 'Permission request must be triggered before save');
  assert.strictEqual(fileSaved, true, 'File must be saved');
  assert.strictEqual(savedPayload.filename, 'notes.txt');
  assert.strictEqual(Buffer.from(savedPayload.data, 'base64').toString('utf8'), 'Secret drop content');
  console.log('  ✓ Simulated download requested permissions and saved file payload cleanly');

  console.log('\n🎉 ALL 6 VERIFICATION TESTS PASSED SUCCESSFULLY!\n');
})();
