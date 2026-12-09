import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ChromeDriver, chromePath, type BrowserDriver, type ElementInfo, type PageKey, type PageView, type TabInfo } from "../src/browser/driver.ts";
import { BrowserService, BROWSER_WRITES, formatView, needsApproval } from "../src/browser/service.ts";
import { effectOf } from "../src/policy/permissions.ts";

const el = (ref: string, over: Partial<ElementInfo>): ElementInfo => ({ ref, tag: "input", role: "", name: "", type: "", href: null, submits: false, secret: false, disabled: false, ...over });

// ── Règles ───────────────────────────────────────────────────────────────

test("touches : Entrée demande l'accord, Échap et les flèches sont libres ; Espace sur un bouton d'envoi aussi demande", () => {
  assert.equal(needsApproval("press", undefined, { key: "Enter" }), "peut envoyer un formulaire");
  assert.equal(needsApproval("press", el("e1", { name: "Nom" }), { key: "Enter" }), "peut envoyer un formulaire");
  for (const key of ["Escape", "Tab", "ArrowDown", "ArrowUp", "Backspace"]) assert.equal(needsApproval("press", undefined, { key }), null, key);
  assert.equal(needsApproval("press", el("e2", { tag: "button", name: "Créer", submits: true }), { key: "Space" }), "envoie un formulaire");
  assert.equal(needsApproval("press", el("e3", { tag: "button", name: "Supprimer la base" }), { key: "Space" }), "action qui engage");
  assert.equal(needsApproval("press", el("e4", { tag: "button", name: "Ouvrir le menu" }), { key: "Space" }), null);
});

test("lecture seule : presser une touche et fermer un onglet sont des écritures ; survoler, attendre, lister les onglets non", () => {
  assert.ok(BROWSER_WRITES.has("press"));
  assert.ok(BROWSER_WRITES.has("close_tab"));
  for (const a of ["hover", "wait", "tabs", "switch_tab"] as const) assert.ok(!BROWSER_WRITES.has(a), a);
  assert.equal(effectOf("mcp__memory__browser_key"), "write");
  assert.equal(effectOf("mcp__memory__browser_close_tab"), "write");
  for (const t of ["browser_hover", "browser_wait", "browser_tabs"]) assert.equal(effectOf(`mcp__memory__${t}`), "read", t);
});

test("lecture de page : la modale ouverte est annoncée, les états sont lus, le plafond est signalé", () => {
  const out = formatView({
    url: "https://vercel.com/x",
    title: "Projet",
    text: "Connecter une base",
    modal: "Connecter une base",
    more: 12,
    elements: [
      el("e1", { tag: "button", role: "combobox", name: "Région", value: "Francfort", expanded: false }),
      el("e2", { tag: "button", role: "switch", name: "Production", checked: true }),
      el("e3", { tag: "div", role: "option", name: "Paris", selected: true }),
      el("e4", { tag: "button", name: "Connecter", disabled: true }),
    ],
  });
  assert.match(out, /modale\) est ouverte : « Connecter une base »/);
  assert.match(out, /e1 · liste à choix \(fermé\) · Région · valeur : « Francfort »/);
  assert.match(out, /e2 · interrupteur \(coché\) · Production/);
  assert.match(out, /e3 · option \(choisi\) · Paris/);
  assert.match(out, /e4 · bouton \(désactivé\) · Connecter/);
  assert.match(out, /12 autres éléments non listés/);
});

// ── Service : touches, onglets ──────────────────────────────────────────

