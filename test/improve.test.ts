import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";
import {
  detect,
  improveSources,
  ImproveStore,
  isSnoozed,
  recordSignatures,
  refreshFiches,
  type ImproveSources,
  type SignatureHistory,
} from "../src/core/improve.ts";
import { errorSignature } from "../src/core/health.ts";
import { redactSecrets } from "../src/core/redact.ts";

// Les données « d'avant » de ces tests portent le prénom de l'utilisateur : celui de son réglage.
process.env.CLARK_OWNER_NAME = "Camille";

/** La signature telle que la source d'erreurs la calcule (ligne sans « [clark] », expurgée). */
const sigOf = (message: string) => errorSignature(redactSecrets(message).slice(0, 220));

const NOW = new Date("2026-11-25T10:00:00Z"); // Paris : 2026-11-25
const DAYS = ["2026-11-19", "2026-11-20", "2026-11-21", "2026-11-22", "2026-11-23", "2026-11-24", "2026-11-25"];

/** Un instant UTC au format SQLite, pour peupler `updated_at`. */
const sqlUtc = (iso: string) => new Date(iso).toISOString().slice(0, 19).replace("T", " ");

test("récurrence : 5 occurrences réparties sur au moins 2 jours ; les cas juste en dessous rejetés", () => {
  const histories: SignatureHistory[] = [
    { signature: "a", source: "error", example: "erreur a", days: [{ day: "2026-11-24", count: 2 }, { day: "2026-11-25", count: 3 }] }, // 5 / 2 jours : accepté
    { signature: "b", source: "task", example: "erreur b", days: [{ day: "2026-11-24", count: 2 }, { day: "2026-11-25", count: 2 }] }, // 4 : rejeté
    { signature: "c", source: "alert", example: "erreur c", days: [{ day: "2026-11-25", count: 5 }] }, // 1 jour : rejeté
    { signature: "d", source: "error", example: "erreur d", days: [{ day: "2026-11-10", count: 20 }] }, // hors fenêtre : ignoré
  ];
  const got = detect(histories, { now: NOW });
  assert.deepEqual(got.map((d) => d.signature), ["a"]);
  assert.equal(got[0].before.total, 5);
});

test("persistance par jour : MAX des relevés d'un même jour, jamais l'addition", () => {
  const store = new ImproveStore(new DatabaseSync(":memory:"));
  store.record("2026-11-25", "error", "x", 2, "erreur x");
  store.record("2026-11-25", "error", "x", 1, "erreur x"); // plus petit : ignoré
  assert.equal(store.dailyCounts("error", "x", 7, NOW).total, 2, "deux relevés du même jour : MAX, pas 3");
  store.record("2026-11-25", "error", "x", 5, "erreur x"); // plus grand : retenu
  assert.equal(store.dailyCounts("error", "x", 7, NOW).total, 5);
  store.record("2026-11-24", "error", "x", 3, "erreur x"); // autre jour : s'ajoute au total
  assert.equal(store.dailyCounts("error", "x", 7, NOW).total, 8);
});

test("mesure « avant » : un compte par jour sur 7 jours", () => {
  const store = new ImproveStore(new DatabaseSync(":memory:"));
  store.record("2026-11-24", "error", "y", 2, "erreur y");
  store.record("2026-11-25", "error", "y", 4, "erreur y");
  const before = store.dailyCounts("error", "y", 7, NOW);
  assert.equal(before.days.length, 7);
  assert.deepEqual(before.days.map((d) => d.day), DAYS);
  assert.equal(before.total, 6);
  assert.equal(before.days.find((d) => d.day === "2026-11-24")?.count, 2);
});

test("source dans l'identité : même texte, erreur et alerte restent distinctes", () => {
  const store = new ImproveStore(new DatabaseSync(":memory:"));
  store.record("2026-11-25", "error", "sig", 3, "même texte");
  store.record("2026-11-25", "alert", "sig", 7, "même texte");
  assert.equal(store.dailyCounts("error", "sig", 7, NOW).total, 3, "l'alerte n'écrase pas l'erreur");
  assert.equal(store.dailyCounts("alert", "sig", 7, NOW).total, 7);
});

test("exemples expurgés et titre maîtrisé : aucun jeton stocké", () => {
  const store = new ImproveStore(new DatabaseSync(":memory:"));
  const leak = "échec push ghp_abcdefghijklmnopqrstuvwxyz12 vers le dépôt";
  store.record("2026-11-24", "error", "z", 3, leak);
  store.record("2026-11-25", "error", "z", 2, leak);
  const raw = store.histories("2026-11-19");
  assert.doesNotMatch(raw[0].example, /ghp_abc/, "le relevé stocké est expurgé");

  const applied = refreshFiches(store, NOW);
  assert.deepEqual(applied.map((d) => d.signature), ["z"]);
  const fiche = store.fiche("error", "z");
  assert.ok(fiche);
  assert.equal(fiche.status, "detected");
  assert.equal(fiche.title, "Erreur récurrente dans le journal", "titre tiré d'un libellé maîtrisé, pas du texte de l'erreur");
  assert.doesNotMatch(fiche.examples, /ghp_abc/, "les exemples de la fiche sont expurgés");
  assert.doesNotMatch(fiche.title, /ghp_abc/);
});

test("une fiche 'dismissed', 'done' ou 'snoozed' non expiré n'est pas recréée", () => {
  const store = new ImproveStore(new DatabaseSync(":memory:"));
  for (const sig of ["dis", "don", "sno"]) {
    store.record("2026-11-24", "error", sig, 3, `erreur ${sig}`);
    store.record("2026-11-25", "error", sig, 3, `erreur ${sig}`);
  }
  refreshFiches(store, NOW);
  store.setStatus("error", "dis", "dismissed", NOW);
  store.setStatus("error", "don", "done", NOW);
  store.setStatus("error", "sno", "snoozed", NOW);
  assert.equal(isSnoozed(store.fiche("error", "sno")!, NOW), true);

  const applied = refreshFiches(store, NOW);
  assert.equal(applied.length, 0, "aucune n'est ramenée à 'detected'");
  assert.equal(store.fiche("error", "dis")!.status, "dismissed");
  assert.equal(store.fiche("error", "don")!.status, "done");
  assert.equal(store.fiche("error", "sno")!.status, "snoozed");

  assert.equal(isSnoozed(store.fiche("error", "sno")!, new Date("2026-11-29T10:00:00Z")), false, "sommeil écoulé après 3 jours");
});

