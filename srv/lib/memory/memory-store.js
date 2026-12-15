// srv/lib/memory/memory-store.js
//
// High-level read, settings, clear-all, and export helpers for Joule Memory (#3476).
// Consumed by DeveloperService, chat-context.js (PR 2), joule-tool-memory.js (PR 2),
// and authenticated MCP tools (PR 2).

import cds from '@sap/cds';
import * as metrics from '../metrics.js';
import {
  MEMORY_CATEGORIES,
  MEMORY_CATEGORY_LABELS,
} from './memory-guardrails.js';

const DEFAULT_MAX_MEMORIES = 100;
const DEFAULT_TOKEN_BUDGET = 800;
const CATEGORY_ORDER = new Map(MEMORY_CATEGORIES.map((c, idx) => [c, idx]));

/**
 * Read platform-level Joule Memory configuration from ChatSettings singleton.
 * Fail-closed on `memoryEnabled` (defaults to false if DB read fails or unset).
 */
export async function getMemoryRuntimeConfig() {
  try {
    const { ChatSettings } = cds.entities('com.sap.developers.ims');
    if (!ChatSettings) {
      return {
        memoryEnabled: false,
        memoryImplicitCaptureEnabled: true,
        maxMemoriesPerUser: DEFAULT_MAX_MEMORIES,
        memoryTokenBudget: DEFAULT_TOKEN_BUDGET,
      };
    }
    const row = await SELECT.one.from(ChatSettings).columns(
      'memoryEnabled',
      'memoryImplicitCaptureEnabled',
      'maxMemoriesPerUser',
      'memoryTokenBudget',
    );
    return {
      memoryEnabled: Boolean(row?.memoryEnabled),
      memoryImplicitCaptureEnabled: row?.memoryImplicitCaptureEnabled !== false,
      maxMemoriesPerUser: Math.min(Math.max(Number(row?.maxMemoriesPerUser) || DEFAULT_MAX_MEMORIES, 10), 250),
      memoryTokenBudget: Math.min(Math.max(Number(row?.memoryTokenBudget) || DEFAULT_TOKEN_BUDGET, 200), 2000),
    };
  } catch {
    return {
      memoryEnabled: false,
      memoryImplicitCaptureEnabled: true,
      maxMemoriesPerUser: DEFAULT_MAX_MEMORIES,
      memoryTokenBudget: DEFAULT_TOKEN_BUDGET,
    };
  }
}

/**
 * Return the developer's memory settings row or safe defaults.
 * Locked product rule (#3476): `autoCaptureEnabled` ALWAYS defaults to `false`
 * (strict user opt-in).
 */
export async function getUserMemorySettings(userId) {
  if (!userId) {
    return { memoryEnabled: true, autoCaptureEnabled: false };
  }
  const { DeveloperMemorySettings } = cds.entities('com.sap.developers.ims');
  const row = await SELECT.one.from(DeveloperMemorySettings).where({ user_ID: userId });
  if (!row) {
    return { memoryEnabled: true, autoCaptureEnabled: false };
  }
  return {
    memoryEnabled: row.memoryEnabled !== false,
    autoCaptureEnabled: Boolean(row.autoCaptureEnabled),
  };
}

/**
 * Update per-developer memory settings using SELECT-then-INSERT-or-UPDATE
 * (codebase idiom; zero direct UPSERTs). Omitted boolean flags preserve existing values.
 */
export async function saveUserMemorySettings(userId, patch = {}) {
  const { DeveloperMemorySettings } = cds.entities('com.sap.developers.ims');
  const existing = await SELECT.one.from(DeveloperMemorySettings).where({ user_ID: userId });
  const nextMemoryEnabled = typeof patch.memoryEnabled === 'boolean'
    ? patch.memoryEnabled
    : (existing ? existing.memoryEnabled !== false : true);
  const nextAutoCapture = typeof patch.autoCaptureEnabled === 'boolean'
    ? patch.autoCaptureEnabled
    : (existing ? Boolean(existing.autoCaptureEnabled) : false);

  if (existing) {
    await UPDATE(DeveloperMemorySettings)
      .where({ user_ID: userId })
      .set({
        memoryEnabled: nextMemoryEnabled,
        autoCaptureEnabled: nextAutoCapture,
      });
  } else {
    await INSERT.into(DeveloperMemorySettings).entries({
      user_ID: userId,
      memoryEnabled: nextMemoryEnabled,
      autoCaptureEnabled: nextAutoCapture,
    });
  }
  return {
    memoryEnabled: nextMemoryEnabled,
    autoCaptureEnabled: nextAutoCapture,
  };
}

/**
 * List a developer's ACTIVE memories in deterministic cache-friendly order:
 * `(categoryOrder ASC, createdAt ASC, ID ASC)`, hydrated with optional KG Concept slug/name.
 */
