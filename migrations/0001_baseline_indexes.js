"use strict";

module.exports = {
  description: "Ensure baseline core indexes on leads, saved_leads, wallet_accounts, and wallet_transactions",
  async up(db) {
    await Promise.all([
      db.collection("leads").createIndex({ status: 1, isSold: 1, updatedAt: -1 }),
      db.collection("saved_leads").createIndex({ userId: 1, purchasedAt: -1 }),
      db.collection("saved_leads").createIndex({ userId: 1, crmStage: 1 }),
      db.collection("wallet_transactions").createIndex({ uid: 1, createdAtMs: -1 }),
    ]);
  },
};
