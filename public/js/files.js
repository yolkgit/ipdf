/**
 * 파일 열기 / 저장.
 *
 * Windows 의 Edge·Chrome 에서는 File System Access API 로 아크로뱃처럼 동작한다 —
 * 파일을 열고 Ctrl+S 를 누르면 그 파일에 그대로 덮어쓴다.
 * Safari·iOS 처럼 이 API 가 없는 곳에서는 파일 선택 + 내려받기로 대신한다.
 */

export const canOverwrite = typeof window.showSaveFilePicker === 'function';

const PDF_TYPES = {
  description: 'PDF 문서',
  accept: { 'application/pdf': ['.pdf'] },
};

/**
 * PDF 열기.
 * @returns {Promise<{handle: FileSystemFileHandle|null, file: File, bytes: Uint8Array}|null>}
 */
export async function openPdf() {
  if (canOverwrite) {
    let handles;
    try {
      handles = await window.showOpenFilePicker({ types: [PDF_TYPES], multiple: false });
    } catch (e) {
      if (e.name === 'AbortError') return null; // 사용자가 취소
      throw e;
    }
    const handle = handles[0];
    const file = await handle.getFile();
    return { handle, file, bytes: new Uint8Array(await file.arrayBuffer()) };
  }

  const file = await pickFileFallback('application/pdf');
  if (!file) return null;
  return { handle: null, file, bytes: new Uint8Array(await file.arrayBuffer()) };
}

/** 열려 있는 파일에 그대로 덮어쓴다. 핸들이 없으면 false 를 돌려준다. */
export async function saveToHandle(handle, bytes) {
  if (!handle) return false;
  if (!(await ensureWritePermission(handle))) return false;

  const writable = await handle.createWritable();
  try {
    await writable.write(bytes);
  } finally {
    await writable.close();
  }
  return true;
}

/**
 * 다른 이름으로 저장.
 * @returns {Promise<FileSystemFileHandle|null>} 새 핸들 (폴백 경로에서는 null)
 */
export async function saveAs(bytes, suggestedName) {
  if (canOverwrite) {
    let handle;
    try {
      handle = await window.showSaveFilePicker({ suggestedName, types: [PDF_TYPES] });
    } catch (e) {
      if (e.name === 'AbortError') return null;
      throw e;
    }
    const writable = await handle.createWritable();
    try {
      await writable.write(bytes);
    } finally {
      await writable.close();
    }
    return handle;
  }

  await downloadBlob(new Blob([bytes], { type: 'application/pdf' }), suggestedName);
  return null;
}

/** 쓰기 권한 확인 — 최근 파일에서 다시 열 때 필요하다 */
export async function ensureWritePermission(handle) {
  const opts = { mode: 'readwrite' };
  if ((await handle.queryPermission(opts)) === 'granted') return true;
  return (await handle.requestPermission(opts)) === 'granted';
}

/**
 * 내려받기 / 공유.
 * iOS 의 홈 화면 앱(standalone)에서는 <a download> 가 먹지 않아 공유 시트를 먼저 쓴다.
 */
export async function downloadBlob(blob, filename) {
  const file = new File([blob], filename, { type: blob.type || 'application/pdf' });

  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: filename });
      return 'shared';
    } catch (e) {
      if (e.name === 'AbortError') return 'canceled';
    }
  }

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();

  const standalone = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
  if (standalone) window.open(url, '_blank');

  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return 'downloaded';
}

/** <input type=file> 폴백 */
export function pickFileFallback(accept, multiple = false) {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.multiple = multiple;
    input.style.display = 'none';
    document.body.appendChild(input);
    input.addEventListener('change', () => {
      resolve(multiple ? [...input.files] : (input.files?.[0] ?? null));
      input.remove();
    });
    input.addEventListener('cancel', () => {
      resolve(multiple ? [] : null);
      input.remove();
    });
    input.click();
  });
}

/** 아무 파일이나 고르기 (이미지·PDF 삽입용) */
export const pickFile = (accept, multiple = false) =>
  pickFileFallback(accept, multiple);

// ─────────────────────────────  최근 파일  ─────────────────────────────
//
// FileSystemFileHandle 은 IndexedDB 에 그대로 저장할 수 있어서,
// 브라우저를 껐다 켜도 "최근 파일"에서 바로 열 수 있다.

const DB_NAME = 'dhpdf';
const STORE = 'recent';
const MAX_RECENT = 12;

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) {
        req.result.createObjectStore(STORE, { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

const tx = async (mode, fn) => {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const result = fn(t.objectStore(STORE));
    t.oncomplete = () => resolve(result?.result ?? result);
    t.onerror = () => reject(t.error);
  });
};

export async function rememberFile({ handle, name, size }) {
  if (!handle) return; // 핸들이 없으면 다시 열 방법이 없어 기록할 이유도 없다
  try {
    await tx('readwrite', (store) =>
      store.put({ key: `${name}::${size}`, handle, name, size, openedAt: Date.now() }));
    await trimRecent();
  } catch (e) {
    console.warn('최근 파일 기록 실패:', e);
  }
}

export async function recentFiles() {
  try {
    const all = await tx('readonly', (store) => store.getAll());
    return (all ?? []).sort((a, b) => b.openedAt - a.openedAt);
  } catch {
    return [];
  }
}

export async function forgetFile(key) {
  try {
    await tx('readwrite', (store) => store.delete(key));
  } catch { /* 지우기 실패는 무시 */ }
}

async function trimRecent() {
  const all = await recentFiles();
  for (const item of all.slice(MAX_RECENT)) await forgetFile(item.key);
}

/** 최근 파일 항목을 실제로 연다. 권한이 거절되면 null. */
export async function reopenRecent(item) {
  if (!(await ensureWritePermission(item.handle))) return null;
  try {
    const file = await item.handle.getFile();
    return { handle: item.handle, file, bytes: new Uint8Array(await file.arrayBuffer()) };
  } catch (e) {
    // 파일이 옮겨졌거나 지워진 경우
    await forgetFile(item.key);
    throw new Error(`${item.name} 을(를) 찾을 수 없습니다. 옮겨졌거나 삭제된 것 같습니다.`);
  }
}
