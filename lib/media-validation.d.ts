export const MAX_PROFILE_UPLOAD_BYTES: number;
export const MAX_POPUP_UPLOAD_BYTES: number;
export function sniffImageBuffer(buffer: Buffer): { ext: string; mime: string } | null;
export function validateUploadedImagePayload(
  input: string | Buffer,
  options?: { maxBytes?: number },
): {
  buffer: Buffer;
  mime: string;
  ext: string;
  bytes: number;
};
