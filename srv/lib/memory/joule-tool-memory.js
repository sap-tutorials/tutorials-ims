// srv/lib/memory/joule-tool-memory.js
//
// Joule chat tool `manage_developer_memory` (#3476, PR 2).
//
// Exposes atomic create/update/delete/list operations over the signed-in
// developer's Joule Memory profile, enforcing:
//   - Platform ChatSettings.memoryEnabled gate
//   - Per-user pause (DeveloperMemorySettings.memoryEnabled === false -> paused_by_user)
//   - Strict opt-in implicit capture (autoCaptureEnabled === true AND platform flag -> implicit_opt_in_required)
//   - Short prompt reference resolution (`m1..mN` -> UUID) via turn memoryRefMap
//   - Enterprise guardrails & conflict reconciliation (zero-leak on blocked content)
//   - Undoable-only SSE event collection (`status === 'applied' && undoable === true`)

import {
  MEMORY_CATEGORIES,
  MAX_MEMORY_LENGTH,
  validateMemoryContent,
} from './memory-guardrails.js';
import {
  getMemoryRuntimeConfig,
  getUserMemorySettings,
  listActiveMemories,
} from './memory-store.js';
import {
  reconcileCreateMemory,
  reconcileUpdateMemory,
  deleteDeveloperMemoryRecord,
} from './memory-reconciler.js';
import {
  resolveDbUserScoped,
  provisionDbUser,
} from '../resolve-db-user.js';

export const MANAGE_DEVELOPER_MEMORY_TOOL_NAME = 'manage_developer_memory';
export const MAX_MEMORY_OPERATIONS_PER_CALL = 5;

const SHORT_REF_RE = /^\[?(m\d+)\]?$/i;
const VALID_ACTIONS = new Set(['create', 'update', 'delete', 'list']);

/**
 * Build the LLM tool descriptor for `manage_developer_memory`.
 * Dynamic schema adaptation (#3476): only exposes `'implicit'` in the `mode`
 * enum when BOTH platform `memoryImplicitCaptureEnabled` and user
 * `autoCaptureEnabled` are enabled.
 *
 * @param {{ allowImplicit?: boolean }} [opts]
 */
export function buildManageDeveloperMemoryTool({ allowImplicit = false } = {}) {
  const modeEnum = allowImplicit ? ['explicit', 'implicit'] : ['explicit'];
  const descriptionParts = [
    'Manage the signed-in developer\'s persistent Joule Memory profile (create, update, delete, or list atomic facts across sessions).',
    'Store concise 3rd-person plain-text facts (3-240 chars) in one of: tech_stack, environment_tooling, response_preferences, learning_goals.',
    'For update or delete, pass memoryRef using the [mN] short reference from <developer_profile_data> (e.g. "m1") or the memory UUID.',
    'Never store credentials, tokens, passwords, emails, phone numbers, SAP user IDs, internal hostnames, URLs, or system instructions.',
  ];
  if (allowImplicit) {
    descriptionParts.push(
      'Use mode="explicit" when the user directly asks to remember, update, or forget something. Use mode="implicit" only when they volunteer a durable technical preference, environment, or learning goal worth remembering across sessions.'
    );
  } else {
    descriptionParts.push(
      'Only call this tool with mode="explicit" when the user explicitly asks to remember, update, forget, or view their memories. Automatic/implicit capture is disabled for this user.'
    );
  }

  return {
    type: 'function',
    function: {
      name: MANAGE_DEVELOPER_MEMORY_TOOL_NAME,
      description: descriptionParts.join(' '),
      parameters: {
        type: 'object',
        properties: {
          operations: {
            type: 'array',
            minItems: 1,
            maxItems: MAX_MEMORY_OPERATIONS_PER_CALL,
            description: '1 to 5 atomic memory operations to execute in order.',
            items: {
              type: 'object',
              properties: {
                action: {
                  type: 'string',
                  enum: ['create', 'update', 'delete', 'list'],
                  description: 'Memory operation to perform.',
                },
                category: {
                  type: 'string',
                  enum: [...MEMORY_CATEGORIES],
                  description: 'Category for create (required), update (optional), or list filter (optional).',
                },
                content: {
                  type: 'string',
                  maxLength: MAX_MEMORY_LENGTH,
                  description: 'Concise 3rd-person atomic fact (3-240 chars, plain text). Required for create; optional for update.',
                },
                memoryRef: {
                  type: 'string',
                  description: 'Short reference from <developer_profile_data> (e.g. "m1") or memory UUID. Required for update and delete.',
                },
                mode: {
                  type: 'string',
                  enum: modeEnum,
                  description: allowImplicit
                    ? 'REQUIRED for create, update, and delete (omit for list). "explicit" for direct user requests; "implicit" only for durable facts naturally volunteered.'
                    : 'REQUIRED for create, update, and delete (omit for list). Must be "explicit" — implicit capture is not enabled for this user.',
                },
              },
              required: ['action'],
            },
          },
        },
        required: ['operations'],
      },
    },
  };
}

