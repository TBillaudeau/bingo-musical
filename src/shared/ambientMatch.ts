export const ALLOWED_AUDIO_MIMES = new Set([
  'audio/webm',
  'audio/mp4',
  'audio/ogg',
  'audio/wav',
  'audio/mpeg',
  'audio/aac',
]);

export const BLIND_AUDIO_PROMPT =
  `Écoute cet extrait audio capté par microphone dans une pièce ou une soirée.\n` +
  `Règles ANTI-FAUX POSITIFS (très strictes) :\n` +
  `1. Indique musicDetected = true UNIQUEMENT si de la vraie musique (chant, mélodie, refrain ou instrumental clairement audible) est présente. Si ce sont surtout des conversations, du bruit ambiant, du souffle, des claquements ou des basses indistinctes, mets musicDetected = false et laisse tous les champs texte vides.\n` +
  `2. Dans heardLyrics, transcris uniquement les mots réellement et clairement chantés que tu entends (sinon laisse ""). N'invente jamais de paroles.\n` +
  `3. N'indique heardSong et heardArtist QUE si tu reconnais formellement la chanson exacte grâce aux paroles entendues ou à une mélodie célèbre indubitable.\n` +
  `4. En cas du moindre doute, laisse heardSong = "", heardArtist = "" et confidence = 0. Ne devine JAMAIS au hasard.`;

export const BLIND_AUDIO_SYSTEM_INSTRUCTION =
  'Tu es un détecteur musical strict et sceptique. Tu préfères toujours renvoyer un titre vide plutôt que de deviner une mauvaise chanson sur du bruit ambiant. Réponds uniquement en JSON structuré.';

export interface AmbientCandidate {
  cellIndex: number;
  title: string;
  artist: string;
}

export interface BlindMatchResult {
  cellIndex: number;
  strong: boolean;
}

export function sanitizePromptField(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

export function validateAmbientRequestBody(body: unknown):
  | {
      ok: true;
      audioBase64: string;
      normalizedMime: string;
      candidates: AmbientCandidate[];
      allowedIndices: Set<number>;
    }
  | {ok: false; status: number; error: string} {
  const rec = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const rawBase64 = typeof rec.audioBase64 === 'string' ? rec.audioBase64.trim() : '';
  const rawMime = typeof rec.mimeType === 'string' ? rec.mimeType.trim() : '';
  const normalizedMime = rawMime.split(';')[0].trim().toLowerCase();

  if (!ALLOWED_AUDIO_MIMES.has(normalizedMime)) {
    return {ok: false, status: 400, error: 'Format audio non pris en charge.'};
  }

  if (
    rawBase64.length < 1000 ||
    rawBase64.length > 1_200_000 ||
    !/^[A-Za-z0-9+/=]+$/.test(rawBase64)
  ) {
    return {ok: false, status: 400, error: 'Extrait audio invalide ou trop volumineux.'};
  }

  const rawCandidates = Array.isArray(rec.candidates) ? rec.candidates : [];
  if (rawCandidates.length === 0 || rawCandidates.length > 25) {
    return {ok: false, status: 400, error: 'Liste des titres de la grille invalide.'};
  }

  const candidates: AmbientCandidate[] = [];
  const allowedIndices = new Set<number>();
  for (const item of rawCandidates) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const cellIndex = Number(obj.cellIndex);
    const title = sanitizePromptField(obj.title, 120);
    const artist = sanitizePromptField(obj.artist, 80);
    if (
      !Number.isInteger(cellIndex) ||
      cellIndex < 0 ||
      cellIndex > 24 ||
      !title ||
      allowedIndices.has(cellIndex)
    ) {
      continue;
    }
    allowedIndices.add(cellIndex);
    candidates.push({cellIndex, title, artist});
  }

  if (candidates.length === 0) {
    return {ok: false, status: 400, error: 'Aucun titre restant à identifier.'};
  }

  return {ok: true, audioBase64: rawBase64, normalizedMime, candidates, allowedIndices};
}

function normalizeMusicText(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(
      /\((?:[^)]*(?:feat|ft\.|remix|edit|remaster|version|live|mix|mono|stereo|explicit)[^)]*)\)/g,
      ' '
    )
    .replace(
      /\[(?:[^\]]*(?:feat|ft\.|remix|edit|remaster|version|live|mix)[^\]]*)\]/g,
      ' '
    )
    .replace(
      /\s*-\s*(?:radio edit|single version|album version|remaster(?:ed)?(?:\s+\d{4})?|remix|live|extended|acoustic).*$/g,
      ' '
    )
    .replace(/\b(?:feat\.?|ft\.?)\s+.+$/g, ' ')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenizeMusicText(normalized: string): string[] {
  if (!normalized) return [];
  const rawTokens = normalized.split(' ').filter(Boolean);
  const meaningful = rawTokens.filter((t) => t.length >= 2);
  return meaningful.length > 0 ? meaningful : rawTokens;
}

