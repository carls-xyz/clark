import { spawn, type ChildProcess } from "node:child_process";
import { agentEnv } from "../core/agent-env.ts";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, request, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createServer as createNetServer } from "node:net";
import { extname, join, resolve, sep } from "node:path";
import { paths } from "../config.ts";
import type { Hub } from "../core/hub.ts";

/**
 * Mode design : l'aperçu d'une copie (tâche dev), sur un port à part (CLARK_PREVIEW_PORT, 4320
 * par défaut). Une autre origine que l'interface : le code du site, écrit par un agent, ne peut
 * rien demander à Clark (les écritures exigent l'origine de l'interface).
 * - Sans réglage : les fichiers de la copie (index.html, ou la page choisie).
 * - Avec une commande ($PORT) : le serveur de dev du projet, lancé dans la copie, relayé ici.
 * Un petit script est ajouté aux pages HTML : il permet de choisir un élément, et envoie son
 * HTML et ses styles calculés à l'interface (et à elle seule).
 * Un serveur de dev que plus personne ne regarde est arrêté (CLARK_PREVIEW_IDLE_MINUTES) ; il repart
 * tout seul quand on rouvre sa page.
 */

export type PreviewState = {
  taskId: number;
  kind: "static" | "server";
  status: "starting" | "ready" | "failed";
  url: string;
  origin: string;
  error: string | null;
  log: string;
};

/**
 * Ce que la base garde de l'aperçu d'une tâche (colonne dev_tasks.preview) : l'acceptation exige un
 * aperçu qui a été prêt sur la version relue (ready_round = rounds), même s'il a été fermé depuis.
 */
export type PreviewRecord = {
  status: PreviewState["status"];
  round: number;
  ready_round: number | null;
  at: number;
  url: string;
  error: string | null;
  log: string;
};

export function readPreview(t: { preview?: string | null }): PreviewRecord | null {
  if (!t.preview) return null;
  try {
    const v = JSON.parse(t.preview);
    return v && typeof v === "object" ? (v as PreviewRecord) : null;
  } catch {
    return null;
  }
}

/** Les cadriciels web dont le serveur de dev accepte « --port » : l'aperçu se lance sans réglage. */
const WEB_FRAMEWORKS = ["next", "vite", "astro", "nuxt", "@sveltejs/kit", "@remix-run/dev", "react-scripts"];

/** La commande d'aperçu devinée pour un dépôt (package.json avec un script « dev » et un cadriciel web), ou null. */
export function detectPreviewCommand(root: string): string | null {
  try {
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { scripts?: Record<string, string>; dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
    const deps = { ...pkg.dependencies, ...pkg.devDependencies };
    if (!pkg.scripts?.dev || !WEB_FRAMEWORKS.some((f) => f in deps)) return null;
    return "npm run dev -- --port $PORT";
  } catch {
    return null;
  }
}

/** La commande d'aperçu d'un projet : la sienne, sinon celle devinée. */
export function previewCommandOf(p: { path: string; preview_command: string | null }): string | null {
  return p.preview_command?.trim() || detectPreviewCommand(p.path);
}

/** Le projet a-t-il un aperçu (réglé ou deviné) ? Alors une version ne s'accepte pas sans lui. */
export function previewExpected(p: { path: string; preview_command: string | null; preview_path: string | null }): boolean {
  return Boolean(p.preview_path?.trim() || previewCommandOf(p));
}

/** Pourquoi cette version ne peut pas être acceptée faute d'aperçu (null : rien ne l'empêche). */
export function previewBlocker(p: { path: string; preview_command: string | null; preview_path: string | null }, t: { rounds: number; preview?: string | null }): string | null {
  if (!previewExpected(p)) return null;
  const r = readPreview(t);
  if (r?.ready_round === t.rounds) return null;
  if (r && r.round === t.rounds && r.status === "failed") return `l'aperçu n'a pas démarré${r.error ? ` (${r.error})` : ""}`;
  return "l'aperçu n'a jamais démarré sur cette version";
}

/** Capture d'un élément de l'aperçu (Chrome sans fenêtre) ; remplaçable dans la démo et les tests. */
export type Shooter = (url: string, selector: string, width: number) => Promise<Buffer>;

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".txt": "text/plain; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
};