test("sources réelles : les tâches sont datées par updated_at, pas par le jour courant", () => {
  const db = new DatabaseSync(":memory:");
  // Colonnes lues par la source : parent_id (tâches de premier niveau) et result (la cause). Résultat
  // vide ici : une seule cause, « sans message », pour les 5 échecs.
  db.exec("CREATE TABLE tasks (id INTEGER PRIMARY KEY, label TEXT, status TEXT, result TEXT, parent_id INTEGER, updated_at TEXT)");
  const ins = db.prepare("INSERT INTO tasks (label, status, updated_at) VALUES (?, ?, ?)");
  // 3 échecs lundi 23, 2 échecs mardi 24, tous du même label : 5 sur 2 jours.
  for (let i = 0; i < 3; i++) ins.run("brief", "failed", sqlUtc("2026-11-23T09:00:00Z"));
  for (let i = 0; i < 2; i++) ins.run("brief", "failed", sqlUtc("2026-11-24T09:00:00Z"));
  const store = new ImproveStore(db);
  const sources = improveSources({ db, logFile: "/dev/null", alerts: () => ({ seen: {}, active: {}, gone: {}, history: [] }), stalled: () => [] });

  // Même si on relève plusieurs fois le 25, les occurrences restent sur le 23 et le 24.
  recordSignatures(store, sources, NOW);
  recordSignatures(store, sources, NOW);
  const applied = refreshFiches(store, NOW);
  assert.equal(applied.length, 1);
  assert.equal(applied[0].source, "task");
  assert.equal(applied[0].before.total, 5, "5 échecs réels, pas un cumul recompté chaque jour");
  assert.equal(applied[0].before.days.find((d) => d.day === "2026-11-25")?.count, 0, "rien attribué au jour courant");
});

test("source réelle d'erreurs : passage à minuit sans nouvel événement n'invente rien", () => {
  const dir = mkdtempSync(join(tmpdir(), "clark-improve-"));
  after(() => rmSync(dir, { recursive: true, force: true }));
  const logFile = join(dir, "clark.log");
  // Un démarrage, puis 5 occurrences de la même erreur (déjà présentes « hier »). Lignes terminées.
  writeFileSync(logFile, ["[clark] démarré — moteur claude", ...Array(5).fill("[clark] échec de la tâche 12 : timeout"), ""].join("\n"));

  const db = new DatabaseSync(":memory:");
  const store = new ImproveStore(db);
  const sources = improveSources({ db, logFile, alerts: () => ({ seen: {}, active: {}, gone: {}, history: [] }), stalled: () => [] });

  const day1 = new Date("2026-11-24T10:00:00Z");
  recordSignatures(store, sources, day1); // les 5 erreurs attribuées au 24
  recordSignatures(store, sources, day1); // même relevé : rien de plus (delta nul)

  const day2 = new Date("2026-11-25T10:00:00Z"); // minuit franchi, aucune nouvelle ligne
  recordSignatures(store, sources, day2);

  const hist = store.histories("2026-11-18");
  assert.equal(hist.length, 1);
  const total = hist[0].days.reduce((s, d) => s + d.count, 0);
  assert.equal(total, 5, "le passage à minuit ne réattribue pas les erreurs d'hier");
  const d25 = store.dailyCounts("error", hist[0].signature, 7, day2).days.find((d) => d.day === "2026-11-25");
  assert.equal(d25?.count, 0, "rien le 25 sans nouvelle erreur");
  // Pas récurrent (1 seul jour) : aucune fiche.
  assert.equal(refreshFiches(store, day2).length, 0);
});

test("source d'erreurs : une signature hors du top 8 garde sa base ; de retour après minuit, rien n'est réinventé", () => {
  const dir = mkdtempSync(join(tmpdir(), "clark-improve-"));
  after(() => rmSync(dir, { recursive: true, force: true }));
  const logFile = join(dir, "clark.log");
  // 8 signatures bruyantes (6 occurrences chacune) + une cible « omega » à 5 : la cible est au 9e rang.
  const noisy = ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot", "golf", "hotel"];
  const lines = ["[clark] démarré — moteur claude"];
  for (const w of noisy) for (let i = 0; i < 6; i++) lines.push(`[clark] erreur réseau ${w}`);
  for (let i = 0; i < 5; i++) lines.push("[clark] erreur cible omega");
  lines.push(""); // ligne finale terminée
  writeFileSync(logFile, lines.join("\n"));

  const db = new DatabaseSync(":memory:");
  const store = new ImproveStore(db);
  const sources = improveSources({ db, logFile, alerts: () => ({ seen: {}, active: {}, gone: {}, history: [] }), stalled: () => [] });

  const day1 = new Date("2026-11-24T10:00:00Z");
  recordSignatures(store, sources, day1); // la cible (9e) est bien suivie : 5 attribuées au 24
  const day2 = new Date("2026-11-25T10:00:00Z"); // minuit franchi, aucune nouvelle ligne
  recordSignatures(store, sources, day2);

  const omega = store.histories("2026-11-18").find((h) => h.signature === sigOf("erreur cible omega"));
  assert.ok(omega, "la cible hors top 8 est quand même suivie");
  const total = omega!.days.reduce((s, d) => s + d.count, 0);
  assert.equal(total, 5, "aucun cumul fantôme réattribué au nouveau jour");
  const counts = store.dailyCounts("error", omega!.signature, 7, day2);
  assert.equal(counts.days.find((d) => d.day === "2026-11-24")?.count, 5);
  assert.equal(counts.days.find((d) => d.day === "2026-11-25")?.count, 0, "rien le 25 sans nouvelle occurrence");
});

