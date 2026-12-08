// packages/core/ai-model-catalog.js
//
// Canonical catalog of valid SAP AI Core / Generative AI Hub foundation models,
// per-model parameter compatibility rules (e.g. OpenAI 5.x/6.x rejecting
// `temperature`), and token cost rates.
//
// Shared by:
//   - packages/core/chat-settings-resolver.js (default model resolution)
//   - srv/lib/_token-cost.js (USD-cent cost calculation)
//   - srv/admin-service.js (AdminService.ChatSettings model validation + discovery)
//   - All OrchestrationClient call sites via buildModelParams() (#3349)

export const DEFAULT_MODEL_NAME = 'gpt-6.1-terra';
export const DEFAULT_EMBEDDING_MODEL = 'text-embedding-3-small';

/**
 * Curated SAP AI Core chat / text-generation foundation models.
 * Pricing is in USD per 1M tokens (≤272k context tier where tiered).
 * `supportsTemperature: false` marks OpenAI reasoning models that return
 * HTTP 400 ("Unsupported parameter: 'temperature' is not supported with this model")
 * when `temperature` is sent in `promptTemplating.model.params`.
 */
export const AI_CORE_CHAT_MODELS = Object.freeze([
  // OpenAI GPT-6.x / GPT-5.x (Azure OpenAI on SAP AI Core)
  { id: 'gpt-6.1-terra', label: 'OpenAI GPT-6.1 Terra ($1/$5 · Fast & Recommended)', provider: 'OpenAI', tier: 'fast', supportsTemperature: false, inputPerMillion: 1.00, outputPerMillion: 5.00 },
  { id: 'gpt-6.1-sol',   label: 'OpenAI GPT-6.1 Sol ($2/$10 · High Reasoning)',      provider: 'OpenAI', tier: 'reasoning', supportsTemperature: false, inputPerMillion: 2.00, outputPerMillion: 10.00 },
  { id: 'gpt-6-luna',    label: 'OpenAI GPT-6 Luna ($0.10/$0.50 · Ultra-Fast Batch)', provider: 'OpenAI', tier: 'batch', supportsTemperature: false, inputPerMillion: 0.10, outputPerMillion: 0.50 },
  { id: 'gpt-6-astra',   label: 'OpenAI GPT-6 Astra ($10/$50 · Deepest Reasoning)',   provider: 'OpenAI', tier: 'reasoning', supportsTemperature: false, inputPerMillion: 10.00, outputPerMillion: 50.00 },
  { id: 'gpt-5.6-terra', label: 'OpenAI GPT-5.6 Terra ($2/$12)',                      provider: 'OpenAI', tier: 'fast', supportsTemperature: false, inputPerMillion: 2.00, outputPerMillion: 12.00 },
  { id: 'gpt-5.6-sol',   label: 'OpenAI GPT-5.6 Sol ($5/$30)',                        provider: 'OpenAI', tier: 'reasoning', supportsTemperature: false, inputPerMillion: 5.00, outputPerMillion: 30.00 },
  { id: 'gpt-5.6-luna',  label: 'OpenAI GPT-5.6 Luna ($0.20/$1.20 · Batch)',          provider: 'OpenAI', tier: 'batch', supportsTemperature: false, inputPerMillion: 0.20, outputPerMillion: 1.20 },
  { id: 'gpt-5.5',       label: 'OpenAI GPT-5.5 ($5/$30)',                            provider: 'OpenAI', tier: 'reasoning', supportsTemperature: false, inputPerMillion: 5.00, outputPerMillion: 30.00 },
  { id: 'gpt-5.4',       label: 'OpenAI GPT-5.4 ($2.50/$15)',                         provider: 'OpenAI', tier: 'balanced', supportsTemperature: false, inputPerMillion: 2.50, outputPerMillion: 15.00 },
  { id: 'gpt-5',         label: 'OpenAI GPT-5 ($1.25/$10)',                           provider: 'OpenAI', tier: 'balanced', supportsTemperature: false, inputPerMillion: 1.25, outputPerMillion: 10.00 },
  { id: 'gpt-5-mini',    label: 'OpenAI GPT-5 Mini ($0.25/$2 · Batch)',               provider: 'OpenAI', tier: 'batch', supportsTemperature: false, inputPerMillion: 0.25, outputPerMillion: 2.00 },
  { id: 'gpt-5-nano',    label: 'OpenAI GPT-5 Nano ($0.05/$0.40 · Batch)',            provider: 'OpenAI', tier: 'batch', supportsTemperature: false, inputPerMillion: 0.05, outputPerMillion: 0.40 },

  // Google Gemini 4.x / 3.x / 2.5 (GCP Vertex AI on SAP AI Core)
  { id: 'gemini-4-hydrogen',   label: 'Google Gemini 4 Hydrogen ($1.50/$7.50 · Fast)',       provider: 'Google', tier: 'fast', supportsTemperature: true, inputPerMillion: 1.50, outputPerMillion: 7.50 },
  { id: 'gemini-4-neon',       label: 'Google Gemini 4 Neon ($3/$15 · Balanced)',            provider: 'Google', tier: 'balanced', supportsTemperature: true, inputPerMillion: 3.00, outputPerMillion: 15.00 },
  { id: 'gemini-4-carbon',     label: 'Google Gemini 4 Carbon ($4/$20 · Heavy Reasoning)',   provider: 'Google', tier: 'reasoning', supportsTemperature: true, inputPerMillion: 4.00, outputPerMillion: 20.00 },
  { id: 'gemini-4-argon',      label: 'Google Gemini 4 Argon ($3/$15 · Preview)',            provider: 'Google', tier: 'reasoning', supportsTemperature: true, inputPerMillion: 3.00, outputPerMillion: 15.00 },
  { id: 'gemini-3.8-flash',    label: 'Google Gemini 3.8 Flash ($0.75/$3.75 · Fast)',        provider: 'Google', tier: 'fast', supportsTemperature: true, inputPerMillion: 0.75, outputPerMillion: 3.75 },
  { id: 'gemini-3.5-flash',    label: 'Google Gemini 3.5 Flash ($0.75/$3.75)',               provider: 'Google', tier: 'fast', supportsTemperature: true, inputPerMillion: 0.75, outputPerMillion: 3.75 },
  { id: 'gemini-3.5-flash-lite', label: 'Google Gemini 3.5 Flash Lite ($0.20/$1.00 · Batch)', provider: 'Google', tier: 'batch', supportsTemperature: true, inputPerMillion: 0.20, outputPerMillion: 1.00 },
  { id: 'gemini-3.1-flash-lite', label: 'Google Gemini 3.1 Flash Lite ($0.15/$0.80 · Batch)', provider: 'Google', tier: 'batch', supportsTemperature: true, inputPerMillion: 0.15, outputPerMillion: 0.80 },
  { id: 'gemini-2.5-pro',      label: 'Google Gemini 2.5 Pro ($1.25/$10)',                   provider: 'Google', tier: 'reasoning', supportsTemperature: true, inputPerMillion: 1.25, outputPerMillion: 10.00 },
  { id: 'gemini-2.5-flash',    label: 'Google Gemini 2.5 Flash ($0.30/$2.50)',               provider: 'Google', tier: 'fast', supportsTemperature: true, inputPerMillion: 0.30, outputPerMillion: 2.50 },
  { id: 'gemini-2.5-flash-lite', label: 'Google Gemini 2.5 Flash Lite ($0.10/$0.40 · Batch)', provider: 'Google', tier: 'batch', supportsTemperature: true, inputPerMillion: 0.10, outputPerMillion: 0.40 },

  // Anthropic Claude 4.x (AWS Bedrock on SAP AI Core)
  { id: 'anthropic--claude-4.6-sonnet', label: 'Anthropic Claude 4.6 Sonnet ($3/$15)',        provider: 'Anthropic', tier: 'balanced', supportsTemperature: true, inputPerMillion: 3.00, outputPerMillion: 15.00 },
  { id: 'anthropic--claude-4.5-haiku',  label: 'Anthropic Claude 4.5 Haiku ($1/$5 · Fast)',   provider: 'Anthropic', tier: 'fast', supportsTemperature: true, inputPerMillion: 1.00, outputPerMillion: 5.00 },
  { id: 'anthropic--claude-4.8-opus',   label: 'Anthropic Claude 4.8 Opus ($5/$25 · Heavy)',  provider: 'Anthropic', tier: 'reasoning', supportsTemperature: true, inputPerMillion: 5.00, outputPerMillion: 25.00 },
  { id: 'anthropic--claude-4.7-opus',   label: 'Anthropic Claude 4.7 Opus ($5/$25)',          provider: 'Anthropic', tier: 'reasoning', supportsTemperature: true, inputPerMillion: 5.00, outputPerMillion: 25.00 },
  { id: 'anthropic--claude-4.6-opus',   label: 'Anthropic Claude 4.6 Opus ($5/$25)',          provider: 'Anthropic', tier: 'reasoning', supportsTemperature: true, inputPerMillion: 5.00, outputPerMillion: 25.00 },
  { id: 'anthropic--claude-4.5-sonnet', label: 'Anthropic Claude 4.5 Sonnet ($3/$15)',        provider: 'Anthropic', tier: 'balanced', supportsTemperature: true, inputPerMillion: 3.00, outputPerMillion: 15.00 },
  { id: 'anthropic--claude-4.5-opus',   label: 'Anthropic Claude 4.5 Opus ($5/$25)',          provider: 'Anthropic', tier: 'reasoning', supportsTemperature: true, inputPerMillion: 5.00, outputPerMillion: 25.00 },

  // OpenAI GPT-4.x / o-series (Azure OpenAI on SAP AI Core)
  { id: 'gpt-4.1',      label: 'OpenAI GPT-4.1 ($2/$8)',                 provider: 'OpenAI', tier: 'balanced', supportsTemperature: true, inputPerMillion: 2.00, outputPerMillion: 8.00 },
  { id: 'gpt-4.1-mini', label: 'OpenAI GPT-4.1 Mini ($0.40/$1.60 · Batch)', provider: 'OpenAI', tier: 'batch', supportsTemperature: true, inputPerMillion: 0.40, outputPerMillion: 1.60 },
  { id: 'gpt-4.1-nano', label: 'OpenAI GPT-4.1 Nano ($0.10/$0.40 · Batch)', provider: 'OpenAI', tier: 'batch', supportsTemperature: true, inputPerMillion: 0.10, outputPerMillion: 0.40 },
  { id: 'gpt-4o',       label: 'OpenAI GPT-4o ($2.50/$10)',              provider: 'OpenAI', tier: 'balanced', supportsTemperature: true, inputPerMillion: 2.50, outputPerMillion: 10.00 },
  { id: 'gpt-4o-mini',  label: 'OpenAI GPT-4o Mini ($0.15/$0.60)',       provider: 'OpenAI', tier: 'batch', supportsTemperature: true, inputPerMillion: 0.15, outputPerMillion: 0.60 },
  { id: 'o3',           label: 'OpenAI o3 ($10/$40 · Reasoning)',        provider: 'OpenAI', tier: 'reasoning', supportsTemperature: false, inputPerMillion: 10.00, outputPerMillion: 40.00 },
  { id: 'o4-mini',      label: 'OpenAI o4-mini ($1.10/$4.40)',           provider: 'OpenAI', tier: 'reasoning', supportsTemperature: false, inputPerMillion: 1.10, outputPerMillion: 4.40 },

  // Mistral, Amazon Nova, Cohere, Perplexity, SAP
  { id: 'mistralai--mistral-medium',          label: 'Mistral Medium 3.5 ($1/$5)',             provider: 'Mistral AI', tier: 'balanced', supportsTemperature: true, inputPerMillion: 1.00, outputPerMillion: 5.00 },
  { id: 'mistralai--mistral-medium-instruct', label: 'Mistral Medium Instruct ($0.50/$2)',     provider: 'Mistral AI', tier: 'fast', supportsTemperature: true, inputPerMillion: 0.50, outputPerMillion: 2.00 },
  { id: 'mistralai--mistral-small',           label: 'Mistral Small 4 ($0.15/$0.50 · Batch)',  provider: 'Mistral AI', tier: 'batch', supportsTemperature: true, inputPerMillion: 0.15, outputPerMillion: 0.50 },
  { id: 'amazon--nova-pro',                   label: 'Amazon Nova Pro ($0.80/$3.20)',          provider: 'Amazon', tier: 'balanced', supportsTemperature: true, inputPerMillion: 0.80, outputPerMillion: 3.20 },
  { id: 'amazon--nova-lite',                  label: 'Amazon Nova Lite ($0.06/$0.24 · Batch)', provider: 'Amazon', tier: 'batch', supportsTemperature: true, inputPerMillion: 0.06, outputPerMillion: 0.24 },
  { id: 'amazon--nova-micro',                 label: 'Amazon Nova Micro ($0.04/$0.14 · Batch)', provider: 'Amazon', tier: 'batch', supportsTemperature: true, inputPerMillion: 0.04, outputPerMillion: 0.14 },
  { id: 'cohere--command-a-reasoning',        label: 'Cohere Command A Reasoning ($1/$8)',     provider: 'Cohere', tier: 'reasoning', supportsTemperature: true, inputPerMillion: 1.00, outputPerMillion: 8.00 },
  { id: 'sonar-pro',                          label: 'Perplexity Sonar Pro ($3/$15)',          provider: 'Perplexity', tier: 'balanced', supportsTemperature: true, inputPerMillion: 3.00, outputPerMillion: 15.00 },
  { id: 'sonar',                              label: 'Perplexity Sonar ($1/$1)',               provider: 'Perplexity', tier: 'fast', supportsTemperature: true, inputPerMillion: 1.00, outputPerMillion: 1.00 },
  { id: 'sap-abap-1',                         label: 'SAP ABAP 1 ($0.75/$2.50)',               provider: 'SAP', tier: 'balanced', supportsTemperature: true, inputPerMillion: 0.75, outputPerMillion: 2.50 },
]);

