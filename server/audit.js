import { db } from './db.js';

const stmt = db.prepare(
  `INSERT INTO audit_log (doc_id, user_id, action, detail_json, ip, ua) VALUES (?,?,?,?,?,?)`,
);

/**
 * 감사로그 기록. 로그 실패가 본 기능을 막아서는 안 되므로 삼켜서 처리한다.
 * (결재 트랜잭션 안에서 호출될 수 있으므로 예외가 새어나가면 롤백을 유발한다)
 */
export function log({ docId = null, userId = null, action, detail = {}, ip = '', ua = '' }) {
  try {
    stmt.run(docId, userId, action, JSON.stringify(detail), ip, ua);
  } catch (e) {
    console.error('[audit] 기록 실패:', action, e.message);
  }
}

/** 문서 하나의 이력 (오래된 순 — 타임라인 표시용) */
export function historyOf(docId) {
  return db
    .prepare(
      `SELECT a.id, a.action, a.detail_json, a.ip, a.created_at,
              u.name AS user_name, u.rank_title
         FROM audit_log a LEFT JOIN users u ON u.id = a.user_id
        WHERE a.doc_id = ?
        ORDER BY a.id ASC`,
    )
    .all(docId)
    .map((r) => ({ ...r, detail: JSON.parse(r.detail_json), detail_json: undefined }));
}
