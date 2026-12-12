/** An error that becomes a JSON response. Messages are written for the app to show as they are. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export function json(body: unknown, status = 200, headers: HeadersInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers },
  });
}

export function errorResponse(e: unknown, headers: HeadersInit = {}): Response {
  if (e instanceof HttpError)
    return json({ error: { code: e.code, message: e.message } }, e.status, headers);
  console.error('unexpected error', e instanceof Error ? e.message : e);
  return json(
    { error: { code: 'server_error', message: 'Something went wrong. Try again in a moment.' } },
    500,
    headers,
  );
}