export async function listActiveMemories(userId, { category } = {}) {
  if (!userId) return [];
  const { DeveloperMemories, Concepts } = cds.entities('com.sap.developers.ims');
  const where = { user_ID: userId, status: 'ACTIVE' };
  if (category && CATEGORY_ORDER.has(category)) {
    where.category = category;
  }

  const rows = await SELECT.from(DeveloperMemories)
    .where(where)
    .orderBy('createdAt asc', 'ID asc');

  const conceptIds = [...new Set(rows.map((r) => r.concept_ID).filter(Boolean))];
  const conceptMap = new Map();
  if (conceptIds.length > 0 && Concepts) {
    try {
      const conceptRows = await SELECT.from(Concepts)
        .columns('ID', 'slug', 'name')
        .where({ ID: { in: conceptIds } });
      for (const c of conceptRows || []) conceptMap.set(c.ID, c);
    } catch { /* fail-open */ }
  }

  return rows
    .map((r) => {
      const c = r.concept_ID ? conceptMap.get(r.concept_ID) : null;
      return {
        ID: r.ID,
        category: r.category,
        content: r.content,
        source: r.source,
        revision: r.revision ?? 1,
        lastConfirmedAt: r.lastConfirmedAt ?? null,
        createdAt: r.createdAt ?? null,
        modifiedAt: r.modifiedAt ?? null,
        conceptSlug: c?.slug ?? null,
        conceptName: c?.name ?? null,
      };
    })
    .sort((a, b) => {
      const ca = CATEGORY_ORDER.get(a.category) ?? 99;
      const cb = CATEGORY_ORDER.get(b.category) ?? 99;
      if (ca !== cb) return ca - cb;
      const ta = String(a.createdAt || '');
      const tb = String(b.createdAt || '');
      if (ta !== tb) return ta.localeCompare(tb);
      return String(a.ID).localeCompare(String(b.ID));
    });
}

/**
 * Return the full developer memory profile envelope consumed by the in-panel
 * drawer, /me/#joule-memory, and MCP `get_my_memories`.
 */
export async function getDeveloperMemoryProfile(userId, { category } = {}) {
  const [runtime, userSettings, items] = await Promise.all([
    getMemoryRuntimeConfig(),
    getUserMemorySettings(userId),
    listActiveMemories(userId, { category }),
  ]);

  return {
    featureEnabled: runtime.memoryEnabled,
    implicitCaptureAvailable: runtime.memoryImplicitCaptureEnabled,
    memoryEnabled: userSettings.memoryEnabled,
    autoCaptureEnabled: userSettings.autoCaptureEnabled,
    maxMemories: runtime.maxMemoriesPerUser,
    count: items.length,
    items,
  };
}

/**
 * Hard-delete all memories (ACTIVE and soft-DELETED) belonging to `userId`.
 */
export async function clearAllMemoriesForUser(userId) {
  if (!userId) return { deletedCount: 0 };
  const { DeveloperMemories } = cds.entities('com.sap.developers.ims');
  const deleted = await DELETE.from(DeveloperMemories).where({ user_ID: userId });
  const deletedCount = Number(deleted) || 0;
  if (deletedCount > 0) {
    metrics.counter('joule.memory.cleared_all', { count: deletedCount });
  }
  return { deletedCount };
}

/**
 * Permanently purge soft-deleted DeveloperMemories rows whose 1-click Undo
 * window has elapsed so deleted personal data is not retained indefinitely.
 */
export async function purgeExpiredDeletedMemories(retentionHours = 24) {
  const { DeveloperMemories } = cds.entities('com.sap.developers.ims');
  if (!DeveloperMemories) return 0;
  const cutoff = new Date(Date.now() - retentionHours * 60 * 60 * 1000).toISOString();
  const deleted = await DELETE.from(DeveloperMemories)
    .where({ status: 'DELETED', deletedAt: { '<': cutoff } });
  return Number(deleted) || 0;
}

/**
 * Build a self-contained JSON or Markdown export of a developer's Joule Memory profile.
 */
export function buildMemoriesExport(profile, format = 'json') {
  const fmt = String(format || 'json').toLowerCase();
  const exportedAt = new Date().toISOString();
  const dateStamp = exportedAt.slice(0, 10);

  if (fmt === 'markdown' || fmt === 'md') {
    const lines = [
      '# Joule Developer Memory Export',
      '',
      `- **Exported:** ${exportedAt}`,
      `- **Memory Enabled:** ${profile.memoryEnabled ? 'Yes' : 'Paused'}`,
      `- **Auto-save from Chat (Opt-in):** ${profile.autoCaptureEnabled ? 'Enabled' : 'Disabled'}`,
      `- **Saved Items:** ${profile.items.length} / ${profile.maxMemories}`,
      '',
    ];
    for (const cat of MEMORY_CATEGORIES) {
      const catItems = profile.items.filter((i) => i.category === cat);
      lines.push(`## ${MEMORY_CATEGORY_LABELS[cat]}`);
      lines.push('');
      if (catItems.length === 0) {
        lines.push('_No saved memories in this category._');
      } else {
        for (const it of catItems) {
          const conceptSuffix = it.conceptSlug ? ` _(Concept: ${it.conceptSlug})_` : '';
          lines.push(`- ${it.content} \`[${it.source}]\`${conceptSuffix}`);
        }
      }
      lines.push('');
    }
    return {
      filename: `joule-memory-${dateStamp}.md`,
      mimeType: 'text/markdown;charset=utf-8',
      content: lines.join('\n'),
    };
  }

  const payload = {
    schemaVersion: 1,
    exportedAt,
    settings: {
      memoryEnabled: profile.memoryEnabled,
      autoCaptureEnabled: profile.autoCaptureEnabled,
    },
    memories: profile.items.map((it) => ({
      category: it.category,
      content: it.content,
      source: it.source,
      conceptSlug: it.conceptSlug,
      createdAt: it.createdAt,
      modifiedAt: it.modifiedAt,
    })),
  };
  return {
    filename: `joule-memory-${dateStamp}.json`,
    mimeType: 'application/json;charset=utf-8',
    content: JSON.stringify(payload, null, 2),
  };
}
