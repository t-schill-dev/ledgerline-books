/**
 * Model ids and prices. Prices are in nano-dollars per token: $1 per million tokens is
 * 1,000 nano-dollars per token, so $0.10 per million is 100. Whole numbers keep the
 * money math exact. Prices checked 12 December 2026 (prompts up to 100K tokens).
 */
export const MODELS = {
  /** Categorization: short text in, short answer out. */
  haiku: 'claude-haiku-5-5',
  /** Reading receipts and statements (images, PDFs). */
  sonnet: 'claude-sonnet-5-5',
} as const;

export interface Price {
  inputNano: number;
  outputNano: number;
}

export const PRICES: Record<string, Price> = {
  'claude-haiku-5-5': { inputNano: 100, outputNano: 500 },
  'claude-sonnet-5-5': { inputNano: 2000, outputNano: 10000 },
};

export const NANO_PER_CENT = 10_000_000;

/** Cost in nano-dollars. Unknown models are priced at the highest known rate, never at zero. */
export function costNano(model: string | null, inputTokens: number, outputTokens: number): number {
  const known = model ? PRICES[model] : undefined;
  const p = known ?? { inputNano: 2000, outputNano: 10000 };
  return Math.max(0, inputTokens) * p.inputNano + Math.max(0, outputTokens) * p.outputNano;
}

/** Whole cents, rounded up, so a small spend never shows as free. */
export function nanoToCentsCeil(nano: number): number {
  return Math.ceil(nano / NANO_PER_CENT);
}
