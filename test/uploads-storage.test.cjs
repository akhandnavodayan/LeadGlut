const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  MAX_PROFILE_UPLOAD_BYTES,
  sniffImageBuffer,
  validateUploadedImagePayload,
} = require("../lib/media-validation");
const {
  putUploadedObject,
  readLocalStoredObject,
  resolveUploadStorageRoot,
} = require("../lib/object-storage");

const PNG_HEADER_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);

test("upload validator inspects binary magic headers and ignores spoofed MIME strings", () => {
  const validDataUrl = `data:image/png;base64,${PNG_HEADER_BYTES.toString("base64")}`;
  const valid = validateUploadedImagePayload(validDataUrl);
  assert.equal(valid.mime, "image/png");
  assert.equal(valid.ext, "png");

  // Spoofed SVG/HTML payload prefixed as image/png MUST fail magic-byte sniffing
  const spoofedSvg = `data:image/png;base64,${Buffer.from("<svg><script>alert(1)</script></svg>").toString("base64")}`;
  assert.throws(() => validateUploadedImagePayload(spoofedSvg), /do not match an allowed image format/i);

  // Oversized buffer > MAX_PROFILE_UPLOAD_BYTES fails even if bytes are valid PNG header
  const oversized = Buffer.concat([PNG_HEADER_BYTES, Buffer.alloc(MAX_PROFILE_UPLOAD_BYTES + 10)]);
  assert.throws(() => validateUploadedImagePayload(oversized), /exceeds maximum allowed size/i);

  // Sniffs WebP and JPEG magic signatures accurately
  assert.equal(sniffImageBuffer(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]))?.mime, "image/jpeg");
  assert.equal(
    sniffImageBuffer(Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBP")]))?.mime,
    "image/webp",
  );
});

test("uploaded objects persist outside the web app directory and reject path traversal", async () => {
  const defaultRoot = resolveUploadStorageRoot({});
  assert.equal(defaultRoot.includes(`${path.sep}webglut-site${path.sep}`), false);

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "leadglut-uploads-"));
  const saved = await putUploadedObject({
    key: "profiles/user_1/avatar-1234.png",
    buffer: PNG_HEADER_BYTES,
    mime: "image/png",
    env: { UPLOAD_STORAGE_DIR: tmpRoot },
  });
  assert.equal(saved.backend, "external_fs");
  assert.ok(fs.existsSync(saved.filePath));

  const readBack = readLocalStoredObject("profiles/user_1/avatar-1234.png", {
    UPLOAD_STORAGE_DIR: tmpRoot,
  });
  assert.ok(readBack);
  assert.equal(readBack.mime, "image/png");
  assert.deepEqual(readBack.buffer, PNG_HEADER_BYTES);

  assert.throws(
    () => readLocalStoredObject("../../etc/passwd", { UPLOAD_STORAGE_DIR: tmpRoot }),
    /Invalid storage object key/i,
  );
});
