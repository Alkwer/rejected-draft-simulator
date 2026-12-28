// @ts-check
// Ask GitHub whether a newer simulator has been released. Nothing about the player or the save is sent.
const REPOSITORY = "Alkwer/rejected-draft-simulator";
const FOUND_MS = 24 * 3600_000;
const FAILED_MS = 3600_000;

/** @param {string} version @returns {number[] | null} */
function parts(version) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(version);
  return match && match.slice(1).map(Number);
}

/** @param {string} latest @param {string} current */
export function isNewerRelease(latest, current) {
  const [left, right] = [parts(latest), parts(current.replace(/-.*$/, ""))];
  if (!left || !right) return false;
  const index = left.findIndex((value, at) => value !== right[at]);
  // The final release follows its own pre-releases.
  return index < 0 ? current.includes("-") : left[index] > right[index];
}

/**
 * Remembers the answer for a day, or for an hour after a failure.
 * @param {{ current: string, fetchImpl?: typeof fetch, now?: () => number }} options
 */
export function createReleaseCheck({ current, fetchImpl = fetch, now = Date.now }) {
  /** @type {{ version: string, url: string } | null} */
  let release = null;
  let nextAt = -Infinity;
  /** @type {Promise<void> | null} */
  let pending = null;
  async function load() {
    try {
      const response = await fetchImpl(`https://api.github.com/repos/${REPOSITORY}/releases/latest`,
        { headers: { accept: "application/vnd.github+json" }, signal: AbortSignal.timeout(5000) });
      const tag = response.ok ? (await response.json())?.tag_name : null;
      if (typeof tag !== "string" || !parts(tag)) throw new Error("No release found.");
      release = { version: tag.replace(/^v/, ""), url: `https://github.com/${REPOSITORY}/releases/tag/${tag}` };
      nextAt = now() + FOUND_MS;
    } catch { nextAt = now() + FAILED_MS; } // Offline or rate limited: keep the last answer.
  }
  return async function check() {
    if (now() >= nextAt) await (pending ??= load().finally(() => { pending = null; }));
    return release && isNewerRelease(release.version, current) ? release : null;
  };
}
