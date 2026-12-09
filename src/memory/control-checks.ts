import type { SemanticSearch } from "./remote-semantic.ts";
import type { Memory, Store } from "./store.ts";

/**
 * Requêtes de contrôle de la mémoire (idée reprise d'Emilien : « les mêmes résultats sur nos 5 requêtes
 * de contrôle » après sa migration). Cinq questions fixes, formulées comme l'utilisateur les poserait, passent
 * par la même recherche que l'outil recall (mots + sens). Chaque passage note ce qu'elles retrouvent ;
 * au suivant, un souvenir encore valide qu'une requête retrouvait et qu'elle ne retrouve plus est une
 * régression de la recherche (index abîmé, modèle d'embeddings changé, entretien trop zélé) : la page
 * Santé le signale. Rien n'est modifié dans la mémoire.
 */

export const CONTROL_QUERIES = [
  "sur quels projets je travaille en ce moment",
  "mes préférences de travail et de communication",
  "les personnes avec qui je suis en contact",
  "mes échéances et rendez-vous à venir",
  "les leçons tirées de mes erreurs",
] as const;

/** Ce qu'une requête doit retrouver pour être comparée (les premiers résultats), et où on les cherche ensuite. */
const BASELINE = 5;
const WINDOW = 10;

export type CheckResult = { query: string; found: number[]; lost: number[] };
export type ControlRun = { at: string; ok: boolean; partial: boolean; checks: CheckResult[] };

function ensure(store: Store) {
  store.db.exec(`
    CREATE TABLE IF NOT EXISTS memory_checks (
      query    TEXT PRIMARY KEY,
      baseline TEXT NOT NULL,
      at       TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS memory_check_runs (
      id  INTEGER PRIMARY KEY,
      run TEXT NOT NULL
    );
  `);
}

const today = () => new Date().toLocaleDateString("en-CA");
const active = (m: Memory | undefined) => Boolean(m && !m.archived && m.status === "confirmed" && (!m.expires_at || m.expires_at.slice(0, 10) >= today()));

/**
 * La recherche de l'outil recall : par les mots (FTS), complétée par le sens (embeddings). Sans compter
 * l'usage (touch) : un contrôle ne doit pas faire remonter ce qu'il interroge.
 */
export async function recallBoth(store: Store, query: string, limit: number, search: SemanticSearch | null, opts: { touch?: boolean } = {}): Promise<{ rows: Memory[]; senseOk: boolean }> {
  const rows = store.recall(query, limit, { touch: opts.touch ?? true });
  if (!search) return { rows, senseOk: false };
  let hits: Awaited<ReturnType<SemanticSearch>>;
  try {
    hits = await search(query, { kind: "memory", limit });
  } catch {
    return { rows, senseOk: false };
  }
  for (const h of hits) {
    if (rows.length >= limit + 4) break;
    const id = Number(h.ref.slice(7));
    if (rows.some((r) => r.id === id)) continue;
    const m = store.get(id);
    if (active(m)) rows.push(m!);
  }
  return { rows, senseOk: true };
}

/** Un passage : compare à la référence, puis la remplace par ce qui est retrouvé maintenant (sauf ce qui est perdu). */
export async function runControlChecks(store: Store, search: SemanticSearch | null, at = new Date()): Promise<ControlRun> {
  ensure(store);
  const checks: CheckResult[] = [];
  let partial = false;
  for (const query of CONTROL_QUERIES) {
    const { rows, senseOk } = await recallBoth(store, query, WINDOW, search, { touch: false });
    if (!senseOk) partial = true;
    const found = rows.map((m) => m.id);
    const prev = store.db.prepare("SELECT baseline FROM memory_checks WHERE query = ?").get(query) as { baseline: string } | undefined;
    const baseline: number[] = prev ? JSON.parse(prev.baseline) : [];
    // Perdu : retrouvé la dernière fois, toujours valide, plus retrouvé. Un souvenir archivé ou expiré entre-temps ne compte pas.
    const lost = baseline.filter((id) => !found.includes(id) && active(store.get(id)));
    checks.push({ query, found, lost });
    // Sans la recherche par le sens, on ne remplace pas la référence : elle serait plus pauvre que d'habitude.
    if (senseOk || !prev) {
      const next = [...new Set([...found.slice(0, BASELINE), ...lost])];
      store.db.prepare("INSERT INTO memory_checks (query, baseline, at) VALUES (?, ?, ?) ON CONFLICT(query) DO UPDATE SET baseline = excluded.baseline, at = excluded.at").run(query, JSON.stringify(next), at.toISOString());
    }
  }
  const run: ControlRun = { at: at.toISOString(), ok: checks.every((c) => !c.lost.length), partial, checks };
  store.db.prepare("INSERT INTO memory_check_runs (run) VALUES (?)").run(JSON.stringify(run));
  store.db.prepare("DELETE FROM memory_check_runs WHERE id NOT IN (SELECT id FROM memory_check_runs ORDER BY id DESC LIMIT 30)").run();
  return run;
}

/** Le dernier passage, pour la page Santé. */
export function lastControlRun(store: Store): ControlRun | null {
  ensure(store);
  const r = store.db.prepare("SELECT run FROM memory_check_runs ORDER BY id DESC LIMIT 1").get() as { run: string } | undefined;
  return r ? (JSON.parse(r.run) as ControlRun) : null;
}
