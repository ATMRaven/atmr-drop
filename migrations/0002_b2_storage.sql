-- ATMR Drop v2.7.0 — Backblaze B2 Direct Presigned S3 Storage Columns
ALTER TABLE file_chunks ADD COLUMN storage_provider TEXT NOT NULL DEFAULT 'sanity';
ALTER TABLE file_chunks ADD COLUMN b2_key TEXT;
