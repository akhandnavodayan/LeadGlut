"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const zlib = require("node:zlib");
const {
  DEFAULT_MAX_FILES,
  DEFAULT_MAX_UNCOMPRESSED_BYTES,
  safeExtractZip,
} = require("../safe-unzip");

// Minimal deterministic ZIP builder so tests can craft real DEFLATE streams,
// nested zips, path-traversal names, symlinks, and lying header sizes without extra deps.
const crcTable = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function buildTestZipBuffer(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const item of entries) {
    const nameBuf = Buffer.from(item.name, "utf8");
    const raw = Buffer.isBuffer(item.data) ? item.data : Buffer.from(item.data || "");
    const compressed = zlib.deflateRawSync(raw, { level: 9 });
    const crc = crc32(raw);
    const advertisedUncompressed =
      item.spoofUncompressedSize !== undefined ? item.spoofUncompressedSize >>> 0 : raw.length >>> 0;

    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(0, 6);
    lfh.writeUInt16LE(8, 8); // DEFLATE
    lfh.writeUInt16LE(0, 10);
    lfh.writeUInt16LE(0, 12);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(compressed.length >>> 0, 18);
    lfh.writeUInt32LE(advertisedUncompressed, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);

    localParts.push(lfh, nameBuf, compressed);

    const cdfh = Buffer.alloc(46);
    cdfh.writeUInt32LE(0x02014b50, 0);
    cdfh.writeUInt16LE(0x031e, 4); // UNIX creator version
    cdfh.writeUInt16LE(20, 6);
    cdfh.writeUInt16LE(0, 8);
    cdfh.writeUInt16LE(8, 10);
    cdfh.writeUInt16LE(0, 12);
    cdfh.writeUInt16LE(0, 14);
    cdfh.writeUInt32LE(crc, 16);
    cdfh.writeUInt32LE(compressed.length >>> 0, 20);
    cdfh.writeUInt32LE(advertisedUncompressed, 24);
    cdfh.writeUInt16LE(nameBuf.length, 28);
    cdfh.writeUInt16LE(0, 30);
    cdfh.writeUInt16LE(0, 32);
    cdfh.writeUInt16LE(0, 34);
    cdfh.writeUInt16LE(0, 36);
    cdfh.writeUInt32LE((item.externalAttrs ?? 0) >>> 0, 38);
    cdfh.writeUInt32LE(offset >>> 0, 42);

    centralParts.push(cdfh, nameBuf);
    offset += lfh.length + nameBuf.length + compressed.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length >>> 0, 12);
  eocd.writeUInt32LE(offset >>> 0, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

test("safeExtractZip refuses a small zip bomb exceeding default 100 MB even when header lies, and leaves disk clean", async () => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "leadglut-zip-bomb-"));
  const zipPath = path.join(workDir, "bomb.zip");
  const destDir = path.join(workDir, "out");
  try {
    // 102 MB of zeroes compresses under ~150 KB; spoof zip header to claim 16 bytes!
    const hugeZeroes = Buffer.alloc(102 * 1024 * 1024, 0);
    const zipBuf = buildTestZipBuffer([
      {
        name: "Default/small-manifest.json",
        data: Buffer.from('{"ok":true}'),
      },
      {
        name: "Default/bomb.bin",
        data: hugeZeroes,
        spoofUncompressedSize: 16,
      },
    ]);
    assert.ok(zipBuf.length < 300 * 1024, `expected small zip on disk (<300KB), got ${zipBuf.length}`);
    fs.writeFileSync(zipPath, zipBuf);

    await assert.rejects(
      () => safeExtractZip(zipPath, destDir),
      (err) => err?.code === "ZIP_SIZE_LIMIT_EXCEEDED",
    );

    assert.equal(fs.existsSync(destDir), false, "destination must not exist after failed unzip");
    const leftovers = fs.readdirSync(workDir).filter((n) => n.startsWith(".safe-unzip-"));
    assert.deepEqual(leftovers, [], "staging temp directory must be cleaned up after stop");
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

test("safeExtractZip enforces 1,000-file limit, blocks nested zips, traversal, and symlinks, and extracts valid archives", async () => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "leadglut-zip-rules-"));
  try {
    assert.equal(DEFAULT_MAX_UNCOMPRESSED_BYTES, 100 * 1024 * 1024);
    assert.equal(DEFAULT_MAX_FILES, 1000);

    // 1. Over 1,000 files
    const manyEntries = Array.from({ length: 1001 }, (_, i) => ({
      name: `files/f-${i}.txt`,
      data: "x",
    }));
    const manyZip = path.join(workDir, "many.zip");
    fs.writeFileSync(manyZip, buildTestZipBuffer(manyEntries));
    await assert.rejects(
      () => safeExtractZip(manyZip, path.join(workDir, "out-many")),
      (err) => err?.code === "ZIP_FILE_LIMIT_EXCEEDED",
    );
    assert.equal(fs.existsSync(path.join(workDir, "out-many")), false);

    // 2. Nested zip inside zip
    const nestedZip = path.join(workDir, "nested.zip");
    fs.writeFileSync(
      nestedZip,
      buildTestZipBuffer([{ name: "Default/payload.zip", data: "PK\x03\x04dummy" }]),
    );
    await assert.rejects(
      () => safeExtractZip(nestedZip, path.join(workDir, "out-nested")),
      (err) => err?.code === "ZIP_NESTED_ARCHIVE",
    );

    // 3. Path traversal (both forward-slash yauzl check and backslash defense-in-depth)
    const traversalZip = path.join(workDir, "traversal.zip");
    fs.writeFileSync(
      traversalZip,
      buildTestZipBuffer([{ name: "../../outside.txt", data: "pwned" }]),
    );
    await assert.rejects(
      () => safeExtractZip(traversalZip, path.join(workDir, "out-trav")),
      (err) => err?.code === "ZIP_PATH_TRAVERSAL" || /invalid relative path/i.test(err?.message || ""),
    );
    assert.equal(fs.existsSync(path.join(workDir, "..", "outside.txt")), false);

    const backslashTraversalZip = path.join(workDir, "bs-trav.zip");
    fs.writeFileSync(
      backslashTraversalZip,
      buildTestZipBuffer([{ name: "..\\..\\outside.txt", data: "pwned" }]),
    );
    await assert.rejects(
      () => safeExtractZip(backslashTraversalZip, path.join(workDir, "out-trav-bs")),
      (err) => err?.code === "ZIP_PATH_TRAVERSAL" || /invalid relative path|invalid characters/i.test(err?.message || ""),
    );
    assert.equal(fs.existsSync(path.join(workDir, "out-trav-bs")), false);

    // 4. Symlink entry
    const symlinkZip = path.join(workDir, "symlink.zip");
    fs.writeFileSync(
      symlinkZip,
      buildTestZipBuffer([
        {
          name: "Default/link",
          data: "/etc/passwd",
          externalAttrs: 0o120777 << 16,
        },
      ]),
    );
    await assert.rejects(
      () => safeExtractZip(symlinkZip, path.join(workDir, "out-sym")),
      (err) => err?.code === "ZIP_SYMLINK_FORBIDDEN",
    );

    // 5. Valid multi-file extraction succeeds cleanly
    const validZip = path.join(workDir, "valid.zip");
    const validDest = path.join(workDir, "out-valid");
    fs.writeFileSync(
      validZip,
      buildTestZipBuffer([
        { name: "Default/Local Storage/leveldb/CURRENT", data: "MANIFEST-000001\n" },
        { name: "Default/IndexedDB/state.json", data: '{"session":"ok"}' },
      ]),
    );
    const summary = await safeExtractZip(validZip, validDest);
    assert.equal(summary.filesExtracted, 2);
    assert.equal(
      fs.readFileSync(path.join(validDest, "Default/IndexedDB/state.json"), "utf8"),
      '{"session":"ok"}',
    );
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

test("PersistentRemoteAuth wires safeExtractZip instead of unbounded RemoteAuth unzipper", () => {
  const src = fs.readFileSync(path.join(__dirname, "../persistent-remote-auth.js"), "utf8");
  assert.match(src, /require\("\.\/safe-unzip"\)/);
  assert.match(src, /async unCompressSession\(compressedSessionPath\)/);
  assert.match(src, /safeExtractZip\(/);
});
