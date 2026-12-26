# Dramatoons : extension navigateur

Extension « Dramatoons Highlighter », commune à Firefox et aux navigateurs basés sur Chromium (Chrome…) : un seul code et un seul manifeste (Manifest V3). JavaScript sans framework ni étape de construction. Règles métier : `extension.md` du skill `regles-metier` (workspace). CI, relecture IA et livraison : skill `ci-livraison` (workspace).

Son identifiant Firefox (`browser_specific_settings.gecko.id`) ne doit jamais changer : c'est lui qui fait de chaque version une mise à jour de la fiche du store de Mozilla. Sa version suit celle du site (`2.5.0` pour la v2.5.0), et doit rester supérieure aux versions déjà publiées.

## Commandes
Node n'est pas installé sur le poste : les commandes tournent dans le conteneur `node` de `compose.yaml`. Depuis `extension/` :

```sh
docker compose run --rm node npm ci        # installe les dépendances (node_modules/)
docker compose run --rm node npm run ci    # vérifications de la CI
docker compose run --rm node npm test      # tests Vitest
docker compose run --rm node npm run build # zip de production, dans dist/
```

## Convention des fichiers JS de `src/` (vérifiée par la CI)
- un **module** (`import`, `export`, `await` hors fonction) porte l'extension `.mjs`, y compris un fichier seulement importé ; une page HTML le charge par `<script type="module">` ;
- un **script classique** porte l'extension `.js` : scripts de contenu (toujours chargés ainsi) et scripts chargés par `<script>` sans `type` ;
- exception : l'arrière-plan, déclaré `"type": "module"` dans le manifeste, est un module même en `.js`.

Un `.mjs` déclaré en script de contenu (manifeste ou `lib/scripts-injectes.mjs`), ou en arrière-plan sans `"type": "module"`, fait échouer la CI, comme un script injecté absent.

## Organisation
- `src/` : l'extension telle que le navigateur la charge ; seul ce dossier est livré.
  - `manifest.json` : arrière-plan déclaré pour les deux navigateurs (`service_worker` pour Chromium, `scripts` pour Firefox ; chacun ignore la clé de l'autre). Permissions : `storage`, `scripting`, tous les sites (`<all_urls>`, pour surligner n'importe quelle page) et, nommément, l'API de production et celle du dev (`127.0.0.1:8081`) : nommée, l'API reste accessible quand le navigateur retire l'accès aux sites (Firefox). Sur Chromium, le réglage « au clic » peut aussi retenir l'API : la fenêtre vérifie donc l'accès aux sites avant tout appel, et propose de le rendre même quand l'API est injoignable ou que l'utilisateur est déconnecté. Déclaration de collecte pour Firefox (`data_collection_permissions`) : `authenticationInfo` seulement (login et mot de passe transmis à l'API, jetons gardés), rien d'autre, et rien à un tiers.
  - `config.mjs` : `API_URL`, versionné avec l'adresse de l'API du dev (remplacée dans le zip de production).
  - `background.mjs` : l'arrière-plan, seul à appeler l'API, piloté par la fenêtre seule (messages `connexion`, `deconnexion`, `utilisateur`, `etatOnglet`, `changerOnglet`, `rafraichir` ; réponse `{ ok, resultat }` ou `{ ok: false, erreur }`). Il charge la liste (`GET /webtoons?mode=ext&pagination=false`) à l'activation d'un onglet, la garde pour ses pages suivantes, injecte le surlignage et envoie `surligner` ou `retirer` à la page.
  - `lib/session.mjs` : connexion, jetons dans `storage.local`, un seul renouvellement à la fois, déconnexion si le renouvellement est refusé, délai maximal de 10 s par appel ; toute fin de session retire le surlignage de tous les onglets. La déconnexion demandée ferme aussi la session sur l'API, sans être attendue : renouvellement, puis `POST /token/invalidate` avec la nouvelle clé (pourquoi dans cet ordre : fiche 0026 du workspace) ; elle part avant le nettoyage des onglets, qu'une page bloquée peut retenir. Une requête encore refusée après un renouvellement réussi met fin à la session, et la nouvelle clé est invalidée de même. Une requête commencée avant une fin de session n'écrit plus de jetons et rend `null`, sauf si le corps de sa réponse est déjà en cours de lecture.
  - `lib/onglets.mjs` : état, liste et marque « déjà surligné » de chaque onglet, dans `storage.session`.
  - `lib/scripts-injectes.mjs` : les scripts injectés dans un onglet activé (lu aussi par `scripts/verifier.mjs`).
  - `lib/liste.mjs` : réduit la réponse de l'API à ce que le surlignage utilise.
  - `lib/correspondance.js` : correspondance des titres (règles « surlignage » 1 à 6), script classique exposé sur `globalThis.DramatoonsCorrespondance`.
  - `contenu.js` : script de contenu, qui surligne le texte du `<body>` (sauf scripts, styles, champs de saisie, zones éditables et ce qui n'est pas du HTML), suit ses modifications (`MutationObserver`) et sait tout retirer en remettant les nœuds de texte d'origine (un framework comme React ou Vue garde des références vers eux). Ses limites acceptées sont en tête du fichier.
  - `popup.html`, `popup.css`, `popup.mjs` : la fenêtre ; elle vérifie l'accès à tous les sites et propose de le demander (depuis un clic).
- `scripts/` : `verifier.mjs` et `lint-firefox.mjs` (vérifications de la CI), `construire.mjs` et `production.mjs` (zip de production).
- `tests/` : tests Vitest (`*.test.js`). `chrome-simule.js` remplace l'API `chrome` (stockages en mémoire) ; la fenêtre et le script de contenu sont testés dans `happy-dom`.

## Zip de production
`npm run build` (`scripts/construire.mjs`) produit `dist/dramatoons-highlighter-<version>.zip` (`dist/` ignoré par git), le même pour tous les navigateurs : envoyé sur le store de Mozilla, installé à la main sur Chrome et les autres navigateurs Chromium (tutoriel `/install-tutorial` du site, qui pointe vers la dernière release GitHub). Il copie `src/` dans `dist/src`, puis, dans cette copie seulement (`scripts/production.mjs`) : remplace `API_URL` par l'adresse de production et retire du manifeste l'accès à l'API du dev.

La construction est refusée si `config.mjs` n'a pas exactement une ligne `export const API_URL = '…'`, si le manifeste n'autorise pas l'API de production, ou s'il reste une adresse du dev (`127.0.0.1`, `localhost`) dans la copie (PNG exceptés ; un autre format d'image s'ajoute à `BINAIRES` dans `scripts/production.mjs`). Le zip est fait par `web-ext build`, et `scripts/production.mjs` est testé par `tests/production.test.js`. Aucun zip ne se publie depuis `src/`. Le code n'est ni minifié ni assemblé : Mozilla n'exige pas de sources à part.

## Git
Workflow : skill `workflow-github`. Pas de branche `release/*` : chaque branche de ticket part de `main` et y revient par PR. Une version publiée porte le tag `vX.Y.Z`, posé sur `main` par Claude à la demande de l'utilisateur ; il déclenche la livraison (skill `ci-livraison`).
