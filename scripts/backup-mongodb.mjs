#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { pipeline } from "node:stream/promises";
import { Readable, Transform } from "node:stream";
import { createRequire } from "node:module";
import { MongoClient } from "mongodb";
import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";

const require = createRequire(import.meta.url);
const {
  buildAzureBlobUploadUrl,
  pruneExpiredBackups,
  resolveOffsiteTarget,
  serializeDatabaseSnapshot,
  serializeNdjsonDoc,
  serializeNdjsonHeader,
} = require("../lib/backup-utils");

const dryRun = process.argv.includes("--dry-run");
const legacyEjson = process.argv.includes("--ejson");
const uri = process.env.MONGODB_URI?.trim() || "";
const dbName = process.env.MONGODB_DB?.trim() || "leadglut";
const backupDir = path.resolve(
  process.env.BACKUP_DIR?.trim() || path.join(process.cwd(), "..", "backups"),
);
const retentionDays = Math.max(1, Number(process.env.BACKUP_RETENTION_DAYS || 14));

if (!uri && !dryRun) {
  console.error(JSON.stringify({ event: "backup.error", message: "MONGODB_URI is required." }));
  process.exit(1);
}

const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const fileName = legacyEjson
  ? `leadglut-backup-${dbName}-${stamp}.ejson.gz`
  : `leadglut-backup-${dbName}-${stamp}.ndjson.gz`;
const targetPath = path.join(backupDir, fileName);

async function uploadToS3(filePath, name) {
  const bucket = process.env.BACKUP_S3_BUCKET.trim();
  const prefix = (process.env.BACKUP_S3_PREFIX || "leadglut-backups").replace(/^\/+|\/+$/g, "");
  const key = `${prefix}/${name}`;
  const region = process.env.BACKUP_S3_REGION || process.env.AWS_REGION || "ap-south-1";
  const endpoint = process.env.BACKUP_S3_ENDPOINT?.trim() || undefined;
  const client = new S3Client({
    region,
    ...(endpoint ? { endpoint, forcePathStyle: true } : {}),
  });
  await client.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: fs.createReadStream(filePath),
      ContentType: "application/gzip",
    }),
  );
  return `s3://${bucket}/${key}`;
}

async function uploadToAzureBlob(filePath, name) {
  const url = buildAzureBlobUploadUrl(process.env.BACKUP_AZURE_BLOB_SAS_URL, name);
  const stat = fs.statSync(filePath);
  const nodeStream = fs.createReadStream(filePath);
  const webBody = Readable.toWeb(nodeStream);
  const res = await fetch(url, {
    method: "PUT",
    headers: {
      "x-ms-blob-type": "BlockBlob",
      "Content-Type": "application/gzip",
      "Content-Length": String(stat.size),
    },
    body: webBody,
    duplex: "half",
    signal: AbortSignal.timeout(120_000),
  });
  if (!res.ok) {
    throw new Error(`Azure Blob upload failed with HTTP ${res.status}`);
  }
  return `azure-blob://${name}`;
}

async function writeStreamingBackup(db, outFile) {
  const collectionNames = (await db.listCollections({}, { nameOnly: true }).toArray())
    .map((entry) => entry?.name)
    .filter((name) => name && !name.startsWith("system."));

  let totalDocs = 0;
  const collectionCounts = {};
  const hash = crypto.createHash("sha256");

  async function* generateNdjsonLines() {
    yield serializeNdjsonHeader({ dbName });
    for (const colName of collectionNames) {
      let count = 0;
      const colBatchSize = colName.endsWith(".chunks") ? 15 : 250;
      const cursor = db.collection(colName).find({}).batchSize(colBatchSize).maxTimeMS(180_000);
      for await (const doc of cursor) {
        count += 1;
        totalDocs += 1;
        yield serializeNdjsonDoc(colName, doc);
      }
      collectionCounts[colName] = count;
    }
  }

  const hashStream = new Transform({
    transform(chunk, _encoding, callback) {
      hash.update(chunk);
      callback(null, chunk);
    },
  });

  await pipeline(
    Readable.from(generateNdjsonLines()),
    zlib.createGzip({ level: 6 }),
    hashStream,
    fs.createWriteStream(outFile, { mode: 0o600 }),
  );

  const bytes = fs.statSync(outFile).size;
  return {
    sha256: hash.digest("hex"),
    bytes,
    totalDocs,
    collectionCounts,
  };
}

async function main() {
  const offsiteTarget = resolveOffsiteTarget(process.env);
  if (dryRun) {
    console.log(
      JSON.stringify({
        event: "backup.dry_run",
        format: legacyEjson ? "ejson" : "ndjson-stream",
        dbName,
        backupDir,
        fileName,
        retentionDays,
        offsiteTarget,
      }),
    );
    return;
  }

  fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });
  const client = new MongoClient(uri, {
    maxPoolSize: 4,
    serverSelectionTimeoutMS: 8000,
    socketTimeoutMS: 120_000,
  });

  await client.connect();
  let result;
  try {
    const db = client.db(dbName);
    if (legacyEjson) {
      const collections = {};
      const list = await db.listCollections({}, { nameOnly: true }).toArray();
      for (const entry of list) {
        if (!entry?.name || entry.name.startsWith("system.")) continue;
        collections[entry.name] = await db.collection(entry.name).find({}).maxTimeMS(30_000).toArray();
      }
      result = serializeDatabaseSnapshot({ dbName, collections });
      fs.writeFileSync(targetPath, result.buffer, { mode: 0o600 });
    } else {
      result = await writeStreamingBackup(db, targetPath);
    }
  } finally {
    await client.close();
  }

  fs.writeFileSync(`${targetPath}.sha256`, `${result.sha256}  ${fileName}\n`, { mode: 0o600 });

  let offsiteLocation = null;
  if (offsiteTarget === "s3") {
    offsiteLocation = await uploadToS3(targetPath, fileName);
  } else if (offsiteTarget === "azure_blob") {
    offsiteLocation = await uploadToAzureBlob(targetPath, fileName);
  }

  const pruned = pruneExpiredBackups(backupDir, retentionDays);
  console.log(
    JSON.stringify({
      event: "backup.complete",
      format: legacyEjson ? "ejson" : "ndjson-stream",
      dbName,
      fileName,
      bytes: result.bytes,
      totalDocs: result.totalDocs,
      sha256: result.sha256,
      offsiteTarget,
      offsiteLocation,
      prunedCount: pruned.length,
    }),
  );
}

main().catch((err) => {
  console.error(
    JSON.stringify({
      event: "backup.failed",
      message: err instanceof Error ? err.message : String(err),
    }),
  );
  process.exit(1);
});
