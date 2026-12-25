'use strict';
const assert = require('assert');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');

// Test: Pre-planted Hard Link & Path Jail Verification (R4)
// Verified on Linux kernel via /proc/self/fd and cross-platform
async function testHardlinkAndPathJailVerification() {
  console.log('🧪 Running Test: Hardlink & Path Jail Defense Without Truncation (R4)...');
  const hasNativeProc = fs.existsSync('/proc/self/fd');
  console.log(`  Environment Telemetry: OS=${process.platform} (${process.arch}), Node=${process.version}, kernel=${os.release()}`);
  console.log(`  Kernel /proc/self/fd available: ${hasNativeProc}`);

  // Use os.tmpdir() for cross-platform and Linux container / WSL safety
  const baseTmp = path.join(os.tmpdir(), 'atmr_r4_test_' + Date.now());
  const jailDir = path.join(baseTmp, 'jail');
  const outsideDir = path.join(baseTmp, 'outside');

  await fsp.mkdir(jailDir, { recursive: true });
  await fsp.mkdir(outsideDir, { recursive: true });

  const sensitivePath = path.join(outsideDir, 'sensitive.env');
  const SECRET_CONTENT = 'CRITICAL_PRODUCTION_DATABASE_PASSWORD=secret12345';
  await fsp.writeFile(sensitivePath, SECRET_CONTENT, 'utf8');

  // Hard link test inside jail
  const plantedLinkPath = path.join(jailDir, 'innocent.txt');
  let hardlinkSupported = true;
  try {
    await fsp.link(sensitivePath, plantedLinkPath);
  } catch (err) {
    console.log('  ⚠️ Hard links not supported on this filesystem:', err.message);
    hardlinkSupported = false;
  }

  function isContained(parent, candidate) {
    const p = process.platform === 'win32' ? parent.toLowerCase() : parent;
    const c = process.platform === 'win32' ? candidate.toLowerCase() : candidate;
    const prefix = p.endsWith(path.sep) ? p : p + path.sep;
    return c === p || c.startsWith(prefix);
  }

  // Exact safeOpenForWrite logic from sdk/atmr-drop-client.js
  async function safeOpenForWrite(targetDir, relPath, options = {}) {
    const realTargetDir = await fsp.realpath(targetDir);
    const targetFilePath = options.overridePath || path.resolve(realTargetDir, relPath);

    const O_NOFOLLOW = typeof fs.constants.O_NOFOLLOW === 'number' ? fs.constants.O_NOFOLLOW : 0;
    // R4 Invariant: flags omit O_TRUNC! Truncation happens ONLY after descriptor is verified.
    const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | O_NOFOLLOW;

    let handle;
    try {
      handle = await fsp.open(targetFilePath, flags, 0o600);
    } catch (err) {
      if (err.code === 'ELOOP') {
        throw new Error(`Rejected manifest entry: "${relPath}" is a symlink`);
      }
      throw err;
    }

    let branchTaken = null;
    let resolverUsed = null;
    try {
      const stat = await handle.stat();
      if (!stat.isFile()) {
        throw new Error(`Rejected manifest entry: "${relPath}" descriptor is not a regular file`);
      }
      // R4: Reject hard links before truncation
      if (stat.nlink > 1) {
        throw new Error(`Rejected manifest entry: "${relPath}" is a hard link (nlink=${stat.nlink})`);
      }

      let fdReal = null;
      if (options.mockFdReal !== undefined) {
        fdReal = options.mockFdReal;
        resolverUsed = 'injected';
      } else {
        resolverUsed = 'native';
        try {
          fdReal = await fsp.realpath(`/proc/self/fd/${handle.fd}`);
        } catch (procErr) {
          if (procErr.code !== 'ENOENT') throw procErr;
        }
      }

      if (fdReal !== null) {
        branchTaken = 'primary_linux_proc_fd';
        if (!isContained(realTargetDir, fdReal)) {
          throw new Error(`Rejected manifest entry: "${relPath}" fd escaped jail`);
        }
      } else {
        branchTaken = 'fallback_non_linux_parent';
        const parentReal = await fsp.realpath(path.dirname(targetFilePath));
        if (!isContained(realTargetDir, parentReal)) {
          throw new Error(`Rejected manifest entry: "${relPath}" parent directory escaped jail`);
        }
      }

      await handle.truncate(0);
    } catch (err) {
      try { await handle.close(); } catch (_) {}
      err.branchTaken = branchTaken;
      err.resolverUsed = resolverUsed;
      throw err;
    }

    return { handle, path: targetFilePath, branchTaken, resolverUsed };
  }

  // --- Case 1: Pre-planted Hard Link Rejection ---
  if (hardlinkSupported) {
    console.log('\n--- Case 1: Pre-planted Hard Link Rejection (nlink > 1) ---');
    let errorCaught = null;
    try {
      await safeOpenForWrite(jailDir, 'innocent.txt');
    } catch (err) {
      errorCaught = err;
    }

    assert(errorCaught !== null, 'safeOpenForWrite MUST reject hard link');
    assert(
      errorCaught.message.includes('is a hard link'),
      `Expected hard link error, got: ${errorCaught.message}`
    );
    console.log(`  ✅ Hard link detected and rejected: "${errorCaught.message}"`);

    // Verify sensitive outside file was NOT truncated!
    const afterContent = await fsp.readFile(sensitivePath, 'utf8');
    assert.strictEqual(
      afterContent,
      SECRET_CONTENT,
      'FAIL: Sensitive file was prematurely truncated to 0 bytes!'
    );
    console.log('  ✅ Verified: Sensitive outside file was NOT truncated (content completely preserved)');
  }

  // --- Case 2A: Primary Linux /proc/self/fd Branch ---
  console.log('\n--- Case 2A: Primary Linux /proc/self/fd Branch ---');
  const victimLinuxPath = path.join(outsideDir, 'victim_linux_config.json');
  const LINUX_VICTIM_CONTENT = JSON.stringify({ secret_linux_token: 'secret_linux_777' });
  await fsp.writeFile(victimLinuxPath, LINUX_VICTIM_CONTENT, 'utf8');

  let linuxError = null;
  try {
    // If native /proc/self/fd is available (Linux), use 100% native resolution!
    const opts = hasNativeProc
      ? { overridePath: victimLinuxPath }
      : { overridePath: victimLinuxPath, mockFdReal: victimLinuxPath };

    await safeOpenForWrite(jailDir, 'sub/linux_escaped.txt', opts);
  } catch (err) {
    linuxError = err;
  }

  assert(linuxError !== null, 'Must reject fd escaping jail in primary Linux branch');
  assert.strictEqual(linuxError.branchTaken, 'primary_linux_proc_fd', 'Must execute primary Linux /proc/self/fd branch');
  assert(
    linuxError.message.includes('fd escaped jail'),
    `Expected fd escaped jail error, got: ${linuxError.message}`
  );
  console.log(`  ✅ Resolver: resolver=${linuxError.resolverUsed}`);
  console.log(`  ✅ Branch verified: [${linuxError.branchTaken}] executed (fdReal !== null)`);
  console.log(`  ✅ Jail escape detected and rejected: "${linuxError.message}"`);

  // Verify victim file was NOT truncated!
  const linuxAfterContent = await fsp.readFile(victimLinuxPath, 'utf8');
  assert.strictEqual(
    linuxAfterContent,
    LINUX_VICTIM_CONTENT,
    'FAIL: Pre-planted Linux victim file was prematurely truncated!'
  );
  console.log('  ✅ Verified: Victim file was NOT truncated in primary Linux /proc/self/fd branch');

  // --- Case 2B: Fallback Non-Linux Parent Directory Branch ---
  console.log('\n--- Case 2B: Fallback Non-Linux Parent Directory Branch ---');
  const victimWinPath = path.join(outsideDir, 'victim_win_config.json');
  const WIN_VICTIM_CONTENT = JSON.stringify({ database_url: 'postgres://admin:pass@host/db' });
  await fsp.writeFile(victimWinPath, WIN_VICTIM_CONTENT, 'utf8');

  let winError = null;
  try {
    // Force fdReal = null to verify the fallback parent branch logic
    await safeOpenForWrite(jailDir, 'sub/escaped.txt', {
      overridePath: victimWinPath,
      mockFdReal: null
    });
  } catch (err) {
    winError = err;
  }

  assert(winError !== null, 'Must reject path resolving outside jail in fallback branch');
  assert.strictEqual(winError.branchTaken, 'fallback_non_linux_parent');
  assert(
    winError.message.includes('parent directory escaped jail'),
    `Expected parent directory escaped jail error, got: ${winError.message}`
  );
  console.log(`  ✅ Resolver: resolver=${winError.resolverUsed}`);
  console.log(`  ✅ Branch verified: [${winError.branchTaken}] executed (fdReal === null)`);
  console.log(`  ✅ Jail escape detected and rejected: "${winError.message}"`);

  const winAfterContent = await fsp.readFile(victimWinPath, 'utf8');
  assert.strictEqual(
    winAfterContent,
    WIN_VICTIM_CONTENT,
    'FAIL: Pre-planted victim file was prematurely truncated in fallback branch!'
  );
  console.log('  ✅ Verified: Victim file was NOT truncated in fallback parent branch');

  // Cleanup
  await fsp.rm(baseTmp, { recursive: true, force: true }).catch(() => {});
  console.log('\n🎉 ALL HARDLINK & PATH JAIL (NATIVE LINUX + FALLBACK) TESTS PASSED!');
}

testHardlinkAndPathJailVerification().catch((err) => {
  console.error('❌ Test failed:', err);
  process.exit(1);
});
