/**
 * La personne à qui appartient ce Clark. Son prénom vient du réglage « Ton prénom » (Réglages › Toi,
 * variable CLARK_OWNER_NAME) ; sans prénom, les consignes parlent de « l'utilisateur ».
 */
export function ownerName(): string {
  return process.env.CLARK_OWNER_NAME?.trim() ?? "";
}

/**
 * L'ancien prénom, écrit en dur avant le réglage : il reste dans les tâches, résultats et journaux d'avant.
 * Sert seulement à relire ces données ; jamais dans une nouvelle consigne.
 */
export const LEGACY_OWNER = "Camille";

/** Le nom à mettre dans les consignes des agents. */
export function owner(): string {
  return ownerName() || "l'utilisateur";
}
