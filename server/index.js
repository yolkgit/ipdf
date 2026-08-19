import express from 'express';
import crypto from 'node:crypto';
import path from 'node:path';
import { readFileSync, statSync } from 'node:fs';
import { ROOT, config } from './config.js';
import './db.js'; // 스키마 적용 (import 부작용)
import { attachUser, requireXhr } from './auth.js';
import { HttpError } from './storage.js';

import authRoutes from './routes/auth.js';
import deptRoutes from './routes/departments.js';
import userRoutes from './routes/users.js';
import docRoutes from './routes/documents.js';
import annotRoutes from './routes/annotations.js';
import approvalRoutes from './routes/approvals.js';
import templateRoutes from './routes/templates.js';
import verifyRoutes from './routes/verify.js';

const app = express();
app.set('trust proxy', 1); // 리버스 프록시 뒤에서 실제 IP를 얻기 위해
app.disable('x-powered-by');

// ─────────────────────────────  보안 헤더  ─────────────────────────────
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('X-Frame-Options', 'DENY');

  // index.html 의 인라인 스크립트(importmap, 폴리필)만 허용하는 1회용 nonce.
  // 이게 없으면 CSP가 importmap 을 막아 앱이 아예 뜨지 않는다.
  res.locals.nonce = crypto.randomBytes(16).toString('base64');

  // pdf.js 워커와 WASM 때문에 blob:/wasm-unsafe-eval 은 열어 둔다. 그 외 외부 리소스는 전부 차단.
  res.setHeader(
    'Content-Security-Policy',
    [
      "default-src 'self'",
      `script-src 'self' 'nonce-${res.locals.nonce}' 'wasm-unsafe-eval' blob:`,
      "worker-src 'self' blob:",
      "style-src 'self' 'unsafe-inline'", // 템플릿에서 style="" 을 쓰므로 필요
      "img-src 'self' data: blob:",
      "font-src 'self'",
      "connect-src 'self' blob:",
      "object-src 'none'",
      "base-uri 'none'",
      "form-action 'self'",
      "frame-ancestors 'none'",
    ].join('; '),
  );
  next();
});

// ─────────────────────────────  본문 파서  ─────────────────────────────
// PDF는 raw 바이너리로 받는다(멀티파트 의존성 제거). 파일명은 쿼리스트링으로 전달.
app.use('/api', express.raw({ type: 'application/pdf', limit: config.maxUploadBytes }));
app.use('/api', express.json({ limit: '12mb' })); // 서명/도장 data:URL 여유

app.use(attachUser);
app.use('/api', requireXhr);

// ─────────────────────────────  API  ─────────────────────────────
app.use('/api/auth', authRoutes);
app.use('/api/departments', deptRoutes);
app.use('/api', userRoutes); // /api/users, /api/me
app.use('/api/documents', docRoutes);
app.use('/api/documents', annotRoutes);
app.use('/api/documents', approvalRoutes);
app.use('/api/templates', templateRoutes);
app.use('/api/verify', verifyRoutes);

app.get('/api/health', (_req, res) => res.json({ ok: true }));

// ─────────────────────────────  앱 셸  ─────────────────────────────
// 요청마다 nonce 를 새로 심어야 하므로 sendFile 대신 직접 치환해서 보낸다.
const SHELL_PATH = path.join(ROOT, 'public', 'index.html');
let shellCache = { mtime: 0, html: '' };

function sendShell(_req, res, next) {
  try {
    const { mtimeMs } = statSync(SHELL_PATH);
    if (mtimeMs !== shellCache.mtime) {
      shellCache = { mtime: mtimeMs, html: readFileSync(SHELL_PATH, 'utf8') };
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store'); // nonce 가 매번 달라지므로 캐시하면 안 된다
    res.send(shellCache.html.replaceAll('__CSP_NONCE__', res.locals.nonce));
  } catch (e) {
    next(e);
  }
}

// index.html 을 정적 파일로 내보내면 nonce 가 치환되지 않은 채 나간다 — 먼저 가로챈다
app.get('/index.html', sendShell);

// ─────────────────────────────  정적 파일  ─────────────────────────────
// 개발 중에는 캐시를 끈다. 안 그러면 고친 JS가 반영되지 않아 엉뚱한 곳을 디버깅하게 된다.
const appAssets = config.isProd ? { maxAge: '1h' } : { maxAge: 0, etag: false, lastModified: false };

// vendor 는 버전이 고정된 라이브러리라 언제나 오래 캐시해도 안전하다
app.use('/vendor', express.static(path.join(ROOT, 'public', 'vendor'), { maxAge: '1y', immutable: true }));
app.use('/shared', express.static(path.join(ROOT, 'shared'), appAssets));
app.use(express.static(path.join(ROOT, 'public'), { ...appAssets, index: false }));

// SPA 폴백 — /api 가 아닌 GET은 전부 앱 셸로
app.get(/^(?!\/api\/).*/, sendShell);

// ─────────────────────────────  에러 처리  ─────────────────────────────
app.use((err, req, res, _next) => {
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
  if (err?.type === 'entity.too.large') {
    return res.status(413).json({ error: '파일이 너무 큽니다.' });
  }
  if (err?.type === 'entity.parse.failed') {
    return res.status(400).json({ error: '요청 형식이 올바르지 않습니다.' });
  }
  console.error(`[500] ${req.method} ${req.originalUrl}`, err);
  res.status(500).json({ error: '서버 오류가 발생했습니다.' });
});

app.listen(config.port, () => {
  console.log(`dhpdf → http://localhost:${config.port}`);
  console.log(`  DB   : ${config.dbPath}`);
  console.log(`  파일 : ${config.fileDir}`);
});
