import path from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

// Node 22 내장 .env 로더 — dotenv 의존성 불필요.
// 실제 환경변수가 .env 파일보다 우선해야 한다(테스트에서 DB_PATH를 갈아끼울 수 있어야 하므로).
const envFile = path.join(ROOT, '.env');
if (existsSync(envFile)) {
  const preset = { ...process.env };
  process.loadEnvFile(envFile);
  Object.assign(process.env, preset);
}

const resolve = (p, fallback) => path.resolve(ROOT, p || fallback);

export const config = {
  port: Number(process.env.PORT) || 3009,
  dbPath: resolve(process.env.DB_PATH, './data/dhpdf.db'),
  fileDir: resolve(process.env.FILE_DIR, './data/files'),
  fontPath: path.join(ROOT, 'assets', 'fonts', 'NotoSansKR-VF.ttf'),
  maxUploadBytes: Number(process.env.MAX_UPLOAD_BYTES) || 50 * 1024 * 1024,
  publicBaseUrl: (process.env.PUBLIC_BASE_URL || '').replace(/\/+$/, ''),
  sessionSecret: process.env.SESSION_SECRET || '',
  sessionDays: 7,
  isProd: process.env.NODE_ENV === 'production',
  admin: {
    empNo: process.env.ADMIN_EMP_NO || 'admin',
    password: process.env.ADMIN_PASSWORD || 'admin1234',
  },
};

if (!config.sessionSecret) {
  if (config.isProd) {
    console.error('[치명] SESSION_SECRET이 없습니다. .env에 설정하세요.');
    process.exit(1);
  }
  // 개발 편의: 임시 키. 서버를 재시작하면 로그인 세션이 풀린다.
  config.sessionSecret = 'dev-only-insecure-secret';
  console.warn('[경고] SESSION_SECRET 미설정 → 개발용 임시 키 사용 중');
}
