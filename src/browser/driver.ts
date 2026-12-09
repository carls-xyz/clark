import { existsSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import type { BrowserContext, Page } from "playwright-core";
import { paths } from "../config.ts";
import { SNAPSHOT, hasText } from "./page-script.ts";
import { userTimeZone } from "../core/timezone.ts";

/** Un élément de la page, tel que Clark le voit et tel que les règles d'accord le jugent. */
export type ElementInfo = {
  ref: string;
  tag: string;
  role: string;
  name: string;
  type: string;
  href: string | null;
  /** Bouton qui envoie un formulaire (submit). */
  submits: boolean;
  /** Champ de mot de passe, de carte ou de code à usage unique : Clark n'y tape jamais. */
  secret: boolean;
  value?: string;
  disabled: boolean;
  /** Case, interrupteur, choix : coché ou non. */
  checked?: boolean;
  /** Menu, liste, dépliant : ouvert ou non. */
  expanded?: boolean;
  /** Option ou onglet choisi. */
  selected?: boolean;
};

export type PageView = {
  url: string;
  title: string;
  text: string;
  elements: ElementInfo[];
  /** Une modale est ouverte : son titre. Seuls ses éléments sont listés. */
  modal?: string;
  /** Éléments au-delà du plafond, non listés. */
  more?: number;
};

/** Un onglet du navigateur de l'agent (jamais ceux de l'utilisateur, dans son propre Chrome). */
export type TabInfo = { id: string; url: string; title: string; active: boolean };

/** Touches que l'agent peut presser en mode texte. Entrée peut envoyer un formulaire : accord. */
export const PAGE_KEYS = ["Enter", "Escape", "Tab", "Shift+Tab", "ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "Backspace", "Home", "End", "PageDown", "PageUp", "Space"] as const;
export type PageKey = (typeof PAGE_KEYS)[number];

/** Ce que Clark sait faire dans un navigateur : remplaçable par un faux dans la démo et les tests. */
export interface BrowserDriver {
  available(): boolean;
  /** Pourquoi le navigateur n'est pas disponible (texte pour l'agent et l'interface). */
  unavailable?(): string;
  running(): boolean;
  visible(): boolean;
  /** Lance le navigateur (ou le relance pour changer d'affichage, sur la même page). */
  ensure(visible: boolean): Promise<void>;
  open(url: string): Promise<void>;
  view(): Promise<PageView>;
  click(ref: string): Promise<void>;
  fill(ref: string, text: string): Promise<void>;
  press(ref: string, key: string): Promise<void>;
  select(ref: string, value: string): Promise<void>;
  /** Fait défiler la page, ou l'élément indiqué (une modale, une liste) quand ref est donné. */
  scroll(direction: "down" | "up", ref?: string): Promise<void>;
  /** Presse une touche, dans l'élément indiqué (focus) ou là où est le focus. */
  key?(key: PageKey, ref?: string): Promise<void>;
  /** Tape le texte lettre par lettre (champ qui filtre une liste au fil de la frappe). */
  typeSlowly?(ref: string, text: string): Promise<void>;
  /** Passe la souris sur un élément (menus qui s'ouvrent au survol). */
  hover?(ref: string): Promise<void>;
  /** Attend qu'un texte apparaisse dans la page. Rend false au bout du délai. */
  waitForText?(text: string, ms: number): Promise<boolean>;
  /** Les onglets de l'agent, et changer ou fermer l'un d'eux. */
  listTabs?(): Promise<TabInfo[]>;
  switchTab?(id: string): Promise<void>;
  closeTab?(id: string): Promise<void>;
  back(): Promise<void>;
  screenshot(): Promise<Buffer>;
  close(): Promise<void>;
  /** Vue distante (toi, pas l'agent) : un clic à une position de la page, une saisie, une touche. */
  clickAt?(x: number, y: number): Promise<void>;
  typeText?(text: string): Promise<void>;
  pressKey?(key: string): Promise<void>;
  /** Taille de la page (la vue distante depuis un téléphone passe en largeur de téléphone). */
  resize?(width: number, height: number): Promise<void>;
  /** L'adresse de la page courante, sans lire son contenu. */
  currentUrl?(): string | null;
  /** Les adresses de tous les onglets, sans lire leur contenu. */
  urls?(): string[];
  /** Ferme les onglets dont l'adresse est refusée (le dernier passe sur about:blank). Rend les adresses neutralisées. */
  closeWhere?(refused: (url: string) => boolean): Promise<string[]>;
}

/** Taille de la page du navigateur de Clark : les clics de la vue distante s'y rapportent. */
export const VIEWPORT = { width: 1280, height: 800 } as const;

export const browserProfileDir = () => process.env.CLARK_BROWSER_PROFILE?.trim() || resolve(paths.root, "data/browser-profile");
/** Chrome : CLARK_BROWSER_EXECUTABLE, sinon l'emplacement habituel (Mac, ou Linux : Chrome puis Chromium). */
const CHROMES = ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser"];
export const chromePath = () => process.env.CLARK_BROWSER_EXECUTABLE?.trim() || CHROMES.find((p) => existsSync(p)) || CHROMES[0];

/** Le vrai navigateur : ton Google Chrome, avec un profil à part, celui de Clark (data/browser-profile). */
export class ChromeDriver implements BrowserDriver {
  private context: BrowserContext | null = null;
  private page: Page | null = null;
  private shown = false;

  available() {
    return existsSync(chromePath());
  }
  running() {
    return this.context !== null;
  }
  visible() {
    return this.running() && this.shown;
  }

  async ensure(visible: boolean) {
    if (this.context && this.shown === visible) return;
    const url = this.page && !this.page.isClosed() ? this.page.url() : null;
    await this.close();
    const { chromium } = await import("playwright-core");
    const dir = browserProfileDir();
    mkdirSync(dir, { recursive: true });
    this.context = await chromium.launchPersistentContext(dir, {
      executablePath: chromePath(),
      headless: !visible,
      viewport: { ...VIEWPORT },
      locale: "fr-FR",
      timezoneId: userTimeZone(),
      acceptDownloads: false,
    });
    this.shown = visible;
    this.context.on("close", () => {
      this.context = null;
      this.page = null;
    });
    this.page = this.context.pages()[0] ?? (await this.context.newPage());
    // Un lien qui ouvre un nouvel onglet : on suit le nouvel onglet.
    this.context.on("page", (p) => (this.page = p));
    if (url && url !== "about:blank") await this.page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 }).catch(() => {});
  }

  private current(): Page {
    if (!this.page || this.page.isClosed()) {
      const pages = this.context?.pages() ?? [];
      this.page = pages.at(-1) ?? null;
    }
    if (!this.page) throw new Error("Le navigateur n'a pas de page ouverte.");
    return this.page;
  }

  private async settle() {
    const page = this.current();
    await page.waitForLoadState("domcontentloaded", { timeout: 10_000 }).catch(() => {});
    await page.waitForTimeout(600);
  }

  private el(ref: string) {
    return this.current().locator(`[data-clark-ref="${ref.replace(/[^\w-]/g, "")}"]`).first();
  }

  async open(url: string) {
    await this.current().goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 });
    await this.settle();
  }
  async view(): Promise<PageView> {
    return (await this.current().evaluate(SNAPSHOT)) as PageView;
  }
  async click(ref: string) {
    await this.el(ref).click({ timeout: 10_000 });
    await this.settle();
  }
  async fill(ref: string, text: string) {
    await this.el(ref).fill(text, { timeout: 10_000 });
  }
  async press(ref: string, key: string) {
    await this.el(ref).press(key, { timeout: 10_000 });
    await this.settle();
  }
  async select(ref: string, value: string) {
    await this.el(ref).selectOption({ label: value }, { timeout: 10_000 }).catch(() => this.el(ref).selectOption(value, { timeout: 10_000 }));
    await this.settle();
  }
  async scroll(direction: "down" | "up", ref?: string) {
    // La molette agit sous le pointeur : sur l'élément visé (modale, liste), sinon au centre de la page
    // (une modale ouverte y est presque toujours ; en haut à gauche, rien ne défilait).
    if (ref) await this.el(ref).hover({ timeout: 10_000 });
    else await this.current().mouse.move(VIEWPORT.width / 2, VIEWPORT.height / 2);
    const page = this.current();
    const box = ref ? await this.el(ref).boundingBox().catch(() => null) : null;
    const point = box ? { x: box.x + box.width / 2, y: box.y + box.height / 2 } : { x: VIEWPORT.width / 2, y: VIEWPORT.height / 2 };
    // La position de défilement sous le pointeur : l'élément visé et ses parents, puis la page.
    const where = () =>
      page.evaluate(({ x, y }) => {
        const parts: number[] = [];
        for (let n = document.elementFromPoint(x, y); n; n = n.parentElement) parts.push(n.scrollTop);
        parts.push(window.scrollY);
        return parts.join(",");
      }, point);
    const before = await where().catch(() => "");
    await page.mouse.wheel(0, direction === "down" ? 700 : -700);
    // La molette est traitée à part du script de la page (et peut s'animer) : on attend que la position
    // bouge, jusqu'à 2 s, au lieu d'un délai fixe trop court sur une machine chargée. Rien ne bouge (bout de
    // la liste atteint) : on rend la main après ce délai.
    const end = Date.now() + 2000;
    while (Date.now() < end && (await where().catch(() => before)) === before) await page.waitForTimeout(100);
    await page.waitForTimeout(150);
  }
  async key(key: PageKey, ref?: string) {
    const k = key === "Space" ? " " : key;
    if (ref) await this.el(ref).press(k, { timeout: 10_000 });
    else await this.current().keyboard.press(k);
    await this.settle();
  }
  async typeSlowly(ref: string, text: string) {
    await this.el(ref).fill("", { timeout: 10_000 });
    await this.el(ref).pressSequentially(text, { delay: 40, timeout: 30_000 });
    await this.current().waitForTimeout(400);
  }
  async hover(ref: string) {
    await this.el(ref).hover({ timeout: 10_000 });
    await this.current().waitForTimeout(400);
  }
  async waitForText(text: string, ms: number) {
    return this.current()
      .waitForFunction(hasText(text), undefined, { timeout: ms, polling: 300 })
      .then(() => true)
      .catch(() => false);
  }
  private pageId(p: Page) {
    const pages = this.context?.pages() ?? [];
    return `t${pages.indexOf(p) + 1}`;
  }
  async listTabs(): Promise<TabInfo[]> {
    const pages = (this.context?.pages() ?? []).filter((p) => !p.isClosed());
    const cur = this.page;
    return Promise.all(pages.map(async (p) => ({ id: this.pageId(p), url: p.url(), title: await p.title().catch(() => ""), active: p === cur })));
  }
  private byId(id: string) {
    const p = (this.context?.pages() ?? []).find((q) => !q.isClosed() && this.pageId(q) === id);
    if (!p) throw new Error(`Onglet ${id} introuvable : liste les onglets à nouveau.`);
    return p;
  }
  async switchTab(id: string) {
    this.page = this.byId(id);
    await this.page.bringToFront().catch(() => {});
  }
  async closeTab(id: string) {
    const p = this.byId(id);
    if ((this.context?.pages() ?? []).filter((q) => !q.isClosed()).length <= 1) throw new Error("C'est le dernier onglet : je ne le ferme pas.");
    await p.close();
    if (this.page === p) this.page = null;
  }
  async back() {
    await this.current().goBack({ waitUntil: "domcontentloaded", timeout: 15_000 }).catch(() => {});
    await this.settle();
  }
  async screenshot() {
    return this.current().screenshot({ type: "jpeg", quality: 70 });
  }
  async clickAt(x: number, y: number) {
    await this.current().mouse.click(Math.round(x), Math.round(y));
    await this.settle();
  }
  async typeText(text: string) {
    await this.current().keyboard.type(text, { delay: 20 });
  }
  async resize(width: number, height: number) {
    await this.current().setViewportSize({ width, height });
  }
  async pressKey(key: string) {
    await this.current().keyboard.press(key);
    await this.settle();
  }
  currentUrl() {
    try {
      return this.current().url();
    } catch {
      return null;
    }
  }
  urls() {
    return (this.context?.pages() ?? []).filter((p) => !p.isClosed()).map((p) => p.url());
  }
  async closeWhere(refused: (url: string) => boolean) {
    const out: string[] = [];
    for (const p of this.context?.pages() ?? []) {
      if (p.isClosed() || !refused(p.url())) continue;
      out.push(p.url());
      const open = (this.context?.pages() ?? []).filter((q) => !q.isClosed());
      // Le dernier onglet n'est pas fermé (le navigateur se fermerait) : il passe sur une page vide.
      if (open.length > 1) await p.close().catch(() => {});
      else await p.goto("about:blank").catch(() => {});
    }
    if (out.length) this.page = (this.context?.pages() ?? []).filter((q) => !q.isClosed()).at(-1) ?? null;
    return out;
  }
  async close() {
    const ctx = this.context;
    this.context = null;
    this.page = null;
    await ctx?.close().catch(() => {});
  }
}
