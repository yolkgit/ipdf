/**
 * 결재 상태머신.
 *
 * 결재선 진행은 이 파일 안에서만 바뀐다. 라우터는 여기 함수를 부르기만 한다.
 * 모든 전이는 트랜잭션 안에서 일어나며, 최종본 PDF 생성처럼 오래 걸리는 작업은
 * 트랜잭션 밖에서 하도록 { finalize: true } 신호만 돌려준다.
 *
 * 회차(round) 규칙:
 *   - documents.round 가 현재 진행 중인 회차.
 *   - 반려되면 그 회차의 기록은 그대로 두고, 재상신 시 round+1 에 새 결재선을 만든다.
 *   - 그래서 "지금 편집 가능한 결재선"은 반려 상태일 때만 round+1 이다.
 */
import { db, tx } from './db.js';
import { HttpError } from './storage.js';
import { canEditDraft, currentStepFor, lineOf } from './access.js';
import { log } from './audit.js';
import {
  APPROVAL_ACTION,
  AUDIT,
  DOC_STATUS,
  STEP_KIND,
  STEP_STATUS,
  isProgressKind,
} from '../shared/constants.mjs';

const PROGRESS_KINDS = `('approve','agree')`;
const RESOLVED = `('approved','rejected','arbitrated','skipped')`;

export const editableRound = (doc) =>
  doc.status === DOC_STATUS.REJECTED ? doc.round + 1 : doc.round;

const progressSteps = (docId, round) =>
  db
    .prepare(
      `SELECT * FROM approval_steps
        WHERE doc_id = ? AND round = ? AND kind IN ${PROGRESS_KINDS}
        ORDER BY step_no, seq`,
    )
    .all(docId, round);

// ─────────────────────────────  결재선 지정  ─────────────────────────────

/**
 * 결재선을 통째로 교체한다.
 * items: [{ approverId, stepNo, seq, kind, canArbitrate }]
 * 같은 stepNo 를 가진 항목은 병렬(합의)로 처리된다.
 */
export function setLine(doc, user, items, ctx = {}) {
  if (!canEditDraft(doc, user)) {
    throw new HttpError(403, '임시저장 또는 반려 상태에서 기안자만 결재선을 바꿀 수 있습니다.');
  }
  if (!Array.isArray(items)) throw new HttpError(400, '결재선 형식이 올바르지 않습니다.');

  const clean = [];
  const seenProgress = new Set();

  for (const raw of items) {
    const approverId = Number(raw?.approverId);
    const kind = [STEP_KIND.APPROVE, STEP_KIND.AGREE, STEP_KIND.REFER].includes(raw?.kind)
      ? raw.kind
      : STEP_KIND.APPROVE;

    const u = db.prepare(`SELECT id, name FROM users WHERE id = ? AND active = 1`).get(approverId);
    if (!u) throw new HttpError(400, `결재자(id=${raw?.approverId})를 찾을 수 없습니다.`);

    if (isProgressKind(kind)) {
      // 같은 사람이 한 결재선에 두 번 들어가면 진행이 꼬인다
      if (seenProgress.has(approverId)) {
        throw new HttpError(400, `${u.name} 님이 결재선에 두 번 있습니다.`);
      }
      seenProgress.add(approverId);
    }

    clean.push({
      approverId,
      kind,
      stepNo: Number(raw?.stepNo) || 0,
      seq: Number(raw?.seq) || 0,
      canArbitrate: raw?.canArbitrate ? 1 : 0,
    });
  }

  if (!clean.some((i) => isProgressKind(i.kind))) {
    throw new HttpError(400, '결재자를 최소 한 명은 지정해야 합니다.');
  }

  // 사용자가 준 stepNo 를 1..N 으로 촘촘하게 다시 매긴다(중간이 비어도 동작하도록)
  const order = [...new Set(clean.filter((i) => isProgressKind(i.kind)).map((i) => i.stepNo))].sort(
    (a, b) => a - b,
  );
  const remap = new Map(order.map((s, i) => [s, i + 1]));

  const round = editableRound(doc);

  tx(() => {
    db.prepare(`DELETE FROM approval_steps WHERE doc_id = ? AND round = ?`).run(doc.id, round);
    const insert = db.prepare(
      `INSERT INTO approval_steps (doc_id, step_no, seq, approver_id, kind, can_arbitrate, round, status)
       VALUES (?,?,?,?,?,?,?,'waiting')`,
    );
    clean.forEach((item, idx) => {
      insert.run(
        doc.id,
        isProgressKind(item.kind) ? remap.get(item.stepNo) : 0,
        item.seq || idx,
        item.approverId,
        item.kind,
        item.canArbitrate,
        round,
      );
    });
  })();

  log({ docId: doc.id, userId: user.id, action: AUDIT.DOC_UPDATE, detail: { line: clean.length, round }, ...ctx });
  return lineOf(doc.id, round);
}

