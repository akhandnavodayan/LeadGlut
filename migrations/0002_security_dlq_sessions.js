"use strict";

module.exports = {
  description: "Ensure indexes on dead_letter_jobs, two_factor_sessions, nightly_reports, and schema_migrations",
  async up(db) {
    await Promise.all([
      db.collection("dead_letter_jobs").createIndex({ status: 1, updatedAt: -1 }),
      db.collection("two_factor_sessions").createIndex({ uid: 1, revokedAt: 1 }),
      db.collection("two_factor_sessions").createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
      db.collection("nightly_reports").createIndex({ workspaceOwnerUid: 1, dateKey: -1 }, { unique: true }),
    ]);
  },
};
