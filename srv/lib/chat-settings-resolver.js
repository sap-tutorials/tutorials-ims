// Workspace-first: full surface (incl. test seams) in local/worktree dev; bundle fallback at CF deploy.
let mod;
try { mod = await import('../../packages/core/chat-settings-resolver.js'); }
catch {
  try { mod = await import('@tutorials/core/chat-settings-resolver.js'); }
  catch { mod = await import('./_shared/core.bundle.mjs'); }
}
export const resolveChatLlmSettings = mod.resolveChatLlmSettings;
export const resolveEmbeddingSettings = mod.resolveEmbeddingSettings;
export const DEFAULT_MODEL_NAME = mod.DEFAULT_MODEL_NAME;
export const DEFAULT_EMBEDDING_MODEL = mod.DEFAULT_EMBEDDING_MODEL;
export const AI_CORE_CHAT_MODELS = mod.AI_CORE_CHAT_MODELS;
export const AI_CORE_EMBEDDING_MODELS = mod.AI_CORE_EMBEDDING_MODELS;
export const VALID_CHAT_MODEL_IDS = mod.VALID_CHAT_MODEL_IDS;
export const VALID_EMBEDDING_MODEL_IDS = mod.VALID_EMBEDDING_MODEL_IDS;
export const isValidChatModel = mod.isValidChatModel;
export const isValidEmbeddingModel = mod.isValidEmbeddingModel;
export const modelSupportsTemperature = mod.modelSupportsTemperature;
export const buildModelParams = mod.buildModelParams;
