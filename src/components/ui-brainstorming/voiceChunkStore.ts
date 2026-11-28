/**
 * Write-Ahead Offline Audio Queue (IndexedDB + In-Memory Fallback)
 * Persists standalone 16 kHz Mono WAV utterance segments immediately on capture
 * so zero spoken facts are lost in offline basements without reception.
 */

export type QueuedVoiceChunk = {
  id: string;
  visitId: string;
  seq: number;
  createdAt: string;
  startSeconds: number;
  durationMs: number;
  mimeType: string;
  wavBlob: Blob;
};

const DB_NAME = 'aphan-voice-queue-v1';
const STORE_NAME = 'voice_chunks';

const memoryFallback = new Map<string, QueuedVoiceChunk>();

function openVoiceQueueDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(STORE_NAME)) {
          req.result.createObjectStore(STORE_NAME, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function enqueueVoiceChunk(chunk: QueuedVoiceChunk): Promise<void> {
  memoryFallback.set(chunk.id, chunk);
  const db = await openVoiceQueueDb();
  if (!db) return;
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(chunk);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Keep memoryFallback copy intact if quota/private mode blocks IDB
  } finally {
    db.close();
  }
}

export async function listPendingVoiceChunks(visitId?: string): Promise<QueuedVoiceChunk[]> {
  const db = await openVoiceQueueDb();
  let items: QueuedVoiceChunk[] = [];
  if (db) {
    try {
      items = await new Promise<QueuedVoiceChunk[]>((resolve) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const req = tx.objectStore(STORE_NAME).getAll();
        req.onsuccess = () => resolve((req.result as QueuedVoiceChunk[]) ?? []);
        req.onerror = () => resolve([]);
      });
    } finally {
      db.close();
    }
  }

  const merged = new Map<string, QueuedVoiceChunk>();
  for (const m of memoryFallback.values()) merged.set(m.id, m);
  for (const d of items) merged.set(d.id, d);

  const all = Array.from(merged.values());
  const filtered = visitId ? all.filter((c) => c.visitId === visitId) : all;
  return filtered.sort((a, b) => a.seq - b.seq || a.createdAt.localeCompare(b.createdAt));
}

export async function removeVoiceChunk(id: string): Promise<void> {
  memoryFallback.delete(id);
  const db = await openVoiceQueueDb();
  if (!db) return;
  try {
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } finally {
    db.close();
  }
}