test("source d'agents silencieux : des épisodes successifs, jamais simultanés, comptent chacun", () => {
  const db = new DatabaseSync(":memory:");
  const store = new ImproveStore(db);
  let now = new Date("2026-11-24T10:00:00Z");
  let stalledNow: { taskId: number; since: number }[] = [];
  const sources = improveSources({ db, logFile: "/dev/null", alerts: () => ({ seen: {}, active: {}, gone: {}, history: [] }), stalled: () => stalledNow });

  const d24 = new Date("2026-11-24T09:00:00Z").getTime();
  const d25 = new Date("2026-11-25T09:00:00Z").getTime();
  // Lundi : trois épisodes distincts observés à trois ticks, jamais ensemble.
  for (const taskId of [1, 2, 3]) {
    stalledNow = [{ taskId, since: d24 }];
    recordSignatures(store, sources, now);
  }
  // Mardi : deux autres épisodes distincts, également successifs.
  now = new Date("2026-11-25T10:00:00Z");
  for (const taskId of [4, 5]) {
    stalledNow = [{ taskId, since: d25 }];
    recordSignatures(store, sources, now);
  }

  const applied = refreshFiches(store, now);
  assert.equal(applied.length, 1, "5 épisodes distincts sur 2 jours : une fiche");
  assert.equal(applied[0].source, "silent");
  assert.equal(applied[0].before.total, 5, "chaque épisode compte, pas seulement le pic simultané (1)");
  assert.equal(applied[0].before.days.find((d) => d.day === "2026-11-24")?.count, 3);
  assert.equal(applied[0].before.days.find((d) => d.day === "2026-11-25")?.count, 2);
});

test("fenêtre par position : des lignes ordinaires après minuit ne rouvrent pas d'anciennes erreurs", () => {
  const dir = mkdtempSync(join(tmpdir(), "clark-improve-"));
  after(() => rmSync(dir, { recursive: true, force: true }));
  const logFile = join(dir, "clark.log");
  writeFileSync(logFile, ["[clark] démarré — moteur claude", ...Array(5).fill("[clark] échec de la tâche 12 : timeout"), ""].join("\n"));

  const db = new DatabaseSync(":memory:");
  const store = new ImproveStore(db);
  const sources = improveSources({ db, logFile, alerts: () => ({ seen: {}, active: {}, gone: {}, history: [] }), stalled: () => [] });

  const day1 = new Date("2026-11-24T10:00:00Z");
  recordSignatures(store, sources, day1); // les 5 erreurs lues et attribuées au 24

  // Après minuit : plus de 400 ko de lignes ordinaires, qui repousseraient les erreurs hors d'un tail.
  const filler = Array(600).fill("[clark] tout va bien ".padEnd(1000, "x")).join("\n") + "\n";
  appendFileSync(logFile, filler);
  const day2 = new Date("2026-11-25T10:00:00Z");
  recordSignatures(store, sources, day2);

  const err = store.histories("2026-11-18").find((h) => /timeout/.test(h.example));
  assert.ok(err, "l'erreur du 24 reste connue");
  assert.equal(err!.days.reduce((s, d) => s + d.count, 0), 5, "aucune occurrence recomptée : la baisse du total n'est pas un redémarrage");
  assert.equal(store.dailyCounts("error", err!.signature, 7, day2).days.find((d) => d.day === "2026-11-25")?.count, 0, "rien le 25");
});

test("exemples gardés : une affectation NOM=valeur de format inconnu n'est persistée nulle part", () => {
  const store = new ImproveStore(new DatabaseSync(":memory:"));
  const leak = "[clark] échec : CLARK_FOO=valeur_inconnue_xyz refusée par le service";
  store.record("2026-11-24", "error", "k", 3, leak);
  store.record("2026-11-25", "error", "k", 2, leak);

  const raw = store.histories("2026-11-19")[0];
  assert.doesNotMatch(raw.example, /CLARK_FOO=valeur_inconnue_xyz/, "le relevé stocké est masqué");
  assert.doesNotMatch(raw.example, /valeur_inconnue_xyz/);

  const applied = refreshFiches(store, NOW);
  assert.equal(applied.length, 1);
  const fiche = store.fiche("error", "k")!;
  for (const field of [fiche.title, fiche.examples, fiche.before]) {
    assert.doesNotMatch(field, /CLARK_FOO=valeur_inconnue_xyz/, "aucun champ persisté ne contient la valeur inconnue");
    assert.doesNotMatch(field, /valeur_inconnue_xyz/);
  }
});

test("exemples gardés : chaque exemple est borné à 160 caractères", () => {
  const store = new ImproveStore(new DatabaseSync(":memory:"));
  store.record("2026-11-25", "error", "long", 1, "[clark] erreur " + "mot ".repeat(100));
  assert.ok(store.histories("2026-11-19")[0].example.length <= 160);
});

test("exemples d'erreur : ni affectation avec espaces ni extrait de page dans les deux tables", () => {
  const dir = mkdtempSync(join(tmpdir(), "clark-improve-"));
  after(() => rmSync(dir, { recursive: true, force: true }));
  const logFile = join(dir, "clark.log");
  const line = "[clark] échec : API_KEY = demo-123 ; page: Bonjour ceci est le contenu secret de la page\n";
  writeFileSync(logFile, "[clark] démarré — moteur claude\n" + line.repeat(3)); // 3 lundi
  const db = new DatabaseSync(":memory:");
  const store = new ImproveStore(db);
  const sources = improveSources({ db, logFile, alerts: () => ({ seen: {}, active: {}, gone: {}, history: [] }), stalled: () => [] });

  recordSignatures(store, sources, new Date("2026-11-24T10:00:00Z"));
  appendFileSync(logFile, line.repeat(2)); // 2 mardi → récurrent sur 2 jours
  const now = new Date("2026-11-25T10:00:00Z");
  recordSignatures(store, sources, now);

  const forbidden = [/API_KEY/, /demo-123/, /Bonjour/, /contenu secret/, /de la page/];
  const hist = store.histories("2026-11-18");
  assert.equal(hist.length, 1);
  for (const re of forbidden) assert.doesNotMatch(hist[0].example, re, `improve_signatures.example laisse passer ${re}`);

  const applied = refreshFiches(store, now);
  assert.equal(applied.length, 1);
  const fiche = store.fiche("error", hist[0].signature)!;
  for (const re of forbidden) {
    assert.doesNotMatch(fiche.examples, re, `improvements.examples laisse passer ${re}`);
    assert.doesNotMatch(fiche.title, re);
  }
});

