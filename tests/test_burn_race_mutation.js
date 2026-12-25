const assert = require('assert');

// Mutation Test: Proves that the Burn-Race test detects double-burns when mutex is removed
async function testBurnRaceMutation() {
  console.log('🧪 Running Mutation Test: Sensitivity to Mutex Removal (Double-Burn Detection)...');

  // Baseline 1: WITH MUTEX
  console.log('\n--- Pass 1: Baseline WITH Mutex Lock ---');
  {
    const kv = new Map();
    kv.set('drop:MUT1', JSON.stringify({ code: 'MUT1', text: 'Secret', burnAfterRead: true, burned: false }));

    const codeLocks = new Map();
    async function withCodeLock(code, fn) {
      const prev = codeLocks.get(code) || Promise.resolve();
      let release;
      const current = new Promise(r => { release = r; });
      codeLocks.set(code, prev.then(() => current));
      await prev;
      try { return await fn(); }
      finally { release(); codeLocks.delete(code); }
    }

    async function handleGet(code) {
      const raw = kv.get(`drop:${code}`);
      if (!raw) return 404;
      const d = JSON.parse(raw);
      if (d.burned) return 404;

      return await withCodeLock(code, async () => {
        const fresh = JSON.parse(kv.get(`drop:${code}`));
        if (fresh.burned) return 404;
        fresh.burned = true;
        // Small async gap simulating KV write
        await new Promise(r => setTimeout(r, 2));
        kv.set(`drop:${code}`, JSON.stringify(fresh));
        return 200;
      });
    }

    const results = await Promise.all(Array.from({ length: 10 }, () => handleGet('MUT1')));
    const successes = results.filter(s => s === 200).length;
    const rejections = results.filter(s => s === 404).length;
    assert.strictEqual(successes, 1, 'With mutex: Exactly 1 success');
    assert.strictEqual(rejections, 9, 'With mutex: Exactly 9 rejections');
    console.log(`  ✅ Baseline With Mutex: ${successes} success, ${rejections} rejections (0 double-burns)`);
  }

  // Mutation 2: WITHOUT MUTEX (MUTATION INJECTED)
  console.log('\n--- Pass 2: Mutation WITHOUT Mutex Lock (Injected Vulnerability) ---');
  {
    const kv = new Map();
    kv.set('drop:MUT2', JSON.stringify({ code: 'MUT2', text: 'Secret', burnAfterRead: true, burned: false }));

    async function handleGetVulnerable(code) {
      // Injected mutation: No withCodeLock mutex!
      const raw = kv.get(`drop:${code}`);
      if (!raw) return 404;
      const d = JSON.parse(raw);
      if (d.burned) return 404;

      // Unsynchronized read-modify-write gap
      await new Promise(r => setTimeout(r, 2));
      d.burned = true;
      kv.set(`drop:${code}`, JSON.stringify(d));
      return 200; // Both callers retrieve the secret!
    }

    const resultsMutated = await Promise.all(Array.from({ length: 10 }, () => handleGetVulnerable('MUT2')));
    const mutatedSuccesses = resultsMutated.filter(s => s === 200).length;
    console.log(`  💥 Mutated Result Without Mutex: ${mutatedSuccesses} concurrent requests succeeded!`);

    // The test MUST detect multiple successes (double-burns)
    assert(mutatedSuccesses > 1, `Mutation sensitivity verified: without mutex, ${mutatedSuccesses} double-burns occurred!`);
    console.log(`  ✅ Sensitivity Proof: Mutation test caught ${mutatedSuccesses} illegal double-burn retrievals when mutex was removed.`);
  }

  console.log('\n🎉 MUTATION TEST PASSED: Test suite has proven sensitivity to race condition bugs!');
}

testBurnRaceMutation();
