import { parseEnrollment } from './plaid-connect';

describe('parseEnrollment', () => {
  it('reads a Plaid Link result', () => {
    expect(parseEnrollment('public-sandbox-abc12345', { institution: { name: 'Chase' } })).toEqual({
      publicToken: 'public-sandbox-abc12345',
      institution: 'Chase',
    });
  });
  it('falls back to "Bank" and rejects incomplete results', () => {
    expect(parseEnrollment('public-sandbox-abc12345', {})?.institution).toBe('Bank');
    expect(parseEnrollment('public-sandbox-abc12345', null)?.institution).toBe('Bank');
    expect(parseEnrollment('', {})).toBeNull();
    expect(parseEnrollment('bad token', {})).toBeNull();
    expect(parseEnrollment(undefined, {})).toBeNull();
  });
});