test("rotation par remplacement : un nouveau journal de taille égale ou supérieure n'est pas sauté", () => {
  const dir = mkdtempSync(join(tmpdir(), "clark-improve-"));
  after(() => rmSync(dir, { recursive: true, force: true }));
  const logFile = join(dir, "clark.log");
  writeFileSync(logFile, "[clark] démarré — moteur claude\n" + "[clark] erreur un\n".repeat(3));
  const db = new DatabaseSync(":memory:");
  const store = new ImproveStore(db);
  const sources = improveSources({ db, logFile, alerts: () => ({ seen: {}, active: {}, gone: {}, history: [] }), stalled: () => [] });

  const now = new Date("2026-11-24T10:00:00Z");
  recordSignatures(store, sources, now); // lit « erreur un » ×3

  // Remplacement entre deux relevés : autre fichier (inode différent), plus gros, erreurs dès le début.
  rmSync(logFile);
  writeFileSync(logFile, "[clark] démarré — moteur claude\n" + "[clark] erreur deux remplacement\n".repeat(4));
  recordSignatures(store, sources, now);

  const deux = store.histories("2026-11-18").find((h) => h.signature === sigOf("erreur deux remplacement"));
  assert.ok(deux, "le nouveau journal est relu depuis le début");
  assert.equal(deux!.days.find((d) => d.day === "2026-11-24")?.count, 4, "les erreurs du remplaçant ne sont pas sautées");
});

test("reprise par octets : une limite initiale au milieu d'un caractère multioctet ne décale pas le curseur", () => {
  const dir = mkdtempSync(join(tmpdir(), "clark-improve-"));
  after(() => rmSync(dir, { recursive: true, force: true }));
  const logFile = join(dir, "clark.log");
  // « é » (2 octets) au tout début ; on dimensionne pour que l'offset initial (taille − 400 000) tombe
  // sur son 2e octet (continuation) — soit au milieu du caractère.
  const tailLine = "\n[clark] erreur multibyte unique\n";
  const padLen = 400_000 - 1 - tailLine.length;
  writeFileSync(logFile, "é" + "y".repeat(padLen) + tailLine);

  const db = new DatabaseSync(":memory:");
  const store = new ImproveStore(db);
  const sources = improveSources({ db, logFile, alerts: () => ({ seen: {}, active: {}, gone: {}, history: [] }), stalled: () => [] });

  const now = new Date("2026-11-24T10:00:00Z");
  recordSignatures(store, sources, now); // lecture initiale coupée au milieu du « é »
  appendFileSync(logFile, "[clark] erreur ajoutée bien réelle\n");
  recordSignatures(store, sources, now);

  const added = store.histories("2026-11-18").find((h) => h.signature === sigOf("erreur ajoutée bien réelle"));
  assert.ok(added, "la ligne ajoutée après la coupure multioctet est bien lue");
  assert.equal(added!.days.find((d) => d.day === "2026-11-24")?.count, 1);
});

test("exemples de tâches : le label (texte libre) n'est jamais persisté, seulement une catégorie", () => {
  const db = new DatabaseSync(":memory:");
  // Colonnes lues par la source : parent_id (tâches de premier niveau) et result (la cause). Résultat
  // vide ici : une seule cause, « sans message », pour les 5 échecs.
  db.exec("CREATE TABLE tasks (id INTEGER PRIMARY KEY, label TEXT, status TEXT, result TEXT, parent_id INTEGER, updated_at TEXT)");
  const ins = db.prepare("INSERT INTO tasks (label, status, updated_at) VALUES (?, ?, ?)");
  const secretLabel = "sync token sk-demo-9 vers Bonjour contenu de page";
  for (let i = 0; i < 3; i++) ins.run(secretLabel, "failed", sqlUtc("2026-11-23T09:00:00Z"));
  for (let i = 0; i < 2; i++) ins.run(secretLabel, "failed", sqlUtc("2026-11-24T09:00:00Z"));
  const store = new ImproveStore(db);
  const sources = improveSources({ db, logFile: "/dev/null", alerts: () => ({ seen: {}, active: {}, gone: {}, history: [] }), stalled: () => [] });

  recordSignatures(store, sources, NOW);
  const forbidden = [/sk-demo-9/, /token/, /Bonjour/, /contenu de page/];
  const hist = store.histories("2026-11-19");
  assert.equal(hist.length, 1);
  assert.equal(hist[0].source, "task");
  for (const re of forbidden) assert.doesNotMatch(hist[0].example, re, `improve_signatures.example (tâche) laisse passer ${re}`);

  const applied = refreshFiches(store, NOW);
  assert.equal(applied.length, 1);
  const fiche = store.fiche("task", hist[0].signature)!;
  for (const re of forbidden) {
    assert.doesNotMatch(fiche.examples, re, `improvements.examples (tâche) laisse passer ${re}`);
    assert.doesNotMatch(fiche.title, re);
  }
});

test("exemples d'alertes : le texte libre n'est jamais persisté, seulement une catégorie", () => {
  const db = new DatabaseSync(":memory:");
  const store = new ImproveStore(db);
  const secretText = "Quota Claude atteint — jeton sk-demo-7 Bonjour contenu de page";
  const mk = (iso: string) => ({ at: new Date(iso).getTime(), kind: "alerte" as const, text: secretText });
  const history = [mk("2026-11-23T09:00:00Z"), mk("2026-11-23T10:00:00Z"), mk("2026-11-23T11:00:00Z"), mk("2026-11-24T09:00:00Z"), mk("2026-11-24T10:00:00Z")];
  const sources = improveSources({ db, logFile: "/dev/null", alerts: () => ({ seen: {}, active: {}, gone: {}, history }), stalled: () => [] });

  recordSignatures(store, sources, NOW);
  const forbidden = [/sk-demo-7/, /jeton/, /Bonjour/, /contenu de page/];
  const hist = store.histories("2026-11-19");
  assert.equal(hist.length, 1);
  assert.equal(hist[0].source, "alert");
  assert.match(hist[0].example, /quota/, "l'exemple garde une catégorie lisible");
  for (const re of forbidden) assert.doesNotMatch(hist[0].example, re, `improve_signatures.example (alerte) laisse passer ${re}`);

  const applied = refreshFiches(store, NOW);
  assert.equal(applied.length, 1);
  const fiche = store.fiche("alert", hist[0].signature)!;
  for (const re of forbidden) {
    assert.doesNotMatch(fiche.examples, re, `improvements.examples (alerte) laisse passer ${re}`);
    assert.doesNotMatch(fiche.title, re);
  }
});

test("recordSignatures ignore les comptes nuls", () => {
  const store = new ImproveStore(new DatabaseSync(":memory:"));
  const sources: ImproveSources = {
    errors: () => [{ day: "2026-11-25", source: "error", signature: "e1", count: 3, example: "err" }],
    tasks: () => [],
    alerts: () => [],
    silent: () => [{ day: "2026-11-25", source: "silent", signature: "s1", count: 0, example: "silent" }],
  };
  recordSignatures(store, sources, NOW);
  assert.equal(store.dailyCounts("error", "e1", 7, NOW).total, 3);
  assert.equal(store.dailyCounts("silent", "s1", 7, NOW).total, 0);
});