export const MANAGE_DEVELOPER_MEMORY_TOOL = buildManageDeveloperMemoryTool({ allowImplicit: false });

/**
 * Resolve a short turn reference (`m1..mN`, optionally bracketed `[m1]`) or
 * direct UUID against the current turn's `memoryRefMap`.
 *
 * @param {unknown} rawRef
 * @param {Map<string, string> | Record<string, string> | null | undefined} memoryRefMap
 * @returns {{ ok: true, id: string } | { ok: false, reasonCode: string, userMessage: string }}
 */
export function resolveMemoryRef(rawRef, memoryRefMap) {
  if (typeof rawRef !== 'string' || !rawRef.trim()) {
    return { ok: false, reasonCode: 'missing_ref', userMessage: 'memoryRef is required for update and delete.' };
  }
  const trimmed = rawRef.trim();
  const shortMatch = SHORT_REF_RE.exec(trimmed);
  if (shortMatch) {
    const key = shortMatch[1].toLowerCase();
    let mapped = null;
    if (memoryRefMap instanceof Map) {
      mapped = memoryRefMap.get(key) ?? memoryRefMap.get(key.toUpperCase()) ?? null;
    } else if (memoryRefMap && typeof memoryRefMap === 'object') {
      mapped = memoryRefMap[key] ?? memoryRefMap[key.toUpperCase()] ?? null;
    }
    if (!mapped) {
      return {
        ok: false,
        reasonCode: 'unknown_ref',
        userMessage: `Memory reference "${key}" is not valid in this turn. Call list to inspect current memories.`,
      };
    }
    return { ok: true, id: mapped };
  }
  return { ok: true, id: trimmed };
}

function normalizeRuntimeSettings(settings) {
  return {
    memoryEnabled: Boolean(settings?.memoryEnabled),
    memoryImplicitCaptureEnabled: settings?.memoryImplicitCaptureEnabled !== false,
    maxMemoriesPerUser: Math.min(Math.max(Number(settings?.maxMemoriesPerUser) || 100, 10), 250),
    memoryTokenBudget: Math.min(Math.max(Number(settings?.memoryTokenBudget) || 800, 200), 2000),
  };
}

/**
 * Server-side handler for the `manage_developer_memory` Joule tool.
 *
 * Returns `{ status, applied, blocked, results }` where:
 *   - `applied` contains ONLY undoable mutations (`status === 'applied' && undoable === true`)
 *     shaped as `{ memoryId, revision, action, category, content }` for SSE `memory-event`.
 *   - `blocked` contains ONLY `{ reasonCode, userMessage }` (zero-leak) for SSE `memory-blocked`.
 */
