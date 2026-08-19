import { Router } from 'express';
import { db, nextDocNo } from '../db.js';
import { AUDIT, logAudit, requireLogin } from '../auth.js';
import { historyOf } from '../audit.js';
import { canAnnotate, canEditDraft, currentStepFor, getDoc, lineOf, requireDraftEdit, requireRead } from '../access.js';
import {
  HttpError,
  currentFileOf,
  getFile,
  originalFileOf,
  readFileBytes,
  savePdf,
  sendPdf,
} from '../storage.js';
import { buildFlattenedPdf } from '../finalize.js';
import { DOC_STATUS, FILE_KIND, USER_ROLE } from '../../shared/constants.mjs';

const router = Router();
router.use(requireLogin);

/** 내가 지금 결재해야 하는 문서인가 (대결 포함) — 목록 필터와 뱃지에서 함께 쓴다 */
const ACTIONABLE = `EXISTS (
  SELECT 1 FROM approval_steps s
   WHERE s.doc_id = doc.id AND s.round = doc.round AND s.step_no = doc.current_step
     AND s.status = 'current' AND s.kind IN ('approve','agree')
     AND ( s.approver_id = @me
           OR EXISTS (SELECT 1 FROM delegations g
                       WHERE g.user_id = s.approver_id AND g.delegate_id = @me
                         AND date('now','localtime') BETWEEN g.start_date AND g.end_date) ))`;

const INVOLVED = `( doc.drafter_id = @me
   OR EXISTS (SELECT 1 FROM approval_steps s WHERE s.doc_id = doc.id AND s.approver_id = @me) )`;

// ─────────────────────────────  뱃지 / 통계  ─────────────────────────────

router.get('/stats', (req, res) => {
  const me = req.user.id;
  const count = (where) =>
    db.prepare(`SELECT COUNT(*) AS n FROM documents doc WHERE ${where}`).get({ me }).n;

  res.json({
    inbox: count(`doc.status = 'pending' AND ${ACTIONABLE}`),
    drafted: count(`doc.drafter_id = @me AND doc.status IN ('draft','rejected')`),
    pending: count(`doc.drafter_id = @me AND doc.status = 'pending'`),
    referred: count(
      `doc.status IN ('pending','approved')
       AND EXISTS (SELECT 1 FROM approval_steps s
                    WHERE s.doc_id = doc.id AND s.approver_id = @me
                      AND s.kind = 'refer' AND s.status = 'waiting')`,
    ),
  });
});

// ─────────────────────────────  목록  ─────────────────────────────