/** Minutes sans personne devant l'aperçu avant d'arrêter son serveur de dev (0 : jamais). */
export function previewIdleMinutes(): number {
  const n = Number(process.env.CLARK_PREVIEW_IDLE_MINUTES?.trim() || "20");
  return Number.isFinite(n) && n >= 0 ? n : 20;
}

/** Une page seule, sans rien du projet : pas d'aperçu, ou il redémarre (elle se recharge alors d'elle-même). */
const notice = (text: string, refresh = false) =>
  `<!doctype html><html lang="fr"><meta charset="utf-8"><meta name="viewport" content="width=device-width">${refresh ? `<meta http-equiv="refresh" content="2">` : ""}<title>Aperçu</title><p style="font:15px system-ui;padding:24px">${text}</p></html>`;

const PICKER = resolve(import.meta.dirname, "../web/preview-pick.js");
export const designDir = (taskId: number) => resolve(process.env.CLARK_DESIGN_DIR?.trim() || resolve(paths.root, "data/design"), String(taskId));

async function freePort(): Promise<number> {
  return new Promise((ok, fail) => {
    const s = createNetServer();
    s.once("error", fail);
    s.listen(0, "127.0.0.1", () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => ok(port));
    });
  });
}

const answers = (port: number) =>
  new Promise<boolean>((ok) => {
    const r = request({ host: "127.0.0.1", port, path: "/", method: "HEAD", timeout: 1500 }, (res) => {
      res.resume();
      ok(true);
    });
    r.on("error", () => ok(false));
    r.on("timeout", () => {
      r.destroy();
      ok(false);
    });
    r.end();
  });

/** Chrome sans fenêtre, un onglet par capture : rien de partagé avec le navigateur de Clark. */
export const chromeShooter: Shooter = async (url, selector, width) => {
  const { chromium } = await import("playwright-core");
  const exe = process.env.CLARK_BROWSER_EXECUTABLE?.trim() || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  if (!existsSync(exe)) throw new Error("Google Chrome est introuvable : pas de capture.");
  const browser = await chromium.launch({ executablePath: exe, headless: true });
  try {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    await page.goto(url, { waitUntil: "load", timeout: 30_000 });
    const el = page.locator(selector).first();
    await el.waitFor({ state: "visible", timeout: 10_000 });
    return await el.screenshot({ type: "jpeg", quality: 80, timeout: 15_000 });
  } finally {
    await browser.close().catch(() => {});
  }
};

let current: PreviewService | null = null;
/** Une tâche acceptée ou jetée n'a plus de copie : son aperçu se ferme. */
export const closePreviewFor = (taskId: number) => current?.close(taskId);
/** Ouvre l'aperçu d'une tâche depuis le code de Clark (fin d'un tour, acceptation). */
export const openPreviewFor = (taskId: number): Promise<{ ok: true; url: string } | { error: string }> =>
  current ? current.open(taskId) : Promise.resolve({ error: "Le serveur d'aperçu n'est pas lancé." });
/** L'adresse de l'aperçu ouverte depuis le téléphone (par Tailscale), si elle est réglée. */
export const previewPublicUrl = (url: string): string | null => current?.publicUrl(url) ?? null;

export class PreviewService {
  private readonly hub: Hub;
  private readonly wantedPort: number;
  private readonly webOrigins: string[];
  private readonly shooter: Shooter;
  /** CLARK_PREVIEW_HOST : l'adresse publiée par « tailscale serve » (ex. mac.tail1234.ts.net:8443). */
  private readonly publicHost: string | null;
  /** CLARK_TAILSCALE_USERS : par cette adresse, seuls ces comptes passent. */
  private readonly users: Set<string> | null;
  private server: Server | null = null;
  private port = 0;
  private active: (PreviewState & { root: string; target: number | null; child: ChildProcess | null }) | null = null;
  /** Dernière fois que quelqu'un regardait l'aperçu : page chargée, page visible (elle le dit chaque minute), capture. */
  private usedAt = 0;
  private capturing = 0;
  /** La tâche dont le serveur de dev a été arrêté faute de visite : sa page le relance. */
  private asleep: number | null = null;
  private idleTimer: NodeJS.Timeout | null = null;

