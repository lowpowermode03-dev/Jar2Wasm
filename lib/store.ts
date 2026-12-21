// Local persistence for conversion history (localStorage) and generated
// project artifacts (IndexedDB). Everything stays in the user's browser;
// nothing is uploaded to a server.

export interface HistoryEntry {
  id: string;
  at: string; // ISO
  fileName: string;
  fileSize: number;
  strategy: "A" | "B" | "C" | "D" | "?";
  status: "success" | "failed";
  durationMs: number;
  detail: string; // short outcome summary (entry point, error, ...)
  /** Backend that produced the result (see lib/backends.ts), when known. */
  backend?: string;
  /** Verification-center summary (e.g. "6 passed, 0 failed, 1 warning(s) of 7 checks"). */
  verification?: string;
}

const HISTORY_KEY = "jar2wasm.history.v1";
const HISTORY_LIMIT = 200;

export function loadHistory(): HistoryEntry[] {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as HistoryEntry[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function addHistory(entry: Omit<HistoryEntry, "id" | "at">): HistoryEntry {
  const full: HistoryEntry = {
    ...entry,
    id: `${Date.now()}-${Math.abs(hashCode(entry.fileName + entry.strategy + entry.status))}`,
    at: new Date().toISOString(),
  };
  const list = [full, ...loadHistory()].slice(0, HISTORY_LIMIT);
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(list));
  } catch {
    // storage full/unavailable: history is best-effort
  }
  return full;
}

/** Remove one history entry by id (no-op if absent). */
export function deleteHistoryEntry(id: string): void {
  try {
    const raw = window.localStorage.getItem(HISTORY_KEY);
    if (!raw) return;
    const list = JSON.parse(raw) as HistoryEntry[];
    window.localStorage.setItem(HISTORY_KEY, JSON.stringify(list.filter((e) => e.id !== id)));
  } catch { /* storage unavailable */ }
}

/** Merge imported entries (e.g. an exported history JSON from another
 *  browser/profile). Duplicates by id are skipped; newest win on order.
 *  Returns how many were actually added. Malformed input adds nothing. */
export function importHistory(incoming: unknown): number {
  if (!Array.isArray(incoming)) return 0;
  const valid = incoming.filter(
    (e): e is HistoryEntry =>
      !!e && typeof e === "object" &&
      typeof (e as HistoryEntry).id === "string" &&
      typeof (e as HistoryEntry).fileName === "string" &&
      typeof (e as HistoryEntry).at === "string",
  );
  if (!valid.length) return 0;
  const current = loadHistory();
  const seen = new Set(current.map((e) => e.id));
  const added = valid.filter((e) => !seen.has(e.id));
  if (!added.length) return 0;
  const merged = [...added, ...current]
    .sort((a, b) => (a.at < b.at ? 1 : -1))
    .slice(0, 200);
  try {
    window.localStorage.setItem(HISTORY_KEY, JSON.stringify(merged));
  } catch { return 0; }
  return added.length;
}

export function clearHistory(): void {
  try {
    localStorage.removeItem(HISTORY_KEY);
  } catch {
    /* ignore */
  }
}

function hashCode(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (Math.imul(31, h) + s.charCodeAt(i)) | 0;
  return h;
}

// --- Projects (IndexedDB) ----------------------------------------------------

export interface StoredProject {
  id: string;
  name: string;
  sourceName: string;
  createdAt: string;
  strategy: "B" | "C" | "D";
  zip: Uint8Array;
  fileCount: number;
  /** ZIP size in bytes, recorded at save time (older projects may lack it). */
  zipSize?: number;
}

const DB_NAME = "jar2wasm";
const DB_VERSION = 1;
const STORE = "projects";

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: "id" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function tx<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const t = db.transaction(STORE, mode);
        const req = fn(t.objectStore(STORE));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
        t.oncomplete = () => db.close();
      })
  );
}

export async function saveProject(p: StoredProject): Promise<void> {
  await tx("readwrite", (s) => s.put(p) as unknown as IDBRequest<void>);
}

export async function listProjects(): Promise<Omit<StoredProject, "zip">[]> {
  const all = await tx<StoredProject[]>("readonly", (s) => s.getAll() as IDBRequest<StoredProject[]>);
  return all
    .map(({ zip, ...rest }) => rest)
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}

export async function getProjectZip(id: string): Promise<StoredProject | undefined> {
  return tx<StoredProject | undefined>("readonly", (s) => s.get(id) as IDBRequest<StoredProject | undefined>);
}

export async function renameProject(id: string, name: string): Promise<void> {
  const p = await getProjectZip(id);
  if (!p) throw new Error("Project not found (was it deleted?)");
  await saveProject({ ...p, name });
}

export async function deleteProject(id: string): Promise<void> {
  await tx("readwrite", (s) => s.delete(id) as unknown as IDBRequest<void>);
}

export function newProjectId(): string {
  return `${Date.now().toString(36)}-${Math.floor(Math.random() * 1e9).toString(36)}`;
}
