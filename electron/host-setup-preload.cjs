const { ipcRenderer } = require("electron");
window.addEventListener("DOMContentLoaded", () => {
  document.querySelector("form").onsubmit = (event) => {
    event.preventDefault();
    const value = document.querySelector("input").value.trim();
    if (value) ipcRenderer.send("setup:submit", value);
  };
  document.querySelector('button[type="button"]').onclick = () =>
    window.close();
  window.onkeydown = (event) => {
    if (event.key === "Escape") window.close();
  };
});
