// Extension Clark : Clark agit dans SES onglets de ton Chrome (groupe « Clark »), jamais dans les tiens.
//
// - L'extension va chercher ses commandes chez Clark (adresse locale, jeton de Réglages › Connexions) ;
//   Clark ne peut pas l'appeler : aucun port n'est ouvert dans Chrome.
// - Les gestes passent par le protocole de débogage de Chrome, sur les onglets de Clark seulement (Chrome
//   affiche alors sa barre « Clark a commencé à déboguer ce navigateur » : la fermer coupe Clark de l'onglet).
// - Sites sensibles : la liste arrive avec chaque commande. Un onglet sensible n'est ni lu, ni capturé, ni touché.
// Les règles d'accord (envoyer, payer, se connecter…) et le refus des mots de passe sont appliqués par Clark,
// avant que la commande parte.

const VERSION = chrome.runtime.getManifest().version;
const DEFAULT_SERVER = "http://127.0.0.1:4310";
const VIEW = { width: 1280, height: 800 };

let rules = [];
let looping = false;
const attached = new Set();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── État gardé entre deux réveils du service worker ─────────────────────

async function owned() {
  const { tabIds = [], current = null } = await chrome.storage.session.get(["tabIds", "current"]);
  return { tabIds, current };
}
async function saveOwned(tabIds, current) {
  await chrome.storage.session.set({ tabIds, current });
}
async function liveOwned() {
  const { tabIds, current } = await owned();
  const live = [];
  for (const id of tabIds) {
    const t = await chrome.tabs.get(id).catch(() => null);
    if (t) live.push(t);
  }
  const ids = live.map((t) => t.id);
  const cur = ids.includes(current) ? current : (ids.at(-1) ?? null);
  if (ids.length !== tabIds.length || cur !== current) await saveOwned(ids, cur);
  return { tabs: live, current: cur };
}

// ── Sites sensibles ─────────────────────────────────────────────────────

function host(url) {
  try {
    return new URL(url).hostname.toLowerCase().replace(/\.$/, "");
  } catch {
    return null;
  }
}
function sensitive(url) {
  const h = host(url);
  if (!h) return false;
  return rules.some((d) => h === d || h.endsWith("." + d));
}

async function tabsInfo() {
  const { tabs, current } = await liveOwned();
  // Un onglet sensible : seulement son adresse, pour que Clark le reconnaisse et le ferme. Jamais son titre.
  return tabs.map((t) => ({ id: "t" + t.id, url: t.pendingUrl || t.url || "", title: sensitive(t.url) ? "" : t.title || "", active: t.id === current }));
}

// ── Onglets de Clark ────────────────────────────────────────────────────

async function ensure() {
  const { tabs, current } = await liveOwned();
  if (tabs.length) return current;
  const tab = await chrome.tabs.create({ url: "about:blank", active: false });
  try {
    const group = await chrome.tabs.group({ tabIds: [tab.id] });
    await chrome.tabGroups.update(group, { title: "Clark", color: "blue", collapsed: false });
  } catch {}
  await saveOwned([tab.id], tab.id);
  return tab.id;
}

async function currentTab() {
  const { current } = await liveOwned();
  if (current === null) throw new Error("Clark n'a pas d'onglet ouvert.");
  const tab = await chrome.tabs.get(current);
  if (sensitive(tab.pendingUrl || tab.url)) throw new Error("Site sensible : l'extension ne lit ni ne touche cet onglet.");
  return tab;
}

// Un nouvel onglet ouvert depuis un onglet de Clark (lien, fenêtre de connexion) devient le sien.
chrome.tabs.onCreated.addListener(async (tab) => {
  const { tabIds } = await owned();
  if (!tab.openerTabId || !tabIds.includes(tab.openerTabId)) return;
  await saveOwned([...tabIds, tab.id], tab.id);
  try {
    if (tab.groupId === -1) {
      const opener = await chrome.tabs.get(tab.openerTabId);
      if (opener.groupId !== -1) await chrome.tabs.group({ tabIds: [tab.id], groupId: opener.groupId });
    }
  } catch {}
});
chrome.tabs.onRemoved.addListener(async (id) => {
  attached.delete(id);
  const { tabIds, current } = await owned();
  if (!tabIds.includes(id)) return;
  const rest = tabIds.filter((t) => t !== id);
  await saveOwned(rest, current === id ? (rest.at(-1) ?? null) : current);
});
// Tu as fermé la barre de débogage : l'onglet n'est plus à Clark (il en ouvrira un autre s'il en a besoin).
chrome.debugger.onDetach.addListener(async ({ tabId }, reason) => {
  attached.delete(tabId);
  if (reason !== "canceled_by_user") return;
  const { tabIds, current } = await owned();
  const rest = tabIds.filter((t) => t !== tabId);
  await saveOwned(rest, current === tabId ? (rest.at(-1) ?? null) : current);
});

// ── Protocole de débogage ───────────────────────────────────────────────

