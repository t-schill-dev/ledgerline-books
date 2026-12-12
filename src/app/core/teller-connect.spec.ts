import { parseEnrollment } from './teller-connect';

describe('parseEnrollment', () => {
  it('reads a Teller Connect result', () => {
    expect(
      parseEnrollment({
        accessToken: 'tok',
        enrollment: { id: 'enr_abc', institution: { name: 'Chase' } },
      }),
    ).toEqual({ accessToken: 'tok', enrollmentId: 'enr_abc', institution: 'Chase' });
  });
  it('falls back to "Bank" and rejects incomplete results', () => {
    expect(
      parseEnrollment({ accessToken: 'tok', enrollment: { id: 'enr_abc' } })?.institution,
    ).toBe('Bank');
    expect(parseEnrollment({ enrollment: { id: 'enr_abc' } })).toBeNull();
    expect(parseEnrollment({ accessToken: 'tok', enrollment: { id: 'bad id' } })).toBeNull();
    expect(parseEnrollment(null)).toBeNull();
  });
});
