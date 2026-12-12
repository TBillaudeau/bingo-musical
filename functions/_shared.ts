export interface PagesEnv {
  GEMINI_API_KEY?: string;
  GEMINI_MODEL?: string;
  ALLOWED_ORIGIN?: string;
}

export interface PagesContext<
  Params extends Record<string, string> = Record<string, string>,
> {
  request: Request;
  env: PagesEnv;
  params: Params;
  waitUntil: (promise: Promise<unknown>) => void;
  next: (input?: Request | string, init?: RequestInit) => Promise<Response>;
}

export type PagesHandler<
  Params extends Record<string, string> = Record<string, string>,
> = (context: PagesContext<Params>) => Response | Promise<Response>;

export function jsonResponse(
  data: unknown,
  status = 200,
  extraHeaders?: Record<string, string>
): Response {
  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
  });
  if (extraHeaders) {
    for (const [k, v] of Object.entries(extraHeaders)) {
      headers.set(k, v);
    }
  }
  return new Response(JSON.stringify(data), {status, headers});
}
