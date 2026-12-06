import type { DatabaseSync } from "node:sqlite";
import { similarTitles } from "./initiatives.ts";

/**
 * Idées de projets et de design (page Idées). Deux sortes :
 * - « projet » : quelque chose à construire, ou à ajouter à un projet existant ;
 * - « design » : une référence d'interface (un site, un détail) à réutiliser dans ses projets.
 *
 * Elles arrivent de trois façons :
 * - « scroll » : pendant le tour d'idées, Clark parcourt des sites avec son navigateur et note
 *   ce qui pourrait devenir un projet pour l'utilisateur ;
 * - « toi » : l'utilisateur lui lance une idée en vrac (une phrase, un lien) ;
 * - « clark » : une idée que Clark a eue en conversation ou pendant une autre tâche.
 *
 * Ensuite l'utilisateur trie : creuser (Clark fait une recherche et rend un avis), garder, écarter,
 * ou lancer (Clark en fait un plan ou une tâche de code). Rien n'est lancé sans lui.
 */
export type IdeaOrigin = "scroll" | "toi" | "clark";
export type IdeaKind = "projet" | "design";
export const IDEA_KINDS: IdeaKind[] = ["projet", "design"];
/**
 * - new     : à trier ;
 * - digging : Clark est en train de la creuser ;
 * - dug     : creusée, avec un avis ;
 * - kept    : gardée par l'utilisateur (note dans Obsidian) ;
 * - dropped : écartée (Clark ne la repropose pas) ;
 * - started : lancée (confiée à Clark dans la conversation).
 */
export type IdeaStatus = "new" | "digging" | "dug" | "kept" | "dropped" | "started";
export type IdeaVerdict = "go" | "later" | "skip";

export type Idea = {
  id: number;
  title: string;
  title_key: string;
  kind: IdeaKind;
  /** Projet : ce qu'on construirait. Design : ce qui marche dans la référence. Deux ou trois phrases. */
  pitch: string;
  /** Pourquoi c'est pour l'utilisateur (ses projets, sa stack, ce qu'il aime). */
  why: string | null;
  origin: IdeaOrigin;
  source_url: string | null;
  /** D'où ça vient, lisible : « Show HN », « r/selfhosted », « ta note du 12/11 »… */
  source_label: string | null;
  status: IdeaStatus;
  verdict: IdeaVerdict | null;
  /** Le compte rendu de Clark quand il l'a creusée (Markdown). */
  report: string | null;
  drop_reason: string | null;
  task_id: number | null;
  created_at: string;
  updated_at: string;
};

export const IDEAS_TOUR_LABEL = "idees";
export const IDEA_DIG_LABEL = "idee";
/** Conversation à part pour le tour d'idées et les recherches : rien dans la tienne. */
export const IDEAS_CHAT = 3_000_000;
export const isIdeaLabel = (label: string) => label === IDEAS_TOUR_LABEL || label === IDEA_DIG_LABEL;

export const VERDICT_LABEL: Record<IdeaVerdict, string> = { go: "À faire", later: "Pour plus tard", skip: "À laisser" };
/** Pas plus de nouvelles idées à trier que ça : au-delà, le tour d'idées attend que l'utilisateur trie. */
export const MAX_NEW = 20;
/** Idées notées au plus par tour d'idées, par sorte. */
export const MAX_PER_TOUR: Record<IdeaKind, number> = { projet: 4, design: 3 };
/**
 * Sites visités par tour, par sorte. La liste peut être longue : chaque tour en prend quelques-uns,
 * à tour de rôle, pour ne pas épuiser le quota (tout est couvert en quelques jours).
 */
export const SITES_PER_TOUR: Record<IdeaKind, number> = { projet: 4, design: 2 };

/**
 * Un fil (ton fil X, une liste X) : il change d'heure en heure, donc il est lu à chaque tour, en plus des
 * sites pris à tour de rôle, et en faisant vraiment défiler (voir ideasTourPrompt).
 */
export const isFeed = (url: string) => /^https?:\/\/(www\.)?(x|twitter)\.com\/(home|i\/lists\/\d+)\/?$/i.test(url.trim());