router.get('/', (req, res) => {
  const me = req.user.id;
  const box = String(req.query.box || 'inbox');
  const params = { me };

  const boxes = {
    inbox: `doc.status = 'pending' AND ${ACTIONABLE}`,
    upcoming: `doc.status = 'pending' AND NOT (${ACTIONABLE})
               AND EXISTS (SELECT 1 FROM approval_steps s
                            WHERE s.doc_id = doc.id AND s.round = doc.round
                              AND s.approver_id = @me AND s.status = 'waiting'
                              AND s.kind IN ('approve','agree'))`,
    drafted: `doc.drafter_id = @me`,
    referred: `EXISTS (SELECT 1 FROM approval_steps s
                        WHERE s.doc_id = doc.id AND s.approver_id = @me AND s.kind = 'refer')`,
    done: `doc.status IN ('approved','rejected') AND ${INVOLVED}`,
    all: req.user.role === USER_ROLE.ADMIN ? '1=1' : INVOLVED,
  };

  const where = [boxes[box] ?? boxes.inbox];

  if (req.query.status) {
    where.push(`doc.status = @status`);
    params.status = String(req.query.status);
  }
  if (req.query.q) {
    where.push(`(doc.title LIKE @q OR doc.doc_no LIKE @q OR doc.body LIKE @q)`);
    params.q = `%${String(req.query.q).replace(/[%_]/g, (c) => `\\${c}`)}%`;
  }

  const limit = Math.min(Number(req.query.limit) || 50, 200);
  const offset = Math.max(Number(req.query.offset) || 0, 0);

  const rows = db
    .prepare(
      `SELECT doc.id, doc.doc_no, doc.title, doc.status, doc.urgency, doc.round,
              doc.created_at, doc.submitted_at, doc.closed_at, doc.current_step,
              u.name AS drafter_name, u.rank_title AS drafter_rank,
              dp.name AS dept_name,
              ${ACTIONABLE} AS actionable,
              (SELECT COUNT(*) FROM doc_files f WHERE f.doc_id = doc.id AND f.kind = 'original') AS file_count
         FROM documents doc
         JOIN users u ON u.id = doc.drafter_id
         LEFT JOIN departments dp ON dp.id = doc.dept_id
        WHERE ${where.join(' AND ')}
        ORDER BY doc.urgency = 'urgent' DESC, COALESCE(doc.submitted_at, doc.created_at) DESC
        LIMIT ${limit} OFFSET ${offset}`,
    )
    .all(params);

  const total = db
    .prepare(`SELECT COUNT(*) AS n FROM documents doc WHERE ${where.join(' AND ')}`)
    .get(params).n;

  res.json({ documents: rows, total, limit, offset });
});

// ─────────────────────────────  생성 / 상세 / 수정  ─────────────────────────────

router.post('/', (req, res) => {
  const title = String(req.body?.title || '').trim();
  if (!title) throw new HttpError(400, '제목을 입력하세요.');

  const templateId = req.body?.templateId ? Number(req.body.templateId) : null;
  const info = db
    .prepare(
      `INSERT INTO documents (doc_no, title, body, template_id, drafter_id, dept_id, urgency, status)
       VALUES (?,?,?,?,?,?,?,'draft')`,
    )
    .run(
      nextDocNo(),
      title,
      String(req.body?.body || ''),
      templateId,
      req.user.id,
      req.user.dept_id,
      req.body?.urgency === 'urgent' ? 'urgent' : 'normal',
    );

  const id = Number(info.lastInsertRowid);
  logAudit(req, AUDIT.DOC_CREATE, { title }, id);

  // 템플릿을 골랐으면 템플릿 PDF와 기본 결재선을 그대로 복사해 시작한다
  if (templateId) applyTemplate(req, id, templateId);

  res.json({ id, doc_no: db.prepare(`SELECT doc_no FROM documents WHERE id = ?`).get(id).doc_no });
});

router.get('/:id', (req, res) => {
  const doc = requireRead(getDoc(req.params.id), req.user);

  const files = db
    .prepare(
      `SELECT id, kind, version, orig_name, size, sha256, page_count, created_at
         FROM doc_files WHERE doc_id = ? ORDER BY kind, version DESC`,
    )
    .all(doc.id);

  const drafter = db
    .prepare(
      `SELECT u.id, u.name, u.rank_title, u.emp_no, d.name AS dept_name
         FROM users u LEFT JOIN departments d ON d.id = u.dept_id WHERE u.id = ?`,
    )
    .get(doc.drafter_id);

  // 반려 상태에서는 다음 회차 결재선을 편집 중일 수 있다
  const editRound = doc.status === DOC_STATUS.REJECTED ? doc.round + 1 : doc.round;
  const pendingLine = editRound !== doc.round ? lineOf(doc.id, editRound) : null;

  const myStep = currentStepFor(doc, req.user);
  logAudit(req, AUDIT.DOC_VIEW, {}, doc.id);
  markReferViewed(doc, req.user);

  res.json({
    document: doc,
    drafter,
    files,
    line: lineOf(doc.id, doc.round),
    pendingLine,
    rounds: db
      .prepare(`SELECT DISTINCT round FROM approval_steps WHERE doc_id = ? ORDER BY round`)
      .all(doc.id)
      .map((r) => r.round),
    permissions: {
      editDraft: canEditDraft(doc, req.user),
      annotate: canAnnotate(doc, req.user),
      act: !!myStep,
      canArbitrate: !!myStep?.can_arbitrate,
      isDrafter: doc.drafter_id === req.user.id,
    },
    myStep,
  });
});

