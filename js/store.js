// Kleine IndexedDB-opslag: alles blijft op het toestel, niets gaat naar een server.
const DB = "wandelvrij";
const VERSION = 1;
let dbp = null;

function open() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("routes")) db.createObjectStore("routes", { keyPath: "id" });
      if (!db.objectStoreNames.contains("hikes")) db.createObjectStore("hikes", { keyPath: "id" });
      if (!db.objectStoreNames.contains("kv")) db.createObjectStore("kv");
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}

async function tx(store, mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const s = t.objectStore(store);
    const r = fn(s);
    t.oncomplete = () => resolve(r && "result" in r ? r.result : undefined);
    t.onerror = () => reject(t.error);
  });
}

export const store = {
  all: (name) => tx(name, "readonly", (s) => s.getAll()).then((r) => r || []),
  get: (name, id) => tx(name, "readonly", (s) => s.get(id)),
  put: (name, obj) => tx(name, "readwrite", (s) => s.put(obj)),
  del: (name, id) => tx(name, "readwrite", (s) => s.delete(id)),
  getKV: (k) => tx("kv", "readonly", (s) => s.get(k)),
  setKV: (k, v) => tx("kv", "readwrite", (s) => s.put(v, k))
};

export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
