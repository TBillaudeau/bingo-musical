import React, {createContext, useCallback, useContext, useEffect, useMemo, useState} from 'react';
import type {StageKey, TeamId, WinMode} from '../types/bingo.ts';

export type AppLanguage = 'fr' | 'en';

const LANG_STORAGE_KEY = 'chronobingo_lang_v1';

function detectBrowserLanguage(): AppLanguage {
  if (typeof navigator === 'undefined') return 'fr';
  const candidates =
    Array.isArray(navigator.languages) && navigator.languages.length > 0
      ? navigator.languages
      : [navigator.language || ''];
  const primary = String(candidates[0] || '').toLowerCase();
  if (primary.startsWith('fr')) return 'fr';
  return 'en';
}

function readSavedLanguage(): AppLanguage | null {
  if (typeof window === 'undefined') return null;
  try {
    const saved = localStorage.getItem(LANG_STORAGE_KEY);
    if (saved === 'fr' || saved === 'en') return saved;
  } catch {
    // Ignore storage access errors
  }
  return null;
}

function detectInitialLanguage(): AppLanguage {
  return readSavedLanguage() ?? detectBrowserLanguage();
}

const PRESET_TRANSLATIONS_EN: Record<string, {title: string; subtitle: string; category: string}> = {
  'top-france': {
    title: 'Top Hits Right Now',
    subtitle: 'The most-played tracks right now',
    category: 'Trending',
  },
  'annees-2000': {
    title: '2000s Throwbacks',
    subtitle: 'Unforgettable hits from 2000 to 2009',
    category: 'Nostalgia',
  },
  'annees-80-90': {
    title: '80s & 90s Classics',
    subtitle: 'Cult anthems, synthpop & party choruses',
    category: 'Cult',
  },
  'rap-fr': {
    title: 'French Rap & Hip-Hop',
    subtitle: 'Classics and modern French rap hits',
    category: 'Urban',
  },
  'chanson-francaise': {
    title: 'French Classics',
    subtitle: 'Timeless French sing-along icons',
    category: 'French',
  },
  'rock-legendaire': {
    title: 'Legendary Rock',
    subtitle: 'Iconic riffs from the 70s to the 2010s',
    category: 'Rock',
  },
  'pop-internationale': {
    title: 'International Pop',
    subtitle: 'Global chart-topping pop anthems',
    category: 'Pop',
  },
  'electro-club': {
    title: 'Electro & Dancefloor',
    subtitle: 'French Touch, house & club sounds',
    category: 'Club',
  },
};

const TEAM_NAMES_EN: Record<TeamId, string> = {
  emerald: 'Emerald Table',
  indigo: 'Indigo Table',
  amber: 'Amber Table',
  rose: 'Rose Table',
};

