import type { DatabaseSync } from "node:sqlite";
import { ENGINE_ROLES, parseRoleEngines, type Config } from "../config.ts";
import { DEFAULT_NET_DOMAINS, invalidDomains } from "../policy/network.ts";
import { validTimeZone } from "./timezone.ts";
import { validProjectsDir } from "./projects-dir.ts";

/**
 * Les réglages de Clark modifiables dans l'interface (Réglages › Général). Chacun correspond à
 * une variable de .env : la valeur choisie dans l'interface passe devant celle de .env. Aucun
 * secret ici : clés et jetons restent dans .env, que seul l'utilisateur écrit.
 */

export type SettingDef = {
  key: string;
  env: string;
  label: string;
  hint: string;
  section: "Toi" | "Conversations" | "Veille et brief" | "Dev" | "Moteurs" | "Dépense" | "Sécurité" | "Autonomie";
  type: "int" | "number" | "bool" | "hour" | "select" | "roles" | "domains" | "models" | "name" | "tz" | "path" | "text";
  min?: number;
  /** Le plus grand nombre permis ; pour un texte, sa longueur. */
  max?: number;
  options?: [string, string][];
  /** Valeur par défaut (texte, comme dans .env). */
  fallback: string;
  /** « restart » : pris en compte au prochain démarrage de Clark. */
  apply: "now" | "restart";
};

