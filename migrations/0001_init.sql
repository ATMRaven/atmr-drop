-- ATMR Drop v2.1.0 — Cloudflare D1 + Sanity CDN Backbone Schema

CREATE TABLE IF NOT EXISTS drops (
  code TEXT PRIMARY KEY,
  storage_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  ttl_seconds INTEGER NOT NULL,
  burn_after_read INTEGER NOT NULL DEFAULT 0,
  retrieved_count INTEGER NOT NULL DEFAULT 0,
  picked_up_at INTEGER,
  burned INTEGER NOT NULL DEFAULT 0,
  burn_at INTEGER,
  text TEXT,
  text_type TEXT NOT NULL DEFAULT 'plain',
  is_encrypted INTEGER NOT NULL DEFAULT 0,
  creator TEXT NOT NULL DEFAULT 'atmr',
  upload_token_hash TEXT NOT NULL,
  download_token_hash TEXT,
  files_json TEXT NOT NULL DEFAULT '[]'
);

CREATE INDEX IF NOT EXISTS idx_drops_expires_at ON drops(expires_at);
CREATE INDEX IF NOT EXISTS idx_drops_burn_at ON drops(burned, burn_at);

CREATE TABLE IF NOT EXISTS file_chunks (
  storage_id TEXT NOT NULL,
  file_id TEXT NOT NULL,
  chunk_index INTEGER NOT NULL,
  size INTEGER NOT NULL,
  sanity_asset_id TEXT,
  sanity_url TEXT,
  inline_b64 TEXT,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (storage_id, file_id, chunk_index)
);

CREATE INDEX IF NOT EXISTS idx_file_chunks_expires_at ON file_chunks(expires_at);

CREATE TABLE IF NOT EXISTS file_meta (
  storage_id TEXT NOT NULL,
  file_id TEXT NOT NULL,
  total_size INTEGER NOT NULL,
  chunk_size INTEGER NOT NULL,
  chunk_count INTEGER NOT NULL,
  finalized INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (storage_id, file_id)
);

CREATE TABLE IF NOT EXISTS api_keys (
  key_hash TEXT PRIMARY KEY,
  key_prefix TEXT NOT NULL,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER,
  tier TEXT NOT NULL DEFAULT 'developer',
  rate_limit INTEGER NOT NULL DEFAULT 120,
  total_requests INTEGER NOT NULL DEFAULT 0,
  last_used_at INTEGER,
  permissions_json TEXT NOT NULL DEFAULT '["drop:create","drop:read","drop:delete","drop:upload"]'
);

CREATE TABLE IF NOT EXISTS webrtc_signals (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL,
  target_peer TEXT NOT NULL,
  from_peer TEXT NOT NULL,
  type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  timestamp INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_webrtc_lookup ON webrtc_signals(code, target_peer, timestamp);
CREATE INDEX IF NOT EXISTS idx_webrtc_expires ON webrtc_signals(expires_at);

CREATE TABLE IF NOT EXISTS dl_links (
  slug TEXT PRIMARY KEY,
  config_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS app_releases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  version TEXT NOT NULL,
  size INTEGER NOT NULL,
  notes TEXT,
  sanity_asset_id TEXT NOT NULL,
  sanity_url TEXT NOT NULL,
  sha256 TEXT,
  uploaded_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS daily_quota (
  date TEXT PRIMARY KEY,
  rows_written INTEGER NOT NULL DEFAULT 0,
  rows_read INTEGER NOT NULL DEFAULT 0,
  sanity_uploads INTEGER NOT NULL DEFAULT 0,
  sanity_bytes_stored INTEGER NOT NULL DEFAULT 0,
  sanity_deletes INTEGER NOT NULL DEFAULT 0
);
