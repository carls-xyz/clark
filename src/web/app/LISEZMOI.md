# Interface de Clark, rangée par zone

Le serveur assemble ces fichiers dans l'ordre de leur nom (`appScript()` dans `src/gateway/web.ts`)
et sert le tout sous `/app.js`. Ils partagent la même portée, comme un seul fichier : une fonction
définie dans `08-dev.js` est utilisable dans `14-navigation.js`. Pas d'étape de compilation.

Pour ajouter une zone : un nouveau fichier `NN-nom.js`, à la place qui convient dans l'ordre.
Le code qui s'exécute au chargement (écouteurs, démarrage) doit venir après ce qu'il utilise.
- `18-terminal.js` : le Terminal (tes commandes, celles que Clark propose), relu par `/api/terminal` pendant qu'une commande tourne.
- `19-gestion-conversations.js` : le menu ⋯ d'une conversation (renommer, épingler, supprimer) et le tri de la liste.
- `20-idees.js` : la page Idées (tour d'idées, idées lancées en vrac, avis de Clark, tri).
- `21-calendrier.js` : le Calendrier des veilles (comptes rendus des automatisations rangées dans le calendrier, par jour).
- `22-activite-notes.js` : Activité › « Ce qui s'est passé » (les notes sorties de ta conversation : dev, PR, mémoire, propositions…).
- `23-sante.js` : la page Santé (file, moteurs et quotas, sauvegarde, version, place, échecs et erreurs du journal).
- `24-vue-distante.js` : la vue distante du navigateur (te connecter à un site sur un serveur sans écran, ou depuis le téléphone).
- `25-ordinateur.js` : le mode vision du navigateur, en lecture seule (la dernière capture vue par l'agent, l'état actif/disponible, le journal des actions).
- `26-tableau.js` : le Tableau de bord (ton activité avec Clark et en dehors, jour par jour, et tes objectifs), lu à la demande par `/api/tableau`.
- `27-fonds.js` : les fonds ASCII (Réglages › Apparence) : montagnes, code, océan, ciel étoilé ou ton image, dessinés en caractères derrière les pages, sans animation.
- `28-code.js` : la page Code (les tâches de code en cours avec leurs dernières actions, à relire, terminées), et le nombre en cours à côté de Code dans « Plus ».
- `29-agents.js` : la page Agents (tes agents perso : créer, modifier, supprimer, discuter ; puis l'équipe de Clark).
- `30-barre.js` : la barre de gauche : Fils et À traiter en haut, le menu « Plus » (Code, Tableau de bord, Agents, Journal, Idées, Calendrier, Terminal, Santé), sa place, la section active, et le total des nombres sur « Plus ».
- `31-bulles.js` : les bulles de la conversation (Réglages › Toi et Clark) : couleur et opacité des tiennes et de celles de Clark, arrondi, espace entre les messages ; gardées sur l'appareil, l'encre du texte calculée pour rester lisible.
- `32-menus.js` : tous les menus déroulants dessinés par Clark : chaque `<select>` reçoit le menu de Clark posé par-dessus, le natif reste invisible et garde sa valeur et ses événements.
- `33-largeur-barre.js` : la largeur de la barre de gauche, réglable en tirant sur son bord droit (souris, doigt, flèches au clavier ; double-clic pour revenir), gardée sur cet appareil.
- `34-fiche-echec.js` : la fiche d'échec d'une exécution d'automatisation (dernière étape réussie, première erreur bloquante, journal assaini, autres échecs de même cause), ouverte depuis « Dernières exécutions ».
- `34-nouvelle-conversation.js` : la fenêtre « Nouvelle conversation » du « + » : titre, interlocuteur, dossier, objectif et modèle, tous facultatifs.
- `40-panneau-tache.js` : le panneau de droite d'une tâche de code (projet, branche, état, agent, modifications, tests, relecture, PR, carnet, journal), avec des liens vers le bon onglet de la fiche ; se cache avec son bouton, gardé sur l'appareil.
