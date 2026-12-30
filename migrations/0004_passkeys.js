"use strict";

module.exports = {
  description: "Add WebAuthn user_passkeys and webauthn_challenges TTL indexes",
  async up(db) {
    await Promise.all([
      db.collection("user_passkeys").createIndex({ credentialId: 1 }, { unique: true }),
      db.collection("user_passkeys").createIndex({ uid: 1, createdAt: -1 }),
      db.collection("webauthn_challenges").createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    ]);
  },
};
