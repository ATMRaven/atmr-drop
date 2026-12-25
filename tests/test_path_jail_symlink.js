'use strict';
const assert = require('assert');
const path = require('path');
const fs = require('fs');
const fsp = require('fs/promises');
const { assertInsideJail, safeOpenForWrite, realpathOfDeepestExisting } = require('../sdk/atmr-drop-client');

// BLOCKER-5: Path-Jail Boundary & Symlink Defense Tests
async function testPathJailSymlink() {
  console.log('🧪 Running BLOCKER-5: Path-Jail Boundary & Symlink Defense Tests (against REAL SDK)...');

  assert.strictEqual(typeof assertInsideJail, 'function', 'assertInsideJail must be exported by SDK');
  assert.strictEqual(typeof safeOpenForWrite, 'function', 'safeOpenForWrite must be exported by SDK');
  assert.strictEqual(typeof realpathOfDeepestExisting, 'function', 'realpathOfDeepestExisting must be exported by SDK');

  const baseDir = path.resolve(__dirname, 'temp_path_jail_test');
  if (fs.existsSync(baseDir)) {
    fs.rmSync(baseDir, { recursive: true, force: true });
  }
  fs.mkdirSync(baseDir, { recursive: true });

  const targetDir = path.join(baseDir, 'downloads');
  fs.mkdirSync(targetDir, { recursive: true });

  const outsideDir = path.join(baseDir, 'outside_secret');
  fs.mkdirSync(outsideDir, { recursive: true });
  fs.writeFileSync(path.join(outsideDir, 'secret.env'), 'SUPER_SECRET_KEY=12345');

  let passedCount = 0;
  let skippedCount = 0;

  // Attack 1: Classic Dot-Dot Traversal
  console.log('\n--- Attack 1: Relative Dot-Dot Traversal (../../secret.env) ---');
  let attack1Blocked = false;
  try {
    await assertInsideJail(targetDir, '../../outside_secret/secret.env');
  } catch (e) {
    attack1Blocked = e.message.includes('escapes target directory') || e.message.includes('Refusing to write outside');
  }
  assert.strictEqual(attack1Blocked, true, 'Must block dot-dot traversal');
  passedCount++;
  console.log('  ✅ Attack 1: Blocked relative traversal escape');

  // Attack 2: Absolute POSIX path escape
  console.log('\n--- Attack 2: Absolute Root Path Escape (/etc/shadow) ---');
  let attack2Blocked = false;
  try {
    await assertInsideJail(targetDir, '/etc/shadow');
  } catch (e) {
    attack2Blocked = e.message.includes('absolute path') || e.message.includes('Refusing to write outside');
  }
  assert.strictEqual(attack2Blocked, true, 'Must block absolute path escape');
  passedCount++;
  console.log('  ✅ Attack 2: Blocked absolute root path escape');

  // Attack 3: Embedded nested dot-dot inside folders
  console.log('\n--- Attack 3: Nested Relative Traversal (docs/images/../../../evil) ---');
  let attack3Blocked = false;
  try {
    await assertInsideJail(targetDir, 'docs/images/../../../outside_secret/evil.txt');
  } catch (e) {
    attack3Blocked = e.message.includes('escapes target directory') || e.message.includes('Refusing to write outside');
  }
  assert.strictEqual(attack3Blocked, true, 'Must block nested relative traversal');
  passedCount++;
  console.log('  ✅ Attack 3: Blocked nested folder traversal');

  // Attack 4: Symlink Directory Pointing Outside Target Directory
  console.log('\n--- Attack 4: Symlink Directory Pointing Outside Target Directory ---');
  let symlinkSupported = true;
  const symlinkFolder = path.join(targetDir, 'symlink_escape');
  try {
    fs.symlinkSync(outsideDir, symlinkFolder, 'junction');
  } catch (e) {
    console.log('  ⚠️ Symlink creation requires elevated rights on Windows, skipping OS junction link:', e.message);
    symlinkSupported = false;
    skippedCount++;
  }

  if (symlinkSupported) {
    let symlinkBlocked = false;
    try {
      await assertInsideJail(targetDir, 'symlink_escape/hacked.txt');
    } catch (e) {
      symlinkBlocked = e.message.includes('resolves outside target directory via symlink') || e.message.includes('Refusing to write through symlink');
    }
    assert.strictEqual(symlinkBlocked, true, 'Must detect and block writes through symlinks escaping directory');
    passedCount++;
    console.log('  ✅ Attack 4: Symlink escape detected and blocked via realpathOfDeepestExisting');
  }

  // Attack 5: Direct Symlink File Replacement in Jail
  console.log('\n--- Attack 5: Direct Symlink File Replacement in Jail ---');
  const symlinkFile = path.join(targetDir, 'symlink_file.txt');
  try {
    fs.symlinkSync(path.join(outsideDir, 'secret.env'), symlinkFile, 'file');
    let fileSymlinkBlocked = false;
    try {
      await safeOpenForWrite(targetDir, 'symlink_file.txt');
    } catch (e) {
      fileSymlinkBlocked = e.message.includes('is a symlink');
    }
    assert.strictEqual(fileSymlinkBlocked, true, 'Must reject writing through symlink file');
    passedCount++;
    console.log('  ✅ Attack 5: Direct symlink file blocked by safeOpenForWrite');
  } catch (e) {
    if (e.code === 'EPERM' || (e.message && e.message.includes('privilege not held'))) {
      skippedCount++;
      console.log('  ⚠️ File symlinks require Administrator or Developer Mode on Windows (EPERM), skipped');
    } else {
      throw e;
    }
  }

  // Legitimate File: Subfolder inside download target -> Allowed via safeOpenForWrite
  console.log('\n--- Legitimate File: Nested subfolder write (reports/2026/q3.pdf) ---');
  const realTargetDir = fs.realpathSync(targetDir);
  const validResult = await safeOpenForWrite(targetDir, 'reports/2026/q3.pdf');
  const isContained = process.platform === 'win32'
    ? validResult.path.toLowerCase().startsWith(realTargetDir.toLowerCase())
    : validResult.path.startsWith(realTargetDir);
  assert(isContained, 'Result path must be inside realTargetDir');
  await validResult.handle.writeFile(Buffer.from('PDF_SAMPLE_DATA'));
  await validResult.handle.close();
  assert(fs.existsSync(validResult.path), 'File must be written');
  passedCount++;
  console.log('  ✅ Legitimate nested path written securely:', validResult.path);

  // Cleanup
  try {
    fs.rmSync(baseDir, { recursive: true, force: true });
  } catch (e) {}

  if (skippedCount > 0) {
    console.log(`\n🎉 PATH-JAIL & SYMLINK DEFENSE TESTS: ${passedCount} PASSED, ${skippedCount} SKIPPED (File symlinks require Administrator or Developer Mode on Windows)`);
  } else {
    console.log(`\n🎉 ALL PATH-JAIL & SYMLINK DEFENSE TESTS PASSED: ${passedCount} PASSED!`);
  }
}

testPathJailSymlink().catch(err => {
  console.error('❌ Path-jail test failed:', err);
  process.exit(1);
});
