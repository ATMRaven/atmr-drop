const assert = require('assert');

// BLOCKER-3 / CRITICAL-2: WebRTC Concurrent Signal Burst Zero-Loss Test
async function testWebRTCBurst() {
  console.log('🧪 Running BLOCKER-3: WebRTC Concurrent Signal Burst Zero-Loss Test...');

  const kv = new Map();
  const signalMailboxLocks = new Map();
  const signalWriteCounts = new Map();

  function canWriteSignal(key) {
    return (signalWriteCounts.get(key) || 0) < 30;
  }

  function recordSignalWrite(key) {
    signalWriteCounts.set(key, (signalWriteCounts.get(key) || 0) + 1);
  }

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

  async function handleSendSignal(mailboxKey, signal) {
    return await withMailboxLock(mailboxKey, async () => {
      if (!canWriteSignal(mailboxKey)) {
        return { ok: false, status: 429 };
      }

      // Simulate network jitter / KV read latency (0-5ms)
      await new Promise(r => setTimeout(r, Math.floor(Math.random() * 5)));

      const raw = kv.get(mailboxKey);
      let mailbox = [];
      if (raw) {
        mailbox = JSON.parse(raw);
      }

      mailbox.push(signal);
      if (mailbox.length > 50) mailbox = mailbox.slice(-50);

      recordSignalWrite(mailboxKey);
      kv.set(mailboxKey, JSON.stringify(mailbox));

      return { ok: true, count: mailbox.length };
    });
  }

  const MAILBOX = 'webrtc:BURST_TEST:to_receiver';

  // Fire 15 concurrent ICE candidates at the exact same instant
  const CANDIDATES_COUNT = 15;
  console.log(`Firing ${CANDIDATES_COUNT} concurrent ICE candidates into ${MAILBOX}...`);

  const signals = Array.from({ length: CANDIDATES_COUNT }, (_, i) => ({
    id: `candidate_${i + 1}`,
    type: 'candidate',
    payload: { candidate: `candidate:0 1 UDP 2122252543 192.168.1.${i + 1} 54321 typ host` },
    timestamp: Date.now() + i
  }));

  // Dispatch all in parallel without awaiting individually
  const results = await Promise.all(
    signals.map(s => handleSendSignal(MAILBOX, s))
  );

  assert.strictEqual(results.every(r => r.ok), true, 'All 15 signals must succeed');

  // Verify final mailbox contents in KV
  const storedRaw = kv.get(MAILBOX);
  assert(storedRaw, 'Mailbox must exist');
  const storedSignals = JSON.parse(storedRaw);

  console.log(`Final signals stored in mailbox: ${storedSignals.length} (expected: ${CANDIDATES_COUNT})`);
  assert.strictEqual(storedSignals.length, CANDIDATES_COUNT, 'All 15 candidates must be preserved without loss');

  // Verify all candidate IDs are present
  for (let i = 0; i < CANDIDATES_COUNT; i++) {
    const id = `candidate_${i + 1}`;
    assert(storedSignals.some(s => s.id === id), `Missing signal ${id}`);
  }

  console.log('\n🎉 ALL 15 CONCURRENT ICE SIGNALS PRESERVED: Zero read-modify-write signal loss!');
}

testWebRTCBurst();
