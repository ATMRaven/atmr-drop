const fs = require('fs');
const path = require('path');

const tomlPath = 'C:\\Users\\acer nitro\\AppData\\Roaming\\xdg.config\\.wrangler\\config\\default.toml';
const tomlContent = fs.readFileSync(tomlPath, 'utf8');
const tokenMatch = tomlContent.match(/oauth_token\s*=\s*"([^"]+)"/);
const token = tokenMatch ? tokenMatch[1] : null;

const accountId = '3b9e60c8928099e72f2c6dc8d01d8300';
const namespaceId = '0edc2a27d1b742cb8d8c4449decb37f2';
const LIVE_BASE_URL = 'https://drop.atmr.workers.dev';

async function fetchKVMetrics() {
  const now = new Date();
  const startOfDay = new Date(now.toISOString().split('T')[0] + 'T00:00:00Z');
  
  const query = `
    query GetKVUsage($accountTag: string!, $datetimeStart: Time!, $datetimeEnd: Time!) {
      viewer {
        accounts(filter: { accountTag: $accountTag }) {
          kvOperationsAdaptiveGroups(
            filter: {
              datetime_geq: $datetimeStart
              datetime_leq: $datetimeEnd
              namespaceId: "${namespaceId}"
            }
            limit: 1000
          ) {
            dimensions {
              actionType
              namespaceId
            }
            sum {
              requests
            }
          }
        }
      }
    }
  `;

  const res = await fetch('https://api.cloudflare.com/client/v4/graphql', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${token}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      query,
      variables: {
        accountTag: accountId,
        datetimeStart: startOfDay.toISOString(),
        datetimeEnd: new Date(Date.now() + 60000).toISOString()
      }
    })
  });

  const json = await res.json();
  const groups = json?.data?.viewer?.accounts?.[0]?.kvOperationsAdaptiveGroups || [];
  
  const metrics = {
    read: 0,
    write: 0,
    delete: 0,
    list: 0,
    raw: groups
  };

  for (const g of groups) {
    const action = g.dimensions.actionType;
    const reqs = g.sum.requests || 0;
    if (metrics.hasOwnProperty(action)) {
      metrics[action] = reqs;
    }
  }

  return metrics;
}

