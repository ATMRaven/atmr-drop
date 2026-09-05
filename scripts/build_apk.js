const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const rootDir = path.join(__dirname, '..');
const androidDir = path.join(rootDir, 'android');
const javaHome = 'Z:\\software\\JDownloader\\jre';
const androidHome = 'Z:\\app project\\android sdk';

console.log('🚀 Starting Android APK Build Pipeline...');
console.log('JAVA_HOME:', javaHome);
console.log('ANDROID_HOME:', androidHome);

// 1. Write local.properties with escaped backslashes
const localProps = `sdk.dir=Z\\:\\\\app project\\\\android sdk\n`;
fs.writeFileSync(path.join(androidDir, 'local.properties'), localProps, 'utf8');
console.log('✅ Updated android/local.properties');

// 2. Setup clean environment
const env = Object.assign({}, process.env, {
  JAVA_HOME: javaHome,
  ANDROID_HOME: androidHome,
  ANDROID_SDK_ROOT: androidHome,
  PATH: `${javaHome}\\bin;${process.env.PATH}`
});

// 3. Run gradlew assembleRelease
console.log('📦 Running gradlew.bat assembleRelease in android/...');

const res = spawnSync('cmd.exe', ['/c', 'gradlew.bat', 'assembleRelease'], {
  cwd: androidDir,
  env,
  stdio: 'inherit'
});

if (res.status !== 0) {
  console.error(`❌ Gradle build failed with exit code ${res.status}`);
  process.exit(res.status || 1);
}

const apkPath = path.join(androidDir, 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk');
if (fs.existsSync(apkPath)) {
  const stats = fs.statSync(apkPath);
  console.log(`\n🎉 Android Release APK built successfully!`);
  console.log(`Path: ${apkPath}`);
  console.log(`Size: ${(stats.size / (1024 * 1024)).toFixed(2)} MB (${stats.size} bytes)`);
} else {
  console.error('❌ APK output file not found at:', apkPath);
  process.exit(1);
}
