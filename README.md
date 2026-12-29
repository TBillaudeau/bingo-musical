<div align="center">
  <img src="public/og-card.jpg" alt="ChronoBingo — Bingo musical et Karaoké entre amis" width="100%" />

  <h1>ChronoBingo</h1>
  <p>
    <strong>Bingo musical multijoueur & mode Karaoké entre amis</strong><br />
    Jouable directement dans le navigateur ou installé en PWA, sans compte à créer.
  </p>

  <p>
    <img src="https://img.shields.io/badge/React-19-149ECA?style=flat-square&logo=react&logoColor=white" alt="React 19" />
    <img src="https://img.shields.io/badge/TypeScript-5-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript" />
    <img src="https://img.shields.io/badge/Vite-8-646CFF?style=flat-square&logo=vite&logoColor=white" alt="Vite" />
    <img src="https://img.shields.io/badge/Tailwind_CSS-4-06B6D4?style=flat-square&logo=tailwindcss&logoColor=white" alt="Tailwind CSS 4" />
    <img src="https://img.shields.io/badge/Cloudflare-Workers_+_DO-F38020?style=flat-square&logo=cloudflare&logoColor=white" alt="Cloudflare Workers" />
    <img src="https://img.shields.io/badge/PWA-Offline_Ready-059669?style=flat-square" alt="PWA" />
  </p>

  <p>
    <a href="#fonctionnalités">Fonctionnalités</a> ·
    <a href="#aperçu">Aperçu</a> ·
    <a href="#lancer-en-local">Installation</a> ·
    <a href="#déploiement-cloudflare">Déploiement</a>
  </p>
</div>

---

## À propos

**ChronoBingo** permet de lancer une soirée bingo musical ou karaoké en quelques secondes : un joueur crée un salon, partage le code à 4 lettres (ou le QR code), et tout le monde coche sa grille en temps réel sur son téléphone.

L'app s'appuie sur les extraits gratuits de **Deezer** pour les morceaux et sur **LRCLIB** pour les paroles synchronisées du mode Karaoké. Tout est sauvegardé en local (playlists, préférences, file karaoké), sans inscription ni suivi.

## Fonctionnalités

### Bingo musical

| Mode / Option | Ce que ça fait |
| --- | --- |
| **Multijoueur temps réel** | Salons par code à 4 lettres & QR code, synchro audio multi-appareils, podium, réactions en direct et reconnexion auto. |
| **Playlists & mix** | Sélections prêtes à jouer, recherche libre d'artistes/playlists Deezer, mix multi-sources et éditeur perso avec import/export JSON ou code `CBPL1:`. |
| **Formats de grille** | Grilles `3×3`, `4×4`, `5×5` ou **grille sur mesure** (chaque case choisie à la main). |
| **Variantes** | **Blind Test** (titres masqués), **Équipes**, **Paliers enchaînés** (`1 ligne → 2 lignes → carton plein`) et **Solo** chronométré. |
| **Mode Boîte de nuit** | Détection live au micro (empreinte acoustique locale dans le navigateur + renfort optionnel Gemini) pour cocher automatiquement les titres ambiants. |
| **Soirée & partage** | **Mode TV** plein écran pour projeter la partie, **impression PDF** des cartons papier et export **Story 9:16**. |

### Mode Karaoké

- Recherche gratuite de paroles synchronisées (LRC) ou texte simple via **LRCLIB**.
- Coloration progressive des paroles au fil du chant (3 thèmes au choix), ajustement du décalage (`-0.5s` / `+0.5s`), saut au refrain et mode **Paroles à trous**.
- File d'attente des chanteurs, **Mode TV plein écran** épuré (commandes masquées automatiquement) et ouverture rapide du morceau complet sur **YouTube Karaoké**, **Spotify**, **Apple Music**, **Amazon Music** ou **Deezer**.

### Confort & PWA

