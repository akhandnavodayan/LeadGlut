"use strict";

module.exports = {
  description: "Add app_config and phone_verification_otps lookup and TTL expiry indexes",
  async up(db) {
    await Promise.all([
      db.collection("app_config").createIndex({ updatedAt: -1 }),
      db.collection("phone_verification_otps").createIndex({ uid: 1, usedAt: 1, createdAt: -1 }),
      db.collection("phone_verification_otps").createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    ]);
  },
};
