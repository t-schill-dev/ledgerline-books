import { describe, expect, it } from 'vitest';
import { asError } from './supabase-backend';

describe('asError', () => {
  it('keeps a real Error as it is', () => {
    const e = new Error('boom');
    expect(asError(e)).toBe(e);
  });

  it('turns a database error object into a readable message', () => {
    const e = asError({
      message: 'permission denied for schema test',
      code: '42501',
      hint: 'Ask an admin.',
    });
    expect(e.message).toBe('permission denied for schema test Ask an admin. (42501)');
  });

  it('never prints [object Object]', () => {
    expect(asError({}).message).not.toContain('object');
    expect(asError(null).message).toBe('The database request failed.');
  });
});