// ─────────────────────────────  상신 / 회수  ─────────────────────────────

export function submit(doc, user, ctx = {}) {
  if (doc.drafter_id !== user.id) throw new HttpError(403, '기안자만 상신할 수 있습니다.');
  if (doc.status !== DOC_STATUS.DRAFT && doc.status !== DOC_STATUS.REJECTED) {
    throw new HttpError(400, '임시저장 또는 반려 상태에서만 상신할 수 있습니다.');
  }
  if (!db.prepare(`SELECT 1 FROM doc_files WHERE doc_id = ? LIMIT 1`).get(doc.id)) {
    throw new HttpError(400, '결재할 PDF 문서를 먼저 첨부하세요.');
  }

  const target = editableRound(doc);

  tx(() => {
    // 반려 후 결재선을 따로 손대지 않았다면 직전 회차의 결재선을 그대로 다시 태운다
    if (target !== doc.round && progressSteps(doc.id, target).length === 0) {
      db.prepare(
        `INSERT INTO approval_steps (doc_id, step_no, seq, approver_id, kind, can_arbitrate, round, status)
         SELECT doc_id, step_no, seq, approver_id, kind, can_arbitrate, ?, 'waiting'
           FROM approval_steps WHERE doc_id = ? AND round = ?`,
      ).run(target, doc.id, doc.round);
    }

    const steps = progressSteps(doc.id, target);
    if (steps.length === 0) throw new HttpError(400, '결재선을 먼저 지정하세요.');

    const first = Math.min(...steps.map((s) => s.step_no));

    db.prepare(
      `UPDATE approval_steps SET status = 'waiting', comment = '', acted_at = NULL, acted_by = NULL,
                                 sign_snapshot = NULL
        WHERE doc_id = ? AND round = ?`,
    ).run(doc.id, target);

    db.prepare(
      `UPDATE approval_steps SET status = 'current'
        WHERE doc_id = ? AND round = ? AND step_no = ? AND kind IN ${PROGRESS_KINDS}`,
    ).run(doc.id, target, first);

    db.prepare(
      `UPDATE documents SET status = 'pending', round = ?, current_step = ?,
                            submitted_at = datetime('now','localtime'), closed_at = NULL
        WHERE id = ?`,
    ).run(target, first, doc.id);
  })();

  log({ docId: doc.id, userId: user.id, action: AUDIT.SUBMIT, detail: { round: target }, ...ctx });
  return { round: target };
}

export function withdraw(doc, user, ctx = {}) {
  if (doc.drafter_id !== user.id) throw new HttpError(403, '기안자만 회수할 수 있습니다.');
  if (doc.status !== DOC_STATUS.PENDING) throw new HttpError(400, '진행 중인 문서만 회수할 수 있습니다.');

  const acted = db
    .prepare(
      `SELECT COUNT(*) AS n FROM approval_steps
        WHERE doc_id = ? AND round = ? AND status IN ('approved','rejected','arbitrated')`,
    )
    .get(doc.id, doc.round).n;
  if (acted > 0) throw new HttpError(400, '이미 결재가 진행되어 회수할 수 없습니다.');

  tx(() => {
    db.prepare(
      `UPDATE approval_steps SET status = 'waiting', acted_at = NULL, acted_by = NULL
        WHERE doc_id = ? AND round = ?`,
    ).run(doc.id, doc.round);
    db.prepare(
      `UPDATE documents SET status = 'draft', current_step = NULL, submitted_at = NULL WHERE id = ?`,
    ).run(doc.id);
  })();

  log({ docId: doc.id, userId: user.id, action: AUDIT.WITHDRAW, detail: {}, ...ctx });
}

// ─────────────────────────────  승인 / 반려 / 전결  ─────────────────────────────

/**
 * 결재 처리. 반환값의 finalize 가 true 면 호출자가 최종본 PDF를 만들어야 한다.
 * (파일 I/O는 동기 트랜잭션 안에서 할 수 없으므로 밖으로 뺀다)
 */
