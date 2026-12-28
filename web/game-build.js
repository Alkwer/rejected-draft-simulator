// Tell the player when Steam has installed another build of the game than the one in the catalog.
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

export function initGameBuild({ api, refresh }) {
  const notice = document.querySelector("#gameBuildNotice"), message = document.querySelector("#gameBuildMessage");
  async function check() {
    let build;
    // When the game or the server cannot answer, keep the notice as it is until the next check.
    try { build = await api("/api/game-build"); } catch { return; }
    if (build.unreadable) return;
    const text = gameBuildMessage(build);
    if (message.textContent !== text) message.textContent = text;
    notice.hidden = !text;
  }
  document.querySelector("#gameBuildRefresh").addEventListener("click", refresh);
  setInterval(() => { if (!document.hidden) void check(); }, CHECK_EVERY_MS);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) void check(); });
  void check();
  return check;
}
