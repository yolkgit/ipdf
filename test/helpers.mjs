/**
 * 테스트용 격리 환경.
 * 반드시 서버 모듈을 import 하기 *전에* 이 파일을 먼저 import 해야 한다.
 * (config.js가 import 시점에 경로를 확정하기 때문)
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const dir = mkdtempSync(path.join(tmpdir(), 'dhpdf-test-'));
process.env.DB_PATH = path.join(dir, 'test.db');
process.env.FILE_DIR = path.join(dir, 'files');
process.env.SESSION_SECRET = 'test-secret';
process.env.NODE_ENV = 'test';

const { db } = await import('../server/db.js');
const { hashPassword } = await import('../server/auth.js');

process.on('exit', () => {
  // Windows는 열려 있는 파일을 지우지 못하므로 DB를 먼저 닫는다.
  // 임시 폴더 청소에 실패해도 테스트 결과를 뒤집지는 않는다.
  try {
    db.close();
  } catch { /* 이미 닫혔으면 무시 */ }
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  } catch { /* OS가 잡고 있으면 임시폴더에 남겨둔다 */ }
});

export { db };
export const TEST_DIR = dir;

let seq = 0;

/** 테스트용 사용자 생성. 도장 이미지도 함께 넣어 결재란 렌더까지 확인할 수 있게 한다. */
export function makeUser(name, rank = '사원', role = 'user', { withStamp = true } = {}) {
  const { hash, salt } = hashPassword('test1234');
  const info = db
    .prepare(
      `INSERT INTO users (emp_no, name, rank_title, role, password_hash, salt, stamp_image)
       VALUES (?,?,?,?,?,?,?)`,
    )
    .run(`u${++seq}`, name, rank, role, hash, salt, withStamp ? TINY_PNG : null);
  return db.prepare(`SELECT * FROM users WHERE id = ?`).get(info.lastInsertRowid);
}

/** 문서 + 첨부 PDF 한 건 */
export async function makeDoc(drafter, title = '테스트 문서') {
  const { nextDocNo } = await import('../server/db.js');
  const { savePdf } = await import('../server/storage.js');

  const info = db
    .prepare(`INSERT INTO documents (doc_no, title, drafter_id, status) VALUES (?,?,?,'draft')`)
    .run(nextDocNo(), title, drafter.id);
  const docId = Number(info.lastInsertRowid);

  await savePdf({
    docId,
    kind: 'original',
    buf: await makePdfBytes(title),
    origName: 'test.pdf',
    userId: drafter.id,
  });

  return db.prepare(`SELECT * FROM documents WHERE id = ?`).get(docId);
}

export const reload = (doc) => db.prepare(`SELECT * FROM documents WHERE id = ?`).get(doc.id);

export const stepsOf = (docId, round) =>
  db
    .prepare(`SELECT * FROM approval_steps WHERE doc_id = ? AND round = ? ORDER BY step_no, seq`)
    .all(docId, round);

/** 한글이 들어간 2페이지 PDF (최종본 합성 테스트에 쓴다) */
export async function makePdfBytes(title = '테스트') {
  const { PDFDocument, rgb } = await import('pdf-lib');
  const fontkit = (await import('@pdf-lib/fontkit')).default;
  const { readFile } = await import('node:fs/promises');
  const { config } = await import('../server/config.js');

  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const font = await doc.embedFont(await readFile(config.fontPath), { subset: true });

  for (const n of [1, 2]) {
    const page = doc.addPage([595.28, 841.89]);
    page.drawText(`${title} — ${n}쪽`, { x: 60, y: 760, size: 18, font, color: rgb(0, 0, 0) });
    page.drawText('아스팔트 콘크리트 생산 실적 보고 (㎡, ℃, 決裁)', {
      x: 60, y: 720, size: 11, font, color: rgb(0.2, 0.2, 0.2),
    });
  }
  return Buffer.from(await doc.save());
}

// 1x1 투명 PNG — 도장 자리 표시용
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);
export { TINY_PNG };
