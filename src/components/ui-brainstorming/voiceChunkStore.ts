/**
 * Write-Ahead Offline Audio Queue (Singleton IndexedDB Handle + In-Memory Fallback)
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
  recordingPartId?: string;
  offsetInPartSec?: number;
  /**
   * Recording mode at capture time (`solo_notes` = only the consultant's own notes). Kept with the
   * buffered chunk so a later offline-to-online sync still resolves the speaker as `Berater`.
   */
  recordingMode?: 'solo_notes' | 'conversation' | 'two_party';
  /** Speech-to-text stream opened during speech (`liveSttStreamer.ts`); a hint, never required. */
  sttStreamId?: string;
  /** Own notes: the card question when the consultant began this note (`soloNotesTap.ts`). */
  askedQuestion?: { itemId: string; label: string; question: string };
};

const DB_NAME = 'aphan-voice-queue-v1';
const STORE_NAME = 'voice_chunks';

const memoryFallback = new Map<string, QueuedVoiceChunk>();
let sharedDbPromise: Promise<IDBDatabase | null> | null = null;

function getVoiceQueueDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  if (sharedDbPromise) return sharedDbPromise;

  sharedDbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(STORE_NAME)) {
          req.result.createObjectStore(STORE_NAME, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => {
        req.result.onclose = () => {
          sharedDbPromise = null;
        };
        resolve(req.result);
      };
      req.onerror = () => {
        sharedDbPromise = null;
        resolve(null);
      };
      req.onblocked = () => {
        sharedDbPromise = null;
        resolve(null);
      };
    } catch {
      sharedDbPromise = null;
      resolve(null);
    }
  });

  return sharedDbPromise;
}

export async function enqueueVoiceChunk(chunk: QueuedVoiceChunk): Promise<void> {
  memoryFallback.set(chunk.id, chunk);
  const db = await getVoiceQueueDb();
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
  }
}

export async function listPendingVoiceChunks(visitId?: string): Promise<QueuedVoiceChunk[]> {
  const db = await getVoiceQueueDb();
  let items: QueuedVoiceChunk[] = [];
  if (db) {
    items = await new Promise<QueuedVoiceChunk[]>((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const req = tx.objectStore(STORE_NAME).getAll();
        req.onsuccess = () => resolve((req.result as QueuedVoiceChunk[]) ?? []);
        req.onerror = () => resolve([]);
      } catch {
        resolve([]);
      }
    });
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
  const db = await getVoiceQueueDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

/**
 * Deletes every buffered, not yet processed audio chunk of one visit (consent withdrawn).
 * Returns how many chunks were removed.
 */
export async function removeVoiceChunksForVisit(visitId: string): Promise<number> {
  const pending = await listPendingVoiceChunks(visitId);
  await Promise.all(pending.map((chunk) => removeVoiceChunk(chunk.id)));
  return pending.length;
}