const EXACT_SERVER_TRANSLATIONS_EN: Record<string, string> = {
  'Salon introuvable ou expiré.': 'Room not found or expired.',
  'Salon introuvable ou expiré. Vérifiez le code.': 'Room not found or expired. Check the code.',
  'Ce salon est déjà plein (60 joueurs max).': 'This room is full (60 players max).',
  'Ce salon est complet (40 joueurs maximum).': 'This room is full (40 players maximum).',
  'Ce salon est plein.': 'This room is full.',
  'Seul l’hôte peut lancer la partie.': 'Only the host can start the game.',
  "Seul l'hôte peut lancer la partie.": 'Only the host can start the game.',
  'Seul l’hôte peut tirer un titre.': 'Only the host can draw a track.',
  "Seul l'hôte peut tirer un morceau.": 'Only the host can draw a track.',
  'Seul l’hôte peut lancer une nouvelle manche.': 'Only the host can start a new round.',
  'Seul l’hôte peut terminer la partie.': 'Only the host can end the game.',
  'Seul l’hôte peut exclure un joueur.': 'Only the host can remove a player.',
  "Seul l'hôte peut retirer un joueur.": 'Only the host can remove a player.',
  'Seul l’hôte peut transférer le contrôle.': 'Only the host can transfer DJ controls.',
  "Seul l'hôte peut transférer les commandes.": 'Only the host can transfer DJ controls.',
  'Choisissez un joueur connecté pour lui passer les platines DJ.': 'Pick a connected player to hand over the DJ deck.',
  "L'hôte DJ est encore actif ou vient tout juste de se déconnecter.": 'The DJ host is still active or just disconnected.',
  'La partie a déjà commencé.': 'The game has already started.',
  'La partie n’est pas encore lancée.': 'The game has not started yet.',
  'La partie est déjà terminée.': 'The game is already over.',
  'Partie non active': 'Game not active',
  'Attendez que la manche démarre pour valider votre Bingo.': 'Wait for the round to start before claiming Bingo.',
  'Tous les morceaux ont déjà été tirés !': 'All tracks have already been drawn!',
  'Tous les morceaux de la playlist ont été joués !': 'All tracks in the playlist have been played!',
  'Vous avez déjà validé votre Bingo pour cette manche !': 'You already validated Bingo for this round!',
  'Tous les paliers de cette manche ont déjà été remportés !': 'All stages for this round have already been won!',
  'Le mode équipes n’est pas activé sur ce salon.': 'Team mode is not enabled in this room.',
  'Le changement de table se fait dans le salon avant le départ.': 'Tables can only be changed in the lobby before starting.',
  'Vous ne pouvez modifier votre grille qu’avant le début de la manche.': 'You can only edit your card before the round starts.',
  'Grille incomplète ou doublons détectés. Remplissez chaque case avec un titre unique.':
    'Incomplete card or duplicate tracks detected. Fill every square with a unique track.',
  'L’hôte est toujours connecté.': 'The host is still connected.',
  'Impossible de contacter le serveur.': 'Unable to reach the server.',
  'Connexion au salon interrompue.': 'Connection to the room was interrupted.',
  'Non connecté à un salon.': 'Not connected to a room.',
  'Ce salon a expiré.': 'This room has expired.',
  'Vous avez été retiré du salon par l’hôte.': 'You were removed from the room by the host.',
  'Reconnexion refusée : jeton de session invalide.': 'Reconnection denied: invalid session token.',
  'Reconnexion hôte refusée.': 'Host reconnection denied.',
  'Tous les morceaux ont été joués. Fin de manche !': 'All tracks have been played. Round finished!',
  'La partie commence ! À vous de jouer.': 'Game on! Good luck everyone.',
  'Nouvelle manche prête avec de nouvelles grilles !': 'New round ready with fresh cards!',
  'Nouvelle manche préparée ! Vous pouvez ajuster vos grilles avant le départ.':
    'New round ready! You can adjust your cards before starting.',
  'Nouvelle manche ! Toutes les grilles ont été remélangées.':
    'New round! All cards have been reshuffled.',
  'Faux Bingo !': 'False Bingo!',
  'Palier non atteint !': 'Stage not reached!',
  'Pas encore de nouvelle ligne !': 'No new line yet!',
  'BINGO VALIDÉ !': 'BINGO VALIDATED!',
  'BINGO ! Vous gagnez !': 'BINGO! You win!',
  'CARTON PLEIN !': 'FULL HOUSE!',
  'CARTON PLEIN ! GRAND FINAL !': 'FULL HOUSE! GRAND FINALE!',
  'Incroyable ! Vous remportez le palier final Carton Plein !':
    'Incredible! You win the final Full House stage!',
  'Carton plein déjà validé !': 'Full House already validated!',
  'Toutes vos lignes et votre carton plein sont déjà validés sur cette manche.':
    'All your lines and Full House are already validated for this round.',
  'Incroyable ! Toute votre grille est entièrement validée.':
    'Incredible! Your entire card is validated.',
  'Votre combinaison est validée en mode Boîte de nuit / Live !':
    'Your pattern is validated in Nightclub / Live mode!',
  'Toutes les cases de votre objectif ont bien été jouées par le DJ.':
    'All tiles for your target have been played by the DJ.',
  'DOUBLE BINGO !': 'DOUBLE BINGO!',
  'TRIPLE BINGO !': 'TRIPLE BINGO!',
  '1re place !': '1st place!',
  'Aucune ligne complète validée pour le moment.': 'No complete valid line yet.',
  'Vous n’avez pas encore coché toutes vos cases.': 'You have not marked all your squares yet.',
  'Certaines cases cochées ne sont pas encore passées !': 'Some marked tracks have not been played yet!',
  'Impossible de charger les tendances Deezer.': 'Unable to load Deezer trending tracks.',
  'Sélection introuvable.': 'Playlist not found.',
  'Aucun extrait audio Deezer disponible pour cette sélection.': 'No Deezer audio previews available for this playlist.',
  'Pas assez d’extraits audio disponibles pour cette sélection.': 'Not enough audio previews available for this playlist.',
  'Impossible de charger les extraits depuis Deezer pour le moment.': 'Unable to load Deezer previews right now.',
  'Impossible de charger cette sélection Deezer pour le moment.': 'Unable to load this Deezer playlist right now.',
  'Trop de recherches Deezer. Patientez un instant.': 'Too many Deezer searches. Please wait a moment.',
  'Veuillez saisir une recherche valide (1 à 100 caractères).': 'Please enter a valid search query (1 to 100 characters).',
  'Saisissez au moins 2 caractères.': 'Enter at least 2 characters.',
  'La recherche Deezer a échoué. Réessayez dans un instant.': 'Deezer search failed. Please try again shortly.',
  'La recherche Deezer est momentanément indisponible.': 'Deezer search is temporarily unavailable.',
  'Identifiant de playlist invalide.': 'Invalid playlist ID.',
  'Impossible de récupérer cette playlist Deezer.': 'Unable to load this Deezer playlist.',
  'Impossible de charger cette playlist Deezer.': 'Unable to load this Deezer playlist.',
  'Identifiant artiste invalide.': 'Invalid artist ID.',
  'Impossible de charger les titres de cet artiste.': 'Unable to load tracks for this artist.',
  'Trop de requêtes audio. Patientez quelques secondes.': 'Too many audio requests. Wait a few seconds.',
  'Impossible de récupérer l’extrait audio Deezer.': 'Unable to fetch the Deezer audio preview.',
  'Impossible de charger cette pochette.': 'Unable to load this album cover.',
  'Trop de rafraîchissements de titres. Patientez un instant.': 'Too many track refresh requests. Please wait a moment.',
  'Liste de morceaux invalide.': 'Invalid track list.',
  'Impossible de rafraîchir les extraits Deezer.': 'Unable to refresh Deezer previews.',
  'Trop d’analyses audio par minute. Patientez quelques secondes.': 'Too many audio scans per minute. Wait a few seconds.',
  'Erreur temporaire lors de l’analyse audio.': 'Temporary error during audio analysis.',
  'Code de salon invalide.': 'Invalid room code.',
  'Aucun salon actif avec ce code.': 'No active room with this code.',
  'Impossible de vérifier ce salon.': 'Unable to check this room.',
  'Route API introuvable.': 'API route not found.',
  'Erreur temporaire du serveur musical. Réessayez dans un instant.': 'Temporary music server error. Try again shortly.',
  'Trop de requêtes envoyées. Patientez un instant.': 'Too many requests sent. Please wait a moment.',
  'Message invalide.': 'Invalid message.',
  'Le serveur héberge déjà le maximum de salons actifs. Réessayez dans un instant.':
    'Server has reached the max active rooms. Please try again shortly.',
  'Code de salon temporairement occupé. Réessayez pour obtenir un nouveau code.':
    'Room code temporarily busy. Try again to get a new code.',
  'Fichier trop volumineux ou vide (max 1,5 Mo).': 'File is too large or empty (max 1.5 MB).',
  'Fichier JSON invalide ou corrompu.': 'Invalid or corrupted JSON file.',
  'Aucune playlist trouvée dans ce fichier.': 'No playlists found in this file.',
  'Aucune playlist valide trouvée dans cette sauvegarde.': 'No valid playlists found in this backup.',
  'Code invalide (doit commencer par CBPL1:).': 'Invalid code (must start with CBPL1:).',
  'Code de transfert trop long ou incomplet.': 'Transfer code is too long or incomplete.',
  'Aucune playlist détectée dans ce code.': 'No playlist detected in this code.',
  'Aucune playlist valide dans ce code.': 'No valid playlists in this code.',
  'Code de transfert illisible ou tronqué.': 'Transfer code is unreadable or truncated.',
  'Trop de recherches de paroles. Patientez un instant.': 'Too many lyrics searches. Please wait a moment.',
  'Veuillez saisir au moins 2 caractères pour chercher des paroles.': 'Enter at least 2 characters to search for lyrics.',
  'Titre de chanson invalide.': 'Invalid song title.',
  'Impossible de charger les paroles pour le moment.': 'Unable to load lyrics right now.',
  "Vous avez été retiré du salon par l'hôte.": 'You were removed from the room by the host.',
  'Erreur Deezer': 'Deezer error',
  'Recherche impossible.': 'Search failed.',
  'Impossible de joindre le serveur multijoueur. Vérifiez votre connexion ou créez une partie locale.':
    'Unable to reach the multiplayer server. Check your connection or start a local game.',
  'Toutes les cases de votre grille doivent contenir des titres différents.':
    'Every square on your card must contain a unique track.',
  'Tous les morceaux de la playlist ont déjà été joués.': 'All tracks in the playlist have already been played.',
  'Nouvelle manche lancée !': 'New round started!',
  'Partie clôturée.': 'Game ended.',
  'Connexion au serveur musical impossible. Vérifiez votre réseau.':
    'Unable to connect to the music server. Check your network.',
  'Réponse réseau interrompue. Réessayez dans un instant.':
    'Network response interrupted. Please try again shortly.',
  'Réponse vide du serveur musical. Réessayez dans un instant.':
    'Empty response from the music server. Please try again shortly.',
  'Le serveur musical est momentanément indisponible. Rechargez la page ou réessayez.':
    'The music server is temporarily unavailable. Reload the page or try again.',
  'Reconnaissance audio indisponible : clé API Gemini non configurée.':
    'Audio recognition unavailable: Gemini API key is not configured.',
  'Quota de reconnaissance atteint. Réessayez dans un instant.':
    'Recognition quota reached. Please try again shortly.',
  'Clé API Gemini invalide ou refusée.': 'Invalid or rejected Gemini API key.',
  'Impossible d’analyser l’audio ambiant pour le moment.':
    'Unable to analyze ambient audio right now.',
  'Erreur lors du chargement de l’extrait audio.': 'Error loading audio preview.',
  'Requête trop volumineuse.': 'Request payload is too large.',
  'Corps de requête illisible.': 'Unreadable request body.',
  'Corps de requête JSON invalide.': 'Invalid JSON request body.',
  'Reconnaissance IA non configurée (ajoutez GEMINI_API_KEY dans les secrets Cloudflare).':
    'AI audio recognition is not configured (add GEMINI_API_KEY in Cloudflare secrets).',
  'Les salons multijoueurs nécessitent la liaison Durable Object BINGO_ROOMS.':
    'Multiplayer rooms require the BINGO_ROOMS Durable Object binding.',
  'Format audio non pris en charge.': 'Unsupported audio format.',
  'Extrait audio invalide ou trop volumineux.': 'Invalid or oversized audio clip.',
  'Liste des titres de la grille invalide.': 'Invalid card track list.',
  'Aucun titre restant à identifier.': 'No remaining tracks to identify.',
  'Identifiant de titre invalide.': 'Invalid track ID.',
  'Aucun extrait disponible pour ce titre.': 'No audio preview available for this track.',
  'Source audio non autorisée.': 'Unauthorized audio source.',
  'Redirection audio non autorisée.': 'Unauthorized audio redirect.',
  'Redirection audio invalide.': 'Invalid audio redirect.',
  'Redirection vers une source non autorisée.': 'Redirect to an unauthorized source.',
  'Impossible de télécharger l’extrait Deezer.': 'Unable to download Deezer preview.',
  'Taille d’extrait audio inattendue.': 'Unexpected audio preview size.',
  'URL de pochette non autorisée.': 'Unauthorized cover URL.',
  'Redirection image refusée.': 'Image redirect rejected.',
  'Redirection image invalide.': 'Invalid image redirect.',
  'Redirection image non autorisée.': 'Unauthorized image redirect.',
  'Pochette indisponible.': 'Cover image unavailable.',
  'Type de fichier image invalide.': 'Invalid image file type.',
  'Image trop volumineuse.': 'Image file is too large.',
  'Taille d’image inattendue.': 'Unexpected image size.',
};