export const SETTINGS: SettingDef[] = [
  { key: "timeZone", env: "CLARK_TZ", label: "Fuseau horaire", hint: "Pour les heures des routines, des rappels et de l'agenda, et les dates qu'il écrit. Vide : celui du Mac.", section: "Toi", type: "tz", fallback: "", apply: "now" },
  { key: "ownerName", env: "CLARK_OWNER_NAME", label: "Ton prénom", hint: "Clark s'en sert pour te nommer dans ses consignes et celles de ses agents. Vide : il parle de « l'utilisateur ».", section: "Toi", type: "name", fallback: "", apply: "now" },
  { key: "topics", env: "CLARK_TOPICS", label: "Tes sujets", hint: "Ce que tu suis, en quelques mots. Clark s'en sert pour trier ton fil X pendant le tour d'idées. Vide : il se fie à ce qu'il sait de toi.", section: "Toi", type: "text", max: 300, fallback: "", apply: "now" },
  { key: "designTaste", env: "CLARK_DESIGN_TASTE", label: "Tes goûts en design", hint: "Ce que tu aimes et ce que tu évites, en quelques phrases. Clark s'en sert pour choisir les références design du tour d'idées et pour les juger quand tu en creuses une. Vide : il se fie à ce qu'il sait de toi.", section: "Toi", type: "text", max: 1000, fallback: "", apply: "now" },
  { key: "newConversation", env: "CLARK_NEW_CONVERSATION_HOURS", label: "Contexte neuf après", hint: "Heures sans échange : à ton message suivant, Clark repart d'un contexte neuf, dans la même conversation (sa mémoire longue reste). 0 : jamais.", section: "Conversations", type: "int", min: 0, max: 168, fallback: "4", apply: "now" },
  { key: "heartbeat", env: "CLARK_HEARTBEAT_MINUTES", label: "Tour de veille", hint: "Toutes les N minutes, de 8 h à 21 h. 0 : coupé.", section: "Veille et brief", type: "int", min: 0, max: 1440, fallback: "120", apply: "now" },
  { key: "ideas", env: "CLARK_IDEAS_HOUR", label: "Tour d'idées", hint: "Heure du tour d'idées (0 à 23) : Clark parcourt quelques sites et note des idées de projets. Vide : coupé.", section: "Veille et brief", type: "hour", fallback: "15", apply: "now" },
  { key: "brief", env: "CLARK_BRIEF_HOUR", label: "Brief du matin", hint: "Heure du brief (0 à 23). Vide : pas de brief.", section: "Veille et brief", type: "hour", fallback: "", apply: "now" },
  { key: "maxAgents", env: "CLARK_MAX_AGENTS", label: "Agents en même temps, au plus", hint: "Toutes sortes confondues (demandes, équipes, délégations, code, tours de fond). Tes demandes passent avant les tours de fond, qui attendent une place.", section: "Moteurs", type: "int", min: 1, max: 10, fallback: "3", apply: "now" },
  { key: "projectsDir", env: "CLARK_PROJECTS_DIR", label: "Dossier des projets", hint: "Là où tu ranges tes projets : point de départ du terminal et des commandes. Vide : ~/Developer s'il existe, sinon ton dossier personnel.", section: "Dev", type: "path", fallback: "", apply: "restart" },
  { key: "devParallel", env: "CLARK_DEV_PARALLEL", label: "Agents de code en même temps", hint: "Au-delà, les autres attendent un agent libre. Le quota s'épuise vite.", section: "Dev", type: "int", min: 1, max: 6, fallback: "2", apply: "now" },
  { key: "stall", env: "CLARK_STALL_MINUTES", label: "Agent silencieux après", hint: "Minutes sans activité avant de te prévenir.", section: "Dev", type: "int", min: 1, max: 240, fallback: "10", apply: "now" },
  { key: "previewIdle", env: "CLARK_PREVIEW_IDLE_MINUTES", label: "Aperçu mis en pause après", hint: "Minutes sans personne devant l'aperçu avant d'arrêter son serveur de dev. Il repart quand tu l'ouvres. 0 : jamais.", section: "Dev", type: "int", min: 0, max: 1440, fallback: "20", apply: "now" },
  { key: "prPoll", env: "CLARK_PR_POLL_MINUTES", label: "Relecture des PR", hint: "Toutes les N minutes : CI, reviews, merge.", section: "Dev", type: "int", min: 1, max: 120, fallback: "3", apply: "restart" },
  {
    key: "engine",
    env: "CLARK_ENGINE",
    label: "Moteur principal",
    hint: "Celui qui répond quand rien d'autre n'est choisi. Se change aussi en choisissant un modèle dans le sélecteur, sans redémarrer.",
    section: "Moteurs",
    type: "select",
    options: [
      ["", "Celui qui est connecté"],
      ["claude", "Claude"],
      ["codex", "Codex"],
    ],
    fallback: "",
    apply: "now",
  },
  { key: "teamParallel", env: "CLARK_TEAM_PARALLEL", label: "Missions d'équipe en même temps", hint: "Chercheur, rédacteur, relecteur… Au-delà, les autres attendent. 2 convient à un Mac de 8 Go ; plus, si ton Mac a de la mémoire.", section: "Moteurs", type: "int", min: 1, max: 6, fallback: "2", apply: "now" },
  { key: "turnsMission", env: "CLARK_MAX_TURNS_PER_MISSION", label: "Tours par mission", hint: "Actions d'un agent (commande, lecture, outil) pour une délégation ou une tâche de code, relances comprises. Au-delà, l'agent se met en pause et te demande dans À traiter s'il continue. 0 : pas de limite.", section: "Moteurs", type: "int", min: 0, max: 5000, fallback: "500", apply: "now" },
  { key: "agentModels", env: "CLARK_AGENT_MODELS", label: "Modèle des agents choisi par Clark", hint: "En déléguant, Clark donne un niveau à la mission (rapide, standard, approfondi) : l'agent prend le modèle qui va avec, et un niveau plus bas quand le quota dépasse 80 %. Coupé : chaque agent prend le modèle choisi pour son moteur.", section: "Moteurs", type: "bool", fallback: "on", apply: "now" },
  { key: "backup", env: "CLARK_BACKUP_ENGINE", label: "Moteur de secours", hint: "Quota d'un moteur atteint, ou moteur déconnecté : l'autre prend le relais. Coupé : Claude et Codex ne servent qu'à ce que tu leur confies (relecture croisée, rôles).", section: "Moteurs", type: "bool", fallback: "off", apply: "now" },
  { key: "openrouterModels", env: "CLARK_OPENROUTER_MODELS", label: "Modèles OpenRouter", hint: "Avec une clé OpenRouter (OPENROUTER_API_KEY dans .env) : les modèles à proposer dans le sélecteur de Codex, par leur identifiant OpenRouter, séparés par des virgules (ex. google/gemini-3-pro, mistralai/mistral-large). Seuls ceux qui savent appeler des outils apparaissent. Facturés à l'usage par OpenRouter.", section: "Moteurs", type: "models", fallback: "", apply: "now" },
  { key: "roles", env: "CLARK_ROLE_ENGINES", label: "Moteur par rôle", hint: "Pour un regard croisé : par exemple Codex rédige, Claude relit.", section: "Moteurs", type: "roles", fallback: "", apply: "now" },
  { key: "usdDay", env: "CLARK_MAX_USD_PER_DAY", label: "Dépense par jour ($)", hint: "Avec une clé API seulement (l'abonnement ne facture pas à l'appel).", section: "Dépense", type: "number", min: 0, max: 1000, fallback: "5", apply: "now" },
  { key: "usdMonth", env: "CLARK_MAX_USD_PER_MONTH", label: "Dépense par mois ($)", hint: "Avec une clé API seulement. Atteint : chaque nouvelle tâche attend ton accord dans À traiter avant de partir. 0 : pas de plafond.", section: "Dépense", type: "number", min: 0, max: 10000, fallback: "100", apply: "now" },
  { key: "usdTask", env: "CLARK_MAX_USD_PER_TASK", label: "Dépense par tâche ($)", hint: "Avec une clé API seulement.", section: "Dépense", type: "number", min: 0, max: 200, fallback: "1", apply: "now" },
  // Autonomie : ce que Clark peut décider seul (Réglages › Général › Autonomie). Par défaut, il demande.
  { key: "autoVeille", env: "CLARK_AUTO_VEILLE", label: "Tour de veille", hint: "Ce qu'il remarque pendant sa veille.", section: "Autonomie", type: "select", options: [["propose", "Propose, tu décides"], ["agit", "Agit seul, puis te raconte"]], fallback: "propose", apply: "now" },
  { key: "autoLancer", env: "CLARK_AUTO_LANCER", label: "Équipes et objectifs", hint: "Lancer une équipe ou un objectif de plusieurs tours.", section: "Autonomie", type: "select", options: [["demande", "Te demande"], ["seul", "Lance seul quand c'est utile"]], fallback: "demande", apply: "now" },
  { key: "autoSouvenirs", env: "CLARK_AUTO_SOUVENIRS", label: "Souvenirs", hint: "Retenir un fait nouveau, source notée, annulable. Une correction t'est demandée, sauf si sa source te cite mot pour mot. La nuit et au-delà de 30 par jour, il attend, puis reprend.", section: "Autonomie", type: "select", options: [["toi", "Tu confirmes"], ["lui", "Clark confirme, source notée"]], fallback: "toi", apply: "now" },
  {
    key: "autoAccords",
    env: "CLARK_AUTO_ACCORDS",
    label: "Accords",
    hint: "Ce qui sort de ses dossiers et du bac à sable des agents : commandes, fichiers ailleurs, git, iMessage. Une suppression définitive et le navigateur (payer, publier, valider un formulaire) te restent toujours demandés ; les mails gardent leur validation sur le texte exact.",
    section: "Autonomie",
    type: "select",
    options: [
      ["demande", "Te demande à chaque fois"],
      ["sauf", "Autorise seul, sauf envois et suppressions"],
      ["tout", "Tout seul, sauf suppressions définitives"],
    ],
    fallback: "demande",
    apply: "now",
  },
  {
    key: "autoCode",
    env: "CLARK_AUTO_CODE",
    label: "Tâches de code",
    hint: "Accepter une version relue (par l'autre moteur) et verte (tests du projet passés), ouvrir la PR ; « tout seul » répare aussi ses PR (CI, conflit, changements demandés) et les fusionne, sauf une PR marquée « Sensible ».",
    section: "Autonomie",
    type: "select",
    options: [
      ["toi", "Tu acceptes chaque tâche"],
      ["accepte", "Accepte seul si relue et verte, ouvre la PR"],
      ["tout", "Tout seul : accepte, répare et fusionne ses PR"],
    ],
    fallback: "toi",
    apply: "now",
  },
  {
    key: "autoArbitre",
    env: "CLARK_AUTO_ARBITRE",
    label: "Désaccord entre Claude et Codex",
    hint: "Après 3 tours de relecture sans accord sur une tâche de code. « Clark tranche » : il lance lui-même la retouche qu'il juge nécessaire (une par consigne), puis accepte la version s'il ne reste rien d'important ; jeter la tâche reste ta décision, et rien n'est fusionné pour autant.",
    section: "Autonomie",
    type: "select",
    options: [
      ["tranche", "Clark tranche : retouche, puis accepte"],
      ["conseille", "Clark conseille, tu décides"],
    ],
    fallback: "tranche",
    apply: "now",
  },
  { key: "autoMax", env: "CLARK_AUTO_MAX", label: "Décisions seul par jour", hint: "Au-delà, il te redemande jusqu'au lendemain.", section: "Autonomie", type: "int", min: 0, max: 50, fallback: "10", apply: "now" },
  { key: "autoResume", env: "CLARK_AUTO_RESUME", label: "Résumé du soir", hint: "Heure du résumé de ce qu'il a décidé seul. Vide : pas de résumé.", section: "Autonomie", type: "hour", fallback: "21", apply: "now" },
  {
    key: "browserMode",
    env: "CLARK_BROWSER_MODE",
    label: "Navigateur de l'agent",
    hint: "Ton Chrome : Clark agit dans ses propres onglets (groupe « Clark ») de ton Chrome, où tu es déjà connecté, par l'extension Clark. Mêmes règles : accord pour tout ce qui envoie, sites sensibles fermés, jamais de mot de passe, de carte ni de code. Pris en compte au prochain usage du navigateur.",
    section: "Sécurité",
    type: "select",
    options: [["clark", "Chrome de Clark (profil à part)"], ["perso", "Ton Chrome (extension Clark)"]],
    fallback: "clark",
    apply: "now",
  },
  {
    key: "netDomains",
    env: "CLARK_NET_DOMAINS",
    label: "Domaines réseau autorisés",
    hint: "Les seuls que les commandes des agents qui sortent du bac à sable (git, gh, npm, curl, ssh…) peuvent joindre, séparés par des virgules ; « *.exemple.com » couvre les sous-domaines. En plus de ton accord, pas à sa place : vers un autre domaine, la commande est refusée sans te la demander.",
    section: "Sécurité",
    type: "domains",
    fallback: DEFAULT_NET_DOMAINS.join(", "),
    apply: "now",
  },
  { key: "sandbox", env: "CLARK_SANDBOX", label: "Zone protégée des commandes (Claude)", hint: "Ne le coupe que pour un dépannage : les commandes shell auraient alors accès à tout ton Mac (avec ton accord à chaque fois).", section: "Sécurité", type: "bool", fallback: "on", apply: "now" },
];

