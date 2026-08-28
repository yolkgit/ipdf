/**
 * 정적 파일 서버.
 *
 * 이 프로그램은 전부 브라우저에서 돌아간다 — PDF를 서버로 보내지 않는다.
 * 서버가 하는 일은 앱 파일을 내려주는 것뿐이라 외부 라이브러리를 쓰지 않는다.
 * (모듈·워커·WASM 때문에 file:// 로는 못 열어서 최소한의 서버가 필요하다)
 */
import { createServer } from 'node:http';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), 'public');
const PORT = Number(process.env.PORT) || 3009;
const HOST = process.env.HOST || '0.0.0.0';

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.bcmap': 'application/octet-stream',
  '.pfb': 'application/octet-stream',
  '.icc': 'application/vnd.iccprofile',
  '.txt': 'text/plain; charset=utf-8',
  '.pdf': 'application/pdf',
};

const server = createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host ?? 'localhost'}`);

  // 경로 조작 차단: 정규화한 뒤 public 밖으로 나가는 요청은 거부
  let pathname = decodeURIComponent(url.pathname);
  if (pathname.endsWith('/')) pathname += 'index.html';
  const filePath = normalize(join(ROOT, pathname));
  if (!filePath.startsWith(ROOT + sep) && filePath !== join(ROOT, 'index.html')) {
    res.writeHead(403).end('Forbidden');
    return;
  }

  const target = existsSync(filePath) && statSync(filePath).isFile()
    ? filePath
    : join(ROOT, 'index.html'); // 그 외에는 앱 셸로

  const ext = extname(target).toLowerCase();

  res.setHeader('Content-Type', TYPES[ext] ?? 'application/octet-stream');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  // 라이브러리·폰트는 오래 캐시, 앱 코드는 매번 확인.
  // ⚠ 아이콘은 여기 넣으면 안 된다 — 판(version)을 고정한 라이브러리와 달리 우리가 고쳐 그리는
  //   그림이라, immutable 로 묶으면 새로 만들어도 1년 동안 옛 아이콘이 나온다.
  res.setHeader(
    'Cache-Control',
    /^\/(vendor|fonts)\//.test(pathname) ? 'public, max-age=31536000, immutable' : 'no-cache',
  );
  // pdf.js 워커·WASM 이 쓰는 SharedArrayBuffer 대비 (없어도 동작하지만 있으면 더 빠르다)
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Embedder-Policy', 'credentialless');

  // 공개 서버용 최소 방어.
  // 남의 사이트에 이 화면을 끼워 넣고 사용자가 연 PDF 를 가로채지 못하게 막고(frame-ancestors),
  // 다른 곳으로 이동할 때 무엇을 보고 있었는지 알리지 않는다.
  res.setHeader('Content-Security-Policy', "frame-ancestors 'none'");
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  // 이 앱은 위치·카메라·마이크를 쓰지 않는다
  res.setHeader('Permissions-Policy', 'geolocation=(), camera=(), microphone=(), interest-cohort=()');

  createReadStream(target)
    .on('error', () => res.writeHead(500).end('Read error'))
    .pipe(res);
});

server.listen(PORT, HOST, () => {
  console.log(`\n  iPDF — PDF 뷰어·편집기\n`);
  console.log(`  → http://localhost:${PORT}\n`);
  console.log(`  PDF 파일은 서버로 전송되지 않습니다. 모든 작업은 브라우저 안에서 이뤄집니다.\n`);
});