async function cdp(tabId, method, params = {}) {
  if (!attached.has(tabId)) {
    await chrome.debugger.attach({ tabId }, "1.3").catch((e) => {
      if (!String(e?.message || e).includes("already attached")) throw e;
    });
    attached.add(tabId);
    // Taille fixe : les captures et les clics du mode vision se rapportent à 1280 × 800.
    await chrome.debugger.sendCommand({ tabId }, "Emulation.setDeviceMetricsOverride", { ...VIEW, deviceScaleFactor: 1, mobile: false }).catch(() => {});
  }
  return chrome.debugger.sendCommand({ tabId }, method, params);
}

async function evaluate(tabId, expression) {
  const r = await cdp(tabId, "Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description?.split("\n")[0] || "Erreur dans la page.");
  return r.result?.value;
}

const KEYS = {
  Enter: { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" },
  Escape: { key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 },
  Tab: { key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 },
  "Shift+Tab": { key: "Tab", code: "Tab", windowsVirtualKeyCode: 9, modifiers: 8 },
  Backspace: { key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 },
  ArrowDown: { key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40 },
  ArrowUp: { key: "ArrowUp", code: "ArrowUp", windowsVirtualKeyCode: 38 },
  ArrowLeft: { key: "ArrowLeft", code: "ArrowLeft", windowsVirtualKeyCode: 37 },
  ArrowRight: { key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 },
  Home: { key: "Home", code: "Home", windowsVirtualKeyCode: 36 },
  End: { key: "End", code: "End", windowsVirtualKeyCode: 35 },
  PageDown: { key: "PageDown", code: "PageDown", windowsVirtualKeyCode: 34 },
  PageUp: { key: "PageUp", code: "PageUp", windowsVirtualKeyCode: 33 },
  Space: { key: " ", code: "Space", windowsVirtualKeyCode: 32, text: " " },
};

async function pressKey(tabId, name) {
  const k = KEYS[name];
  if (!k) throw new Error("Touche non prise en charge : " + name);
  const base = { key: k.key, code: k.code, windowsVirtualKeyCode: k.windowsVirtualKeyCode, modifiers: k.modifiers || 0 };
  await cdp(tabId, "Input.dispatchKeyEvent", { type: k.text ? "keyDown" : "rawKeyDown", ...base, ...(k.text ? { text: k.text } : {}) });
  await cdp(tabId, "Input.dispatchKeyEvent", { type: "keyUp", ...base });
}

async function waitLoaded(tabId, ms) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const t = await chrome.tabs.get(tabId).catch(() => null);
    if (!t) return;
    if (t.status === "complete") return;
    await sleep(200);
  }
}

async function settle(tabId) {
  await waitLoaded(tabId, 10_000);
  // La page a pu changer d'adresse : un site sensible n'est pas même interrogé.
  const t = await chrome.tabs.get(tabId).catch(() => null);
  if (t && !sensitive(t.pendingUrl || t.url)) {
    const until = Date.now() + 10_000;
    while (Date.now() < until) {
      const state = await evaluate(tabId, "document.readyState").catch(() => "loading");
      if (state !== "loading") break;
      await sleep(200);
    }
  }
  await sleep(600);
}

// ── Commandes ───────────────────────────────────────────────────────────

const tabNumber = (id) => {
  const n = Number(String(id || "").replace(/^t/, ""));
  if (!Number.isInteger(n)) throw new Error("Onglet invalide.");
  return n;
};

