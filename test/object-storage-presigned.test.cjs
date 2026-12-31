const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  createSignedMediaUrl,
  getShortLivedObjectUrl,
  putUploadedObject,
  readLocalStoredObject,
  resolveUploadStorageRoot,
  verifySignedMediaParams,
} = require("../lib/object-storage");

test("external upload storage keeps media outside webglut-site and rejects tampered/expired signed links", async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "leadglut-obj-"));
  const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02]);
  const env = {
    NODE_ENV: "test",
    UPLOAD_STORAGE_DIR: tempRoot,
    MEDIA_SIGNING_SECRET: "test-media-signing-secret-32-characters",
  };

  try {
    const expectedDefaultBase = path.basename(process.cwd()) === "webglut-site"
      ? path.resolve(process.cwd(), "..")
      : process.cwd();
    assert.equal(resolveUploadStorageRoot({}), path.join(expectedDefaultBase, "storage", "uploads"));

    const saved = await putUploadedObject({
      key: "popups/pop-1/banner.png",
      buffer: pngHeader,
      mime: "image/png",
      env,
    });
    assert.equal(saved.backend, "external_fs");
    assert.ok(saved.filePath.startsWith(tempRoot));

    const loaded = readLocalStoredObject("popups/pop-1/banner.png", env);
    assert.ok(loaded);
    assert.equal(loaded.mime, "image/png");
    assert.deepEqual(loaded.buffer, pngHeader);

    const shortUrl = createSignedMediaUrl("popups/pop-1/banner.png", {
      expiresInSec: 900,
      env,
      nowSec: 1_700_000_000,
    });
    const parsed = new URL(`https://www.webglut.me${shortUrl}`);
    const exp = parsed.searchParams.get("exp");
    const sig = parsed.searchParams.get("sig");

    assert.equal(Number(exp), 1_700_000_900);
    assert.equal(
      verifySignedMediaParams("popups/pop-1/banner.png", exp, sig, { env, nowSec: 1_700_000_100 }),
      true,
    );
    assert.equal(
      verifySignedMediaParams("popups/pop-1/banner.png", exp, sig, { env, nowSec: 1_700_000_901 }),
      false,
    );
    assert.equal(
      verifySignedMediaParams("popups/pop-2/other.png", exp, sig, { env, nowSec: 1_700_000_100 }),
      false,
    );
    assert.equal(
      verifySignedMediaParams("popups/pop-1/banner.png", exp, `${sig}x`, { env, nowSec: 1_700_000_100 }),
      false,
    );
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("S3/R2 object storage backend uploads private objects and issues short-lived presigned URLs", async () => {
  const sentCommands = [];
  const signCalls = [];
  const env = {
    OBJECT_STORAGE_BUCKET: "leadglut-media-test",
    OBJECT_STORAGE_PREFIX: "prod-uploads",
    OBJECT_STORAGE_REGION: "ap-south-1",
    OBJECT_STORAGE_ENDPOINT: "https://r2.example.internal",
  };
  const mockClient = {
    send: async (cmd) => {
      sentCommands.push(cmd.input);
      return {};
    },
  };
  const mockSignUrl = async (_client, cmd, options) => {
    signCalls.push({ input: cmd.input, expiresIn: options.expiresIn });
    return `https://r2.example.internal/${cmd.input.Bucket}/${cmd.input.Key}?X-Amz-Expires=${options.expiresIn}&X-Amz-Signature=deadbeef`;
  };

  const payload = Buffer.from([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
  const stored = await putUploadedObject({
    key: "avatars/u1/avatar.webp",
    buffer: payload,
    mime: "image/webp",
    env,
    client: mockClient,
  });

  assert.equal(stored.backend, "s3");
  assert.equal(stored.objectKey, "prod-uploads/avatars/u1/avatar.webp");
  assert.equal(sentCommands.length, 1);
  assert.equal(sentCommands[0].Bucket, "leadglut-media-test");
  assert.equal(sentCommands[0].Key, "prod-uploads/avatars/u1/avatar.webp");
  assert.equal(sentCommands[0].ContentType, "image/webp");
  assert.equal(sentCommands[0].ACL, undefined);

  const presignedUrl = await getShortLivedObjectUrl("avatars/u1/avatar.webp", {
    expiresInSec: 7200, // clamped to <= 3600s short-lived max
    env,
    client: mockClient,
    signUrl: mockSignUrl,
  });
  assert.match(presignedUrl, /X-Amz-Expires=3600/);
  assert.equal(signCalls[0].expiresIn, 3600);
  assert.equal(signCalls[0].input.Key, "prod-uploads/avatars/u1/avatar.webp");
});

test("popup, media, profile, and admin routes wire object storage and short-lived links", () => {
  const popupRoute = fs.readFileSync(path.join(__dirname, "../app/api/popup/route.ts"), "utf8");
  const adminRoute = fs.readFileSync(path.join(__dirname, "../app/api/admin/route.ts"), "utf8");
  const mediaRoute = fs.readFileSync(path.join(__dirname, "../app/api/media/[...key]/route.ts"), "utf8");
  const profileStore = fs.readFileSync(path.join(__dirname, "../lib/profile-store.ts"), "utf8");

  assert.match(popupRoute, /getShortLivedObjectUrl/);
  assert.match(adminRoute, /putUploadedObject/);
  assert.match(adminRoute, /getShortLivedObjectUrl/);
  assert.match(mediaRoute, /verifySignedMediaParams/);
  assert.match(mediaRoute, /getShortLivedObjectUrl/);
  assert.match(profileStore, /putUploadedObject/);
  assert.match(profileStore, /getShortLivedObjectUrl/);
});
