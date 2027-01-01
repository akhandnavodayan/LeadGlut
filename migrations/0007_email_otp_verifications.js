"use strict";

module.exports = {
  description: "Add email_otp_verifications lookup and TTL expiry indexes",
  async up(db) {
    await Promise.all([
      db.collection("email_otp_verifications").createIndex({ uid: 1, usedAt: 1, createdAt: -1 }),
      db.collection("email_otp_verifications").createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    ]);
  },
};
