import {
  BLIND_AUDIO_PROMPT,
  BLIND_AUDIO_SYSTEM_INSTRUCTION,
  buildAmbientIdentifyResult,
  validateAmbientRequestBody,
} from '../../../src/shared/ambientMatch.ts';
import {jsonResponse, type PagesHandler} from '../../_shared.ts';

const DEFAULT_GEMINI_MODEL = 'gemini-2.5-flash';

export const onRequestPost: PagesHandler = async (context) => {
  const apiKey = context.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    return jsonResponse(
      {
        error:
          'Reconnaissance IA non configurée (ajoutez GEMINI_API_KEY dans les secrets Cloudflare Pages).',
      },
      503
    );
  }

  let body: unknown;
  try {
    body = await context.request.json();
  } catch {
    return jsonResponse({error: 'Corps de requête JSON invalide.'}, 400);
  }

  const validated = validateAmbientRequestBody(body);
  if (!validated.ok) {
    return jsonResponse({error: validated.error}, validated.status);
  }

  const rawModel = context.env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL;
  const model = /^[a-zA-Z0-9._-]{3,64}$/.test(rawModel)
    ? rawModel
    : DEFAULT_GEMINI_MODEL;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 14000);

  try {
    const geminiResp = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify({
          systemInstruction: {
            parts: [{text: BLIND_AUDIO_SYSTEM_INSTRUCTION}],
          },
          contents: [
            {
              role: 'user',
              parts: [
                {
                  inlineData: {
                    mimeType: validated.normalizedMime,
                    data: validated.audioBase64,
                  },
                },
                {text: BLIND_AUDIO_PROMPT},
              ],
            },
          ],
          generationConfig: {
            temperature: 0.0,
            responseMimeType: 'application/json',
            responseSchema: {
              type: 'OBJECT',
              properties: {
                musicDetected: {type: 'BOOLEAN'},
                heardLyrics: {type: 'STRING'},
                heardSong: {type: 'STRING'},
                heardArtist: {type: 'STRING'},
                confidence: {type: 'INTEGER'},
                reason: {type: 'STRING'},
              },
              required: [
                'musicDetected',
                'heardLyrics',
                'heardSong',
                'heardArtist',
                'confidence',
                'reason',
              ],
            },
          },
        }),
      }
    );

    if (!geminiResp.ok) {
      return jsonResponse(
        {error: 'Erreur temporaire lors de l’analyse audio.'},
        502
      );
    }

    const payload = (await geminiResp.json()) as {
      candidates?: Array<{
        content?: {parts?: Array<{text?: string}>};
      }>;
    };
    const text = payload.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
    const parsed = JSON.parse(text) as Record<string, unknown>;

    return jsonResponse(
      buildAmbientIdentifyResult(parsed, validated.candidates, validated.allowedIndices)
    );
  } catch {
    return jsonResponse(
      {error: 'Erreur temporaire lors de l’analyse audio.'},
      502
    );
  } finally {
    clearTimeout(timeout);
  }
};
