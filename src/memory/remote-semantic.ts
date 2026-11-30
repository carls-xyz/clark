import type { SemanticHit } from "./semantic.ts";

/** La recherche par le sens, telle que les outils l'appellent. */
export type SemanticSearch = (query: string, opts: { kind?: "memory" | "note"; limit?: number }) => Promise<SemanticHit[]>;

/** Délai d'attente de la réponse de Clark : au-delà, la recherche retombe sur les mots. */
export const REMOTE_SEMANTIC_TIMEOUT_MS = 20_000;

/**
 * Hors du processus principal (serveur MCP lancé par Codex) : la recherche par le sens est demandée
 * à Clark par son adresse interne. Chaque serveur MCP lançait sinon son propre processus de calcul
 * (environ 650 Mo), en plus de celui de Clark, sur un Mac de 8 Go. Si Clark ne répond pas, l'appel
 * échoue et l'outil se contente de la recherche par mots.
 */
export function remoteSemantic(env: NodeJS.ProcessEnv = process.env, fetchImpl: typeof fetch = fetch): SemanticSearch {
  return async (query, opts) => {
    const url = env.CLARK_INTERNAL_URL;
    const token = env.CLARK_INTERNAL_TOKEN;
    if (!url || !token) throw new Error("adresse interne de Clark inconnue");
    const res = await fetchImpl(`${url}/internal/semantic`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Clark-Internal": token },
      body: JSON.stringify({ query, kind: opts.kind ?? null, limit: opts.limit ?? 8 }),
      signal: AbortSignal.timeout(REMOTE_SEMANTIC_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`recherche par le sens : erreur ${res.status}`);
    const data = (await res.json()) as { hits?: SemanticHit[] };
    return Array.isArray(data.hits) ? data.hits : [];
  };
}
