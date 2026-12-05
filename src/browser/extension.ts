import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { paths } from "../config.ts";
import type { BrowserDriver, PageKey, PageView, TabInfo } from "./driver.ts";
import { ChromeDriver } from "./driver.ts";
import { SNAPSHOT, focusAndSelect, hasText, pointOf, selectOption } from "./page-script.ts";
import { blockRules } from "./sensitive.ts";

/**
 * Le Chrome de l'utilisateur, piloté par l'extension Clark (dossier extension/ du dépôt).
 *
 * L'extension interroge Clark (adresse locale) : « une commande pour moi ? », l'exécute, puis rend le résultat.
 * Clark ne lui parle jamais le premier : aucun port n'est ouvert dans Chrome.
 * - Un jeton (data/extension-token, 0600) prouve que c'est l'extension que l'utilisateur a installée.
 * - L'extension n'agit que dans ses propres onglets (groupe « Clark ») : jamais dans ceux de l'utilisateur.
 * - Les règles des sites sensibles partent avec chaque commande : l'extension refuse de lire ou de toucher
 *   un onglet sensible, en plus des contrôles de BrowserService (avant l'action, puis adresse de chaque onglet après).
 */

export type ExtensionCommand = { id: string; method: string; params: Record<string, unknown>; rules: string[] };
type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout };

/** Au-delà, l'extension est tenue pour absente (elle interroge Clark toutes les 25 s au plus). */
const SEEN_MS = 45_000;
const POLL_MS = 25_000;

export const extensionTokenFile = () => resolve(paths.root, "data/extension-token");

export class ExtensionBridge {
  private token: string | null = null;
  private lastSeen = 0;
  private version: string | null = null;
  private tabCache: TabInfo[] = [];
  private queue: ExtensionCommand[] = [];
  private waiter: ((c: ExtensionCommand | null) => void) | null = null;
  private pending = new Map<string, Pending>();
  private readonly file: string;

  constructor(file = extensionTokenFile()) {
    this.file = file;
  }

  /** Le jeton à coller dans l'extension (créé au premier besoin, lisible par l'utilisateur seul). */
  secret(): string {
    if (this.token) return this.token;
    if (existsSync(this.file)) this.token = readFileSync(this.file, "utf8").trim() || null;
    if (!this.token) this.renew();
    return this.token!;
  }

  /** Nouveau jeton : l'ancienne extension (ou une copie) n'a plus accès. */
  renew(): string {
    this.token = randomBytes(24).toString("hex");
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(this.file, this.token + "\n", { mode: 0o600 });
    chmodSync(this.file, 0o600);
    this.lastSeen = 0;
    return this.token;
  }

  authorized(given: string | string[] | undefined): boolean {
    if (typeof given !== "string" || !given) return false;
    const a = Buffer.from(given);
    const b = Buffer.from(this.secret());
    return a.length === b.length && timingSafeEqual(a, b);
  }

  connected(): boolean {
    return Date.now() - this.lastSeen < SEEN_MS;
  }

  status() {
    return { connected: this.connected(), lastSeen: this.lastSeen || null, version: this.version };
  }

  tabs(): TabInfo[] {
    return this.tabCache;
  }

  private seen(body: { tabs?: unknown; version?: unknown }) {
    this.lastSeen = Date.now();
    if (typeof body.version === "string") this.version = body.version.slice(0, 20);
    if (Array.isArray(body.tabs)) {
      this.tabCache = body.tabs
        .filter((t): t is Record<string, unknown> => !!t && typeof t === "object")
        .map((t) => ({ id: String(t.id ?? ""), url: String(t.url ?? ""), title: String(t.title ?? "").slice(0, 200), active: t.active === true }))
        .filter((t) => /^t\d+$/.test(t.id));
    }
  }

