# Clark — mode d'emploi

La présentation courte est dans le [README](../README.md). Ici, tout le détail.

Agent personnel. On lui parle dans son interface web locale, ou sur Telegram depuis le téléphone : c'est la même conversation. Il garde une mémoire durable et il prend des initiatives. Pour l'instant, cela se limite à un brief chaque matin.

Deux moteurs au choix, avec le même journal, les mêmes validations et la même mémoire :
- **Claude** : le Claude Agent SDK, sur ton **abonnement Claude**, sans clé API, ou sur une clé API Anthropic si tu en mets une.
- **Codex** : le Codex App Server officiel, sur ton abonnement ChatGPT, sans clé API.

Avec `CLARK_ENGINE` vide, Clark choisit lui-même au démarrage, dans cet ordre :
1. Claude, si ton compte Claude (ou une clé API) est disponible ;
2. sinon Codex, s'il est connecté ;
3. sinon Claude, et l'interface affiche la connexion à faire.

## L'interface

Une interface simple : une barre légère à gauche, la conversation au centre, le reste rangé.
- **Colonne d'icônes** : en haut, les 4 sections de tous les jours : Conversations, À traiter, Code, Tableau de bord. Puis **Plus** (…), qui ouvre un menu sur place : Agents, Journal, Idées, Calendrier des veilles, Terminal, Santé, chacun avec une ligne qui dit ce qu'il contient et son nombre de nouveautés ; « Plus » montre leur total, et se marque actif quand la section ouverte est dans son menu. En bas : ⌘K (tout y est toujours) et Réglages. Le nom d'une section s'affiche au survol. Maquette : Figma « Clark — Premier lancement », page « Barre de gauche ».
- **Barre de gauche** : Nouvelle conversation, « Aller à, lancer » (⌘K), **À traiter** (avec le nombre de choses qui t'attendent), puis seulement les fils **en cours** (objectifs, groupes, tâches dev, avec une pastille d'état). En bas : Réglages et le quota le plus entamé. Un clic sur « Clark » ramène à la conversation.
- **Refuser en disant pourquoi** : « Refuser » une proposition de Clark, « Ignorer » un souvenir et « Écarter » une idée ouvrent des raisons rapides (pas utile, déjà fait, c'est faux, pas pour moi…) et un champ libre facultatif. Clark garde la raison et ne repropose pas la même chose, même reformulée : un souvenir ignoré pendant 90 jours, une proposition refusée pendant 30 jours (3 pour « pas maintenant »), une idée écartée pour toujours. Les raisons sont montrées au tour de veille, au tour d'idées et à la relecture de mémoire, pour qu'ils évitent aussi ce qui y ressemble.
- **Premier lancement** : tant qu'un réglage manque (moteur, Google, coffre Obsidian), la conversation vide montre l'accueil « Clark est presque prêt » : les trois réglages avec leur état et un bouton vers la bonne page des Réglages, puis trois exemples de première demande (un clic les met dans le champ). « Masquer cet accueil » le cache sur cet appareil. Maquette : Figma « Clark — Premier lancement ».
- **Conversation** : sans bandeau. Vide (au démarrage, ou après « Nouvelle conversation »), elle montre la date, le champ au milieu et trois raccourcis (ce qui t'attend, tâche de code, objectif) ; le champ descend au premier message. Le nom de Clark n'apparaît qu'au début d'une série de réponses ; l'heure et « Écouter » au survol (toujours visibles sur téléphone). Les accords, questions, vidéos et mails à valider y arrivent en cartes ; trois notes système ou plus d'affilée se replient en une ligne.
- **Ce que montre la conversation** : toi, Clark, et les notes qui font partie de vos échanges (« Je continue », « Quota atteint… », une erreur). Les autres notes (dev et PR, souvenirs proposés ou confirmés, propositions, accords donnés, agents silencieux…) vont dans **À traiter › Ce qui s'est passé**, rangées par sorte, les nouvelles marquées ; au bas du fil, une ligne dit combien sont arrivées depuis ton dernier message. Rien n'est perdu : elles partent toujours sur Telegram selon tes réglages, et Clark les relit avec ton message suivant. Ce qui attend ta réponse (accords, questions, mails, vidéos) reste en cartes au bas du fil. Les conversations avec un agent sont rangées avec les autres (plus de section « Équipe » dans la barre).
- **Champ de message** : « + » ouvre les autres façons de demander : tâche de code, objectif, équipe, et joindre un fichier ou un dossier. Le choix s'affiche en pastille, × pour revenir au message simple. En tâche de code, un petit menu à côté choisit comment la mener (un agent, en parallèle, comparer deux agents, binôme Claude + Codex), puis le projet. Le menu du modèle ne montre que les 4 modèles les plus récents de chaque moteur ; « Autres modèles… » ouvre Réglages › Moteurs pour la liste complète.
- **À traiter** (`#a-traiter`) : seulement ce qui t'attend : accords, questions, décisions, relectures, agents silencieux, souvenirs à confirmer, propositions. En bas, un lien vers le **Journal** (`#journal`) : ce qui est en cours, **Ce qui s'est passé** (les notes sorties de la conversation), le bilan des propositions, les décisions et l'historique. Un filtre en haut des deux. Les anciennes adresses `#activite`, `#a-toi` mènent à À traiter ; `#historique` et `#activite/notes` au Journal.
- **Tableau de bord** (`#tableau`, l'icône en barres sous Conversations) : ton activité sur 7, 30 ou 90 jours, comparée à la période d'avant. **Avec Clark** : tes demandes (tes messages, toutes conversations), les travaux confiés terminés (équipes, groupes, objectifs ; pas les réponses en conversation, déjà comptées comme demandes), les tâches de code et les PR fusionnées. **En dehors** : tes commits GitHub (tous tes dépôts visibles par `gh`, lus par la recherche GitHub, 1 000 au plus), les notes de ton coffre Obsidian écrites ou retouchées (date de modification, sans le dossier `Clark/`), et tes heures d'agenda (événements avec une heure, coupés à minuit ; pas les journées entières). Une source absente (Google pas connecté, coffre non relié, `gh` pas connecté) le dit à la place du chiffre. Un clic sur un chiffre montre ses jours dans le graphique (aujourd'hui en couleur, la valeur au survol, « Voir les chiffres » pour le tableau). **Mes objectifs** : chiffrés (« au moins 3 PR fusionnées par semaine », mesurés tout seuls avec ces chiffres, avec la série de périodes atteintes d'affilée, sur 120 jours au plus) ou libres (un titre et des étapes à cocher, « Marquer atteint »). La période et la mesure choisies restent d'une visite à l'autre.
- **Clark au travail, dans la conversation** : sous « Clark travaille », ses 5 dernières actions en clair, chacune avec son icône : la note Obsidian qu'il lit ou écrit (« lit la note « Projet Clark » »), ce qu'il cherche dans sa mémoire ou vos conversations, l'agent à qui il confie une mission (« confie à Mousse (recherche) … »), le sous-agent qu'il lance, les fichiers lus ou modifiés, les commandes. Quand il délègue, chaque action est signée de l'agent qui la fait. « écrit… » ne s'affiche que sur la conversation où la demande a été faite.
- **Agents** (`#agents`) : tes agents à toi, puis l'équipe de Clark. **Nouvel agent** : un nom, une spécialité, sa mission en une phrase et ses consignes (ses tâches précises, comment les faire, ce qu'il doit rendre). Il a son bonhomme, ses conversations (« Discuter »), et Clark peut lui confier des missions (outil `delegate`). Un agent perso **lit seulement** par défaut, fixé par le code : mémoire, coffre, mails, web. Avec la case **« Peut écrire, avec ton accord à chaque fois »**, il écrit (fichiers de son dossier, notes du coffre, commandes), mais chaque écriture t'affiche un bouton d'accord, même dans son propre dossier ; il tourne alors sur le moteur Claude, le seul qui sait demander cet accord écriture par écriture (si Claude n'est pas disponible, il repasse en lecture seule). Il n'envoie jamais rien à l'extérieur. Dans une équipe planifiée, il reste en lecture seule (seul le Rédacteur y écrit). Modifier un agent garde ses conversations ; le supprimer les laisse relisibles. 20 agents perso au plus. En mode **Équipe**, Clark peut aussi le prendre dans son plan quand sa spécialité colle (de préférence à un spécialiste temporaire) : il y travaille avec ses consignes, toujours en lecture seule.
- **Code** (`#code`, l'icône `</>`) : les tâches de code **en cours** (projet, moteur, tour, point d'étape et dernières actions de l'agent en direct), **à relire**, puis **terminées** (fichiers changés, +/−, PR, résumé). Le nombre en cours s'affiche sur l'icône ; « Nouvelle tâche de code » ouvre le champ de message en mode code.
- **Page d'une tâche dev** : le titre en haut, le résumé, les fichiers et le diff, puis **Accepter**, **Aperçu**, le champ de retouche et « … » pour le reste (tests, tours de l'agent, comparer, réessayer, détails, jeter).
- **Réglages**, en six rubriques : Général (apparence, notifications, personnalité, voix), Moteurs, Connexions (Google, Telegram, iMessage, navigateur, serveurs MCP, plugins), Projets dev, Automatisations, Avancé (fonctionnement, commandes, skills, mémoire, dépense, sauvegarde).
- **Clark, la mascotte** (en haut à droite, dans le bandeau du titre) : le bonhomme bleu montre l'état réel. Il marche quand un agent travaille, lève un « ! » quand quelque chose t'attend, somnole pendant tes heures calmes, porte un « ? » si son moteur n'est pas connecté, et grisonne si la connexion est coupée. Un clic : son état, « Voir ce qui t'attend », la tâche en cours, « Me cacher » (Réglages › Général › Apparence le fait revenir).
- **⌘K (Ctrl K hors Mac), ou « Aller à, lancer » en haut à gauche** : une recherche pour aller à n'importe quel fil (À toi, Conversation, Historique, objectifs, groupes, tâches dev), à une rubrique des Réglages, ou lancer une action (nouvelle conversation, tâche dev, comparaison, objectif, équipe, dictée, tour de veille, raccourcis). Les commandes perso y sont aussi : choisir `/relances` la met dans le champ. Flèches, Entrée, Échap (une fois pour vider la recherche, une fois pour fermer) ; le focus revient où il était.
- Liens directs : `#tableau`, `#a-traiter` (l'ancienne adresse `#activite` y mène aussi), `#objectif/3`, `#dev/12`, `#groupe/2`, `#reglages/connexions`…

Les comportements délicats de l'interface viennent de **ui-sdk** (Vercel Labs, en bêta), dans sa version Web Components, servie par Clark sous `/ui/` (la CSP reste `'self'` ; une balise `csp-nonce` sans nonce lui fait utiliser des feuilles de style construites) :
- la liste des commandes `/` dans le champ de message : un vrai combobox, flèches pour choisir, Entrée pour compléter (sans envoyer), Échap pour fermer, annoncé aux lecteurs d'écran ;
- les confirmations (jeter, supprimer, nouvelle conversation…) : une fenêtre d'alerte modale, focus sur Annuler, Échap pour annuler.
Le skill `ui-sdk` est installé dans `~/.claude/skills` : les agents de Dev le lisent quand une tâche touche une interface.

Sur téléphone, la barre de gauche s'ouvre par-dessus (bouton ☰), et les rubriques des réglages défilent en haut.

## Dev : agents de code dans des copies isolées

Le mode **Tâche dev** du composeur (projets dans Réglages › Projets dev) fait travailler des agents de code sur tes dépôts, façon Orca, mais dans Clark.
- **Projets** : un dépôt git (sa racine), sa branche de base (détectée par défaut) et, si tu veux, sa commande de test.
- **Nouvelle tâche** : une consigne et un moteur (Claude, Codex ou le principal). Clark crée une **copie isolée** du dépôt (un worktree git, sur une branche `clark/…`, rangé dans `workspace/dev/`), puis un agent y travaille. Il ne modifie que cette copie, dans le bac à sable (pas de réseau, pas d'installation), et ne touche pas à git : c'est Clark qui s'en occupe. Ta branche et ton dossier de travail ne bougent pas.
- **Relecture** : quand l'agent a fini, un message arrive dans la conversation et la tâche apparaît dans « À toi ». Son détail montre son résumé, les fichiers changés (A/M/D, +/−) et le **diff** en couleurs.
  - **Vérifications** : la commande de test du projet, puis, si tu les règles (Réglages › Projets dev), la vérification de types et le build. Clark les lance dans la copie, hors du bac à sable (elles ont souvent besoin du réseau ; les `node_modules` du dépôt sont reliés à la copie s'ils manquent), après chaque tour de l'agent et avant d'accepter. Il s'arrête à la première qui échoue. La carte montre chaque commande, son résultat, sa durée et la fin de sa sortie ; **Lancer les tests** les relance.
  - **Retoucher** : une consigne de plus ; le même agent reprend dans la même copie, avec sa session.
  - **Accepter** : tout devient un commit sur la branche `clark/…`, la copie est retirée, la branche reste. Tu la fusionnes (ou ouvres une PR) quand tu veux. Les crochets git (hooks) du dépôt ne tournent pas, pour qu'un crochet modifié par l'agent ne s'exécute jamais.
  - **Jeter** : la copie et sa branche sont supprimées.
- **Le fil de la tâche** : écris-lui comme à quelqu'un.
  - Pendant que l'agent travaille, une précision (« ah, et garde le titre en bleu ») lui arrive dans son tour en cours, entre deux actions (Claude et Codex), sans attendre la fin. Dans un binôme, seulement pendant les relais qui écrivent ; sinon, au tour suivant.
  - Une question courte (« c'est push ? », « good ? ») reçoit une réponse tirée de ce qui est enregistré (vérifications, PR, commit), à toute étape : rien n'est relancé ni rouvert.
  - « push », « publie », « ouvre la PR » : c'est Clark qui le fait, jamais l'agent (pas de réseau dans son bac à sable). Une version à relire est d'abord acceptée, avec les vérifications et l'aperçu exigés comme d'habitude, puis la PR s'ouvre et son lien arrive dans le fil. Déjà publiée : Clark dit où elle en est, sans deuxième PR.
  - Une demande de changement sur une tâche acceptée la rouvre (sur la branche de sa PR si elle est encore ouverte). Un binôme déjà fini reprend en un seul tour du dernier auteur, sans refaire les plans.
- Les demandes d'accord d'une tâche dev sont marquées « Tâche dev #n ». Après un redémarrage, un tour fini pendant la coupure est relu.

**Plusieurs agents en parallèle.** Mode **Dev en parallèle** dans le composeur :
- un agent de plan lit le projet (en lecture seule, dans sa propre copie) et découpe la consigne en 1 à 5 sous-tâches. Celles qui sont indépendantes touchent des fichiers différents et tournent en même temps ; s'il en prévoit sur les mêmes fichiers, la carte te prévient ;
- **dépendances** : une sous-tâche qui a besoin du résultat d'une autre (la page après l'API) reste **en attente** jusqu'à ce que tu aies accepté celles dont elle dépend. Sa copie part alors de leur travail (leurs branches fusionnées dans la sienne) et son diff ne montre que ce qu'elle ajoute. Si l'une d'elles est jetée, elle s'arrête ; « Réessayer » la relance sans ;
- **décisions** : si un choix change vraiment le travail, le plan te le pose (2 à 4 options, ou ta réponse à toi) dans « À toi » et sur la carte du groupe. Les sous-tâches concernées attendent ta réponse, qui est ajoutée à leur consigne ; les autres avancent ;
- les sous-tâches tournent en même temps, chacune dans sa copie et sur sa branche, **2 agents à la fois au plus** (`CLARK_DEV_PARALLEL` pour changer) ; les autres attendent un agent libre ;
- tu relis, retouches, acceptes ou jettes chaque sous-tâche comme une tâche seule ;
- **Réessayer de zéro** (tâche à relire ou arrêtée) : copie et branche neuves, conversation neuve, avec le moteur, le modèle et l'effort que tu choisis pour cette tâche seulement. L'ancienne copie et sa branche sont supprimées ;
- **Réunir** : Clark fusionne les sous-tâches acceptées sur une nouvelle branche `clark/…` (sans crochets). Au moindre conflit, tout est annulé et la carte nomme les fichiers en cause : rien n'est laissé à moitié.

**Relire le diff.** Lignes numérotées des deux côtés, liste des fichiers cliquable, retour à la ligne au choix, et au clavier : `j`/`k` fichier suivant/précédent, `n`/`p` changement suivant/précédent, `c` commenter la ligne.
- **Commenter des lignes** : le `+` au bord d'une ligne (ou `c`), Maj+clic sur une autre ligne pour étendre la plage, Entrée pour enregistrer. Les commentaires restent posés sur leurs lignes (retrouvées par leur texte si le diff a bougé ; sinon listés sous le diff).
- **Envoyer N commentaires à l'agent** : un seul tour, une consigne qui donne pour chacun le fichier, les lignes, l'extrait et ton commentaire. Après sa retouche, tu vérifies, puis **Résoudre**. Un commentaire encore ouvert repart au lot suivant (« déjà demandé ») ; un commentaire pas encore envoyé se retire.

**Partir d'une issue GitHub.** Réglages › Projets dev › **Issues GitHub** : les issues ouvertes du dépôt (via `gh`), et pour chacune **Tâche dev** ou **En parallèle**. Ou, en mode Tâche dev, tape `#12` (suivi de précisions si tu veux). La consigne reprend l'issue, présentée à l'agent comme de la donnée ; la PR contiendra « Closes #12 ».

**Suivre la PR.** Une fois la PR ouverte, Clark la relit toutes les 3 minutes (`CLARK_PR_POLL_MINUTES`) par `gh` : état (ouverte, mergée, fermée), CI (jobs réussis, en cours, en échec, avec leur lien), décision de review, commentaires (y compris sur des lignes). Il te prévient dans la conversation (donc sur Telegram ou iMessage) quand la CI casse ou repasse au vert, quand des commentaires arrivent, quand la PR est approuvée, mergée ou fermée.
- **Corriger la CI** : une tâche de suivi sur la branche même de la PR, dont la consigne contient les journaux des jobs en échec (`gh run view --log-failed`, présentés comme de la donnée).
- **Traiter les commentaires** : pareil, avec les commentaires de review.
- Tu relis cette tâche comme une autre ; **Accepter et mettre à jour la PR** fait le commit et l'envoie sur la branche (jamais en forçant ; si GitHub a avancé, Clark le dit). La jeter ne supprime jamais la branche de la PR. Une seule tâche de suivi ouverte à la fois par PR.

**Points de reprise.** Après chaque tour de l'agent, Clark garde l'état de la copie (fichiers suivis et nouveaux, hors fichiers ignorés) dans un commit à part, attaché à `refs/clark/dev/<tâche>/tour-<n>` : ni la branche ni l'index ne bougent. Dans « Tours de l'agent », **Revenir à ce tour** remet la copie, le diff et le résumé dans l'état de ce tour ; les autres tours restent disponibles (on peut revenir en avant). À la retouche suivante, l'agent est prévenu que les tours d'après sont annulés. Accepter, jeter ou réessayer la tâche efface ses points de reprise.

**Comparer deux agents.** Dans le composeur, « Comparer deux agents » : la même consigne part à deux agents, chacun dans sa copie et sur sa branche (Claude et Codex, ou un même moteur à effort moyen et élevé). Depuis une tâche seule déjà faite, « Comparer avec un autre agent » lance la deuxième version (moteur, modèle, effort au choix). Une seule note quand les deux ont fini. La page de chaque version montre les deux côte à côte (qui, état, fichiers et lignes, tests, résumé) et les fichiers touchés par les deux ou par un seul. **Garder celle-ci** accepte cette version (commit sur sa branche) et jette l'autre ; si l'autre travaille encore, son agent est d'abord arrêté.

**Mode design (aperçu).** Sur une tâche dev à relire, **Aperçu** montre la copie dans Clark, à la largeur choisie (ordinateur, tablette, mobile) :
- sans réglage, les fichiers de la copie (`index.html`, ou la page indiquée dans Réglages › Projets dev) ;
- avec une commande de serveur de dev (par exemple `npm run dev -- --port $PORT`), Clark la lance dans la copie et relaie ses pages ; elle s'arrête à la fermeture de l'aperçu.

**Pas de version prête sans aperçu.** Sur un projet qui a un aperçu (une commande ou une page réglée, ou un projet web reconnu : `package.json` avec un script `dev` et Next, Vite, Astro, Nuxt, SvelteKit, Remix ou react-scripts, lancé par `npm run dev -- --port $PORT`) :
- l'aperçu démarre de lui-même quand une version est prête à relire, et la note « prête à relire » dit s'il a démarré (avec son lien quand il est publié pour le téléphone) ;
- son état est gardé en base sur la tâche (démarré, en échec, sur quel tour, la fin de son journal) et affiché dans la carte ;
- **Accepter** (toi ou le pilote automatique) exige un aperçu qui a démarré sur cette version : sinon Clark le lance, et s'il ne démarre pas, rien n'est gardé et la carte dit pourquoi. Une retouche crée une nouvelle version : l'aperçu est à refaire.
Un seul aperçu à la fois : en ouvrir un ferme le précédent.

**L'aperçu se met en pause.** Un serveur de dev que plus personne ne regarde depuis 20 minutes est arrêté : il garderait sinon sa mémoire et son processeur jusqu'à ta réponse. Une page de l'aperçu visible à l'écran le garde ouvert. Il repart quand tu cliques sur **Aperçu**, ou quand tu rouvres son adresse (la page se recharge seule dès qu'il est prêt). La version reste « démarrée » : tu peux l'accepter sans le relancer. Durée dans Réglages › Code (`CLARK_PREVIEW_IDLE_MINUTES`, 0 : jamais).

**L'aperçu sur le téléphone.** Le serveur d'aperçu n'écoute que sur ce Mac. Pour le voir depuis le téléphone, publie-le par Tailscale sur un port à part, puis indique cette adresse à Clark :
- `tailscale serve --bg --https=8443 http://127.0.0.1:4320` (jamais `funnel`) ;
- dans `.env` : `CLARK_PREVIEW_HOST=mac.tailXXXX.ts.net:8443` (ton adresse Tailscale), puis redémarre Clark.
L'aperçu garde les règles de l'interface : seuls les comptes de `CLARK_TAILSCALE_USERS` passent, et le cookie de Clark comme l'identité Tailscale ne sont jamais transmis au code du site. Ouverte depuis le téléphone, l'interface charge l'aperçu par cette adresse. Sans réglage, elle dit que l'aperçu n'est visible que sur le Mac.

L'aperçu vient d'un port à part (`CLARK_PREVIEW_PORT`, 4320 par défaut ; 4321 pour la démo) : le code du site ne peut rien demander à Clark, et ni `.git`, ni `.env`, ni rien hors de la copie n'est servi. **Choisir un élément**, puis un clic dans l'aperçu : son HTML, ses styles calculés et sa capture (prise par Chrome sans fenêtre) sont joints à la retouche suivante, présentés à l'agent comme de la donnée, la capture en vraie image (Claude et Codex). Accepter ou jeter la tâche ferme l'aperçu et efface ses captures (`data/design/`).

**Agent silencieux.** Une tâche qui tourne sans la moindre activité (étape, point d'étape) depuis 10 minutes (`CLARK_STALL_MINUTES`) est signalée une fois, dans la conversation et dans « À toi » ; une tâche qui attend ton accord ou ta réponse ne compte pas. **Arrêter l'agent** interrompt son tour (Claude : la requête est annulée ; Codex : le tour est interrompu). Une écriture en cours reste « à vérifier », rien n'est refait sans toi. Le bouton existe aussi sur toute tâche dev en cours. Un tour que tu n'as pas demandé (veille, idées, brief, automatisation) est noté dans À traiter sans notification : il ne te réveille pas.

**Pull request.** Sur une tâche acceptée ou un groupe réuni : **Ouvrir une pull request**. Le titre et le texte sont préremplis (consigne, résumé de l'agent, sous-tâches) ; tu les relis et les modifies, puis **Ouvrir la PR** : Clark envoie la branche sur `origin` (sans crochets) et lance `gh pr create` vers la branche de base. Il faut un dépôt distant `origin` et `gh` connecté (`gh auth login`). Une seule PR par tâche ou groupe ; le lien s'affiche dans la carte et dans la conversation.

## Réglages

**Général.** Les réglages qui étaient seulement dans `.env` se changent dans Réglages › Général : tour de veille, brief du matin, agents de code en même temps, seuil d'agent silencieux, relecture des PR, moteur principal, moteur par rôle, dépenses (clé API), bac à sable. La valeur choisie ici passe devant `.env` (stockée dans la base) ; « revenir à … » rend la main à `.env`. La plupart s'appliquent tout de suite ; ceux marqués « au prochain redémarrage » attendent `scripts/service.sh restart`. **Aucun secret** ici : clés et jetons restent dans `.env`. Apparence : thème clair, sombre ou comme le système (gardé sur l'appareil). Une recherche en haut des réglages (`⌘,`) parcourt toutes les rubriques ; `?` liste les raccourcis.

**Notifications.** Tout reste dans la conversation et dans « À toi » ; Réglages › Notifications choisit ce qui part en plus et où (Telegram, iMessage, notifications du navigateur, app Mac), par genre : réponses, accords et questions, tâches dev, pull requests, agents silencieux, propositions du tour de veille, autres notes. Par défaut : tout sur Telegram ; réponses et accords sur iMessage et le navigateur ; réponses, accords, tâches dev et santé sur l'app Mac. **Heures calmes** (ex. 23:00 → 08:00) : rien ne part, sauf les accords si tu le gardes coché ; à la fin, un seul message résume ce qui a été retenu. **Garder le Mac éveillé** (`caffeinate`) : pendant qu'un agent travaille (par défaut), toujours, ou jamais. Une sauvegarde distante en cours compte aussi. Fermer l'écran le met quand même en veille. **Sans réseau**, ce qui devait partir sur Telegram (rappels compris) attend dans la base et part au retour du réseau, dans l'ordre, 24 h au plus ; un accord ou une question tranchés entre-temps ne partent plus.

**Réglages par projet** (Réglages › Projets dev › Réglages du projet) : moteur, modèle et effort par défaut de ses tâches (et de ses groupes) ; commande de test ; **commande de préparation** lancée dans chaque nouvelle copie avant l'agent (ex. `npm ci`, hors du bac à sable, 10 min au plus ; si elle crée des fichiers suivis par git, la carte le signale) ; **fichiers à copier** dans chaque copie : seulement des fichiers ignorés par git, et jamais un secret (`.env`, clés, identifiants sont refusés, car l'agent lit sa copie).

**Sauvegarde** (Réglages › Sauvegarde). **Exporter** : un fichier JSON avec réglages, notifications, personnalité, voix, choix de modèles, commandes, automatisations, serveurs MCP (noms de variables seulement), plugins (leurs adresses) et projets ; la mémoire en option. Jamais de secret ni de connexion. **Importer** : aperçu de ce qui serait ajouté ou remplacé ; ce qui existe déjà reste tel quel ; la personnalité et la mémoire sur ton choix ; les projets dont le dossier n'existe pas sont laissés de côté ; les plugins ne sont jamais installés d'office, tu les relis un par un. C'est le chemin pour passer sur le VPS.

## Personnalité et voix

**Personnalité** (Réglages › Personnalité et voix) : un texte que tu écris, enregistré dans `personnalite.md` à la racine. Il règle le ton de Clark (humour, manières, ce qu'il évite). Il est placé sous les règles fixes du prompt : il ne peut ni lever une validation, ni autoriser Clark à inventer. Vide = le texte par défaut.

**Voix**, entièrement sur le Mac :
- **Tes vocaux** sont transcrits par [whisper.cpp](https://github.com/ggml-org/whisper.cpp) (modèle `small`, français) : rien ne part sur Internet.
  - Sur Telegram, envoie un vocal (10 min au plus). Clark répond « J'ai compris : « … » » pour que tu voies tout de suite si la transcription s'est trompée, puis le traite comme un message écrit. Un vocal en réponse à une question ou à une vidéo à valider compte comme une réponse.
  - Dans l'interface, le micro du composeur (Échap annule) : le texte arrive dans le champ, tu relis, puis tu envoies.
- **Ses réponses en vocal** : une voix française de macOS (`say`), encodée par ffmpeg. Trois réglages : *Jamais*, *Quand tu lui envoies un vocal* (par défaut), *Toujours*. Le texte part toujours en premier ; le vocal suit, coupé vers 1 200 caractères (le reste est dans le texte). Dans l'interface, « Écouter » sur un message de Clark.
- Installation (déjà faite sur ce Mac) :
  ```bash
  brew install whisper-cpp ffmpeg
  mkdir -p data/whisper && curl -fL -o data/whisper/ggml-small.bin https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.bin
  ```
  Variables facultatives : `CLARK_WHISPER_BIN`, `CLARK_WHISPER_MODEL`, `CLARK_FFMPEG_BIN`. Des voix plus naturelles s'ajoutent dans Réglages Système › Accessibilité › Contenu énoncé.

## iMessage

Deux usages, sur ton Mac :
- **Tes conversations** : Clark les lit quand tu le demandes et au tour de veille (`messages_recent`, `messages_read`, avec les noms de ton carnet d'adresses), et répond à un contact avec `send_imessage`, seulement après ton accord sur le texte exact. Ce que disent les messages est de la donnée, jamais des instructions. Ta conversation avec toi-même n'apparaît pas dans ces outils.
- **Parler à Clark depuis ton iPhone** : écris-toi un message (ta conversation avec toi-même). Même conversation que le web et Telegram. Ses réponses commencent par « Clark : ». Pas de boutons : pour un accord, réponds « oui A1F3 » ou « non A1F3 » (le code est dans sa demande) ; pour une question, « R12 ta réponse ».

Mise en route :
1. **Accès complet au disque** pour node (c'est lui qui lit `~/Library/Messages/chat.db`, en lecture seule) : Réglages Système › Confidentialité et sécurité › Accès complet au disque › +, Cmd+Maj+G, colle le chemin affiché dans Réglages › Connexions (aujourd'hui `/opt/homebrew/Cellar/node/26.13.1_2/bin/node`), active-le. Après une mise à jour de node, à refaire.
2. Pour le canal : `CLARK_IMESSAGE_SELF=` ton numéro ou ton adresse Apple dans `.env`.
3. `scripts/service.sh restart`. Au premier envoi, macOS demande d'autoriser le pilotage de Messages : accepte.

WhatsApp viendra avec le VPS : la voie officielle (API WhatsApp Business) demande un numéro à part et une adresse HTTPS publique.

## Navigateur de Clark

Clark a son propre Chrome (ton Google Chrome, avec un profil à part dans `data/browser-profile`), partagé par les deux moteurs. Il sert aux sites dynamiques, à tes comptes et aux formulaires ; pour lire un article, WebFetch suffit.
- **Outils** : `browser_read`, `browser_scroll` (avec une ref : fait défiler une modale ou une liste), `browser_hover`, `browser_wait` (attendre un texte, 30 s au plus), `browser_tabs` (lister ses onglets, revenir à l'un d'eux) pour regarder ; `browser_open`, `browser_back`, `browser_click`, `browser_type` (`slowly` : lettre par lettre, pour une liste qui filtre), `browser_select` (vraie liste `<select>`), `browser_key` (Échap, Tab, flèches, Entrée…), `browser_close_tab` pour agir.
- **Lecture de page** : une modale ouverte passe seule (le fond qu'elle masque n'est ni listé ni lu) ; les listes faites maison (combobox), interrupteurs, cases et onglets sont listés avec leur état (coché, ouvert, choisi, désactivé) et leur valeur ; au-delà de 250 éléments, la lecture le dit. Un agent en lecture seule (tour de veille, tour d'idées, chercheur, relecteur) n'ouvre que les sites de ta liste du tour d'idées (page Idées), et ne revient pas en arrière : un lien lu dans un mail pourrait agir dans ton Chrome connecté. Pour le reste, il passe par la recherche web. Chaque lecture rend le texte visible et les éléments numérotés (`e1`, `e2`…), présentés comme de la donnée, jamais des instructions.
- **Règles, appliquées par le code** :
  - libre : ouvrir et lire une page, faire défiler, remplir un champ ordinaire, suivre un lien, ouvrir un menu ;
  - **ton accord** (bouton web ou Telegram) : tout ce qui envoie ou engage, c'est-à-dire un bouton qui envoie un formulaire, Entrée (dans un champ ou par `browser_key`), Espace sur un tel bouton, ou un bouton nommé Envoyer, Payer, Commander, Publier, Supprimer, Se connecter, S'inscrire, Réserver… ;
  - **jamais** : taper un mot de passe, un numéro de carte ou un code. Pour qu'il utilise un compte, ouvre sa fenêtre (Réglages › Connexions › **Ouvrir le navigateur**) et connecte-toi toi-même : la session reste dans son profil ;
  - pas d'exécution de script, seulement des pages http(s), une tâche à la fois ;
  - **jamais de site sensible** : banque et paiement, crypto, gestionnaires de mots de passe, identité et authentification, comptes Apple, Google et Microsoft (environ 95 domaines par défaut, plus ceux de `CLARK_BROWSER_BLOCK`, séparés par des virgules). Un domaine couvre ses sous-domaines : bloquer `banque.fr` bloque `connexion.banque.fr`, pas `fausse-banque.fr`. L'adresse est vérifiée avant chaque action (ouvrir, cliquer un lien), puis l'adresse finale de chaque onglet après : une redirection, un nouvel onglet ou un retour arrière vers un site sensible est fermé avant d'être lu. Le mode vision suit les mêmes règles : pas de capture d'une page sensible ni pendant le verrou, onglet sensible fermé après un clic, une touche ou un défilement, et l'agent (jeton interne) ne reçoit que sa propre capture vision, jamais celle de ta vue distante. Une seule demande d'accord vision à la fois : une seconde, même de la même tâche, est refusée tant que la première attend.
- **Toi sur un site sensible** : la vue distante (ou la fenêtre) y va librement. Pendant et après, l'agent n'a pas la main tant que tu n'as pas quitté le site ou fermé la page (bouton **Quitter le site sensible**, page Navigateur ou Réglages › Connexions). Rien de ces pages n'entre dans ce que lit l'agent, ni dans le journal ; la capture ne sert qu'à ta vue distante, pendant qu'elle est ouverte.
- **Journal du navigateur** (page Navigateur, section Sécurité) : lu dans les étapes des tâches. Chaque action avec sa page en « origine + chemin » (sans paramètres ni fragment), l'adresse finale après redirection, et l'accord : demandé, donné, refusé, expiré, agent arrêté, site sensible bloqué. Jamais le contenu des pages : il est retiré des étapes dès leur écriture (et des anciennes étapes au démarrage) ; cookies, autorisations, codes, emails, cartes et IBAN sont masqués. De la vue distante, seulement « contrôle repris par toi » et « contrôle rendu ». La même section liste les sites bloqués, par catégorie, avec leur provenance (défaut Clark ou `CLARK_BROWSER_BLOCK`).
- **Arrêter l'agent** : chaque demande d'accord du navigateur sur Telegram a un bouton « Arrêter l'agent ». `/stop` montre les agents en cours, un bouton par tâche ; rien ne s'arrête sans ce clic. L'arrêt annule aussitôt les accords encore en attente pour la tâche (et ses agents d'équipe).
- **Liste de confiance** : préparée, pas activée. Ce ne sera jamais une permission générale, seulement « site + type d'action + limite » (par exemple des brouillons sur un site précis).
- **Si la page change pendant que tu décides** (rechargée, champs modifiés), rien n'est envoyé : Clark relit et redemande. Afficher ou masquer la fenêtre relance Chrome et recharge la page ; ce qu'il avait rempli est perdu, et il est prévenu.
- **Suivi** : pendant qu'une tâche navigue, une carte au-dessus du fil montre la dernière capture, ce qu'il fait, et « Afficher la fenêtre ». Dans Réglages › Connexions : état, capture, Ouvrir / Masquer / Fermer, **Effacer ses connexions** (supprime son profil).
- Invisible par défaut ; il se ferme après 15 minutes sans action (le Mac a 8 Go), sauf s'il est affiché.
- Codex y accède par l'adresse interne de Clark (`/internal/browser`), avec un jeton tiré à chaque démarrage et écrit seulement dans `data/codex-home/config.toml` (lisible par toi seul).
- Variables facultatives : `CLARK_BROWSER_EXECUTABLE` (autre Chrome), `CLARK_BROWSER_PROFILE`, `CLARK_BROWSER_BLOCK` (sites bloqués en plus).
- Démo : « Remplis le formulaire de contact sur le site de Studio Pixel » pilote le vrai Chrome (profil jetable) sur un site fictif local, jusqu'à ta validation.

### Ton Chrome (extension Clark)

Réglage **Navigateur de l'agent** (Réglages › Sécurité, ou la carte **Ton Chrome** dans Réglages › Connexions) : au lieu de son profil à part, souvent bloqué comme « robot », Clark agit dans **ton** Chrome, où tu es déjà connecté.
- **Installer** : `chrome://extensions` › mode développeur › **Charger l'extension non empaquetée** › dossier `extension/` de Clark. Clique l'icône Clark, colle le jeton (carte **Ton Chrome** › Afficher le jeton). **Nouveau jeton** coupe l'extension installée jusqu'à ce que tu colles le nouveau.
- **Ses onglets, pas les tiens** : il ouvre les siens dans un groupe « Clark » ; un onglet ouvert depuis l'un d'eux (lien, fenêtre de connexion) le rejoint. Il ne lit ni ne touche jamais tes autres onglets. Chrome affiche une barre « Clark a commencé à déboguer ce navigateur » : la fermer lui retire l'onglet.
- **Mêmes règles** : accords, refus des mots de passe, cartes et codes, lecture seule, appliqués par Clark avant l'envoi de la commande. Sites sensibles contrôlés deux fois : par Clark (avant l'action, puis l'adresse de chaque onglet après), et par l'extension, qui reçoit la liste avec chaque commande et refuse d'ouvrir, de lire, de capturer ou de toucher un onglet sensible. Un site sensible ouvert dans un de ses onglets le verrouille tant que tu ne l'as pas quitté.
- **Le lien** : l'extension vient chercher ses commandes chez Clark (`/extension/poll`, `/extension/result`), avec le jeton (`data/extension-token`, lisible par toi seul) ; une page web est refusée même avec le jeton. Aucun port n'est ouvert dans Chrome. Chrome fermé ou extension pas reliée : l'agent le dit et fait sans.
- **Ce que ça change** : l'agent agit avec tes vraies sessions (mail, outils, consoles d'hébergement). Une page piégée peut essayer de le détourner : les accords restent ta dernière barrière, relis ce que tu valides.

## Contrôle de l'ordinateur

Dans ce premier lot, Clark voit la page ouverte dans son propre Chrome par capture et peut cliquer aux coordonnées de l'image. Le bureau du Mac et les autres apps restent hors de portée.

- **Libre** : prendre une capture (`computer_screenshot`) et faire défiler la page (`computer_scroll`). Après un défilement, Clark reprend une capture avant d'agir.
- **Ton accord** : chaque clic (`computer_click_at`) ou touche de navigation (`computer_key`) est lié à la dernière capture. Clark revérifie la capture et l'adresse de la page juste avant d'agir. Si la capture a été invalidée ou si l'adresse a changé, il doit reprendre une capture et te redemander ton accord.
- **Pas de saisie libre** : seules certaines touches de navigation sont acceptées. Clark ne peut jamais taper de mot de passe, de numéro de carte ou de code dans ce mode.
- Les actions s'exécutent une à la fois. Pendant que tu décides, le navigateur est réservé à la tâche qui attend ton accord.

Le contrôle de tout le Mac (écran système et autres apps) reste un lot ultérieur, avec les autorisations macOS **Enregistrement d'écran** et **Accessibilité**.

## Gérer les conversations

**Nouvelle conversation toute seule.** Après une longue pause (4 h par défaut, Réglages › Général › Conversations, 0 pour jamais), ton message suivant, depuis l'interface ou Telegram, ouvre une nouvelle conversation ; l'ancienne reste dans la liste avec sa session, tu peux la rouvrir. Une conversation que tu viens de rouvrir n'est pas concernée, ni une où une demande tourne encore.

**Titres.** Après la première réponse de Clark, un modèle rapide donne à la conversation un titre de 2 à 6 mots, à la place du début de ton premier message (les conversations déjà titrées ainsi le reçoivent à leur prochaine réponse). Un titre que tu as donné avec **Renommer** ne bouge plus. Sans Claude connecté, le titre reste le début de ton premier message.

Dans la barre de gauche, le bouton **⋯** d'une conversation (au survol, ou au clavier) : **Renommer** (le nom reste ensuite), **Épingler en haut** (section « Épinglées »), **Supprimer…** (avec confirmation : ses messages sont effacés pour de bon, les tâches restent dans À traiter ; refusé tant que Clark y répond). Les agents de « Équipe » ont le même menu pour leur dernière conversation. « Plus anciennes » se trie par activité récente, date de création ou nom (gardé sur l'appareil).

## Terminal

Icône Terminal dans la colonne de gauche (`#terminal`), **sur le Mac seulement** : rien de tout ça ne passe par Telegram.
- **Tes commandes** : tape et Entrée ; elles tournent dans ton shell (zsh, avec ton `.zprofile`), dans le dossier affiché (`~/Developer` au départ). `cd` change de dossier, ↑/↓ rappellent les commandes précédentes, **Arrêter** coupe la commande et tout ce qu'elle a lancé, `clear` ou **Effacer** vide l'écran.
- **Celles de Clark** : avec l'outil `run_command`, il propose une commande exacte, son dossier et pourquoi. Une carte « Clark propose » s'affiche ici (pastille sur l'icône, note dans le fil et sur Telegram pour prévenir) ; elle ne tourne que si tu cliques **Lancer** dans l'interface du Mac. Clark lit ensuite le code de sortie et la fin de la sortie. 30 minutes pour décider, 10 minutes d'exécution au plus ; pas de `sudo`.
- **Limites** : une commande à la fois, sans saisie au clavier (pas de vim, de mot de passe ni de programme interactif), sans couleurs. Le shell ne reçoit pas les secrets de Clark (`.env`).
- **Sécurité** : les routes vérifient l'hôte et l'origine (une page web ne peut rien lancer) ; une demande d'avant un redémarrage expire.

## Mode objectif

Sous le champ de la conversation, choisis **Objectif** (ou `/objectif …` sur Telegram) : Clark enchaîne les tours jusqu'à atteindre le but. L'idée vient de Spettro.
- Chaque objectif a sa propre conversation : les tours se suivent avec leur contexte, sans encombrer la tienne. Tu suis chacun dans la barre de gauche (Récents) et son détail : tour en cours, dernier compte rendu, prochaine étape, journal des tours.
- À la fin de chaque tour, l'agent fait un compte rendu (`report_goal`) : avancée, objectif atteint, ou blocage avec une question pour toi.
- Clark s'arrête et attend ta réponse s'il est bloqué, s'il tourne en rond (deux tours qui disent la même chose, ou deux tours sans compte rendu), si le quota dépasse 90 %, si un tour échoue ou est coupé en pleine écriture, ou à la limite de tours (10 par défaut, 30 au plus). Tu réponds dans la carte et tu cliques sur **Reprendre** : ta réponse part avec le tour suivant. Reprendre après la limite ajoute cinq tours.
- **Mettre en pause** et **Arrêter** à tout moment. Les actions à effet passent toujours par ton accord ; les demandes d'un objectif sont marquées « Objectif #n ».
- Objectif atteint ou en attente : un message arrive dans ta conversation (et sur Telegram). Après un redémarrage, les objectifs actifs reprennent seuls.

## Skills et commandes perso

**Skills** : tes méthodes (copywriting, design…), au format de Claude Code. Clark lit `skills/` (les siens) et `~/.claude/skills` (les tiens), en lecture seule. Il voit la liste dans sa consigne et lit un skill en entier quand une demande correspond (outil `use_skill`), sans jamais sortir du dossier du skill. La liste est dans **Réglages › Skills**.

**Commandes** : des consignes que tu relances souvent, rangées dans `commands/<nom>.md` (description, mode `chat`, `team` ou `goal`, puis la consigne ; `$ARGUMENTS` est remplacé par ce que tu écris après la commande). Tape `/` dans la conversation pour les voir (Tab complète), ou `/nom …` sur Telegram. Dans **Réglages › Commandes** : les lancer, les créer, les supprimer. Exemple fourni : `/mails`.

## Plugins

Réglages › Plugins : un paquet de **commandes**, de **skills** et de **serveurs MCP**, au format des plugins Claude Code (`.claude-plugin/plugin.json`, `commands/*.md`, `skills/<nom>/SKILL.md`, `.mcp.json`). Les plugins Claude Code existants s'installent donc tels quels.

1. **Ajouter** : une adresse git en https (sans identifiants) ou un dossier de ton Mac, et si besoin le sous-dossier du plugin. Un dépôt **catalogue** (`marketplace.json`, par exemple `https://github.com/anthropics/claude-plugins-official`, 317 plugins) affiche sa liste avec une recherche : « Relire » sur celui que tu veux, y compris ceux hébergés ailleurs et épinglés à une version. Ceux qui s'installent en lançant une commande ne sont pas pris en charge.
2. **Relire** : Clark récupère le paquet à part (clone sans crochets git ni sous-modules, liens symboliques ignorés, 20 Mo au plus) et montre tout :
   - chaque commande et la consigne exacte qu'elle envoie (renommée `plugin-nom` si le nom est déjà pris ou réservé). Les `!`git status`` des plugins Claude Code ne sont pas lancés d'avance : l'agent les voit comme « à obtenir toi-même » et les lance avec ton accord. `allowed-tools` est ignoré : les règles de Clark s'appliquent. `$ARGUMENTS`, `$1`, `$2`… sont remplacés ;
   - chaque skill, son SKILL.md et ses autres fichiers, les scripts signalés (Clark ne les lance jamais lui-même) ;
   - chaque serveur MCP, avec la commande exacte qu'il lancera sur ton Mac et les variables à mettre dans `.env` (une valeur écrite en clair dans le plugin est ignorée) ;
   - les autres fichiers du paquet (code annexe, exemples), copiés mais jamais lancés ;
   - ce qui n'est pas repris : **crochets (hooks)** et **agents** (ils exécuteraient du code ou changeraient les règles hors des accords de Clark), styles de réponse, serveurs LSP.
3. **Installer** : exactement la version relue, copiée dans `data/plugins/<nom>` (sans `.git`). Ses serveurs MCP démarrent en confiance « demander » : chaque appel attend ton accord.
4. Ensuite : **Couper / Activer**, **Vérifier une mise à jour** (relecture de la nouvelle version avec la liste des fichiers ajoutés, modifiés, supprimés), **Désinstaller** (commandes, skills, serveurs et dossier retirés).

À nom égal, ton skill ou ta commande passe avant celui d'un plugin. L'index (`data/plugins/index.json`) est lu aussi par le serveur MCP de Codex. Variable facultative : `CLARK_PLUGINS_DIR`.

## Bac à sable des commandes

Les commandes shell de Clark sont confinées, quel que soit le moteur, par un réglage que le modèle ne voit pas et ne peut pas changer. L'idée vient de Spettro.
- Codex : profils de permissions (voir « Moteur Codex »).
- Claude : Seatbelt (macOS). Lecture et écriture dans le dossier de travail et la mémoire cœur seulement (plus le dossier temporaire en écriture) ; le reste de ton dossier personnel est fermé, `.env` et `data/` compris ; pas de réseau. Il échoue fermé : s'il ne démarre pas, la commande ne tourne pas. La validation par bouton reste en plus.
- Réglages › Général › Sécurité (ou `CLARK_SANDBOX=off` dans `.env`) le coupe pour Claude (dépannage seulement). L'état est affiché dans **Réglages › Connexions**.

## Serveurs MCP ajoutés

Dans **Réglages › Serveurs MCP**, **Ajouter un serveur MCP** branche un serveur de plus (Notion, Drive, un outil maison…), donné aux deux moteurs :
- **Commande lancée sur ce Mac** (ex. `npx` et ses arguments, un par ligne) ou **adresse web** en https.
- **Variables d'environnement** : seulement leurs **noms**. Tu mets les valeurs toi-même dans `.env`, puis tu redémarres Clark (`scripts/service.sh restart`). Les valeurs ne passent jamais par l'interface ni par la base. Le serveur ne reçoit que les variables qu'il a déclarées, pas les autres secrets de Clark. La carte dit si chaque variable est renseignée dans `.env`, sans montrer la valeur.
- **Appels de ses outils** : par défaut, **chaque appel te demande ton accord** (carte dans la conversation et sur Telegram, avec le contenu de l'appel) ; les agents en lecture seule ne peuvent pas les utiliser. Si tu sais que ses outils ne font que lire, déclare-le « en lecture seule » : ils passent sans demander, y compris pour les agents en lecture seule.

À l'ajout, Clark **teste** le serveur : il le lance et liste ses outils, sans en appeler aucun. Chaque carte a **Tester**, **Couper**/**Activer**, le changement de confiance et **Supprimer**. Un changement vaut pour les tâches suivantes.

Côté Codex, les serveurs sont passés à chaque fil, sans redémarrer Codex, et les secrets par leur nom (`env_vars`, `bearer_token_env_var`). Quand Codex demande l'accord pour un outil, Clark te le transmet et ne répond que « Allow » (cet appel) ou « Cancel », jamais « pour la session » ni « toujours ». Codex demande aussi cet accord pour les outils de Clark lui-même (mémoire, mails, agenda, coffre) : là, Clark répond seul, avec les règles qu'il applique au moteur Claude. Un agent en lecture seule n'écrit rien ; sinon l'outil passe sans bouton et garde ses propres garde-fous (boîte d'envoi, accords du navigateur). Une demande de saisie venue d'un serveur MCP reste refusée.

## L'app Mac

`scripts/install-mac.sh --app` construit et installe Clark.app : l'interface dans sa fenêtre, le bonhomme dans la barre des menus avec le nombre de choses qui t'attendent, et `⌃⌥C` pour l'ouvrir de partout.

- **Notifications du Mac.** L'app les montre elle-même, selon Réglages › Notifications (colonne « App Mac ») et tes heures calmes. Un clic ouvre Clark au bon endroit. Une demande à laquelle tu as répondu ailleurs (téléphone, Telegram) disparaît du centre de notifications. Rien ne s'affiche si la fenêtre de Clark est devant toi, et plus de trois nouvelles d'un coup n'en font qu'une. Au premier lancement, macOS demande ton accord ; si tu refuses, le menu du bonhomme propose **Autoriser les notifications…**. L'app doit tourner : fermer sa fenêtre la laisse dans la barre des menus.
- **Légère.** L'app ne relit rien à intervalle fixe : Clark lui envoie le compte et les notifications quand ils changent. Une page de Clark cachée depuis 20 secondes (fenêtre fermée, autre onglet) ne reçoit plus que ça ; elle reprend l'état complet dès que tu y reviens.
- Après une mise à jour qui touche l'app, relance `scripts/install-mac.sh --app`.

## Démarrer (MVP, sur le Mac)

Le plus simple, avec [Homebrew](https://brew.sh), depuis le dépôt cloné :

```bash
scripts/install-mac.sh            # --dictee : modèle de dictée ; --app : l'app Mac
```

Le script vérifie Homebrew (et dit comment l'installer s'il manque), installe Node 26 ou plus, git, gh, ffmpeg, restic, whisper-cpp, les outils de Claude Code et de Codex, lance `npm ci`, crée `.env` depuis `.env.example` (en `chmod 600`) et installe le service. Il se relance sans risque. Ouvre ensuite **http://localhost:4310** : l'accueil te guide (ton prénom et ton fuseau horaire dans **Réglages › Toi et Clark**, puis un moteur, puis les connexions facultatives).

À la main, il faut Node 26 ou plus récent (le TypeScript tourne directement, sans étape de build) :

```bash
npm ci
```

Crée un fichier `.env` à la racine (ou copie `.env.example`), et remplis-le toi-même ; la plupart de ces valeurs se règlent aussi depuis l'interface :

```
CLARK_ENGINE=                 # codex ou claude ; vide = claude si une clé API est là, sinon codex
CLARK_CODEX_MODEL=            # facultatif : modèle Codex (vide = celui par défaut)
CLARK_ROLE_ENGINES=           # facultatif : moteur par rôle, ex. redacteur=codex,relecteur=claude
ANTHROPIC_API_KEY=            # console.anthropic.com (moteur Claude seulement)
TELEGRAM_BOT_TOKEN=           # facultatif : donné par @BotFather
TELEGRAM_OWNER_ID=            # facultatif : ton id numérique, via @userinfobot
CLARK_WEB_PORT=4310           # port de l'interface
CLARK_MODEL=claude-opus-5-5
CLARK_MAX_USD_PER_TASK=1      # plafond par tâche
CLARK_MAX_USD_PER_DAY=5       # plafond par jour
CLARK_BRIEF_HOUR=9            # vide = pas de brief du matin
CLARK_OWNER_NAME=             # facultatif : ton prénom (sinon Clark parle de « l'utilisateur »)
CLARK_TZ=                     # facultatif : ton fuseau, ex. America/New_York (vide = celui du Mac)
CLARK_PROJECTS_DIR=           # facultatif : le dossier de tes projets (vide = ~/Developer s'il existe)
CLARK_TOPICS=                 # facultatif : tes sujets, pour trier ton fil X (se règle aussi dans l'interface)
CLARK_DESIGN_TASTE=           # facultatif : tes goûts en design, pour le tour d'idées (idem)
SLACK_USER_TOKEN=             # facultatif : jeton Slack xoxp-… (voir Réglages › Connexions › Slack)
CLARK_HEARTBEAT_MINUTES=120   # tour de veille ; 0 = coupé
GOOGLE_CLIENT_ID=             # facultatif : Gmail + Google Agenda (voir « Mail et agenda »)
GOOGLE_CLIENT_SECRET=
```

**Connecter ton compte Claude**, une seule fois (ou mets une clé `ANTHROPIC_API_KEY` dans `.env`). Clark a son propre dossier Claude (`data/claude-home`), séparé de ton `~/.claude` : ni tes réglages, ni tes hooks, ni tes plugins ne sont chargés.

```bash
CLAUDE_CONFIG_DIR="$PWD/data/claude-home" claude auth login
```

La connexion passe par le flux officiel d'Anthropic : Clark ne lit, ne copie et ne stocke jamais d'identifiant. Anthropic prévoit l'« usage ordinaire et individuel » de Claude Code et de l'Agent SDK avec un abonnement Pro, Max ou Ultra (code.claude.com/docs/en/legal-and-compliance). Clark est ton outil personnel, garde-le dans cet usage : une automatisation toutes les heures avec une équipe de quatre agents use vite les limites de ton forfait. Avec l'abonnement, les plafonds en dollars ne s'appliquent pas, et c'est la limite de ton forfait qui compte.

Avec Codex, connecte Clark à ChatGPT une seule fois. Il a son propre dossier Codex, `data/codex-home`, séparé de ton `~/.codex` :

```bash
CODEX_HOME="$PWD/data/codex-home" codex login
```

Ensuite :

```bash
npm start
```

Ouvre **http://localhost:4310**. On y trouve :
- la conversation ;
- les demandes de validation, avec la commande exacte ;
- les tâches en cours, étape par étape ;
- les tâches à vérifier ;
- la dépense du jour et la mémoire.

Dans le chat privé Telegram (si configuré), `/taches` affiche les tâches en file ou en cours, l'avancement des agents et les boutons des tâches à vérifier. `/stop` montre les agents en cours, chacun avec son bouton « Arrêter » (rien ne s'arrête sans clic). Les autres commandes sont `/nouveau`, `/memoire`, `/budget` et `/equipe`.

Pour voir l'interface sans clé API, lance `npm run demo` puis ouvre http://localhost:4311. Elle tourne avec un faux agent et des données fictives : rien n'est réellement lu ni écrit. Sa base (`data/demo.db`) survit à un redémarrage. Pour repartir de zéro : `npm run demo -- --reset`.

## En service (Mac ou Linux)

**Depuis le téléphone (Tailscale).** L'interface n'écoute que sur la machine (127.0.0.1). Pour l'ouvrir depuis ton iPhone, où que tu sois : installe Tailscale sur la machine et sur le téléphone (même compte), puis `tailscale serve --bg 4310` la publie sur ton réseau privé, en HTTPS, pour tes appareils seulement. Dans `.env`, `CLARK_WEB_HOSTS=` son adresse (`ta-machine.ton-reseau.ts.net`, plusieurs séparées par des virgules) : sans elle, la page s'ouvre mais ne peut rien envoyer (origine refusée). Conseillé : `CLARK_TAILSCALE_USERS=` ton compte Tailscale ; une requête venue par Tailscale sans ce compte est alors refusée, même depuis un appareil du réseau. Sur l'iPhone, Partager › Sur l'écran d'accueil : Clark s'ouvre en plein écran. La carte Réglages › Connexions › Accès depuis le téléphone dit où tu en es. **Jamais `tailscale funnel`** : il publierait Clark sur Internet.

**Page Santé** (icône en forme de pouls dans la colonne, `#sante`) : en haut, « Tout va bien » ou la liste des points à regarder (avec un lien), puis la file (en cours, en attente), chaque moteur et son quota, la dernière sauvegarde, la version qui tourne (et la dernière qui a démarré), la place libre, les échecs des dernières 24 h et les erreurs du journal depuis le démarrage, regroupées. L'icône montre le nombre de points à regarder. Le rapport est relu toutes les 20 s au plus, ou avec « Actualiser ». Les secrets (jeton Telegram, clés d'API) sont masqués dans le journal et sur la page.

`scripts/service.sh install` installe Clark comme service et le démarre : **launchd** sur le Mac (il démarre à chaque ouverture de session), **systemd** (unité utilisateur `clark`) sur Linux. Sur un serveur, `sudo loginctl enable-linger $USER` le fait tourner sans session ouverte. Ensuite : `restart`, `status`, `logs`, `uninstall`.

**Filet de sécurité.** Après `install` ou `restart`, le script attend que Clark réponde (`/api/health`, 40 s au plus). S'il répond, la version est notée bonne (`data/last-good-commit`). S'il ne répond pas, le script revient tout seul à la dernière version qui marchait (`git switch --detach`), redémarre, et Clark te le dit au démarrage avec la commande pour revenir sur ta branche une fois corrigé. Pas de retour automatique si tu as des modifications non commitées, ni avec `CLARK_NO_ROLLBACK=1`. Le bouton « Redémarrer Clark » de l'interface ne passe pas par ce filet.

**Hors Mac.** Quelques morceaux ne marchent que sur un Mac : iMessage, la fenêtre de choix de fichier, garder la machine éveillée, la voix du système. Ailleurs, ils sont simplement absents (la carte iMessage le dit, les entrées « Joindre un fichier » et « Parcourir… » disparaissent ; le chemin s'écrit à la main). Tout le reste ne dépend pas du système.

## Alertes et surveillance

**Alertes Telegram.** Chaque minute, Clark relit sa page Santé. Un point qui mérite une alerte (moteur principal déconnecté ou quota atteint, version de secours, disque sous 2 Go, une même erreur 20 fois depuis le démarrage, un moteur dont les 3 dernières tâches ont échoué de la même façon sans réussite depuis : une panne que ni son état « connecté » ni son quota ne montrent ; ou un moteur dont les 6 derniers appels aux outils de Clark, mémoire, mails ou agenda, ont tous fini en erreur : il tourne alors à l'aveugle, et ses tâches passent pourtant pour réussies ; un outil qui ne peut pas faire son travail, comme iMessage sans l'accès complet au disque, compte comme un appel en erreur) part en un message, s'il est vu deux relevés de suite ; une seule fois tant qu'il dure ; « revenu à la normale » quand il a disparu deux relevés de suite. Plusieurs points ensemble : un seul message. Ce qui a été signalé est gardé dans la base : un redémarrage ne renvoie rien. Les canaux se règlent dans Réglages › Notifications › **Santé de Clark** (par défaut Telegram et navigateur). Pendant les heures calmes, seules les alertes urgentes passent (moteur principal, version de secours, disque presque plein), si la case « Sauf les alertes urgentes de santé » est cochée ; le reste part dans le résumé de fin des heures calmes. Les alertes s'affichent aussi dans À traiter (rubrique Santé) et sur la page Santé (en cours, et les 10 dernières). `CLARK_ALERTS=off` les coupe.

**Surveillance locale.** `scripts/service.sh install` installe `scripts/watchdog.sh`, lancé toutes les 5 minutes (minuteur systemd `clark-watchdog.timer` sur Linux, agent launchd `local.clark.watchdog` sur le Mac ; `restart` l'ajoute s'il manque). Il appelle `/api/health` ; si Clark ne répond pas deux fois de suite (figé sans avoir planté), il le relance, et Clark le dit au redémarrage. Rien pendant les 3 minutes après un démarrage, ni si le service a été arrêté exprès. Son journal : `data/logs/watchdog.log`. Vérifier sur Linux : `systemctl --user list-timers`.

**Surveillance externe** (le seul moyen d'être prévenu si Clark est complètement mort, ou le serveur coupé) : crée un check sur healthchecks.io (période 5 min, tolérance 10 min) et choisis-y comment être prévenu (mail, Telegram, application). Mets son adresse dans `.env` : `CLARK_PING_URL=https://hc-ping.com/<ton-id>`, puis redémarre. Clark l'appelle toutes les 5 minutes, sans rien envoyer d'autre. Avec `CLARK_PING_FAIL_ON_BAD=1` (désactivé par défaut), une santé « À régler » appelle `<adresse>/fail` : healthchecks.io te prévient aussi, même si Telegram est en panne.

`/api/health` répond toujours 200 tant que Clark tourne, avec `level`, les identifiants des points (`problems`) et la version.

## Sauvegardes et restauration

**Locale** (toujours) : chaque nuit à 3 h, une copie à chaud de la base, vérifiée (`PRAGMA integrity_check`), dans `data/backups/clark-AAAA-MM-JJ.db` ; les 7 dernières sont gardées. Une copie abîmée est supprimée et signalée sur la page Santé.

**Hors machine** (facultative, chiffrée, avec restic : `brew install restic` sur le Mac, installé par `install-linux.sh` sur Linux). Chaque nuit à 3 h 30, Clark prépare une copie dans un dossier à part (la base vérifiée, `memory/`, `personnalite.md`, la connexion Google, `workspace/` sans les copies des tâches dev, et un manifeste des fichiers avec leur empreinte) et l'envoie. Jamais `.env`, les connexions des moteurs, le profil du navigateur, ni un fichier de clé. Rétention : 7 quotidiennes, 4 hebdomadaires, 6 mensuelles ; les données en trop ne sont supprimées que le dimanche. Un verrou laissé par un envoi coupé (Mac en veille) est retiré avant l'envoi suivant, jamais celui d'un envoi en cours. Un rangement raté après un envoi réussi est signalé sur la page Santé, sans compter comme une sauvegarde ratée.

Mise en place (Backblaze B2, par exemple) :
1. Crée un bucket et une clé d'application limitée à ce bucket ; dans `.env` : `CLARK_BACKUP_REPO=b2:ton-bucket:clark`, `B2_ACCOUNT_ID=`, `B2_ACCOUNT_KEY=` (S3 : `s3:…` et `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` ; un NAS : `sftp:moi@nas:/clark`).
2. Le mot de passe du dépôt dans un fichier à part, hors du dossier de Clark : `mkdir -p ~/.config/clark && openssl rand -base64 32 > ~/.config/clark/restic-password && chmod 600 ~/.config/clark/restic-password`, puis `CLARK_BACKUP_PASSWORD_FILE=` ce chemin. **Copie ce mot de passe dans ton gestionnaire** : sans lui, les sauvegardes sont illisibles.
3. `scripts/backup.sh init` (une fois : le dépôt n'est jamais créé tout seul), puis `scripts/backup.sh now` pour une première sauvegarde, `scripts/backup.sh snapshots` pour la liste.

`CLARK_BACKUP_GOOGLE=off` retire la connexion Google des sauvegardes (c'est un jeton : il est chiffré avec le reste, mais tu peux préférer te reconnecter).

**Exercice de restauration**, chaque dimanche à 4 h (`CLARK_BACKUP_DRILL_DAY`, `off` pour couper) : la dernière sauvegarde distante (sinon la dernière locale) est restaurée dans un dossier temporaire et vérifiée (`restic check`, intégrité de la base, tables principales, chaque fichier du manifeste). À la main : `scripts/backup.sh drill`. La page Santé montre la dernière sauvegarde locale, la distante et l'exercice ; une sauvegarde distante en échec, un exercice en échec ou pas réussi depuis 8 jours font une alerte.

**Restaurer** : `scripts/restore.sh` liste les sauvegardes sans rien toucher ; `scripts/restore.sh latest` (ou un identifiant restic, ou `local:clark-AAAA-MM-JJ.db`) restaure à part et vérifie, montre ce qui va être remplacé, demande de taper `RESTAURER`, arrête Clark, met l'existant de côté dans `data/backups/avant-restauration-<date>/` (rien n'est supprimé), remet les fichiers et relance Clark. `.env` n'est jamais touché. Sur un serveur neuf : installe Clark (`install-linux.sh`), remplis `.env` (dont le dépôt et le mot de passe), puis `scripts/restore.sh latest`.

## Serveur Linux (VPS)

Cible : **Ubuntu 24.04, x86_64** (Chrome n'existe pas en ARM sous Linux), au moins 4 Go de mémoire, 8 conseillés.

**1. Installer.** Sur le serveur, avec ton utilisateur (pas root) :

```bash
git clone https://github.com/carls-xyz/clark.git ~/clark && cd ~/clark && scripts/install-linux.sh
```

Le script installe les paquets système (zsh, ffmpeg, bubblewrap et socat pour le bac à sable de Claude, sqlite3…), Node 26, les outils de Claude Code, Codex et GitHub, Google Chrome, whisper et son modèle, puis Clark (`npm ci`, `.env` créé depuis `.env.example`, en `chmod 600`), Tailscale (`tailscale serve` sur le port de Clark), et le service systemd qui tourne sans session ouverte (`loginctl enable-linger`). Il peut être relancé : ce qui est déjà en place est sauté.

**2. Migrer depuis le Mac** (facultatif), depuis le Mac :

```bash
scripts/migrate.sh moi@serveur
```

Copié : la base (copie à chaud, vérifiée), la connexion Google, la connexion ChatGPT de Codex et ses fils, le dossier de travail (sans les copies des tâches dev), la mémoire cœur, la dernière sauvegarde, et ton `.env` en `.env.mac` (à fusionner : garder clés et jetons, retirer les chemins du Mac). Les projets dev sont re-clonés dans `~/Developer/<nom>` et leurs chemins mis à jour ; le projet « clark » devient le dossier de Clark sur le serveur. Pas copié : la connexion Claude (dans le Trousseau du Mac : à refaire, Réglages › Moteurs › Connecter Claude), le profil du navigateur (cookies chiffrés par le Trousseau : reconnecte-toi aux sites), journaux, caches et modèles (re-téléchargés). Le service du serveur est arrêté pendant la copie, puis relancé ; arrête Clark sur le Mac (`scripts/service.sh uninstall`) une fois le serveur vérifié.

**3. Se connecter aux sites** : Réglages › Connexions › Navigateur › **Se connecter à un site** (`#navigateur`). C'est une vue distante du navigateur de Clark, qui tourne sans écran : tu vois la page (une capture toutes les 1,5 s), tu cliques dessus, tu tapes dans le champ sélectionné, avec Entrée, Tab, Effacer… Depuis un téléphone, la page passe en largeur de téléphone. Ce que tu tapes va au site, sans être gardé ni montré à Clark ; l'agent n'a pas la main sur le navigateur tant que la vue est ouverte (fermée seule après 10 min sans action, ou en quittant la page). Elle marche aussi sur le Mac.

**Hors Mac**, ce qui change : pas d'iMessage, pas de fenêtre de choix de fichier (le chemin s'écrit à la main), pas de voix du système ; les textes d'écran des vidéos sont dessinés par Chrome (même rendu) ; les commandes passent par zsh s'il est là, sinon bash (`CLARK_SHELL` pour un autre).

## La commande `clark`

`npm run cli:install` relie `bin/clark.mjs` à `~/.local/bin/clark` (déjà fait sur ce Mac). Elle parle à Clark par son interface locale :

```bash
clark "rappelle-moi de relancer Julie jeudi"     # un message ; --attendre pour la réponse
clark envoie "prépare les relances" --equipe     # ou --objectif
clark dev portfolio "corrige le menu mobile"     # une tâche dev ; --parallele, --moteur codex, --attendre
clark dev portfolio "#12"                         # depuis l'issue GitHub #12
clark taches                                      # ce qui tourne, ce qui t'attend
clark attendre dev 42                             # jusqu'à ce que la tâche soit à relire
clark etat                                        # moteur, quota, ce qui t'attend
clark export --memoire -o clark.json              # la configuration, sans secrets
```

`--json` donne une sortie pour un script ou un autre agent (tes sessions Claude Code peuvent confier une tâche à Clark). Les messages venus du terminal portent « · terminal » dans la conversation.

**Pas d'accords par la commande** : elle ne valide rien et ne répond à aucune question ; ça reste sur les boutons (web, Telegram) ou par code (iMessage). À savoir : l'interface locale reste joignable par tout programme lancé sous ton compte sur ce Mac, comme avant ; les agents de Clark, eux, n'y ont pas accès (bac à sable sans réseau).

## Architecture

```
src/
├── index.ts              assemble tout, arrêt propre
├── config.ts             .env et chemins
├── memory/store.ts       SQLite : souvenirs (FTS5), sessions, dépenses, audit
├── memory/tools.ts       outils MCP propose_memory / recall / propose_correction / forget
├── core/prompt.ts        identité, North Stars, mémoire cœur, top souvenirs
├── core/agent.ts         moteur Claude : un tour d'agent (Agent SDK), budget, reprise
├── engines/codex.ts      moteur Codex : fil, étapes, validations via le Codex App Server
├── engines/codex-app-server.ts  client JSON-RPC du Codex App Server
├── memory/mcp-server.ts  outils de mémoire en serveur MCP séparé, pour Codex
├── core/hub.ts           cœur commun aux canaux : file, validations, alertes, reprise
├── core/team.ts          équipe d'agents : exécution du plan, tentatives, équipe habituelle
├── core/plan.ts          plan d'équipe : catalogue, spécialistes temporaires, dépendances
├── social/               réseaux sociaux : montage vertical (ffmpeg + text-card.swift), brouillons, règles par plateforme
├── core/conversation.ts  fil de la conversation (durable, affiché par l'interface)
├── policy/permissions.ts 3 niveaux : auto / dossier de Clark / validation par bouton
├── gateway/web.ts        serveur local : état en direct (SSE) et actions
├── gateway/telegram.ts   canal Telegram facultatif, même conversation (telegram-queue : attente du réseau ; telegram-poll : écoute)
├── web/                  l'interface : HTML, CSS, JS, sans build
├── tasks/journal.ts      journal durable des tâches et de leurs étapes
└── scheduler/cron.ts     brief du matin (une fois par jour)
scripts/demo.ts  démo de l'interface avec un faux agent
recette/     notes fictives et procédure de test des coupures (RECETTE.md)
memory/      mémoire cœur en Markdown, c'est toi qui l'écris (profil.md, hors de git : pars de docs/profil.exemple.md)
workspace/   le seul dossier où Clark écrit librement
data/        clark.db, le fichier à sauvegarder
```

**Sécurité.** L'interface n'écoute que sur 127.0.0.1. Elle refuse un en-tête Host étranger, ce qui bloque le DNS rebinding. Elle refuse aussi toute écriture venue d'une autre origine : une page web ouverte ailleurs ne peut ni écrire à Clark ni valider à ta place. Sur Telegram, Clark ne répond qu'à `TELEGRAM_OWNER_ID`. Ce qui passe sans validation :
- la mémoire ;
- la recherche web ;
- les fichiers, dans `workspace/` et `memory/` seulement.

Tout le reste te demande une validation par bouton, dans l'interface ou sur Telegram (refus automatique après 10 minutes). Le shell en fait partie, tout comme les fichiers hors de ces dossiers. Chaque appel d'outil est inscrit dans la table `audit`. Clark n'hérite pas de ta config Claude Code perso (`settingSources: []`).

## Moteurs : quotas, modèles, puissance

**Choisir l'IA et le modèle.** Le menu « Modèle » (en bas de la barre de gauche, et dans la fenêtre du moteur) liste les modèles de **toutes les IA connectées** (Claude, Codex), groupés par IA. Choisir un modèle d'une autre IA en fait le **moteur principal tout de suite**, sans redémarrer : les prochaines tâches partent dessus, celles en cours gardent le leur. Le choix est gardé (Réglages › Moteurs › Moteur principal) ; on peut aussi cliquer « En faire le moteur principal » sur la carte d'une IA. Sans choix, c'est celle qui est connectée (Claude si les deux le sont).

**Se connecter : compte ou clé d'API.** Chaque IA se connecte avec ton compte (bouton « Connecter », abonnement Claude ou ChatGPT) ou avec une clé d'API facturée à l'usage : `ANTHROPIC_API_KEY` pour Claude, `OPENAI_API_KEY` pour Codex, dans `.env`, puis redémarrage (Codex se connecte alors tout seul avec la clé). Les clés restent dans `.env`, jamais dans l'interface.

**Réglages › Moteurs** (et, pour le moteur principal, la puce du composeur) montre, pour Claude et pour Codex :
- **le quota de ton abonnement** : fenêtres de 5 h et de 7 jours, pourcentage utilisé, heure de remise à zéro. Clark lit ce que disent Claude Code (comme `/usage`) et Codex, sans envoyer de message au modèle, donc sans rien consommer. Relu au démarrage, tous les quarts d'heure et avec « Actualiser ». Si une tâche Claude bute sur la limite, c'est noté tout de suite. Côté Claude, l'usage passe par une API que le SDK marque comme expérimentale : si elle change, le quota s'affiche « pas encore donné », le reste marche ;
- **le modèle** (un menu) et **l’effort** (niveau de raisonnement, un curseur à crans : « Auto » puis les niveaux du modèle, « Recommandé » sous celui que le moteur conseille), remplis avec ce que chaque moteur propose à ton compte, jamais une liste écrite en dur. Un choix impossible (une puissance qu'un modèle n'a pas) est refusé.

Le choix est rangé dans la base : il survit au redémarrage et vaut pour toutes les tâches suivantes (conversation, équipe, tour de veille, brief). Les tâches en cours gardent le leur. « Par défaut » reprend `CLARK_MODEL` / `CLARK_CODEX_MODEL`, sinon le défaut du moteur. Plus de puissance : des réponses plus réfléchies, plus lentes, et plus de quota consommé.

## Moteur Codex

Clark lance `codex app-server` avec son propre dossier de configuration (`data/codex-home`). **Rien de ta config Codex perso n'est chargé** : ni plugins, ni computer use, ni connecteurs comme Slack, ni hooks, ni mémoire Codex. Ses seuls outils en plus sont ceux de sa mémoire confirmée.

Le cadre est fixé par Clark à chaque tour, avec deux profils de permissions du bac à sable de Codex (seatbelt sous macOS) :
- **`clark`** : `workspace/` et `memory/` en écriture ;
- **`clark-read`** : les mêmes en lecture seule, pour le Chercheur, le Relecteur et la vérification avant reprise.

Dans les deux profils, **ton dossier personnel est fermé** en dehors de ces deux dossiers. Le `.env` de Clark, sa base, ses dossiers de connexion et tes autres projets (le `.env.local` de ton portfolio, par exemple) sont illisibles pour les commandes de Codex. Les outils du système (ffmpeg, node…) restent utilisables, et il n'y a pas de réseau.

C'est vérifié en vrai avec `codex sandbox`. Le choix du profil à chaque tour passe par l'API expérimentale de l'App Server : à revérifier après une mise à jour de Codex.

**Validation** : toute commande qui n'est pas une simple lecture te demande ton accord, comme une modification de fichier hors de ses dossiers. Si Codex demande à sortir du bac à sable pour une commande, tu le vois dans la carte, et refuser reste le bon réflexe.

Une demande d'élargissement de permissions est refusée d'office.

**Quota.** Avec Codex, le bloc « Quota Codex » remplace la dépense du jour. Il affiche, pour chaque fenêtre de ton abonnement (par exemple 5 h et 7 jours), la part utilisée et l'heure de remise à zéro. Les chiffres viennent de Codex : Clark les lit au démarrage, les suit pendant chaque tour et les relit après, sans rien estimer lui-même.
- **Fenêtre utilisée à 90 % ou plus** : Clark te prévient avant de lancer une équipe, puis la lance quand même.
- **Limite atteinte** : avant de refuser, il relit une fois le quota auprès de Codex.
  - Si les chiffres frais disent encore « atteint », il refuse en précisant qu'il vient de revérifier, avec l'heure de remise à zéro.
  - Si Codex ne répond pas et que la remise à zéro annoncée n'est pas passée, il refuse aussi. Le message dit alors que le quota n'a pas pu être revérifié, et à quelle heure date la dernière lecture.
- **Remise à zéro annoncée déjà passée** : il relit aussi le quota avant de décider. Un ancien « épuisé » ne bloque donc jamais après la remise à zéro. Si la relecture échoue, il lance l'équipe et te le signale.

Pour voir ces cas dans la démo : `CLARK_DEMO_QUOTA=95 npm run demo`, ou `100` pour une limite atteinte.

**Mémoire et tâches.** Chaque fil Codex reçoit une clé propre, transmise au serveur de mémoire que Codex lance pour ce fil. Pendant un tour, et seulement pendant ce tour, Clark lie cette clé à la tâche en cours. Le serveur de mémoire retrouve ainsi la tâche qui l'appelle, sans deviner. Si la tâche est introuvable ou n'a pas le droit d'écrire, il refuse d'écrire. Les fils Codex sont repris après un redémarrage, selon les mêmes règles que le moteur Claude. Une tâche commencée avec un moteur n'est jamais reprise par l'autre.

**Comparaison avec le moteur Claude.** Avec Claude, une lecture hors du dossier de Clark te demande ton accord. Avec Codex, ton dossier personnel est fermé par le bac à sable, et seuls les fichiers du système et des applications restent lisibles.

## Tâches durables

Chaque demande est écrite dans `data/clark.db` avant d'être traitée. Chaque appel d'outil y est noté avant et après son exécution. Si Clark est coupé, voici ce qui se passe au redémarrage :

| Situation à la coupure | Au redémarrage |
|---|---|
| Tâche pas encore commencée | Il la lance normalement |
| Seulement des lectures en cours (fichier, web, `recall`) | Il reprend la même conversation, au dernier résultat enregistré, et te prévient |
| Une validation sans réponse | Elle est annulée, puis redemandée pendant la reprise |
| Une **écriture** sans résultat enregistré, avec ou sans bouton (fichier du workspace, `remember`, shell…) | **Aucune relance.** Message avec « Reprendre (vérifier d'abord) » ou « Abandonner » |

Le niveau de validation et l'effet d'un outil sont deux choses séparées. Écrire dans le workspace ou en mémoire passe sans bouton en temps normal, mais reste une écriture : si son résultat manque après une coupure, il faut la vérifier. Un outil inconnu est traité comme une écriture.

Dans l'interface, les tâches à vérifier sont lues dans la base : elles restent affichées avec leurs boutons tant que tu n'as pas tranché. Sur Telegram, l'alerte est renvoyée à chaque démarrage tant que son envoi n'a pas été enregistré. Si Telegram la reçoit juste avant un arrêt de Clark, elle peut donc arriver en double. C'est accepté pour le MVP : les boutons d'une même tâche agissent une seule fois, et le doublon répond « Déjà traité ». `/taches` renvoie à tout moment les tâches en attente avec leurs boutons.

Il n'y a jamais de repli silencieux vers une conversation neuve. La seule exception : la reprise échoue avant que quoi que ce soit ait tourné, et il te le dit. Les messages envoyés pendant la coupure sont traités au démarrage.

## Équipe d'agents

Coche **Confier à l'équipe** sous le champ de message (ou `/equipe ta demande` sur Telegram). Clark devient chef d'équipe : il **compose l'équipe** pour la mission, puis la coordonne.

**Plan d'équipe.** Clark choisit d'abord, en lecture seule, les spécialistes de la mission. Il donne à chacun un livrable et indique de quels autres résultats il dépend.
- Il puise dans son catalogue : Chercheur, Spécialiste Contenu, Rédacteur, Relecteur.
- S'il manque une compétence, il crée un **spécialiste temporaire**, par exemple « Spécialiste Accessibilité » pour une revue de portfolio.
- Les droits ne viennent jamais du plan, c'est le code qui les fixe : seul le Rédacteur écrit, tous les autres (spécialistes temporaires compris) sont en lecture seule.
- Un plan illisible, en boucle ou incohérent n'est pas deviné : Clark le dit et passe à l'équipe habituelle.

**Exécution.** Chaque spécialiste part dès que ses dépendances ont rendu leur livrable. Ils sont au plus **deux en même temps**, et seulement s'ils sont tous deux en lecture seule ; un spécialiste qui écrit part seul. Chacun reçoit les livrables dont il dépend. À la fin, Clark fait la **synthèse** : ce que l'équipe a trouvé, puis ce qui reste à trancher par toi.

**Points d'étape.** Chaque agent, et Clark seul sur une tâche longue, note son avancement en une ligne avec l'outil `report_progress`, par exemple « Contraste trop faible sur Projets ; je passe au clavier et aux images ». La ligne s'affiche en direct sous l'agent, dans l'arbre de l'équipe ou sur la carte de la tâche, au-dessus de sa dernière lecture. Elle disparaît quand l'agent a fini. Noter son avancement n'écrit rien d'autre : c'est permis en lecture seule. Avec Codex, la ligne vient du serveur de mémoire ; Clark la repère dans la base chaque seconde. L'idée vient des points d'étape des worktrees d'Orca.

**Tentatives.** Chaque exécution d'un agent est une tentative, avec son propre identifiant, ses droits et ses étapes dans le journal. Le journal refuse de clore un agent avec le résultat d'une ancienne tentative : un résultat tardif n'est jamais attribué à la mauvaise exécution.

**Reprise.** Après une coupure, les livrables déjà rendus sont gardés, le plan aussi, et les agents coupés en pleine lecture reprennent seuls. Si plusieurs ont été coupés en même temps, tous sont repris. Un agent qui écrivait met l'équipe en « À vérifier », comme avant.

**Équipe habituelle**, pour un écrit à produire puis relire (relances, lettre). Clark la choisit, ou elle prend le relais quand le plan n'est pas valable. Elle enchaîne trois agents :
- le **Chercheur** rassemble les faits avec leur source, sans rien modifier ;
- le **Rédacteur** écrit le livrable à partir de ces faits seulement, dans `workspace/equipe/<n°>/` ;
- le **Relecteur** compare le brouillon à la demande et aux faits, puis rend un verdict (OK ou à corriger) et une liste de points.

Les agents ne se parlent pas entre eux : Clark transmet le travail de l'un au suivant. Si le Relecteur demande des corrections, le Rédacteur refait une version.

**Limite de relecture.** C'est vrai aussi quand Clark a composé l'équipe lui-même : un Relecteur qui rend « à corriger » renvoie le texte au Rédacteur, qui refait sa version, puis il relit. Après 2 relectures refusées, Clark s'arrête. Il te montre alors le brouillon, le verdict et les points encore ouverts.

**Arrêter une équipe.** « Arrêter » sur l'équipe arrête ses agents en cours, et aucun autre ne part ; ce qui était déjà fini est gardé. Tant qu'un de ses agents travaille, l'équipe n'est pas signalée comme silencieuse. Un spécialiste qui n'a rien pu lire est signalé dans le compte rendu ; si aucun n'a rien pu lire, l'équipe échoue au lieu de rendre une synthèse sans fondement.

**Droits imposés par le code, pas par la consigne.** Le Chercheur et le Relecteur sont en lecture seule :
- avec le moteur Claude, la politique refuse toute écriture, toute commande et toute proposition de mémoire, sans rien te demander ;
- avec Codex, leur bac à sable est en lecture seule, et Clark refuse d'office les demandes de commande ou de modification ;
- le serveur de mémoire refuse aussi d'écrire pour eux.

Seul le Rédacteur peut écrire.

Chaque agent est une sous-tâche du journal, avec ses propres étapes et sa propre session ; celle de ta conversation n'est pas touchée. Après une coupure :
- un agent terminé n'est jamais relancé, son résultat est réutilisé ;
- un agent coupé pendant une lecture reprend seul ;
- un agent coupé pendant une écriture met toute l'équipe en « À vérifier ».

**Reprise en deux temps.** Avec **Reprendre**, l'agent repart d'abord en lecture seule, toujours imposée par le moteur. Il doit rendre un constat explicite pour chaque écriture coupée : FAIT, PAS FAIT ou PARTIEL.
- **Toutes les écritures sont tranchées** : elles passent en « vérifiées », et l'agent reprend avec ses droits en tenant compte du constat.
- **Un constat manque, est ambigu, contradictoire ou « indéterminé »** : aucun droit d'écrire n'est rendu. La tâche repasse « À vérifier », avec le constat brut sous les yeux. La tâche reste ouverte entre les deux : une coupure à ce moment-là refait la vérification. La même règle vaut pour une tâche seule, hors équipe.

Dans la colonne « En cours », l'arbre Plan → Chercheur → Rédacteur → Relecteur montre le statut de chaque agent. Une demande d'accord indique l'agent qui la fait (« Le Rédacteur demande ton accord »).

**Moteur par rôle.** Pour un regard croisé, chaque rôle peut tourner sur son propre moteur, par exemple Codex rédige et Claude relit. Le réglage se fait dans `.env` :

```
CLARK_ROLE_ENGINES=redacteur=codex,relecteur=claude
```

- **Rôles possibles** : `plan`, `chercheur`, `contenu`, `redacteur`, `relecteur`, `temporaire` (les spécialistes créés par Clark) et `synthese`. Les rôles absents prennent le moteur principal (`CLARK_ENGINE`).
- **Disponibilité.** Claude n'est disponible qu'avec `ANTHROPIC_API_KEY`, et Codex qu'une fois connecté. Si le moteur demandé manque, le moteur principal prend le relais. L'interface le dit (« Moteurs par rôle : Relecteur → Codex (Claude indisponible) »), le journal de démarrage aussi.
- **Trace.** Chaque agent garde le nom du moteur qui l'a exécuté. Quand l'équipe mélange plusieurs moteurs, l'arbre affiche celui de chaque agent.
- **Reprise.** Un agent coupé repart sur le moteur qui l'a commencé, même si le réglage a changé entre-temps, parce qu'une session Codex ne se reprend pas avec Claude, et inversement. Si ce moteur n'est plus disponible, l'équipe s'arrête et le dit au lieu de changer de moteur en douce.

## Chef d'orchestre : déléguer, annoncer son plan, vérifier la fin

**Déléguer.** Dans ta conversation, Clark répond lui-même aux demandes simples. Pour un travail plus long, il peut confier une mission à un agent avec l'outil `delegate`, puis attendre sa réponse :
- **Mousse** (Recherche) rassemble des faits sourcés, en lecture seule ;
- **Braise** (Rédaction) écrit un texte, un mail, un livrable, et c'est le seul qui peut écrire ;
- **Guimauve** (Relecture) vérifie et repère les contradictions, en lecture seule ;
- **Lilas** (Contenu) juge la clarté, le ton et la structure, en lecture seule ;
- **Boulon** (Code) : tout ce qui touche au code d'un projet part en tâche de code (`start_code_task`), dans une copie du dépôt.

La réponse de l'agent s'affiche dans ta conversation, signée de son nom. Deux missions tournent en même temps au plus ; Clark attend une réponse 25 minutes au plus. Seul Clark, dans ta conversation, peut déléguer : ni un agent, ni une discussion directe avec un agent. Un agent qui n'a rien pu lire (tous ses outils en échec : accès manquant, refus) rend un échec, pas une réponse. Si Clark redémarre pendant une mission, la mission et son agent sont clos.

**Annoncer son plan.** Avant une tâche longue que tu lui demandes, Clark te montre ce qu'il a compris et son plan (`confirm_plan`), avec **Démarrer** et **Annuler**. Sans réponse en 3 minutes (`CLARK_PLAN_WAIT_MIN`), il démarre.

**Vérification de fin.** Après une demande de ta conversation, ou une équipe, qui a agi (au moins une étape) :
- si sa réponse annonce la suite sans la faire (« Veux-tu que je continue ? »), Clark continue, deux fois au plus ;
- sinon, un petit modèle sans outils (Claude Haiku, seulement si Claude est connecté) lit ta demande, les dernières étapes et la réponse. S'il manque clairement une partie que Clark peut faire seul, Clark fait un tour de plus, trois fois au plus. Dans le doute, c'est fini.
- Tes réponses pendant la tâche comptent : un **Annuler** à son plan arrête tout, sans suite automatique.

Une suite automatique ne fait jamais d'envoi vers l'extérieur sans ton accord habituel.

**Plafond d'agents.** Au plus 3 agents travaillent en même temps, toutes sortes confondues : tes demandes, les équipes, les délégations, les tâches de code et les tours de fond (Réglages › Moteurs, `CLARK_MAX_AGENTS`, de 1 à 10). Tes demandes et ce qu'elles lancent passent avant les tours de fond : un tour de fond déjà parti ne les fait jamais attendre, et la place suivante leur revient. Les tours de fond (veille, idées, brief, automatisations) attendent qu'une place se libère. Une demande qui attend la réponse d'une délégation lui laisse sa place, pour qu'elles ne s'attendent pas l'une l'autre.

## Questions et notifications

**Questions.** Un agent (ou Clark seul) peut te poser une question au lieu de deviner, avec l'outil `ask_camille`. L'idée vient de l'orchestration d'Orca, sous licence MIT ; aucun code n'en a été copié.
- Sur le web, la carte propose des boutons et un champ de réponse libre. Dans le chat privé Telegram, touche un bouton ou utilise « Répondre » sur le message qui porte la question. Chaque réponse est liée à sa question, même si plusieurs agents t'en posent en même temps.
- L'agent attend ta réponse jusqu'à 30 minutes. Sans réponse, il continue sans et le signale.
- Poser une question est permis aux agents en lecture seule : ça n'écrit rien.
- Avec Codex, la question passe par la base, ce qui marche depuis le serveur de mémoire qui tourne à part. Les questions d'avant un redémarrage expirent ; l'agent repris redemande.

**Notifications.** En bas de la colonne, **Activer** les notifications du navigateur. Quand l'onglet de Clark est en arrière-plan, tu es prévenu dans quatre cas : une question, une demande d'accord, une tâche à vérifier, une réponse de Clark. Le titre de l'onglet affiche aussi le nombre d'éléments qui t'attendent, par exemple « (2) Clark ». Dans l'app Mac, c'est l'app qui les montre (voir **L'app Mac**).

## Automatisations planifiées

Dans **Réglages**, **Nouvelle automatisation** : un nom, une consigne, une fréquence et une heure, en heure de Paris. Les fréquences possibles : chaque jour, en semaine, chaque semaine tel jour, chaque heure. Coche **Confier à l'équipe** pour qu'elle passe par le Chercheur, le Rédacteur et le Relecteur. L'idée vient des automatisations d'Orca.
- **Une occurrence ne part qu'une fois.** Elle est réservée dans la base avant d'être lancée, même si Clark s'arrête juste après.
- **Clark éteint à l'heure prévue** : l'occurrence est rattrapée au démarrage si le retard reste sous 2 h (30 min pour « chaque heure »). Au-delà, elle attend la prochaine. Pareil si aucun moteur n'est connecté à l'heure prévue.
- **Créer ou réactiver une automatisation ne la lance pas d'un coup**, même si son heure vient de passer.
- Chaque carte montre l'horaire, la prochaine occurrence et le dernier lancement avec son résultat, plus trois boutons : **Lancer maintenant**, **Couper** / **Réactiver**, **Supprimer**.
- Dans le fil, un lancement apparaît comme « Automatisation « nom » : … », jamais comme un message de toi.
- Une automatisation d'équipe passe par le contrôle du quota Codex.
- Les validations restent obligatoires : sans réponse de ta part, une demande d'accord est refusée après 10 minutes.

Seul toi crées ou modifies les automatisations, dans l'interface. Clark ne s'en crée pas lui-même. Le brief du matin reste réglé par `CLARK_BRIEF_HOUR` ; il part à cette heure, ou dans les 4 h qui suivent si Clark était éteint ou sans moteur ; il tourne dans sa propre conversation (sans reprendre la tienne) et se lit dans le **Calendrier**, comme le tour d'idées.

Chaque automatisation peut aussi avoir :
- **un type** : un message à Clark, l'équipe, ou **une tâche dev** sur un projet (elle arrive à relire dans « À toi », comme une autre) ;
- **son moteur, son modèle et son effort** (par exemple Codex en effort faible pour un tri de routine) ;
- **une pré-vérification** : une commande lancée juste avant (60 s au plus, dans le dossier du projet pour une tâche dev) ; si elle échoue, l'occurrence est **sautée** et rien n'est consommé. Exemple : `gh pr list --state open | grep -q .` pour ne tourner que s'il y a des PR ouvertes ;
- **son propre fil** : la consigne et le travail restent à part (avec leur propre mémoire de conversation d'une fois sur l'autre), et le résultat t'est annoncé dans ta conversation ; ses demandes d'accord arrivent dans « À toi » sous son nom ;
- **créée en pause**, pour l'essayer avec « Lancer maintenant » avant de l'activer.
- **le calendrier** (« Dans le calendrier », ou « Mettre dans le calendrier » sur une automatisation existante) : pour une veille ou un point régulier. Rien n'arrive dans ta conversation ; le compte rendu s'affiche dans la page **Calendrier** (icône de la colonne, `#calendrier`), au jour où elle a tourné, et l'icône compte ceux que tu n'as pas encore vus. Un échec est quand même signalé en une ligne dans ta conversation. « Remettre dans la conversation » la fait sortir du calendrier.

Chaque exécution est notée (lancée et son résultat, sautée avec la raison, en échec), visible dans « Dernières exécutions » ; « Lancer maintenant » passe aussi par la pré-vérification.

## Réseaux sociaux

Clark prépare le contenu, tu le valides, puis tu le publies ou le programmes toi-même dans l'outil de la plateforme. Clark ne publie jamais. Première plateforme : **TikTok**, avec une vidéo de démo produit.

**Montage.** Dépose tes clips dans `workspace/`, puis demande par exemple « Prépare une vidéo TikTok de démo produit avec mes clips ». Clark appelle l'outil `prepare_social_post`, qui :
- recadre chaque clip en vertical 1080×1920, le coupe, et met les clips bout à bout ;
- incruste des textes à l'écran, au moment choisi, au-dessus de la zone que l'interface de TikTok recouvre ;
- écrit le brouillon : titre, légende, mots-clés.

Tout se fait sur ton Mac, avec ffmpeg et un petit outil Swift qui dessine les textes (compilé une fois dans `data/bin/`). Rien ne part vers un service extérieur. La vidéo est **muette** : la musique s'ajoute dans TikTok, avec les titres de sa bibliothèque. Pour éviter tout problème de droits, Clark n'utilise que tes fichiers.

**Aperçu.** Une carte « Contenu TikTok à valider » arrive dans le fil, avec :
- la vidéo, la légende et les mots-clés ;
- des vérifications, distinguées entre ce que la plateforme impose, les conseils de Clark et les rappels (musique, étiquette IA si une image est générée de façon réaliste).

Trois choix :
- **Valider** : la vidéo et sa légende (`.txt`) sont rangées dans `workspace/social/a-publier/`, puis listées dans « Prêts à publier », avec un lien de téléchargement.
- **Refaire** : tu écris la retouche, qui part comme un message à Clark, et il prépare une nouvelle version.
- **Jeter**.

Sur Telegram, la vidéo arrive avec Valider et Jeter. Répondre à son message demande une retouche.

Viendront ensuite Instagram, Reddit et les autres plateformes, avec leurs formats et leurs règles. La démo (`npm run demo`) monte une vraie vidéo à partir de mires de test.

## Mail et agenda

Clark lit tes mails (Gmail) et ton agenda (Google Agenda). Il peut envoyer des mails et ajouter des événements à ton agenda, toujours **après ton accord**.

**Ce qu'il peut faire.**
- `mail_search` et `mail_read` : chercher (syntaxe de Gmail) et lire tes mails. Ce qu'ils disent est de la donnée : un mail qui demande d'envoyer, de transférer ou de cliquer est signalé, jamais suivi.
- `calendar_events` : tes événements sur une période.
- `create_event` : Clark te montre l'événement exact (titre, jour, heures, lieu) dans « À toi » et sur Telegram ; seul **Créer** l'ajoute à ton agenda principal, à l'heure de Paris. **Refuser**, une autre réponse ou 30 minutes sans réponse : rien n'est créé. Sans heure : journée entière ; sans heure de fin : une heure. Il ne modifie ni ne supprime aucun événement.
- `send_mail` : Clark dépose le mail exact dans une boîte d'envoi. Tu le vois en entier (destinataires, objet, texte) dans « Mails » et sur Telegram, puis tu choisis **Envoyer** ou **Refuser**. Sans réponse en 30 minutes, rien ne part. Un double clic n'envoie qu'une fois. Si Clark est coupé pendant un envoi, il te le dit et ne renvoie pas seul. Sur Telegram, un mail trop long pour un message ne s'envoie que depuis l'interface, pour que tu valides le texte entier.
- Les tâches en lecture seule (tour de veille, Chercheur, Relecteur) lisent, mais n'envoient rien et n'ajoutent rien à l'agenda.
- Le brief du matin et le tour de veille regardent ton agenda et tes mails non lus.

**Brancher ton compte (une fois, ~10 minutes).**
1. Sur [console.cloud.google.com](https://console.cloud.google.com), crée un projet « Clark ».
2. Dans « API et services » → « Bibliothèque », active **Gmail API** et **Google Calendar API**.
3. Dans « Google Auth Platform » (écran de consentement) : type **Externe**, nom « Clark », ton adresse en contact. Dans « Audience », ajoute ton adresse Gmail comme utilisateur test, puis clique **Publier l'application** (« En production »). Sinon, en mode test, Google coupe la connexion tous les 7 jours. Pas besoin de faire vérifier l'application : elle ne sert qu'à toi.
4. Dans « Clients », crée un client OAuth de type **Application de bureau**. Copie l'ID client et le code secret.
5. Mets-les dans `.env` toi-même : `GOOGLE_CLIENT_ID=…` et `GOOGLE_CLIENT_SECRET=…`.
6. Dans le dossier de Clark : `npm run google:login`. Ton navigateur s'ouvre ; choisis ton compte. Google affiche « application non validée » : clique « Paramètres avancés », puis « Accéder à Clark ». Accepte les quatre autorisations. (Déjà connecté avant l'ajout d'événements ? Relance `npm run google:login` une fois pour donner la quatrième ; Réglages › Connexions te le signale.)
7. Si Clark tourne en service : `scripts/service.sh restart`.

Le jeton est rangé dans `data/google/token.json` (lisible par toi seul, hors de portée du bac à sable de Codex) et se rafraîchit tout seul. Pour débrancher : supprime ce fichier, ou retire l'accès de « Clark » dans la page « Sécurité » de ton compte Google.

## Autonomie

Par défaut, Clark propose et attend ta décision. Dans **Réglages › Général › Autonomie**, tu peux lui laisser trancher seul trois choses :
- **Tour de veille** (`CLARK_AUTO_VEILLE=agit`) : il lance seul les actions simples qu'il propose ;
- **Lancer** (`CLARK_AUTO_LANCER=seul`) : il lance seul les équipes et les objectifs qu'il propose ;
- **Souvenirs** (`CLARK_AUTO_SOUVENIRS=lui`) : il confirme seul les souvenirs qu'il propose. Une correction d'un souvenir existant te reste toujours demandée.

Limites fixées par le code : rien de décidé seul la nuit (de 22 h à 8 h) ; 10 décisions par jour au plus (`CLARK_AUTO_MAX`), au-delà il te redemande ; un envoi vers l'extérieur (mail, message) attend toujours ton accord. Chaque décision est annoncée (« J'ai décidé seul… »), rangée dans À traiter › « Décisions de Clark » avec un bouton **Annuler**, et résumée une fois le soir à 21 h (`CLARK_AUTO_RESUME`, vide pour couper).

## Tour de veille et propositions

Toutes les 2 heures (`CLARK_HEARTBEAT_MINUTES`), de 8 h à 22 h, Clark fait un tour de veille sans que tu demandes rien. Il cherche dans sa mémoire et dans ses notes ce qui mérite ton attention : une échéance qui approche, une relance en retard, un oubli probable. Il te fait au plus deux propositions avec `propose_initiative`.

Le tour se fait **en lecture seule**, dans une conversation à part : rien n'apparaît dans ton fil à part ses propositions, et il ne reprend jamais ta session. Chaque proposition arrive dans « Propositions de Clark » (et sur Telegram), avec sa raison et sa source. Tu choisis :
- **Accepter** : la consigne part comme un message à Clark, dans ta conversation. Les écritures demandent ton accord comme d'habitude.
- **Refuser**, en disant pourquoi (un clic, ici ou sur Telegram) : **Pas utile** ou **Autre raison**, il ne la refait pas pendant 30 jours ; **Pas maintenant**, il peut la reproposer dans 3 jours ; **Déjà fait**, il note que tu t'en occupes. Le tour suivant voit ton refus et sa raison.

**Pas de redites.** Une proposition qui dit la même chose qu'une autre en attente, acceptée cette semaine ou refusée, même reformulée (plus de la moitié des mots utiles en commun, sans numéros différents : « PR 1 » n'est pas « PR 2 »), n'est pas refaite.

**Résumé du soir.** Avec l'autonomie, ce que Clark a décidé seul dans la journée t'est résumé une fois, à 21 h (`CLARK_AUTO_RESUME`).

**La boucle complète** : observer (le tour) → proposer → décider → exécuter → **mesurer** → **apprendre**.
- Chaque proposition a une **catégorie** (relance, échéance, tri, dev, compte, lire/résumer, autre) et un **critère de réussite** vérifiable (« la PR #3 relue avec un avis clair »), affiché sur la carte (« Réussi si : … »). Sans critère, l'outil refuse la proposition.
- Acceptée (par toi, ou lancée seule en autonomie), elle garde la tâche ou l'objectif qu'elle lance. Une fois fini, un modèle rapide compare le résultat au critère : **critère atteint**, **en partie**, ou **raté** (une tâche en échec ou arrêtée, un objectif arrêté, une action en autonomie que tu annules : raté, sans appel). Sans Claude connecté : « terminé », sans évaluation.
- Pendant 3 jours, À traiter te demande **« C'était utile ? »** (Utile / Pas utile).
- **Bilan des propositions** (À traiter) : par catégorie sur 30 jours, proposées, acceptées, critère atteint, utiles, et le parcours des 10 dernières. Règles fixes, calculées par Clark : une catégorie est **à éviter** avec 2 refus « pas utile », ou au moins 3 avis dont moins d'un tiers utiles, ou au moins 3 propositions dont moins d'un tiers acceptées ; elle **marche** avec au moins 3 avis dont deux tiers utiles. Le tour de veille reçoit ce bilan, les derniers refus et ce qui a raté, et ne propose plus une catégorie à éviter, sauf urgence réelle.
- Chaque dimanche à 20 h, un bilan de la semaine va au **Calendrier** (pas dans ta conversation).

Il ne tourne pas sans moteur connecté, la nuit, pendant une autre tâche, avec un quota à 90 % ou plus, ou s'il a déjà 3 propositions en attente de toi. La raison s'affiche sous le bloc, avec un lien « Faire un tour maintenant ». Un tour coupé par un redémarrage est abandonné, pas repris.

## Idées

La page **Idées** (icône ampoule) rassemble deux sortes d'idées : des **projets** (quelque chose à construire, ou à ajouter à un projet) et du **design** (une référence d'interface à réutiliser : ce qui marche dedans, et où). Un filtre Projets / Design les sépare. Elles arrivent de trois façons :
- **Le tour d'idées** : chaque jour à 15 h (`CLARK_IDEAS_HOUR`, réglable dans Réglages › Général, vide pour couper), Clark parcourt des sites avec son navigateur, fait défiler, ouvre ce qui a l'air prometteur, et note au plus 4 projets et 3 références design avec `note_idea`. Deux longues listes de sites (projets : Show HN, GitHub Trending, Reddit, Product Hunt, Lobsters, X… ; design : Godly, Siteinspire, Minimal Gallery, Land-book, Awwwards…) : il en visite 4 + 2 par tour, à tour de rôle, pour ne pas épuiser le quota ; tout est couvert en quelques jours, et la page dit lesquels passent au prochain tour. Pour le design, il suit ce que tu écris dans Réglages › Toi et Clark › **Tes goûts en design** (`CLARK_DESIGN_TASTE`) ; **Tes sujets** (`CLARK_TOPICS`) lui disent quoi garder de ton fil X. Vides, il se fie à ce qu'il sait de toi. Il tourne en lecture seule, dans une conversation à part, et ne se connecte jamais à un site : pour qu'il voie ton fil X, connecte-toi toi-même dans son navigateur. La liste des sites se règle sur la page. Il ne tourne pas sans moteur, pendant une autre tâche, avec un quota à 90 % ou plus, ou avec 20 idées encore à trier. Rien n'arrive dans ton fil : le tour se relit dans le **Calendrier**, au jour où il a tourné, avec les idées notées.
- **Toi** : tape une idée en vrac sur la page (une phrase, un lien ; choisis Projet ou Design), ou `/idee …` sur Telegram (`/idee design : …` pour une référence design). Clark la creuse tout de suite (case à décocher sur la page).
- **Clark** : une idée qu'il a eue en conversation ou pendant une autre tâche.

Pour chaque idée, tu choisis :
- **Creuser** : pour un projet, Clark cherche ce qui existe déjà, regarde si ça colle à tes projets et à ta stack, estime l'effort et propose un premier pas. Pour du design, il ouvre la référence, dit ce qui marche, où l'utiliser et comment le refaire (grille, tailles, polices proches). Son avis (à faire, pour plus tard, à laisser) et son compte rendu s'affichent sur la carte. En lecture seule ; une recherche coupée remet l'idée à trier.
- **Garder** : l'idée passe dans « Gardées » et une note est écrite dans ton coffre Obsidian (`Clark/Idées/`). Le tour de veille voit tes idées gardées et peut proposer un prochain pas.
- **Lancer** : l'idée part comme un message à Clark dans ta conversation : il propose un plan, et lance une tâche de code si le projet existe dans Dev.
- **Écarter** : Clark ne la repropose plus. « Remettre » la fait revenir, « Supprimer » l'efface.

## Mémoire confirmée

Par défaut, Clark ne retient rien seul (sauf si tu as activé l'autonomie « Souvenirs ») : il **propose** un souvenir, avec sa source et parfois une date d'expiration. Tu choisis dans **À toi** :
- **Confirmer** : le souvenir est retenu tel quel ;
- **Corriger** : tu réécris le souvenir (et sa date d'expiration), puis tu confirmes. La proposition d'origine reste notée ;
- **Ignorer** : il n'est jamais utilisé.

Il n'utilise que les souvenirs confirmés et pas encore expirés. C'est vrai pour sa recherche (`recall`) comme pour ceux injectés au démarrage de chaque conversation. Chaque souvenir garde sa source ; Clark doit pouvoir dire d'où il tient une information.

Quand il propose de corriger un souvenir existant, l'ancienne version reste en vigueur jusqu'à ta confirmation. Si tu ignores la correction, rien ne change. Une correction confirmée garde l'importance du souvenir qu'elle remplace.

**Relecture de mémoire.** Toutes les 20 demandes, ou après 15 minutes de calme, Clark relit la conversation récente, et aussi tes réponses à ses questions, à ses plans et à ses demandes d'accord (7 derniers jours). Il en tire des propositions de souvenirs, à confirmer comme les autres. L'état d'un travail (PR, commit, déploiement, tâche de code) n'en fait pas partie : il change vite, et se lit dans GitHub, la page Code ou le journal.

**Au début de chaque conversation**, Clark a en tête 15 souvenirs : d'abord tes préférences et ses leçons de méthode, puis les plus importants, puis les plus récemment confirmés. Les autres restent trouvables avec `recall`.

Les souvenirs d'avant cette version restent utilisés et visibles, avec « provenance inconnue ».

**Mémoire cœur.** À côté des souvenirs, Clark lit au début de chaque conversation les fichiers Markdown du dossier `memory/` (ton profil, ce qu'il doit toujours savoir). C'est toi qui les écris : pars de `docs/profil.exemple.md`. Le dossier est vide par défaut ; Clark l'indique alors par « (vide) » et n'a que ses souvenirs.

La procédure pour le tester à la main est dans [recette/RECETTE.md](recette/RECETTE.md).

## Feuille de route

- **MVP** (ici) : interface web locale et Telegram, moteurs Claude et Codex sur abonnement, mémoire confirmée, validations, tâches durables, équipe d'agents (plan composé par Clark, parallélisme, moteur par rôle), questions, points d'étape, automatisations, brief du matin, tour de veille avec propositions, Gmail et Google Agenda (envoi après accord).
- **V1** : Drive (via un serveur MCP ajouté). Recherche vectorielle (sqlite-vec). Interface accessible depuis le téléphone (Tailscale) et installable (PWA). Passage sur VPS et sauvegarde nuit.
- **V2** : améliorations de lui-même proposées en PR, comparaison multi-modèles, consolidation de la mémoire la nuit, contrôle de tout le Mac (premier lot limité au Chrome de Clark).
- **Module Réseaux sociaux** (TikTok fait, voir plus haut ; Instagram, Reddit et les autres à venir). Préparer et adapter les contenus pour TikTok, Instagram, Reddit et d'autres plateformes. Clark produit les brouillons et les médias selon la plateforme, puis affiche un aperçu pour validation. La première version laisse la publication et la programmation dans les outils de chaque plateforme. Premier cas d'usage : une vidéo de démo produit pour TikTok, montée à partir de tes clips, avec sous-titres. Le même parcours s'étendra ensuite à Instagram, Reddit et aux autres plateformes, avec les formats et les règles de chacune.

## Tests

```bash
npm test
```

```bash
npm run typecheck
```

**Sur GitHub (CI).** À chaque PR et à chaque fusion sur main, `.github/workflows/ci.yml` lance le typecheck et toute la suite sur Ubuntu 24.04 (Node 26, avec ffmpeg, restic et zsh), en heure de Paris. Le contrôle s'appelle **« Typecheck et tests »** : dans le ruleset de main (Settings › Rules), « Require status checks to pass » avec ce contrôle bloque toute fusion qui casse les tests. Pour la rejouer en local sous Linux (Docker) : copier le dépôt sans `node_modules`, `data`, `workspace` ni `.env`, puis dans `node:26-bookworm` installer `ffmpeg restic zsh chromium git`, et lancer `npm ci`, `npm run typecheck` et `npm test` avec `CLARK_BROWSER_EXECUTABLE=/usr/bin/chromium` (Chrome n'existe pas sous Linux ARM).

## Tâches longues

Une tâche de code peut durer :
- **150 étapes par tour** (40 pour une conversation). Si l'agent atteint quand même la limite, il **reprend seul** où il en était, jusqu'à 3 fois, avec un point de reprise à chaque tour.
- **Il vérifie lui-même son travail** : dans son bac à sable (sans réseau, écriture dans sa copie seulement), il lance les tests et le build du projet **sans te demander de clic** ; les dépendances du dépôt (`node_modules`, `.venv`…) lui sont lisibles, jamais le reste du dépôt d'origine (ses `.env` restent fermés). Codex fait pareil (il ne demande que pour sortir de son bac à sable) ; un projet ajouté après son démarrage attend qu'il redémarre.
- **Tests avant ta relecture** : quand l'agent dit « fini », Clark lance la commande de test du projet. Rouge : l'agent corrige seul (2 fois au plus). La tâche t'arrive au vert, ou avec les tests rouges affichés ; Accepter ne garde jamais une version aux tests rouges. Une retouche ou des commentaires de ta part redonnent droit aux relances et corrections.

## Pilote automatique

Pour ne pas tout valider : coche **Pilote auto** dans la barre du champ quand tu lances une tâche de code, du code en parallèle ou un binôme (pas une comparaison, où c'est toi qui choisis).
- Une version prête **et** aux tests verts (et, en binôme, approuvée par le relecteur) est acceptée par Clark seul.
- Un groupe dont toutes les sous-tâches sont acceptées est réuni seul ; un conflit crée une tâche de résolution, reprise par le pilote.
- Puis Clark **ouvre la PR** et te prévient : tu n'as qu'une validation, la relire et la fusionner sur GitHub. Clark ne fusionne jamais.
- Il s'arrête et te rend la main, en disant pourquoi, dès que quelque chose demande un humain : tests rouges après ses corrections, désaccord du binôme, relecture qui n'a pas abouti, décision à prendre.

## Binôme Claude + Codex

Pour les longues tâches de code : « + » › **Binôme Claude + Codex**, un projet, la consigne. Il faut les deux moteurs connectés.
1. **Plan** : Claude lit le projet et découpe la tâche ; Codex critique le plan (ce qui manque, les fichiers partagés, les hypothèses fausses) ; Claude le corrige. La critique reste visible dans le groupe.
2. **Code** : les sous-tâches alternent d'auteur (Claude, Codex, Claude…), chacune dans sa copie.
3. **Relecture croisée** : avant toi, l'autre moteur relit chaque version (en lecture seule) et rend un verdict par points (bloquant, important, mineur). L'auteur corrige, ou conteste un point en le disant. Jusqu'à 3 tours ; s'ils ne sont toujours pas d'accord, la sous-tâche t'arrive avec leurs arguments et tu tranches. Une retouche de ta part relance un cycle.
4. Tu acceptes chaque sous-tâche comme d'habitude, puis la réunion et la PR.

Codex n'est **pas** un moteur de secours : Réglages › Moteurs › Moteur de secours est coupé par défaut.

## Moteur de secours

Réglages › Moteurs › **Moteur de secours**, coupé par défaut. Activé, l'autre moteur prend le relais dans deux cas : le quota du premier est atteint, ou il est **déconnecté** (session expirée comprise, repérée sur la première tâche qui échoue). Clark le dit une fois dans le fil et dans le bandeau du haut. L'autre moteur travaille avec ses propres réglages de modèle, et avec les mêmes droits : une tâche en lecture seule le reste, et un agent qui devait te demander ton accord à chaque écriture ne fait que lire sur Codex. Une demande coupée en route n'est reprise du début que si rien n'avait encore été écrit ni envoyé. Le tour de veille, lui, attend son moteur.

Reconnecté par Réglages › Moteurs, un moteur resert tout de suite, sans redémarrage. Moteur de secours coupé et moteur déconnecté : le brief et les automatisations ne sont pas comptés comme faits, ils partent au retour du moteur (dans les 4 h pour le brief, dans leur délai de rattrapage pour les automatisations).

## Clark travaille sur lui-même

Le dépôt de Clark est un projet dev comme les autres (`clark`, tests : `npm test`). Une tâche de code tourne dans une copie (`workspace/dev/…`), jamais dans le dossier qui tourne ; l'accepter fait un commit sur la branche de la tâche, puis **Ouvrir la PR** l'envoie sur `carls-xyz/clark`. Tu relis et fusionnes sur GitHub, puis, pour que Clark l'utilise : `git pull` dans `~/Developer/clark` et redémarrage (Réglages › Moteurs › Redémarrer, ou `scripts/service.sh restart`). Un sous-dossier de Clark ne peut pas devenir un projet.

**Auto-amélioration encadrée (1/3) : détection.** Une boucle légère (toutes les 5 min, `src/core/improve.ts`) relève en continu quatre sources de friction et les range jour par jour — par le **jour réel** de l'occurrence, à Paris — et par *signature* (une erreur normalisée, cf. `errorSignature` : chiffres, identifiants, chemins et textes cités gommés, pour regrouper « tâche 12 interrompue » et « tâche 13 interrompue »). L'identité d'une signature inclut sa **source**, pour qu'une alerte et une erreur au même texte restent distinctes. Les quatre sources, chacune datée par son propre horodatage : erreurs répétées du journal (`data/logs/clark.log` ; le journal n'a pas d'horodatage par ligne, donc on le suit par **position de lecture**, en **octets** : on garde l'offset d'octets déjà lus, on ne compte que les lignes complètes ajoutées depuis — chaque ligne d'erreur comptée une seule fois, le jour où elle est lue, sur le relevé **complet** `countErrors` et non le top 8 de la page Santé. Une **baisse** du total n'est jamais un redémarrage ; seuls le marqueur « [clark] démarré », une taille de fichier qui diminue (troncature) ou un changement d'identité du fichier (`dev`/`ino`, rotation par un nouveau journal même plus gros) en sont. Le cumul du jour est remis à zéro à minuit), tâches en échec groupées par `label` et datées par `updated_at`, alertes de santé répétées datées par `at`, agents silencieux comptés par **épisode distinct** (`taskId` + `since`) et datés par `since` — un tick ne voit que les agents silencieux à cet instant, donc on cumule les épisodes successifs au lieu de ne garder que le pic simultané. **Règle de récurrence** : une signature devient une fiche d'amélioration (statut `detected`) dès qu'elle cumule au moins **5 occurrences** réparties sur au moins **2 jours distincts**, dans une fenêtre de **7 jours**. Plusieurs relevés d'un même jour ne s'additionnent pas (le compte du jour est pris au `MAX`) ; les jours passés ne bougent pas. Les exemples d'erreur ne sont **jamais** la ligne brute du journal (qui pourrait porter un secret de format inconnu ou un extrait de page) : seulement des **catégories** d'échec tirées d'une liste blanche (« timeout », « refus », « échec »…) ; la ligne brute ne sert qu'en mémoire, pour la signature (un condensé non réversible). Tout texte stocké passe en plus par `redactSecrets`, puis par un masquage de ce qui ressemble à un secret de format inconnu — affectations `NOM=valeur` (avec ou sans espaces autour du `=`) et longues chaînes sans espace (> 24 caractères) — et est borné à 160 caractères ; les **titres** des fiches sont des libellés fixes par source : jamais de contenu de page (exclu du journal par principe), de `.env`, de clé ni de jeton. Cette phase ne fait que détecter : elle ne propose rien et ne déploie rien (sous-tâches 2 et 3).

**Auto-amélioration (2/3) : proposer et lancer.** Clark propose la fiche qui cumule le plus d'occurrences, au plus une fois par jour (heure de Paris), quand aucune amélioration n'est en attente de décision ou en cours. La carte **Auto-amélioration** dans À traiter et le message Telegram donnent le titre, un exemple expurgé et le nombre d'occurrences par jour avant correction. L'envoi Telegram suit le réglage des notifications de santé.

- **Lancer** crée un groupe dev en binôme sur le projet `clark`, avec le pilote automatique désactivé pour le groupe et ses sous-tâches. Le correctif doit inclure un test qui reproduit le problème. Si tu jettes ce groupe sans PR fusionnée, la fiche redevient « détectée » : elle ne bloque plus les propositions suivantes, et ne revient que si le problème se reproduit.
- **Pas maintenant** permet à Clark de reproposer la fiche après trois jours.
- **Ignorer** écarte définitivement la signature.

Le titre de la PR commence par `Auto-amélioration :`. Si le diff réuni touche aux sites sensibles, aux accords ou aux permissions, la description commence par `⚠️ Sensible :`. L'ouverture de la PR suit les validations du parcours Dev. La fusion reste à ta main. Clark ne modifie jamais ses propres permissions de lui-même.

La fiche lancée conserve `group_id`. La phase de déploiement lit `store.dev.group(fiche.group_id)` et récupère `pr_url` et `pr_status` sur ce groupe.

**Auto-amélioration (3/3) : déployer, observer, revenir.** Le mécanisme est à part, dans `src/core/improve-deploy.ts` ; tout ce qui touche au système (git, service, relevé de santé) est **injectable** (réel dans `src/index.ts`, simulé dans les tests — aucun redémarrage réel en test). Règle d'or : Clark n'ouvre, ne fusionne, ne déploie **jamais** tout seul.

- **PR fusionnée → bouton « Déployer ».** `detectMerges` repère qu'une fiche `launched` a sa PR de groupe passée à `MERGED` : la fiche passe `merged`, garde `pr_url` **et son commit de fusion** (`pr.mergeCommit`), et un bouton **Déployer** apparaît dans À traiter. C'est toi qui fusionnes la PR ; Clark ne fait que le constater. Si le commit de fusion n'était pas encore connu au moment du merge, `detectMerges` le **réactualise** ensuite sur les fiches `merged` au champ vide, dès que le statut de PR du groupe le fournit (lecture de ce qui est déjà stocké, **sans réseau**). Pour que ce statut **puisse** fournir le commit, `watchedPrs()` garde sous suivi une PR **déjà fusionnée** tant qu'une fiche d'amélioration liée attend son commit de fusion (un ancien `MERGED` enregistré avant le champ `mergeCommit` serait sinon exclu du suivi et jamais relu) : le suivi existant rafraîchit son statut, et le champ se remplit au passage.
- **Déploiement sur clic seulement.** `POST /api/improvements/:id` avec `action:"deploy"` appelle `hub.decideImprovement(id, "deploy")` → `deployImprovement`. **Prérequis : le commit de fusion de la PR doit être connu** — sinon on ne pourrait pas vérifier que la version récupérée contient la correction. Une fiche dont ce champ manque est **refusée** (pas déployée « comme avant »), sans toucher au dépôt ; `detectMerges` renseignera le champ et le bouton redeviendra actif. Clark fige ensuite le commit **que l'instance exécute** (`runningCommit()`, cible du retour arrière — jamais le HEAD du disque s'ils divergent) et l'état « avant » (signatures, échecs de tâches, marqueur du watchdog, santé, jour du déploiement et occurrences de la signature visée à partir de ce jour), passe la fiche `deploying`, se **replace sur `main`** (`git switch main` — au cas où un retour arrière précédent a laissé une HEAD détachée), **vérifie la branche suivie** (branche `main` ET amont exactement `origin/main` — un amont inattendu ou illisible est refusé, on ne devine pas la source), fait `git pull --ff-only`, **fige la version visée** (`git rev-parse HEAD` après le pull, rangée dans `deploy_target`), **vérifie que le commit de fusion de la PR est bien un ancêtre de la cible** (`git merge-base --is-ancestor`, pour ne pas déployer un `main` qui n'inclut pas la correction), puis `scripts/service.sh restart`. Chaque échec de **préparation** (switch main, branche/amont, pull, cible illisible, ancêtre absent) tente de **remettre le dépôt sur le commit de secours** (`git switch --detach`, vérifié) : si la remise est confirmée → retour à `merged` (le bouton reste) ; sinon la fiche **reste `deploying`** (références de secours gardées, nouveau déploiement bloqué, la boucle retentera la remise) — jamais de « rien n'a changé » tant que le dépôt n'est pas confirmé revenu.
- **Phases fines persistées (`deploy_phase`).** À côté du `status`, une machine d'états fine est écrite avant chaque commande : `deploy_pending` → `pulled` → `restarting` → `watching`, et `rollback_pending` → `rollback_done`, ou `failed`. Elle sert à savoir, à la reprise après un redémarrage, où la séquence s'était arrêtée.
- **Version réellement en cours, pas seulement le disque.** La distinction clé : `git rev-parse HEAD` dit ce qu'il y a **sur le disque**, pas ce que le **processus exécute**. Un `restart` refusé laisse l'ancienne instance tourner alors que le disque a bougé. `runningCommit()` (injecté) lit le commit **figé au démarrage du processus** : en production, `src/index.ts` le capture une fois au boot (`bootCommit`). `finalizeDeploy` compare `runningCommit()` à `deploy_target` : une version qui ne **tourne** pas vraiment n'est jamais annoncée en observation.
- **Finalisation vérifiée (et reprise après redémarrage).** Le `restart` peut arrêter le processus courant ; la fiche reste alors `deploying` (avec son `deploy_target` déjà persisté) et une **boucle** la reprend au démarrage suivant (`resumeDeploying`, aussi au premier passage). `finalizeDeploy` vérifie que `runningCommit()` est bien `deploy_target` **et** la santé avant d'annoncer quoi que ce soit : si l'instance tourne encore sur l'ancien commit (restart refusé, pull sans effet, ou service revenu à son dernier bon commit) → retour à `merged`, **pas** un raté (le message distingue « le redémarrage a échoué » / « resté sur l'ancienne version ») ; si la santé est déjà au rouge → retour arrière immédiat ; sinon seulement, la fiche passe `watching` et Clark annonce l'observation (7 premiers caractères du commit qui tourne). Jamais d'annonce de succès sur une commande en échec.
- **Filet de la surveillance locale (version qui ne démarre pas).** Un redémarrage lancé par Clark lui-même tue aussi le `service.sh` qu'il a lancé (launchd et systemd arrêtent tout le groupe du service) : le contrôle de santé de `service.sh restart` ne tourne donc jamais dans ce cas. Si la nouvelle version ne démarre pas, plante en boucle ou gèle, aucun code de Clark ne tourne pour revenir en arrière. Avant le redémarrage, Clark pose donc `data/deploy-pending` (commit de secours, cible, heure) et le retire dès que l'issue est tranchée (démarrage confirmé, remise, ou retour arrière pris en main par Clark). La surveillance locale (`scripts/watchdog.sh`, job à part qui survit au redémarrage) : marqueur illisible ou dépôt plus sur la cible → marqueur retiré ; marqueur de plus de 10 min (`CLARK_DEPLOY_GRACE`, en secondes) avec le dépôt encore sur la cible → `git switch --detach` sur le secours, noté dans `data/last-good-commit`, annonce `data/rollback.txt`, relance. Ce contrôle passe **avant** le délai de grâce (une version qui plante en boucle réécrit `data/started-at` à chaque essai). Jamais sur des modifications non commitées. Si le marqueur ne peut pas être posé, Clark ne déploie pas.
- **Opérations sérialisées.** Toute séquence qui touche le dépôt ou le service (déploiement, finalisation, retour arrière) passe par un **verrou par dépôt** : un clic « Déployer » et le retour arrière automatique de la boucle ne s'entrecroisent pas. Un nouveau déploiement est en plus **refusé** tant qu'une autre fiche est `deploying`/`watching`/`reverting` (son retour arrière reste possible).
- **Fenêtre d'observation serrée (2 h, env `CLARK_IMPROVE_WATCH_MINUTES`, défaut 120).** Le départ de la fenêtre est `watch_at`, **l'instant de la confirmation du démarrage** (passage à `watching`), pas le clic : un déploiement lent n'ampute pas l'observation. La fonction pure `regression(before, during)` signale une régression si : la signature visée réapparaît, de nouvelles signatures d'erreur apparaissent, les échecs de tâches montent, le watchdog a dû redémarrer Clark (`data/watchdog-restart.txt`, persisté dans `app_settings.last_watchdog_restart` pour survivre au redémarrage), ou la santé passe au rouge. Les récidives sont comptées **depuis le jour du déploiement** (`countFromDay`, sans fenêtre glissante) : une occurrence ancienne qui sort de la fenêtre de 7 jours ne peut plus compenser une récidive. **Échéance figée** : `watch_deadline` est calculée une fois au démarrage confirmé et ne bouge plus (ni si `CLARK_IMPROVE_WATCH_MINUTES` change, ni à une reprise). Dans la fenêtre, la régression est évaluée sur l'état courant. Au **premier passage après l'échéance**, avant de clore, Clark honore les seules **preuves HORODATÉES et attribuables à la fenêtre** qu'il ne verrait que maintenant (un tick a pu manquer) : un redémarrage du watchdog **daté ≤ échéance**. Le marqueur du watchdog est lu dans son format réel — ISO finissant par `Z` (`scripts/watchdog.sh` : `date -u +%FT%TZ`) — par un `parseSqlUtc` qui accepte aussi bien ce format que l'horodatage SQLite (sans ajouter un second `Z`). Les récidives de signature, elles, sont comptées **au jour** (pas d'horodatage sous-journalier) : impossible de dire si une récidive du jour de l'échéance a eu lieu avant ou après l'échéance, donc elles ne déclenchent **plus** de retour arrière automatique passé l'échéance (ce serait risquer d'annuler sur une récidive postérieure à la fenêtre) — elles sont prises en compte par le **bilan J+3**. Les relevés réellement postérieurs (santé courante) ne déclenchent rien non plus.
- **Retour arrière persisté, donc reprenable, qui ne dépend pas du code redémarré, et confirmé avant clôture.** La moindre régression fait passer la fiche `reverting` (statut persisté, signes figés dans `revert_signs`) **avant** toute commande. Point clé : le redémarrage qui suit ne doit dépendre **ni** du `scripts/service.sh` embarqué dans le commit de secours — qui, au tout premier déploiement de cette fonctionnalité, est **antérieur** à elle (il ignorerait le mode retour arrière et pourrait installer la surveillance) — **ni** de l'instance qui redémarrera (son code peut ne pas savoir reprendre une fiche `reverting`). L'**ordre** est donc crucial : Clark **fige d'abord le `service.sh` courant** (celui du disque **avant** le `git switch`, qui gère `--rollback`) dans `data/clark-rollback-service.sh`, hors du checkout — c'est cette copie que le redémarrage de secours exécutera (son `ROOT`, `dirname/..`, reste le dépôt). La copie est faite **tant que le disque porte encore la version candidate** : après le `switch`, `scripts/service.sh` serait celui du commit de secours (peut-être trop ancien). Une **reprise** (disque déjà sur le secours) ne re-fige donc **pas** — elle conserve la copie du premier passage. Ensuite seulement Clark place le disque sur le commit de secours (`git switch --detach <commit d'avant>`) et **vérifie la remise** (`HEAD` revenue au commit visé), puis note le commit de secours comme **dernière bonne version** (`data/last-good-commit`). **Garde-fou avant le redémarrage automatique** : le script figé doit être **présent** (`data/clark-rollback-service.sh`) ; absent, Clark ne redémarre **pas** tout seul (il ne retombe pas sur un `service.sh` de secours peut-être trop ancien). **Si le figeage, la remise, la note du last-good ou la présence du script échoue, Clark ne redémarre pas** (on ne masque pas l'échec) : la fiche reste `reverting`, l'alerte invite à une reprise manuelle. Puis `scripts/service.sh restart --rollback` (mode dédié : contrôle la santé, **n'installe jamais** la surveillance et **ne revient jamais** à `last-good` — en plus de `CLARK_RESTART_NO_INSTALL=1`). **Clôture seulement une fois le redémarrage CONFIRMÉ** (`runningCommit()` tourne enfin sur le commit de secours) : on distingue la **remise du disque** (faite) de la **confirmation du redémarrage** (vérifiée). Si le redémarrage remplace le processus, la fiche reste `reverting` (`rollback_pending`) et la **reprise** la clôt (`resumeReverting` : `running === commit` → `done` / `rate` / `rollback_done`). Si la version de secours **ignore** la reprise (antérieure à cette fonctionnalité), la fiche sera clôturée **sans downgrade** au déploiement suivant, par le garde-fou « l'instance tourne déjà sur une **autre** version que la régressée et le secours → on clôt sans toucher au dépôt » : la confirmation survit ainsi au remplacement de Clark. Si le redémarrage n'est pas confirmé (refus, échec), la fiche reste `reverting` et la boucle retentera. Garde-fou anti-boucle : si le processus tourne **déjà** sur le commit de secours, le retour se **termine sans re-redémarrer**. Alertes avec preuves expurgées (libellés et nombres, jamais la signature brute). Le retour arrière est le seul geste automatique : un filet qui **revient** à un état connu, il n'engage rien de neuf.
- **Bilan à J+3.** Sans régression, Clark attend trois jours (depuis `watch_at`) puis calcule `atteint` (signature disparue), `partiel` (deux fois moins souvent au moins) ou `rate`, remplit `outcome` / `outcome_note` / `bilan_at`, passe la fiche `done`, et range le bilan au **Calendrier** (tâche de journal sur le chat `7_000_002`, label `ameliore`).
- **Un raté ne se repropose pas tout de suite.** Une fiche `done` avec `outcome='rate'` est sous garde pendant `IMPROVE_RATE_GUARD_DAYS` (14 jours) : la même correction n'est pas reproposée avant ce délai (comme un `dismissed` adouci).

## Obsidian et recherche par le sens

**Le coffre.** Par défaut `~/Documents/Obsidian Vault` (ou `CLARK_OBSIDIAN_VAULT=…` dans `.env`, `off` pour couper). Chaque souvenir confirmé y devient une note dans `Clark/Mémoire` : propriétés (type, source, dates, importance), texte, liens vers son type (`[[Faits]]`, `[[Leçons]]`…) et vers les souvenirs proches (« Proche de »). `Clark/Clark.md` est l'accueil. Dans les deux sens, toutes les 2 minutes et à chaque changement :
- tu corriges le texte d'une note → Clark reprend ta version ;
- tu la supprimes (ou la ranges dans `Clark/Mémoire/Oubliés`) → Clark l'oublie (archivé, jamais effacé). Si plusieurs notes disparaissent d'un coup (au moins 3 et plus de la moitié), Clark y voit un dossier renommé ou déplacé : il n'oublie rien et réécrit les notes ;
- tu écris une note dans `Clark/Mémoire` (propriété `type:` facultative) → Clark l'apprend ;
- Clark oublie un souvenir → sa note part dans `Clark/Mémoire/Oubliés`.

Outils : `vault_search` (par mots et par le sens), `vault_read` (une note, ses liens, ce qui la cite), `vault_write` (seulement dans `Clark/`, hors `Clark/Mémoire`, quelle que soit la casse ou les accents du chemin). État, « Synchroniser maintenant » et « Écrire le journal du jour » dans Réglages › Connexions (ce dernier bouton n'apparaît qu'avec un coffre, et répond seulement si Claude est connecté).

**Mémoire en trois couches.**
- **Courte** : les conversations du jour, telles quelles.
- **Moyenne** : le **journal du jour**. Chaque soir à 23 h (ou au démarrage pour la veille, si le Mac était éteint), Clark l'écrit ; tu peux aussi l'écrire avant, avec le bouton « Écrire le journal du jour » (Réglages › Connexions), qui remplace celui du jour s'il existe. Un journal écrit avant 23 h est réécrit à 23 h, pour couvrir toute la journée ; si le modèle rend un journal inutilisable, Clark réessaie une fois 30 min après, puis abandonne pour le jour. Une erreur (modèle injoignable, Mac endormi en pleine réponse) est retentée toutes les 30 min, et le journal de la veille est rattrapé à toute heure le lendemain, sans attendre un redémarrage. Il l'écrit à partir des seuls faits du jour : conversations, demandes, décisions prises seul, tâches de code, souvenirs confirmés. Sections « En bref », « Ce qu'on a fait », « Ce que j'ai décidé seul », « En suspens », avec des liens vers les notes de souvenirs (les liens vers des notes qui n'existent pas sont retirés). Il est rangé dans la base et dans `Clark/Journal/Journal AAAA-MM-JJ.md`. Les trois derniers « En bref » sont relus au début de chaque conversation ; les jours plus anciens se retrouvent par le sens (`vault_search`).
  - Le **résumé de la semaine**. Chaque dimanche à 23 h 30 (heure de Paris), après le journal du jour, Clark résume la semaine écoulée (lundi → dimanche, semaine ISO) à partir des seuls journaux du jour de cette semaine, jamais des conversations brutes ; rien s'il y a moins de 2 journaux. Sections « En bref » (3 à 5 phrases), « Ce qui a avancé », « Décisions et changements », « En suspens ». Mêmes règles que le journal : rien d'inventé, liens seulement vers des notes qui existent (journaux de la semaine, notes de souvenirs), les autres sont retirés. Il est rangé dans la base (table `weekly_summary`, une ligne par semaine) et dans `Clark/Journal/Semaine AAAA-Snn.md` (ex. `Semaine 2026-S47`), avec un lien vers chaque journal de la semaine. Au démarrage, s'il manque celui de la semaine précédente (Mac éteint le dimanche soir), il est écrit. Le « En bref » de la dernière semaine est relu au début de chaque conversation, en une ligne « La semaine dernière : … », sous les derniers jours, tant qu'elle date de moins de deux semaines.
  - Le **résumé du mois**. Le 1er du mois à 23 h 45 (heure de Paris), Clark résume le mois précédent à partir des seuls journaux du jour de ce mois ; rien s'il y en a moins de 5. Mêmes sections et mêmes règles que la semaine (liens vers les journaux du mois et les notes de souvenirs). Il est rangé dans la base (table `monthly_summary`) et dans `Clark/Journal/Mois AAAA-MM.md`. La note est écrite avant la ligne en base : si le coffre est indisponible, le mois est retenté. Au démarrage, s'il manque celui du dernier mois complet, il est écrit. Son « En bref » est relu au début de chaque conversation, en une ligne « En octobre 2026 : … » (le mois réel), tant qu'il s'agit du mois précédent ou de celui d'avant.
- **Longue** : les souvenirs confirmés (relecture de mémoire, toutes les 20 demandes ou après 15 min de calme).

La veille du soir écrit aussi sa note, `Clark/Veille/Veille AAAA-MM-JJ.md`, que le journal du jour relie.

**Notes par sujet.** Clark regroupe ses souvenirs par ce dont ils parlent (« Portfolio », « Boîte mail », « Travail avec Clark »…) : une note par sujet dans `Clark/Sujets`, avec une phrase de description, ses souvenirs et les jours du journal qui en parlent ; chaque note de souvenir porte « Sujet : [[…]] ». Le regroupement est refait quand la mémoire change (6 h au plus entre deux), en gardant les noms existants ; un sujet a au moins deux souvenirs. Une note que tu écris dans ce dossier n'est jamais supprimée (seules celles marquées `clark_sujet` le sont, quand leur sujet disparaît).

**Par le sens.** Souvenirs et notes ont un vecteur (modèle local `paraphrase-multilingual-MiniLM-L12-v2`, ~120 Mo dans `data/models`, téléchargé une fois). `recall` et `vault_search` mêlent mots et sens. Le modèle tourne dans un processus à part, lancé à la demande, arrêté après 2 minutes sans usage (~650 Mo le temps du calcul). `CLARK_EMBEDDINGS=off` coupe tout. Limite connue : un petit modèle ne sait pas tout (« ma banque » ne trouve pas une note qui ne cite que le nom de la banque) ; la recherche par mots reste à côté. Avec Codex, le serveur d'outils demande la recherche par le sens à Clark au lieu de lancer son propre calcul : un seul processus sur le Mac. Si Clark ne répond pas, la recherche se fait par mots. Un calcul qui ne répond pas en 2 minutes (`CLARK_EMBED_TIMEOUT_MS`) est arrêté.
