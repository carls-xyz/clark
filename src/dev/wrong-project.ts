/**
 * Une tâche lancée sur le mauvais projet (la puce « projet » sur clark, la consigne parle du portfolio) :
 * l'agent reçoit la liste des projets de Clark, s'arrête tout de suite s'il n'est pas dans le bon dépôt et
 * dit lequel ; Clark le repère et propose de relancer la tâche sur ce projet, en un clic.
 */
export type ProjectRef = { id: number; name: string; path: string };

let source: () => ProjectRef[] = () => [];
/** Branché au démarrage sur la liste des projets (Dev › Projets). */
export function setProjectSource(f: () => ProjectRef[]) {
  source = f;
}

/** La règle donnée aux agents : les autres projets, et quoi faire si la consigne en vise un. */
export function projectRule(current: string): string {
  const others = source().filter((p) => p.name !== current);
  if (!others.length) return "";
  return `- Projets de l'utilisateur dans Clark, autres que celui-ci : ${others.map((p) => `« ${p.name} » (${p.path})`).join(", ")}. Si la consigne vise l'un d'eux et pas « ${current} », n'écris rien : dis-le en une phrase et termine par la ligne exacte « BILAN : bloqué — mauvais projet : ${others[0].name} » (avec le bon nom). Clark proposera à l'utilisateur de relancer la tâche sur ce projet.`;
}

const norm = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");

/**
 * Le projet que vise vraiment la tâche, d'après ce que l'agent a écrit : « mauvais projet : X », ou une copie
 * qui « n'est pas » le projet X. null : rien de tel, ou un nom qu'on ne connaît pas.
 */
export function wrongProjectIn(texts: (string | null | undefined)[], currentId: number, projects: ProjectRef[] = source()): ProjectRef | null {
  const others = projects.filter((p) => p.id !== currentId);
  for (const raw of texts) {
    if (!raw) continue;
    const text = norm(raw);
    const marked = text.match(/mauvais projet\s*:\s*[«"]?\s*([\w.-]+)/);
    if (marked) {
      const hit = others.find((p) => norm(p.name) === marked[1].replace(/[.-]+$/, ""));
      if (hit) return hit;
    }
    // « la copie ouverte est celle de clark, pas du portfolio » : le projet visé est celui qui suit « pas »
    // (« pas du portfolio », « n'est pas le portfolio »), jamais celui qu'on vient de nommer comme étant la copie.
    if (/\b(copie|depot)\b/.test(text)) {
      for (const m of text.matchAll(/\bpas (?:le |la |les |du |de la |de l'|d'|de )?(?:projet |depot )?[«"]?\s*([\w.-]+)/g)) {
        const hit = others.find((p) => norm(p.name) === m[1].replace(/[.-]+$/, ""));
        if (hit) return hit;
      }
    }
  }
  return null;
}