function randomPin() {
  const chars = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  let pin = '';
  for (let i = 0; i < 4; i++) {
    pin += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return pin;
}

async function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// Single End-to-End Simulation Run
async function runSingleSimulation(runIndex, totalRuns) {
  const pin = randomPin();
  const fileId = `f_bench_${runIndex}_${Date.now()}`;
  const fileContent = `Benchmarking payload for run #${runIndex} on ${new Date().toISOString()} - zero list verification test`;
  const fileBase64 = Buffer.from(fileContent).toString('base64');
  
  const startTime = Date.now();
  const telemetry = {
    runIndex,
    pin,
    success: false,
    handshakeCompleted: false,
    durationMs: 0,
    errors: []
  };

  try {
    // 1. Sender: Create Drop
    const createRes = await fetch(`${LIVE_BASE_URL}/api/drop`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customPin: pin,
        text: `Live Benchmark Run #${runIndex}/${totalRuns} - ${pin}`,
        ttlSeconds: 600,
        files: [
          {
            id: fileId,
            name: `benchmark_data_${runIndex}.txt`,
            size: Buffer.byteLength(fileContent),
            type: 'text/plain',
            dataBase64: fileBase64
          }
        ]
      })
    });

    if (!createRes.ok) {
      throw new Error(`Failed to create drop: HTTP ${createRes.status} - ${await createRes.text()}`);
    }
    const createData = await createRes.json();
    if (!createData.success) {
      throw new Error(`Drop create API returned error: ${createData.error}`);
    }

    // 2. Receiver: Fetch Drop Metadata
    const getRes = await fetch(`${LIVE_BASE_URL}/api/drop/${pin}`);
    if (!getRes.ok) {
      throw new Error(`Receiver failed to fetch drop: HTTP ${getRes.status}`);
    }
    const getData = await getRes.json();
    if (!getData.success || !getData.drop) {
      throw new Error(`Receiver fetch metadata invalid: ${JSON.stringify(getData)}`);
    }

    // 3. WebRTC Signaling Handshake (Receiver initiates Offer -> Sender Answers)
    // 3a. Receiver sends Offer + 2 Trickled ICE Candidates (via 300ms batch)
    const offerSdp = `v=0\r\no=bench_rx_${runIndex} 12345 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\nc=IN IP4 127.0.0.1\r\n`;
    const rxOfferRes = await fetch(`${LIVE_BASE_URL}/api/webrtc/${pin}/signal`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: 'receiver',
        type: 'offer',
        payload: { sdp: offerSdp }
      })
    });
    if (!rxOfferRes.ok) throw new Error(`Receiver send offer failed: HTTP ${rxOfferRes.status}`);

    const rxCandidatesRes = await fetch(`${LIVE_BASE_URL}/api/webrtc/${pin}/signal`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: 'receiver',
        signals: [
          { type: 'candidate', payload: { candidate: `candidate:1 1 UDP 2130706431 192.168.1.${runIndex} 50000 typ host` } },
          { type: 'candidate', payload: { candidate: `candidate:2 1 UDP 1694498815 10.0.0.${runIndex} 50001 typ srflx` } }
        ]
      })
    });
    if (!rxCandidatesRes.ok) throw new Error(`Receiver send candidates failed: HTTP ${rxCandidatesRes.status}`);

    // 4. Sender Polls for Signals (reads to_sender mailbox)
    let senderReceivedOffer = false;
    let senderReceivedCandidates = 0;
    for (let poll = 0; poll < 6; poll++) {
      await sleep(350);
      const sPollRes = await fetch(`${LIVE_BASE_URL}/api/webrtc/${pin}/signal?for=sender`);
      if (sPollRes.ok) {
        const sData = await sPollRes.json();
        if (sData.signals && Array.isArray(sData.signals)) {
          for (const sig of sData.signals) {
            if (sig.type === 'offer') senderReceivedOffer = true;
            if (sig.type === 'candidate') senderReceivedCandidates++;
          }
        }
      }
      if (senderReceivedOffer && senderReceivedCandidates >= 2) break;
    }

    if (!senderReceivedOffer) {
      throw new Error(`Sender timed out waiting for Receiver offer in mailbox`);
    }

    // 5. Sender sends Answer + 2 Trickled ICE Candidates (via to_receiver mailbox)
    const answerSdp = `v=0\r\no=bench_tx_${runIndex} 67890 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\nc=IN IP4 127.0.0.1\r\n`;
    const txAnswerRes = await fetch(`${LIVE_BASE_URL}/api/webrtc/${pin}/signal`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: 'sender',
        type: 'answer',
        payload: { sdp: answerSdp }
      })
    });
    if (!txAnswerRes.ok) throw new Error(`Sender send answer failed: HTTP ${txAnswerRes.status}`);

    const txCandidatesRes = await fetch(`${LIVE_BASE_URL}/api/webrtc/${pin}/signal`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: 'sender',
        signals: [
          { type: 'candidate', payload: { candidate: `candidate:3 1 UDP 2130706431 192.168.1.200 50002 typ host` } },
          { type: 'candidate', payload: { candidate: `candidate:4 1 UDP 1694498815 10.0.0.200 50003 typ srflx` } }
        ]
      })
    });
    if (!txCandidatesRes.ok) throw new Error(`Sender send candidates failed: HTTP ${txCandidatesRes.status}`);

    // 6. Receiver Polls for Signals (reads to_receiver mailbox)
    let receiverReceivedAnswer = false;
    let receiverReceivedCandidates = 0;
    for (let poll = 0; poll < 6; poll++) {
      await sleep(350);
      const rPollRes = await fetch(`${LIVE_BASE_URL}/api/webrtc/${pin}/signal?for=receiver`);
      if (rPollRes.ok) {
        const rData = await rPollRes.json();
        if (rData.signals && Array.isArray(rData.signals)) {
          for (const sig of rData.signals) {
            if (sig.type === 'answer') receiverReceivedAnswer = true;
            if (sig.type === 'candidate') receiverReceivedCandidates++;
          }
        }
      }
      if (receiverReceivedAnswer && receiverReceivedCandidates >= 2) break;
    }

    if (!receiverReceivedAnswer) {
      throw new Error(`Receiver timed out waiting for Sender answer in mailbox`);
    }

    // 7. Receiver Streams / Downloads file attachment
    const downloadRes = await fetch(`${LIVE_BASE_URL}/api/file/${pin}/${fileId}?download=true`);
    if (!downloadRes.ok) {
      throw new Error(`Failed to download attached file: HTTP ${downloadRes.status}`);
    }
    const downloadedContent = await downloadRes.text();
    if (downloadedContent !== fileContent) {
      throw new Error(`Downloaded content mismatch! Expected length ${fileContent.length}, got ${downloadedContent.length}`);
    }

    telemetry.success = true;
    telemetry.handshakeCompleted = true;
  } catch (err) {
    telemetry.errors.push(err.message || String(err));
  } finally {
    telemetry.durationMs = Date.now() - startTime;
  }

  return telemetry;
}

