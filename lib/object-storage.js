"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { PutObjectCommand, GetObjectCommand, S3Client } = require("@aws-sdk/client-s3");
const { getSignedUrl } = require("@aws-sdk/s3-request-presigner");
const { quarantineAndScanUpload } = require("./upload-scanner");

const MIME_BY_EXT = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
};

function resolveUploadStorageRoot(env = process.env) {
  if (typeof env.UPLOAD_STORAGE_DIR === "string" && env.UPLOAD_STORAGE_DIR.trim()) {
    return path.resolve(env.UPLOAD_STORAGE_DIR.trim());
  }
  // Default outside `webglut-site/` so uploads never sit inside deploy/repo directories.
  const cwd = process.cwd();
  const base = path.basename(cwd) === "webglut-site" ? path.resolve(cwd, "..") : cwd;
  return path.join(base, "storage", "uploads");
}

function deriveMediaSigningKey(env = process.env) {
  const secret =
    env.MEDIA_SIGNING_SECRET ||
    env.SESSION_SECRET ||
    env.INTEGRATION_ENCRYPTION_KEY ||
    env.FIREBASE_PRIVATE_KEY ||
    (env.NODE_ENV !== "production" ? "leadglut-dev-media-signing-key" : "");
  if (!secret) {
    throw new Error("Media signing secret is not configured.");
  }
  return crypto.createHash("sha256").update(`media:${secret}`).digest();
}

function sanitizeStorageKey(rawKey) {
  const clean = String(rawKey || "").replace(/^\/+/, "").trim();
  if (!clean || clean.includes("..") || !/^[a-zA-Z0-9/_-]{4,160}\.(png|jpg|jpeg|webp|gif)$/i.test(clean)) {
    throw new Error("Invalid storage object key.");
  }
  return clean;
}

function createSignedMediaUrl(storageKey, { expiresInSec = 900, env = process.env, nowSec = Math.floor(Date.now() / 1000) } = {}) {
  const cleanKey = sanitizeStorageKey(storageKey);
  const ttl = Math.max(60, Math.min(3600, Number(expiresInSec) || 900));
  const exp = nowSec + ttl;
  const sig = crypto
    .createHmac("sha256", deriveMediaSigningKey(env))
    .update(`${cleanKey}:${exp}`)
    .digest("base64url");
  const encodedKey = cleanKey.split("/").map(encodeURIComponent).join("/");
  return `/api/media/${encodedKey}?exp=${exp}&sig=${encodeURIComponent(sig)}`;
}

function verifySignedMediaParams(storageKey, expRaw, sigRaw, { env = process.env, nowSec = Math.floor(Date.now() / 1000) } = {}) {
  try {
    const cleanKey = sanitizeStorageKey(storageKey);
    const exp = Number(expRaw);
    if (!Number.isFinite(exp) || exp <= nowSec) return false;
    const expected = crypto
      .createHmac("sha256", deriveMediaSigningKey(env))
      .update(`${cleanKey}:${exp}`)
      .digest("base64url");
    const actual = String(sigRaw || "").trim();
    const aBuf = Buffer.from(actual, "utf8");
    const eBuf = Buffer.from(expected, "utf8");
    return aBuf.length === eBuf.length && crypto.timingSafeEqual(aBuf, eBuf);
  } catch {
    return false;
  }
}

function resolveS3UploadConfig(env = process.env) {
  const bucket = (env.OBJECT_STORAGE_BUCKET || env.BACKUP_S3_BUCKET || "").trim();
  if (!bucket) return null;
  const prefix = (env.OBJECT_STORAGE_PREFIX || "leadglut-uploads").replace(/^\/+|\/+$/g, "");
  const region = env.OBJECT_STORAGE_REGION || env.BACKUP_S3_REGION || env.AWS_REGION || "ap-south-1";
  const endpoint = (env.OBJECT_STORAGE_ENDPOINT || env.BACKUP_S3_ENDPOINT || "").trim() || undefined;
  return { bucket, prefix, region, endpoint };
}

function createS3Client(cfg) {
  return new S3Client({
    region: cfg.region,
    ...(cfg.endpoint ? { endpoint: cfg.endpoint, forcePathStyle: true } : {}),
  });
}

async function putUploadedObject({ key, buffer, mime, env = process.env, client = null, clamRunner = null }) {
  const cleanKey = sanitizeStorageKey(key);
  await quarantineAndScanUpload({ buffer, env, clamRunner });
  const s3Cfg = resolveS3UploadConfig(env);
  if (s3Cfg) {
    const fullKey = `${s3Cfg.prefix}/${cleanKey}`;
    const s3Client = client || createS3Client(s3Cfg);
    await s3Client.send(
      new PutObjectCommand({
        Bucket: s3Cfg.bucket,
        Key: fullKey,
        Body: buffer,
        ContentType: mime,
        CacheControl: "private, max-age=31536000",
      }),
    );
    return {
      backend: "s3",
      storageKey: cleanKey,
      objectKey: fullKey,
    };
  }

  const rootDir = resolveUploadStorageRoot(env);
  const destPath = path.resolve(rootDir, cleanKey);
  if (!destPath.startsWith(`${rootDir}${path.sep}`)) {
    throw new Error("Path traversal blocked.");
  }
  fs.mkdirSync(path.dirname(destPath), { recursive: true, mode: 0o700 });
  fs.writeFileSync(destPath, buffer, { mode: 0o600 });
  return {
    backend: "external_fs",
    storageKey: cleanKey,
    filePath: destPath,
  };
}

async function getShortLivedObjectUrl(
  storageKey,
  { expiresInSec = 900, env = process.env, client = null, signUrl = getSignedUrl } = {},
) {
  const cleanKey = sanitizeStorageKey(storageKey);
  const ttl = Math.max(60, Math.min(3600, Number(expiresInSec) || 900));
  const s3Cfg = resolveS3UploadConfig(env);
  if (s3Cfg) {
    const fullKey = `${s3Cfg.prefix}/${cleanKey}`;
    const s3Client = client || createS3Client(s3Cfg);
    return await signUrl(
      s3Client,
      new GetObjectCommand({ Bucket: s3Cfg.bucket, Key: fullKey }),
      { expiresIn: ttl },
    );
  }
  return createSignedMediaUrl(cleanKey, { expiresInSec: ttl, env });
}

function readLocalStoredObject(storageKey, env = process.env) {
  const cleanKey = sanitizeStorageKey(storageKey);
  const rootDir = resolveUploadStorageRoot(env);
  const filePath = path.resolve(rootDir, cleanKey);
  if (!filePath.startsWith(`${rootDir}${path.sep}`) || !fs.existsSync(filePath)) {
    return null;
  }
  const ext = path.extname(cleanKey).slice(1).toLowerCase();
  return {
    buffer: fs.readFileSync(filePath),
    mime: MIME_BY_EXT[ext] || "application/octet-stream",
  };
}

module.exports = {
  createSignedMediaUrl,
  getShortLivedObjectUrl,
  putUploadedObject,
  readLocalStoredObject,
  resolveS3UploadConfig,
  resolveUploadStorageRoot,
  sanitizeStorageKey,
  verifySignedMediaParams,
};
