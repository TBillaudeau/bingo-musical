import {fetchTrendingTracks} from '../../../src/shared/deezer.ts';
import {jsonResponse, type PagesHandler} from '../../_shared.ts';

export const onRequestGet: PagesHandler = async () => {
  try {
    const tracks = await fetchTrendingTracks();
    return jsonResponse(
      {tracks},
      200,
      {'Cache-Control': 'public, max-age=300'}
    );
  } catch {
    return jsonResponse(
      {error: 'Impossible de charger les tendances Deezer.'},
      502
    );
  }
};
