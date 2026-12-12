import { AiClient, chunk, confidenceLabel } from './ai';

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
