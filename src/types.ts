export interface FileEntry {
  id: string;
  name: string;
  path?: string; // Relative directory path for folder uploads
  size: number;
  type: string;
  kvKey?: string;
  chunkCount?: number;
  chunkSize?: number;
  inlineDataBase64?: string; // Zero-write inline storage for small files (<2MB)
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
}

export interface SystemStatusResponse {
  status: string;
  service: string;
  version: string;
  timestamp: number;
  cfColo?: string;
  features: {
    zeroKnowledgeE2EE: boolean;
    webRTCDataChannels: boolean;
    directionalMailboxes: boolean;
    resumableRangeRequests: boolean;
    zeroListKVArchitecture: boolean;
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
  ATMR_DROP_KV: KVNamespace;
  ATMR_DROP_R2?: R2Bucket;
  ASSETS?: Fetcher;
}