/** Sources proposées en un clic sur la page Idées, quand elles ne sont pas déjà dans la liste. */
export const SUGGESTED_SOURCES: Record<IdeaKind, string[]> = {
  projet: [
    "https://x.com/home",
    "https://old.reddit.com/r/ClaudeAI/top/?t=day",
    "https://old.reddit.com/r/webdev/top/?t=day",
    "https://old.reddit.com/r/shopify/top/?t=day",
    "https://old.reddit.com/r/ecommerce/top/?t=day",
    "https://github.com/trending/typescript?since=daily",
    "https://huggingface.co/papers",
    "https://simonwillison.net/",
    "https://www.indiehackers.com/",
    "https://lobste.rs/",
    "https://dev.to/top/week",
  ],
  design: ["https://godly.website/", "https://minimal.gallery/", "https://www.curated.design/", "https://tympanus.net/codrops/", "https://www.awwwards.com/websites/"],
};

export const DEFAULT_SOURCES: Record<IdeaKind, string[]> = {
  projet: [
    "https://news.ycombinator.com/show",
    "https://github.com/trending?since=daily",
    "https://github.com/trending/typescript?since=daily",
    "https://old.reddit.com/r/SideProject/top/?t=day",
    "https://old.reddit.com/r/selfhosted/top/?t=day",
    "https://old.reddit.com/r/LocalLLaMA/top/?t=day",
    "https://old.reddit.com/r/webdev/top/?t=day",
    "https://old.reddit.com/r/ClaudeAI/top/?t=day",
    "https://www.producthunt.com/",
    "https://lobste.rs/",
    "https://dev.to/top/week",
    "https://huggingface.co/papers",
    "https://simonwillison.net/",
    "https://www.indiehackers.com/",
    "https://x.com/home",
  ],
  design: [
    "https://godly.website/",
    "https://www.siteinspire.com/",
    "https://minimal.gallery/",
    "https://land-book.com/",
    "https://www.lapa.ninja/",
    "https://onepagelove.com/",
    "https://www.awwwards.com/websites/",
    "https://dribbble.com/shots/popular/web-design",
    "https://www.behance.net/galleries/ui-ux",
    "https://www.curated.design/",
    "https://saaslandingpage.com/",
    "https://tympanus.net/codrops/",
  ],
};

export const ideaKey = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

export type AddOutcome = { outcome: "added"; id: number } | { outcome: "duplicate" | "dropped_before"; id: number } | { outcome: "full" };

