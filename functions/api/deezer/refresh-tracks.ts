import {refreshDeezerTracks} from '../../../src/shared/deezer.ts';
import {jsonResponse, type PagesHandler} from '../../_shared.ts';

export const onRequestPost: PagesHandler = async (context) => {
  let body: Record<string, unknown>;
  try {
    body = (await context.request.json()) as Record<string, unknown>;
  } catch {
    return jsonResponse({error: 'Corps de requête JSON invalide.'}, 400);
  }

  const rawIds = Array.isArray(body?.ids) ? body.ids : [];
  const validIds = Array.from(
    new Set(
      rawIds
        .map((n) => Number(n))
        .filter((n) => Number.isInteger(n) && n > 0)
    )
  ).slice(0, 60);

  if (validIds.length === 0) {
    return jsonResponse({tracks: []});
  }

  try {
    const tracks = await refreshDeezerTracks(validIds);
    return jsonResponse({tracks});
  } catch {
    return jsonResponse(
      {error: 'Impossible de rafraîchir les extraits Deezer.'},
      502
    );
  }
};
