import {searchDeezerCatalog} from '../../../src/shared/deezer.ts';
import {jsonResponse, type PagesHandler} from '../../_shared.ts';

export const onRequestGet: PagesHandler = async (context) => {
  const url = new URL(context.request.url);
  const rawQ = String(url.searchParams.get('q') || '').trim().slice(0, 80);
  const rawType = String(url.searchParams.get('type') || 'playlist');
  const searchType =
    rawType === 'track' || rawType === 'artist' ? rawType : 'playlist';

  if (rawQ.length < 2) {
    return jsonResponse({error: 'Saisissez au moins 2 caractères.'}, 400);
  }

  try {
    const result = await searchDeezerCatalog(rawQ, searchType);
    return jsonResponse(result, 200, {'Cache-Control': 'public, max-age=120'});
  } catch {
    return jsonResponse(
      {error: 'La recherche Deezer est momentanément indisponible.'},
      502
    );
  }
};
