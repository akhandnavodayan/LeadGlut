"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { Transform } = require("node:stream");
const crypto = require("node:crypto");
const yauzl = require("yauzl");

const DEFAULT_MAX_UNCOMPRESSED_BYTES = 100 * 1024 * 1024; // 100 MB
const DEFAULT_MAX_FILES = 1000;
const NESTED_ARCHIVE_PATTERN = /\.(zip|zipx|jar|war|ear|tar|tgz|tbz2|txz|gz|bz2|xz|7z|rar|cab|iso)$/i;

class ZipSecurityError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "ZipSecurityError";
    this.code = code;
  }
}

function normalizeAndValidateEntryName(rawName, stagingRoot) {
  const name = String(rawName || "");
  if (!name || name.includes("\0")) {
    throw new ZipSecurityError("ZIP_INVALID_PATH", "Zip entry has an empty or NUL path.");
  }
  const slashNormalized = name.replace(/\\/g, "/");
  const isDir = slashNormalized.endsWith("/");
  const trimmed = isDir ? slashNormalized.slice(0, -1) : slashNormalized;
  if (!trimmed) {
    return { isDir: true, relPath: ".", targetPath: stagingRoot };
  }
  if (trimmed.startsWith("/") || /^[a-zA-Z]:/.test(trimmed)) {
    throw new ZipSecurityError(
      "ZIP_PATH_TRAVERSAL",
      `Zip entry "${name}" attempts to write outside target directory.`,
    );
  }
  const parts = trimmed.split("/").filter((part) => part.length > 0);
  if (parts.length === 0 || parts.some((part) => part === "." || part === "..")) {
    throw new ZipSecurityError(
      "ZIP_PATH_TRAVERSAL",
      `Zip entry "${name}" uses unsafe relative segments.`,
    );
  }
  if (!isDir && NESTED_ARCHIVE_PATTERN.test(parts[parts.length - 1])) {
    throw new ZipSecurityError(
      "ZIP_NESTED_ARCHIVE",
      `Nested archives inside zip are not allowed ("${parts[parts.length - 1]}").`,
    );
  }
  const targetPath = path.resolve(stagingRoot, ...parts);
  if (targetPath !== stagingRoot && !targetPath.startsWith(`${stagingRoot}${path.sep}`)) {
    throw new ZipSecurityError(
      "ZIP_PATH_TRAVERSAL",
      `Zip entry "${name}" escapes destination directory.`,
    );
  }
  return {
    isDir,
    relPath: parts.join("/"),
    targetPath,
  };
}

function isSymlinkEntry(entry) {
  const unixMode = (Number(entry?.externalFileAttributes || 0) >>> 16) & 0o170000;
  return unixMode === 0o120000;
}

function promoteStagingDirectory(stagingDir, resolvedDest) {
  if (!fs.existsSync(resolvedDest)) {
    fs.mkdirSync(path.dirname(resolvedDest), { recursive: true });
    fs.renameSync(stagingDir, resolvedDest);
    return;
  }
  fs.mkdirSync(resolvedDest, { recursive: true });
  const stack = [stagingDir];
  while (stack.length > 0) {
    const current = stack.pop();
    const rel = path.relative(stagingDir, current);
    const destCurrent = rel ? path.join(resolvedDest, rel) : resolvedDest;
    fs.mkdirSync(destCurrent, { recursive: true });
    for (const item of fs.readdirSync(current, { withFileTypes: true })) {
      const srcPath = path.join(current, item.name);
      const dstPath = path.join(destCurrent, item.name);
      if (item.isDirectory()) {
        stack.push(srcPath);
      } else if (item.isFile()) {
        fs.renameSync(srcPath, dstPath);
      }
    }
  }
}

