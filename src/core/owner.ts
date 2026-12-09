/**
 * La personne à qui appartient ce Clark. Son prénom vient du réglage « Ton prénom » (Réglages › Toi,
 * variable CLARK_OWNER_NAME) ; sans prénom, les consignes parlent de « l'utilisateur ».
 */
export function ownerName(): string {
  return process.env.CLARK_OWNER_NAME?.trim() ?? "";
}

/**
 * Le prénom écrit en dur dans les tâches, résultats et journaux d'avant le réglage « Ton prénom » : celui de
 * ce même utilisateur, donc celui de son réglage, sans prénom dans le code. Sert seulement à relire ces
 * données, jamais dans une nouvelle consigne. Vide sans prénom réglé : une nouvelle installation n'en a pas.
 */
export function legacyOwner(): string {
  return ownerName();
}

/**
 * L'ancien nom de l'outil « poser une question à l'utilisateur » : ask_ suivi du prénom en minuscules. Il
 * reste dans le journal des tâches d'avant ; null sans prénom réglé.
 */
export function legacyAskTool(): string | null {
  const name = legacyOwner().toLowerCase();
  return name ? `ask_${name}` : null;
}

/** « |Prénom », échappé, à ajouter à une alternative d'expression régulière ; vide sans prénom réglé. */
export function legacyAlt(): string {
  const name = legacyOwner();
  return name ? `|${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}` : "";
}

/** Le nom à mettre dans les consignes des agents. */
export function owner(): string {
  return ownerName() || "l'utilisateur";
}
