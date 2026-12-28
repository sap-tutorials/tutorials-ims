import type { SourceFile } from '../types/playground';

const DB_NAME = 'sap-abap-cloud-playground';
const STORE_NAME = 'workspaces';
const FALLBACK_KEY = 'sap-abap-playground-autosave-v1';

export interface SavedWorkspaceRecord {
  id: string;
  starterId: string;
  title: string;
  activeFile: string;
  files: SourceFile[];
  updatedAt: number;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('indexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('indexedDB open failed'));
  });
}

export async function saveWorkspaceDraft(record: SavedWorkspaceRecord): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    try {
      localStorage.setItem(FALLBACK_KEY, JSON.stringify(record));
    } catch {
      // Ignore storage quota errors
    }
  }
}

export async function loadWorkspaceDraft(id = 'current'): Promise<SavedWorkspaceRecord | null> {
  try {
    const db = await openDb();
    const res = await new Promise<SavedWorkspaceRecord | null>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(id);
      req.onsuccess = () => resolve((req.result as SavedWorkspaceRecord | undefined) ?? null);
      req.onerror = () => reject(req.error);
    });
    db.close();
    if (res) return res;
  } catch {
    // Fallback to localStorage
  }

  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(FALLBACK_KEY) : null;
    return raw ? (JSON.parse(raw) as SavedWorkspaceRecord) : null;
  } catch {
    return null;
  }
}
