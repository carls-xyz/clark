import { wrongProjectIn, type ProjectRef } from "./wrong-project.ts";

/**
 * Un blocage qu'aucun accord ne lève : la demande vise un autre projet, un push (la copie de l'agent n'a ni
 * réseau ni droit de pousser), ou une capacité que l'agent n'a pas (joindre un autre agent, un outil absent).
 * « Autoriser et reprendre » relançait l'agent pour rien, et le réglage Accords le relançait seul en boucle.
 */
export type OutOfReach = { kind: "project"; project: ProjectRef | null } | { kind: "push" } | { kind: "capability" };

const fold = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[’]/g, "'");

export function outOfReach(reason: string | null | undefined, currentId: number, projects?: ProjectRef[]): OutOfReach | null {
  const t = fold(reason ?? "");
  if (!t.trim()) return null;
  if (/mauvais projet/.test(t)) return { kind: "project", project: wrongProjectIn([reason], currentId, projects) };
  if (/\bgit push\b|\bpush\b|pousser (la|cette|ta) branche|publier la branche/.test(t)) return { kind: "push" };
  if (
    /\b(joindre|contacter)\b|envoyer (un message|une question) a|clark doit (permettre|pouvoir)|il faut que clark|(moyen|acces) (de joindre|a boulon|a un autre agent)|outil (manquant|indisponible|absent)|aucun outil|pas d'outil/.test(t)
  )
    return { kind: "capability" };
  return null;
}

/** Ce que le fil dit à l'utilisateur, à la place de « Autoriser et reprendre ». */
export function outOfReachMessage(o: OutOfReach, reason: string, project: string): string {
  if (o.kind === "project") {
    const other = o.project ? `le projet « ${o.project.name} »` : "un autre projet";
    return `L'agent dit que cette demande vise ${other}, pas « ${project} » : il n'a rien changé pour elle, et un accord n'y change rien. Pour la faire, lance une tâche sur ${o.project ? `« ${o.project.name} »` : "le bon projet"}. Pour continuer ici, réponds-lui avec une consigne sur « ${project} ».`;
  }
  if (o.kind === "push") {
    return "Le push ne se fait pas depuis la copie de l'agent (ni réseau ni droit de pousser), et un accord n'y change rien. Accepte cette version, puis « Ouvrir une pull request » sur la fiche de la tâche, dans Dev.";
  }
  return `L'agent ne peut pas faire ça depuis sa copie : ${reason.replace(/[.\s]+$/, "")}. Un accord n'y change rien. Demande-le à Clark dans la conversation, ou donne-lui une autre consigne ici.`;
}