export class Ideas {
  private readonly db: DatabaseSync;
  private readonly listeners = new Set<(event: "added" | "changed", i?: Idea) => void>();
  private seen = "";

  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`
      CREATE TABLE IF NOT EXISTS ideas (
        id           INTEGER PRIMARY KEY,
        title        TEXT NOT NULL,
        title_key    TEXT NOT NULL,
        kind         TEXT NOT NULL DEFAULT 'projet' CHECK (kind IN ('projet','design')),
        pitch        TEXT NOT NULL,
        why          TEXT,
        origin       TEXT NOT NULL CHECK (origin IN ('scroll','toi','clark')),
        source_url   TEXT,
        source_label TEXT,
        status       TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','digging','dug','kept','dropped','started')),
        verdict      TEXT CHECK (verdict IN ('go','later','skip')),
        report       TEXT,
        drop_reason  TEXT,
        task_id      INTEGER,
        created_at   TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at   TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS ideas_key ON ideas (title_key);
      CREATE TABLE IF NOT EXISTS idea_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    `);
    const cols = db.prepare("PRAGMA table_info(ideas)").all() as { name: string }[];
    if (!cols.some((c) => c.name === "kind")) db.exec("ALTER TABLE ideas ADD COLUMN kind TEXT NOT NULL DEFAULT 'projet' CHECK (kind IN ('projet','design'))");
    this.seen = this.stamp();
  }

  onEvent(listener: (event: "added" | "changed", i?: Idea) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(event: "added" | "changed", i?: Idea) {
    this.seen = this.stamp();
    for (const l of this.listeners) l(event, i);
  }

  private stamp(): string {
    const r = this.db.prepare("SELECT count(*) AS n, coalesce(max(id), 0) AS id, coalesce(max(updated_at), '') AS at FROM ideas").get() as { n: number; id: number; at: string };
    return `${r.n}:${r.id}:${r.at}`;
  }

  /** Idées ajoutées ou changées par un autre processus (serveur de mémoire de Codex) : on le signale ici. */
  sync() {
    if (this.stamp() !== this.seen) this.emit("changed");
  }

  get(id: number): Idea | undefined {
    return this.db.prepare("SELECT * FROM ideas WHERE id = ?").get(id) as Idea | undefined;
  }

  /**
   * Pour la page : les idées à trier d'abord, dans un ordre fixe (les plus récentes en haut). Creuser une
   * idée ne la fait pas remonter : sinon la carte voisine glisse sous le pointeur, et un second clic
   * creuse la mauvaise. Les autres (gardées, lancées, écartées) : les plus récemment touchées d'abord.
   */
  list(limit = 200): Idea[] {
    return this.db
      .prepare(
        `SELECT * FROM ideas ORDER BY
           CASE WHEN status IN ('new','digging','dug') THEN 0 WHEN status = 'kept' THEN 1 WHEN status = 'started' THEN 2 ELSE 3 END,
           CASE WHEN status IN ('new','digging','dug') THEN id END DESC,
           updated_at DESC, id DESC
         LIMIT ?`,
      )
      .all(limit) as Idea[];
  }

  byStatus(status: IdeaStatus): Idea[] {
    return this.db.prepare("SELECT * FROM ideas WHERE status = ? ORDER BY id DESC").all(status) as Idea[];
  }

  /** Titres déjà vus (toutes les idées, écartées comprises) : le tour d'idées ne les refait pas. */
  knownTitles(limit = 80): string[] {
    // Une idée écartée garde la raison de l'utilisateur : le tour sait aussi ce qu'il ne veut pas.
    return (this.db.prepare("SELECT title, status, drop_reason FROM ideas ORDER BY id DESC LIMIT ?").all(limit) as { title: string; status: IdeaStatus; drop_reason: string | null }[]).map((r) =>
      r.status === "dropped" ? `${r.title} (écartée${r.drop_reason ? ` : ${r.drop_reason}` : ""})` : r.title,
    );
  }

  add(i: { title: string; pitch: string; kind?: IdeaKind; why?: string | null; origin: IdeaOrigin; sourceUrl?: string | null; sourceLabel?: string | null; taskId?: number | null }): AddOutcome {
    const key = ideaKey(i.title);
    const same = this.db.prepare("SELECT id, status FROM ideas WHERE title_key = ? ORDER BY id DESC LIMIT 1").get(key) as { id: number; status: IdeaStatus } | undefined;
    if (same) return { outcome: same.status === "dropped" ? "dropped_before" : "duplicate", id: same.id };
    // Reformulée (plus de la moitié des mots utiles en commun) d'une idée écartée : pas reproposée non plus.
    const dropped = (this.db.prepare("SELECT id, title_key FROM ideas WHERE status = 'dropped' ORDER BY id DESC LIMIT 200").all() as { id: number; title_key: string }[]).find((r) => similarTitles(r.title_key, key));
    if (dropped && i.origin !== "toi") return { outcome: "dropped_before", id: dropped.id };
    if (i.origin !== "toi" && this.byStatus("new").length >= MAX_NEW) return { outcome: "full" };
    const r = this.db
      .prepare("INSERT INTO ideas (title, title_key, kind, pitch, why, origin, source_url, source_label, task_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(i.title.trim(), key, i.kind ?? "projet", i.pitch.trim(), i.why?.trim() || null, i.origin, i.sourceUrl?.trim() || null, i.sourceLabel?.trim() || null, i.taskId ?? null);
    const id = Number(r.lastInsertRowid);
    this.emit("added", this.get(id));
    return { outcome: "added", id };
  }

  /** Change l'état d'une idée. false si elle n'existe pas. */
  setStatus(id: number, status: IdeaStatus, extra: { dropReason?: string | null; taskId?: number | null } = {}): boolean {
    const ok =
      this.db
        .prepare(
          `UPDATE ideas SET status = ?, drop_reason = CASE WHEN ? = 'dropped' THEN ? ELSE drop_reason END,
             task_id = coalesce(?, task_id), updated_at = datetime('now') WHERE id = ?`,
        )
        .run(status, status, extra.dropReason?.trim() || null, extra.taskId ?? null, id).changes > 0;
    if (ok) this.emit("changed", this.get(id));
    return ok;
  }

  /** Compte rendu de Clark après l'avoir creusée. */
  report(id: number, verdict: IdeaVerdict, report: string): boolean {
    const ok =
      this.db
        .prepare("UPDATE ideas SET status = CASE WHEN status IN ('new','digging') THEN 'dug' ELSE status END, verdict = ?, report = ?, updated_at = datetime('now') WHERE id = ?")
        .run(verdict, report.trim(), id).changes > 0;
    if (ok) this.emit("changed", this.get(id));
    return ok;
  }

  /** Une recherche interrompue (redémarrage, échec) : l'idée revient à trier au lieu de rester « en cours ». */
  unstick(id: number) {
    const ok = this.db.prepare("UPDATE ideas SET status = 'new', updated_at = datetime('now') WHERE id = ? AND status = 'digging'").run(id).changes > 0;
    if (ok) this.emit("changed", this.get(id));
  }

  remove(id: number): boolean {
    const ok = this.db.prepare("DELETE FROM ideas WHERE id = ?").run(id).changes > 0;
    if (ok) this.emit("changed");
    return ok;
  }

  private setting(key: string): string | undefined {
    return (this.db.prepare("SELECT value FROM idea_settings WHERE key = ?").get(key) as { value: string } | undefined)?.value;
  }

  private saveSetting(key: string, value: string) {
    this.db.prepare("INSERT INTO idea_settings (key, value) VALUES (?, ?) ON CONFLICT DO UPDATE SET value = excluded.value").run(key, value);
  }

  /** Les sites parcourus pendant le tour d'idées, par sorte (réglables sur la page). */
  sources(kind: IdeaKind = "projet"): string[] {
    // « sources » : la liste des projets d'avant la sorte design, gardée telle quelle.
    const raw = this.setting(kind === "projet" ? "sources" : `sources_${kind}`);
    if (raw === undefined) return [...DEFAULT_SOURCES[kind]];
    try {
      const list = JSON.parse(raw);
      return Array.isArray(list) ? list.filter((x): x is string => typeof x === "string") : [...DEFAULT_SOURCES[kind]];
    } catch {
      return [...DEFAULT_SOURCES[kind]];
    }
  }

  setSources(kind: IdeaKind, list: string[]): string[] {
    const clean = [...new Set(list.map((x) => x.trim()).filter((x) => /^https?:\/\/\S+$/i.test(x)))].slice(0, 60);
    this.saveSetting(kind === "projet" ? "sources" : `sources_${kind}`, JSON.stringify(clean));
    this.emit("changed");
    return clean;
  }

  /**
   * Les sites du prochain tour : quelques-uns par sorte, à tour de rôle dans la liste.
   * advance : le curseur avance (un vrai tour) ; sinon on regarde seulement.
   */
  nextSites(advance = false): Record<IdeaKind, string[]> {
    const out = { projet: [] as string[], design: [] as string[] };
    for (const kind of IDEA_KINDS) {
      const all = this.sources(kind);
      // Les fils d'abord, à chaque tour ; les autres sites à tour de rôle.
      out[kind].push(...all.filter(isFeed));
      const list = all.filter((u) => !isFeed(u));
      if (!list.length) continue;
      const start = Number(this.setting(`cursor_${kind}`) ?? 0) % list.length;
      const n = Math.min(SITES_PER_TOUR[kind], list.length);
      for (let k = 0; k < n; k++) out[kind].push(list[(start + k) % list.length]);
      if (advance) this.saveSetting(`cursor_${kind}`, String((start + n) % list.length));
    }
    return out;
  }
}
