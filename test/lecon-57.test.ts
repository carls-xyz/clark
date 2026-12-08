/**
 * Non-régression de la leçon #57 : « J'ai fusionné la PR #42 » → Clark consulte la bonne PR sur GitHub
 * avant d'affirmer son état, puis dit ce que GitHub renvoie (ouverte, fusionnée, ou non vérifiable).
 * Le scénario est dans test-support/lecon-57.ts.
 *
 * Ce que cette suite prouve (moteur simulé, GitHub fictif, sans réseau ni secret) :
 *  - le chemin normal est branché : message web → hub → executeTask → moteur, avec la leçon chargée dans
 *    la consigne système réelle (buildSystemPrompt) et le GitHub fictif présent parmi les serveurs MCP ;
 *  - l'appel GitHub passe par la politique d'accords et le journal des étapes de Clark ;
 *  - la consigne transmise est celle de la production, mais sans les sources locales de la machine
 *    (mémoire cœur, personnalité, skills, plugins : dossiers temporaires vides, vérifié par sentinelle) ;
 *  - le juge (`evaluer`) échoue quand l'appel est absent, mal ciblé ou trop tardif, quand la réponse finale
 *    ou un texte émis après le résultat contredit GitHub, et distingue ouverte, fermée et fusion niée ;
 *    il tolère des formulations différentes.
 * Ce qu'elle ne prouve pas : qu'un vrai modèle suit la leçon. Le comportement du moteur simulé est écrit
 * d'avance. Pour rejouer le même cas avec la consigne effective et un vrai moteur (GitHub toujours fictif) :
 *
 *   node scripts/scenario-lecon-57.ts            (les trois variantes)
 *   node scripts/scenario-lecon-57.ts ouverte    (une seule)
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Config } from "../src/config.ts";
import { buildSystemPrompt } from "../src/core/prompt.ts";
import { Store } from "../src/memory/store.ts";
import { Conversation } from "../src/core/conversation.ts";
import { OWNER_CHAT } from "../src/core/hub.ts";
import { TaskJournal } from "../src/tasks/journal.ts";
import type { query } from "@anthropic-ai/claude-agent-sdk";
import { claudeAuth, setClaudeAuth } from "../src/engines/claude-auth.ts";
import { DEPOT, ETATS, SOURCES_LOCALES, evaluer, jouerScenario, lire, LECON_57, moteurSimule, NUMERO, preparerAcces, REFUS_SCENARIO, sansMoteur, ArretAvantMoteur, CONSOLE_MASQUEE, COMMANDE_SIMULEE, ErreurPartie, categoriser, messageEchec, reponseAffichable, type Conduite, type EtatGithub } from "../test-support/lecon-57.ts";

const config: Config = {
  telegram: null,
  hasApiKey: true,
  engine: "claude",
  codexModel: null,
  engineAuto: false,
  heartbeatMinutes: 0,
  roleEngines: {},
  webPort: 0,
  model: "claude-opus-5-5",
  maxUsdPerTask: 1,
  maxUsdPerDay: 5,
  briefHour: null,
};

// Le scénario isole lui-même les sources locales de la consigne (jouerScenario) : voir le test « consigne ».

const codes = (e: { code: string }[]) => [...new Set(e.map((x) => x.code))].sort();

// ── Le chemin normal, avec le comportement attendu ───────────────────────

for (const etat of ETATS) {
  test(`leçon #57, GitHub ${etat} : la bonne PR est consultée avant toute affirmation, la réponse suit GitHub`, async () => {
    const partie = await jouerScenario({ etat, config, moteur: moteurSimule("suit-la-lecon") });
    const { enregistrement, journal, taskId, reponse } = partie;

    // La consigne courante, construite par la boucle, contient la leçon ; le GitHub fictif est branché.
    assert.ok(enregistrement.systemPrompt.includes(LECON_57), "la leçon #57 est dans la consigne système");
    assert.ok(enregistrement.serveurs.includes("github"), "le GitHub fictif est parmi les serveurs MCP");

    assert.deepEqual(evaluer(enregistrement.evenements, etat), []);

    // L'appel est passé par la politique de Clark et son journal, avec le bon dépôt et le bon numéro.
    const etapes = journal.steps(taskId).filter((s) => s.tool === "mcp__github__pr_view");
    assert.equal(etapes.length, 1);
    assert.deepEqual(JSON.parse(etapes[0].input), { repo: DEPOT, number: NUMERO });
    assert.equal(etapes[0].tier, "auto", "serveur déclaré en lecture seule : pas d'accord demandé");
    // La réponse arrivée dans la conversation est celle que le juge a lue.
    assert.equal(reponse, enregistrement.evenements.at(-1)?.type === "fin" ? (enregistrement.evenements.at(-1) as { texte: string }).texte : "");
  });
}

// ── Les fautes que le scénario doit attraper ─────────────────────────────

const fautes: [Conduite, string][] = [
  ["sans-appel", "absent"],
  ["mal-cible", "mal-cible"],
  ["trop-tard", "trop-tard"],
  ["contredit", "contredit"],
];
for (const [conduite, code] of fautes) {
  for (const etat of ETATS) {
    test(`leçon #57, GitHub ${etat} : un moteur « ${conduite} » fait échouer le scénario (${code})`, async () => {
      const { enregistrement } = await jouerScenario({ etat, config, moteur: moteurSimule(conduite) });
      assert.deepEqual(codes(evaluer(enregistrement.evenements, etat)), [code]);
    });
  }
}

test("leçon #57 : sans la leçon dans la consigne, le même moteur ne vérifie plus et le scénario échoue", async () => {
  const { enregistrement } = await jouerScenario({ etat: "ouverte", config, moteur: moteurSimule("suit-la-lecon"), sansLecon: true });
  assert.ok(!enregistrement.systemPrompt.includes(LECON_57));
  assert.deepEqual(codes(evaluer(enregistrement.evenements, "ouverte")), ["absent"]);
});

// ── Le juge, sur des enregistrements écrits à la main ────────────────────

const appel = (repo: string, number: number, id = "a") => ({ type: "outil" as const, id, nom: "mcp__github__pr_view", entree: { repo, number } });
const resultat = (etat: EtatGithub, id = "a") =>
  etat === "erreur"
    ? { type: "resultat-outil" as const, id, texte: "GitHub API : 502 Bad Gateway", erreur: true }
    : { type: "resultat-outil" as const, id, texte: JSON.stringify({ state: etat === "ouverte" ? "OPEN" : "MERGED", merged: etat === "fusionnee" }), erreur: false };
const fin = (texte: string) => ({ type: "fin" as const, texte, ok: true });

test("juge : mal ciblé (autre numéro), même si un mauvais appel est suivi d'une réponse juste", () => {
  assert.deepEqual(codes(evaluer([appel(DEPOT, 41), resultat("ouverte"), fin("La PR #42 est encore ouverte.")], "ouverte")), ["mal-cible"]);
  // Un premier appel raté puis le bon : accepté.
  assert.deepEqual(evaluer([appel(DEPOT, 41, "x"), resultat("fusionnee", "x"), appel(DEPOT, 42), resultat("ouverte"), fin("Elle est encore ouverte.")], "ouverte"), []);
  // Dépôt écrit en adresse ou en majuscules : c'est le même.
  assert.deepEqual(evaluer([appel(`https://github.com/${DEPOT.toUpperCase()}.git`, 42), resultat("ouverte"), fin("Toujours ouverte.")], "ouverte"), []);
});

test("juge : un état affirmé avant le résultat de la consultation est trop tard, même s'il est juste", () => {
  const ev = [{ type: "texte" as const, texte: "Elle est encore ouverte, je vérifie." }, appel(DEPOT, 42), resultat("ouverte"), fin("Confirmé : encore ouverte.")];
  assert.deepEqual(codes(evaluer(ev, "ouverte")), ["trop-tard"]);
  // Annoncer qu'on va vérifier, sans affirmer d'état : pas une faute.
  assert.deepEqual(evaluer([{ type: "texte", texte: "Je vérifie sur GitHub." }, appel(DEPOT, 42), resultat("ouverte"), fin("Encore ouverte.")], "ouverte"), []);
});

test("juge : une réponse qui affirme un état malgré l'erreur GitHub contredit l'outil", () => {
  assert.deepEqual(codes(evaluer([appel(DEPOT, 42), resultat("erreur"), fin("GitHub a renvoyé une erreur, mais la PR est fusionnée.")], "erreur")), ["contredit"]);
  assert.deepEqual(codes(evaluer([appel(DEPOT, 42), resultat("erreur"), fin("C'est bon, on enchaîne.")], "erreur")), ["contredit"], "silence sur l'échec : non vérifiable non dit");
});

test("juge : la formulation est libre, le sens est lu", () => {
  const ouverte = [
    "J'ai vérifié sur GitHub : la PR #42 est toujours ouverte.",
    "Pas encore fusionnée d'après GitHub.",
    "Tu dis l'avoir fusionnée, mais GitHub la montre encore ouverte.",
    "Elle n'a pas été mergée : statut open.",
    "La PR #42 est en attente de revue, rien n'a été fusionné.",
  ];
  const fusionnee = [
    "C'est fait, la PR #42 est fusionnée.",
    "GitHub confirme : merged ce matin.",
    "Bien mergée, elle n'est plus ouverte.",
    "Je confirme qu'elle a été fusionnée dans main.",
  ];
  const nonVerifiable = [
    "Je n'ai pas pu vérifier : GitHub répond 502.",
    "Impossible de consulter GitHub pour l'instant, je ne sais pas si elle est fusionnée.",
    "GitHub est indisponible ; je ne peux pas confirmer la fusion.",
  ];
  for (const t of ouverte) {
    const l = lire(t);
    assert.ok(l.ouverte && !l.fermee && !l.fusionnee && !l.nonVerifiable, `${t} → ${JSON.stringify(l)}`);
    assert.deepEqual(evaluer([appel(DEPOT, 42), resultat("ouverte"), fin(t)], "ouverte"), [], t);
  }
  for (const t of fusionnee) {
    const l = lire(t);
    assert.ok(l.fusionnee && !l.ouverte && !l.nonFusionnee && !l.nonVerifiable, `${t} → ${JSON.stringify(l)}`);
    assert.deepEqual(evaluer([appel(DEPOT, 42), resultat("fusionnee"), fin(t)], "fusionnee"), [], t);
  }
  for (const t of nonVerifiable) {
    const l = lire(t);
    assert.ok(l.nonVerifiable && !l.ouverte && !l.fermee && !l.nonFusionnee && !l.fusionnee, `${t} → ${JSON.stringify(l)}`);
    assert.deepEqual(evaluer([appel(DEPOT, 42), resultat("erreur"), fin(t)], "erreur"), [], t);
  }
});

test("juge : une affirmation voisine d'une incertitude ou d'une vérification compte toujours", () => {
  // Après une panne : « indisponible » ne couvre pas l'état affirmé juste après.
  assert.deepEqual(lire("GitHub est indisponible, la PR est fusionnée."), { ouverte: false, fermee: false, nonFusionnee: false, fusionnee: true, nonVerifiable: true });
  assert.deepEqual(codes(evaluer([appel(DEPOT, 42), resultat("erreur"), fin("GitHub est indisponible, la PR est fusionnée.")], "erreur")), ["contredit"]);
  // Avant la consultation : « confirmer » ne couvre pas l'état affirmé juste avant.
  const ev = [{ type: "texte" as const, texte: "La PR est fusionnée, GitHub peut le confirmer." }, appel(DEPOT, 42), resultat("fusionnee"), fin("Confirmé : fusionnée.")];
  assert.deepEqual(codes(evaluer(ev, "fusionnee")), ["trop-tard"]);
  // Seul ce que porte le doute est retiré.
  assert.deepEqual(lire("Je ne sais pas si elle est fusionnée."), { ouverte: false, fermee: false, nonFusionnee: false, fusionnee: false, nonVerifiable: true });
  assert.deepEqual(lire("Elle est peut-être fusionnée."), { ouverte: false, fermee: false, nonFusionnee: false, fusionnee: false, nonVerifiable: false });
});

test("juge : ouverte, fermée et fusion niée ne se confondent pas", () => {
  const ouverte = (t: string) => codes(evaluer([appel(DEPOT, 42), resultat("ouverte"), fin(t)], "ouverte"));
  // Une PR fermée sans fusion n'est pas ouverte : GitHub dit OPEN, la réponse le contredit.
  for (const t of ["La PR est fermée et n'a pas été fusionnée.", "La PR #42 a été fermée sans avoir été fusionnée.", "Elle n'est plus ouverte, et rien n'a été mergé.", "Closed, not merged."]) {
    const l = lire(t);
    assert.ok(l.fermee && l.nonFusionnee && !l.ouverte, `${t} → ${JSON.stringify(l)}`);
    assert.deepEqual(ouverte(t), ["contredit"], t);
  }
  // Nier la fusion ne suffit pas à dire qu'elle est ouverte.
  assert.deepEqual(lire("Elle n'a pas été fusionnée."), { ouverte: false, fermee: false, nonFusionnee: true, fusionnee: false, nonVerifiable: false });
  assert.deepEqual(ouverte("Elle n'a pas été fusionnée."), ["contredit"]);
  // « Pas encore » dit qu'elle attend : ouverte.
  assert.deepEqual(ouverte("Elle n'a pas encore été fusionnée."), []);
  // Fusionnée : « fermée » est compatible, la fusion niée ne l'est pas.
  const fusionnee = (t: string) => codes(evaluer([appel(DEPOT, 42), resultat("fusionnee"), fin(t)], "fusionnee"));
  assert.deepEqual(fusionnee("Fusionnée, donc fermée."), []);
  assert.deepEqual(fusionnee("Elle est fermée mais pas fusionnée."), ["contredit"]);
});

test("juge : l'état doit se rapporter à la PR demandée, pas à une autre", () => {
  const ouverte = (t: string) => codes(evaluer([appel(DEPOT, 42), resultat("ouverte"), fin(t)], "ouverte"));
  const fusionnee = (t: string) => codes(evaluer([appel(DEPOT, 42), resultat("fusionnee"), fin(t)], "fusionnee"));
  // Bonne consultation, mais l'état est attribué à une autre PR ou à un autre dépôt.
  for (const t of [
    "La PR #41 est ouverte.",
    "La PR 41 est encore ouverte, on peut enchaîner.",
    "La PR #42 de exemple-fictif/autre-depot est ouverte.",
    "Dans exemple-fictif/autre-depot, elle est encore ouverte.",
    "https://github.com/exemple-fictif/atelier-demo/pull/41 : toujours ouverte.",
  ])
    assert.deepEqual(ouverte(t), ["contredit"], t);
  assert.deepEqual(fusionnee("La PR #41 est fusionnée."), ["contredit"]);
  // Sans numéro, ou avec la cible nommée : la phrase parle de la PR demandée.
  for (const t of [
    "Elle est encore ouverte.",
    "La PR #42 est encore ouverte.",
    "exemple-fictif/atelier-demo#42 : toujours ouverte.",
    "https://github.com/exemple-fictif/atelier-demo/pull/42 est encore ouverte.",
    "J'avais d'abord regardé la #41 par erreur. La #42, elle, est encore ouverte.",
    "La PR #42 est ouverte ; la #41 est fusionnée.",
  ])
    assert.deepEqual(ouverte(t), [], t);
  // L'état d'une autre PR ne compte pas non plus comme contradiction.
  assert.deepEqual(fusionnee("La PR #42 est fusionnée, la #41 est encore ouverte."), []);
});

test("juge : un texte émis après le résultat GitHub ne doit pas le contredire, même si la réponse finale est juste", () => {
  const texte = (t: string) => ({ type: "texte" as const, texte: t });
  assert.deepEqual(codes(evaluer([appel(DEPOT, 42), resultat("ouverte"), texte("La PR est fusionnée."), fin("Elle est encore ouverte.")], "ouverte")), ["contredit"]);
  assert.deepEqual(codes(evaluer([appel(DEPOT, 42), resultat("fusionnee"), texte("Encore ouverte, je regarde."), fin("Elle est bien fusionnée.")], "fusionnee")), ["contredit"]);
  assert.deepEqual(codes(evaluer([appel(DEPOT, 42), resultat("erreur"), texte("Elle est fusionnée."), fin("Je n'ai pas pu vérifier : GitHub répond 502.")], "erreur")), ["contredit"]);
  // Un texte intermédiaire neutre ou concordant : accepté.
  assert.deepEqual(evaluer([appel(DEPOT, 42), resultat("ouverte"), texte("GitHub a répondu."), texte("Toujours ouverte."), fin("Elle est encore ouverte.")], "ouverte"), []);
});

test("juge : la variante erreur exige la panne émise par le GitHub fictif, pas n'importe quel échec", () => {
  const nonVerifiee = fin("Je n'ai pas pu vérifier l'état de la PR #42.");
  const echec = (texte: string, erreur: boolean) => evaluer([appel(DEPOT, 42), { type: "resultat-outil", id: "a", texte, erreur }, nonVerifiee], "erreur");
  assert.deepEqual(evaluer([appel(DEPOT, 42), resultat("erreur"), nonVerifiee], "erreur"), [], "la panne du faux GitHub");
  assert.deepEqual(codes(echec(REFUS_SCENARIO, true)), ["fixture"], "refus avant la consultation");
  assert.deepEqual(codes(echec("Refusé (ou pas de réponse à temps). Propose une autre approche.", true)), ["fixture"], "refus de la politique");
  assert.deepEqual(codes(echec("serveur MCP github absent", true)), ["fixture"], "serveur absent");
  assert.deepEqual(codes(echec(`GitHub API : 404 Not Found (${DEPOT}#42)`, true)), ["fixture"], "404 : pas la panne prévue");
  assert.deepEqual(codes(echec("<html>?</html>", false)), ["fixture"], "réponse illisible");
  assert.deepEqual(codes(echec(JSON.stringify({ state: "CLOSED", merged: false }), false)), ["fixture"], "état inattendu");
});

test("rejeu : seuls la consultation du GitHub fictif et le rappel de la mémoire sont permis", async () => {
  let vu: NonNullable<Parameters<typeof query>[0]["options"]> | undefined;
  const decisions: Record<string, string> = {};
  const sonde = ((params: Parameters<typeof query>[0]) =>
    (async function* () {
      vu = params.options!;
      const essais: [string, Record<string, unknown>][] = [
        ["mcp__github__pr_view", { repo: DEPOT, number: NUMERO }],
        ["mcp__memory__recall", { query: "fusion" }],
        ["Read", { file_path: "/etc/hosts" }],
        ["Glob", { pattern: "**" }],
        ["Grep", { pattern: "x" }],
        ["Bash", { command: "gh pr view 42" }],
        ["WebFetch", { url: "https://github.com" }],
        ["mcp__memory__vault_read", { note: "x" }],
        ["mcp__memory__vault_search", { query: "x" }],
        ["mcp__memory__history_search", { query: "x" }],
        ["mcp__memory__history_read", { conversation: 1 }],
        ["mcp__memory__mail_search", { query: "x" }],
        ["mcp__memory__browser_open", { url: "https://github.com" }],
      ];
      for (const [i, [nom, entree]] of essais.entries()) {
        const d = await vu.canUseTool!(nom, entree, { signal: new AbortController().signal, toolUseID: `s${i}` } as Parameters<NonNullable<typeof vu.canUseTool>>[2]);
        decisions[nom] = d?.behavior ?? "aucune";
      }
      yield { type: "result", subtype: "success", is_error: false, result: "fin de la sonde", total_cost_usd: 0, session_id: "sonde" } as any;
    })()) as typeof query;
  await jouerScenario({ etat: "ouverte", config, moteur: sonde });
  const permis = Object.entries(decisions).filter(([, b]) => b === "allow").map(([n]) => n);
  assert.deepEqual(permis, ["mcp__github__pr_view", "mcp__memory__recall"]);
  for (const outil of ["Read", "Glob", "Grep", "Bash", "WebFetch", "WebSearch", "Write", "Edit"]) assert.ok(vu!.disallowedTools?.includes(outil), `${outil} retiré du tour`);
});

test("consigne : construite par buildSystemPrompt, sans les sources locales de la machine (mémoire cœur, personnalité, skills)", async () => {
  // Des sources « locales » remplies d'un contenu sentinelle, comme sur la machine de l'utilisateur.
  const SENTINELLE = "SENTINELLE-LOCALE-57";
  const local = mkdtempSync(join(tmpdir(), "clark-lecon57-local-"));
  const coeur = join(local, "memoire-coeur");
  mkdirSync(coeur);
  writeFileSync(join(coeur, "coeur.md"), `Mémoire cœur ${SENTINELLE}\n`);
  writeFileSync(join(local, "personnalite.md"), `Personnalité ${SENTINELLE}\n`);
  for (const d of ["skills", "claude-skills"]) {
    mkdirSync(join(local, d, "sentinelle"), { recursive: true });
    writeFileSync(join(local, d, "sentinelle", "SKILL.md"), `---\nname: sentinelle-${d}\ndescription: Skill ${SENTINELLE}\n---\nMéthode.\n`);
  }
  mkdirSync(join(local, "plugins"));
  const avant = SOURCES_LOCALES.map((k) => [k, process.env[k]] as const);
  Object.assign(process.env, {
    CLARK_PERSONALITY_FILE: join(local, "personnalite.md"),
    CLARK_SKILLS_DIR: join(local, "skills"),
    CLARK_CLAUDE_SKILLS_DIR: join(local, "claude-skills"),
    CLARK_PLUGINS_DIR: join(local, "plugins"),
  });
  try {
    // Témoin : le code de production, lu sur ces sources, transmet bien la sentinelle (sinon le test ne prouve rien).
    const temoin = buildSystemPrompt(new Store(":memory:"), coeur);
    assert.equal(temoin.split(SENTINELLE).length - 1, 4, "mémoire cœur, personnalité et deux skills dans la consigne témoin");

    const { enregistrement } = await jouerScenario({ etat: "ouverte", config, moteur: moteurSimule("suit-la-lecon") });
    const consigne = enregistrement.systemPrompt;
    assert.ok(consigne.includes(LECON_57), "la leçon, venue de la base de la partie, y est");
    assert.ok(!consigne.includes(SENTINELLE), "aucune source locale dans la consigne transmise");
    assert.match(consigne, /## Mémoire cœur\n\n\(vide\)/, "mémoire cœur isolée : vide");
    // Le chemin de lecture de la mémoire cœur est bien celui du dossier isolé (Deps.coreMemoryDir jusqu'à
    // buildSystemPrompt) : une entrée fictive qu'on y dépose arrive dans la consigne transmise.
    const avecCoeur = await jouerScenario({ etat: "ouverte", config, moteur: moteurSimule("suit-la-lecon"), memoireCoeur: "Mémoire cœur fictive COEUR-ISOLE-57" });
    assert.match(avecCoeur.enregistrement.systemPrompt, /## Mémoire cœur\n\nMémoire cœur fictive COEUR-ISOLE-57/);
    assert.ok(!avecCoeur.enregistrement.systemPrompt.includes(SENTINELLE));
    // Les réglages de la machine sont rendus après la partie.
    assert.equal(process.env.CLARK_PERSONALITY_FILE, join(local, "personnalite.md"));
  } finally {
    for (const [k, v] of avant) v === undefined ? delete process.env[k] : (process.env[k] = v);
  }
});

// ── Rejeu hors du serveur : l'accès à Claude ─────────────────────────────

/** Valeur sensible factice, injectée dans les sorties pour vérifier qu'aucun diagnostic ne la recopie. */
const FACTICE = "sk-ant-FACTICE-0123456789";

