"use strict";

module.exports = {
  description: "Add tenant-isolated cold outreach archive collection indexes",
  async up(db) {
    await Promise.all([
      db.collection("outreach_history_archive").createIndex({ userId: 1, archivedAt: -1 }),
      db.collection("outreach_history_archive").createIndex({ userId: 1, createdAt: -1 }),
    ]);
  },
};
