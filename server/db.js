import Database from 'better-sqlite3';
import { readFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { ROOT, config } from './config.js';

mkdirSync(path.dirname(config.dbPath), { recursive: true });
mkdirSync(config.fileDir, { recursive: true });

export const db = new Database(config.dbPath);

// schema.sql은 전부 IF NOT EXISTS라 매 기동마다 안전하게 재실행된다.
db.exec(readFileSync(path.join(ROOT, 'server', 'schema.sql'), 'utf8'));
db.pragma('foreign_keys = ON');

/** 여러 쿼리를 한 트랜잭션으로 묶는다. 결재 상태 전이는 반드시 이걸 통해야 한다. */
export const tx = (fn) => db.transaction(fn);

/** 새 문서번호를 발급한다. 형식: YYYY-NNNN (연도별 일련번호) */
export function nextDocNo() {
  const year = new Date().getFullYear();
  const row = db
    .prepare(`SELECT doc_no FROM documents WHERE doc_no LIKE ? ORDER BY doc_no DESC LIMIT 1`)
    .get(`${year}-%`);
  const seq = row ? Number(row.doc_no.split('-')[1]) + 1 : 1;
  return `${year}-${String(seq).padStart(4, '0')}`;
}
