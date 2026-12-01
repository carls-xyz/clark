/**
 * Sous-tâches en cours d'acceptation : déjà « acceptées » en base, mais leur commit n'est pas encore fait.
 * Le groupe ne se réunit pas tant qu'il y en a une : sinon il partirait sans ses changements.
 */
const accepting = new Set<number>();

export const startAccepting = (id: number) => void accepting.add(id);
export const doneAccepting = (id: number) => void accepting.delete(id);
export const isAccepting = (id: number) => accepting.has(id);
