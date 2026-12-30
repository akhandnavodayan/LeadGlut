"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { RemoteAuth } = require("whatsapp-web.js");
const { cleanStaleBrowserLocks } = require("./browser-config");
const {
  DEFAULT_MAX_FILES,
  DEFAULT_MAX_UNCOMPRESSED_BYTES,
  safeExtractZip,
} = require("./safe-unzip");

function resolveSessionZipLimits(env = process.env) {
  const maxMb = Number(env.WHATSAPP_SESSION_ZIP_MAX_MB || 0);
  const maxBytes =
    Number.isFinite(maxMb) && maxMb > 0
      ? Math.round(maxMb * 1024 * 1024)
      : DEFAULT_MAX_UNCOMPRESSED_BYTES;
  const rawFiles = Number(env.WHATSAPP_SESSION_ZIP_MAX_FILES || 0);
  const maxFiles =
    Number.isFinite(rawFiles) && rawFiles > 0 ? Math.round(rawFiles) : DEFAULT_MAX_FILES;
  return { maxBytes, maxFiles };
}

function hasUsableLocalProfile(userDataDir, fsModule = fs) {
  if (!userDataDir || !fsModule.existsSync(userDataDir)) return false;
  const defaultDir = path.join(userDataDir, "Default");
  if (!fsModule.existsSync(defaultDir)) return false;
  for (const subdir of ["IndexedDB", "Local Storage"]) {
    const candidate = path.join(defaultDir, subdir);
    try {
      if (fsModule.existsSync(candidate) && fsModule.readdirSync(candidate).length > 0) {
        return true;
      }
    } catch {
      // Ignore unreadable directories and fall through.
    }
  }
  return false;
}

class PersistentRemoteAuth extends RemoteAuth {
  constructor(options = {}) {
    const backupInterval = Math.max(60_000, Number(options.backupSyncIntervalMs) || 60_000);
    super({
      ...options,
      backupSyncIntervalMs: backupInterval,
    });
    this.initialSyncDelayMs = Math.max(1_000, Number(options.initialSyncDelayMs ?? 12_000));
    this.manualUnlink = false;
    this._initialSyncTimer = null;
    this._syncInFlight = null;
    this._destroyed = false;
  }

  async safeStoreRemoteSession(options = {}) {
    if (this._destroyed && !options.allowAfterDestroy) return;
    if (this._syncInFlight) {
      return this._syncInFlight;
    }
    this._syncInFlight = (async () => {
      try {
        await this.storeRemoteSession(options);
      } catch (error) {
        console.warn(
          `WhatsApp session backup warning (${this.sessionName || this.clientId || "default"}):`,
          error?.message || error,
        );
      } finally {
        this._syncInFlight = null;
      }
    })();
    return this._syncInFlight;
  }

  async afterAuthReady() {
    this._destroyed = false;
    if (this.backupSync) clearInterval(this.backupSync);
    if (this._initialSyncTimer) clearTimeout(this._initialSyncTimer);

    const sessionExists = await this.store.sessionExists({
      session: this.sessionName,
    }).catch(() => false);

    // Trigger an early backup (12s default instead of 60s) so fresh QR pairings persist quickly.
    this._initialSyncTimer = setTimeout(() => {
      this._initialSyncTimer = null;
      void this.safeStoreRemoteSession({ emit: !sessionExists });
    }, this.initialSyncDelayMs);
    this._initialSyncTimer.unref?.();

    this.backupSync = setInterval(() => {
      void this.safeStoreRemoteSession();
    }, this.backupSyncIntervalMs);
    this.backupSync.unref?.();
  }

  async extractRemoteSession() {
    const compressedSessionPath = path.join(
      this.dataPath,
      `${this.sessionName}.zip`,
    );
    cleanStaleBrowserLocks(this.userDataDir);
    const localProfileReady = hasUsableLocalProfile(this.userDataDir);
    if (localProfileReady) {
      return;
    }

    const sessionExists = await this.store.sessionExists({
      session: this.sessionName,
    });

    if (await this.isValidPath(this.userDataDir)) {
      await fs.promises
        .rm(this.userDataDir, {
          recursive: true,
          force: true,
          maxRetries: this.rmMaxRetries,
        })
        .catch(() => {});
    }

    if (sessionExists) {
      await this.store.extract({
        session: this.sessionName,
        path: compressedSessionPath,
      });
      await this.unCompressSession(compressedSessionPath);
      cleanStaleBrowserLocks(this.userDataDir);
    } else {
      fs.mkdirSync(this.userDataDir, { recursive: true });
    }
  }

  async unCompressSession(compressedSessionPath) {
    const { maxBytes, maxFiles } = resolveSessionZipLimits();
    try {
      await safeExtractZip(compressedSessionPath, this.userDataDir, {
        maxBytes,
        maxFiles,
      });
    } finally {
      await fs.promises.unlink(compressedSessionPath).catch(() => undefined);
    }
  }

  async disconnect() {
    if (this.backupSync) {
      clearInterval(this.backupSync);
      this.backupSync = null;
    }
    if (this._initialSyncTimer) {
      clearTimeout(this._initialSyncTimer);
      this._initialSyncTimer = null;
    }
    // Preserve MongoDB + local Chromium session on transient disconnects, conflicts, or restarts.
    // Only remove stored credentials when the user explicitly requests an unlink.
    if (!this.manualUnlink) {
      return;
    }
    await super.disconnect();
  }

  async logout() {
    await this.disconnect();
  }

  async destroy() {
    this._destroyed = true;
    if (this.backupSync) {
      clearInterval(this.backupSync);
      this.backupSync = null;
    }
    if (this._initialSyncTimer) {
      clearTimeout(this._initialSyncTimer);
      this._initialSyncTimer = null;
    }
    if (this._syncInFlight) {
      await Promise.race([
        this._syncInFlight.catch(() => undefined),
        new Promise((resolve) => setTimeout(resolve, 4000)),
      ]);
    }
  }

  async forceUnlink() {
    this.manualUnlink = true;
    await this.destroy();
    await this.deleteRemoteSession().catch(() => undefined);
    if (this.userDataDir && (await this.isValidPath(this.userDataDir))) {
      await fs.promises
        .rm(this.userDataDir, {
          recursive: true,
          force: true,
          maxRetries: this.rmMaxRetries,
        })
        .catch(() => {});
    }
    const zipPath = path.join(this.dataPath, `${this.sessionName}.zip`);
    await fs.promises.rm(zipPath, { force: true }).catch(() => undefined);
  }
}

module.exports = {
  PersistentRemoteAuth,
  hasUsableLocalProfile,
};
