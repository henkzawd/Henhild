import "server-only";

/**
 * Phase-2 AI features. Each one runs only when ANTHROPIC_API_KEY is set AND its flag is on.
 * Flags are environment variables so they can be flipped in Vercel without code changes.
 */
export const AI_FEATURES = {
  menu: { flag: "AI_MENU_ENABLED", label: "Ukesmeny med KI" },
} as const;

export type AiFeature = keyof typeof AI_FEATURES;

export function hasAnthropicKey() {
  return Boolean(process.env.ANTHROPIC_API_KEY);
}

export function isAiFeatureEnabled(feature: AiFeature) {
  return hasAnthropicKey() && process.env[AI_FEATURES[feature].flag] === "true";
}
