const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { loadMigrationFiles, runOrderedMigrations } = require("../lib/migrations-runner");

function createFakeMigrationDb() {
  const schemaDocs = new Map();
  const createdIndexes = [];
  return {
    createdIndexes,
    schemaDocs,
    collection(name) {
      if (name === "schema_migrations") {
        return {
          find() {
            return { async toArray() { return [...schemaDocs.values()].map((d) => ({ ...d })); } };
          },
          async updateOne(filter, update) {
            schemaDocs.set(filter._id, { ...update.$set });
            return { modifiedCount: 1 };
          },
        };
      }
      return {
        async createIndex(keys, opts = {}) {
          createdIndexes.push({ collection: name, keys, opts });
          return `${name}_idx`;
        },
      };
    },
  };
}

test("versioned migrations apply strictly in numeric order, verify checksums, and skip already-applied versions", async () => {
  const migrationsDir = path.join(__dirname, "../migrations");
  const files = loadMigrationFiles(migrationsDir);
  assert.ok(files.length >= 3);
  assert.ok(files[0].version.startsWith("0001_"));
  assert.ok(files[1].version.startsWith("0002_"));
  assert.ok(files[2].version.startsWith("0003_"));

  const fakeCopyDb = createFakeMigrationDb();
  const expectedVersions = files.map((f) => f.version);
  const firstRun = await runOrderedMigrations({ db: fakeCopyDb, migrationsDir });
  assert.deepEqual(firstRun.appliedNow, expectedVersions);
  assert.equal(firstRun.skipped.length, 0);
  assert.ok(fakeCopyDb.createdIndexes.length >= 11);

  // Second run on the same copy DB skips already applied versions cleanly
  const secondRun = await runOrderedMigrations({ db: fakeCopyDb, migrationsDir });
  assert.equal(secondRun.appliedNow.length, 0);
  assert.deepEqual(secondRun.skipped, expectedVersions);

  // Checksum drift detection refuses silently re-running altered historical migration
  const drifted = fakeCopyDb.schemaDocs.get(files[0].version);
  drifted.checksumSha256 = "000000000000";
  await assert.rejects(
    () => runOrderedMigrations({ db: fakeCopyDb, migrationsDir }),
    /modified after being applied/i,
  );
});
