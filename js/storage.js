// Saved state, so a tab survives a refresh. Settings live in sessionStorage, which belongs to the
// tab. Image files are too big for that, so they live in IndexedDB, which is shared between tabs
// and can't be cleaned up when a tab closes. pickImagesToDelete in core.js keeps it bounded.

import { pickImagesToDelete } from './core.js';

const SESSION_KEY = 'block-cropper.session';
const DB_NAME = 'block-cropper';
const STORE = 'images';

export function readSession() {
  try {
    return JSON.parse(sessionStorage.getItem(SESSION_KEY));
  } catch {
    return null;
  }
}

export function writeSession(session) {
  try {
    sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
  } catch {
    // Without sessionStorage the app still works. It just won't survive a refresh.
  }
}

export function clearSession() {
  try {
    sessionStorage.removeItem(SESSION_KEY);
  } catch {
    // Nothing could have been saved either.
  }
}

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: 'id' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** Opening a database creates it, so reads check first and don't undo Clear all saved data. */
async function databaseExists() {
  if (!indexedDB.databases) return true; // Older browsers can't check, and an empty database is harmless.
  return (await indexedDB.databases()).some((db) => db.name === DB_NAME);
}

/** Runs one transaction, resolving with the result of the request `work` returns, if any. */
async function transact(mode, work) {
  if (mode === 'readonly' && !(await databaseExists())) return undefined;
  const db = await openDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const request = work(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(request?.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    // Holding no connection open lets Clear all saved data delete the database from any tab.
    db.close();
  }
}

// Duplicating a tab copies its sessionStorage, so two tabs can share one saved image. Before deleting
// an image, a tab asks whether any other open tab is using it.
const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(DB_NAME) : null;

export function answerImageUseQueries(currentImageId) {
  channel?.addEventListener('message', ({ data }) => {
    if (data.ask && data.ask === currentImageId()) channel.postMessage({ inUse: data.ask });
  });
}

export function imageInUseElsewhere(id) {
  if (!channel) return Promise.resolve(false);
  return new Promise((resolve) => {
    const finish = (answer) => {
      clearTimeout(timer);
      channel.removeEventListener('message', onMessage);
      resolve(answer);
    };
    const onMessage = ({ data }) => {
      if (data.inUse === id) finish(true);
    };
    const timer = setTimeout(() => finish(false), 150);
    channel.addEventListener('message', onMessage);
    channel.postMessage({ ask: id });
  });
}

export function newImageId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export const saveImage = (id, blob) => transact('readwrite', (store) => store.put({
  id, blob, size: blob.size, savedAt: Date.now(),
}));

export const deleteImage = (id) => transact('readwrite', (store) => store.delete(id));

export const listImages = async () => (await transact('readonly', (store) => store.getAll())) ?? [];

/** Loads an image and marks it as recently used, so a tab in active use keeps its image. */
export async function loadImage(id) {
  const record = await transact('readonly', (store) => store.get(id));
  if (record) await transact('readwrite', (store) => store.put({ ...record, savedAt: Date.now() }));
  return record;
}

export async function pruneImages(keepId) {
  const doomed = pickImagesToDelete(await listImages(), Date.now(), keepId);
  await Promise.all(doomed.map(deleteImage));
}

export function deleteAllImages() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(DB_NAME);
    request.onsuccess = () => resolve();
    request.onblocked = () => resolve();
    request.onerror = () => reject(request.error);
  });
}
