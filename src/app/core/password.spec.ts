import { newPasswordProblem } from './password';

describe('newPasswordProblem', () => {
  it('checks length, match and change', () => {
    expect(newPasswordProblem('short', 'short')).toContain('at least');
    expect(newPasswordProblem('long enough', 'long enougH')).toContain('match');
    expect(newPasswordProblem('same one!', 'same one!', 'same one!')).toContain('different');
    expect(newPasswordProblem('new secret 1', 'new secret 1', 'old secret')).toBeNull();
  });
});