class TabsFake implements BrowserDriver {
  calls: string[] = [];
  on = false;
  tabList: TabInfo[] = [
    { id: "t1", url: "https://vercel.com/dashboard", title: "Vercel", active: true },
    { id: "t2", url: "https://accounts.google.com/signin", title: "Connexion Google", active: false },
    { id: "t3", url: "https://console.upstash.com/redis", title: "Upstash", active: false },
  ];
  available() {
    return true;
  }
  running() {
    return this.on;
  }
  visible() {
    return false;
  }
  async ensure() {
    this.on = true;
  }
  async open() {}
  async view(): Promise<PageView> {
    const cur = this.tabList.find((t) => t.active)!;
    return { url: cur.url, title: cur.title, text: "Bases", elements: [el("e1", { name: "Nom de la base" }), el("e2", { tag: "button", name: "Create", submits: true })] };
  }
  async click() {}
  async fill() {}
  async press() {}
  async select() {}
  async scroll(direction: "down" | "up", ref?: string) {
    this.calls.push(`scroll ${direction} ${ref ?? "page"}`);
  }
  async back() {}
  async screenshot() {
    return Buffer.from("x");
  }
  async close() {
    this.on = false;
  }
  async key(key: PageKey, ref?: string) {
    this.calls.push(`key ${key} ${ref ?? "focus"}`);
  }
  async listTabs() {
    return this.tabList;
  }
  async switchTab(id: string) {
    this.calls.push(`switch ${id}`);
    for (const t of this.tabList) t.active = t.id === id;
  }
  async closeTab(id: string) {
    this.calls.push(`close ${id}`);
  }
  // L'onglet sensible n'est pas encore là au départ : sinon le service le fermerait avant toute action.
  urls() {
    return this.tabList.filter((t) => !t.url.includes("google")).map((t) => t.url);
  }
  currentUrl() {
    return this.tabList.find((t) => t.active)?.url ?? null;
  }
}

const service = (d: BrowserDriver, answer: "ok" | "no" = "no") => {
  const asked: string[] = [];
  const b = new BrowserService({
    driver: d,
    approve: async (_id, req) => (asked.push(req.summary), answer),
    taskAlive: () => true,
    readOnly: () => false,
  });
  return { b, asked };
};

