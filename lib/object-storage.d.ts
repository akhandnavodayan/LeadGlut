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
export function putUploadedObject(params: {
  key: string;
  buffer: Buffer;
  mime: string;
  env?: Record<string, string | undefined>;
}): Promise<{ backend: "s3" | "external_fs"; storageKey: string; objectKey?: string; filePath?: string }>;
export function getShortLivedObjectUrl(
  storageKey: string,
  options?: { expiresInSec?: number; env?: Record<string, string | undefined> },
): Promise<string>;
export function readLocalStoredObject(
  storageKey: string,
  env?: Record<string, string | undefined>,
): { buffer: Buffer; mime: string } | null;
