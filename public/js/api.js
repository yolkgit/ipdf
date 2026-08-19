/** 서버 통신. 모든 요청에 CSRF 방어용 헤더를 붙인다. */

const HEADERS = { 'X-Requested-With': 'dhpdf' };

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function request(method, path, { body, raw, query, signal } = {}) {
  const url = new URL(path, location.origin);
  for (const [k, v] of Object.entries(query ?? {})) {
    if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, v);
  }

  const init = { method, headers: { ...HEADERS }, credentials: 'same-origin', signal };

  if (raw instanceof Blob || raw instanceof ArrayBuffer || ArrayBuffer.isView(raw)) {
    init.headers['Content-Type'] = 'application/pdf';
    init.body = raw;
  } else if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }

  let res;
  try {
    res = await fetch(url, init);
  } catch (e) {
    if (e.name === 'AbortError') throw e;
    throw new ApiError(0, '서버에 연결할 수 없습니다. 네트워크를 확인해 주세요.');
  }

  const type = res.headers.get('content-type') || '';
  if (type.includes('application/pdf') || type.startsWith('image/')) {
    if (!res.ok) throw new ApiError(res.status, '파일을 가져오지 못했습니다.');
    return res.blob();
  }

  let data = null;
  if (type.includes('application/json')) {
    data = await res.json().catch(() => null);
  }

  if (!res.ok) {
    throw new ApiError(res.status, data?.error || `요청이 실패했습니다. (${res.status})`);
  }
  return data;
}

export const api = {
  get: (p, o) => request('GET', p, o),
  post: (p, body, o) => request('POST', p, { ...o, body }),
  put: (p, body, o) => request('PUT', p, { ...o, body }),
  patch: (p, body, o) => request('PATCH', p, { ...o, body }),
  del: (p, o) => request('DELETE', p, o),
  /** raw PDF 업로드 (멀티파트 대신 본문에 바로 싣는다) */
  upload: (p, blob, name) => request('POST', p, { raw: blob, query: { name: encodeURIComponent(name) } }),
};

/**
 * 파일 저장.
 * iOS Safari 의 홈 화면 앱(standalone)에서는 <a download> 가 동작하지 않아
 * 공유 시트(Web Share)를 먼저 시도하고, 안 되면 새 탭으로 연다.
 */
export async function saveFile(blob, filename) {
  const file = new File([blob], filename, { type: blob.type || 'application/pdf' });

  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: filename });
      return 'shared';
    } catch (e) {
      if (e.name === 'AbortError') return 'canceled'; // 사용자가 공유 시트를 닫음
      // 공유가 안 되면 아래 방법으로 계속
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

  // standalone iOS 는 download 속성을 무시하므로 새 탭으로 한 번 더 시도한다
  const standalone = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
  if (standalone) window.open(url, '_blank');

  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return 'downloaded';
}