test("service : Échap passe sans accord, Entrée attend l'accord et rien n'est pressé sur un refus", async () => {
  const d = new TabsFake();
  const { b, asked } = service(d, "no");
  await b.act(1, "read", {});
  const esc = await b.act(1, "press", { key: "Escape" });
  assert.match(esc, /Page : Vercel/);
  assert.deepEqual(d.calls, ["key Escape focus"]);
  const enter = await b.act(1, "press", { key: "Enter", ref: "e1" });
  assert.match(enter, /[Ll]'utilisateur a refusé/);
  assert.equal(asked.length, 1);
  assert.match(asked[0], /appuyer sur Enter dans « Nom de la base »/);
  assert.deepEqual(d.calls, ["key Escape focus"], "Entrée n'a pas été pressée");
  assert.match(await b.act(1, "press", { key: "F12" }), /Touche refusée/);
});

test("service : défiler une modale vise l'élément ; une référence inconnue est refusée", async () => {
  const d = new TabsFake();
  const { b } = service(d);
  await b.act(1, "read", {});
  await b.act(1, "scroll", { direction: "down", ref: "e1" });
  await b.act(1, "scroll", { direction: "up" });
  assert.deepEqual(d.calls, ["scroll down e1", "scroll up page"]);
  assert.match(await b.act(1, "scroll", { ref: "e99" }), /inconnue/);
});

test("service : les onglets sont listés, un onglet sensible n'est désigné que par son domaine et on ne peut pas y passer", async () => {
  const d = new TabsFake();
  const { b } = service(d);
  await b.act(1, "read", {});
  const list = await b.act(1, "tabs", {});
  assert.match(list, /t1 \(actif\) · Vercel — https:\/\/vercel\.com\/dashboard/);
  assert.match(list, /t2 · site sensible \(.*\) : je n'y touche pas/);
  assert.ok(!list.includes("Connexion Google") && !list.includes("/signin"), "ni titre ni chemin d'un onglet sensible");
  assert.match(await b.act(1, "switch_tab", { tab: "t2" }), /Site bloqué/);
  assert.ok(!d.calls.includes("switch t2"));
  const moved = await b.act(1, "switch_tab", { tab: "t3" });
  assert.ok(d.calls.includes("switch t3"));
  assert.match(moved, /Page : Upstash/);
  assert.match(await b.act(1, "switch_tab", { tab: "t9" }), /introuvable/);
});

// ── Vrai Chrome (sans fenêtre) : relevé d'une page façon Vercel ─────────

const PAGE = `<!doctype html><html><head><title>Projet démo</title></head><body>
<div id="app"><button id="bg">Bouton du fond</button><a href="/autre">Lien du fond</a></div>
<div id="portal" role="dialog" aria-labelledby="dt" data-state="open">
  <h2 id="dt">Connecter une base</h2>
  <button role="combobox" aria-expanded="false" aria-label="Région">Francfort</button>
  <button role="switch" aria-checked="true">Production</button>
  <button aria-disabled="true">Connecter</button>
  <div id="list" style="height:60px;overflow:auto"><div style="height:600px">longue liste</div></div>
  <input aria-label="Filtre" id="f">
  <p id="late"></p>
</div>
<script>
  document.getElementById('app').setAttribute('aria-hidden', 'true');
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { document.getElementById('portal').remove(); document.getElementById('app').removeAttribute('aria-hidden'); } });
  document.getElementById('f').addEventListener('input', (e) => { window.frappes = (window.frappes || 0) + 1; });
  setTimeout(() => { document.getElementById('late').textContent = 'Base prête'; }, 700);
</script></body></html>`;

test("vrai Chrome : modale d'abord, fond masqué, états, défilement d'une liste, frappe lettre par lettre, Échap, attente, onglets", { skip: !existsSync(chromePath()) && "Chrome absent" }, async () => {
  const server = createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(PAGE);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  const dir = mkdtempSync(join(tmpdir(), "clark-nav-"));
  const before = process.env.CLARK_BROWSER_PROFILE;
  process.env.CLARK_BROWSER_PROFILE = dir;
  const d = new ChromeDriver();
  try {
    await d.ensure(false);
    await d.open(`http://127.0.0.1:${port}/`);
    let v = await d.view();
    assert.equal(v.modal, "Connecter une base");
    const names = v.elements.map((e) => e.name);
    assert.ok(!names.includes("Bouton du fond") && !names.includes("Lien du fond"), `fond listé : ${names.join(", ")}`);
    const region = v.elements.find((e) => e.name === "Région")!;
    assert.equal(region.role, "combobox");
    assert.equal(region.value, "Francfort");
    assert.equal(region.expanded, false);
    assert.equal(v.elements.find((e) => e.name === "Production")?.checked, true);
    assert.equal(v.elements.find((e) => e.name === "Connecter")?.disabled, true);
    assert.ok(!v.text.includes("Bouton du fond"), "le texte lu est celui de la modale");

    // Frappe lettre par lettre : un événement input par lettre (filtre au fil de la frappe).
    const filtre = v.elements.find((e) => e.name === "Filtre")!;
    await d.typeSlowly(filtre.ref, "fra");
    assert.ok(((await (d as any).current().evaluate("window.frappes")) as number) >= 3);

    // Défiler la liste interne de la modale (et pas la page).
    await (d as any).current().evaluate("document.getElementById('list').setAttribute('aria-label', 'Liste'); document.getElementById('list').setAttribute('role', 'listbox')");
    const liste = (await d.view()).elements.find((e) => e.name === "Liste")!;
    await d.scroll("down", liste.ref);
    assert.ok(((await (d as any).current().evaluate("document.getElementById('list').scrollTop")) as number) > 0, "la liste interne a défilé");

    assert.equal(await d.waitForText("Base prête", 5000), true);
    assert.equal(await d.waitForText("jamais là", 600), false);

    // Échap ferme la modale : le fond revient.
    await d.key("Escape");
    v = await d.view();
    assert.equal(v.modal, undefined);
    assert.ok(v.elements.some((e) => e.name === "Bouton du fond"));

    const tabs = await d.listTabs();
    assert.equal(tabs.length, 1);
    assert.equal(tabs[0].active, true);
  } finally {
    await d.close();
    server.close();
    if (before === undefined) delete process.env.CLARK_BROWSER_PROFILE;
    else process.env.CLARK_BROWSER_PROFILE = before;
    rmSync(dir, { recursive: true, force: true });
  }
});
