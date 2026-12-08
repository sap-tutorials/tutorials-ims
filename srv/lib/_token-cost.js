// srv/lib/_token-cost.js
//
// Token-count → USD-cent conversion for AI Core orchestration costs, plus
// re-exports of the canonical AI Core model catalog from
// `@tutorials/core/ai-model-catalog.js` (bundled in `./_shared/core.bundle.mjs`
// on CF deploy).
//
// Default chat model is `gpt-6.1-terra` ($1/1M input, $5/1M output); all
// supported OpenAI, Gemini, Anthropic, Mistral, Nova, Cohere, and Perplexity
// models are registered in RATES so switching models in `/admin-ui/#joule`
// never throws on cost calculation.

let catalog;
try { catalog = await import('../../packages/core/ai-model-catalog.js'); }
catch {
  try { catalog = await import('@tutorials/core/ai-model-catalog.js'); }
  catch { catalog = await import('./_shared/core.bundle.mjs'); }
}

export const DEFAULT_MODEL_NAME = catalog.DEFAULT_MODEL_NAME;
export const DEFAULT_EMBEDDING_MODEL = catalog.DEFAULT_EMBEDDING_MODEL;
export const AI_CORE_CHAT_MODELS = catalog.AI_CORE_CHAT_MODELS;
export const AI_CORE_EMBEDDING_MODELS = catalog.AI_CORE_EMBEDDING_MODELS;
export const VALID_CHAT_MODEL_IDS = catalog.VALID_CHAT_MODEL_IDS;
export const VALID_EMBEDDING_MODEL_IDS = catalog.VALID_EMBEDDING_MODEL_IDS;
export const isValidChatModel = catalog.isValidChatModel;
export const isValidEmbeddingModel = catalog.isValidEmbeddingModel;
export const modelSupportsTemperature = catalog.modelSupportsTemperature;
export const buildModelParams = catalog.buildModelParams;

const RATES = Object.fromEntries(
  (AI_CORE_CHAT_MODELS || [])
    .filter(m => m.inputPerMillion != null && m.outputPerMillion != null)
    .map(m => [m.id, { inputPerMillion: m.inputPerMillion, outputPerMillion: m.outputPerMillion }])
);

/**
 * @param {object} usage
 * @param {number} usage.promptTokens
 * @param {number} usage.completionTokens
 * @param {string} usage.modelName - must be present in RATES; throws if unknown
 * @returns {number} cost in cents, rounded UP to next integer cent
 */
export function tokensToCents(usage) {
  const rates = RATES[usage.modelName];
  if (!rates) throw new Error(`tokensToCents: no rates for model '${usage.modelName}'`);
  const inputCost  = (usage.promptTokens     / 1_000_000) * rates.inputPerMillion;
  const outputCost = (usage.completionTokens / 1_000_000) * rates.outputPerMillion;
  return Math.ceil((inputCost + outputCost) * 100);
}

/**
 * Format a cent count as a USD string for display, e.g., 62 → '$0.62'.
 * Used by action handlers to fill the `cost` field of the return shape.
 */
export function centsToUsdString(cents) {
  const dollars = Math.floor(cents / 100);
  const remainder = cents % 100;
  return `$${dollars}.${remainder.toString().padStart(2, '0')}`;
}
