import {
  deduplicateTracks,
  fetchDeezerJson,
  normalizeTrack,
} from '../../../../../src/shared/deezer.ts';
import type {BingoTrack} from '../../../../../src/types/bingo.ts';
import {jsonResponse, type PagesHandler} from '../../../../_shared.ts';

export const onRequestGet: PagesHandler<{id: string}> = async (context) => {
  const id = String(context.params.id || '').trim();
  if (!/^\d{1,15}$/.test(id)) {
    return jsonResponse({error: 'Identifiant d’artiste invalide.'}, 400);
  }

  try {
    const data = await fetchDeezerJson(`/artist/${id}/top?limit=50`);
    const items = Array.isArray(data.data) ? data.data : [];
    const tracks = deduplicateTracks(
      items
        .map((item) => normalizeTrack(item as Record<string, unknown>))
        .filter((t): t is BingoTrack => t !== null)
    );
    return jsonResponse({tracks}, 200, {'Cache-Control': 'public, max-age=300'});
  } catch {
    return jsonResponse(
      {error: 'Impossible de charger les titres de cet artiste.'},
      502
    );
  }
};
