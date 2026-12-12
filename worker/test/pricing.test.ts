import { describe, expect, it } from 'vitest';
import { costNano, nanoToCentsCeil } from '../src/pricing';

describe('pricing', () => {
  it('prices Haiku at $0.10 in and $0.50 out per million tokens', () => {
    // 1M in = $0.10 = 10 cents; 1M out = $0.50 = 50 cents
    expect(nanoToCentsCeil(costNano('claude-haiku-5-5', 1_000_000, 0))).toBe(10);
    expect(nanoToCentsCeil(costNano('claude-haiku-5-5', 0, 1_000_000))).toBe(50);
  });
  it('prices Sonnet at $2 in and $10 out per million tokens', () => {
    expect(nanoToCentsCeil(costNano('claude-sonnet-5-5', 1_000_000, 0))).toBe(200);
    expect(nanoToCentsCeil(costNano('claude-sonnet-5-5', 0, 1_000_000))).toBe(1000);
  });
  it('is exact for small calls and rounds a cent total up', () => {
    // 1,000 in + 200 out on Haiku = 100,000 + 100,000 nano = $0.0002
    expect(costNano('claude-haiku-5-5', 1000, 200)).toBe(200_000);
    expect(nanoToCentsCeil(200_000)).toBe(1);
    expect(nanoToCentsCeil(0)).toBe(0);
  });
  it('never prices an unknown model at zero', () => {
    expect(costNano('mystery', 1000, 1000)).toBe(costNano('claude-sonnet-5-5', 1000, 1000));
    expect(costNano(null, 10, 0)).toBeGreaterThan(0);
  });
});
