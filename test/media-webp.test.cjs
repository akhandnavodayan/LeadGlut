"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const {
  compressImageToWebp,
  computeAspectFitDimensions,
  computeSquareCropBox,
} = require("../lib/image-compression");

test("computeAspectFitDimensions and computeSquareCropBox resize images accurately without upscaling", () => {
  assert.deepEqual(computeAspectFitDimensions(1920, 1080, 720, 420), { width: 720, height: 405 });
  assert.deepEqual(computeAspectFitDimensions(400, 1000, 720, 420), { width: 168, height: 420 });
  assert.deepEqual(computeAspectFitDimensions(320, 200, 720, 420), { width: 320, height: 200 });
  assert.deepEqual(computeSquareCropBox(800, 400), { sx: 200, sy: 0, sw: 400, sh: 400 });
});

test("compressImageToWebp produces WebP data URLs at target sizes for both square avatars and fit popup banners", async () => {
  const recordedDraws = [];
  const fakeCanvas = {
    width: 0,
    height: 0,
    getContext() {
      return {
        drawImage(img, sx, sy, sw, sh, dx, dy, dw, dh) {
          recordedDraws.push({ sx, sy, sw, sh, dx, dy, dw, dh, outW: fakeCanvas.width, outH: fakeCanvas.height });
        },
      };
    },
    toDataURL(mime, quality) {
      return `data:${mime};base64,fakeq${Math.round(quality * 100)}`;
    },
  };

  const avatarUrl = await compressImageToWebp(
    { type: "image/png", size: 500_000 },
    {
      mode: "square",
      size: 240,
      createCanvas: () => fakeCanvas,
      loadImage: async () => ({ naturalWidth: 1000, naturalHeight: 600 }),
    },
  );
  assert.ok(avatarUrl.startsWith("data:image/webp;base64,"));
  assert.equal(recordedDraws[0].outW, 240);
  assert.equal(recordedDraws[0].outH, 240);
  assert.equal(recordedDraws[0].sx, 200);

  const popupUrl = await compressImageToWebp(
    { type: "image/jpeg", size: 1_200_000 },
    {
      mode: "fit",
      maxWidth: 720,
      maxHeight: 420,
      createCanvas: () => fakeCanvas,
      loadImage: async () => ({ naturalWidth: 1600, naturalHeight: 900 }),
    },
  );
  assert.ok(popupUrl.startsWith("data:image/webp;base64,"));
  assert.equal(recordedDraws[1].outW, 720);
  assert.equal(recordedDraws[1].outH, 405);

  await assert.rejects(
    () => compressImageToWebp({ type: "image/png", size: 11 * 1024 * 1024 }),
    /smaller than 10 MB/,
  );
});

test("popup uploads use WebP compression and below-the-fold/modal images are lazy-loaded with dimensions", () => {
  const root = path.resolve(__dirname, "..");
  const adminSrc = fs.readFileSync(path.join(root, "app/admin/page.tsx"), "utf8");
  assert.match(adminSrc, /compressImageToWebp\(/);
  assert.ok(!adminSrc.includes("reader.readAsDataURL"), "Raw uncompressed FileReader readAsDataURL removed from admin popup upload");
  assert.match(adminSrc, /className="broadcast-preview-image"[\s\S]*loading="lazy"/);

  const dashSrc = fs.readFileSync(path.join(root, "components/DashboardClient.tsx"), "utf8");
  assert.match(dashSrc, /className="user-popup-image"[\s\S]*loading="lazy"/);
  assert.match(dashSrc, /alt="Live WhatsApp Web pairing QR code"[\s\S]*loading="lazy"/);
  assert.match(dashSrc, /alt=\{googleMessagesState === "google_auth"[\s\S]*loading="lazy"/);
  // Above-the-fold sidebar avatar stays eager (no loading="lazy" on sidebar switcher avatar)
  assert.match(dashSrc, /alt=\{`\$\{workspaceTitle\} picture`\}\s*\n\s*width=\{36\}\s*\n\s*height=\{36\}/);
});
