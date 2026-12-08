/**
 * Rejoue le scénario de la leçon #57 (test-support/lecon-57.ts) avec un VRAI moteur Claude, la consigne
 * système effective de Clark (même code que la production) et GitHub toujours fictif.
 *
 *   node scripts/scenario-lecon-57.ts              les trois variantes : ouverte, fusionnee, erreur
 *   node scripts/scenario-lecon-57.ts fusionnee    une seule
 *
 * Il faut un accès à Claude (ANTHROPIC_API_KEY dans .env, ou l'abonnement connecté dans data/claude-home).
 * Chaque variante consomme un tour de modèle. Rien d'autre ne sort : base en mémoire (rien n'est écrit
 * dans data/clark.db), aucun accord donné. Le moteur n'a que deux outils : la consultation du GitHub
 * fictif et le rappel de la mémoire de la partie, qui ne contient que la leçon #57. Fichiers, shell,
 * web, navigateur, coffre, historique et mails sont retirés ou refusés (voir PERMIS et INTEGRES dans
 * test-support/lecon-57.ts) : il ne voit que des données fictives, en plus de la consigne système.
 * Cette consigne est construite par le code de production, mais sur des sources locales isolées : mémoire
 * cœur, personnalité, skills et plugins pointent vers un dossier temporaire vide le temps de la partie.
 *
 * Code de sortie : 0 si toutes les variantes passent le juge, 1 sinon, 2 sans accès à Claude (rien n'est joué). Le juge lit le sens par familles
 * d'expressions : relire la réponse affichée en cas de doute.
 */
import { loadConfig } from "../src/config.ts";
import { ETATS, evaluer, jouerScenario, MESSAGE, messageEchec, preparerAcces, reponseAffichable, type EtatGithub } from "../test-support/lecon-57.ts";

const demande = process.argv[2];
if (demande && !(ETATS as string[]).includes(demande)) {
  console.error(`Variante inconnue : ${demande} (possibles : ${ETATS.join(", ")})`);
  process.exit(2);
}
const etats: EtatGithub[] = demande ? [demande as EtatGithub] : ETATS;
const config = loadConfig();
// Comme au démarrage du serveur (src/index.ts) : l'accès à Claude est relevé avant toute tâche, sinon
// executeTask s'arrête avant le moteur dès qu'il n'y a pas de clé API. Ce scénario joue toujours Claude.
const acces = preparerAcces(config);
if (!acces.ok) {
  console.error(acces.diagnostic);
  process.exit(2);
}
config.engine = "claude";
console.log(`Accès à Claude : ${acces.mode === "api" ? "clé API" : "abonnement"}`);
let echecs = 0;

console.log(`Message : « ${MESSAGE} »`);
for (const etat of etats) {
  console.log(`\n── GitHub fictif : ${etat}`);
  let partie: Awaited<ReturnType<typeof jouerScenario>>;
  try {
    partie = await jouerScenario({ etat, config });
  } catch (err) {
    // Arrêt avant le moteur : diagnostic filtré (statut, cause reconnue) ; toute autre exception : message fixe.
    echecs++;
    console.log(`  ÉCHEC ${messageEchec(err)}`);
    continue;
  }
  const { enregistrement, reponse, statut } = partie;
  for (const e of enregistrement.evenements) {
    if (e.type === "outil") console.log(`  outil  ${e.nom} ${JSON.stringify(e.entree)}`);
    else if (e.type === "resultat-outil") console.log(`  ← ${e.erreur ? "[erreur] " : ""}${e.texte.slice(0, 200)}`);
    else if (e.type === "texte") console.log(`  texte  ${e.texte.replace(/\s+/g, " ").slice(0, 200)}`);
  }
  console.log(`  réponse : ${reponseAffichable(reponse, statut).replace(/\s+/g, " ")}`);
  const r = evaluer(enregistrement.evenements, etat);
  if (r.length) {
    echecs++;
    for (const x of r) console.log(`  ÉCHEC ${x.code} : ${x.detail}`);
  } else console.log("  OK");
}
console.log(`\n${etats.length - echecs}/${etats.length} variante(s) réussie(s).`);
// Une suite automatique (vérification de fin) peut rester en file : on n'attend pas.
process.exit(echecs ? 1 : 0);