test("remplacement avec le même inode (cas courant sous Linux) : le nouveau journal est relu depuis le début", () => {
  const dir = mkdtempSync(join(tmpdir(), "clark-improve-"));
  after(() => rmSync(dir, { recursive: true, force: true }));
  const logFile = join(dir, "clark.log");
  writeFileSync(logFile, "[clark] démarré — moteur claude\n" + "[clark] erreur un\n".repeat(3));
  const db = new DatabaseSync(":memory:");
  const store = new ImproveStore(db);
  const sources = improveSources({ db, logFile, alerts: () => ({ seen: {}, active: {}, gone: {}, history: [] }), stalled: () => [] });
  const now = new Date("2026-11-24T10:00:00Z");
  recordSignatures(store, sources, now);
  // Réécrit sur place : même fichier, même inode, contenu nouveau et plus gros.
  writeFileSync(logFile, "[clark] démarré — moteur codex\n" + "[clark] erreur trois en place\n".repeat(4));
  recordSignatures(store, sources, now);
  const trois = store.histories("2026-11-18").find((h) => h.signature === sigOf("erreur trois en place"));
  assert.equal(trois?.days.find((d) => d.day === "2026-11-24")?.count, 4);
});

// --- Tâches en échec : comptées par cause, pas par étiquette seule -----------------------------------

/** Ancienne signature (étiquette seule) de la fiche « Tâches en échec à répétition » du 23 au 27 novembre. */
const OLD_HEARTBEAT_SIG = "1312decc5c";

/** Une table `tasks` avec les colonnes que lit la source (comme celle du journal). */
function tasksDb() {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE tasks (id INTEGER PRIMARY KEY, label TEXT, status TEXT, result TEXT, parent_id INTEGER, updated_at TEXT)");
  const ins = db.prepare("INSERT INTO tasks (label, status, result, parent_id, updated_at) VALUES (?, ?, ?, ?, ?)");
  const add = (label: string, status: string, result: string | null, at: string, parentId: number | null = null) => ins.run(label, status, result, parentId, sqlUtc(at));
  const sources = improveSources({ db, logFile: "/dev/null", alerts: () => ({ seen: {}, active: {}, gone: {}, history: [] }), stalled: () => [] });
  return { db, add, sources, store: new ImproveStore(db) };
}

// Messages réellement produits par Clark (src/core/agent.ts, hub.ts, recovery.ts, team.ts, engines/codex.ts).
const MSG = {
  quota: "Quota Claude atteint, je viens de le revérifier : je ne lance pas l'équipe, elle échouerait au premier agent. Remise à zéro demain à 9 h.",
  midRun: "Je me suis arrêté sur une erreur (Claude Code process exited with code 1). Aucune écriture n'était en cours : tu peux renvoyer ta demande.",
  turns: "J'ai atteint le nombre maximum d'étapes pour cette tâche. Dis-moi si je continue.",
  access: "Il me manque un accès à Claude. Connecte ton compte Claude une fois, dans un terminal :\n\n`claude setup-token`\n\npuis redémarre-moi.",
};

test("reproduction : des échecs « heartbeat » de causes sans rapport ne s'additionnent plus en une fiche 1312decc5c", () => {
  // L'étiquette qui donnait la signature de la fiche (formule d'avant : étiquette seule).
  assert.equal(errorSignature("tâche en échec : heartbeat"), OLD_HEARTBEAT_SIG);
  const { add, sources, store } = tasksDb();
  add("heartbeat", "failed", MSG.quota, "2026-11-23T09:00:00Z");
  add("heartbeat", "failed", MSG.midRun, "2026-11-23T11:00:00Z");
  add("heartbeat", "failed", MSG.turns, "2026-11-24T09:00:00Z");
  add("heartbeat", "failed", MSG.access, "2026-11-24T11:00:00Z");
  add("heartbeat", "failed", "", "2026-11-24T13:00:00Z");
  recordSignatures(store, sources, NOW);
  const applied = refreshFiches(store, NOW);
  const sigs = store.histories("2026-11-19").map((h) => h.signature);
  assert.deepEqual(sigs.filter((s) => s === OLD_HEARTBEAT_SIG), [], "plus aucune ligne 1312decc5c");
  assert.equal(store.fiche("task", OLD_HEARTBEAT_SIG), undefined, "plus de fiche 1312decc5c");
  assert.deepEqual(applied, [], "cinq causes différentes, une fois chacune : aucune fiche");
  assert.equal(new Set(sigs).size, 5, "une signature par cause");
});

test("écarté : le statut 'abandoned' (décision de l'utilisateur, tour coupé au redémarrage) n'est pas un échec", () => {
  const { add, sources, store } = tasksDb();
  for (let i = 0; i < 3; i++) add("heartbeat", "abandoned", null, "2026-11-23T09:00:00Z");
  for (let i = 0; i < 3; i++) add("heartbeat", "abandoned", null, "2026-11-24T09:00:00Z");
  recordSignatures(store, sources, NOW);
  assert.deepEqual(refreshFiches(store, NOW), []);
  assert.deepEqual(store.histories("2026-11-19"), []);
});

test("écarté : les sous-tâches d'équipe (parent_id non nul) ne comptent pas en plus de leur parente", () => {
  const { add, sources, store } = tasksDb();
  add("team", "done", "Synthèse rendue.", "2026-11-23T08:00:00Z");
  for (let i = 0; i < 3; i++) add("chercheur", "failed", MSG.turns, "2026-11-23T09:00:00Z", 1);
  for (let i = 0; i < 3; i++) add("chercheur", "failed", MSG.turns, "2026-11-24T09:00:00Z", 1);
  recordSignatures(store, sources, NOW);
  assert.deepEqual(refreshFiches(store, NOW), []);
  assert.deepEqual(store.histories("2026-11-19"), []);
});

