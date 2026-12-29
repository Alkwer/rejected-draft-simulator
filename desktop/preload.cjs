// Tells the app how tall the page is and which goals it can have, and passes on the goal chosen in the tray menu.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("desktop", {
  showGoals: goals => ipcRenderer.send("goals", goals),
  onGoal: choose => { ipcRenderer.on("goal", (_event, goal) => choose(goal)); },
});

window.addEventListener("DOMContentLoaded", () => {
  new ResizeObserver(() => ipcRenderer.send("content-height", Math.ceil(document.body.getBoundingClientRect().height))).observe(document.body);
});
