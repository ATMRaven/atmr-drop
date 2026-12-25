'use strict';

/**
 * Parse a single-range HTTP Range header per RFC 9110 §14.1.1 / RFC 7233.
 * Returns { start, end } inclusive, or null if unsatisfiable / unsupported.
 * Multi-range (comma) is intentionally unsupported -> null (caller emits 416).
 *
 * @param {string | null | undefined} rangeHeader
 * @param {number} totalSize
 * @returns {{ start: number, end: number } | null}
 */
function parseRangeHeader(rangeHeader, totalSize) {
  if (typeof rangeHeader !== 'string') return null;
  if (!Number.isSafeInteger(totalSize) || totalSize < 0) return null;

  const trimmed = rangeHeader.trim();
  if (trimmed.includes(',')) return null; // multi-range unsupported by policy

  const match = trimmed.match(/^bytes=(\d*)-(\d*)$/);
  if (!match) return null;

  const hasStart = match[1] !== '';
  const hasEnd = match[2] !== '';
  if (!hasStart && !hasEnd) return null; // "bytes=-" is invalid

  // Zero-length entity: every range is unsatisfiable, but the header itself
  // is well-formed. Return null so the caller emits 416 with Content-Range: bytes */0.
  if (totalSize === 0) return null;

  let start, end;

  if (!hasStart) {
    // Suffix range: bytes=-N  -> last N bytes
    const suffixLen = Number(match[2]);
    if (!Number.isSafeInteger(suffixLen) || suffixLen <= 0) return null;
    if (suffixLen >= totalSize) {
      start = 0;
      end = totalSize - 1;
    } else {
      start = totalSize - suffixLen;
      end = totalSize - 1;
    }
  } else {
    start = Number(match[1]);
    if (!Number.isSafeInteger(start) || start < 0) return null;
    if (!hasEnd) {
      end = totalSize - 1;
    } else {
      end = Number(match[2]);
      if (!Number.isSafeInteger(end) || end < 0) return null;
    }
  }

  if (start >= totalSize) return null;   // 416
  if (end >= totalSize) end = totalSize - 1; // clamp per RFC 9110 §14.1.1
  if (end < start) return null;          // 416

  return { start, end };
}

module.exports = { parseRangeHeader };
