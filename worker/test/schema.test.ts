import { describe, expect, it } from 'vitest';
import { Db } from '../src/db';

function capture() {
  const seen: { url: string; headers: Headers }[] = [];
  const f: typeof fetch = async (input, init) => {
    seen.push({ url: String(input), headers: new Headers(init?.headers) });
    return new Response('[]', { status: 200 });
  };
  return { seen, f };
}

describe('database schema', () => {
  it('uses the default (production) schema when none is set', async () => {
    const { seen, f } = capture();
    await new Db(
      { SUPABASE_URL: 'https://x.supabase.co', SUPABASE_ANON_KEY: 'k' },
      'tok',
      f,
    ).select('accounts', '');
    expect(seen[0]?.headers.get('accept-profile')).toBeNull();
    expect(seen[0]?.headers.get('content-profile')).toBeNull();
  });

  it('asks PostgREST for the test schema when SUPABASE_SCHEMA is "test"', async () => {
    const { seen, f } = capture();
    const db = new Db(
      { SUPABASE_URL: 'https://x.supabase.co', SUPABASE_ANON_KEY: 'k', SUPABASE_SCHEMA: 'test' },
      'tok',
      f,
    );
    await db.select('accounts', '');
    await db.insert('ai_interactions', { a: 1 });
    expect(seen.map((s) => s.headers.get('accept-profile'))).toEqual(['test', 'test']);
    expect(seen.map((s) => s.headers.get('content-profile'))).toEqual(['test', 'test']);
  });

  it('refuses a schema name that is not a plain identifier', async () => {
    const { f } = capture();
    const db = new Db(
      {
        SUPABASE_URL: 'https://x.supabase.co',
        SUPABASE_ANON_KEY: 'k',
        SUPABASE_SCHEMA: 'test; drop',
      },
      'tok',
      f,
    );
    await expect(db.select('accounts', '')).rejects.toThrow();
  });
});
