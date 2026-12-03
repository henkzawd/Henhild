import "server-only";

/** Claude runs in the app whenever an Anthropic key is set in Vercel (ANTHROPIC_API_KEY). */
export function hasAnthropicKey() {
  return Boolean(process.env.ANTHROPIC_API_KEY);
}

/** For menus and bank files, where quality matters most. */
export const AI_MODEL = "claude-opus-5-5";
/** For routine jobs that run often (price checks), at half the price. */
export const AI_MODEL_LIGHT = "claude-sonnet-5-5";

// Price list in USD per million tokens (Anthropic, December 2026) and NOK per USD.
// Used to stop at the household's monthly budget; Anthropic's own bill is the final word.
type Price = { input: number; output: number; cacheRead: number; cacheWrite: number };
export const MODEL_PRICES: Record<string, Price> = {
  [AI_MODEL]: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  [AI_MODEL_LIGHT]: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
};
export const PRICES = { ...MODEL_PRICES[AI_MODEL], perWebSearch: 0.01 };
export const NOK_PER_USD = Number(process.env.NOK_PER_USD) || 11;
