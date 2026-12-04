// IndexedDB: "sessions" keeps saved paths, "files" keeps the local videos so a reload works offline.
const DB = (() => {
  let opening;

  function open() {
    opening ??= new Promise((resolve, reject) => {
      const req = indexedDB.open('multi-camera-tracker', 1);
      req.onupgradeneeded = () => {
        req.result.createObjectStore('sessions', { keyPath: 'id' }).createIndex('createdAt', 'createdAt');
        req.result.createObjectStore('files', { keyPath: 'key' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return opening;
  }

  async function run(store, mode, work) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(store, mode);
      const req = work(tx.objectStore(store));
      tx.oncomplete = () => resolve(req?.result);
      tx.onabort = tx.onerror = () => reject(tx.error);
    });
  }

  return {
    saveSession: (s) => run('sessions', 'readwrite', (st) => st.put(s)),
    sessions: async () => (await run('sessions', 'readonly', (st) => st.index('createdAt').getAll())).reverse(),
    deleteSession: (id) => run('sessions', 'readwrite', (st) => st.delete(id)),
    saveFiles: (entries) => run('files', 'readwrite', (st) => { entries.forEach((e) => st.put(e)); }),
    files: () => run('files', 'readonly', (st) => st.getAll()),
    forgetFiles: () => run('files', 'readwrite', (st) => st.clear()),
  };
})();
