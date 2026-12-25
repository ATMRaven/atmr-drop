# ATMR Drop — Deployment Architecture & Edge Concurrency Topology

> **Deployment Platform**: Cloudflare Workers (Edge Serverless Environment)  
> **Storage Primitives**: Cloudflare D1 (`DB`), Sanity Asset CDN (`atmr-drop` dataset), Assets Binding (`ASSETS`)  
> **Runtime Flag**: `nodejs_compat`  

---

## 1. Edge Worker Topology & Atomic D1 Concurrency Guarantees

Cloudflare Workers execute across 300+ edge data centers worldwide while routing structured drop state to Cloudflare D1 and streaming large binary chunks directly to Sanity CDN:

1. **Atomic Single-Use Burn & SQL Transactions**:
   - Burn-after-reading executes an atomic D1 `UPDATE drops SET burned = 1, burn_at = ? WHERE code = ? AND burned = 0 AND expires_at > ? RETURNING *` statement.
   - Multi-chunk completion verifies every uploaded Sanity asset chunk length inside D1 `file_meta` before allowing reads.
   - Isolate mutexes (`withMailboxLock`, `withCodeLock`) serialize trickle ICE WebRTC signaling bursts sequentially.

2. **Hybrid Storage Architecture (Free Tier Zero-Cost)**:
   - **Cloudflare D1**: Metadata, API keys (SHA-256 hashed), WebRTC signaling, rate-limit tracking, and small inline files (`<= 128 KB`), providing 100,000 free row writes/day and 5,000,000 free row reads/day.
   - **Sanity CDN (`atmr-drop` dataset)**: Streaming proxy (`ReadableStream`) uploads chunks up to 24 MiB (`100 GB` storage / `100 GB/mo` bandwidth free tier) with native HTTP 206 byte-range forwarding on reads.
   - **Cron Reaper (`*/15 * * * *`)**: Automatically purges expired D1 records and batch-deletes corresponding Sanity assets via Sanity mutation API.

3. **Edge Header Privacy Shield**:
   - Every `/api/file/:code/:fileId` response sets `Cache-Control: private, no-store` and never writes decrypted/streamed user payloads to public Cloudflare Edge Cache (`caches.default`).
