import "server-only";

/** Claude runs in the app whenever an Anthropic key is set in Vercel (ANTHROPIC_API_KEY). */
export function hasAnthropicKey() {
  return Boolean(process.env.ANTHROPIC_API_KEY);
}

export const AI_MODEL = "claude-opus-5-5";

// Price list in USD per million tokens (Anthropic, December 2026) and NOK per USD.
// Used to stop at the household's monthly budget; Anthropic's own bill is the final word.
export const PRICES = { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5, perWebSearch: 0.01 };
export const NOK_PER_USD = Number(process.env.NOK_PER_USD) || 11;
