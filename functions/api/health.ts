import {jsonResponse, type PagesHandler} from '../_shared.ts';

export const onRequestGet: PagesHandler = () => {
  return jsonResponse({ok: true, runtime: 'cloudflare-pages'});
};
