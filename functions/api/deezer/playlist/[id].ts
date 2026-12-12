import {
  deduplicateTracks,
  fetchDeezerJson,
  normalizeTrack,
} from '../../../../src/shared/deezer.ts';
import type {BingoTrack} from '../../../../src/types/bingo.ts';
import {jsonResponse, type PagesHandler} from '../../../_shared.ts';

export const onRequestGet: PagesHandler<{id: string}> = async (context) => {
  const id = String(context.params.id || '').trim();
  if (!/^\d{1,15}$/.test(id)) {
    return jsonResponse({error: 'Identifiant de playlist invalide.'}, 400);
  }

  try {
    const [meta, trackPage] = await Promise.all([
      fetchDeezerJson(`/playlist/${id}`),
      fetchDeezerJson(`/playlist/${id}/tracks?limit=100`),
    ]);
    const items = Array.isArray(trackPage.data) ? trackPage.data : [];
    const tracks = deduplicateTracks(
      items
        .map((item) => normalizeTrack(item as Record<string, unknown>))
        .filter((t): t is BingoTrack => t !== null)
    );
    return jsonResponse(
      {
        id: Number(id),
        title: typeof meta.title === 'string' ? meta.title : 'Playlist Deezer',
        tracks,
      },
      200,
      {'Cache-Control': 'public, max-age=300'}
    );
  } catch {
    return jsonResponse({error: 'Impossible de charger cette playlist Deezer.'}, 502);
  }
};
