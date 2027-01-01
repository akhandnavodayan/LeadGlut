"use strict";

module.exports = {
  description: "Add manual_upi_requests unique UTR and lookup indexes",
  async up(db) {
    await Promise.all([
      db.collection("manual_upi_requests").createIndex({ utr: 1 }, { unique: true }),
      db.collection("manual_upi_requests").createIndex({ uid: 1, createdAt: -1 }),
      db.collection("manual_upi_requests").createIndex({ status: 1, createdAt: -1 }),
    ]);
  },
};