  /** L'extension demande une commande : rendue tout de suite, ou dès qu'il y en a une, ou null après 25 s. */
  poll(body: { tabs?: unknown; version?: unknown }, ms = POLL_MS): Promise<ExtensionCommand | null> {
    this.seen(body);
    const next = this.queue.shift();
    if (next) return Promise.resolve(next);
    // Une seule attente à la fois : une seconde extension (ou une vieille requête) remplace la première.
    this.waiter?.(null);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (this.waiter === done) this.waiter = null;
        resolve(null);
      }, ms);
      const done = (c: ExtensionCommand | null) => {
        clearTimeout(timer);
        resolve(c);
      };
      this.waiter = done;
    });
  }

  /** Une commande partie vers une extension qui n'était plus là : remise en tête de file. */
  requeue(cmd: ExtensionCommand) {
    if (this.pending.has(cmd.id)) this.queue.unshift(cmd);
  }

  /** Le résultat d'une commande. Une réponse à une commande inconnue (périmée) est ignorée. */
  result(body: { id?: unknown; ok?: unknown; value?: unknown; error?: unknown; tabs?: unknown; version?: unknown }) {
    this.seen(body);
    const p = this.pending.get(String(body.id ?? ""));
    if (!p) return;
    this.pending.delete(String(body.id));
    clearTimeout(p.timer);
    if (body.ok === true) p.resolve(body.value);
    else p.reject(new Error(typeof body.error === "string" && body.error ? body.error.slice(0, 300) : "L'extension n'a pas pu le faire."));
  }

  /** Envoie une commande à l'extension et attend son résultat. */
  call<T = unknown>(method: string, params: Record<string, unknown> = {}, ms = 45_000): Promise<T> {
    if (!this.connected()) return Promise.reject(new Error("L'extension Clark ne répond pas : Chrome est fermé, ou l'extension n'est pas installée ou pas reliée (Réglages › Connexions)."));
    const cmd: ExtensionCommand = { id: randomUUID(), method, params, rules: blockRules().map((r) => r.domain) };
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(cmd.id);
        this.queue = this.queue.filter((c) => c.id !== cmd.id);
        reject(new Error("L'extension Clark n'a pas répondu à temps."));
      }, ms);
      this.pending.set(cmd.id, { resolve: resolve as (v: unknown) => void, reject, timer });
      if (this.waiter) {
        const w = this.waiter;
        this.waiter = null;
        w(cmd);
      } else this.queue.push(cmd);
    });
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Point = { x: number; y: number; covered?: boolean; by?: string; error?: string };

/** Le Chrome de l'utilisateur, par l'extension. Mêmes gestes que le Chrome de Clark, faits par l'extension. */
export class ExtensionDriver implements BrowserDriver {
  private started = false;
  private readonly bridge: ExtensionBridge;
  constructor(bridge: ExtensionBridge) {
    this.bridge = bridge;
  }
  unavailable() {
    return "Ton Chrome n'est pas relié : Chrome est fermé, ou l'extension Clark n'est pas installée ou pas reliée (Réglages › Connexions).";
  }

