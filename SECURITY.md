# ATMR Drop — Security Architecture & Threat Model

---

## 1. Client-Side Path-Jail & Symlink Security Policy

- **Target Directory Jailing**: In `sdk/atmr-drop-client.js`, both `downloadFile` and `downloadAllFiles` strictly enforce path-jailing against the canonical `targetDir`. Destination paths are verified using `assertInsideJail(targetDir, relPath)` and `isContained(parentDir, candidatePath)` to handle cross-platform casing differences.
- **Deepest-Existing Canonical Path Resolution**: Lexical resolution alone is insufficient to prevent symlink bypasses. The SDK implements `realpathOfDeepestExisting(candidate)`, walking upward until it finds the deepest existing filesystem component and verifying with `fs.realpath` that the real target does not escape the canonical jail prefix.
- **Atomic Open & Descriptor Verification**: In `safeOpenForWrite`, target files are opened with flags `O_WRONLY | O_CREAT | O_NOFOLLOW` (strictly omitting `O_TRUNC` at open time). Post-open verification executes `fstat` (`await handle.stat()`) directly on the descriptor to confirm it is a regular file and `stat.nlink === 1` (rejecting hard links). On Linux systems supporting `/proc/self/fd/<n>`, the opened descriptor's real path is re-verified before writing bytes. Truncation (`await handle.truncate(0)`) occurs ONLY after descriptor verification succeeds.
- **Platform Variance & Residual Risk**:
  - *Linux*: Full kernel-level protection via `O_NOFOLLOW`, `nlink` check, and `/proc/self/fd/<n>` descriptor verification.
  - *Windows (`win32`) & macOS*: `fs.constants.O_NOFOLLOW` evaluates to 0 on Windows. While directory junctions, parent-directory symlinks, and relative traversal attacks (`../`, `/etc/...`) are strictly blocked cross-platform by `realpathOfDeepestExisting`, the fallback parent-directory check occurs after `open`, meaning a local attacker on the receiving machine could attempt to swap the parent directory back between `open` and check. Protection is therefore best-effort on non-Linux hosts. Furthermore, replacement of the *final component* by a concurrent symlink swap could create an empty 0-byte file outside the jail, but because `O_TRUNC` is omitted at open time and verification aborts before writing or truncating, it cannot truncate or overwrite any existing file. Downloader applications on multi-tenant systems should ensure the destination directory is private and not writable by untrusted concurrent local processes.
- **Directory Traversal & Malformed Paths**: Manifest paths attempting relative traversal (e.g. `../../secret.env`), absolute root paths (`/etc/shadow`), embedded NUL bytes (`\0`), or empty path strings are unconditionally rejected before opening file descriptors or making network requests.

---

## 2. HTTP RFC 9110 / RFC 7233 Range & Multi-Range Policy

- **Single Source of Truth**: Range header parsing across all Worker endpoints is strictly delegated to `src/range.js` (`parseRangeHeader`), ensuring consistent RFC 9110 compliance.
- **Range Support**: ATMR Drop supports HTTP 206 Partial Content for both inline/single-chunk files and multi-chunk files (>24MB).
- **Supported Range Syntaxes**:
  - Closed ranges: `bytes=0-1048575` (exact byte slice)
  - Open-ended ranges: `bytes=500-` (from offset 500 to end of entity)
  - Suffix ranges: `bytes=-500` (last 500 bytes of entity)
  - Clamping: When `end >= totalSize`, the server clamps `end = totalSize - 1` per RFC 9110 §14.1.1 rather than rejecting with 416.
