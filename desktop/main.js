// The small window as an app: always above the game, with a tray icon and shortcuts that work while playing.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, dialog, globalShortcut, ipcMain, Menu, nativeImage, screen, shell, Tray } from "electron";
import { MIN_WIDTH, OPACITIES, normalizeGoals, placeWindow, readSettings, writeSettings } from "./settings.js";
import { connectSimulator, parsePort } from "./simulator.js";
import { watchUpdates } from "./updates.js";

// Function keys, because Ctrl+Alt types letters on many keyboards.
const SHOW_KEY = "Control+Shift+F9";
const CLICK_KEY = "Control+Shift+F10";
const START_HEIGHT = 200;
const ICON = fileURLToPath(new URL("./icon.png", import.meta.url));
const PRELOAD = fileURLToPath(new URL("./preload.cjs", import.meta.url));
// The page has no title bar, so the window moves by its contents. Links keep working.
const WINDOW_CSS = `
  body.overlay { min-height: 0; user-select: none; }
  .overlay main { -webkit-app-region: drag; }
  .overlay main button { -webkit-app-region: no-drag; }
  html::-webkit-scrollbar { display: none; }
`;

let settingsFile;
let settings;
let window;
let tray;
let simulator;
let updates;
let simulatorUrl = `http://127.0.0.1:${parsePort(process.env.PORT)}`;
let failed = false;
let quitting = false;
/** @type {ReturnType<typeof setTimeout> | null} */
let reloadTimer = null;
/** @type {ReturnType<typeof setTimeout> | null} */
let placeTimer = null;
/** @type {{ x: number, y: number, width: number } | null} */
let pendingPlace = null;
/** What the page can plan for, once it has read a save. @type {{ goal: string, targetId?: string, targets: Array<{ id: string, name: string }> } | null} */
let goals = null;
/** Shortcuts that another program already uses. */
const taken = new Set();

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance", () => { if (window && !window.isDestroyed()) setVisible(true); });
  app.whenReady().then(start).catch(error => {
    const message = error instanceof Error ? error.message : String(error);
    dialog.showErrorBox("Rejected Draft Simulator failed to start", message);
    app.quit();
  });
}

async function start() {
  settingsFile = path.join(app.getPath("userData"), "overlay.json");
  settings = readSettings(settingsFile);
  Menu.setApplicationMenu(null);
  createWindow();
  tray = new Tray(nativeImage.createFromPath(ICON).resize({ width: 32, height: 32 }));
  tray.setToolTip("Rejected Draft: next move");
  tray.on("click", () => {
    if (!window || window.isDestroyed()) return;
    setVisible(!window.isVisible());
  });
  if (!globalShortcut.register(SHOW_KEY, () => {
    if (!window || window.isDestroyed()) return;
    setVisible(!window.isVisible());
  })) taken.add(SHOW_KEY);
  if (!globalShortcut.register(CLICK_KEY, () => {
    if (!window || window.isDestroyed()) return;
    setClickThrough(!settings.clickThrough);
  })) taken.add(CLICK_KEY);
  updateMenu();
  if (!settings.introduced) {
    tray.displayBalloon?.({ iconType: "none", title: "The next move is above your game",
      content: `Drag the window to move it. ${taken.has(SHOW_KEY) ? "Click this icon" : "Press Ctrl+Shift+F9"} to hide it. Right-click this icon for more.` });
    save({ introduced: true });
  }
  if (app.isPackaged && process.env.SIMULATOR_UPDATE_CHECK !== "off") {
    const { default: { autoUpdater } } = await import("electron-updater");
    if (quitting) return;
    updates = watchUpdates({ updater: autoUpdater, onReady: announceUpdate, onError: error => console.error(`Update: ${error.message}`) });
  }
  if (quitting) return;
  simulator = await connectSimulator({ url: simulatorUrl, options: app.isPackaged ? installedServer() : undefined,
    onUrl(url) {
      failed = false;
      simulatorUrl = url;
      load();
    },
    onFailed(error) {
      failed = true;
      updateMenu();
      dialog.showErrorBox("The simulator could not start", `${error.message}\n\nQuit from the tray icon and start the app again.`);
    } });
  if (quitting) {
    void simulator.stop();
    return;
  }
}

