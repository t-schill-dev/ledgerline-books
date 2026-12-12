import { readFileSync } from 'node:fs';

const headers = readFileSync('public/_headers', 'utf8');
const supabaseUrl: string = JSON.parse(readFileSync('config/supabase.json', 'utf8')).url;
const value = (name: string) => new RegExp(`^\\s+${name}:\\s*(.+)$`, 'm').exec(headers)?.[1] ?? '';
const directive = (name: string) =>
  new RegExp(`(?:^|; )${name} ([^;]*)`).exec(value('Content-Security-Policy'))?.[1] ?? '';

describe('public/_headers', () => {
  it('applies to every path', () => {
    expect(headers).toMatch(/^\/\*$/m);
  });

  it('sets the standard protective headers', () => {
    expect(value('Strict-Transport-Security')).toMatch(/max-age=\d{7,}/);
    expect(value('X-Content-Type-Options')).toBe('nosniff');
    expect(value('Referrer-Policy')).toBe('strict-origin-when-cross-origin');
    expect(value('Permissions-Policy')).toContain('camera=()');
    expect(value('X-Frame-Options')).toBe('DENY');
  });

  it('blocks framing, plugins and base-tag tricks', () => {
    expect(directive('frame-ancestors')).toBe("'none'");
    expect(directive('object-src')).toBe("'none'");
    expect(directive('base-uri')).toBe("'self'");
    expect(directive('default-src')).toBe("'self'");
  });

  it('lets scripts load only from this site and the optional bank connect script', () => {
    expect(directive('script-src')).toBe("'self' https://cdn.teller.io");
  });

  it('allows the Supabase project and nothing else for data', () => {
    const origin = new URL(supabaseUrl).origin;
    expect(directive('connect-src')).toBe(`'self' ${origin} wss://${new URL(supabaseUrl).host}`);
    expect(directive('img-src')).toContain(origin);
  });

  it('has no wildcard sources', () => {
    expect(value('Content-Security-Policy')).not.toMatch(/\s\*[\s;]|https:\s|http:\s/);
  });
});
