import {fetchTracksForPreset} from '../../../../src/shared/deezer.ts';
import {CURATED_PRESETS} from '../../../../src/shared/presets.ts';
import {jsonResponse, type PagesHandler} from '../../../_shared.ts';

export const onRequestGet: PagesHandler<{presetId: string}> = async (context) => {
  const presetId = String(context.params.presetId || '').trim();
  const preset = CURATED_PRESETS.find((p) => p.id === presetId);
  if (!preset) {
    return jsonResponse({error: 'Sélection introuvable.'}, 404);
  }

  try {
    const tracks = await fetchTracksForPreset(preset);
    if (tracks.length < 9) {
      return jsonResponse(
        {error: 'Pas assez d’extraits audio disponibles pour cette sélection.'},
        502
      );
    }
    return jsonResponse(
      {
        preset: {
          id: preset.id,
          title: preset.title,
          subtitle: preset.subtitle,
          category: preset.category,
          accent: preset.accent,
        },
        tracks,
      },
      200,
      {'Cache-Control': 'public, max-age=300'}
    );
  } catch {
    return jsonResponse(
      {error: 'Impossible de charger cette sélection Deezer pour le moment.'},
      502
    );
  }
};
