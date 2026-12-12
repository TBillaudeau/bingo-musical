# Déployer ChronoBingo sur Cloudflare Pages

ChronoBingo est prêt à être déployé directement sur **Cloudflare Pages** grâce aux fonctions edge intégrées dans `functions/api/`.

## 1. Déploiement rapide via Git (recommandé)

1. Poussez ce dépôt sur GitHub ou GitLab.
2. Ouvrez le tableau de bord Cloudflare → **Workers & Pages** → **Create** → **Pages** → **Connect to Git**.
3. Configurez le build :
   - **Framework preset** : `Vite`
   - **Build command** : `npm run build`
   - **Build output directory** : `dist`
4. Cliquez sur **Save and Deploy**.

## 2. Déploiement en ligne de commande (Wrangler)

```bash
npm install
npm run build
npx wrangler pages deploy dist --project-name chronobingo
```

## 3. Variables d'environnement optionnelles

Dans **Settings → Variables and Secrets** sur Cloudflare Pages :

- **`GEMINI_API_KEY`** *(secret, optionnel)* : active le renfort par paroles/mélodie dans le mode **Boîte de nuit** (la reconnaissance acoustique locale reste 100 % gratuite et active même sans clé).
- **`GEMINI_MODEL`** *(texte, optionnel)* : modèle Gemini utilisé par la fonction edge (par défaut `gemini-2.5-flash`).

## 4. Mode multijoueur à distance (optionnel)

Sur Cloudflare Pages seul, toutes les routes Deezer (`/api/deezer/*`), la détection micro (`/api/ambient/identify`) et le jeu sur un appareil fonctionnent immédiatement (création de salon, mode DJ, mode Boîte de nuit, grille sur mesure).

Pour connecter **plusieurs téléphones dans un même salon en temps réel** via WebSocket :

1. Hébergez `server.ts` sur un hébergeur Node.js compatible WebSocket (Cloud Run, Fly.io, Render, Railway…) avec `npm run build && npm start` et la variable :
   - `ALLOWED_ORIGIN=https://votre-site.pages.dev`
2. Dans Cloudflare Pages (**Settings → Environment Variables**), ajoutez :
   - `VITE_WS_URL=wss://votre-serveur-node.example.com`
3. Relancez un déploiement Cloudflare Pages.
