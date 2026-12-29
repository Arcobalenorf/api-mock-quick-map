let database: Promise<IDBDatabase> | undefined;

function openDatabase(): Promise<IDBDatabase> {
  database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open("api-mock-documents", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("documents");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      database = undefined;
      reject(request.error);
    };
    request.onblocked = () => {
      database = undefined;
      reject(new Error("数据存储正在升级，请关闭其他插件窗口后重试"));
    };
  });
  return database;
}

async function transaction<T>(
  mode: IDBTransactionMode,
  operation: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("documents", mode);
    const request = operation(tx.objectStore("documents"));
    tx.oncomplete = () => resolve(request.result);
    tx.onerror = () => reject(tx.error ?? request.error);
    tx.onabort = () => reject(tx.error ?? new Error("存储事务已中止"));
  });
}

export const documentStore = {
  get: (key: string): Promise<unknown> => transaction("readonly", (store) => store.get(key)),
  put: async (key: string, value: unknown): Promise<void> => {
    await transaction("readwrite", (store) => store.put(value, key));
  },
  remove: async (key: string): Promise<void> => {
    await transaction("readwrite", (store) => store.delete(key));
  },
  keys: (): Promise<IDBValidKey[]> => transaction("readonly", (store) => store.getAllKeys()),
};