function tokenOverlapScore(a: string[], b: string[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  let matchesA = 0;
  for (const ta of a) {
    if (
      b.some(
        (tb) =>
          tb === ta ||
          (ta.length >= 4 && tb.length >= 4 && (tb.startsWith(ta) || ta.startsWith(tb)))
      )
    ) {
      matchesA++;
    }
  }
  let matchesB = 0;
  for (const tb of b) {
    if (
      a.some(
        (ta) =>
          ta === tb ||
          (ta.length >= 4 && tb.length >= 4 && (ta.startsWith(tb) || tb.startsWith(ta)))
      )
    ) {
      matchesB++;
    }
  }
  return (matchesA + matchesB) / (a.length + b.length);
}

export function findBlindGridMatch(
  heardSong: string,
  heardArtist: string,
  candidates: AmbientCandidate[]
): BlindMatchResult | null {
  const normHeardTitle = normalizeMusicText(heardSong);
  const normHeardArtist = normalizeMusicText(heardArtist);
  if (normHeardTitle.length < 2) return null;

  const heardTitleTokens = tokenizeMusicText(normHeardTitle);
  const heardArtistTokens = tokenizeMusicText(normHeardArtist);

  let best: {cellIndex: number; score: number; strong: boolean} | null = null;

  for (const cand of candidates) {
    const normCandTitle = normalizeMusicText(cand.title);
    const normCandArtist = normalizeMusicText(cand.artist);
    if (!normCandTitle) continue;

    const candTitleTokens = tokenizeMusicText(normCandTitle);
    const candArtistTokens = tokenizeMusicText(normCandArtist);

    const exactTitle = normHeardTitle === normCandTitle;
    const containedTitle =
      (normHeardTitle.length >= 5 && normCandTitle.includes(normHeardTitle)) ||
      (normCandTitle.length >= 5 && normHeardTitle.includes(normCandTitle));
    const titleTokenScore = tokenOverlapScore(heardTitleTokens, candTitleTokens);
    const titleScore = exactTitle
      ? 1.0
      : containedTitle
        ? Math.max(0.86, titleTokenScore)
        : titleTokenScore;

    const exactOrContainedArtist = Boolean(
      normHeardArtist &&
        normCandArtist &&
        (normHeardArtist === normCandArtist ||
          (normHeardArtist.length >= 4 && normCandArtist.includes(normHeardArtist)) ||
          (normCandArtist.length >= 4 && normHeardArtist.includes(normCandArtist)))
    );
    const artistTokenScore =
      heardArtistTokens.length > 0 && candArtistTokens.length > 0
        ? tokenOverlapScore(heardArtistTokens, candArtistTokens)
        : 0;
    const artistScore = exactOrContainedArtist ? 1.0 : artistTokenScore;

    const bothTitleAndArtist = titleScore >= 0.8 && artistScore >= 0.5;
    const exactMultiWordTitleNoConflict =
      exactTitle &&
      normHeardTitle.length >= 7 &&
      heardTitleTokens.length >= 2 &&
      (!normHeardArtist || artistScore >= 0.35);

    if (!bothTitleAndArtist && !exactMultiWordTitleNoConflict) continue;

    const combinedScore = titleScore * 0.65 + artistScore * 0.35;
    const strong = titleScore >= 0.86 && artistScore >= 0.6;

    if (!best || combinedScore > best.score) {
      best = {cellIndex: cand.cellIndex, score: combinedScore, strong};
    }
  }

  return best ? {cellIndex: best.cellIndex, strong: best.strong} : null;
}

export function buildAmbientIdentifyResult(
  parsed: Record<string, unknown>,
  candidates: AmbientCandidate[],
  allowedIndices: Set<number>
) {
  const musicDetected = Boolean(parsed.musicDetected);
  const heardLyrics = sanitizePromptField(parsed.heardLyrics, 140);
  const heardSong = sanitizePromptField(parsed.heardSong, 120);
  const heardArtist = sanitizePromptField(parsed.heardArtist, 80);
  const confidence = Math.max(
    0,
    Math.min(100, Math.round(Number(parsed.confidence) || 0))
  );

  let matchedCellIndex = -1;
  let suggestedCellIndex = -1;

  const hasStrongSignal =
    musicDetected &&
    heardSong.length >= 2 &&
    confidence >= 78 &&
    (heardLyrics.length >= 6 || confidence >= 90);

  if (hasStrongSignal) {
    const blindMatch = findBlindGridMatch(heardSong, heardArtist, candidates);
    if (blindMatch && allowedIndices.has(blindMatch.cellIndex)) {
      if (blindMatch.strong && confidence >= 90) {
        matchedCellIndex = blindMatch.cellIndex;
      } else {
        suggestedCellIndex = blindMatch.cellIndex;
      }
    }
  }

  return {
    musicDetected,
    heardSong: confidence >= 75 ? heardSong : '',
    heardArtist: confidence >= 75 ? heardArtist : '',
    matchedCellIndex,
    suggestedCellIndex,
    confidence,
    reason: sanitizePromptField(parsed.reason, 140),
  };
}
