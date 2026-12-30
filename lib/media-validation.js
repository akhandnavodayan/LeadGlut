"use strict";

const { scanUploadBuffer } = require("./upload-scanner");

const MAX_PROFILE_UPLOAD_BYTES = 250 * 1024; // 250 KB
const MAX_POPUP_UPLOAD_BYTES = 700 * 1024; // 700 KB

const MAGIC_SIGNATURES = [
  {
    ext: "png",
    mime: "image/png",
    matches: (buf) =>
      buf.length >= 8 &&
      buf[0] === 0x89 &&
      buf[1] === 0x50 &&
      buf[2] === 0x4e &&
      buf[3] === 0x47 &&
      buf[4] === 0x0d &&
      buf[5] === 0x0a &&
      buf[6] === 0x1a &&
      buf[7] === 0x0a,
  },
  {
    ext: "jpg",
    mime: "image/jpeg",
    matches: (buf) => buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff,
  },
  {
    ext: "webp",
    mime: "image/webp",
    matches: (buf) =>
      buf.length >= 12 &&
      buf.subarray(0, 4).toString("ascii") === "RIFF" &&
      buf.subarray(8, 12).toString("ascii") === "WEBP",
  },
  {
    ext: "gif",
    mime: "image/gif",
    matches: (buf) => {
      if (buf.length < 6) return false;
      const head = buf.subarray(0, 6).toString("ascii");
      return head === "GIF87a" || head === "GIF89a";
    },
  },
];

function sniffImageBuffer(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 6) return null;
  for (const sig of MAGIC_SIGNATURES) {
    if (sig.matches(buffer)) {
      return { ext: sig.ext, mime: sig.mime };
    }
  }
  return null;
}

/**
 * Decodes an uploaded base64 data URL (or raw Buffer), ignores caller-claimed MIME headers/extensions,
 * and validates real binary magic headers + byte size limits.
 */
function validateUploadedImagePayload(input, options = {}) {
  const maxBytes = Math.max(1024, Number(options.maxBytes || MAX_PROFILE_UPLOAD_BYTES));

  let buffer;
  if (Buffer.isBuffer(input)) {
    buffer = input;
  } else if (typeof input === "string") {
    const trimmed = input.trim();
    const commaIdx = trimmed.indexOf(",");
    const base64Part = trimmed.startsWith("data:") && commaIdx > 0
      ? trimmed.slice(commaIdx + 1)
      : trimmed;
    if (!base64Part || base64Part.length > Math.ceil(maxBytes * 1.45) || !/^[A-Za-z0-9+/=\s]+$/.test(base64Part)) {
      throw new Error(`Uploaded image must be valid PNG, JPEG, WebP, or GIF under ${Math.round(maxBytes / 1024)} KB.`);
    }
    buffer = Buffer.from(base64Part, "base64");
  } else {
    throw new Error("Invalid uploaded image format.");
  }

  if (!buffer.length || buffer.length > maxBytes) {
    throw new Error(`Uploaded image exceeds maximum allowed size (${Math.round(maxBytes / 1024)} KB).`);
  }

  const detected = sniffImageBuffer(buffer);
  if (!detected) {
    throw new Error("File contents do not match an allowed image format (PNG, JPEG, WebP, or GIF).");
  }

  scanUploadBuffer(buffer);

  return {
    buffer,
    mime: detected.mime,
    ext: detected.ext,
    bytes: buffer.length,
  };
}

module.exports = {
  MAX_POPUP_UPLOAD_BYTES,
  MAX_PROFILE_UPLOAD_BYTES,
  sniffImageBuffer,
  validateUploadedImagePayload,
};
