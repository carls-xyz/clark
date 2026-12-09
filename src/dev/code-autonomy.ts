/**
 * Autonomie des tâches de code (Réglages › Autonomie › Tâches de code, CLARK_AUTO_CODE) :
 * - toi : l'utilisateur accepte chaque tâche (le pilote automatique reste un choix au lancement) ;
 * - accepte : Clark accepte seul une version relue et verte, réunit les groupes et ouvre la PR ;
 * - tout : en plus, il répare seul ses PR (CI rouge, conflit, changements demandés, 2 essais au plus
 *   par genre et par PR) et les fusionne quand rien ne l'empêche — jamais une PR marquée « ⚠️ Sensible ».
 * Relue : une relecture croisée approuvée par l'autre moteur, ou un binôme fini (vérifié par l'autre).
 * Verte : les tests du projet ont tourné sur cette version et passent (sans commande de test : pas verte).
 */

export type CodeLevel = "toi" | "accepte" | "tout";

export function codeLevel(): CodeLevel {
  const v = process.env.CLARK_AUTO_CODE?.trim();
  return v === "accepte" || v === "tout" ? v : "toi";
}

/** Clark accepte seul ce qui est relu et vert (et ouvre la PR). */
export const autoAccept = () => codeLevel() !== "toi";
/** Clark répare et fusionne seul ses PR. */
export const autoRepair = () => codeLevel() === "tout";

/** Combien d'essais de réparation automatique par genre (CI, conflit, review) et par PR. */
export const AUTO_REPAIRS = 2;
