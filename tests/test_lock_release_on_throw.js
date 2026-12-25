const assert = require('assert');

// BLOCKER-3: Mutex Correctness & Release on Failure Test Suite
async function testLockReleaseOnThrow() {
  console.log('🧪 Running BLOCKER-3: Mutex Release on Throw Verification Tests...');

  const signalMailboxLocks = new Map();

  async function withMailboxLock(mailboxKey, fn) {
    const previous = signalMailboxLocks.get(mailboxKey) || Promise.resolve();
    let release;
    const current = new Promise((resolve) => { release = resolve; });
    const chained = previous.then(() => current);
    signalMailboxLocks.set(mailboxKey, chained);
    await previous;
    try {
      return await fn();
    } finally {
      release();
      if (signalMailboxLocks.get(mailboxKey) === chained) {
        signalMailboxLocks.delete(mailboxKey);
      }
    }
  }

  const codeLocks = new Map();

  async function withCodeLock(code, fn) {
    const previous = codeLocks.get(code) || Promise.resolve();
    let release;
    const current = new Promise((resolve) => { release = resolve; });
    const chained = previous.then(() => current);
    codeLocks.set(code, chained);
    await previous;
    try {
      return await fn();
    } finally {
      release();
      if (codeLocks.get(code) === chained) {
        codeLocks.delete(code);
      }
    }
  }

  // Test 1: Exception thrown in critical section must not wedge the lock
  console.log('\n--- Case 1: Exception thrown in withMailboxLock critical section ---');
  let errCaught = false;
  try {
    await withMailboxLock('room_1', async () => {
      throw new Error('Simulated KV failure in critical section');
    });
  } catch (e) {
    errCaught = true;
  }
  assert.strictEqual(errCaught, true, 'Error must propagate');

  // Verify next caller can acquire the lock immediately without deadlock or hang
  let subsequentExecuted = false;
  await withMailboxLock('room_1', async () => {
    subsequentExecuted = true;
  });
  assert.strictEqual(subsequentExecuted, true, 'Subsequent caller must acquire lock cleanly');
  assert.strictEqual(signalMailboxLocks.has('room_1'), false, 'Lock entry must be cleaned up from map');
  console.log('  ✅ Case 1: withMailboxLock released in finally and map cleaned up');

  // Test 2: Exception thrown in withCodeLock must not wedge
  console.log('\n--- Case 2: Exception thrown in withCodeLock critical section ---');
  let codeErrCaught = false;
  try {
    await withCodeLock('BURN', async () => {
      throw new Error('KV write failure during drop burn');
    });
  } catch (e) {
    codeErrCaught = true;
  }
  assert.strictEqual(codeErrCaught, true);

  let codeSubsequent = false;
  await withCodeLock('BURN', async () => {
    codeSubsequent = true;
  });
  assert.strictEqual(codeSubsequent, true, 'Subsequent caller must acquire code lock');
  assert.strictEqual(codeLocks.has('BURN'), false, 'Code lock entry must be deleted after release');
  console.log('  ✅ Case 2: withCodeLock released in finally and map cleaned up');

  console.log('\n🎉 ALL MUTEX RELEASE ON THROW TESTS PASSED CLEANLY!');
}

testLockReleaseOnThrow();
