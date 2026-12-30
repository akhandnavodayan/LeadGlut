export const EICAR_SIGNATURE: string;

export class UploadSecurityError extends Error {
  code: string;
  status: number;
  constructor(message: string, code?: string, status?: number);
}

export function resolveQuarantineDir(env?: Record<string, string | undefined>): string;

export function scanUploadBuffer(buffer: Buffer): { clean: true; findings: string[] };

export function quarantineAndScanUpload(params: {
  buffer: Buffer;
  env?: Record<string, string | undefined>;
  clamRunner?: (
    quarantineFilePath: string,
    buffer: Buffer,
  ) => Promise<{ clean: boolean }> | { clean: boolean };
}): Promise<{ clean: true; engine: string; quarantineCleaned: boolean }>;
