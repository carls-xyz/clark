import assert from "node:assert/strict";
import { test } from "node:test";
import { CONTROL_QUERIES, lastControlRun, recallBoth, runControlChecks } from "../src/memory/control-checks.ts";
import { Store } from "../src/memory/store.ts";

function remember(store: Store, content: string, kind: "project" | "preference" = "project") {
  const r = store.propose({ kind, content, source: "test" });
  store.confirm(r.id);
  return r.id;
}

test("requêtes de contrôle : un souvenir valide qui ne ressort plus est signalé ; archivé, il ne compte pas", async () => {
  const store = new Store(":memory:");
  const portfolio = remember(store, "Camille refait son portfolio carls-xyz avec Astro");
  const boutique = remember(store, "Camille monte une boutique Shopify de coussins de grossesse");
  // Le « sens » est simulé : la requête sur les projets retrouve ces deux souvenirs.
  let broken = false;
  const sense = async (q: string) => (broken || !q.includes("projets") ? [] : [portfolio, boutique].map((id) => ({ ref: `memory:${id}`, kind: "memory" as const, title: "", score: 0.8 })));

  const first = await runControlChecks(store, sense);
  assert.equal(first.ok, true, "premier passage : la référence est prise");
  assert.equal(first.checks.length, CONTROL_QUERIES.length);
  assert.deepEqual(first.checks[0].found.sort(), [portfolio, boutique].sort());

  // La recherche par le sens casse : les deux souvenirs ne ressortent plus.
  broken = true;
  const second = await runControlChecks(store, sense);
  assert.equal(second.ok, false);
  assert.deepEqual(second.checks[0].lost.sort(), [portfolio, boutique].sort());
  assert.equal(lastControlRun(store)?.ok, false);

  // Réparée : tout ressort de nouveau.
  broken = false;
  assert.equal((await runControlChecks(store, sense)).ok, true);

  // Un souvenir archivé entre-temps n'est pas une régression.
  store.db.prepare("UPDATE memories SET archived = 1 WHERE id = ?").run(boutique);
  broken = true;
  const after = await runControlChecks(store, sense);
  assert.deepEqual(after.checks[0].lost, [portfolio]);
});

test("requêtes de contrôle : sans la recherche par le sens, le passage est partiel et ne remplace pas la référence", async () => {
  const store = new Store(":memory:");
  const id = remember(store, "Camille préfère des messages courts et directs", "preference");
  const sense = async () => [{ ref: `memory:${id}`, kind: "memory" as const, title: "", score: 0.8 }];
  await runControlChecks(store, sense);
  const off = await runControlChecks(store, null);
  assert.equal(off.partial, true);
  // La référence prise avec le sens est gardée : le passage suivant, avec le sens, est stable.
  assert.equal((await runControlChecks(store, sense)).ok, true);
  // Un contrôle ne compte pas comme un usage du souvenir.
  assert.equal((store.get(id) as any).use_count ?? 0, 0);
});

test("recall : la même recherche par les mots puis par le sens, sans doublon ni souvenir expiré", async () => {
  const store = new Store(":memory:");
  const a = remember(store, "Camille code Clark en TypeScript");
  const b = remember(store, "Camille a un portfolio sur Vercel");
  store.db.prepare("UPDATE memories SET expires_at = '2000-01-01' WHERE id = ?").run(b);
  const { rows, senseOk } = await recallBoth(store, "TypeScript", 8, async () => [
    { ref: `memory:${a}`, kind: "memory", title: "", score: 0.9 },
    { ref: `memory:${b}`, kind: "memory", title: "", score: 0.7 },
  ]);
  assert.equal(senseOk, true);
  assert.deepEqual(rows.map((m) => m.id), [a]);
});