function mapStageFrToEn(raw: string): string {
  const lower = raw.trim().toLowerCase();
  if (lower === '1 ligne') return '1 Line';
  if (lower === '2 lignes') return '2 Lines';
  if (lower === 'carton plein') return 'Full House';
  return raw;
}

export function translateServerMessage(text: string, lang: AppLanguage): string {
  if (lang === 'fr' || !text) return text;
  if (EXACT_SERVER_TRANSLATIONS_EN[text]) return EXACT_SERVER_TRANSLATIONS_EN[text];

  // Handle anti-spam cooldown suffix on claim detail strings
  const antiSpamSuffix = ' (Anti-spam : pause de 15s.)';
  if (text.endsWith(antiSpamSuffix)) {
    const base = text.slice(0, -antiSpamSuffix.length);
    return `${translateServerMessage(base, lang)} (Anti-spam: 15s cooldown.)`;
  }

  // Dynamic patterns from roomEngine / server / worker
  let m = text.match(/^Il faut au moins (\d+) extraits jouables pour une grille (\d+)×(\d+) \(seulement (\d+) trouvés\)\.$/);
  if (m) return `At least ${m[1]} playable previews are needed for a ${m[2]}×${m[3]} card (only ${m[4]} found).`;

  m = text.match(/^Salon "([^"]+)" introuvable\. Vérifiez le code auprès de l'hôte\.$/);
  if (m) return `Room "${m[1]}" not found. Double-check the code with the host.`;

  m = text.match(/^Morceau n°(\d+) en cours de lecture !$/);
  if (m) return `Track #${m[1]} is now playing!`;

  m = text.match(/^⚡ (.+) est le plus rapide sur ce morceau !$/);
  if (m) return `⚡ ${m[1]} was fastest on this track!`;

  m = text.match(/^Patientez (\d+)s$/);
  if (m) return `Wait ${m[1]}s`;

  m = text.match(/^Cooldown anti-spam actif après un faux Bingo\. Réessayez dans (\d+) secondes?\.$/);
  if (m) return `Anti-spam cooldown active after a false Bingo. Try again in ${m[1]} second${m[1] === '1' ? '' : 's'}.`;

  m = text.match(/^(.+) a rejoint le salon !$/);
  if (m) return `${m[1]} joined the room!`;

  m = text.match(/^(.+) a validé sa grille personnalisée !$/);
  if (m) return `${m[1]} saved their custom card!`;

  m = text.match(/^(.+) a validé sa grille personnalisée \((\d+) titres dans le tirage\)\.$/);
  if (m) return `${m[1]} locked in their custom card (${m[2]} tracks in the draw pool).`;

  m = text.match(/^(.+) a été retiré du salon\.$/);
  if (m) return `${m[1]} was removed from the room.`;

  m = text.match(/^(.+) est maintenant l’hôte DJ !$/);
  if (m) return `${m[1]} is now the DJ host!`;

  m = text.match(/^(.+) a repris les commandes DJ !$/);
  if (m) return `${m[1]} took over DJ controls!`;

  m = text.match(/^PALIER (\d+)\/3 \((.+)\) remporté par (.+) ! Cap sur : (.+) !$/);
  if (m) return `STAGE ${m[1]}/3 (${mapStageFrToEn(m[2])}) won by ${m[3]}! Next up: ${mapStageFrToEn(m[4])}!`;

  m = text.match(/^GRAND FINAL · (.+) remporte le Carton Plein !$/);
  if (m) return `GRAND FINALE · ${m[1]} wins the Full House!`;

  m = text.match(/^PALIER (\d+)\/3 : (.+) !$/);
  if (m) return `STAGE ${m[1]}/3: ${mapStageFrToEn(m[2]).toUpperCase()}!`;

  m = text.match(/^Bravo ! La partie continue immédiatement pour le palier suivant : (.+)\.$/);
  if (m) return `Nice! The game continues right away for the next stage: ${mapStageFrToEn(m[1])}.`;

  m = text.match(/^(.+) a tenté le palier (.+) trop tôt !$/);
  if (m) return `${m[1]} claimed the ${mapStageFrToEn(m[2])} stage too early!`;

  m = text.match(/^(.+) a remporté (.+) !$/);
  if (m) return `${m[1]} won ${m[2]}!`;

  m = text.match(/^BINGO ! (.+) remporte la 1re place !$/);
  if (m) return `BINGO! ${m[1]} wins 1st place!`;

  m = text.match(/^BINGO VALIDÉ ! (.+) remporte la partie !$/);
  if (m) return `BINGO VALIDATED! ${m[1]} wins the game!`;

  m = text.match(/^BINGO ! (.+) décroche la (\d+)e place !$/);
  if (m) return `BINGO! ${m[1]} takes #${m[2]} place!`;

  m = text.match(/^CARTON PLEIN ! (.+) a complété toute sa grille !$/);
  if (m) return `FULL HOUSE! ${m[1]} completed their entire card!`;

  m = text.match(/^NOUVEAU BINGO pour (.+) \((\d+) lignes?\) !$/);
  if (m) return `NEW BINGO for ${m[1]} (${m[2]} line${m[2] === '1' ? '' : 's'})!`;

  m = text.match(/^NOUVEAU BINGO \((\d+) lignes?\) !$/);
  if (m) return `NEW BINGO (${m[1]} line${m[1] === '1' ? '' : 's'})!`;

  m = text.match(/^BINGO ! (\d+)e place !$/);
  if (m) return `BINGO! #${m[1]} place!`;

  m = text.match(/^Nouvelle combinaison validée ! Vous totalisez maintenant (\d+) lignes?\.$/);
  if (m) return `New pattern validated! You now have ${m[1]} line${m[1] === '1' ? '' : 's'}.`;

  m = text.match(/^(.+) a crié BINGO trop vite \((\d+) cases? non encore jouées?\) !$/);
  if (m) return `${m[1]} called BINGO too early (${m[2]} tile${m[2] === '1' ? '' : 's'} not played yet)!`;

  m = text.match(/^(.+) tente une nouvelle ligne, mais elle n'est pas encore complète !$/);
  if (m) return `${m[1]} tried to claim a new line, but it's not complete yet!`;

  m = text.match(/^(.+) a crié BINGO, mais l’objectif n’est pas encore atteint !$/);
  if (m) return `${m[1]} called BINGO, but the target hasn't been reached yet!`;

  m = text.match(/^Attention : (\d+) cases? cochées? n’(?:ont|a) pas encore été tirées? par le DJ ! Vérifiez l’historique des titres\.$/);
  if (m) {
    return `Careful: ${m[1]} marked tile${m[1] === '1' ? ' has' : 's have'} not been drawn by the DJ yet! Check the played tracks list.`;
  }

  m = text.match(/^Attention : (\d+) cases? cochées? n’(?:ont|a) pas encore été tirées? par le DJ !$/);
  if (m) {
    return `Careful: ${m[1]} marked tile${m[1] === '1' ? ' has' : 's have'} not been drawn by the DJ yet!`;
  }

  m = text.match(/^Palier en cours non atteint : il faut (.+)\.$/);
  if (m) {
    const target =
      m[1] === '1 ligne complète (palier 1/3)'
        ? '1 complete line (stage 1/3)'
        : m[1] === '2 lignes complètes (palier 2/3)'
          ? '2 complete lines (stage 2/3)'
          : 'every square on the card (stage 3/3)';
    return `Current stage not reached: you need ${target}.`;
  }

  m = text.match(/^Vous avez déjà validé (\d+) lignes?\. Complétez une nouvelle ligne, colonne ou diagonale pour recrier Bingo !$/);
  if (m) {
    return `You already validated ${m[1]} line${m[1] === '1' ? '' : 's'}. Complete a new row, column, or diagonal to claim Bingo again!`;
  }

  m = text.match(/^Objectif non atteint : il faut (.+) entièrement cochée( avec des titres déjà passés)?\.$/);
  if (m) {
    const target =
      m[1] === '1 ligne complète (horizontale, verticale ou diagonale)'
        ? '1 complete line (horizontal, vertical, or diagonal)'
        : m[1] === '2 lignes complètes'
          ? '2 complete lines'
          : 'every square on your card';
    return m[2]
      ? `Target not reached: you need ${target} fully marked with already-played tracks.`
      : `Target not reached: you need ${target} fully marked.`;
  }

  m = text.match(/^Faux Bingo de (.+) !$/);
  if (m) return `False Bingo by ${m[1]}!`;

  m = text.match(/^Patientez encore (\d+)s avant un nouvel essai\.$/);
  if (m) return `Wait ${m[1]}s before trying again.`;

  m = text.match(/^BINGO \((\d+)e place\) !$/);
  if (m) return `BINGO (#${m[1]} place)!`;

  m = text.match(/^(.+) remporte l’étape (.+) !$/);
  if (m) return `${m[1]} wins stage ${mapStageFrToEn(m[2])}!`;

  return text;
}

