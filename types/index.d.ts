export interface DigestItem {
  title: string;
  source: string;
  /** Optional: missing, null or blank renders the explicit placeholder instead of a fabricated time. */
  publishedAt?: string | Date | null;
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
  mode: 'text' | 'pdf' | 'image';
  pdf?: Buffer;
  filename?: string;
  fontPath?: string;
  maxChars?: number;
  /** Image mode only: the PNG / JPEG / GIF / WebP bytes to send. Never fetched from a URL. */
  image?: Buffer;
  /** Image mode only: defaults to 'digest-cover.jpg'; [A-Za-z0-9._-], at most 100 characters. */
  imageFilename?: string;
  /** Image mode only: optional accompanying text; omitted or empty sends the image alone. */
  imageText?: string;
  /** Image mode only: 'separate' (default) sends text then image; 'attached' sends one message. */
  imageTextMode?: 'separate' | 'attached';
  /** Image mode only: largest accepted image Buffer; defaults to DEFAULT_MAX_IMAGE_BYTES. */
  maxImageBytes?: number;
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

/**
 * Image mode result. `ok: false` only occurs in 'separate' mode when the text step succeeded and the
 * image step failed: the text is already on the wire, so callers must not resend it.
 */
export interface ImageDeliveryResult {
  ok: boolean;
  mode: 'image';
  action: TransportRequest['action'];
  target: 'group' | 'private';
  groupId?: string | number;
  userId?: string | number;
  filename: string;
  retcode: number | null;
  data: unknown;
  attempts: number;
  confirmation: 'confirmed' | 'failed';
  /** Whether the accompanying text message was sent successfully. */
  textSent: boolean;
  /** Present when ok is false: the image step's DeliveryError code, message, and details. */
  error?: { code: string; message: string; details?: Record<string, unknown> };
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
export const DEFAULT_MAX_IMAGE_BYTES: number;
export function formatDigestText(digest: Digest, options?: { maxChars?: number }): string;
export function renderPdfBuffer(digest: Digest, options?: { fontPath?: string }): Promise<Buffer>;
export function createDigestPdf(digest: Digest, options: { outputPath: string; fontPath?: string }): Promise<Buffer>;
export function encodeBase64FileUri(pdf: Buffer): string;
export function decodeBase64FileUri(uri: string, options?: { requirePdf?: boolean }): Buffer;
export function deliverDigest(digest: Digest, options: DeliveryOptions & { mode: 'text' | 'pdf' }): Promise<DeliveryResult>;
export function deliverDigest(digest: Digest, options: DeliveryOptions & { mode: 'image' }): Promise<ImageDeliveryResult>;
export function deliverDigest(digest: Digest, options: DeliveryOptions): Promise<DeliveryResult | ImageDeliveryResult>;
