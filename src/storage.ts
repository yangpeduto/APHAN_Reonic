import type { Visit } from './domain';

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('aphan-reonic-v1', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('visits');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () =>
      reject(new Error('Lokaler Speicher wird von einem anderen Tab blockiert.'));
  });
}

export async function loadVisit(): Promise<Visit | undefined> {
  const db = await openDB();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('visits', 'readonly');
      const req = tx.objectStore('visits').get('active');
      req.onsuccess = () => resolve(req.result?.version === 1 ? req.result : undefined);
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}

let queue: Promise<void> = Promise.resolve();
export function saveVisit(visit: Visit): Promise<void> {
  queue = queue
    .catch(() => {})
    .then(async () => {
      const db = await openDB();
      try {
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction('visits', 'readwrite');
          tx.objectStore('visits').put(visit, 'active');
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
          tx.onabort = () => reject(tx.error ?? new Error('Speichern abgebrochen.'));
        });
      } finally {
        db.close();
      }
    });
  return queue;
}
