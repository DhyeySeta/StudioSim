/* Local-only imported 3D models.
   The user's own downloaded models (Blender exports, purchased
   character packs, …) are stored in this browser's IndexedDB and
   NEVER uploaded: licences for such packs commonly forbid sharing
   or redistributing the files, so StudioSim keeps them on the
   device that imported them. Metadata and file bytes live in
   separate stores so listing the library never loads the meshes. */

export interface LocalModelMeta {
  id: string;
  name: string;
  fileName: string;
  format: "glb" | "gltf" | "fbx" | "obj";
  sizeBytes: number;
  triangles: number;
  animations: number;
  clipNames: string[];
  widthFt: number;
  depthFt: number;
  heightFt: number;
  createdAt: number;
}

export interface LocalModelFile { name: string; blob: Blob }

const DB_NAME = "studiosim-local-models";
const META = "meta";
const FILES = "files";

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(META)) db.createObjectStore(META, { keyPath: "id" });
      if (!db.objectStoreNames.contains(FILES)) db.createObjectStore(FILES, { keyPath: "id" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("IndexedDB unavailable"));
  });
}

function tx<T>(stores: string[], mode: IDBTransactionMode,
  run: (t: IDBTransaction) => IDBRequest<T> | void): Promise<T> {
  return openDb().then((db) => new Promise<T>((resolve, reject) => {
    const t = db.transaction(stores, mode);
    let result: T;
    const req = run(t);
    if (req) req.onsuccess = () => { result = req.result; };
    t.oncomplete = () => { db.close(); resolve(result); };
    t.onerror = () => { db.close(); reject(t.error ?? new Error("IndexedDB write failed")); };
    t.onabort = () => { db.close(); reject(t.error ?? new Error("IndexedDB write aborted")); };
  }));
}

export async function listLocalModels(): Promise<LocalModelMeta[]> {
  const all = await tx<LocalModelMeta[]>([META], "readonly",
    (t) => t.objectStore(META).getAll() as IDBRequest<LocalModelMeta[]>);
  return (all ?? []).sort((a, b) => b.createdAt - a.createdAt);
}

export async function putLocalModel(meta: LocalModelMeta, files: LocalModelFile[]): Promise<void> {
  await tx([META, FILES], "readwrite", (t) => {
    t.objectStore(META).put(meta);
    t.objectStore(FILES).put({ id: meta.id, files });
  });
}

export async function getLocalModelFiles(id: string): Promise<LocalModelFile[] | null> {
  const row = await tx<{ id: string; files: LocalModelFile[] } | undefined>(
    [FILES], "readonly",
    (t) => t.objectStore(FILES).get(id) as IDBRequest<{ id: string; files: LocalModelFile[] } | undefined>);
  return row?.files ?? null;
}

export async function renameLocalModel(id: string, name: string): Promise<void> {
  const meta = await tx<LocalModelMeta | undefined>([META], "readonly",
    (t) => t.objectStore(META).get(id) as IDBRequest<LocalModelMeta | undefined>);
  if (!meta) return;
  await tx([META], "readwrite", (t) => { t.objectStore(META).put({ ...meta, name }); });
}

export async function deleteLocalModel(id: string): Promise<void> {
  await tx([META, FILES], "readwrite", (t) => {
    t.objectStore(META).delete(id);
    t.objectStore(FILES).delete(id);
  });
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
