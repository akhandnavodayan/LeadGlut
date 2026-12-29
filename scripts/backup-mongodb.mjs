#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { MongoClient } from "mongodb";
import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";

const require = createRequire(import.meta.url);
const {
  buildAzureBlobUploadUrl,
  pruneExpiredBackups,
  resolveOffsiteTarget,
  serializeDatabaseSnapshot,
} = require("../lib/backup-utils");

const dryRun = process.argv.includes("--dry-run");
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
const fileName = `leadglut-backup-${dbName}-${stamp}.ejson.gz`;
const targetPath = path.join(backupDir, fileName);

async function uploadToS3(buffer, name) {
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
      Body: buffer,
      ContentType: "application/gzip",
    }),
  );
  return `s3://${bucket}/${key}`;
}

async function uploadToAzureBlob(buffer, name) {
  const url = buildAzureBlobUploadUrl(process.env.BACKUP_AZURE_BLOB_SAS_URL, name);
  const res = await fetch(url, {
    method: "PUT",
    headers: {
      "x-ms-blob-type": "BlockBlob",
      "Content-Type": "application/gzip",
      "Content-Length": String(buffer.length),
    },
    body: buffer,
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) {
    throw new Error(`Azure Blob upload failed with HTTP ${res.status}`);
  }
  return `azure-blob://${name}`;
}

async function main() {
  const offsiteTarget = resolveOffsiteTarget(process.env);
  if (dryRun) {
    console.log(
      JSON.stringify({
        event: "backup.dry_run",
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
  });

  await client.connect();
  const collections = {};
  try {
    const db = client.db(dbName);
    const list = await db.listCollections({}, { nameOnly: true }).toArray();
    for (const entry of list) {
      if (!entry?.name || entry.name.startsWith("system.")) continue;
      collections[entry.name] = await db.collection(entry.name).find({}).maxTimeMS(30_000).toArray();
    }
  } finally {
    await client.close();
  }

  const snapshot = serializeDatabaseSnapshot({ dbName, collections });
  fs.writeFileSync(targetPath, snapshot.buffer, { mode: 0o600 });
  fs.writeFileSync(`${targetPath}.sha256`, `${snapshot.sha256}  ${fileName}\n`, { mode: 0o600 });

  let offsiteLocation = null;
  if (offsiteTarget === "s3") {
    offsiteLocation = await uploadToS3(snapshot.buffer, fileName);
  } else if (offsiteTarget === "azure_blob") {
    offsiteLocation = await uploadToAzureBlob(snapshot.buffer, fileName);
  }

  const pruned = pruneExpiredBackups(backupDir, retentionDays);
  console.log(
    JSON.stringify({
      event: "backup.complete",
      dbName,
      fileName,
      bytes: snapshot.bytes,
      totalDocs: snapshot.totalDocs,
      sha256: snapshot.sha256,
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
