const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

function loadCredential(name) {
  if (process.env[name]) return process.env[name];
  const envFile = 'C:\\Users\\acer nitro\\.gemini\\config\\credentials.env';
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
const androidDir = path.join(rootDir, 'android');
const javaHome = 'Z:\\software\\JDownloader\\jre';
const androidHome = 'Z:\\app project\\android sdk';
const ksPassword = loadCredential('ATMR_KEYSTORE_PASSWORD');

if (!ksPassword) {
  console.error('Missing ATMR_KEYSTORE_PASSWORD in environment or credentials.env');
  process.exit(1);
}

console.log('Starting Android APK Build Pipeline...');
console.log('JAVA_HOME:', javaHome);
console.log('ANDROID_HOME:', androidHome);

const localProps = 'sdk.dir=Z\\:\\\\app project\\\\android sdk\n';
fs.writeFileSync(path.join(androidDir, 'local.properties'), localProps, 'utf8');
console.log('Updated android/local.properties');

const env = Object.assign({}, process.env, {
  JAVA_HOME: javaHome,
  ANDROID_HOME: androidHome,
  ANDROID_SDK_ROOT: androidHome,
  ATMR_KEYSTORE_PASSWORD: ksPassword,
  ATMR_KEY_PASSWORD: ksPassword,
  PATH: `${javaHome}\\bin;${process.env.PATH}`
});

console.log('Running gradlew.bat assembleRelease in android/...');

const res = spawnSync('cmd.exe', ['/c', 'gradlew.bat', 'assembleRelease'], {
  cwd: androidDir,
  env,
  stdio: 'inherit'
});

if (res.status !== 0) {
  console.error(`Gradle build failed with exit code ${res.status}`);
  process.exit(res.status || 1);
}

const apkPath = path.join(androidDir, 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk');
if (fs.existsSync(apkPath)) {
  const stats = fs.statSync(apkPath);
  console.log('\nAndroid Release APK built successfully!');
  console.log(`Path: ${apkPath}`);
  console.log(`Size: ${(stats.size / (1024 * 1024)).toFixed(2)} MB (${stats.size} bytes)`);
} else {
  console.error('APK output file not found at:', apkPath);
  process.exit(1);
}
