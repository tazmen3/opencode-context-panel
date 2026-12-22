# Context Panel pour OpenCode

[English](README.md)

Vois ce qui remplit ton contexte, choisis quand OpenCode le compacte et mesure la vraie vitesse de ton modèle. Inspiré de la vue du contexte de Claude Code. Fonctionne avec les modèles locaux et hébergés.

<p>
  <img src="docs/popover.png" width="300" alt="Petite fenêtre : contexte utilisé, par catégorie">
  <img src="docs/panel.png" width="500" alt="Grand panneau : modèle, curseur de compactage et performances">
</p>

## Fonctions

- **Contexte par catégorie** : messages, outils, invite système, AGENTS.md, skills, MCP, espace libre.
- **Compactage automatique** : un curseur règle le seuil, de 10 à 95 % de la fenêtre. Un bouton compacte tout de suite.
- **Performances** : temps actif, vitesse d'écriture, attente du premier token, tokens lus, en cache et écrits, vitesse des 40 dernières réponses.
- **Session** : durée, messages, appels d'outils, compactages, part du cache et coût.
- **Français et anglais**, selon la langue d'OpenCode. Thèmes clair et sombre.

## Installer

Il faut OpenCode Desktop 2.6 ou plus, Git et Node.js.

```bash
git clone https://github.com/tazmen3/opencode-context-panel.git
cd opencode-context-panel
node install.mjs
```

Redémarre OpenCode, puis choisis **Activer** quand il demande pour « Context Panel ». Le plugin demande le droit d'envoyer des actions au serveur OpenCode : il en a besoin pour compacter une session et enregistrer le seuil.

Pour mettre à jour : `git pull`, puis de nouveau `node install.mjs`.

Testé sur Ubuntu avec OpenCode 2.6.7. Pas testé sur macOS ni Windows. L'API d'interface d'OpenCode est encore expérimentale : une mise à jour d'OpenCode peut casser le plugin.

## Utiliser

Clique sur l'anneau à côté du nom du modèle, puis sur **Détails** pour le grand panneau. Tu peux aussi taper `/contexte` ou `/contexte-panneau`.

## À savoir

- Le seuil est un seul pourcentage pour toutes les sessions et tous les modèles. Il est enregistré dans `compaction.buffer`, dans ta configuration globale d'OpenCode. Il ne change pas la taille du contexte.
- La répartition est exacte quand le modèle tourne sur cette machine avec llama.cpp. Sinon, le total reste celui du modèle, mais la part de chaque catégorie est estimée. Ton texte n'est jamais envoyé à une autre machine pour être compté.
- Le coût utilise les tarifs connus d'OpenCode. Il peut différer de ce que tu paies, par exemple avec un abonnement.
- L'attente de ton accord pour un outil compte dans le temps des outils.

## En option : Qwen4 en local

`node install.mjs --qwen4` ajoute aussi un fournisseur « Qwen local » à ta configuration d'OpenCode, pour un serveur llama.cpp que tu lances toi-même sur `http://127.0.0.1:8081/v1`. Il déclare deux modèles, `qwen4-35b-q3` (256k) et `qwen4-35b-q3-512k`. Prends celui qui correspond à la taille de contexte de ton serveur. Ta configuration précédente est gardée à côté, en `.before-context-panel`.

## Retirer

Supprime `~/.config/opencode/plugins/opencode-context-panel`. Pour revenir au seuil par défaut, retire aussi `buffer` sous `compaction` dans ta configuration d'OpenCode.

## Développer

```bash
npm install
npm run check
npm test
npm run build
```

L'interface est dans `gui/`, les calculs et l'installateur dans `src/`. Pour ajouter une langue, copie `gui/locales/en.json`.

## Licence

[Apache-2.0](LICENSE). Code inclus : [licences tierces](THIRD_PARTY_LICENSES.md). Projet indépendant, sans lien avec OpenCode ni Anthropic.