export function act(doc, user, action, comment = '', ctx = {}) {
  const step = currentStepFor(doc, user);
  if (!step) throw new HttpError(403, '지금 이 문서를 결재할 차례가 아닙니다.');

  if (action === APPROVAL_ACTION.REJECT && !String(comment).trim()) {
    throw new HttpError(400, '반려 사유를 입력하세요.');
  }
  if (action === APPROVAL_ACTION.ARBITRATE && !step.can_arbitrate) {
    throw new HttpError(403, '전결 권한이 없습니다.');
  }
  if (!Object.values(APPROVAL_ACTION).includes(action)) {
    throw new HttpError(400, '알 수 없는 결재 행위입니다.');
  }

  // 결재 시점의 도장(없으면 서명)을 복사해 둔다 — 나중에 본인이 도장을 바꿔도 과거 결재본은 불변
  const snapshot =
    db.prepare(`SELECT COALESCE(stamp_image, sign_image) AS img FROM users WHERE id = ?`).get(user.id)
      ?.img ?? null;

  let outcome = { finalize: false, docStatus: DOC_STATUS.PENDING, nextStep: null };

  tx(() => {
    const now = `datetime('now','localtime')`;
    const finishStep = (status) =>
      db
        .prepare(
          `UPDATE approval_steps
              SET status = ?, comment = ?, acted_at = ${now}, acted_by = ?, sign_snapshot = ?
            WHERE id = ?`,
        )
        .run(status, String(comment || ''), user.id, snapshot, step.id);

    const skipRest = () =>
      db
        .prepare(
          `UPDATE approval_steps SET status = 'skipped'
            WHERE doc_id = ? AND round = ? AND kind IN ${PROGRESS_KINDS}
              AND status NOT IN ${RESOLVED}`,
        )
        .run(doc.id, doc.round);

    if (action === APPROVAL_ACTION.REJECT) {
      finishStep(STEP_STATUS.REJECTED);
      skipRest();
      db.prepare(
        `UPDATE documents SET status = 'rejected', current_step = NULL, closed_at = ${now} WHERE id = ?`,
      ).run(doc.id);
      outcome.docStatus = DOC_STATUS.REJECTED;
      return;
    }

    if (action === APPROVAL_ACTION.ARBITRATE) {
      finishStep(STEP_STATUS.ARBITRATED);
      skipRest();
      db.prepare(
        `UPDATE documents SET status = 'approved', current_step = NULL, closed_at = ${now} WHERE id = ?`,
      ).run(doc.id);
      outcome = { finalize: true, docStatus: DOC_STATUS.APPROVED, nextStep: null };
      return;
    }

    // ── 승인 ──
    finishStep(STEP_STATUS.APPROVED);

    // 같은 단계에 병렬 결재자가 남아 있으면 전원이 끝날 때까지 기다린다
    const remaining = db
      .prepare(
        `SELECT COUNT(*) AS n FROM approval_steps
          WHERE doc_id = ? AND round = ? AND step_no = ? AND kind IN ${PROGRESS_KINDS}
            AND status NOT IN ${RESOLVED}`,
      )
      .get(doc.id, doc.round, step.step_no).n;
    if (remaining > 0) return;

    const next = db
      .prepare(
        `SELECT MIN(step_no) AS s FROM approval_steps
          WHERE doc_id = ? AND round = ? AND step_no > ? AND kind IN ${PROGRESS_KINDS}
            AND status NOT IN ${RESOLVED}`,
      )
      .get(doc.id, doc.round, step.step_no).s;

    if (next == null) {
      db.prepare(
        `UPDATE documents SET status = 'approved', current_step = NULL, closed_at = ${now} WHERE id = ?`,
      ).run(doc.id);
      outcome = { finalize: true, docStatus: DOC_STATUS.APPROVED, nextStep: null };
    } else {
      db.prepare(
        `UPDATE approval_steps SET status = 'current'
          WHERE doc_id = ? AND round = ? AND step_no = ? AND kind IN ${PROGRESS_KINDS} AND status = 'waiting'`,
      ).run(doc.id, doc.round, next);
      db.prepare(`UPDATE documents SET current_step = ? WHERE id = ?`).run(next, doc.id);
      outcome.nextStep = next;
    }
  })();

  const auditAction =
    action === APPROVAL_ACTION.REJECT
      ? AUDIT.REJECT
      : action === APPROVAL_ACTION.ARBITRATE
        ? AUDIT.ARBITRATE
        : AUDIT.APPROVE;

  log({
    docId: doc.id,
    userId: user.id,
    action: auditAction,
    detail: {
      stepNo: step.step_no,
      round: doc.round,
      onBehalfOf: step.approver_id !== user.id ? step.approver_id : undefined, // 대결
      comment: String(comment || '').slice(0, 500),
    },
    ...ctx,
  });

  return outcome;
}
