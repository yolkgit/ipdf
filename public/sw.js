/**
 * 서비스워커 — 오프라인에서도 쓸 수 있게 앱 파일을 캐시한다.
 *
 * PDF 자체는 서버로 보내지 않으므로 캐시할 것도 없다.
 * 한글 폰트(10MB)는 처음 쓸 때 받아 캐시해 두면 그 뒤로는 오프라인에서도 저장할 수 있다.
 */
// 판을 올리면 activate 때 옛 캐시를 지운다. 아이콘·앱 이름을 바꿀 때마다 올릴 것.
const VERSION = 'ipdf-v5';
const SHELL = `${VERSION}-shell`;

const SHELL_FILES = [
  '/',
  '/css/app.css',
  '/js/main.js',
  '/js/ui.js',
  '/js/files.js',
  '/js/history.js',
  '/js/constants.js',
  '/js/fontsubset.js',
  '/js/stamps.js',
  '/js/stamplib.js',
  '/js/db.js',
  '/js/pagepanel.js',
  '/js/install.js',
  '/vendor/fontkit.umd.js',
  '/vendor/pdf-lib.esm.js',
  '/vendor/pdfjs/pdf.mjs',
  '/vendor/pdfjs/pdf.worker.mjs',
  '/js/viewer/pdfviewer.js',
  '/js/editor/overlay.js',
  '/js/editor/tools.js',
  '/js/editor/signpad.js',
  '/js/editor/pages.js',
  '/js/editor/forms.js',
  '/js/editor/textedit.js',
  '/js/editor/draw.js',
  '/js/editor/export.js',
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

  // 라이브러리·폰트는 판을 고정해 두어 내용이 바뀌지 않으므로 캐시 우선.
  // 앱 코드와 아이콘은 우리가 고치는 것이라, 온라인이면 새 것을 먼저 본다.
  const isImmutable = /^\/(vendor|fonts)\//.test(url.pathname);

  if (isImmutable) {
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

  e.respondWith(
    fetch(request)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(SHELL).then((c) => c.put(request, copy));
        }
        return res;
      })
      .catch(() => caches.match(request).then((hit) => hit ?? caches.match('/'))),
  );
});
