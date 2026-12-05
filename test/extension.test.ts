import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { BrowserDriver } from "../src/browser/driver.ts";
import { ExtensionBridge, ExtensionDriver, SwitchDriver, browserMode, type ExtensionCommand } from "../src/browser/extension.ts";
import { BrowserService } from "../src/browser/service.ts";
import type { Config } from "../src/config.ts";
import type { executeTask } from "../src/core/agent.ts";
import { Conversation } from "../src/core/conversation.ts";
import { createHub } from "../src/core/hub.ts";
import { startWeb } from "../src/gateway/web.ts";
import { Store } from "../src/memory/store.ts";
import { TaskJournal } from "../src/tasks/journal.ts";

const tmp = () => mkdtempSync(join(tmpdir(), "clark-ext-"));

/** Une fausse extension : elle répond aux commandes avec la fonction donnée, comme le ferait background.js. */
function fakeExtension(bridge: ExtensionBridge, answer: (c: ExtensionCommand) => unknown, tabs = [{ id: "t1", url: "https://vercel.com/", title: "Vercel", active: true }]) {
  const seen: ExtensionCommand[] = [];
  let on = true;
  void (async () => {
    while (on) {
      const cmd = await bridge.poll({ tabs, version: "0.1.0" }, 50);
      if (!cmd) continue;
      seen.push(cmd);
      try {
        bridge.result({ id: cmd.id, ok: true, value: answer(cmd), tabs });
      } catch (e) {
        bridge.result({ id: cmd.id, ok: false, error: (e as Error).message, tabs });
      }
    }
  })();
  return { seen, stop: () => (on = false) };
}

