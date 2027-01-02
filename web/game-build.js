// Tell the player when Steam has installed another build of the game than the one in the catalog,
// when a new version still needs its Q forecasts checked, and when a newer simulator is out.
const CHECK_EVERY_MS = 5 * 60_000;

export function gameBuildMessage({ stale, installed, catalog }) {
  if (!stale || !installed) return "";
  // A hotfix can keep the version number, so name the builds then.
  const byVersion = installed.gameVersion && catalog.gameVersion && installed.gameVersion !== catalog.gameVersion;
  const name = ({ gameVersion, buildId }) => byVersion ? gameVersion : `build ${buildId}`;
  if (!byVersion && (!installed.buildId || !catalog.buildId || installed.buildId === catalog.buildId)) {
    return "The installed game has changed since its data was read. Forecasts still use the old data.";
  }
  return `Steam installed ${name(installed)}. Forecasts still use data from ${name(catalog)}.`;
}

/** Refreshing the data comes first: the check needs the catalog of the installed game. */
export function gameCheckMessage({ stale, forecastsQ, catalog }) {
  return stale || forecastsQ !== false ? "" : `Quintessence forecasts are off: ${catalog.gameVersion ?? "this game version"} has not been checked yet.`;
}

export function initGameBuild({ api, refresh, checked }) {
  const checkNotice = document.querySelector("#gameCheckNotice"), checkMessage = document.querySelector("#gameCheckMessage");
  const checkButton = document.querySelector("#gameCheckRun");
  // The result stays visible until the build or the catalog changes.
  let result = null;
  const notice = document.querySelector("#gameBuildNotice"), message = document.querySelector("#gameBuildMessage");
  async function check() {
    let build;
    // When the game or the server cannot answer, keep the notice as it is until the next check.
    try { build = await api("/api/game-build"); } catch { return; }
    if (build.unreadable) return;
    const text = gameBuildMessage(build);
    if (message.textContent !== text) message.textContent = text;
    notice.hidden = !text;
    const unchecked = gameCheckMessage(build), key = JSON.stringify(build.catalog);
    if (result && (!unchecked || result.key !== key)) result = null;
    if (!checkButton.disabled) checkMessage.textContent = result?.text ?? unchecked;
    checkButton.dataset.catalog = key;
    checkNotice.hidden = !unchecked;
  }
  document.querySelector("#gameBuildRefresh").addEventListener("click", refresh);
  checkButton.addEventListener("click", async () => {
    const key = checkButton.dataset.catalog;
    checkButton.disabled = true;
    checkMessage.textContent = "Comparing Quintessence production with the installed game. This can take a minute.";
    try {
      const { matches } = await api("/api/game-check", { method: "POST" });
      if (matches) checked();
      else result = { key, text: "The game now produces Quintessence differently, so its forecasts stay off. Look for a newer simulator." };
    } catch (error) {
      result = { key, text: `The check did not finish: ${error.message}` };
    }
    checkButton.disabled = false;
    await check();
  });
  setInterval(() => { if (!document.hidden) void check(); }, CHECK_EVERY_MS);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) void check(); });
  void check();
  return check;
}

/** One quiet line per release, until the player hides it. */
export async function initAppUpdate({ api }) {
  const HIDDEN_KEY = "hidden-simulator-release";
  const notice = document.querySelector("#appUpdateNotice");
  let release;
  try { ({ release } = await api("/api/app-update")); } catch { return; }
  if (!release) return;
  let releaseUrl;
  try {
    releaseUrl = new URL(release.url);
  } catch {
    notice.hidden = true;
    return;
  }
  if (releaseUrl.protocol !== "https:") {
    notice.hidden = true;
    return;
  }
  try { if (window.localStorage.getItem(HIDDEN_KEY) === release.version) return; } catch { /* Without storage the line returns next time. */ }
  document.querySelector("#appUpdateMessage").textContent = `Simulator ${release.version} is available.`;
  document.querySelector("#appUpdateLink").href = releaseUrl.href;
  document.querySelector("#appUpdateHide").addEventListener("click", () => {
    notice.hidden = true;
    try { window.localStorage.setItem(HIDDEN_KEY, release.version); } catch { /* See above. */ }
  });
  notice.hidden = false;
}
