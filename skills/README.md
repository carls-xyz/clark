Skills de Clark : un dossier par skill, avec un SKILL.md (en-tête, puis la méthode) et, au besoin, des
annexes et des scripts à côté. Clark voit la liste (nom et description) et lit un skill en entier avec
use_skill quand une demande y correspond.

- Livrés avec Clark, suivis par git : clark-tests, clark-diagnostic, voix-clark. Ils servent surtout aux
  agents qui travaillent sur ce dépôt.
- Les tiens : ceux que tu valides quand Clark propose d'en ranger un (propose_skill) arrivent aussi ici,
  mais git les ignore (.gitignore) : ils restent sur ton Mac. Clark lit aussi tes skills Claude Code
  (~/.claude/skills) ; à nom égal, ceux d'ici passent avant.

En-tête reconnu :

- name, description : le nom, et quand s'en servir (c'est ce que Clark lit pour choisir).
- disable-model-invocation: true : skill manuel, absent de la consigne de Clark ; il ne sert que quand tu
  le demandes, par exemple avec « /nom … » dans la conversation.
- allowed-tools : les outils que le skill prévoit, rappelés à l'agent quand il le lit (une consigne,
  pas un verrou).

« /nom … » lance un skill du même nom quand aucune commande ne porte ce nom.
