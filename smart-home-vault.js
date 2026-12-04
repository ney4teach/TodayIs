'use strict';

const smartHomeVault = (() => {
  const name = 'today-is-smart-home';
  const storeName = 'credentials';
  const record = 'yandex';

  async function transact(mode,operation) {
    const db = await new Promise((resolve,reject) => {
      const request = indexedDB.open(name,1);
      request.onupgradeneeded = () => request.result.createObjectStore(storeName);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      return await new Promise((resolve,reject) => {
        const transaction = db.transaction(storeName,mode);
        const request = operation(transaction.objectStore(storeName));
        transaction.oncomplete = () => resolve(request.result);
        transaction.onabort = () => reject(transaction.error);
      });
    } finally { db.close(); }
  }

  async function save(auth) {
    const key = await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const sealed = await crypto.subtle.encrypt({name:'AES-GCM',iv},key,new TextEncoder().encode(JSON.stringify(auth)));
    await transact('readwrite',store => store.put({key,iv,sealed},record));
  }

  async function restore() {
    const stored = await transact('readonly',store => store.get(record));
    if (!stored) return null;
    try {
      const bytes = await crypto.subtle.decrypt({name:'AES-GCM',iv:stored.iv},stored.key,stored.sealed);
      return JSON.parse(new TextDecoder().decode(bytes));
    } catch {
      await clear();
      return null;
    }
  }

  function clear() {
    return transact('readwrite',store => store.delete(record));
  }

  return {save,restore,clear};
})();
