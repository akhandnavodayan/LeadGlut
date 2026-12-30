# Sensitive Field Encryption & Key Rotation Runbook

LeadGlut encrypts sensitive integration secrets (client SMTP passwords, Instagram login passwords/session cookies, SMS gateway API keys) using **AES-256-GCM** ([client-email.js](../lib/client-email.js)) separate from Firebase/MongoDB connection settings.

## Key Configuration (`~/LeadGlut/.env`)
- **Primary active key**: `INTEGRATION_ENCRYPTION_KEY` (generate via `openssl rand -hex 32`), or versioned keyring `INTEGRATION_ENCRYPTION_KEYS="k2:<new_hex>,k1:<old_hex>"`.
- **Previous keys kept readable**: `INTEGRATION_ENCRYPTION_PREVIOUS_KEYS="<old_hex_1>,<old_hex_2>"`.
- **Signed media links key**: `MEDIA_SIGNING_SECRET` (`openssl rand -hex 32`).

## Zero-Downtime 90-Day Rotation Procedure
1. Move the current `INTEGRATION_ENCRYPTION_KEY` value into `INTEGRATION_ENCRYPTION_PREVIOUS_KEYS` (or prepend `k2:<new_key>` ahead of `k1:<old_key>` in `INTEGRATION_ENCRYPTION_KEYS`).
2. Generate a fresh 32-byte key on the VM (`openssl rand -hex 32`) and set `INTEGRATION_ENCRYPTION_KEY`.
3. Reload PM2: `pm2 reload ecosystem.config.js --update-env`.
4. Existing `v1:...` and older `v2:<old_id>:...` ciphertexts continue decrypting transparently (`decryptSecretWithMeta` flags `needsReencryption: true`), while every new save re-encrypts under the new primary key.
5. Once all active credentials have been re-saved or re-encrypted, drop the retired key from `INTEGRATION_ENCRYPTION_PREVIOUS_KEYS`.
