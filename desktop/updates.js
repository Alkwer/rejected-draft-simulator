// @ts-check
// Downloads new releases in the background. They are installed when the app quits.

const CHECK_MS = 24 * 60 * 60_000;

/**
 * @param {{ updater: any, onReady: (version: string) => void, onError: (error: Error) => void, checkMs?: number }} options
 * @returns {{ ready: () => string | null, install: () => void, stop: () => void }}
 */
export function watchUpdates({ updater, onReady, onError, checkMs = CHECK_MS }) {
  /** @type {string | null} */
  let version = null;
  updater.autoDownload = true;
  updater.autoInstallOnAppQuit = true;
  updater.on("update-downloaded", (/** @type {{ version: string }} */ info) => {
    if (version === info.version) return;
    version = info.version;
    onReady(info.version);
  });
  // Without a connection the next check tries again.
  updater.on("error", onError);
  const check = async () => {
    try {
      // The download runs on after the check and can fail on its own.
      await (await updater.checkForUpdates())?.downloadPromise;
    } catch { /* "error" has already reported it. */ }
  };
  void check();
  const timer = setInterval(() => void check(), checkMs);
  timer.unref?.();
  return {
    ready: () => version,
    // Installs without questions and opens the app again.
    install: () => updater.quitAndInstall(true, true),
    stop: () => clearInterval(timer),
  };
}
