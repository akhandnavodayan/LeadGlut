"use strict";

module.exports = {
  description: "Add append-only hash-chained security audit_logs indexes",
  async up(db) {
    await Promise.all([
      db.collection("audit_logs").createIndex({ createdAt: -1 }),
      db.collection("audit_logs").createIndex({ seq: -1 }),
      db.collection("audit_logs").createIndex({ actorUid: 1, createdAt: -1 }),
    ]);
  },
};
