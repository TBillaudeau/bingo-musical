# Déployer ChronoBingo sur Cloudflare

ChronoBingo est configuré pour **Cloudflare Workers & Static Assets** (le mode Git par défaut de Cloudflare avec `npx wrangler deploy`).

## 1. Déploiement automatique via Git (recommandé)

1. Poussez ce dépôt sur GitHub ou GitLab.
2. Dans Cloudflare → **Workers & Pages** → **Create** → importez votre dépôt Git :
   - **Build command** : `npm run build` (ou `bun run build`)
   - **Deploy command** : `npx wrangler deploy`
3. Cliquez sur **Deploy** : `wrangler.toml` déploie automatiquement le dossier `dist` (PWA + SPA) et toutes les routes `/api/*` via `worker/index.ts`.

## 2. Déploiement en ligne de commande

```bash
npm install
npm run build
npx wrangler deploy
```

## 3. Variables d'environnement optionnelles

Dans **Settings → Variables and Secrets** de votre projet Cloudflare :

- **`GEMINI_API_KEY`** *(secret, optionnel)* : active le renfort par paroles/mélodie dans le mode **Boîte de nuit** (la reconnaissance acoustique locale reste 100 % gratuite et active même sans clé).
- **`GEMINI_MODEL`** *(texte, optionnel)* : modèle Gemini utilisé par le Worker (par défaut `gemini-2.5-flash`).

## 4. Mode multijoueur à distance (optionnel)

Sur Cloudflare seul, toutes les routes Deezer (`/api/deezer/*`), la détection micro (`/api/ambient/identify`) et le jeu sur un appareil fonctionnent immédiatement (mode DJ, mode Boîte de nuit, grille sur mesure).

Pour connecter **plusieurs téléphones dans un même salon en temps réel** via WebSocket :

1. Hébergez `server.ts` sur un hébergeur Node.js compatible WebSocket (Cloud Run, Fly.io, Render, Railway…) avec `npm run build && npm start` et la variable :
   - `ALLOWED_ORIGIN=https://votre-url.workers.dev`
2. Dans Cloudflare (**Settings → Build → Variables and Secrets**), ajoutez :
   - `VITE_WS_URL=wss://votre-serveur-node.example.com`
3. Relancez un déploiement.
