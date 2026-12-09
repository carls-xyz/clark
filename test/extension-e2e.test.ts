import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { ExtensionBridge, ExtensionDriver } from "../src/browser/extension.ts";
import { BrowserService } from "../src/browser/service.ts";
import type { Config } from "../src/config.ts";
import type { executeTask } from "../src/core/agent.ts";
import { Conversation } from "../src/core/conversation.ts";
import { createHub } from "../src/core/hub.ts";
import { startWeb } from "../src/gateway/web.ts";
import { Store } from "../src/memory/store.ts";
import { TaskJournal } from "../src/tasks/journal.ts";

// Le Chrome de tous les jours refuse de charger une extension en ligne de commande ; le Chromium de Playwright,
// s'il est installé, le permet. Sans lui, ce test est sauté.
const CACHE = join(homedir(), "Library/Caches/ms-playwright");
const chromiumDir = existsSync(CACHE) ? readdirSync(CACHE).filter((d) => /^chromium-\d+$/.test(d)).sort().at(-1) : undefined;
const chromiumBin = chromiumDir ? join(CACHE, chromiumDir, "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing") : "";
const hasChromium = !!chromiumBin && existsSync(chromiumBin);

const SITE = `<!doctype html><html><head><title>Studio test</title></head><body>
<form id="f" onsubmit="event.preventDefault(); document.body.innerHTML = '<h1>Merci ' + document.getElementById('nom').value + '</h1>'">
  <label for="nom">Nom</label><input id="nom">
  <label for="region">Région</label><select id="region"><option>Paris</option><option>Francfort</option></select>
  <button type="submit">Envoyer</button>
</form><a href="/banque">Ma banque</a></body></html>`;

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

test("bout en bout : la vraie extension, dans Chromium, remplit et envoie un formulaire après l'accord", { skip: !hasChromium && "Chromium de Playwright absent", timeout: 120_000 }, async () => {
  const site = createServer((q, r) => {
    // « banque.test » (qui pointe sur cette machine) est déclaré sensible pour ce test : le lien y redirige.
    if (q.url === "/banque") {
      r.writeHead(302, { Location: `http://banque.test:${(site.address() as AddressInfo).port}/compte` });
      return r.end();
    }
    r.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    r.end(q.url === "/compte" ? "<title>Solde secret</title><p>Solde : 12 345 €</p>" : SITE);
  });
  await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
  const sitePort = (site.address() as AddressInfo).port;
  const dir = mkdtempSync(join(tmpdir(), "clark-e2e-"));
  const port = 20000 + Math.floor(Math.random() * 20000);
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const hub = createHub({ config: config(port), store, journal, conversation: new Conversation(store.db) }, { execute: (async () => ({ text: "", costUsd: 0, status: "done" })) as typeof executeTask });
  const bridge = new ExtensionBridge(join(dir, "token"));
  const asked: string[] = [];
  const browser = new BrowserService({ driver: new ExtensionDriver(bridge), approve: async (_id, r) => (asked.push(r.summary), "ok"), taskAlive: () => true, readOnly: () => false });
  const web = await startWeb(hub, { port, browser, extension: bridge });
  const { chromium } = await import("playwright-core");
  const ext = resolve(import.meta.dirname, "../extension");
  let context: Awaited<ReturnType<typeof chromium.launchPersistentContext>> | null = null;
  try {
    context = await chromium.launchPersistentContext(join(dir, "profil"), {
      executablePath: chromiumBin,
      headless: true,
      args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`, "--host-resolver-rules=MAP banque.test 127.0.0.1"],
    });
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
    await worker.evaluate(([token, server]) => (globalThis as any).chrome.storage.local.set({ token, server }), [bridge.secret(), `http://127.0.0.1:${port}`] as const);
    for (let i = 0; i < 100 && !bridge.connected(); i++) await new Promise((r) => setTimeout(r, 100));
    assert.ok(bridge.connected(), "l'extension s'est reliée");

    const url = `http://127.0.0.1:${sitePort}/`;
    const page = await browser.act(1, "open", { url });
    assert.match(page, /Page : Studio test/);
    const ref = (name: string) => page.split("\n").find((l) => /^e\d+ · /.test(l) && l.includes(name))!.split(" · ")[0];
    await browser.act(1, "type", { ref: ref("Nom"), text: "Camille" });
    const chosen = await browser.act(1, "select", { ref: ref("Région"), value: "Francfort" });
    assert.match(chosen, /valeur : « Francfort »/);
    assert.match(chosen, /valeur : « Camille »/);
    const sent = await browser.act(1, "click", { ref: ref("Envoyer") });
    assert.equal(asked.length, 1);
    assert.match(asked[0], /cliquer « Envoyer » \(envoie un formulaire\)/);
    assert.match(sent, /Accord de l'utilisateur reçu/);
    assert.match(sent, /Merci Camille/);

    // L'onglet est celui de Clark, dans le Chromium ; Échap et la liste des onglets passent par l'extension.
    assert.match(await browser.act(1, "press", { key: "Escape" }), /Merci Camille/);
    assert.match(await browser.act(1, "tabs", {}), /t\d+ \(actif\) · Merci|t\d+ \(actif\) · Studio test/);
    // Site sensible : refusé avant même de partir vers l'extension.
    assert.match(await browser.act(1, "open", { url: "https://accounts.google.com/" }), /Site bloqué/);
    // Un lien qui redirige vers un site sensible : l'onglet est fermé (ou vidé) sans être lu.
    const before = process.env.CLARK_BROWSER_BLOCK;
    process.env.CLARK_BROWSER_BLOCK = "banque.test";
    try {
      const again = await browser.act(1, "open", { url });
      const bank = again.split("\n").find((l) => l.includes("Ma banque"))!.split(" · ")[0];
      const landed = await browser.act(1, "click", { ref: bank });
      assert.match(landed, /site sensible/);
      assert.ok(!landed.includes("Solde"), "rien de la page sensible");
      assert.ok(!bridge.tabs().some((t) => t.url.includes("banque.test")), "plus d'onglet sur le site sensible");
      // L'extension elle-même refuse de lire un onglet sensible, même si on le lui demande directement.
      await bridge.call("open", { url: `http://banque.test:${sitePort}/compte` }).then(
        () => assert.fail("l'extension a ouvert un site sensible"),
        (e: Error) => assert.match(e.message, /refusée par l'extension/),
      );
    } finally {
      if (before === undefined) delete process.env.CLARK_BROWSER_BLOCK;
      else process.env.CLARK_BROWSER_BLOCK = before;
    }

    // Une capture (mode vision) arrive en JPEG, à la taille fixe 1280 × 800.
    const shot = await browser.vision(1, "screenshot", {});
    assert.ok(shot.shot && shot.shot.image.subarray(0, 2).equals(Buffer.from([0xff, 0xd8])), shot.text);
  } finally {
    await context?.close().catch(() => {});
    await web.close();
    site.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
