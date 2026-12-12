import {PUBLIC_PRESETS} from '../../../src/shared/presets.ts';
import {jsonResponse, type PagesHandler} from '../../_shared.ts';

export const onRequestGet: PagesHandler = () => {
  return jsonResponse(
    {presets: PUBLIC_PRESETS},
    200,
    {'Cache-Control': 'public, max-age=3600'}
  );
};
