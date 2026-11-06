import { endGuest, GUEST_KEY, isGuest, startGuest } from './guest';

describe('guest mode', () => {
  afterEach(() => sessionStorage.clear());

  it('is off until started', () => {
    expect(isGuest()).toBe(false);
    startGuest();
    expect(isGuest()).toBe(true);
  });

  it('ending it deletes the guest tables but nothing else', () => {
    startGuest();
    sessionStorage.setItem('ll_transactions', '[]');
    sessionStorage.setItem('other', 'keep');
    localStorage.setItem('ll_last_active', '1');
    endGuest();
    expect(isGuest()).toBe(false);
    expect(sessionStorage.getItem('ll_transactions')).toBeNull();
    expect(sessionStorage.getItem(GUEST_KEY)).toBeNull();
    expect(sessionStorage.getItem('other')).toBe('keep');
    expect(localStorage.getItem('ll_last_active')).toBe('1');
    localStorage.clear();
  });
});