async function safeExtractZip(zipPath, destDir, options = {}) {
  const maxBytes = Math.max(
    1,
    Number(options.maxBytes ?? DEFAULT_MAX_UNCOMPRESSED_BYTES),
  );
  const maxFiles = Math.max(1, Number(options.maxFiles ?? DEFAULT_MAX_FILES));
  const deleteZipOnFailure = Boolean(options.deleteZipOnFailure);

  const resolvedZip = path.resolve(String(zipPath || ""));
  const resolvedDest = path.resolve(String(destDir || ""));
  const parentDir = path.dirname(resolvedDest);
  fs.mkdirSync(parentDir, { recursive: true });

  const stagingDir = path.join(
    parentDir,
    `.safe-unzip-${path.basename(resolvedDest)}-${crypto.randomUUID().slice(0, 12)}`,
  );
  fs.mkdirSync(stagingDir, { recursive: true });

  let totalBytes = 0;
  let fileCount = 0;
  let entryCount = 0;

  try {
    await new Promise((resolve, reject) => {
      let finished = false;
      let zipfileRef = null;
      let activeRead = null;
      let activeGuard = null;
      let activeWrite = null;

      const fail = (err) => {
        if (finished) return;
        finished = true;
        try {
          activeRead?.destroy?.();
        } catch {}
        try {
          activeGuard?.destroy?.();
        } catch {}
        try {
          activeWrite?.destroy?.();
        } catch {}
        try {
          zipfileRef?.close?.();
        } catch {}
        reject(err);
      };

      yauzl.open(
        resolvedZip,
        { lazyEntries: true, autoClose: false, validateEntrySizes: false },
        (openErr, zipfile) => {
          if (openErr || !zipfile) {
            fail(openErr || new Error("Could not open zip archive."));
            return;
          }
          zipfileRef = zipfile;
          zipfile.on("error", fail);
          zipfile.on("end", () => {
            if (!finished) {
              finished = true;
              try {
                zipfile.close();
              } catch {}
              resolve();
            }
          });

          zipfile.on("entry", (entry) => {
            if (finished) return;
            try {
              entryCount += 1;
              if (entryCount > maxFiles * 4) {
                fail(
                  new ZipSecurityError(
                    "ZIP_ENTRY_LIMIT_EXCEEDED",
                    `Zip archive exceeded maximum entry limit (${maxFiles * 4}).`,
                  ),
                );
                return;
              }
              if (isSymlinkEntry(entry)) {
                fail(
                  new ZipSecurityError(
                    "ZIP_SYMLINK_FORBIDDEN",
                    `Symbolic link entries are forbidden inside zip ("${entry.fileName}").`,
                  ),
                );
                return;
              }
              const parsed = normalizeAndValidateEntryName(entry.fileName, stagingDir);
              if (parsed.isDir) {
                fs.mkdirSync(parsed.targetPath, { recursive: true });
                zipfile.readEntry();
                return;
              }

              fileCount += 1;
              if (fileCount > maxFiles) {
                fail(
                  new ZipSecurityError(
                    "ZIP_FILE_LIMIT_EXCEEDED",
                    `Zip archive exceeded max file limit (${maxFiles} files).`,
                  ),
                );
                return;
              }

              fs.mkdirSync(path.dirname(parsed.targetPath), { recursive: true });

              zipfile.openReadStream(entry, (streamErr, readStream) => {
                if (finished) {
                  readStream?.destroy?.();
                  return;
                }
                if (streamErr || !readStream) {
                  fail(streamErr || new Error(`Failed reading zip entry "${entry.fileName}".`));
                  return;
                }
                activeRead = readStream;
                const writeStream = fs.createWriteStream(parsed.targetPath, { flags: "wx" });
                activeWrite = writeStream;

                const byteGuard = new Transform({
                  transform(chunk, _encoding, callback) {
                    totalBytes += chunk.length;
                    if (totalBytes > maxBytes) {
                      callback(
                        new ZipSecurityError(
                          "ZIP_SIZE_LIMIT_EXCEEDED",
                          `Zip decompressed data exceeded max limit (${maxBytes} bytes).`,
                        ),
                      );
                      return;
                    }
                    callback(null, chunk);
                  },
                });
                activeGuard = byteGuard;

                readStream.on("error", fail);
                byteGuard.on("error", fail);
                writeStream.on("error", fail);
                writeStream.on("finish", () => {
                  activeRead = null;
                  activeGuard = null;
                  activeWrite = null;
                  if (!finished) {
                    zipfile.readEntry();
                  }
                });

                readStream.pipe(byteGuard).pipe(writeStream);
              });
            } catch (entryErr) {
              fail(entryErr);
            }
          });

          zipfile.readEntry();
        },
      );
    });

    promoteStagingDirectory(stagingDir, resolvedDest);
    return {
      filesExtracted: fileCount,
      bytesExtracted: totalBytes,
      destDir: resolvedDest,
    };
  } catch (err) {
    if (deleteZipOnFailure) {
      await fs.promises.rm(resolvedZip, { force: true }).catch(() => undefined);
    }
    throw err;
  } finally {
    await fs.promises.rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

module.exports = {
  DEFAULT_MAX_FILES,
  DEFAULT_MAX_UNCOMPRESSED_BYTES,
  NESTED_ARCHIVE_PATTERN,
  ZipSecurityError,
  isSymlinkEntry,
  normalizeAndValidateEntryName,
  safeExtractZip,
};
