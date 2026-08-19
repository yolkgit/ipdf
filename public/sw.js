/**
 * 서비스워커.
 *
 * 앱 껍데기와 pdf.js 같은 무거운 라이브러리만 캐시한다.
 * 결재 문서와 API 응답은 절대 캐시하지 않는다 — 오래된 결재 상태를 보여주면
 * 이미 승인된 문서를 다시 승인하려 드는 등 실제 업무 사고로 이어진다.
 */
const VERSION = 'dhpdf-v1';
const SHELL = `${VERSION}-shell`;

// index.html 은 넣지 않는다 — 서버가 요청마다 CSP nonce 를 새로 심어 보내므로
// 캐시된 사본을 쓰면 인라인 스크립트가 막혀 앱이 뜨지 않는다.
const SHELL_FILES = [
  '/',
  '/css/app.css',
  '/manifest.webmanifest',
  '/icons/icon-192.png',
  '/icons/apple-touch-icon.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(SHELL)
      .then((c) => c.addAll(SHELL_FILES))
      .catch(() => {}) // 하나라도 실패했다고 설치를 막지는 않는다
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => !k.startsWith(VERSION)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const { request } = e;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // API·문서 파일은 언제나 네트워크. 캐시된 결재 상태는 위험하다.
  if (url.pathname.startsWith('/api/')) return;

  // 라이브러리·아이콘·폰트는 내용이 바뀌지 않으므로 캐시 우선
  const isStatic = /^\/(vendor|icons|css|js|shared)\//.test(url.pathname);

  if (isStatic) {
    e.respondWith(
      caches.match(request).then((hit) =>
        hit ?? fetch(request).then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(SHELL).then((c) => c.put(request, copy));
          }
          return res;
        })),
    );
    return;
  }

  // 그 밖의 화면 요청은 네트워크 우선, 끊겼을 때만 캐시된 앱 껍데기로
  e.respondWith(
    fetch(request).catch(() => caches.match(request).then((hit) => hit ?? caches.match('/'))),
  );
});