router.patch('/:id', (req, res) => {
  const doc = requireDraftEdit(getDoc(req.params.id), req.user);
  const b = req.body ?? {};
  db.prepare(`UPDATE documents SET title = ?, body = ?, urgency = ? WHERE id = ?`).run(
    b.title != null ? String(b.title).trim() || doc.title : doc.title,
    b.body != null ? String(b.body) : doc.body,
    b.urgency === 'urgent' ? 'urgent' : b.urgency === 'normal' ? 'normal' : doc.urgency,
    doc.id,
  );
  logAudit(req, AUDIT.DOC_UPDATE, { fields: Object.keys(b) }, doc.id);
  res.json({ ok: true });
});

router.delete('/:id', (req, res) => {
  const doc = getDoc(req.params.id);
  requireRead(doc, req.user);
  const isAdmin = req.user.role === USER_ROLE.ADMIN;
  if (doc.drafter_id !== req.user.id && !isAdmin) throw new HttpError(403, '기안자만 폐기할 수 있습니다.');
  if (doc.status === DOC_STATUS.APPROVED && !isAdmin) {
    throw new HttpError(400, '결재가 완료된 문서는 폐기할 수 없습니다.');
  }
  if (doc.status === DOC_STATUS.PENDING) throw new HttpError(400, '진행 중인 문서는 먼저 회수하세요.');

  db.prepare(`UPDATE documents SET status = 'canceled', closed_at = datetime('now','localtime') WHERE id = ?`).run(doc.id);
  logAudit(req, AUDIT.DOC_DELETE, {}, doc.id);
  res.json({ ok: true });
});

router.get('/:id/history', (req, res) => {
  const doc = requireRead(getDoc(req.params.id), req.user);
  res.json({ history: historyOf(doc.id) });
});

// ─────────────────────────────  파일  ─────────────────────────────

/** PDF 업로드 — Content-Type: application/pdf 로 raw 바디, 파일명은 ?name= */
router.post('/:id/file', async (req, res) => {
  const doc = requireDraftEdit(getDoc(req.params.id), req.user);
  if (!Buffer.isBuffer(req.body) || !req.body.length) {
    throw new HttpError(400, 'PDF 본문이 비어 있습니다. Content-Type을 application/pdf로 보내세요.');
  }

  const previous = originalFileOf(doc.id);
  const file = await savePdf({
    docId: doc.id,
    kind: FILE_KIND.ORIGINAL,
    buf: req.body,
    origName: decodeURIComponent(String(req.query.name || 'document.pdf')),
    userId: req.user.id,
  });

  // 파일이 바뀌면 이전 파일에 달린 주석은 좌표가 맞지 않으므로 함께 정리한다
  if (previous) {
    const n = db.prepare(`DELETE FROM annotations WHERE file_id = ?`).run(previous.id).changes;
    logAudit(req, AUDIT.FILE_REPLACE, { from: previous.orig_name, to: file.orig_name, droppedAnnotations: n }, doc.id);
  } else {
    logAudit(req, AUDIT.FILE_UPLOAD, { name: file.orig_name, pages: file.page_count }, doc.id);
  }

  res.json({ file: { ...file, stored_name: undefined } });
});

/** 뷰어가 읽는 PDF 바이트 */
router.get('/:id/file/:fileId/content', (req, res) => {
  const doc = requireRead(getDoc(req.params.id), req.user);
  const file = getFile(Number(req.params.fileId));
  if (!file || file.doc_id !== doc.id) throw new HttpError(404, '파일을 찾을 수 없습니다.');
  sendPdf(res, file, { inline: true });
});