- **Zero-Length Entities**: Per RFC 9110 §14.1.1, zero-length representations are valid. When a Range header is requested against an entity with `totalSize === 0`, the server responds with HTTP `416 Range Not Satisfiable` and header `Content-Range: bytes */0`.
- **Multi-Range Policy**: As permitted by RFC 9110 §14.2, multi-range requests containing comma-separated byte ranges (e.g. `bytes=0-99,200-299`) are **rejected with HTTP 416 Range Not Satisfiable** with header `Content-Range: bytes */<totalSize>`. ATMR Drop does not generate `multipart/byteranges` payloads, enforcing single-range streaming for performance and memory predictability.
- **Authoritative Multi-Chunk Metadata & Store Consistency**:
  - At upload time, `handleUploadChunk` strictly enforces that all non-final chunks (`chunkIndex < chunkCount - 1`) are exactly `chunkSize` bytes (rejecting short or over-sized uploads with HTTP 400/413) and checks `X-Upload-Token` before writing chunks to Sanity CDN or recording D1 `file_chunks`.
  - When all chunks are uploaded, `handleCompleteFile` verifies every chunk length against `declaredChunks` and persists authoritative metadata (`total_size`, `chunk_size`, `chunk_count`, `finalized = 1`) in Cloudflare D1 `file_meta`.
  - At download time, `handleGetFile` verifies `finalized === 1` and `expectedTailLen = trueTotalSize - lastDeclaredChunk * chunkSize`, streaming with `Cache-Control: private, no-store` and requiring `X-Download-Token` (or `?dt=...`) on burn-after-reading drops.
  - Files `<= 128 KB` bypass Sanity round-trips cleanly and reside in D1 `file_chunks.inline_b64`.
- **Atomic Post-Finalization Immutability & Burn Lock**:
  - Unlike legacy KV, Cloudflare D1 enforces ACID conditional updates (`UPDATE drops SET burned = 1 WHERE code = ? AND burned = 0 RETURNING *`) and checks `finalized = 1` synchronously before committing chunk rows, blocking both concurrent multi-burn retrieval and post-finalization chunk mutation.

---

## 3. Rate-Limiting & Memory Eviction Tradeoffs

- **Sliding Window Protection**: 
  - Anonymous Drop Creation: Max 20 drops/minute per IP (`dropCreationLimiter`).
  - Brute-Force PIN Defense: Max 30 failed lookups/minute per IP (`pinFailureLimiter`).
  - Developer API Keys: Max 120 requests/minute per key (`apiKeyUsageLimiter`).
  - WebRTC Signal Mailboxes: Max 8 writes per mailbox (`signalWriteCounts`).
- **Memory Bounding via `evictOldest`**: In serverless worker isolates without persistent disk, maps are capped at 1,000–2,000 entries. When a map exceeds this cap during an attack burst, oldest entries are evicted via `evictOldest(map, cap)`. This trade-off prioritizes isolate memory stability over infinite rate-limit state retention.

---

## 4. Chunk Upload Hardening & Denial-of-Wallet Defenses

- **Strict Input Validation**:
  - Drop PINs: Must match `/^[A-Z0-9]{4}$/`.
  - File IDs: Must match `/^[A-Za-z0-9_-]{1,64}$/`.
  - Chunk Indices: Must be integers in range `0 <= chunkIndex < fileMeta.chunkCount`.
- **Pre-Buffering Content-Length Check**: Bodies advertising `Content-Length > 25MB` are rejected immediately with HTTP 413.
- **Streaming Hard-Cap**: To defend against lying `Content-Length` headers (e.g. advertising 100 bytes but streaming 30MB), the body reader counts incoming chunks and immediately calls `reader.cancel()` and returns HTTP 413 the instant accumulated bytes exceed 25MB, preventing V8 heap exhaustion (OOM).

---

## 5. Zero-Knowledge E2EE Scope & Burn-After-Reading Confidentiality

- **Scope of Zero-Knowledge Architecture**:
  - **In-Browser Web Transfers**: Zero-knowledge end-to-end encryption (E2EE) is implemented exclusively in the web client using the Web Crypto API (AES-GCM-256). Cryptographic keys are passed strictly in the URL hash fragment (`#k=...`). Because RFC 3986 specifies that URI fragments are never transmitted to HTTP servers, Cloudflare Workers edge servers have zero knowledge of the encryption key or plaintext payload.
  - **Direct REST API, CLI, and SDK Transfers**: Uploads initiated via the CLI, SDK, or direct REST API transmit data over HTTPS (TLS 1.3) directly to the edge. Unless client applications pre-encrypt files before calling the API/SDK, payloads are processed over TLS and persisted ephemerally in Cloudflare D1 (`<= 128 KB`) or Sanity Asset CDN (`atmr-drop` dataset) until expiry or burn. Integrators requiring zero-knowledge confidentiality in custom clients must perform local encryption prior to upload.
- **Atomic Burn-After-Read**: Retrieval of burn-after-reading drops executes an atomic SQLite `UPDATE ... WHERE burned = 0 RETURNING *` in Cloudflare D1 plus a single-use cryptographic `downloadToken` for attached file streams.
