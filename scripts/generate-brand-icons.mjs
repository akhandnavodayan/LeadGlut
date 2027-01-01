#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, "../public");

// Exact brand colors matching public/icon.svg
const BG = [15, 23, 42]; // #0f172a
const WHITE = [255, 255, 255]; // #ffffff
const GREEN = [34, 197, 94]; // #22c55e

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i];
    for (let k = 0; k < 8; k += 1) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const tag = Buffer.from(type, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([tag, data])), 0);
  return Buffer.concat([len, tag, data, crc]);
}

function encodePng(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * stride] = 0; // filter None
    rgba.copy(raw, y * stride + 1, y * width * 4, (y + 1) * width * 4);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    sig,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function insideRoundedRect(x, y, size, rx) {
  const r = rx;
  if (x < 0 || y < 0 || x > size || y > size) return false;
  const dx = Math.max(r - x, 0, x - (size - r));
  const dy = Math.max(r - y, 0, y - (size - r));
  return dx * dx + dy * dy <= r * r;
}

// Render at 8x8 subpixel supersampling in exact 128x128 icon.svg geometry
export function renderBrandIconPng(targetSize) {
  const ss = targetSize <= 64 ? 12 : 8;
  const rgba = Buffer.alloc(targetSize * targetSize * 4);
  const invSamples = 1 / (ss * ss);

  for (let py = 0; py < targetSize; py += 1) {
    for (let px = 0; px < targetSize; px += 1) {
      let rAcc = 0;
      let gAcc = 0;
      let bAcc = 0;
      let aAcc = 0;

      for (let sy = 0; sy < ss; sy += 1) {
        const y = ((py + (sy + 0.5) / ss) / targetSize) * 128;
        for (let sx = 0; sx < ss; sx += 1) {
          const x = ((px + (sx + 0.5) / ss) / targetSize) * 128;

          if (!insideRoundedRect(x, y, 128, 28)) {
            continue;
          }
          aAcc += 1;
          const inL =
            (x >= 36 && x <= 54 && y >= 34 && y <= 94) ||
            (x >= 36 && x <= 92 && y >= 78 && y <= 94);
          if (inL) {
            rAcc += WHITE[0];
            gAcc += WHITE[1];
            bAcc += WHITE[2];
            continue;
          }
          const dcx = x - 86;
          const dcy = y - 42;
          if (dcx * dcx + dcy * dcy <= 100) {
            rAcc += GREEN[0];
            gAcc += GREEN[1];
            bAcc += GREEN[2];
          } else {
            rAcc += BG[0];
            gAcc += BG[1];
            bAcc += BG[2];
          }
        }
      }

      const idx = (py * targetSize + px) * 4;
      const alpha = aAcc * invSamples;
      if (alpha > 0) {
        // Straight RGBA: divide accumulated premultiplied RGB by active sample count
        rgba[idx] = Math.round(rAcc / aAcc);
        rgba[idx + 1] = Math.round(gAcc / aAcc);
        rgba[idx + 2] = Math.round(bAcc / aAcc);
        rgba[idx + 3] = Math.round(alpha * 255);
      }
    }
  }
  return encodePng(targetSize, targetSize, rgba);
}

export function encodeMultiSizeIco(entries) {
  const count = entries.length;
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // icon type
  header.writeUInt16LE(count, 4);

  const dir = Buffer.alloc(count * 16);
  let offset = 6 + count * 16;

  entries.forEach(({ size, png }, i) => {
    const base = i * 16;
    dir[base] = size >= 256 ? 0 : size;
    dir[base + 1] = size >= 256 ? 0 : size;
    dir[base + 2] = 0; // palette
    dir[base + 3] = 0; // reserved
    dir.writeUInt16LE(1, base + 4); // planes
    dir.writeUInt16LE(32, base + 6); // bpp
    dir.writeUInt32LE(png.length, base + 8);
    dir.writeUInt32LE(offset, base + 12);
    offset += png.length;
  });

  return Buffer.concat([header, dir, ...entries.map((e) => e.png)]);
}

const targets = [
  { file: "logo.png", size: 512 },
  { file: "icon-512.png", size: 512 },
  { file: "icon-192.png", size: 192 },
  { file: "icon-96.png", size: 96 },
  { file: "icon-48.png", size: 48 },
];

for (const { file, size } of targets) {
  const outPath = path.join(PUBLIC_DIR, file);
  const png = renderBrandIconPng(size);
  fs.writeFileSync(outPath, png);
  console.log(`wrote ${file} (${size}x${size}, ${png.length} bytes)`);
}

const icoEntries = [16, 32, 48].map((size) => ({
  size,
  png: renderBrandIconPng(size),
}));
const icoBuf = encodeMultiSizeIco(icoEntries);
fs.writeFileSync(path.join(PUBLIC_DIR, "favicon.ico"), icoBuf);
console.log(`wrote favicon.ico (16/32/48, ${icoBuf.length} bytes)`);
