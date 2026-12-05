const $ = (id) => document.getElementById(id);

async function load() {
  const { token = "", server = "" } = await chrome.storage.local.get(["token", "server"]);
  $("token").value = token;
  $("server").value = server;
  show();
}

async function show() {
  const { status } = await chrome.storage.session.get("status");
  const box = $("status");
  box.textContent = status ? status.text : "En attente…";
  box.className = status?.ok ? "ok" : "";
}

$("f").addEventListener("submit", async (e) => {
  e.preventDefault();
  await chrome.storage.local.set({ token: $("token").value.trim(), server: $("server").value.trim() });
  $("status").textContent = "Enregistré, connexion…";
  setTimeout(show, 1500);
});
chrome.storage.onChanged.addListener((_c, area) => area === "session" && show());
load();
