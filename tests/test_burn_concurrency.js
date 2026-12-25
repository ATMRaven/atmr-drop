const assert = require('assert');

// BLOCKER-3 / HIGH-6: Concurrency Test for Burn-After-Reading Drops
async function testBurnConcurrency() {
  console.log('🧪 Running BLOCKER-3: Concurrent Burn-After-Reading Double-Burn Race Tests...');

  // Mock KV store
  const kv = new Map();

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

  // Setup burn-after-read drop
  const CODE = 'S3CR';
  kv.set(`drop:${CODE}`, JSON.stringify({
    code: CODE,
    text: 'Top Secret Token 999',
    burnAfterRead: true,
    burned: false,
    retrievedCount: 0,
    expiresAt: Date.now() + 600000
  }));

  // Server handler simulation
  async function handleGetDrop(code) {
    const raw = kv.get(`drop:${code}`);
    if (!raw) return { status: 404, error: 'Drop not found' };
    const drop = JSON.parse(raw);

    if (drop.burned) {
      return { status: 404, error: 'Drop has already been burned and is no longer available' };
    }

    if (drop.burnAfterRead) {
      const burnResult = await withCodeLock(code, async () => {
        // Re-read inside the critical section
        const freshRaw = kv.get(`drop:${code}`);
        if (!freshRaw) return { alreadyBurned: true };
        const fresh = JSON.parse(freshRaw);
        if (fresh.burned) return { alreadyBurned: true };

        // Mark burned atomically under lock
        fresh.retrievedCount = (fresh.retrievedCount || 0) + 1;
        fresh.burned = true;
        fresh.burnAt = Date.now() + 120000;
        kv.set(`drop:${code}`, JSON.stringify(fresh));
        return { alreadyBurned: false, drop: fresh };
      });

      if (burnResult.alreadyBurned) {
        return { status: 404, error: 'Drop has already been burned and is no longer available' };
      }

      return { status: 200, drop: burnResult.drop };
    }

    return { status: 200, drop };
  }

  // Fire 10 simultaneous concurrent requests to retrieve the burn-after-read drop
  const CONCURRENT_REQUESTS = 10;
  console.log(`Firing ${CONCURRENT_REQUESTS} concurrent requests against burn drop #${CODE}...`);

  const results = await Promise.all(
    Array.from({ length: CONCURRENT_REQUESTS }, () => handleGetDrop(CODE))
  );

  const successes = results.filter((r) => r.status === 200);
  const rejections = results.filter((r) => r.status === 404);

  console.log(`Results: ${successes.length} successes (HTTP 200), ${rejections.length} rejections (HTTP 404)`);

  assert.strictEqual(successes.length, 1, 'EXACTLY ONE request must succeed in retrieving the secret');
  assert.strictEqual(rejections.length, CONCURRENT_REQUESTS - 1, 'All other concurrent requests must receive 404');
  assert.strictEqual(successes[0].drop.text, 'Top Secret Token 999');

  console.log('\n🎉 CONCURRENT BURN RACE TEST PASSED: Zero double-burn possible under mutex lock!');
}

testBurnConcurrency();