  available() {
    return this.bridge.connected();
  }
  running() {
    return this.started && this.bridge.connected();
  }
  // C'est le Chrome de l'utilisateur : ses onglets sont toujours à l'écran (un site sensible qu'il y ouvre verrouille l'agent).
  visible() {
    return this.running();
  }
  async ensure() {
    await this.bridge.call("ensure");
    this.started = true;
  }
  private eval<T>(expression: string): Promise<T> {
    return this.bridge.call<T>("eval", { expression });
  }
  private async settle() {
    await this.bridge.call("settle");
  }
  private async point(ref: string): Promise<{ x: number; y: number }> {
    const p = await this.eval<Point>(pointOf(ref));
    if (p.error) throw new Error(p.error);
    if (p.covered) throw new Error(`L'élément est recouvert par « ${p.by} » : ferme ce qui le cache (browser_key Escape) ou fais défiler.`);
    return { x: p.x, y: p.y };
  }
  async open(url: string) {
    await this.bridge.call("open", { url }, 45_000);
    await this.settle();
  }
  async view(): Promise<PageView> {
    return this.eval<PageView>(SNAPSHOT);
  }
  async click(ref: string) {
    const { x, y } = await this.point(ref);
    await this.bridge.call("mouse", { type: "click", x, y });
    await this.settle();
  }
  async fill(ref: string, text: string, slowly = false) {
    const r = await this.eval<{ error?: string; ok?: boolean; empty?: boolean }>(focusAndSelect(ref));
    if (r.error) throw new Error(r.error);
    if (!r.ok) throw new Error("Ce champ ne prend pas le focus.");
    // Le contenu sélectionné est remplacé par la frappe ; un texte vide l'efface.
    if (text) await this.bridge.call("insertText", { text, slowly }, 60_000);
    else if (!r.empty) await this.bridge.call("key", { key: "Backspace" });
  }
  async typeSlowly(ref: string, text: string) {
    await this.fill(ref, text, true);
  }
  async press(ref: string, key: string) {
    await this.key(key as PageKey, ref);
  }
  async key(key: PageKey, ref?: string) {
    if (ref) await this.eval(`document.querySelector('[data-clark-ref="${ref.replace(/[^\w-]/g, "")}"]')?.focus()`);
    await this.bridge.call("key", { key });
    await this.settle();
  }
  async select(ref: string, value: string) {
    const r = await this.eval<{ error?: string }>(selectOption(ref, value));
    if (r.error) throw new Error(r.error);
    await this.settle();
  }
  async scroll(direction: "down" | "up", ref?: string) {
    const at = ref ? await this.point(ref).catch(() => null) : null;
    const center = at ?? (await this.eval<{ x: number; y: number }>("({ x: innerWidth / 2, y: innerHeight / 2 })"));
    await this.bridge.call("mouse", { type: "wheel", x: center.x, y: center.y, dy: direction === "down" ? 700 : -700 });
    await sleep(400);
  }
  async hover(ref: string) {
    const { x, y } = await this.point(ref);
    await this.bridge.call("mouse", { type: "move", x, y });
    await sleep(400);
  }
  async waitForText(text: string, ms: number) {
    const until = Date.now() + ms;
    while (Date.now() < until) {
      if (await this.eval<boolean>(hasText(text)).catch(() => false)) return true;
      await sleep(300);
    }
    return false;
  }
  async back() {
    await this.bridge.call("back", {}, 20_000);
    await this.settle();
  }
  async screenshot() {
    const b64 = await this.bridge.call<string>("screenshot");
    return Buffer.from(b64, "base64");
  }
  async close() {
    this.started = false;
    if (this.bridge.connected()) await this.bridge.call("close").catch(() => {});
  }
  async clickAt(x: number, y: number) {
    await this.bridge.call("mouse", { type: "click", x, y });
    await this.settle();
  }
  async typeText(text: string) {
    await this.bridge.call("insertText", { text, slowly: true }, 60_000);
  }
  async pressKey(key: string) {
    await this.bridge.call("key", { key });
    await this.settle();
  }
  async resize(width: number, height: number) {
    await this.bridge.call("resize", { width, height });
  }
  currentUrl() {
    return this.bridge.tabs().find((t) => t.active)?.url ?? null;
  }
  urls() {
    return this.bridge.tabs().map((t) => t.url);
  }
  async listTabs(): Promise<TabInfo[]> {
    await this.bridge.call("tabs");
    return this.bridge.tabs();
  }
  async switchTab(id: string) {
    await this.bridge.call("switchTab", { id });
  }
  async closeTab(id: string) {
    await this.bridge.call("closeTab", { id });
  }
  async closeWhere(refused: (url: string) => boolean) {
    const out: string[] = [];
    for (const t of await this.listTabs()) {
      if (!refused(t.url)) continue;
      out.push(t.url);
      // Le dernier onglet de Clark passe sur une page vide (l'extension s'en charge) ; les autres se ferment.
      await this.bridge.call("closeTab", { id: t.id, force: true }).catch(() => {});
    }
    return out;
  }
}

