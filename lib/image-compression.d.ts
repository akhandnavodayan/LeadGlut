export interface ImageCompressionOptions {
  mode?: "square" | "fit";
  size?: number;
  maxWidth?: number;
  maxHeight?: number;
  quality?: number;
  maxDataUrlLength?: number;
}

export function computeSquareCropBox(
  srcWidth: number,
  srcHeight: number,
): { sx: number; sy: number; sw: number; sh: number };

export function computeAspectFitDimensions(
  srcWidth: number,
  srcHeight: number,
  maxWidth?: number,
  maxHeight?: number,
): { width: number; height: number };

export function compressImageToWebp(
  file: File,
  options?: ImageCompressionOptions,
): Promise<string>;