interface I18nContextValue {
  lang: AppLanguage;
  isEn: boolean;
  setLang: (lang: AppLanguage) => void;
  toggleLang: () => void;
  tr: (fr: string, en: string) => string;
  ts: (serverText: string) => string;
  getPresetCopy: (id: string, fallbackTitle: string, fallbackSubtitle: string, fallbackCategory: string) => {
    title: string;
    subtitle: string;
    category: string;
  };
  getTeamName: (teamId: TeamId, fallbackFr: string) => string;
  getStageName: (stage: StageKey) => string;
  getWinModeName: (mode: WinMode) => string;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export const I18nProvider: React.FC<{children: React.ReactNode}> = ({children}) => {
  const [manualOverride, setManualOverride] = useState<boolean>(() => readSavedLanguage() !== null);
  const [lang, setLangState] = useState<AppLanguage>(() => detectInitialLanguage());

  useEffect(() => {
    document.documentElement.lang = lang;
    document.title =
      lang === 'en'
        ? 'ChronoBingo — Multiplayer Music Bingo & Karaoke'
        : 'ChronoBingo — Bingo musical & Karaoké entre amis';
  }, [lang]);

  useEffect(() => {
    if (manualOverride || typeof window === 'undefined') return;
    const handleLanguageChange = () => {
      setLangState(detectBrowserLanguage());
    };
    window.addEventListener('languagechange', handleLanguageChange);
    return () => window.removeEventListener('languagechange', handleLanguageChange);
  }, [manualOverride]);

  const setLang = useCallback((next: AppLanguage) => {
    setManualOverride(true);
    setLangState(next);
    try {
      localStorage.setItem(LANG_STORAGE_KEY, next);
    } catch {
      // Ignore storage restrictions
    }
  }, []);

  const toggleLang = useCallback(() => {
    setManualOverride(true);
    setLangState((prev) => {
      const next: AppLanguage = prev === 'fr' ? 'en' : 'fr';
      try {
        localStorage.setItem(LANG_STORAGE_KEY, next);
      } catch {
        // Ignore storage restrictions
      }
      return next;
    });
  }, []);

  const tr = useCallback(
    (fr: string, en: string) => (lang === 'en' ? en : fr),
    [lang]
  );

  const ts = useCallback(
    (serverText: string) => translateServerMessage(serverText, lang),
    [lang]
  );

  const getPresetCopy = useCallback(
    (id: string, fallbackTitle: string, fallbackSubtitle: string, fallbackCategory: string) => {
      if (lang === 'en' && PRESET_TRANSLATIONS_EN[id]) {
        return PRESET_TRANSLATIONS_EN[id];
      }
      return {title: fallbackTitle, subtitle: fallbackSubtitle, category: fallbackCategory};
    },
    [lang]
  );

  const getTeamName = useCallback(
    (teamId: TeamId, fallbackFr: string) => (lang === 'en' ? TEAM_NAMES_EN[teamId] : fallbackFr),
    [lang]
  );

  const getStageName = useCallback(
    (stage: StageKey) => {
      if (lang === 'en') {
        if (stage === 'line') return '1 Line';
        if (stage === 'two_lines') return '2 Lines';
        return 'Full House';
      }
      if (stage === 'line') return '1 Ligne';
      if (stage === 'two_lines') return '2 Lignes';
      return 'Carton plein';
    },
    [lang]
  );

  const getWinModeName = useCallback(
    (mode: WinMode) => {
      if (lang === 'en') {
        if (mode === 'line') return '1 Line';
        if (mode === 'two_lines') return '2 Lines';
        if (mode === 'full_house') return 'Full House';
        return 'Stages 1→2→Full';
      }
      if (mode === 'line') return '1 Ligne';
      if (mode === 'two_lines') return '2 Lignes';
      if (mode === 'full_house') return 'Carton plein';
      return 'Paliers 1→2→Plein';
    },
    [lang]
  );

  const value = useMemo<I18nContextValue>(
    () => ({
      lang,
      isEn: lang === 'en',
      setLang,
      toggleLang,
      tr,
      ts,
      getPresetCopy,
      getTeamName,
      getStageName,
      getWinModeName,
    }),
    [lang, setLang, toggleLang, tr, ts, getPresetCopy, getTeamName, getStageName, getWinModeName]
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
};

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) {
    throw new Error('useI18n must be used within I18nProvider');
  }
  return ctx;
}