async function main() {
  console.log('================================================================');
  console.log('📊 REAL-WORLD PRODUCTION KV LOAD TEST & MEASUREMENT RUNNER');
  console.log('Target: ' + LIVE_BASE_URL);
  console.log('Account ID: ' + accountId);
  console.log('KV Namespace: ' + namespaceId);
  console.log('================================================================\n');

  // STEP 1: Query Baseline Metrics from Cloudflare GraphQL
  console.log('📡 [Step 1/4] Fetching exact baseline metrics from Cloudflare GraphQL API...');
  const baseline = await fetchKVMetrics();
  console.log('Baseline KV Operation Counts (Today so far):');
  console.log(`  • Reads:   ${baseline.read}`);
  console.log(`  • Writes:  ${baseline.write}`);
  console.log(`  • Deletes: ${baseline.delete}`);
  console.log(`  • Lists:   ${baseline.list}`);
  console.log('----------------------------------------------------------------\n');

  // STEP 2: Execute 20+ End-to-End Simulation Runs Against Live Production
  const TOTAL_RUNS = 22;
  console.log(`🚀 [Step 2/4] Executing ${TOTAL_RUNS} full end-to-end drop transfers against LIVE production...`);
  console.log('   (Each run: Drop Create -> Metadata Fetch -> Full WebRTC Directional Handshake -> File Download)\n');

  const results = [];
  for (let i = 1; i <= TOTAL_RUNS; i++) {
    process.stdout.write(`  [${i}/${TOTAL_RUNS}] Running Drop #${i}... `);
    const res = await runSingleSimulation(i, TOTAL_RUNS);
    results.push(res);
    if (res.success) {
      console.log(`✅ Success (PIN: ${res.pin}, ${res.durationMs}ms)`);
    } else {
      console.log(`❌ Failed: ${res.errors.join('; ')}`);
    }
    // Realistic inter-drop pacing
    await sleep(250);
  }

  const successfulRuns = results.filter(r => r.success).length;
  console.log(`\n✨ Completed ${successfulRuns}/${TOTAL_RUNS} successful end-to-end production transfers.`);

  // STEP 3: Wait for Cloudflare GraphQL Metric Aggregation & Query Delta
  console.log('\n⏳ [Step 3/4] Waiting 60 seconds for Cloudflare GraphQL metric aggregation pipeline...');
  for (let sec = 60; sec > 0; sec -= 10) {
    process.stdout.write(`   Waiting ${sec}s remaining...\r`);
    await sleep(10000);
  }
  console.log('\n📡 Querying Cloudflare GraphQL API for post-test metrics...');
  
  // Double-poll GraphQL in case of slight edge reporting latency
  let postTest = await fetchKVMetrics();
  
  console.log('Post-Test KV Operation Counts:');
  console.log(`  • Reads:   ${postTest.read}`);
  console.log(`  • Writes:  ${postTest.write}`);
  console.log(`  • Deletes: ${postTest.delete}`);
  console.log(`  • Lists:   ${postTest.list}`);

  const delta = {
    read: Math.max(0, postTest.read - baseline.read),
    write: Math.max(0, postTest.write - baseline.write),
    delete: Math.max(0, postTest.delete - baseline.delete),
    list: Math.max(0, postTest.list - baseline.list)
  };

  console.log('\n📊 Measured Operational Delta for the Test Run:');
  console.log(`  • Delta Reads:   +${delta.read}`);
  console.log(`  • Delta Writes:  +${delta.write}`);
  console.log(`  • Delta Deletes: +${delta.delete}`);
  console.log(`  • Delta Lists:   +${delta.list}`);
  console.log('----------------------------------------------------------------\n');

  // STEP 4: Mathematical Analysis & Capacity Projections
  console.log('📈 [Step 4/4] Computing per-drop unit economics and free-tier capacity limits...\n');

  const runsCount = successfulRuns || TOTAL_RUNS;
  const avgPerDrop = {
    read: delta.read / runsCount,
    write: delta.write / runsCount,
    delete: delta.delete / runsCount,
    list: delta.list / runsCount
  };

  const FREE_TIER_LIMITS = {
    read: 100000,
    write: 1000,
    delete: 1000,
    list: 1000
  };

  const maxCapacity = {
    read: avgPerDrop.read > 0 ? Math.floor(FREE_TIER_LIMITS.read / avgPerDrop.read) : Infinity,
    write: avgPerDrop.write > 0 ? Math.floor(FREE_TIER_LIMITS.write / avgPerDrop.write) : Infinity,
    delete: avgPerDrop.delete > 0 ? Math.floor(FREE_TIER_LIMITS.delete / avgPerDrop.delete) : Infinity,
    list: avgPerDrop.list > 0 ? Math.floor(FREE_TIER_LIMITS.list / avgPerDrop.list) : Infinity
  };

  // Determine binding constraint
  let bindingConstraint = 'write';
  let minDrops = Infinity;
  for (const [op, cap] of Object.entries(maxCapacity)) {
    if (cap < minDrops) {
      minDrops = cap;
      bindingConstraint = op;
    }
  }

  const report = {
    baseline,
    postTest,
    delta,
    totalRuns: TOTAL_RUNS,
    successfulRuns,
    avgPerDrop,
    maxCapacity,
    bindingConstraint,
    safeDailyDropCapacity: minDrops,
    anyListOperationsTriggered: delta.list > 0,
    listOperationCount: delta.list,
    anomaliesOrBugs: results.filter(r => !r.success)
  };

  // Save report to disk for reference
  fs.writeFileSync(
    path.join(__dirname, 'kv_benchmark_report.json'),
    JSON.stringify(report, null, 2)
  );

  console.log('================ FINAL MEASURED BENCHMARK REPORT ================');
  console.log(`Average KV Operations Per Complete Drop Transfer:`);
  console.log(`  • Reads:   ${avgPerDrop.read.toFixed(2)} ops / drop`);
  console.log(`  • Writes:  ${avgPerDrop.write.toFixed(2)} ops / drop`);
  console.log(`  • Deletes: ${avgPerDrop.delete.toFixed(2)} ops / drop`);
  console.log(`  • Lists:   ${avgPerDrop.list.toFixed(2)} ops / drop`);
  console.log('');
  console.log(`Theoretical Maximum Daily Drop Capacity on Free Tier:`);
  console.log(`  • By Read Limit (100,000/day):   ${maxCapacity.read.toLocaleString()} drops/day`);
  console.log(`  • By Write Limit (1,000/day):    ${maxCapacity.write.toLocaleString()} drops/day`);
  console.log(`  • By Delete Limit (1,000/day):   ${maxCapacity.delete === Infinity ? 'Unlimited (0 manual deletes)' : maxCapacity.delete.toLocaleString() + ' drops/day'}`);
  console.log(`  • By List Limit (1,000/day):     ${maxCapacity.list === Infinity ? 'Unlimited (0 list operations)' : maxCapacity.list.toLocaleString() + ' drops/day'}`);
  console.log('');
  console.log(`🚨 Binding Constraint: [${bindingConstraint.toUpperCase()}]`);
  console.log(`🛡️ Safe Daily Capacity: ~${minDrops.toLocaleString()} drops / day`);
  console.log(`🔍 Did any test trigger a 'list' operation? ${delta.list > 0 ? 'YES (' + delta.list + ')' : 'NO (0)'}`);
  console.log('================================================================');
}

main().catch(console.error);
