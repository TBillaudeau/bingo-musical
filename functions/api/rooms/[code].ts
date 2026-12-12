import {jsonResponse, type PagesHandler} from '../../_shared.ts';

export const onRequestGet: PagesHandler<{code: string}> = (context) => {
  const code = String(context.params.code || '').toUpperCase().trim();
  if (!/^[A-Z0-9]{4}$/.test(code)) {
    return jsonResponse({error: 'Code salon invalide.'}, 400);
  }
  return jsonResponse(
    {
      error:
        'Les salons multijoueurs à distance nécessitent un serveur WebSocket configuré (VITE_WS_URL).',
    },
    501
  );
};