- Installable sur iOS, Android et desktop (cache hors-ligne des pochettes et paroles déjà consultées).
- Mode clair / sombre, maintien de l'écran allumé pendant le jeu ou le karaoké, et interface bilingue **FR / EN** calée automatiquement sur la langue du téléphone.

## Aperçu

<table>
  <tr>
    <td align="center" colspan="2">
      <img src="docs/screenshots/home.jpg" alt="Écran d'accueil ChronoBingo avec platine vinyle et tendances Deezer" width="100%" />
      <br /><sub><strong>Accueil, platine et tendances Deezer</strong></sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <img src="docs/screenshots/room.jpg" alt="Salon Bingo musical avec lecteur DJ, grille 4x4 et classement en direct" width="100%" />
      <br /><sub><strong>Lecteur DJ, grille Bingo et classement en direct</strong></sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/screenshots/karaoke.jpg" alt="Mode Karaoké avec paroles synchronisées et recherche LRCLIB" width="100%" />
      <br /><sub><strong>Mode Karaoké avec paroles synchronisées</strong></sub>
    </td>
  </tr>
</table>

## Structure du projet

```text
├── src/
│   ├── components/   # Vues (Accueil, Salon, DJ, Karaoké, Mode TV, Story, Impression...)
│   ├── context/      # AudioPreview, I18n (FR/EN)
│   ├── hooks/        # WebSocket temps réel, thème, PWA, Wake Lock, modales
│   ├── shared/       # Logique partagée front / Node / Cloudflare (roomEngine, deezer, lrclib)
│   └── utils/        # Logique Bingo, parseur LRC, empreinte audio, stockage local
├── server.ts         # Serveur Express + WebSocket pour le dev local (ou hébergement Node)
├── worker/           # Cloudflare Worker (/api/*) + Durable Object (BingoRoomDO pour /ws)
├── public/           # Icônes PWA, og-card.jpg, en-têtes HTTP (_headers)
└── wrangler.toml     # Configuration Cloudflare Workers & Durable Objects
```

## Lancer en local

Prérequis : [Bun](https://bun.sh) (recommandé) ou Node.js 20+.

```bash
bun install
bun run dev
```

L'application est disponible sur **http://localhost:3000**.

```bash
bun run dev      # serveur Express + Vite en dev (port 3000)
bun run build    # build de production + génération du Service Worker PWA
bun run lint     # vérification TypeScript (tsc --noEmit)
bun run start    # lancement en production Node (server.ts)
```

## Variables d'environnement

Toutes les fonctionnalités de base (Bingo multijoueur, playlists Deezer, Karaoké) marchent **sans aucune clé**.
Copiez `.env.example` en `.env` uniquement si vous voulez activer les options ci-dessous :

| Variable | Obligatoire | Rôle |
| --- | :---: | --- |
| `GEMINI_API_KEY` | Non | Renfort IA côté serveur pour la reconnaissance micro en mode Boîte de nuit (l'empreinte locale reste active sans clé). |
| `GEMINI_MODEL` | Non | Modèle Gemini utilisé par le Worker (`gemini-2.5-flash` par défaut). |
| `ALLOWED_ORIGIN` | Non | Origine CORS / WebSocket autorisée si le backend tourne sur un domaine distinct. |

## Déploiement Cloudflare

Le projet est prêt pour **Cloudflare Workers** : `wrangler.toml` déploie ensemble le front statique (`./dist`), les routes `/api/*` et les salons WebSocket temps réel via **Durable Objects**.

```bash
bun install --frozen-lockfile
bun run build
npx wrangler deploy
```

En déploiement Git automatique dans **Cloudflare → Workers & Pages** :
- **Build command** : `bun run build`
- **Deploy command** : `npx wrangler deploy`
- *(Optionnel)* Ajoutez le secret `GEMINI_API_KEY` dans *Settings → Variables and Secrets* pour le mode Boîte de nuit.