export class Settings {
  private readonly db: DatabaseSync;
  /** Ce que .env disait au démarrage : la valeur de repli quand on efface un réglage. */
  private readonly envAtStart = new Map<string, string | undefined>();

  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec("CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT (datetime('now')))");
    for (const d of SETTINGS) this.envAtStart.set(d.env, process.env[d.env]);
  }

  stored(key: string): string | undefined {
    return (this.db.prepare("SELECT value FROM app_settings WHERE key = ?").get(key) as { value: string } | undefined)?.value;
  }

  /** Au démarrage, avant de lire la config : les réglages de l'interface passent devant .env. */
  applyToEnv() {
    for (const d of SETTINGS) {
      const v = this.stored(d.key);
      if (v !== undefined) process.env[d.env] = v;
    }
  }

  /** La valeur en vigueur, et d'où elle vient. */
  view() {
    return SETTINGS.map((d) => {
      const stored = this.stored(d.key);
      const env = this.envAtStart.get(d.env);
      return {
        ...d,
        value: stored ?? env?.trim() ?? d.fallback,
        source: stored !== undefined ? "interface" : env?.trim() ? ".env" : "défaut",
      };
    });
  }

  /** Vérifie et enregistre ; applique tout de suite ce qui peut l'être. null : retour à .env ou au défaut. */
  set(key: string, raw: unknown, config?: Config): { error: string } | { ok: true; restart: boolean } {
    const d = SETTINGS.find((x) => x.key === key);
    if (!d) return { error: "Réglage inconnu" };
    if (raw === null) {
      this.db.prepare("DELETE FROM app_settings WHERE key = ?").run(key);
      const back = this.envAtStart.get(d.env);
      if (back === undefined) delete process.env[d.env];
      else process.env[d.env] = back;
      if (config) applyToConfig(config);
      return { ok: true, restart: d.apply === "restart" };
    }
    const value = String(raw ?? "").trim();
    const bad = validate(d, value);
    if (bad) return { error: bad };
    this.db.prepare("INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT DO UPDATE SET value = excluded.value, updated_at = datetime('now')").run(key, value);
    process.env[d.env] = value;
    if (config) applyToConfig(config);
    return { ok: true, restart: d.apply === "restart" };
  }

  all(): Record<string, string> {
    return Object.fromEntries((this.db.prepare("SELECT key, value FROM app_settings").all() as { key: string; value: string }[]).map((r) => [r.key, r.value]));
  }
}

