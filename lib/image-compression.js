"use strict";

function computeSquareCropBox(srcWidth, srcHeight) {
  const safeW = Math.max(1, Math.round(Number(srcWidth) || 240));
  const safeH = Math.max(1, Math.round(Number(srcHeight) || 240));
  const sourceSize = Math.min(safeW, safeH);
  const sx = Math.max(0, (safeW - sourceSize) / 2);
  const sy = Math.max(0, (safeH - sourceSize) / 2);
  return { sx, sy, sw: sourceSize, sh: sourceSize };
}

function computeAspectFitDimensions(srcWidth, srcHeight, maxWidth = 720, maxHeight = 420) {
  const safeW = Math.max(1, Math.round(Number(srcWidth) || maxWidth));
  const safeH = Math.max(1, Math.round(Number(srcHeight) || maxHeight));
  const scale = Math.min(1, maxWidth / safeW, maxHeight / safeH);
  return {
    width: Math.max(1, Math.round(safeW * scale)),
    height: Math.max(1, Math.round(safeH * scale)),
  };
}

/**
 * Resizes and compresses a browser File into WebP at its rendered display dimensions.
 */
async function compressImageToWebp(file, options = {}) {
  const mode = options.mode === "square" ? "square" : "fit";
  const targetSize = Math.max(64, Math.round(Number(options.size || 240)));
  const maxWidth = Math.max(64, Math.round(Number(options.maxWidth || 720)));
  const maxHeight = Math.max(64, Math.round(Number(options.maxHeight || 420)));
  const quality = Math.max(0.4, Math.min(0.95, Number(options.quality ?? 0.84)));
  const maxDataUrlLength = Math.max(50_000, Number(options.maxDataUrlLength || 450_000));

  if (!file || typeof file.type !== "string" || !file.type.startsWith("image/")) {
    throw new Error("Please select an image file (PNG, JPEG, or WebP).");
  }
  if (Number(file.size || 0) > 10 * 1024 * 1024) {
    throw new Error("Please choose an image smaller than 10 MB.");
  }

  const createCanvas =
    typeof options.createCanvas === "function"
      ? options.createCanvas
      : () => document.createElement("canvas");
  const loadImage =
    typeof options.loadImage === "function"
      ? options.loadImage
      : async (inputFile) => {
          const objectUrl = URL.createObjectURL(inputFile);
          try {
            return await new Promise((resolve, reject) => {
              const element = new Image();
              element.onload = () => resolve(element);
              element.onerror = () => reject(new Error("Could not read this image file."));
              element.src = objectUrl;
            });
          } finally {
            URL.revokeObjectURL(objectUrl);
          }
        };

  const img = await loadImage(file);
  const srcW = Number(img.naturalWidth || img.width || targetSize);
  const srcH = Number(img.naturalHeight || img.height || targetSize);

  const canvas = createCanvas();
  const context = canvas.getContext("2d");
  if (!context) {
    throw new Error("Image processing is unavailable in this browser.");
  }

  if (mode === "square") {
    const crop = computeSquareCropBox(srcW, srcH);
    canvas.width = targetSize;
    canvas.height = targetSize;
    context.drawImage(img, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, targetSize, targetSize);
  } else {
    const dims = computeAspectFitDimensions(srcW, srcH, maxWidth, maxHeight);
    canvas.width = dims.width;
    canvas.height = dims.height;
    context.drawImage(img, 0, 0, srcW, srcH, 0, 0, dims.width, dims.height);
  }

  let webp = canvas.toDataURL("image/webp", quality);
  if (webp.startsWith("data:image/webp")) {
    if (webp.length > maxDataUrlLength) {
      const compactWebp = canvas.toDataURL("image/webp", Math.max(0.55, quality - 0.16));
      if (compactWebp.startsWith("data:image/webp")) {
        webp = compactWebp;
      }
    }
    return webp;
  }

  return canvas.toDataURL("image/jpeg", Math.min(0.86, quality));
}

module.exports = {
  compressImageToWebp,
  computeAspectFitDimensions,
  computeSquareCropBox,
};
