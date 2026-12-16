// Browser IndexedDB local revision history for Prompt Optimizer (#3477).
// Mirrors app/ontology-studio/src/lib/sandbox-db.ts: max 30 local snapshots,
// zero server PII, graceful in-memory fallback when IndexedDB is unavailable.

import type { PromptOptimizationResult, TargetRuntime } from '../api/prompt-optimizer-api';

export interface PromptHistorySnapshot {
  id: string;
  version: number;
  createdAt: string;
  targetRuntime: TargetRuntime;
  rawPrompt: string;
  optimizedPromptMarkdown: string;
  synthesisMode: string;
  qualityScoreTotal: number;
  result: PromptOptimizationResult;
}

const DB_NAME = 'sap-prompt-optimizer-history-v1';
const STORE_NAME = 'revisions';
const MAX_SNAPSHOTS = 30;

const memoryFallback: PromptHistorySnapshot[] = [];

function hasIndexedDb(): boolean {
  return typeof indexedDB !== 'undefined' && indexedDB !== null;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function listHistorySnapshots(): Promise<PromptHistorySnapshot[]> {
  if (!hasIndexedDb()) {
    return [...memoryFallback].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  try {
    const db = await openDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).getAll();
      req.onsuccess = () => {
        const items = (req.result as PromptHistorySnapshot[]) || [];
        items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        resolve(items);
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    return [...memoryFallback].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
}

export async function saveHistorySnapshot(snapshot: PromptHistorySnapshot): Promise<PromptHistorySnapshot[]> {
  if (!hasIndexedDb()) {
    memoryFallback.unshift(snapshot);
    if (memoryFallback.length > MAX_SNAPSHOTS) memoryFallback.length = MAX_SNAPSHOTS;
    return [...memoryFallback];
  }
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(snapshot);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });

    const all = await listHistorySnapshots();
    if (all.length > MAX_SNAPSHOTS) {
      const excess = all.slice(MAX_SNAPSHOTS);
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        for (const item of excess) store.delete(item.id);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      return all.slice(0, MAX_SNAPSHOTS);
    }
    return all;
  } catch {
    memoryFallback.unshift(snapshot);
    if (memoryFallback.length > MAX_SNAPSHOTS) memoryFallback.length = MAX_SNAPSHOTS;
    return [...memoryFallback];
  }
}

export async function clearHistorySnapshots(): Promise<void> {
  memoryFallback.length = 0;
  if (!hasIndexedDb()) return;
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // ignore storage errors
  }
}

export function _clearHistoryMemoryForTests(): void {
  memoryFallback.length = 0;
}
