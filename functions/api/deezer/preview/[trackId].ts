import {fetchDeezerPreviewAudio} from '../../../../src/shared/deezer.ts';
import {jsonResponse, type PagesHandler} from '../../../_shared.ts';

export const onRequestGet: PagesHandler<{trackId: string}> = async (context) => {
  const trackId = String(context.params.trackId || '').trim();
  try {
    const result = await fetchDeezerPreviewAudio(trackId);
    if (!result.ok) {
      return jsonResponse({error: result.error}, result.status);
    }
    return new Response(result.bytes, {
      status: 200,
      headers: {
        'Content-Type': 'audio/mpeg',
        'Cache-Control': 'public, max-age=300',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch {
    return jsonResponse(
      {error: 'Impossible de récupérer l’extrait audio Deezer.'},
      502
    );
  }
};
