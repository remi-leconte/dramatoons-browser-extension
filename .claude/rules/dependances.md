---
paths:
  - "package.json"
  - "package-lock.json"
---

# Dépendances

`overrides` de `package.json` impose à `multimatch` (amené par `web-ext`, qui s'en sert pour choisir les fichiers du zip) une version de `minimatch` sans faille connue, qu'il ne demande pas encore. À retirer dès qu'une version de `multimatch` la demande elle-même ; vérifier que `npm audit` ne cite plus `minimatch` (il peut signaler d'autres failles, sans rapport).