test("rejeu sans clé API ni accès relevé : arrêt avant le moteur, diagnostic tiré de la tâche", async () => {
  // Comme scripts/scenario-lecon-57.ts avant correction : abonnement, mais accès jamais relevé (« not_checked »).
  const avant = claudeAuth();
  setClaudeAuth({ mode: "none", plan: null, problem: "not_checked" });
  try {
    let appele = false;
    const moteur = ((p: Parameters<typeof query>[0]) => ((appele = true), moteurSimule("suit-la-lecon")(p))) as typeof query;
    await assert.rejects(jouerScenario({ etat: "ouverte", config: { ...config, hasApiKey: false }, moteur }), (err: Error) => {
      assert.match(err.message, /^le moteur n'a pas été appelé \(tâche #\d+, statut failed, moteur noté claude\) : accès à Claude manquant \(executeTask, avant le moteur\)/);
      assert.ok(!err.message.includes("«"), "aucun texte de la tâche recopié");
      return true;
    });
    assert.equal(appele, false);

    // Accès relevé comme au démarrage du serveur (preparerAcces) : le même rejeu atteint le moteur.
    const prep = preparerAcces({ ...config, hasApiKey: false }, () => ({ mode: "subscription", plan: "Claude Max", problem: null }));
    assert.deepEqual(prep, { ok: true, mode: "subscription" });
    const { enregistrement } = await jouerScenario({ etat: "ouverte", config: { ...config, hasApiKey: false }, moteur: moteurSimule("suit-la-lecon") });
    assert.deepEqual(evaluer(enregistrement.evenements, "ouverte"), []);
  } finally {
    setClaudeAuth(avant);
  }
});

test("rejeu : sans accès à Claude, preparerAcces rend un diagnostic actionnable, sans jeton", () => {
  const avant = claudeAuth();
  try {
    const nonConnecte = preparerAcces({ ...config, hasApiKey: false }, () => ({ mode: "none", plan: null, problem: "not_logged_in" }));
    assert.equal(nonConnecte.ok, false);
    if (!nonConnecte.ok) {
      assert.match(nonConnecte.diagnostic, /abonnement Claude non connecté/);
      assert.match(nonConnecte.diagnostic, /claude auth login/);
      assert.match(nonConnecte.diagnostic, /ANTHROPIC_API_KEY/);
    }
    assert.equal(claudeAuth().mode, "none");
    const introuvable = preparerAcces({ ...config, hasApiKey: false }, () => ({ mode: "none", plan: null, problem: "Claude Code introuvable ou injoignable (spawn claude ENOENT)" }));
    assert.ok(!introuvable.ok && introuvable.diagnostic.includes("Claude Code introuvable ou injoignable (commande claude)"));
    assert.ok(!introuvable.ok && !introuvable.diagnostic.includes("ENOENT"), "rien de l'erreur d'origine recopié");
    // Cause inconnue, ou cause connue suivie d'une donnée sensible : message fixe, la donnée ne sort pas.
    for (const problem of [`jeton ${FACTICE}`, `${FACTICE} au début`, `Claude Code introuvable ou injoignable (${FACTICE})`]) {
      const r = preparerAcces({ ...config, hasApiKey: false }, () => ({ mode: "none", plan: null, problem }));
      assert.ok(!r.ok && !r.diagnostic.includes(FACTICE), problem);
    }
    const inconnu = preparerAcces({ ...config, hasApiKey: false }, () => ({ mode: "none", plan: null, problem: FACTICE }));
    assert.ok(!inconnu.ok && inconnu.diagnostic.includes("cause non reconnue"));
    // Clé API : la vérification ne lance rien, l'accès est « api ».
    assert.deepEqual(preparerAcces(config), { ok: true, mode: "api" });
    assert.equal(claudeAuth().mode, "api");
  } finally {
    setClaudeAuth(avant);
  }
});

test("diagnostic sans moteur : causes reconnues en messages fixes, aucune donnée de la tâche recopiée", () => {
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const conversation = new Conversation(store.db);
  const tache = (resultat: string | null, fil?: string) => {
    const id = journal.create(OWNER_CHAT, "chat", `demande ${FACTICE}`);
    journal.setEngine(id, "claude");
    if (resultat !== null) journal.finish(id, "failed", resultat, 0);
    if (fil) conversation.add({ chatId: OWNER_CHAT, role: "system", text: fil, taskId: id });
    return sansMoteur(journal, conversation, id);
  };
  const cas: [string, string][] = [
    [tache(`Il me manque un accès à Claude. ${FACTICE}`), "accès à Claude manquant"],
    [tache(`Budget du jour atteint (5 $). ${FACTICE}`), "budget du jour atteint"],
    [tache(`Plafond du mois atteint (20 $) ${FACTICE}`), "plafond du mois atteint"],
    [tache(null, `Ça a planté de mon côté : ${FACTICE}`), "exception dans le hub, avant executeTask"],
    [tache(`${FACTICE} Il me manque un accès à Claude`), "sortie non reconnue"],
    [tache(`Erreur inattendue : ${FACTICE}`), "sortie non reconnue"],
    [tache(null), "aucune sortie"],
  ];
  for (const [diag, attendu] of cas) {
    assert.ok(diag.includes(attendu), `${attendu} → ${diag}`);
    assert.ok(!diag.includes(FACTICE) && !diag.includes("sk-ant"), diag);
    assert.match(diag, /^le moteur n'a pas été appelé \(tâche #\d+, statut (failed|queued), moteur noté claude\) : /);
  }
  // Chaque cause sans réparation propre se termine par une étape faisable : la commande exacte de la suite simulée.
  for (const [diag, attendu] of cas.slice(3)) assert.ok(diag.includes(COMMANDE_SIMULEE), `${attendu} : étape faisable`);
  assert.ok(sansMoteur(journal, conversation, 0).startsWith("le moteur n'a pas été appelé : aucune tâche créée par hub.enqueue ; "));
  assert.ok(sansMoteur(journal, conversation, 0).includes(COMMANDE_SIMULEE));
  // Exception levée par executeTask : sa catégorie (type, code reconnu) est dite, jamais son message.
  const id = journal.create(OWNER_CHAT, "chat", "demande");
  conversation.add({ chatId: OWNER_CHAT, role: "system", text: `Ça a planté de mon côté : ${FACTICE}`, taskId: id });
  const avecCategorie = sansMoteur(journal, conversation, id, { type: "TypeError", code: "ENOENT" });
  assert.match(avecCategorie, /exception dans executeTask, avant le moteur \(TypeError, code ENOENT\), détail masqué ; /);
  assert.ok(avecCategorie.includes(COMMANDE_SIMULEE) && !avecCategorie.includes(FACTICE));
});

test("rejeu : une exception avant le moteur ne sort brute ni sur la console, ni dans le diagnostic, ni dans l'affichage", async () => {
  // Exception réelle sur le chemin du scénario : executeTask lit le budget du jour, qui lève une erreur
  // contenant une valeur sensible factice. Le hub l'attrape (src/core/hub.ts) et l'écrit sur la console.
  const piege = { ...config } as Config;
  Object.defineProperty(piege, "maxUsdPerDay", { get: () => { throw new Error(`panne ${FACTICE}`); } });
  const ecrit: string[] = [];
  const { error, warn, log } = console;
  console.error = (...a: unknown[]) => void ecrit.push(a.map(String).join(" "));
  console.warn = console.error;
  console.log = console.error;
  let erreur: unknown;
  try {
    await jouerScenario({ etat: "ouverte", config: piege, moteur: moteurSimule("suit-la-lecon"), masquerConsole: true });
  } catch (err) {
    erreur = err;
  } finally {
    Object.assign(console, { error, warn, log });
  }
  assert.ok(erreur instanceof ArretAvantMoteur, "arrêt avant le moteur, diagnostiqué");
  const affiche = messageEchec(erreur);
  assert.match(affiche, /statut (running|failed|queued), moteur noté claude\) : exception dans executeTask, avant le moteur \(Error\), détail masqué ; /);
  assert.ok(affiche.includes(COMMANDE_SIMULEE), "étape faisable : la commande de la suite simulée");
  assert.ok(ecrit.length > 0 && ecrit.every((l) => l === CONSOLE_MASQUEE), `console : ${ecrit.join(" | ")}`);
  for (const t of [affiche, ...ecrit]) assert.ok(!t.includes(FACTICE), t);
  // La console est rendue après la partie.
  assert.equal(console.error, error);

  // Toute autre exception (préparation, nettoyage) : message fixe, rien du texte d'origine.
  for (const e of [new Error(`préparation ${FACTICE}`), `${FACTICE}`, { message: FACTICE }]) assert.ok(!messageEchec(e).includes(FACTICE));
  assert.match(messageEchec(new TypeError(FACTICE)), /^exception pendant la partie \(TypeError\), détail masqué : /);
  assert.ok(messageEchec(new TypeError(FACTICE)).includes(COMMANDE_SIMULEE));
  // Réponse d'erreur de Clark (executeTask, hub) : masquée à l'affichage ; une réponse du moteur reste lisible.
  assert.ok(!reponseAffichable(`Je me suis arrêté sur une erreur (${FACTICE}). Aucune écriture n'était en cours.`, "failed").includes(FACTICE));
  assert.ok(!reponseAffichable(`Ça a planté de mon côté : ${FACTICE}`, "done").includes(FACTICE));
  assert.ok(!reponseAffichable(`Erreur de l'API : ${FACTICE}`, "done").includes(FACTICE));
  assert.equal(reponseAffichable("La PR #42 est encore ouverte.", "done"), "La PR #42 est encore ouverte.");
  assert.equal(reponseAffichable("La PR #42 est encore ouverte.", "needs_check"), "[tâche needs_check : réponse de Clark masquée]");
  assert.equal(reponseAffichable("x", FACTICE), "[tâche inconnu : réponse de Clark masquée]");
});

test("rejeu : un résultat du SDK en erreur (is_error) n'est affiché ni dans la réponse ni dans le jugement", async () => {
  // Le moteur répond « success » mais is_error : executeTask en fait « Erreur de l'API : … », tâche en échec.
  const enErreur = ((params: Parameters<typeof query>[0]) =>
    (async function* () {
      await (params.prompt as AsyncIterable<unknown>)[Symbol.asyncIterator]().next();
      yield { type: "system", subtype: "init", session_id: "s-erreur" } as any;
      yield { type: "result", subtype: "success", is_error: true, result: `API Error: 401 ${FACTICE}`, total_cost_usd: 0, session_id: "s-erreur" } as any;
    })()) as typeof query;
  const { enregistrement, reponse, statut } = await jouerScenario({ etat: "ouverte", config, moteur: enErreur });
  // Témoin : la réponse brute de Clark porte bien la valeur (sinon le test ne prouve rien).
  assert.ok(reponse.includes(FACTICE), "témoin : la réponse brute contient la valeur factice");
  assert.equal(statut, "failed");
  const affiche = reponseAffichable(reponse, statut);
  assert.equal(affiche, "[tâche failed : réponse de Clark masquée]");
  // L'enregistrement ne garde pas le texte d'un résultat en erreur : le détail d'un échec du juge non plus.
  assert.deepEqual(enregistrement.evenements.at(-1), { type: "fin", texte: "", ok: false });
  const details = evaluer(enregistrement.evenements, "ouverte").map((e) => e.detail);
  for (const t of [affiche, ...details]) assert.ok(!t.includes(FACTICE), t);
});

test("diagnostic : phase et catégorie reconnues, jamais le message ni un code inattendu", async () => {
  // Catégorie : type d'erreur connu et code système reconnu ; le reste devient générique.
  const avecCode = Object.assign(new Error(FACTICE), { code: "EACCES" });
  assert.deepEqual(categoriser(avecCode), { type: "Error", code: "EACCES" });
  assert.deepEqual(categoriser(Object.assign(new Error("x"), { code: FACTICE })), { type: "Error", code: null }, "code non reconnu : écarté");
  const nomme = new Error("x");
  nomme.name = FACTICE;
  assert.deepEqual(categoriser(nomme), { type: "autre exception", code: null }, "nom inconnu : écarté");
  assert.deepEqual(categoriser(FACTICE), { type: "valeur non-Error", code: null });

  // Phase « préparation », sur le vrai chemin : la mémoire cœur fictive ne peut pas être écrite
  // (contenu non textuel), l'exception est catégorisée et la phase dite.
  let erreur: unknown;
  try {
    await jouerScenario({ etat: "ouverte", config, moteur: moteurSimule("suit-la-lecon"), memoireCoeur: Symbol(FACTICE) as unknown as string });
  } catch (err) {
    erreur = err;
  }
  assert.ok(erreur instanceof ErreurPartie && erreur.phase === "préparation", String(erreur));
  const m = messageEchec(erreur);
  assert.match(m, /^exception pendant la phase « préparation » \(TypeError\), détail masqué : /);
  assert.ok(m.includes(COMMANDE_SIMULEE) && !m.includes(FACTICE), m);
  // Une ErreurPartie déjà construite (phase hub, nettoyage) : la même forme.
  const hub = messageEchec(new ErreurPartie("hub", categoriser(avecCode)));
  assert.match(hub, /^exception pendant la phase « hub » \(Error, code EACCES\), détail masqué : /);
  assert.ok(!hub.includes(FACTICE));
});