test("écarté : les arrêts voulus par l'utilisateur (« Arrêté à ta demande… », « arrêté par Camille »)", () => {
  const { add, sources, store } = tasksDb();
  const stopped = "Arrêté à ta demande avant la fin.";
  const stoppedMidRun = "Je me suis arrêté sur une erreur (arrêté par Camille). Aucune écriture n'était en cours : tu peux renvoyer ta demande.";
  for (const result of [stopped, stoppedMidRun]) {
    for (let i = 0; i < 3; i++) add("chat", "failed", result, "2026-11-23T09:00:00Z");
    for (let i = 0; i < 3; i++) add("chat", "failed", result, "2026-11-24T09:00:00Z");
  }
  recordSignatures(store, sources, NOW);
  assert.deepEqual(refreshFiches(store, NOW), []);
  assert.deepEqual(store.histories("2026-11-19"), []);
});

test("non-régression : une même cause répétée sur la même étiquette pose toujours une fiche, qui nomme la cause", () => {
  const { add, sources, store } = tasksDb();
  for (let i = 0; i < 3; i++) add("heartbeat", "failed", MSG.quota, "2026-11-23T09:00:00Z");
  for (let i = 0; i < 2; i++) add("heartbeat", "failed", MSG.quota.replace("9 h", "14 h"), "2026-11-24T09:00:00Z");
  recordSignatures(store, sources, NOW);
  const applied = refreshFiches(store, NOW);
  assert.equal(applied.length, 1);
  assert.equal(applied[0].source, "task");
  assert.equal(applied[0].before.total, 5);
  assert.notEqual(applied[0].signature, OLD_HEARTBEAT_SIG);
  assert.equal(applied[0].example, "Tâche en échec : échec (quota)");
  assert.deepEqual(JSON.parse(store.fiche("task", applied[0].signature)!.examples), ["Tâche en échec : échec (quota)"]);
});

/** L'exemple (libellé fixe) que la source donne à un résultat de tâche, et sa signature. */
function classify(result: string | null, label = "heartbeat", status = "failed") {
  const { add, sources } = tasksDb();
  add(label, status, result, "2026-11-24T09:00:00Z");
  const [r] = sources.tasks(NOW);
  return r;
}

test("classement : chaque message connu tombe dans sa cause, reconnue par le début du message", () => {
  const cases: [string, string][] = [
    [MSG.access, "accès Claude manquant"],
    ["Je ne suis pas connecté à ChatGPT. Lance cette commande dans un terminal, puis réessaie :\n\n`codex login`", "accès Codex manquant"],
    ["Budget du jour atteint (5 $). Je reprends demain, ou monte CLARK_MAX_USD_PER_DAY.", "budget du jour atteint"],
    ["J'ai atteint le plafond de dépense pour cette tâche. Dis-moi si je continue.", "plafond de dépense de la tâche"],
    [MSG.turns, "limite d'étapes"],
    ["Je me suis arrêté avant la fin (error_during_execution).", "arrêt avant la fin"],
    ["Je me suis arrêté avant la fin. Dis-moi si je continue.", "arrêt avant la fin"],
    ["Erreur de l'API : overloaded", "erreur de l'API"],
    [
      "Je me suis arrêté sur une erreur (la conversation est devenue trop longue pour ton abonnement Claude (le mode « 1M » demande des crédits payants) ; je repars d'un fil résumé). Aucune écriture n'était en cours : tu peux renvoyer ta demande.",
      "conversation trop longue",
    ],
    [MSG.midRun, "erreur en cours de route"],
    ["Je me suis arrêté sur une erreur (socket hang up).\n\nCette écriture a peut-être déjà eu lieu :\n- Mail\n\nJe ne la refais pas sans toi.", "erreur en cours de route"],
    [MSG.quota, "quota"],
    ["Quota Codex atteint d'après la dernière lecture (à 10:12). Je n'ai pas pu le revérifier : Codex ne répond pas.", "quota"],
    ["Vérification non concluante : je ne sais toujours pas si ces écritures ont eu lieu.", "vérification non concluante"],
    ["J'ai été coupé pendant le travail de l'équipe sur « x ».\n\nAucun agent n'avait terminé.", "équipe coupée pendant une écriture"],
    ["J'ai été coupé pendant « x ».\n\nCette écriture a peut-être déjà eu lieu :\n- Mail", "coupure pendant une écriture"],
    ["L'équipe attend ta décision sur « x ».\n\nRédacteur — Vérification non concluante : …", "équipe en attente de décision"],
    ["L'équipe s'est arrêtée : Chercheur n'a pas pu finir.\n\nErreur de l'API : overloaded", "agent d'équipe en échec"],
    ["L'équipe n'a pas pu travailler.\n\nRien lu.", "équipe sans lecture possible"],
    ["Codex a échoué : raison inconnue", "échec de Codex"],
    ["Impossible de lancer Codex : spawn codex ENOENT", "lancement de Codex impossible"],
    ["Codex n'a pas pu ouvrir de conversation : timeout", "conversation Codex impossible"],
    // Une note de reprise placée en tête par le moteur ne cache pas la cause.
    ["(Nouvelle conversation : la précédente tournait sur le moteur Claude. Ma mémoire longue est intacte.)\n\nCodex a échoué : raison inconnue", "échec de Codex"],
    ["(Je n'ai pas pu rouvrir notre conversation précédente, j'en ai commencé une nouvelle. Ma mémoire longue est intacte.)\n\n" + MSG.turns, "limite d'étapes"],
  ];
  for (const [result, cause] of cases) assert.equal(classify(result).example, `Tâche en échec : échec (${cause})`, result);
  assert.equal(classify(MSG.midRun, "heartbeat", "needs_check").example, "Tâche en échec : à vérifier (erreur en cours de route)");
});

test("classement : résultat vide, message inconnu, et « quota » au milieu d'un texte libre", () => {
  assert.equal(classify(null).example, "Tâche en échec : échec (sans message)");
  assert.equal(classify("").example, "Tâche en échec : échec (sans message)");
  assert.equal(classify("   ").example, "Tâche en échec : échec (sans message)");
  assert.equal(classify(null).signature, classify("").signature);

  const a = classify("Le serveur a renvoyé une page inattendue.");
  const b = classify("Le fichier de configuration est illisible.");
  assert.equal(a.example, "Tâche en échec : échec (cause non classée)");
  assert.equal(b.example, "Tâche en échec : échec (cause non classée)");
  assert.notEqual(a.signature, b.signature, "deux causes inconnues différentes restent distinctes");
  assert.notEqual(a.signature, classify(null).signature);

  const free = classify("Voici le résumé : le quota mensuel du client est atteint, rien à faire.");
  assert.equal(free.example, "Tâche en échec : échec (cause non classée)", "un « quota » au milieu n'est pas classé quota");
  assert.notEqual(free.signature, classify(MSG.quota).signature);

  // Même cause, étiquettes différentes : fiches distinctes.
  assert.notEqual(classify(MSG.quota, "heartbeat").signature, classify(MSG.quota, "brief").signature);
});