/**
 * 다운로드.
 *   kind=final    결재 완료본 (있을 때)
 *   kind=original 업로드 원본 그대로
 *   kind=preview  현재 주석까지 반영한 미리보기 — 서버가 즉석에서 합성한다
 */
router.get('/:id/download', async (req, res) => {
  const doc = requireRead(getDoc(req.params.id), req.user);
  const kind = String(req.query.kind || 'auto');
  const safeTitle = doc.title.replace(/[\\/:*?"<>|]/g, '_').slice(0, 80);

  if (kind === 'preview') {
    const bytes = await buildFlattenedPdf(doc.id, { includeApprovalBox: true, draft: doc.status !== DOC_STATUS.APPROVED });
    logAudit(req, AUDIT.DOC_DOWNLOAD, { kind }, doc.id);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${doc.doc_no}.pdf"; filename*=UTF-8''${encodeURIComponent(`${doc.doc_no}_${safeTitle}_미리보기.pdf`)}`,
    );
    return res.end(Buffer.from(bytes));
  }

  const file =
    kind === 'original'
      ? originalFileOf(doc.id)
      : kind === 'final'
        ? db.prepare(`SELECT * FROM doc_files WHERE doc_id = ? AND kind = 'final' ORDER BY version DESC LIMIT 1`).get(doc.id)
        : currentFileOf(doc.id);

  if (!file) throw new HttpError(404, '내려받을 파일이 없습니다.');
  logAudit(req, AUDIT.DOC_DOWNLOAD, { kind, fileId: file.id }, doc.id);
  sendPdf(res, file, { downloadName: `${doc.doc_no}_${safeTitle}.pdf` });
});

// ─────────────────────────────  내부  ─────────────────────────────

/** 참조자가 문서를 열면 '열람'으로 표시 (진행에는 영향 없음) */
function markReferViewed(doc, user) {
  db.prepare(
    `UPDATE approval_steps SET status = 'viewed', acted_at = datetime('now','localtime'), acted_by = ?
      WHERE doc_id = ? AND approver_id = ? AND kind = 'refer' AND status = 'waiting'`,
  ).run(user.id, doc.id, user.id);
}

/** 템플릿의 PDF와 기본 결재선을 새 문서에 복사한다 */
function applyTemplate(req, docId, templateId) {
  const tpl = db.prepare(`SELECT * FROM templates WHERE id = ? AND active = 1`).get(templateId);
  if (!tpl) return;

  if (tpl.file_id) {
    const src = getFile(tpl.file_id);
    if (src) {
      // 템플릿 PDF는 여러 문서가 공유하므로 같은 실제 파일을 가리키게 한다(복사 없음)
      db.prepare(
        `INSERT INTO doc_files (doc_id, kind, version, orig_name, stored_name, size, sha256, page_count, uploaded_by)
         VALUES (?, 'original', 1, ?, ?, ?, ?, ?, ?)`,
      ).run(docId, src.orig_name, src.stored_name, src.size, src.sha256, src.page_count, req.user.id);
    }
  }

  let line = [];
  try {
    line = JSON.parse(tpl.default_line_json || '[]');
  } catch {
    line = [];
  }
  const insert = db.prepare(
    `INSERT INTO approval_steps (doc_id, step_no, seq, approver_id, kind, can_arbitrate, round)
     VALUES (?,?,?,?,?,?,1)`,
  );
  line.forEach((item, i) => {
    if (!db.prepare(`SELECT 1 FROM users WHERE id = ? AND active = 1`).get(item.approverId)) return;
    insert.run(docId, Number(item.stepNo) || i + 1, Number(item.seq) || 0, Number(item.approverId), item.kind || 'approve', item.canArbitrate ? 1 : 0);
  });
}

export { readFileBytes };
export default router;
