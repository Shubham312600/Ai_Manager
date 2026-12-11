/**
 * IndexedDB + in-memory Blob store for large user-imported APK/archive files (up to 2 GB)
 * in On-Device Standalone Mode without hitting localStorage's 5 MB quota.
 */

const DB_NAME = 'ai_manager_large_blobs_v1';
const DB_VERSION = 1;
const STORE_NAME = 'blobs';

const memoryBlobCache = new Map<string, Blob>();

function openBlobDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function storeLargeBlob(pathKey: string, blob: Blob): Promise<void> {
  memoryBlobCache.set(pathKey, blob);
  const db = await openBlobDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(blob, pathKey);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function getLargeBlob(pathKey: string): Promise<Blob | null> {
  const mem = memoryBlobCache.get(pathKey);
  if (mem) return mem;
  const db = await openBlobDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(pathKey);
      req.onsuccess = () => {
        const result = req.result instanceof Blob ? req.result : null;
        if (result) memoryBlobCache.set(pathKey, result);
        resolve(result);
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function deleteLargeBlob(pathKey: string): Promise<void> {
  memoryBlobCache.delete(pathKey);
  const db = await openBlobDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(pathKey);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function copyLargeBlob(sourceKey: string, targetKey: string): Promise<boolean> {
  const blob = await getLargeBlob(sourceKey);
  if (!blob) return false;
  await storeLargeBlob(targetKey, blob);
  return true;
}

export async function moveLargeBlob(sourceKey: string, targetKey: string): Promise<boolean> {
  if (sourceKey === targetKey) return true;
  const copied = await copyLargeBlob(sourceKey, targetKey);
  if (copied) {
    await deleteLargeBlob(sourceKey);
  }
  return copied;
}

export function clearMemoryBlobCache(): void {
  memoryBlobCache.clear();
}

