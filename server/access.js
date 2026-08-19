import { db } from './db.js';
import { HttpError } from './storage.js';
import { DOC_STATUS, USER_ROLE } from '../shared/constants.mjs';

export const getDoc = (id) => db.prepare(`SELECT * FROM documents WHERE id = ?`).get(Number(id));

/** 문서를 읽을 수 있는가 — 기안자 ∨ 결재선 포함(모든 회차) ∨ 참조자 ∨ 관리자 */
export function canRead(doc, user) {
  if (!doc || !user) return false;
  if (user.role === USER_ROLE.ADMIN) return true;
  if (doc.drafter_id === user.id) return true;
  return !!db
    .prepare(`SELECT 1 FROM approval_steps WHERE doc_id = ? AND approver_id = ? LIMIT 1`)
    .get(doc.id, user.id);
}

/** 기안 내용을 고칠 수 있는가 — 기안자 본인이고 아직 진행 전(임시저장/반려)일 때만 */
export function canEditDraft(doc, user) {
  if (!doc || !user) return false;
  return (
    doc.drafter_id === user.id &&
    (doc.status === DOC_STATUS.DRAFT || doc.status === DOC_STATUS.REJECTED)
  );
}

/**
 * 주석을 달 수 있는가.
 * 기안자는 진행 전에, 결재자는 자기 차례일 때 각각 표시를 남길 수 있다.
 * 결재가 끝난 문서는 아무도 손대지 못한다.
 */
export function canAnnotate(doc, user) {
  if (!doc || !user) return false;
  if (doc.status === DOC_STATUS.APPROVED || doc.status === DOC_STATUS.CANCELED) return false;
  if (canEditDraft(doc, user)) return true;
  return doc.status === DOC_STATUS.PENDING && !!currentStepFor(doc, user);
}

/**
 * 지금 이 사용자가 처리해야 할 결재선 항목을 돌려준다 (없으면 null).
 * 본인이 결재자이거나, 유효기간 내 대결(위임)을 받은 경우 모두 인정한다.
 */
export function currentStepFor(doc, user) {
  if (!doc || !user || doc.status !== DOC_STATUS.PENDING) return null;
  return (
    db
      .prepare(
        `SELECT s.*
           FROM approval_steps s
          WHERE s.doc_id = ? AND s.round = ? AND s.step_no = ? AND s.status = 'current'
            AND s.kind IN ('approve','agree')
            AND ( s.approver_id = ?
                  OR EXISTS (SELECT 1 FROM delegations g
                              WHERE g.user_id = s.approver_id AND g.delegate_id = ?
                                AND date('now','localtime') BETWEEN g.start_date AND g.end_date) )
          ORDER BY s.seq LIMIT 1`,
      )
      .get(doc.id, doc.round, doc.current_step, user.id, user.id) ?? null
  );
}

export function requireRead(doc, user) {
  if (!doc) throw new HttpError(404, '문서를 찾을 수 없습니다.');
  if (!canRead(doc, user)) throw new HttpError(403, '이 문서를 볼 권한이 없습니다.');
  return doc;
}

export function requireDraftEdit(doc, user) {
  requireRead(doc, user);
  if (!canEditDraft(doc, user)) {
    throw new HttpError(403, '임시저장 또는 반려 상태에서 기안자만 수정할 수 있습니다.');
  }
  return doc;
}

/** 결재선 전체 (현재 회차). 참조 포함, 표시 순서대로 */
export function lineOf(docId, round) {
  return db
    .prepare(
      `SELECT s.id, s.step_no, s.seq, s.kind, s.can_arbitrate, s.status, s.comment,
              s.acted_at, s.acted_by, s.round, s.approver_id,
              u.name AS approver_name, u.rank_title AS approver_rank, u.emp_no AS approver_emp_no,
              d.name AS approver_dept,
              a.name AS acted_by_name, a.rank_title AS acted_by_rank,
              (s.sign_snapshot IS NOT NULL) AS has_snapshot
         FROM approval_steps s
         JOIN users u ON u.id = s.approver_id
         LEFT JOIN departments d ON d.id = u.dept_id
         LEFT JOIN users a ON a.id = s.acted_by
        WHERE s.doc_id = ? AND s.round = ?
        ORDER BY s.kind = 'refer', s.step_no, s.seq`,
    )
    .all(docId, round);
}
