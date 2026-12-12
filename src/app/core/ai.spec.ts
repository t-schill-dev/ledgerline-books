import { AiClient, chunk, confidenceLabel, documentProblem, toBase64 } from './ai';

function client(res: Response | Error, token: string | null = 'tok') {
  const calls: { url: string; init?: RequestInit }[] = [];
  const doFetch = (async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    if (res instanceof Error) throw res;
    return res.clone();
  }) as unknown as typeof fetch;
  return {
    ai: new AiClient('https://ai.test', { accessToken: async () => token }, doFetch),
    calls,
  };
}

describe('AiClient', () => {
  it('sends the signed-in token and the ids', async () => {
    const { ai, calls } = client(
      new Response(
        JSON.stringify({ suggestions: [], skipped: [], usage: { spent_cents: 0, cap_cents: 500 } }),
      ),
    );
    await ai.categorize('b1', ['t1']);
    expect(calls[0].url).toBe('https://ai.test/v1/categorize');
    expect((calls[0].init!.headers as Record<string, string>)['authorization']).toBe('Bearer tok');
    expect(JSON.parse(calls[0].init!.body as string)).toEqual({
      business_id: 'b1',
      transaction_ids: ['t1'],
    });
  });
  it('shows the service message when it refuses', async () => {
    const { ai } = client(
      new Response(JSON.stringify({ error: { message: 'Limit reached' } }), { status: 402 }),
    );
    await expect(ai.categorize('b1', ['t1'])).rejects.toThrow('Limit reached');
  });
  it('needs a sign-in and does not call out without one', async () => {
    const { ai, calls } = client(new Response('{}'), null);
    await expect(ai.usage('b1')).rejects.toThrow('Sign in again');
    expect(calls).toHaveLength(0);
  });
  it('explains a network failure', async () => {
    const { ai } = client(new Error('offline'));
    await expect(ai.usage('b1')).rejects.toThrow('Could not reach');
  });
});

describe('helpers', () => {
  it('chunks', () => expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]));
  it('labels confidence', () => {
    expect(confidenceLabel(0.934)).toBe('93% sure');
    expect(confidenceLabel(null)).toBe('');
  });
});

describe('documents', () => {
  it('accepts photos and PDFs within the size limits', () => {
    expect(documentProblem({ type: 'image/png', size: 4_000_000 })).toBeNull();
    expect(documentProblem({ type: 'application/pdf', size: 9_000_000 })).toBeNull();
  });
  it('rejects other types and big files in plain words', () => {
    expect(documentProblem({ type: 'text/csv', size: 10 })).toContain('photo');
    expect(documentProblem({ type: 'image/png', size: 5_000_001 })).toContain('5 MB');
    expect(documentProblem({ type: 'application/pdf', size: 10_000_001 })).toContain('10 MB');
  });
  it('encodes files as base64', async () => {
    expect(await toBase64(new Blob(['hello']))).toBe('aGVsbG8=');
    const big = new Blob([new Uint8Array(100_000).fill(65)]);
    expect((await toBase64(big)).length).toBe(Math.ceil(100_000 / 3) * 4);
  });
  it('sends the file type and contents to the worker', async () => {
    let sent: Record<string, unknown> = {};
    const ai = new AiClient(
      'https://ai.test',
      { accessToken: async () => 'tok' },
      (async (_u: string, init?: RequestInit) => {
        sent = JSON.parse(init!.body as string);
        return new Response(JSON.stringify({ drafts: [], warnings: [] }));
      }) as unknown as typeof fetch,
    );
    await ai.readDocument('b1', new Blob(['hello'], { type: 'image/png' }));
    expect(sent).toEqual({ business_id: 'b1', media_type: 'image/png', data: 'aGVsbG8=' });
  });
});
