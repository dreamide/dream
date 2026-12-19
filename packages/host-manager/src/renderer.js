const select = (selector) => document.querySelector(selector);
const form = select("form");
const automatic = select("#automatic");
const action = (name) => select(`[data-action="${name}"]`);
let busy = false;

function render(host) {
  select("main").hidden = false;
  select("#name").textContent = host.name || "This computer";
  select("#state").textContent = host.running ? "Running" : "Stopped";
  select("#state").classList.toggle("online", host.running);
  select("#details").textContent = host.running
    ? [
        host.version && `v${host.version}`,
        `PID ${host.pid}`,
        host.external && "Managed externally",
      ]
        .filter(Boolean)
        .join("  ·  ")
    : "Start this host to work locally or share it with other devices.";
  automatic.checked = host.automatic;
  action("start").hidden = host.running;
  action("stop").hidden = action("restart").hidden =
    !host.running || host.external;
  action("logs").hidden = !host.running || host.external;
  select("#sharing").hidden = !host.running;
  const ready = host.phase === "ready";
  select("#phase").textContent =
    {
      ready: "Online",
      checking: "Connecting…",
      off: "Off",
      notReady: "Unavailable",
    }[host.phase] ?? "";
  select("#phase").classList.toggle("online", ready);
  select("#description").textContent = host.locked
    ? `Controlled by startup options ${host.locked}`
    : "Anyone with the relay API key can access your projects and run commands on this computer.";
  select("#address").textContent = host.enabled
    ? host.address
    : host.configured
      ? host.relayUrl
      : "";
  select("#problem").textContent = host.problem || "";
  action("web").hidden = !ready || !host.address;
  action("disable").hidden = !host.enabled || !!host.locked;
  action("enable").hidden = action("forget").hidden =
    host.enabled || !host.configured || !!host.locked;
  const setup =
    host.running && !host.locked && !host.configured && !host.enabled;
  if (setup && form.hidden) {
    form.elements.computer.value = host.name || "";
    form.elements.relay.value = host.relayUrl || "";
  }
  form.hidden = !setup;
  if (!setup) form.reset();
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
form.addEventListener("submit", (event) => {
  event.preventDefault();
  const apiKey = form.elements.key.value;
  form.elements.key.value = "";
  void run("register", {
    name: form.elements.computer.value,
    relayUrl: form.elements.relay.value,
    apiKey,
  });
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden) form.elements.key.value = "";
  else void run("status");
});
void run("status");