/** The installed app keeps its data outside its folder, which every update replaces, and updates itself. */
function installedServer() {
  return { script: path.join(process.resourcesPath, "simulator", "src", "dev-server.js"),
    env: { ...process.env, SIMULATOR_UPDATE_CHECK: "off",
      REJECTED_DRAFT_DATA_DIR: process.env.REJECTED_DRAFT_DATA_DIR ?? path.join(app.getPath("userData"), "data") } };
}

function announceUpdate(version) {
  updateMenu();
  tray.displayBalloon?.({ iconType: "none", title: `Version ${version} is ready`,
    content: "It is installed when you quit. To use it now, right-click this icon and choose the update." });
}

function createWindow() {
  window = new BrowserWindow({
    ...placeWindow(settings, START_HEIGHT, screens()), minWidth: MIN_WIDTH, minHeight: 60,
    show: false, frame: false, skipTaskbar: true, maximizable: false, minimizable: false, fullscreenable: false,
    backgroundColor: "#111311", opacity: settings.opacity, icon: ICON, title: "Next move",
    webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false, preload: PRELOAD },
  });
  // Above other windows that stay on top, including a game that covers the screen.
  window.setAlwaysOnTop(true, "screen-saver");
  window.setIgnoreMouseEvents(settings.clickThrough);
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (isOwnPage(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  window.webContents.on("will-navigate", event => event.preventDefault());
  window.webContents.on("did-finish-load", () => { void window.webContents.insertCSS(WINDOW_CSS); });
  // The server can be a moment late after a restart.
  window.webContents.on("did-fail-load", (_event, code, _text, _url, isMainFrame) => {
    if (isMainFrame && code !== -3 && !quitting) {
      if (reloadTimer) clearTimeout(reloadTimer);
      reloadTimer = setTimeout(() => {
        reloadTimer = null;
        load();
      }, 2000);
    }
  });
  // The window is as tall as its contents, capped to the current display's work area.
  ipcMain.on("content-height", (event, height) => {
    if (!window || window.isDestroyed() || event.sender !== window.webContents) return;
    if (!Number.isInteger(height) || height <= 0) return;
    const bounds = window.getBounds();
    const maxHeight = Math.max(60, screen.getDisplayMatching(bounds).workArea.height);
    const clamped = Math.min(maxHeight, Math.max(60, height));
    if (clamped !== bounds.height) window.setSize(bounds.width, clamped);
  });
  ipcMain.on("goals", (event, received) => {
    if (!window || window.isDestroyed() || event.sender !== window.webContents) return;
    const normalized = normalizeGoals(received);
    if (!normalized || JSON.stringify(normalized) === JSON.stringify(goals)) return;
    goals = normalized;
    updateMenu();
  });
  window.once("ready-to-show", () => setVisible(true));
  window.on("moved", rememberPlace);
  window.on("resized", rememberPlace);
  window.on("close", event => {
    if (quitting) return;
    event.preventDefault();
    setVisible(false);
  });
}

function load() {
  if (reloadTimer) {
    clearTimeout(reloadTimer);
    reloadTimer = null;
  }
  if (!quitting && !failed && window && !window.isDestroyed()) window.loadURL(`${simulatorUrl}/overlay`).catch(() => {}); // did-fail-load tries again.
}

function isOwnPage(url) {
  try {
    return new URL(url).origin === new URL(simulatorUrl).origin;
  } catch {
    return false;
  }
}

function screens() {
  const main = screen.getPrimaryDisplay();
  return [main, ...screen.getAllDisplays().filter(({ id }) => id !== main.id)].map(({ workArea }) => workArea);
}

function save(changes) {
  settings = { ...settings, ...changes };
  try {
    writeSettings(settingsFile, settings);
  } catch (/** @type {any} */ error) {
    console.error(`Could not save the window settings: ${error?.message ?? String(error)}`);
  }
}

function rememberPlace() {
  if (!window || window.isDestroyed()) return;
  const { x, y, width } = window.getBounds();
  pendingPlace = { x, y, width };
  if (placeTimer) clearTimeout(placeTimer);
  placeTimer = setTimeout(flushPlace, 250);
}

function flushPlace() {
  if (placeTimer) {
    clearTimeout(placeTimer);
    placeTimer = null;
  }
  if (!pendingPlace) return;
  const next = pendingPlace;
  pendingPlace = null;
  save(next);
}

function setVisible(visible) {
  if (!window || window.isDestroyed()) return;
  // The game keeps the keyboard.
  if (visible) window.showInactive();
  else window.hide();
  updateMenu();
}

function setClickThrough(clickThrough) {
  if (!window || window.isDestroyed()) return;
  window.setIgnoreMouseEvents(clickThrough);
  save({ clickThrough });
  updateMenu();
}

function setOpacity(opacity) {
  if (!window || window.isDestroyed()) return;
  window.setOpacity(opacity);
  save({ opacity });
}

function resetPlace() {
  if (!window || window.isDestroyed()) return;
  if (placeTimer) {
    clearTimeout(placeTimer);
    placeTimer = null;
  }
  pendingPlace = null;
  save({ x: null, y: null });
  window.setBounds(placeWindow(settings, window.getSize()[1], screens()));
  setVisible(true);
}

function goalMenu(current) {
  const activeGoal = current.goal === "pending_q" ? "board" : current.goal;
  const item = (label, goal, targetId) => ({ label: label.replaceAll("&", "&&"), type: "radio",
    checked: activeGoal === goal && (goal !== "target" || current.targetId === targetId),
    click: () => {
      if (!window || window.isDestroyed()) return;
      window.webContents.send("goal", { goal, targetId });
    } });
  return { label: "Goal", submenu: [
    item("Farm the current board", "board"),
    item("Beat the Artist", "artist"),
    ...current.targets.map(({ id, name }) => item(`Beat ${name}`, "target", id)),
  ] };
}

function updateMenu() {
  if (!tray || !window || window.isDestroyed()) return;
  const shortcut = accelerator => (taken.has(accelerator) ? {} : { accelerator });
  const update = updates?.ready();
  const template = [
    ...(update ? [{ label: `Restart and update to ${update}`, click: () => updates.install() }, { type: "separator" }] : []),
    ...(goals ? [goalMenu(goals), { type: "separator" }] : []),
    { label: "Show the window", type: "checkbox", checked: window.isVisible(), ...shortcut(SHOW_KEY), click: ({ checked }) => setVisible(checked) },
    { label: "Let clicks through to the game", type: "checkbox", checked: settings.clickThrough, ...shortcut(CLICK_KEY),
      click: ({ checked }) => setClickThrough(checked) },
    { label: "Opacity", submenu: OPACITIES.map(opacity => ({ label: `${opacity * 100}%`, type: "radio", checked: opacity === settings.opacity,
      click: () => setOpacity(opacity) })) },
    { label: "Move to the top right corner", click: resetPlace },
    { type: "separator" },
    { label: "Open the dashboard", enabled: !failed, click: () => { void shell.openExternal(simulatorUrl); } },
    { label: "Quit", click: () => app.quit() },
  ];
  tray.setContextMenu(Menu.buildFromTemplate(template));
}

app.on("before-quit", event => {
  if (quitting) return;
  quitting = true;
  globalShortcut.unregisterAll();
  if (reloadTimer) {
    clearTimeout(reloadTimer);
    reloadTimer = null;
  }
  flushPlace();
  if (!simulator) return;
  event.preventDefault();
  // A server that does not answer must not keep the app open.
  void Promise.race([simulator.stop(), new Promise(resolve => { setTimeout(resolve, 4000); })]).then(() => app.quit());
});
app.on("will-quit", () => {
  updates?.stop();
  globalShortcut.unregisterAll();
});