  constructor(hub: Hub, opts: { port: number; webOrigins: string[]; shooter?: Shooter; publicHost?: string | null; users?: Set<string> | null }) {
    this.hub = hub;
    this.publicHost = opts.publicHost?.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "") || null;
    this.users = opts.users ?? null;
    this.wantedPort = opts.port;
    this.webOrigins = opts.webOrigins;
    this.shooter = opts.shooter ?? chromeShooter;
    current = this;
  }

  get origin() {
    return `http://127.0.0.1:${this.port}`;
  }

  /** L'origine vue du téléphone (HTTPS par Tailscale), ou null si elle n'est pas réglée. */
  get publicOrigin(): string | null {
    return this.publicHost ? `https://${this.publicHost}` : null;
  }

  /** La même page, par l'adresse du téléphone. */
  publicUrl(url: string): string | null {
    const o = this.publicOrigin;
    return o && url.startsWith(this.origin) ? o + url.slice(this.origin.length) : null;
  }

  /** Note l'état de l'aperçu sur la tâche, en base. */
  private record(state: { taskId: number; status: PreviewState["status"]; url: string; error: string | null; log: string }, round: number) {
    const { store } = this.hub.deps;
    const t = store.dev.get(state.taskId);
    if (!t) return;
    const prev = readPreview(t);
    const ready_round = state.status === "ready" ? round : prev?.ready_round ?? null;
    const rec: PreviewRecord = { status: state.status, round, ready_round, at: Date.now(), url: state.url, error: state.error, log: state.log.slice(-1500) };
    store.dev.update(state.taskId, { preview: JSON.stringify(rec) });
  }

  async listen(): Promise<number> {
    this.server = createServer((req, res) => {
      this.handle(req, res).catch((err) => {
        if (!res.headersSent) res.writeHead(502, { "Content-Type": "text/plain; charset=utf-8" });
        res.end(`Aperçu indisponible : ${err instanceof Error ? err.message : String(err)}`);
      });
    });
    await new Promise<void>((ok, fail) => {
      this.server!.once("error", fail);
      this.server!.listen(this.wantedPort, "127.0.0.1", () => ok());
    });
    this.port = (this.server.address() as { port: number }).port;
    this.idleTimer = setInterval(() => void this.restIfIdle(), 60_000);
    this.idleTimer.unref();
    return this.port;
  }

  /** Arrête le serveur de dev que plus personne ne regarde : il garde sinon sa mémoire et son processeur toute la nuit. */
  async restIfIdle(now = Date.now()): Promise<boolean> {
    const a = this.active;
    const idle = previewIdleMinutes();
    if (!idle || !a || a.kind !== "server" || a.status !== "ready" || this.capturing || now - this.usedAt < idle * 60_000) return false;
    await this.close();
    this.asleep = a.taskId;
    console.log(`[clark] aperçu de la tâche dev #${a.taskId} : serveur de dev arrêté après ${idle} min sans visite (il repart quand tu l'ouvres)`);
    return true;
  }

  private wake(taskId: number) {
    this.open(taskId)
      .then((r) => {
        // Tâche tranchée ou copie disparue depuis : sa page ne redemande pas sans fin.
        if ("error" in r && this.asleep === taskId) this.asleep = null;
      })
      .catch((err) => console.error("[clark] aperçu non relancé :", err));
  }

  async stop() {
    if (this.idleTimer) clearInterval(this.idleTimer);
    this.idleTimer = null;
    await this.close();
    await new Promise<void>((ok) => (this.server ? this.server.close(() => ok()) : ok()));
    if (current === this) current = null;
  }

  state(): PreviewState | null {
    if (!this.active) return null;
    const { taskId, kind, status, url, origin, error, log } = this.active;
    return { taskId, kind, status, url, origin, error, log };
  }

  /** L'ouverture en cours (serveur de dev qui démarre) : une deuxième demande pour la même tâche l'attend. */
  private opening: { taskId: number; done: Promise<{ ok: true; url: string } | { error: string }> } | null = null;

  /** Ouvre l'aperçu de cette tâche (et ferme celui d'une autre). */
  async open(taskId: number): Promise<{ ok: true; url: string } | { error: string }> {
    if (this.opening?.taskId === taskId) return this.opening.done;
    const done = this.openNow(taskId);
    const mine = { taskId, done };
    this.opening = mine;
    try {
      return await done;
    } finally {
      if (this.opening === mine) this.opening = null;
    }
  }

  private async openNow(taskId: number): Promise<{ ok: true; url: string } | { error: string }> {
    const { store } = this.hub.deps;
    const t = store.dev.get(taskId);
    if (!t) return { error: "Tâche introuvable" };
    if (!["review", "failed", "working"].includes(t.status) || !existsSync(t.worktree)) return { error: "Cette tâche n'a pas de copie à montrer." };
    const p = store.dev.project(t.project_id)!;
    if (!this.port) return { error: "Le serveur d'aperçu n'est pas lancé." };
    this.usedAt = Date.now();
    if (this.active?.taskId === taskId && this.active.status !== "failed") return { ok: true, url: this.active.url };
    await this.close();
    const page = (p.preview_path ?? "").replace(/^\/+/, "");
    const url = `${this.origin}/${page}`;
    const round = t.rounds;
    const cmd = previewCommandOf(p);
    if (!cmd) {
      const entry = resolve(t.worktree, page || "index.html");
      if (!existsSync(entry)) {
        const error = `Pas de ${page || "index.html"} dans la copie. Indique la page de l'aperçu, ou une commande de serveur de dev, dans Réglages › Projets dev.`;
        this.record({ taskId, status: "failed", url, error, log: "" }, round);
        return { error };
      }
      this.active = { taskId, kind: "static", status: "ready", url, origin: this.origin, error: null, log: "", root: realpathSync(t.worktree), target: null, child: null };
      this.record(this.active, round);
      this.hub.touch();
      return { ok: true, url };
    }
    const target = await freePort();
    const command = cmd.replaceAll("$PORT", String(target));
    const child = spawn("/bin/sh", ["-c", command], {
      cwd: t.worktree,
      env: agentEnv({ PORT: String(target), BROWSER: "none", CI: "1" }),
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    });
    const state = { taskId, kind: "server" as const, status: "starting" as PreviewState["status"], url, origin: this.origin, error: null as string | null, log: "", root: realpathSync(t.worktree), target, child: child as ChildProcess | null };
    this.active = state;
    const keep = (chunk: Buffer) => (state.log = (state.log + chunk.toString()).slice(-4000));
    child.stdout!.on("data", keep);
    child.stderr!.on("data", keep);
    child.on("exit", (code) => {
      if (this.active !== state) return;
      state.status = "failed";
      state.error = `Le serveur de dev s'est arrêté (code ${code ?? "?"}).`;
      state.child = null;
      this.record(state, round);
      this.hub.touch();
    });
    child.on("error", (err) => {
      if (this.active !== state) return;
      state.status = "failed";
      state.error = `Serveur de dev impossible à lancer : ${err.message}`;
      state.child = null;
      this.record(state, round);
      this.hub.touch();
    });
    this.record(state, round);
    this.hub.touch();
    const end = Date.now() + 90_000;
    while (Date.now() < end && this.active === state && state.status === "starting") {
      if ((await answers(target)) && this.active === state) {
        state.status = "ready";
        this.usedAt = Date.now();
        this.record(state, round);
        this.hub.touch();
        return { ok: true, url };
      }
      await new Promise((r) => setTimeout(r, 400));
    }
    if (this.active === state && state.status === "starting") {
      state.status = "failed";
      state.error = "Le serveur de dev ne répond pas après 90 s.";
      this.kill(state.child);
      state.child = null;
      this.record(state, round);
      this.hub.touch();
    }
    // Remplacé pendant le démarrage (deux ouvertures rapprochées) : ce serveur-là ne sert plus à
    // personne, close() ne le voit pas, on l'arrête ici.
    if (this.active !== state) this.kill(state.child);
    return { error: state.error ?? "Aperçu fermé." };
  }

  async close(taskId?: number) {
    if (taskId === undefined || this.asleep === taskId) this.asleep = null;
    if (!this.active || (taskId !== undefined && this.active.taskId !== taskId)) return;
    this.kill(this.active.child);
    this.active = null;
    this.hub.touch();
  }

  private kill(child: ChildProcess | null) {
    if (!child?.pid) return;
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {
      child.kill("SIGTERM");
    }
  }

  /** Capture de l'élément choisi, rangée dans data/design/<tâche>/ ; renvoie le nom du fichier. */
  async capture(taskId: number, raw: { selector: string; width: number; page: string }): Promise<{ ok: true; file: string } | { error: string }> {
    if (this.active?.taskId !== taskId || this.active.status !== "ready") return { error: "Ouvre d'abord l'aperçu de cette tâche." };
    const selector = raw.selector.trim();
    if (!selector || selector.length > 500 || /[\r\n]/.test(selector)) return { error: "Élément illisible" };
    const width = Math.round(Math.min(2000, Math.max(320, Number(raw.width) || 1280)));
    const page = String(raw.page ?? "/").startsWith("/") ? String(raw.page) : "/";
    this.capturing++;
    try {
      const shot = await this.shooter(`${this.origin}${page}`, selector, width);
      const dir = designDir(taskId);
      mkdirSync(dir, { recursive: true });
      const file = `${Date.now()}.jpg`;
      writeFileSync(join(dir, file), shot);
      return { ok: true, file };
    } catch (err) {
      return { error: `Capture impossible : ${err instanceof Error ? err.message.split("\n")[0] : String(err)}` };
    } finally {
      this.capturing--;
      this.usedAt = Date.now();
    }
  }

  private headers(html: boolean): Record<string, string> {
    return {
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      ...(html ? { "Content-Security-Policy": `frame-ancestors ${this.webOrigins.join(" ")}` } : {}),
    };
  }

  private inject(html: string): string {
    const tag = `<script src="/__clark/pick.js"></script>`;
    return /<\/body>/i.test(html) ? html.replace(/<\/body>(?![\s\S]*<\/body>)/i, `${tag}</body>`) : html + tag;
  }

  private async handle(req: IncomingMessage, res: ServerResponse) {
    const hosts = [`127.0.0.1:${this.port}`, `localhost:${this.port}`];
    const host = String(req.headers.host ?? "").toLowerCase();
    const far = Boolean(this.publicHost && host === this.publicHost);
    if (!hosts.includes(host) && !far) {
      res.writeHead(421, { "Content-Type": "text/plain; charset=utf-8" });
      return void res.end("Hôte non autorisé");
    }
    // Par Tailscale : mêmes comptes que l'interface (CLARK_TAILSCALE_USERS).
    if (far && this.users) {
      const who = String(req.headers["tailscale-user-login"] ?? "").toLowerCase();
      if (!who || !this.users.has(who)) {
        res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
        return void res.end("Compte Tailscale non autorisé");
      }
    }
    const url = new URL(req.url ?? "/", this.origin);
    if (url.pathname === "/__clark/pick.js") {
      res.writeHead(200, { ...this.headers(false), "Content-Type": "text/javascript; charset=utf-8" });
      return void res.end(`const CLARK_PARENTS = ${JSON.stringify(this.webOrigins)};\n${readFileSync(PICKER, "utf8")}`);
    }
    // Une page de l'aperçu est à l'écran (pick.js le dit chaque minute). 410 : son serveur est arrêté, elle se recharge.
    if (url.pathname === "/__clark/vu") {
      const up = Boolean(this.active);
      if (up) this.usedAt = Date.now();
      res.writeHead(up ? 204 : 410, this.headers(false));
      return void res.end();
    }
    const opens = req.method === "GET" && String(req.headers.accept ?? "").includes("text/html");
    // Arrêté faute de visite, et sa page est rouverte (un lien de la carte, le téléphone) : il repart.
    if (!this.active && this.asleep !== null && opens) this.wake(this.asleep);
    const a = this.active;
    if (!a || a.status !== "ready") {
      const starting = a?.status === "starting" || (!a && this.opening !== null);
      // 503 : la page du projet n'est pas encore là (une vérification ne doit pas prendre celle-ci pour elle).
      res.writeHead(starting ? 503 : 404, { ...this.headers(true), "Content-Type": "text/html; charset=utf-8", ...(starting ? { "Retry-After": "2" } : {}) });
      return void res.end(starting ? notice("L'aperçu démarre, la page s'affiche dès qu'il est prêt…", true) : notice(a ? "L'aperçu n'a pas démarré. Le détail est dans la fiche de la tâche, dans Clark." : "Aucun aperçu ouvert. Ouvre-le depuis une tâche dev, dans Clark."));
    }
    if (opens) this.usedAt = Date.now();
    if (a.kind === "server") return this.proxy(req, res, a.target!, far ? this.publicOrigin! : this.origin);
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, this.headers(false));
      return void res.end();
    }
    let rel: string;
    try {
      rel = decodeURIComponent(url.pathname);
    } catch {
      rel = "\0";
    }
    // Ni fichier caché (.git, .env…), ni sortie de la copie.
    if (rel.includes("\0") || rel.split("/").some((s) => s.startsWith("."))) return this.notFound(res);
    let file = resolve(a.root, `.${rel}`);
    if (existsSync(file) && statSync(file).isDirectory()) file = join(file, "index.html");
    if (!existsSync(file)) return this.notFound(res);
    const real = realpathSync(file);
    if (real !== a.root && !real.startsWith(a.root + sep)) return this.notFound(res);
    const type = TYPES[extname(real).toLowerCase()] ?? "application/octet-stream";
    const isHtml = type.startsWith("text/html");
    const body = isHtml ? Buffer.from(this.inject(readFileSync(real, "utf8"))) : readFileSync(real);
    res.writeHead(200, { ...this.headers(isHtml), "Content-Type": type, "Content-Length": String(body.length) });
    res.end(req.method === "HEAD" ? undefined : body);
  }

  private notFound(res: ServerResponse) {
    res.writeHead(404, { ...this.headers(false), "Content-Type": "text/plain; charset=utf-8" });
    res.end("Introuvable dans la copie");
  }

  /** Relais vers le serveur de dev : les pages HTML reçoivent le script de choix d'élément. */
  private proxy(req: IncomingMessage, res: ServerResponse, target: number, origin: string) {
    const headers = { ...req.headers, host: `127.0.0.1:${target}`, "accept-encoding": "identity" };
    delete headers.origin;
    delete headers.referer;
    // Les cookies ne distinguent pas les ports : celui de l'interface ne part jamais au code du site.
    const cookie = String(headers.cookie ?? "").split(/;\s*/).filter((c) => c && !c.startsWith("clark_")).join("; ");
    if (cookie) headers.cookie = cookie;
    else delete headers.cookie;
    for (const k of Object.keys(headers)) if (k.startsWith("tailscale-")) delete (headers as Record<string, unknown>)[k];
    const up = request({ host: "127.0.0.1", port: target, method: req.method, path: req.url, headers }, (r) => {
      const out: Record<string, string | string[]> = {};
      for (const [k, v] of Object.entries(r.headers)) {
        if (v === undefined || ["content-security-policy", "x-frame-options", "content-length", "transfer-encoding", "connection"].includes(k)) continue;
        out[k] = k === "location" ? String(v).replace(`http://127.0.0.1:${target}`, origin).replace(`http://localhost:${target}`, origin) : v;
      }
      const isHtml = String(r.headers["content-type"] ?? "").includes("text/html");
      if (!isHtml) {
        res.writeHead(r.statusCode ?? 502, { ...out, ...this.headers(false) });
        return void r.pipe(res);
      }
      const chunks: Buffer[] = [];
      r.on("data", (c: Buffer) => chunks.push(c));
      r.on("end", () => {
        const body = Buffer.from(this.inject(Buffer.concat(chunks).toString("utf8")));
        res.writeHead(r.statusCode ?? 200, { ...out, ...this.headers(true), "Content-Length": String(body.length) });
        res.end(body);
      });
    });
    up.on("error", (err) => {
      if (!res.headersSent) res.writeHead(502, { "Content-Type": "text/plain; charset=utf-8" });
      res.end(`Le serveur de dev ne répond pas : ${err.message}`);
    });
    req.pipe(up);
  }
}

/** Les captures d'une tâche tranchée ne servent plus. */
export const dropDesignShots = (taskId: number) => rmSync(designDir(taskId), { recursive: true, force: true });
