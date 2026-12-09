/**
 * La personne à qui appartient ce Clark. Son prénom vient du réglage « Ton prénom » (Réglages › Toi,
 * variable CLARK_OWNER_NAME) ; sans prénom, les consignes parlent de « l'utilisateur ».
 */
export function ownerName(): string {
  return process.env.CLARK_OWNER_NAME?.trim() ?? "";
}

/** Le nom à mettre dans les consignes des agents. */
export function owner(): string {
  return ownerName() || "l'utilisateur";
}
