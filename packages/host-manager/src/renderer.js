const select = (selector) => document.querySelector(selector);
const automatic = select("#automatic");
const action = (name) => select(`[data-action="${name}"]`);
let busy = false;

function render(host) {
  select("main").hidden = false;
  select("#name").textContent = "This computer";
  select("#state").textContent = host.running ? "Running" : "Stopped";
  select("#state").classList.toggle("online", host.running);
  select("#details").textContent = host.running
    ? [
        host.version && `v${host.version}`,
        `PID ${host.pid}`,
        host.external && "Managed externally",
        host.problem &&
          (host.external
            ? host.problem
            : "Restart this Host to update it after active work finishes."),
      ]
        .filter(Boolean)
        .join("  ·  ")
    : "Start this host to work locally.";
  automatic.checked = host.automatic;
  action("start").hidden = host.running;
  action("stop").hidden = action("restart").hidden =
    !host.running || host.external;
  action("logs").hidden = !host.running || host.external;
}

async function run(name, payload) {
  if (busy) return;
  busy = true;
  const error = select("#error");
  const controls = document.querySelectorAll("button,input");
  for (const control of controls) control.disabled = true;
  try {
    render(await window.hostManager(name, payload));
    error.hidden = true;
  } catch (reason) {
    error.textContent = reason.message.replace(
      /^Error invoking remote method '[^']+': (?:Error: )?/,
      "",
    );
    error.hidden = false;
    if (name === "automatic") automatic.checked = !payload;
  } finally {
    busy = false;
    for (const control of controls) control.disabled = false;
  }
}

for (const button of document.querySelectorAll("[data-action]")) {
  button.addEventListener("click", () => run(button.dataset.action));
}
automatic.addEventListener("change", () => run("automatic", automatic.checked));
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) void run("status");
});
void run("status");