async function run(cmd) {
  const p = cmd.params || {};
  switch (cmd.method) {
    case "ensure":
      await ensure();
      return true;
    case "tabs":
      return true;
    case "open": {
      if (!/^https?:\/\//i.test(p.url) || sensitive(p.url)) throw new Error("Adresse refusée par l'extension.");
      const tab = await chrome.tabs.get(await ensure());
      await chrome.tabs.update(tab.id, { url: p.url });
      await sleep(300);
      await waitLoaded(tab.id, 30_000);
      return true;
    }
    case "settle": {
      const { current } = await liveOwned();
      if (current !== null) await settle(current);
      return true;
    }
    case "eval":
      return evaluate((await currentTab()).id, String(p.expression));
    case "mouse": {
      const tab = await currentTab();
      const x = Number(p.x), y = Number(p.y);
      if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error("Position invalide.");
      await cdp(tab.id, "Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
      if (p.type === "click") {
        await cdp(tab.id, "Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
        await cdp(tab.id, "Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
      } else if (p.type === "wheel") {
        await cdp(tab.id, "Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX: 0, deltaY: Number(p.dy) || 0 });
      }
      return true;
    }
    case "insertText": {
      const tab = await currentTab();
      const text = String(p.text ?? "");
      if (p.slowly) {
        for (const ch of text) {
          await cdp(tab.id, "Input.insertText", { text: ch });
          await sleep(40);
        }
      } else await cdp(tab.id, "Input.insertText", { text });
      return true;
    }
    case "key":
      await pressKey((await currentTab()).id, String(p.key));
      return true;
    case "back": {
      const tab = await currentTab();
      await chrome.tabs.goBack(tab.id).catch(() => {});
      await sleep(300);
      await waitLoaded(tab.id, 15_000);
      return true;
    }
    case "screenshot": {
      const tab = await currentTab();
      const r = await cdp(tab.id, "Page.captureScreenshot", { format: "jpeg", quality: 70 });
      return r.data;
    }
    case "resize": {
      const tab = await currentTab();
      await cdp(tab.id, "Emulation.setDeviceMetricsOverride", { width: Number(p.width) || VIEW.width, height: Number(p.height) || VIEW.height, deviceScaleFactor: 1, mobile: false });
      return true;
    }
    case "switchTab": {
      const id = tabNumber(p.id);
      const { tabs } = await liveOwned();
      const tab = tabs.find((t) => t.id === id);
      if (!tab) throw new Error("Cet onglet n'est pas à Clark.");
      if (sensitive(tab.url)) throw new Error("Site sensible : l'extension ne passe pas sur cet onglet.");
      await saveOwned(tabs.map((t) => t.id), id);
      return true;
    }
    case "closeTab": {
      const id = tabNumber(p.id);
      const { tabs } = await liveOwned();
      if (!tabs.some((t) => t.id === id)) throw new Error("Cet onglet n'est pas à Clark.");
      if (tabs.length > 1) await chrome.tabs.remove(id);
      else if (p.force) await chrome.tabs.update(id, { url: "about:blank" });
      else throw new Error("C'est le dernier onglet de Clark : je ne le ferme pas.");
      return true;
    }
    case "close": {
      const { tabs } = await liveOwned();
      for (const t of tabs) await chrome.tabs.remove(t.id).catch(() => {});
      await saveOwned([], null);
      return true;
    }
    default:
      throw new Error("Commande inconnue : " + cmd.method);
  }
}

// ── Boucle : demander une commande à Clark, l'exécuter, rendre le résultat ──

async function settings() {
  const { token = "", server = DEFAULT_SERVER } = await chrome.storage.local.get(["token", "server"]);
  return { token: token.trim(), server: server.replace(/\/+$/, "") || DEFAULT_SERVER };
}

async function post(server, token, path, body) {
  return fetch(server + path, { method: "POST", headers: { "Content-Type": "application/json", "X-Clark-Extension": token }, body: JSON.stringify(body) });
}

async function status(text, ok) {
  await chrome.storage.session.set({ status: { text, ok, at: Date.now() } });
  await chrome.action.setBadgeText({ text: ok ? "" : "!" }).catch(() => {});
}

async function loop() {
  if (looping) return;
  looping = true;
  try {
    for (;;) {
      // Un appel à Chrome à chaque tour : le service worker n'est pas endormi pendant qu'il attend Clark.
      await chrome.runtime.getPlatformInfo();
      const { token, server } = await settings();
      if (!token) {
        await status("Pas encore relié : colle le jeton de Clark.", false);
        await sleep(5000);
        continue;
      }
      let res;
      try {
        res = await post(server, token, "/extension/poll", { version: VERSION, tabs: await tabsInfo() });
      } catch {
        await status("Clark ne répond pas (il est arrêté ?).", false);
        await sleep(5000);
        continue;
      }
      if (res.status === 403) {
        await status("Jeton refusé : recopie celui de Réglages › Connexions.", false);
        await sleep(10_000);
        continue;
      }
      if (res.status === 204) {
        await status("Relié à Clark.", true);
        continue;
      }
      if (!res.ok) {
        await status(`Clark a répondu ${res.status}.`, false);
        await sleep(5000);
        continue;
      }
      await status("Relié à Clark.", true);
      const cmd = await res.json();
      if (Array.isArray(cmd.rules)) {
        rules = cmd.rules.map((d) => String(d).toLowerCase());
        await chrome.storage.session.set({ rules });
      }
      let out;
      try {
        out = { ok: true, value: await run(cmd) };
      } catch (e) {
        out = { ok: false, error: String(e?.message || e) };
      }
      await post(server, token, "/extension/result", { id: cmd.id, version: VERSION, tabs: await tabsInfo(), ...out }).catch(() => {});
    }
  } finally {
    looping = false;
  }
}

// Réveil de secours : si Chrome a endormi le service worker, l'alarme relance la boucle.
chrome.alarms.create("clark", { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener(() => void loop());
chrome.runtime.onStartup.addListener(() => void loop());
chrome.runtime.onInstalled.addListener(() => void loop());
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && (changes.token || changes.server)) // Les règles reçues survivent au sommeil du service worker.
chrome.storage.session.get("rules").then(({ rules: saved }) => {
  if (Array.isArray(saved) && !rules.length) rules = saved;
  void loop();
});
});
// Les règles reçues survivent au sommeil du service worker.
chrome.storage.session.get("rules").then(({ rules: saved }) => {
  if (Array.isArray(saved) && !rules.length) rules = saved;
  void loop();
});