export const AI_CORE_EMBEDDING_MODELS = Object.freeze([
  { id: 'text-embedding-3-small',          label: 'OpenAI Text Embedding 3 Small (1536-dim · Default)', provider: 'OpenAI' },
  { id: 'text-embedding-3-large',          label: 'OpenAI Text Embedding 3 Large',                      provider: 'OpenAI' },
  { id: 'gemini-embedding',                label: 'Google Gemini Embedding',                            provider: 'Google' },
  { id: 'gemini-embedding-2',              label: 'Google Gemini Embedding 2',                          provider: 'Google' },
  { id: 'nvidia--llama-nemotron-embed-1b', label: 'NVIDIA Llama Nemotron Embed 1b V2',                  provider: 'NVIDIA' },
  { id: 'nvidia--llama-3.2-nv-embedqa-1b', label: 'NVIDIA Llama 3.2 EmbedQA 1b',                        provider: 'NVIDIA' },
  { id: 'amazon--titan-embed-text',        label: 'Amazon Titan Embed Text',                            provider: 'Amazon' },
]);

export const VALID_CHAT_MODEL_IDS = new Set(AI_CORE_CHAT_MODELS.map(m => m.id));
export const VALID_EMBEDDING_MODEL_IDS = new Set(AI_CORE_EMBEDDING_MODELS.map(m => m.id));