export function validate(d: SettingDef, v: string): string | null {
  switch (d.type) {
    case "int":
    case "number": {
      const n = Number(v);
      if (v === "" || !Number.isFinite(n) || (d.type === "int" && !Number.isInteger(n))) return `${d.label} : un nombre${d.type === "int" ? " entier" : ""}.`;
      if ((d.min !== undefined && n < d.min) || (d.max !== undefined && n > d.max)) return `${d.label} : entre ${d.min} et ${d.max}.`;
      return null;
    }
    case "tz":
      return v === "" || validTimeZone(v) ? null : `${d.label} : un fuseau comme Europe/Paris ou America/New_York, ou vide.`;
    case "path":
      return validProjectsDir(v) ? null : `${d.label} : un chemin complet (/Users/toi/Projets ou ~/Projets), ou vide.`;
    case "name":
      return v === "" || (v.length <= 40 && /^[\p{L}][\p{L}\p{M} '’-]*$/u.test(v)) ? null : `${d.label} : des lettres seulement (40 au plus), ou vide.`;
    case "text":
      return v.length <= (d.max ?? 1000) ? null : `${d.label} : ${d.max ?? 1000} caractères au plus (là : ${v.length}).`;
    case "hour":
      return v === "" || (/^\d{1,2}$/.test(v) && Number(v) <= 23) ? null : `${d.label} : une heure de 0 à 23, ou vide.`;
    case "bool":
      return v === "on" || v === "off" ? null : "on ou off";
    case "select":
      return d.options!.some(([k]) => k === v) ? null : "Choix inconnu";
    case "models":
      return v === "" || v.split(",").every((x) => /^[a-z0-9][\w.~-]*\/[\w.:~-]+$/i.test(x.trim())) ? null : `${d.label} : des identifiants OpenRouter (ex. google/gemini-3-pro), séparés par des virgules.`;
    case "domains":
      return v === "" ? "Au moins un domaine (ou « Revenir à la valeur de départ »)." : invalidDomains(v);
    case "roles":
      try {
        parseRoleEngines(v);
        return null;
      } catch (err) {
        return err instanceof Error ? err.message : String(err);
      }
  }
}

/** Les réglages lus par l'objet config (budgets, veille, brief, rôles) suivent l'environnement. */
export function applyToConfig(config: Config) {
  const num = (name: string, fallback: number) => {
    const n = Number(process.env[name]?.trim());
    return process.env[name]?.trim() && Number.isFinite(n) ? n : fallback;
  };
  config.heartbeatMinutes = num("CLARK_HEARTBEAT_MINUTES", 120);
  config.maxUsdPerDay = num("CLARK_MAX_USD_PER_DAY", 5);
  config.maxUsdPerTask = num("CLARK_MAX_USD_PER_TASK", 1);
  const brief = process.env.CLARK_BRIEF_HOUR?.trim();
  config.briefHour = brief ? Number(brief) : null;
  config.roleEngines = parseRoleEngines(process.env.CLARK_ROLE_ENGINES);
}

export const ROLE_KEYS = ENGINE_ROLES;
