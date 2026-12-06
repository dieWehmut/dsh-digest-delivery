export interface DigestItem {
  title: string;
  source: string;
  publishedAt: string | Date;
  summary: string;
  url: string;
  body?: string;
  extraFields?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface Digest {
  title: string;
  source: string;
  generatedAt: string | Date;
  items: DigestItem[];
  [key: string]: unknown;
}

export interface DeliveryTarget {
  endpoint: string;
  /** Explicitly allow remote hosts and HTTPS endpoints; defaults to false (loopback HTTP only). */
  allowRemote?: boolean;
  token?: string;
  groupId?: string | number;
  userId?: string | number;
  timeoutMs?: number;
  /** Total attempts including the first request; defaults to 3. */
  maxAttempts?: number;
  /** Initial exponential retry delay; defaults to 200 ms. Set to 0 for no intentional delay. */
  retryDelayMs?: number;
  transport?: DigestTransport;
  maxResponseBytes?: number;
}

export interface DeliveryOptions extends DeliveryTarget {
  mode: 'text' | 'pdf';
  pdf?: Buffer;
  filename?: string;
  fontPath?: string;
  maxChars?: number;
}

export interface TransportRequest {
  url: string;
  action: 'send_group_msg' | 'send_private_msg' | 'upload_group_file' | 'upload_private_file';
  params: Record<string, unknown>;
  headers: Record<string, string>;
  body: string;
  timeoutMs: number;
  signal: AbortSignal;
  attempt: number;
  maxAttempts: number;
}

export type DigestTransport = (request: TransportRequest, init: RequestInit) => Promise<Response> | Response;

export interface DeliveryResult {
  ok: true;
  mode: 'text' | 'pdf';
  action: TransportRequest['action'];
  target: 'group' | 'private';
  groupId?: string | number;
  userId?: string | number;
  filename?: string;
  retcode: number;
  data: unknown;
  attempts: number;
  /** Only synchronous, non-null result data resolves as confirmed. */
  confirmation: 'confirmed';
}

export class DeliveryError extends Error {
  code: string;
  action?: TransportRequest['action'];
  details?: Record<string, unknown>;
}

export const DEFAULT_MAX_CHARS: number;
export const DEFAULT_FONT_PATH: string;
export const DEFAULT_TIMEOUT_MS: number;
export const DEFAULT_MAX_RESPONSE_BYTES: number;
export const DEFAULT_MAX_ATTEMPTS: number;
export const DEFAULT_RETRY_DELAY_MS: number;
export function formatDigestText(digest: Digest, options?: { maxChars?: number }): string;
export function renderPdfBuffer(digest: Digest, options?: { fontPath?: string }): Promise<Buffer>;
export function createDigestPdf(digest: Digest, options: { outputPath: string; fontPath?: string }): Promise<Buffer>;
export function encodeBase64FileUri(pdf: Buffer): string;
export function decodeBase64FileUri(uri: string, options?: { requirePdf?: boolean }): Buffer;
export function deliverDigest(digest: Digest, options: DeliveryOptions): Promise<DeliveryResult>;
