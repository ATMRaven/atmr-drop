export interface FileEntry {
  id: string;
  name: string;
  path?: string; // Relative directory path for folder uploads
  size: number;
  type: string;
  chunkCount?: number;
  chunkSize?: number;
  e2eeMode?: 'single' | 'chunked-v2';
  inlineDataBase64?: string; // Stripped from public API responses
  storageBackend?: 'd1-inline' | 'sanity-cdn' | 'b2-direct';
  compressed?: string; // Optional compression algorithm e.g. 'gzip'
}

export interface DropMetadata {
  code: string;
  createdAt: number;
  expiresAt: number;
  ttlSeconds: number;
  burnAfterRead: boolean;
  retrievedCount: number;
  pickedUp?: boolean;
  pickedUpAt?: number;
  burned?: boolean;
  burnAt?: number;
  text?: string;
  textType?: string;
  isEncrypted?: boolean; // Zero-knowledge E2EE flag
  files: FileEntry[];
  creator: string;
  etag?: string;
  uploadTokenHash?: string; // SHA-256 hex of upload token for write auth
  storageId: string; // Mandatory 128-bit unguessable storage namespace preventing chunk collision on code reuse
  downloadTokenHash?: string; // SHA-256 hex of download token issued on burn-after-read retrieval
}

export interface ApiKeyRecord {
  keyHash: string;
  keyPrefix: string;
  name: string;
  createdAt: number;
  expiresAt?: number | null;
  tier: 'developer' | 'standard' | 'unlimited';
  rateLimit: number;
  totalRequests: number;
  lastUsedAt?: number | null;
  permissions: string[];
}

export interface SystemStatusResponse {
  status: string;
  service: string;
  version: string;
  timestamp: number;
  cfColo?: string;
  storageArchitecture: {
    metadataDatabase: string;
    binaryStorage: string;
    sanityConfigured: boolean;
    b2Configured?: boolean;
    d1Configured: boolean;
  };
  features: {
    zeroKnowledgeE2EE: boolean;
    chunkedE2EEv2: boolean;
    webRTCDataChannels: boolean;
    directionalMailboxes: boolean;
    resumableRangeRequests: boolean;
    acidD1Transactions: boolean;
    sanityBackboneStreaming: boolean;
    deltaSignaling: boolean;
    bruteForceProtection: boolean;
    zeroKvHashDrops?: boolean;
    clientGzipStreaming?: boolean;
  };
  limits: {
    maxDropTtlSeconds: number;
    minDropTtlSeconds: number;
    maxFilesPerDrop: number;
    maxTextPayloadBytes: number;
    chunkSizeBytes: number;
    d1InlineThresholdBytes: number;
  };
}

export interface CreateDropRequest {
  customPin?: string;
  text?: string;
  textType?: string;
  ttlSeconds?: number;
  burnAfterRead?: boolean;
  isEncrypted?: boolean;
  files?: Array<{
    id?: string;
    name: string;
    path?: string;
    type: string;
    size: number;
    chunkCount?: number;
    chunkSize?: number;
    e2eeMode?: 'single' | 'chunked-v2';
    dataBase64?: string;
    inlineDataBase64?: string;
    compressed?: string;
  }>;
}

export interface WebRTCSignal {
  id?: string;
  from: 'sender' | 'receiver';
  type: 'offer' | 'answer' | 'candidate' | 'ready';
  payload: any;
  timestamp: number;
}

export interface Env {
  DB: D1Database;
  ASSETS?: Fetcher;
  GITHUB_TOKEN?: string;
  SANITY_API_TOKEN?: string;
  SANITY_PROJECT_ID?: string;
  SANITY_DATASET?: string;
  B2_ENDPOINT?: string;
  B2_REGION?: string;
  B2_BUCKET?: string;
  B2_KEY_ID?: string;
  B2_APP_KEY?: string;
  APK_DEPLOY_KEY?: string;
}
