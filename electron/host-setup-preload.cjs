const { ipcRenderer } = require("electron");
window.addEventListener("DOMContentLoaded", () => {
  document.querySelector("form").onsubmit = (event) => {
    event.preventDefault();
    ipcRenderer.send(
      "setup:submit",
      document.querySelector("input").value.trim(),
    );
  };
  document.querySelector('button[type="button"]').onclick = () =>
    window.close();
  window.onkeydown = (event) => {
    if (event.key === "Escape") window.close();
  };
});