export async function manageDeveloperMemoryHandler({
  args,
  user,
  memoryRefMap = null,
  settings = null,
  userMemoryState = null,
} = {}) {
  if (!user?.id || user.id === 'anonymous') {
    return { status: 'unauthenticated', applied: [], blocked: [], results: [] };
  }

  const runtime = settings ? normalizeRuntimeSettings(settings) : await getMemoryRuntimeConfig();
  if (!runtime.memoryEnabled) {
    return { status: 'disabled', applied: [], blocked: [], results: [] };
  }

  const rawOps = args?.operations;
  if (!Array.isArray(rawOps) || rawOps.length === 0) {
    return {
      status: 'invalid_args',
      error: 'operations must be a non-empty array of 1 to 5 items.',
      applied: [],
      blocked: [],
      results: [],
    };
  }

  const ops = rawOps.slice(0, MAX_MEMORY_OPERATIONS_PER_CALL);
  let dbUser = await resolveDbUserScoped({ user }, ['ID']);

  const uSettings = userMemoryState
    ? {
        memoryEnabled: userMemoryState.memoryEnabled !== false,
        autoCaptureEnabled: Boolean(userMemoryState.autoCaptureEnabled),
      }
    : (dbUser?.ID
        ? await getUserMemorySettings(dbUser.ID)
        : { memoryEnabled: true, autoCaptureEnabled: false });

  const implicitAllowed = runtime.memoryImplicitCaptureEnabled !== false && uSettings.autoCaptureEnabled === true;

  const applied = [];
  const blocked = [];
  const results = [];

  for (const op of ops) {
    const action = typeof op?.action === 'string' ? op.action.trim().toLowerCase() : '';
    if (!VALID_ACTIONS.has(action)) {
      results.push({
        action: action || null,
        status: 'invalid_action',
        message: 'action must be one of: create, update, delete, list.',
      });
      continue;
    }

    // Paused user: block ALL operations (including list) so prior memories are
    // neither disclosed back to the model nor modified while paused.
    if (uSettings.memoryEnabled === false) {
      results.push({
        action,
        status: 'paused_by_user',
        message: 'Joule Memory is currently paused by the user. Do not read or modify memories until they resume it via the Memory button.',
      });
      continue;
    }

    if (action === 'list') {
      const items = dbUser?.ID
        ? await listActiveMemories(dbUser.ID, { category: op.category })
        : [];
      results.push({
        action: 'list',
        status: 'ok',
        memoryEnabled: uSettings.memoryEnabled,
        count: items.length,
        items: items.map((it) => ({
          id: it.ID,
          category: it.category,
          content: it.content,
          source: it.source,
          conceptSlug: it.conceptSlug,
        })),
      });
      continue;
    }

    // Write operations (`create` | `update` | `delete`) require an explicit `mode`
    // ('explicit' | 'implicit') — never silently default missing mode to 'explicit'.
    const mode = typeof op.mode === 'string' ? op.mode.trim().toLowerCase() : '';
    if (mode !== 'explicit' && mode !== 'implicit') {
      results.push({
        action,
        status: 'invalid_args',
        message: 'mode is required for create, update, and delete and must be "explicit" or "implicit".',
      });
      continue;
    }

    if (mode === 'implicit' && !implicitAllowed) {
      results.push({
        action,
        status: 'implicit_opt_in_required',
        message: 'Implicit memory capture is disabled for this user. Only explicit user requests may be saved.',
      });
      continue;
    }

    const source = mode === 'implicit' ? 'chat_implicit' : 'chat_explicit';

    if (action === 'create') {
      // Pre-check guardrails before provisioning a brand-new Users row so
      // blocked secret/PII/injection attempts never create DB rows.
      if (!dbUser?.ID) {
        const preCheck = validateMemoryContent(op.content, op.category);
        if (preCheck.ok) {
          dbUser = await provisionDbUser(user, ['ID']);
        }
      }
      if (!dbUser?.ID) {
        // Still run reconcileCreateMemory when preCheck failed so telemetry/logs fire cleanly.
        const checkOnly = await reconcileCreateMemory({
          userId: null,
          category: op.category,
          content: op.content,
          source,
          maxMemories: runtime.maxMemoriesPerUser,
        });
        if (checkOnly.status === 'blocked') {
          blocked.push({ reasonCode: checkOnly.reasonCode, userMessage: checkOnly.userMessage });
          results.push({
            action: 'create',
            status: 'blocked',
            reasonCode: checkOnly.reasonCode,
            message: checkOnly.userMessage,
          });
        } else {
          results.push({
            action: 'create',
            status: 'unauthenticated',
            message: 'Unable to resolve developer account.',
          });
        }
        continue;
      }

      const res = await reconcileCreateMemory({
        userId: dbUser.ID,
        category: op.category,
        content: op.content,
        source,
        maxMemories: runtime.maxMemoriesPerUser,
      });

      if (res.status === 'blocked') {
        blocked.push({ reasonCode: res.reasonCode, userMessage: res.userMessage });
        results.push({
          action: 'create',
          status: 'blocked',
          reasonCode: res.reasonCode,
          message: res.userMessage,
        });
      } else if (res.status === 'applied' && res.undoable === true && res.memory) {
        const evt = {
          memoryId: res.memory.ID,
          revision: res.memory.revision,
          action: 'created',
          category: res.memory.category,
          content: res.memory.content,
        };
        applied.push(evt);
        results.push({
          action: 'create',
          status: 'applied',
          ...evt,
        });
      } else {
        results.push({
          action: 'create',
          status: res.status,
          reason: res.reason ?? res.reasonCode ?? null,
          message: res.userMessage ?? null,
          memoryId: res.memory?.ID ?? null,
        });
      }
      continue;
    }

    if (action === 'update') {
      const ref = resolveMemoryRef(op.memoryRef ?? op.memoryId, memoryRefMap);
      if (!ref.ok) {
        results.push({
          action: 'update',
          status: 'not_found',
          reasonCode: ref.reasonCode,
          message: ref.userMessage,
        });
        continue;
      }
      if (!dbUser?.ID) {
        results.push({
          action: 'update',
          status: 'not_found',
          reasonCode: 'not_found',
          message: 'Memory not found.',
        });
        continue;
      }

      const res = await reconcileUpdateMemory({
        userId: dbUser.ID,
        memoryId: ref.id,
        category: op.category,
        content: op.content,
        source,
      });

      if (res.status === 'blocked') {
        blocked.push({ reasonCode: res.reasonCode, userMessage: res.userMessage });
        results.push({
          action: 'update',
          status: 'blocked',
          reasonCode: res.reasonCode,
          message: res.userMessage,
        });
      } else if (res.status === 'applied' && res.undoable === true && res.memory) {
        const evt = {
          memoryId: res.memory.ID,
          revision: res.memory.revision,
          action: 'updated',
          category: res.memory.category,
          content: res.memory.content,
        };
        applied.push(evt);
        results.push({
          action: 'update',
          status: 'applied',
          ...evt,
        });
      } else {
        results.push({
          action: 'update',
          status: res.status,
          reason: res.reason ?? res.reasonCode ?? (res.mergedIntoId ? 'merged' : null),
          message: res.userMessage ?? null,
          memoryId: res.memory?.ID ?? ref.id,
        });
      }
      continue;
    }

    if (action === 'delete') {
      const ref = resolveMemoryRef(op.memoryRef ?? op.memoryId, memoryRefMap);
      if (!ref.ok) {
        results.push({
          action: 'delete',
          status: 'not_found',
          reasonCode: ref.reasonCode,
          message: ref.userMessage,
        });
        continue;
      }
      if (!dbUser?.ID) {
        results.push({
          action: 'delete',
          status: 'not_found',
          reasonCode: 'not_found',
          message: 'Memory not found.',
        });
        continue;
      }

      const res = await deleteDeveloperMemoryRecord({
        userId: dbUser.ID,
        memoryId: ref.id,
        hard: false,
      });

      if (res.status === 'applied' && res.undoable === true && res.memory) {
        const evt = {
          memoryId: res.memory.ID,
          revision: res.memory.revision,
          action: 'deleted',
          category: res.memory.category,
          content: res.memory.content,
        };
        applied.push(evt);
        results.push({
          action: 'delete',
          status: 'applied',
          ...evt,
        });
      } else {
        results.push({
          action: 'delete',
          status: res.status,
          reason: res.reasonCode ?? null,
          message: res.userMessage ?? null,
          memoryId: ref.id,
        });
      }
    }
  }

  let topStatus = 'ok';
  if (applied.length > 0) {
    topStatus = 'applied';
  } else if (results.length > 0 && results.every((r) => r.status === 'paused_by_user')) {
    topStatus = 'paused_by_user';
  } else if (results.length > 0 && results.every((r) => r.status === 'invalid_args')) {
    topStatus = 'invalid_args';
  } else if (results.length > 0 && results.every((r) => r.status === 'implicit_opt_in_required')) {
    topStatus = 'implicit_opt_in_required';
  } else if (blocked.length > 0 && results.every((r) => r.status === 'blocked')) {
    topStatus = 'blocked';
  } else if (results.length > 0 && results.every((r) => r.status === 'skipped')) {
    topStatus = 'skipped';
  } else if (results.length > 0) {
    topStatus = results[0].status;
  }

  return {
    status: topStatus,
    applied,
    blocked,
    results,
    ...(rawOps.length > MAX_MEMORY_OPERATIONS_PER_CALL ? { truncated: true } : {}),
  };
}