test("historique : la fiche 1312decc5c existante et ses lignes restent identiques, rien ne plante", () => {
  const { db, add, sources, store } = tasksDb();
  // Ce qui a été rangé du 23 au 27 novembre (2, 0, 5, 7, 6) et la fiche qui en est sortie.
  const old: [string, number][] = [["2026-11-23", 2], ["2026-11-25", 5], ["2026-11-26", 7], ["2026-11-27", 6]];
  for (const [day, count] of old) store.record(day, "task", OLD_HEARTBEAT_SIG, count, "Tâche en échec : échec");
  const oldBefore = store.dailyCounts("task", OLD_HEARTBEAT_SIG, 7, new Date("2026-11-27T20:00:00Z"));
  assert.equal(oldBefore.total, 20);
  store.upsertFiche({ signature: OLD_HEARTBEAT_SIG, source: "task", title: "Tâches en échec à répétition", examples: ["Tâche en échec : échec"], before: oldBefore });
  const rowsOf = () => db.prepare("SELECT day, source, signature, count, example FROM improve_signatures WHERE signature = ? ORDER BY day").all(OLD_HEARTBEAT_SIG);
  const ficheOf = () => db.prepare('SELECT signature, source, title, examples, "before", status, updated_at FROM improvements WHERE signature = ?').get(OLD_HEARTBEAT_SIG);
  const rows0 = rowsOf();
  const fiche0 = ficheOf();

  // Le 1er décembre : de nouveaux échecs du tour de veille, de causes variées.
  const today = new Date("2026-12-01T18:00:00Z");
  add("heartbeat", "failed", MSG.quota, "2026-12-01T08:00:00Z");
  add("heartbeat", "failed", MSG.midRun, "2026-12-01T10:00:00Z");
  add("heartbeat", "failed", null, "2026-12-01T12:00:00Z");
  add("heartbeat", "needs_check", MSG.midRun, "2026-12-01T14:00:00Z");
  for (const at of [today, new Date("2026-12-02T10:00:00Z"), new Date("2026-12-03T10:00:00Z")]) {
    recordSignatures(store, sources, at);
    const applied = refreshFiches(store, at);
    assert.ok(!applied.some((d) => d.signature === OLD_HEARTBEAT_SIG), `fiche historique rafraîchie le ${at.toISOString()}`);
    assert.deepEqual(rowsOf(), rows0, "lignes historiques inchangées");
    assert.deepEqual(ficheOf(), fiche0, "fiche historique inchangée (statut, mesure « avant »)");
  }
  assert.equal(JSON.parse(store.fiche("task", OLD_HEARTBEAT_SIG)!.before).total, 20);
  assert.equal(store.countFromDay("task", OLD_HEARTBEAT_SIG, "2026-12-01"), 0, "aucune ligne pour le jour courant");
});

test("signature : une étiquette longue ne masque pas la cause (condensés séparés)", () => {
  const longLabel = `veille ${"tres-longue-etiquette ".repeat(12)}`;
  assert.ok(`tâche en échec : ${longLabel}`.length > 160);
  assert.notEqual(classify(MSG.quota, longLabel).signature, classify(MSG.turns, longLabel).signature);
  const { add, sources, store } = tasksDb();
  for (const result of [MSG.quota, MSG.turns]) {
    for (let i = 0; i < 2; i++) add(longLabel, "failed", result, "2026-11-23T09:00:00Z");
    add(longLabel, "failed", result, "2026-11-24T09:00:00Z");
  }
  recordSignatures(store, sources, NOW);
  assert.deepEqual(refreshFiches(store, NOW), [], "3 + 3 de causes différentes : sous le seuil, pas additionnés");
});

test("signature : une même erreur en cours de route, entre 'failed' et 'needs_check', donne une seule fiche", () => {
  const reason = "Claude Code process exited with code 1";
  const failed = `Je me suis arrêté sur une erreur (${reason}). Aucune écriture n'était en cours : tu peux renvoyer ta demande.`;
  const check = `Je me suis arrêté sur une erreur (${reason}).\n\nCette écriture a peut-être déjà eu lieu :\n- Mail\n\nJe ne la refais pas sans toi. Si tu reprends, je vérifie d'abord son effet.`;
  assert.equal(classify(failed).signature, classify(check, "heartbeat", "needs_check").signature);
  // Une raison qui contient elle-même des parenthèses reste entière.
  const nested = (r: string) => classify(`Je me suis arrêté sur une erreur (${r}). Aucune écriture n'était en cours : tu peux renvoyer ta demande.`).signature;
  assert.notEqual(nested("délai dépassé (réseau)"), nested("délai dépassé (disque)"));
  const { add, sources, store } = tasksDb();
  for (let i = 0; i < 2; i++) add("heartbeat", "failed", failed, "2026-11-23T09:00:00Z");
  add("heartbeat", "needs_check", check, "2026-11-23T10:00:00Z");
  add("heartbeat", "failed", failed, "2026-11-24T09:00:00Z");
  add("heartbeat", "needs_check", check, "2026-11-24T10:00:00Z");
  recordSignatures(store, sources, NOW);
  const applied = refreshFiches(store, NOW);
  assert.equal(applied.length, 1);
  assert.equal(applied[0].before.total, 5);
  assert.match(applied[0].example, /\(erreur en cours de route\)$/);
  // Une autre raison reste à part.
  assert.notEqual(classify(failed).signature, nested("socket hang up"));
});

