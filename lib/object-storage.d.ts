export function resolveUploadStorageRoot(env?: Record<string, string | undefined>): string;
export function sanitizeStorageKey(rawKey: string): string;
export function createSignedMediaUrl(
  storageKey: string,
  options?: { expiresInSec?: number; env?: Record<string, string | undefined>; nowSec?: number },
): string;
export function verifySignedMediaParams(
  storageKey: string,
  expRaw: unknown,
  sigRaw: unknown,
  options?: { env?: Record<string, string | undefined>; nowSec?: number },
): boolean;
export function resolveS3UploadConfig(env?: Record<string, string | undefined>): {
  bucket: string;
  prefix: string;
  region: string;
  endpoint?: string;
} | null;
export function putUploadedObject(params: {
  key: string;
  buffer: Buffer;
  mime: string;
  env?: Record<string, string | undefined>;
  client?: unknown;
}): Promise<{ backend: "s3" | "external_fs"; storageKey: string; objectKey?: string; filePath?: string }>;
export function getShortLivedObjectUrl(
  storageKey: string,
  options?: { expiresInSec?: number; env?: Record<string, string | undefined>; client?: unknown; signUrl?: unknown },
): Promise<string>;
export function readLocalStoredObject(
  storageKey: string,
  env?: Record<string, string | undefined>,
): { buffer: Buffer; mime: string } | null;
