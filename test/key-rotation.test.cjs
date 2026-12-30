const test = require("node:test");
const assert = require("node:assert/strict");
const {
  decryptSecret,
  decryptSecretWithMeta,
  encryptSecret,
  resolveEncryptionKeyring,
} = require("../lib/client-email");

test("AES-256-GCM key rotation reads legacy v1 and older v2 keys while writing with the new primary key", () => {
  const oldEnv = {
    NODE_ENV: "production",
    INTEGRATION_ENCRYPTION_KEY: "old-key-2026-q4-secret-material-alpha",
  };
  const legacyCiphertext = encryptSecret("smtp-secret-123", oldEnv);
  assert.match(legacyCiphertext, /^v1:/);

  // Rotate to new keyring while keeping old key in INTEGRATION_ENCRYPTION_PREVIOUS_KEYS
  const rotatedEnv = {
    NODE_ENV: "production",
    INTEGRATION_ENCRYPTION_KEYS: "k2:brand-new-2027-q1-key-material-beta",
    INTEGRATION_ENCRYPTION_PREVIOUS_KEYS: oldEnv.INTEGRATION_ENCRYPTION_KEY,
  };
  const ring = resolveEncryptionKeyring(rotatedEnv);
  assert.equal(ring[0].id, "k2");
  assert.equal(ring.length >= 2, true);

  // Old v1 ciphertext decrypts cleanly and reports needsReencryption=true
  const legacyDecrypted = decryptSecretWithMeta(legacyCiphertext, rotatedEnv);
  assert.equal(legacyDecrypted.plaintext, "smtp-secret-123");
  assert.equal(legacyDecrypted.needsReencryption, true);
  assert.equal(decryptSecret(legacyCiphertext, rotatedEnv), "smtp-secret-123");

  // New writes use v2:k2:... and need zero re-encryption
  const v2Ciphertext = encryptSecret("ig-secret-456", rotatedEnv);
  assert.match(v2Ciphertext, /^v2:k2:/);
  const v2Decrypted = decryptSecretWithMeta(v2Ciphertext, rotatedEnv);
  assert.equal(v2Decrypted.plaintext, "ig-secret-456");
  assert.equal(v2Decrypted.needsReencryption, false);

  // Even after another rotation (k3 active, k2 retained), k2 ciphertexts still decrypt
  const rotatedAgainEnv = {
    NODE_ENV: "production",
    INTEGRATION_ENCRYPTION_KEYS: "k3:third-key-2027-q2-gamma,k2:brand-new-2027-q1-key-material-beta",
    INTEGRATION_ENCRYPTION_PREVIOUS_KEYS: oldEnv.INTEGRATION_ENCRYPTION_KEY,
  };
  assert.equal(decryptSecret(v2Ciphertext, rotatedAgainEnv), "ig-secret-456");
  assert.equal(decryptSecretWithMeta(v2Ciphertext, rotatedAgainEnv).needsReencryption, true);
});
