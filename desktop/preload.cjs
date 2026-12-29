// Tells the app how tall the page is, so the window can follow it.
const { ipcRenderer } = require("electron");

window.addEventListener("DOMContentLoaded", () => {
  new ResizeObserver(() => ipcRenderer.send("content-height", Math.ceil(document.body.getBoundingClientRect().height))).observe(document.body);
});
