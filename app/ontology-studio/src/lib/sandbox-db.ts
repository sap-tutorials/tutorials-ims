/**
 * IndexedDB persistence for the anonymous Local Sandbox mode (#3473).
 * Falls back gracefully to an in-memory Map when IndexedDB is unavailable
 * (e.g. private browsing restrictions or Node/happy-dom unit tests).
 */

export interface LayoutEntry {
  x?: number;
  y?: number;
  pinned?: boolean;
  collapsed?: boolean;
  showInherited?: boolean;
}

export interface SandboxRecord {
  slug: string;
  turtleSource: string;
  prefixes: Record<string, string>;
  activeLensKey: string;
  layoutMap: Record<string, LayoutEntry>;
  expandedIris?: string[];
  baseRevisionNumber: number;
  updatedAt: string;
}

const DB_NAME = 'sap-developers-ontology-sandbox';
const DB_VERSION = 1;
const STORE_NAME = 'sandboxes';

const memoryFallback = new Map<string, SandboxRecord>();

function hasIndexedDb(): boolean {
  return typeof globalThis !== 'undefined' && typeof globalThis.indexedDB !== 'undefined';
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = globalThis.indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'slug' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Failed to open sandbox IndexedDB'));
  });
}

export async function loadSandboxRecord(slug: string): Promise<SandboxRecord | null> {
  const key = slug.trim().toLowerCase();
  if (!hasIndexedDb()) {
    return memoryFallback.get(key) ?? null;
  }
  try {
    const db = await openDb();
    return await new Promise<SandboxRecord | null>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(key);
      req.onsuccess = () => resolve((req.result as SandboxRecord | undefined) ?? null);
      req.onerror = () => reject(req.error);
      tx.oncomplete = () => db.close();
    });
  } catch {
    return memoryFallback.get(key) ?? null;
  }
}

export async function saveSandboxRecord(record: SandboxRecord): Promise<void> {
  const normalized: SandboxRecord = {
    ...record,
    slug: record.slug.trim().toLowerCase(),
  };
  memoryFallback.set(normalized.slug, normalized);
  if (!hasIndexedDb()) return;
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const req = store.put(normalized);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
      tx.oncomplete = () => db.close();
    });
  } catch {
    // Keep memoryFallback copy so editing never crashes if storage quota is full
  }
}

export async function deleteSandboxRecord(slug: string): Promise<void> {
  const key = slug.trim().toLowerCase();
  memoryFallback.delete(key);
  if (!hasIndexedDb()) return;
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const req = store.delete(key);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
      tx.oncomplete = () => db.close();
    });
  } catch {
    // Best-effort cleanup
  }
}

export function _clearSandboxMemoryForTests(): void {
  memoryFallback.clear();
}