test("confidentialité : ni l'étiquette ni le résultat d'une tâche ne sont persistés", () => {
  const { add, sources, store } = tasksDb();
  const label = "veille sk-demo-label-77 Bonjour contenu de page";
  const unknown = "Résultat : jeton ghp_FAUXJETON1234567890abcdef visible. Extrait : Bonjour, voici le contenu de la page client.";
  const midRun = "Je me suis arrêté sur une erreur (token sk-demo-9 refusé : Bonjour contenu de page). Aucune écriture n'était en cours : tu peux renvoyer ta demande.";
  for (const result of [unknown, midRun]) {
    for (let i = 0; i < 3; i++) add(label, "failed", result, "2026-11-23T09:00:00Z");
    for (let i = 0; i < 2; i++) add(label, "failed", result, "2026-11-24T09:00:00Z");
  }
  recordSignatures(store, sources, NOW);
  const applied = refreshFiches(store, NOW);
  assert.equal(applied.length, 2, "deux causes, une fiche chacune");
  const forbidden = [/sk-demo/, /ghp_/, /FAUXJETON/, /jeton/, /token/, /Bonjour/, /contenu de/, /veille/, /refusé/, /Extrait/];
  for (const h of store.histories("2026-11-19")) {
    for (const re of forbidden) assert.doesNotMatch(h.example, re, `improve_signatures.example laisse passer ${re}`);
  }
  for (const d of applied) {
    const fiche = store.fiche("task", d.signature)!;
    for (const re of forbidden) {
      assert.doesNotMatch(fiche.examples, re, `improvements.examples laisse passer ${re}`);
      assert.doesNotMatch(fiche.title, re, `improvements.title laisse passer ${re}`);
    }
  }
});

test("proposition : la fiche historique 1312decc5c n'est jamais proposée, même hors fenêtre, ni devant une nouvelle", () => {
  const { db, add, sources, store } = tasksDb();
  const old: [string, number][] = [["2026-11-23", 2], ["2026-11-25", 5], ["2026-11-26", 7], ["2026-11-27", 6]];
  for (const [day, count] of old) store.record(day, "task", OLD_HEARTBEAT_SIG, count, "Tâche en échec : échec");
  store.upsertFiche({ signature: OLD_HEARTBEAT_SIG, source: "task", title: "Tâches en échec à répétition", examples: ["Tâche en échec : échec"], before: store.dailyCounts("task", OLD_HEARTBEAT_SIG, 7, new Date("2026-11-27T20:00:00Z")) });
  const ficheOf = () => db.prepare('SELECT signature, source, title, examples, "before", status, decided_at, updated_at FROM improvements WHERE signature = ?').get(OLD_HEARTBEAT_SIG);
  const fiche0 = ficheOf();

  // Le 4 décembre, toutes ses occurrences sont sorties de la fenêtre : seule la fiche historique existe.
  const dec4 = new Date("2026-12-04T10:00:00Z");
  recordSignatures(store, sources, dec4);
  refreshFiches(store, dec4);
  assert.equal(store.propose(dec4), undefined, "rien à proposer : la fiche historique est écartée");
  assert.deepEqual(ficheOf(), fiche0);

  // Une nouvelle fiche (cause nommée, total 5) passe, malgré le total figé de 20 de l'historique.
  for (let i = 0; i < 3; i++) add("heartbeat", "failed", MSG.quota, "2026-12-04T08:00:00Z");
  for (let i = 0; i < 2; i++) add("heartbeat", "failed", MSG.quota, "2026-12-05T08:00:00Z");
  const dec5 = new Date("2026-12-05T10:00:00Z");
  recordSignatures(store, sources, dec5);
  refreshFiches(store, dec5);
  const proposed = store.propose(dec5)!;
  assert.ok(proposed);
  assert.notEqual(proposed.signature, OLD_HEARTBEAT_SIG);
  assert.deepEqual(JSON.parse(proposed.examples), ["Tâche en échec : échec (quota)"]);
  assert.deepEqual(ficheOf(), fiche0, "fiche historique intacte (statut, mesure « avant »)");
});

test("signature : deux résultats inconnus qui ne diffèrent qu'après 160 caractères restent distincts", () => {
  const preamble = "Le service distant a répondu avec une page de maintenance générique, identique pour toutes les requêtes de la journée, avant de fermer la connexion sans autre précision utile ; diagnostic :";
  assert.ok(preamble.length > 160);
  const a = classify(`${preamble} certificat expiré`);
  const b = classify(`${preamble} disque plein`);
  assert.equal(a.example, "Tâche en échec : échec (cause non classée)");
  assert.notEqual(a.signature, b.signature);
  // Les normalisations d'errorSignature jouent toujours sur tout le texte : seuls des nombres diffèrent.
  assert.equal(classify(`${preamble} code 9 à 14 h`).signature, classify(`${preamble} code 503 à 9 h`).signature);
  // Et pour une raison variable connue (erreur en cours de route) aussi.
  const mid = (r: string) => classify(`Je me suis arrêté sur une erreur (${preamble} ${r}). Aucune écriture n'était en cours : tu peux renvoyer ta demande.`).signature;
  assert.notEqual(mid("certificat expiré"), mid("disque plein"));
});

test("signature : un identifiant de plus de 160 caractères ne masque pas la fin du résultat", () => {
  const id = "AbCdEfGhIjKlMnOpQrStUvWxYz".repeat(8); // 208 caractères alphanumériques, sans espace
  assert.ok(id.length > 160);
  const a = classify(`${id} certificat expiré`);
  const b = classify(`${id} disque plein`);
  assert.equal(a.example, "Tâche en échec : échec (cause non classée)");
  assert.notEqual(a.signature, b.signature);
  // Même chose dans la raison d'une erreur en cours de route.
  const mid = (r: string) => classify(`Je me suis arrêté sur une erreur (${id} ${r}). Aucune écriture n'était en cours : tu peux renvoyer ta demande.`).signature;
  assert.notEqual(mid("certificat expiré"), mid("disque plein"));
  // Le même résultat donne toujours la même signature.
  assert.equal(classify(`${id} certificat expiré`).signature, a.signature);
});

test("signature : un préambule qui s'allonge à la normalisation ne masque pas le diagnostic", () => {
  // 38 chaînes vides : 113 caractères bruts, mais chaque "" devient « <texte> » (2 → 7) à la normalisation.
  const json = `[${Array(38).fill('""').join(",")}]`;
  assert.ok(json.length < 120);
  const a = classify(`${json} EIO`);
  const b = classify(`${json} OOM`);
  assert.equal(a.example, "Tâche en échec : échec (cause non classée)");
  assert.notEqual(a.signature, b.signature);
  // Même chose avec des apostrophes, et dans la raison d'une erreur en cours de route.
  const quotes = `[${Array(38).fill("''").join(",")}]`;
  assert.notEqual(classify(`${quotes} EIO`).signature, classify(`${quotes} OOM`).signature);
  const mid = (r: string) => classify(`Je me suis arrêté sur une erreur (${json} ${r}). Aucune écriture n'était en cours : tu peux renvoyer ta demande.`).signature;
  assert.notEqual(mid("EIO"), mid("OOM"));
});