export type BrowserMode = "clark" | "perso";
export const browserMode = (env = process.env.CLARK_BROWSER_MODE): BrowserMode => (env?.trim() === "perso" ? "perso" : "clark");

/**
 * Le pilote en vigueur selon le réglage « Navigateur » : le Chrome de Clark (profil à part, par défaut) ou le
 * Chrome de l'utilisateur (extension). Le changement prend effet au prochain lancement : le pilote en cours
 * est fermé d'abord, jamais deux à la fois.
 */
export class SwitchDriver implements BrowserDriver {
  private active: BrowserDriver;
  private activeMode: BrowserMode;
  private readonly drivers: Record<BrowserMode, BrowserDriver>;
  private readonly mode: () => BrowserMode;
  constructor(drivers: Record<BrowserMode, BrowserDriver>, mode: () => BrowserMode = () => browserMode()) {
    this.drivers = drivers;
    this.mode = mode;
    this.activeMode = this.mode();
    this.active = drivers[this.activeMode];
  }
  private pick() {
    if (this.active.running()) return this.active;
    const m = this.mode();
    if (m !== this.activeMode) {
      this.activeMode = m;
      this.active = this.drivers[m];
    }
    return this.active;
  }
  current(): BrowserMode {
    this.pick();
    return this.activeMode;
  }
  available() {
    return this.pick().available();
  }
  unavailable() {
    return this.pick().unavailable?.() ?? "Le navigateur n'est pas disponible : Google Chrome est introuvable sur ce Mac.";
  }
  running() {
    return this.active.running();
  }
  visible() {
    return this.active.visible();
  }
  async ensure(visible: boolean) {
    const m = this.mode();
    if (m !== this.activeMode) {
      await this.active.close().catch(() => {});
      this.activeMode = m;
      this.active = this.drivers[m];
    }
    await this.active.ensure(visible);
  }
  open(url: string) {
    return this.active.open(url);
  }
  view() {
    return this.active.view();
  }
  click(ref: string) {
    return this.active.click(ref);
  }
  fill(ref: string, text: string) {
    return this.active.fill(ref, text);
  }
  press(ref: string, key: string) {
    return this.active.press(ref, key);
  }
  select(ref: string, value: string) {
    return this.active.select(ref, value);
  }
  scroll(direction: "down" | "up", ref?: string) {
    return this.active.scroll(direction, ref);
  }
  back() {
    return this.active.back();
  }
  screenshot() {
    return this.active.screenshot();
  }
  close() {
    return this.active.close();
  }
  // Les gestes optionnels : présents si le pilote en cours les a.
  get key() {
    return this.active.key?.bind(this.active);
  }
  get typeSlowly() {
    return this.active.typeSlowly?.bind(this.active);
  }
  get hover() {
    return this.active.hover?.bind(this.active);
  }
  get waitForText() {
    return this.active.waitForText?.bind(this.active);
  }
  get listTabs() {
    return this.active.listTabs?.bind(this.active);
  }
  get switchTab() {
    return this.active.switchTab?.bind(this.active);
  }
  get closeTab() {
    return this.active.closeTab?.bind(this.active);
  }
  get clickAt() {
    return this.active.clickAt?.bind(this.active);
  }
  get typeText() {
    return this.active.typeText?.bind(this.active);
  }
  get pressKey() {
    return this.active.pressKey?.bind(this.active);
  }
  get resize() {
    return this.active.resize?.bind(this.active);
  }
  get currentUrl() {
    return this.active.currentUrl?.bind(this.active);
  }
  get urls() {
    return this.active.urls?.bind(this.active);
  }
  get closeWhere() {
    return this.active.closeWhere?.bind(this.active);
  }
}

/** Le pont de l'extension, partagé par le serveur web (routes /extension/*) et le pilote. */
let bridge: ExtensionBridge | null = null;
export const extensionBridge = () => (bridge ??= new ExtensionBridge());

export const defaultDriver = () => new SwitchDriver({ clark: new ChromeDriver(), perso: new ExtensionDriver(extensionBridge()) });
