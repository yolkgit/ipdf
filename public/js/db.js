/**
 * IndexedDB 열기 — 최근 파일과 서명·도장 보관함이 같은 DB를 나눠 쓴다.
 * 저장소를 새로 추가하려면 VERSION 을 올리고 onupgradeneeded 에 한 줄 더한다.
 */
// ⚠ 앱 이름을 iPDF 로 바꿨어도 이 값은 그대로 둔다.
//   여기를 고치면 브라우저가 빈 DB를 새로 만들어, 이미 등록해 둔 서명·도장과
//   최근 파일 목록이 통째로 사라진 것처럼 보인다. (stamplib.js 의 localStorage 키도 마찬가지)
const DB_NAME = 'dhpdf';
const VERSION = 2;

export const STORE = {
  RECENT: 'recent', // 최근 연 파일 (FileSystemFileHandle)
  STAMPS: 'stamps', // 내 서명·도장 보관함
};

let dbPromise = null;

export function openDb() {
  return (dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE.RECENT)) {
        db.createObjectStore(STORE.RECENT, { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains(STORE.STAMPS)) {
        db.createObjectStore(STORE.STAMPS, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }));
}

/** 저장소 하나를 열어 작업한다. fn 이 돌려준 IDBRequest 의 결과를 준다. */
export async function tx(storeName, mode, fn) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const t = db.transaction(storeName, mode);
    const req = fn(t.objectStore(storeName));
    t.oncomplete = () => resolve(req?.result ?? req);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}
