import type { Config, EngineName } from "../config.ts";
import { dueSlot, localParts, type Automation, type Automations } from "./automations.ts";
import type { Store } from "../memory/store.ts";

const BRIEF_PROMPT = `C'est l'heure du brief du matin. Sans que l'utilisateur ait rien demandé :
- cherche dans ta mémoire (recall) les échéances, rendez-vous, rappels et projets en cours qui concernent aujourd'hui ou les prochains jours ;
- regarde son agenda du jour et du lendemain (calendar_events, days: 2) et ses mails non lus des dernières 24 h (mail_search « is:unread newer_than:1d ») ; signale ceux qui demandent une réponse ;
- fais-en un brief de 5 lignes maximum, le plus urgent en premier ;
- termine par une seule suggestion concrète pour sa journée, si tu en as une utile.
Si Google n'est pas connecté, dis-le en une ligne et n'invente rien. S'il n'y a rien de notable, dis-le en une ligne.`;

/**
 * Conversation à part du brief : il ne s'écrit plus dans la tienne, il se lit dans le
 * Calendrier (au-delà des plages des objectifs, du dev et des automatisations).
 */
export const BRIEF_CHAT = 7_000_000;
export const BRIEF_LABEL = "brief";
/** Mac endormi ou moteur déconnecté à l'heure du brief : il part encore pendant tant d'heures. */
export const BRIEF_CATCH_UP_HOURS = 4;

/**
 * Proactivité, version MVP : un tour d'horloge par minute, et le brief du matin
 * à l'heure choisie, une fois par jour (même après un redémarrage).
 * Le heartbeat « qu'est-ce qui mérite mon attention ? » arrive en V1.
 */
type Enqueue = (chatId: number, prompt: string, label: string, source?: string, opts?: { onCreated?: (taskId: number) => void }) => Promise<unknown>;

/**
 * Lance les automatisations dues. Chaque occurrence est réservée (claimSlot) avant
 * d'être lancée : jamais deux fois, même si Clark s'arrête juste après.
 */
export type Launch = (a: Automation, slot: string) => unknown;
/** Un moteur (celui demandé, sinon le principal) ou son remplaçant peut-il travailler maintenant ? */
export type EngineReady = (engine?: EngineName) => boolean;

export function runDueAutomations(automations: Automations, launch: Launch, now = new Date(), ready: EngineReady = () => true): number {
  let launched = 0;
  for (const a of automations.list()) {
    const slot = dueSlot(a, now);
    // Aucun moteur : l'occurrence n'est pas réservée, elle part dès qu'il revient (dans son délai de rattrapage).
    if (!slot || !ready(a.engine === "claude" || a.engine === "codex" ? a.engine : undefined) || !automations.claimSlot(a.id, slot)) continue;
    launched++;
    void launch(a, slot);
  }
  return launched;
}

/**
 * Proactivité : un tour d'horloge par minute. Le brief du matin à l'heure choisie
 * (une fois par jour, même après un redémarrage) et les automatisations planifiées.
 */
export function startScheduler(deps: { config: Config; store: Store; enqueue: Enqueue; automations?: Automations; launch?: Launch; ready?: EngineReady; now?: () => Date }) {
  const { config, store, enqueue, automations, launch } = deps;
  const ready = deps.ready ?? (() => true);
  const now = deps.now ?? (() => new Date());

  const tick = () => {
    if (automations && launch) runDueAutomations(automations, launch, now(), ready);
    if (config.briefHour === null) return;
    // L'heure locale par localParts : « toLocaleString(fr-FR, hour) » rend « 11 » ou « 11 h » selon les données
    // de langue du système (« 11 h » sous Linux), et Number(« 11 h ») ne vaut rien : le brief ne partait jamais.
    const late = localParts(now()).hour - config.briefHour;
    if (late < 0 || late >= BRIEF_CATCH_UP_HOURS || store.ranToday(BRIEF_LABEL)) return;
    // Aucun moteur : le brief n'est pas compté comme fait, il part dès qu'il y en a un.
    if (!ready()) return;
    // Marque le brief tout de suite pour ne pas le relancer à la minute suivante.
    store.addSpend(0, BRIEF_LABEL);
    void enqueue(BRIEF_CHAT, BRIEF_PROMPT, BRIEF_LABEL);
  };

  tick();
  const timer = setInterval(tick, 60_000);
  return () => clearInterval(timer);
}