/**
 * Check whether a chat model ID is valid (present in the curated catalog or
 * an optional Set of dynamically discovered AI Core model IDs).
 *
 * @param {string|null|undefined} modelName
 * @param {Set<string>|Iterable<string>} [extraValidIds]
 * @returns {boolean}
 */
export function isValidChatModel(modelName, extraValidIds) {
  if (!modelName || typeof modelName !== 'string') return false;
  if (VALID_CHAT_MODEL_IDS.has(modelName)) return true;
  if (extraValidIds) {
    const extraSet = extraValidIds instanceof Set ? extraValidIds : new Set(extraValidIds);
    if (extraSet.has(modelName)) return true;
  }
  return false;
}

/**
 * Check whether an embedding model ID is valid.
 *
 * @param {string|null|undefined} modelName
 * @param {Set<string>|Iterable<string>} [extraValidIds]
 * @returns {boolean}
 */
export function isValidEmbeddingModel(modelName, extraValidIds) {
  if (!modelName || typeof modelName !== 'string') return false;
  if (VALID_EMBEDDING_MODEL_IDS.has(modelName)) return true;
  if (extraValidIds) {
    const extraSet = extraValidIds instanceof Set ? extraValidIds : new Set(extraValidIds);
    if (extraSet.has(modelName)) return true;
  }
  return false;
}

/**
 * Returns false for OpenAI 5.x/6.x and o-series reasoning models that reject
 * the `temperature` parameter on SAP AI Core Orchestration with HTTP 400
 * ("400 - LLM Module: Unsupported parameter: 'temperature' is not supported with this model").
 *
 * @param {string|null|undefined} modelName
 * @returns {boolean}
 */
export function modelSupportsTemperature(modelName) {
  if (!modelName || typeof modelName !== 'string') return true;
  return !/^(gpt-[56]|o[134])(?:[-.]|$)/i.test(modelName.trim());
}

/**
 * Build the `promptTemplating.model.params` object for an `OrchestrationClient`
 * call, omitting `temperature` when the target model does not support it.
 *
 * @param {string|null|undefined} modelName
 * @param {Record<string, any>} [params={}]
 * @returns {Record<string, any>}
 */
export function buildModelParams(modelName, params = {}) {
  const out = { ...params };
  if (out.temperature === undefined || out.temperature === null || !modelSupportsTemperature(modelName)) {
    delete out.temperature;
  }
  return out;
}