test("pont : jeton créé à la demande (0600), comparé en temps constant, renouvelable", () => {
  const dir = tmp();
  try {
    const file = join(dir, "data", "extension-token");
    const b = new ExtensionBridge(file);
    const token = b.secret();
    assert.match(token, /^[0-9a-f]{48}$/);
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.equal(readFileSync(file, "utf8").trim(), token);
    assert.ok(b.authorized(token));
    assert.ok(!b.authorized("faux"));
    assert.ok(!b.authorized(undefined));
    assert.equal(new ExtensionBridge(file).secret(), token, "relu au démarrage suivant");
    const next = b.renew();
    assert.notEqual(next, token);
    assert.ok(!b.authorized(token), "l'ancien jeton ne marche plus");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("pont : sans extension reliée, aucune commande ne part ; une commande porte les règles des sites sensibles", async () => {
  const dir = tmp();
  try {
    const b = new ExtensionBridge(join(dir, "t"));
    await assert.rejects(b.call("ensure"), /ne répond pas/);
    const ext = fakeExtension(b, () => true);
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(b.connected());
    assert.equal(await b.call("ensure"), true);
    assert.ok(ext.seen[0].rules.includes("accounts.google.com"));
    assert.ok(ext.seen[0].rules.includes("boursorama.com"));
    // Un résultat pour une commande inconnue est ignoré (pas d'erreur, pas d'effet).
    b.result({ id: "inconnu", ok: true, value: 1 });
    ext.stop();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("pilote extension : un clic vise le centre de l'élément ; recouvert, il est refusé sans cliquer", async () => {
  const dir = tmp();
  try {
    const b = new ExtensionBridge(join(dir, "t"));
    let covered = false;
    const ext = fakeExtension(b, (c) => {
      if (c.method === "eval") return { x: 120, y: 40, covered, by: "Bandeau cookies" };
      return true;
    });
    await new Promise((r) => setTimeout(r, 20));
    const d = new ExtensionDriver(b);
    await d.ensure();
    assert.ok(d.running() && d.visible());
    await d.click("e3");
    const methods = ext.seen.map((c) => c.method);
    assert.deepEqual(methods, ["ensure", "eval", "mouse", "settle"]);
    assert.deepEqual(ext.seen[2].params, { type: "click", x: 120, y: 40 });
    assert.match(String(ext.seen[1].params.expression), /data-clark-ref="e3"/);

    covered = true;
    ext.seen.length = 0;
    await assert.rejects(d.click("e3"), /recouvert par « Bandeau cookies »/);
    assert.ok(!ext.seen.some((c) => c.method === "mouse"), "aucun clic quand l'élément est caché");
    assert.equal(d.currentUrl(), "https://vercel.com/");
    ext.stop();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("pilote à bascule : le réglage choisit le Chrome de Clark ou celui de l'utilisateur, jamais les deux", async () => {
  assert.equal(browserMode(undefined), "clark");
  assert.equal(browserMode("perso"), "perso");
  assert.equal(browserMode("autre"), "clark");
  const log: string[] = [];
  const fake = (name: string): BrowserDriver => {
    let on = false;
    return {
      available: () => true,
      running: () => on,
      visible: () => false,
      ensure: async () => void ((on = true), log.push(`${name} lancé`)),
      close: async () => void ((on = false), log.push(`${name} fermé`)),
      open: async () => {},
      view: async () => ({ url: name, title: "", text: "", elements: [] }),
      click: async () => {},
      fill: async () => {},
      press: async () => {},
      select: async () => {},
      scroll: async () => {},
      back: async () => {},
      screenshot: async () => Buffer.alloc(0),
    };
  };
  let mode: "clark" | "perso" = "clark";
  const d = new SwitchDriver({ clark: fake("clark"), perso: fake("perso") }, () => mode);
  await d.ensure(false);
  assert.equal((await d.view()).url, "clark");
  mode = "perso";
  assert.equal(d.current(), "clark", "le pilote en marche reste jusqu'au prochain lancement");
  await d.ensure(false);
  assert.equal((await d.view()).url, "perso");
  assert.deepEqual(log, ["clark lancé", "clark fermé", "perso lancé"]);
});

const config = (port: number): Config => ({
  telegram: null,
  hasApiKey: true,
  engine: "claude",
  codexModel: null,
  engineAuto: false,
  heartbeatMinutes: 0,
  roleEngines: {},
  webPort: port,
  model: "claude-opus-5-5",
  maxUsdPerTask: 1,
  maxUsdPerDay: 5,
  briefHour: null,
});

function call(port: number, path: string, headers: Record<string, string>, body?: unknown) {
  return new Promise<{ status: number; body: any }>((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, method: body === undefined ? "GET" : "POST", headers: { Host: `localhost:${port}`, ...headers } }, (res) => {
      let data = "";
      res.on("data", (c) => (data += c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: data.startsWith("{") ? JSON.parse(data) : data }));
    });
    req.on("error", reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

test("routes de l'extension : jeton exigé, page web refusée même avec le jeton, commande puis résultat", async () => {
  const dir = tmp();
  const port = 20000 + Math.floor(Math.random() * 20000);
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const hub = createHub({ config: config(port), store, journal, conversation: new Conversation(store.db) }, { execute: (async () => ({ text: "", costUsd: 0, status: "done" })) as typeof executeTask });
  const extension = new ExtensionBridge(join(dir, "t"));
  const browser = new BrowserService({ driver: new ExtensionDriver(extension), approve: async () => "no", taskAlive: () => true, readOnly: () => false });
  const web = await startWeb(hub, { port, browser, extension });
  try {
    const json = { "Content-Type": "application/json" };
    const token = extension.secret();
    assert.equal((await call(port, "/extension/poll", json, {})).status, 403, "sans jeton");
    assert.equal((await call(port, "/extension/poll", { ...json, "X-Clark-Extension": "faux" }, {})).status, 403, "mauvais jeton");
    assert.equal((await call(port, "/extension/poll", { ...json, "X-Clark-Extension": token, Origin: "https://evil.example" }, {})).status, 403, "page web");
    // L'extension se signale (un résultat périmé), puis une commande l'attend.
    const auth = { ...json, "X-Clark-Extension": token, Origin: "chrome-extension://abc" };
    assert.equal((await call(port, "/extension/result", auth, { id: "x", ok: true, tabs: [] })).status, 200);
    const pending = extension.call("ensure");
    const polled = await call(port, "/extension/poll", auth, { tabs: [], version: "0.1.0" });
    assert.equal(polled.status, 200);
    assert.equal(polled.body.method, "ensure");
    await call(port, "/extension/result", auth, { id: polled.body.id, ok: true, value: true, tabs: [{ id: "t7", url: "https://vercel.com/", title: "Vercel", active: true }] });
    assert.equal(await pending, true);
    assert.deepEqual(extension.tabs(), [{ id: "t7", url: "https://vercel.com/", title: "Vercel", active: true }]);

    // L'interface : le jeton sur demande, l'état (relié, mode) dans l'état poussé, sans le jeton.
    const info = await call(port, "/api/extension", {});
    assert.equal(info.body.token, token);
    assert.equal(info.body.connected, true);
    const state = (await call(port, "/api/state", {})).body;
    assert.equal(state.browser.extension.connected, true);
    assert.equal(state.browser.mode, "clark");
    assert.ok(!JSON.stringify(state).includes(token), "le jeton ne part pas dans l'état");
    const renewed = await call(port, "/api/extension", { ...json, Origin: `http://localhost:${port}` }, { action: "renew" });
    assert.equal(renewed.status, 200, JSON.stringify(renewed.body));
    assert.notEqual(renewed.body.token, token);
    assert.equal((await call(port, "/extension/poll", auth, {})).status, 403, "l'ancien jeton ne marche plus");
  } finally {
    await web.close?.();
    rmSync(dir, { recursive: true, force: true });
  }
});
