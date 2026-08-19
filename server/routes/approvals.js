import { Router } from 'express';
import { db } from '../db.js';
import { AUDIT, clientIp, logAudit, requireLogin } from '../auth.js';
import { getDoc, lineOf, requireRead } from '../access.js';
import { act, editableRound, setLine, submit, withdraw } from '../workflow.js';
import { finalizeDocument } from '../finalize.js';
import { HttpError } from '../storage.js';

const router = Router();
router.use(requireLogin);

const ctxOf = (req) => ({ ip: clientIp(req), ua: (req.get('user-agent') || '').slice(0, 300) });

/** 결재선 조회 (회차 지정 가능 — 반려 이력을 되짚어 볼 때 쓴다) */
router.get('/:id/line', (req, res) => {
  const doc = requireRead(getDoc(req.params.id), req.user);
  const round = req.query.round ? Number(req.query.round) : doc.round;
  res.json({ line: lineOf(doc.id, round), round, editableRound: editableRound(doc) });
});

/** 결재선 지정/교체 */
router.post('/:id/line', (req, res) => {
  const doc = requireRead(getDoc(req.params.id), req.user);
  const line = setLine(doc, req.user, req.body?.line, ctxOf(req));
  res.json({ line, round: editableRound(doc) });
});

router.post('/:id/submit', (req, res) => {
  const doc = requireRead(getDoc(req.params.id), req.user);
  const out = submit(doc, req.user, ctxOf(req));
  res.json({ ok: true, ...out, document: getDoc(doc.id) });
});

router.post('/:id/withdraw', (req, res) => {
  const doc = requireRead(getDoc(req.params.id), req.user);
  withdraw(doc, req.user, ctxOf(req));
  res.json({ ok: true, document: getDoc(doc.id) });
});

/** 승인 / 반려 / 전결 */
router.post('/:id/action', async (req, res) => {
  const doc = requireRead(getDoc(req.params.id), req.user);
  const action = String(req.body?.action || '');
  const comment = String(req.body?.comment || '');

  const outcome = act(doc, req.user, action, comment, ctxOf(req));

  // 최종본 생성은 파일 I/O라 트랜잭션 밖에서 한다.
  // 실패해도 결재 자체는 이미 확정이므로 되돌리지 않고, 다시 만들 수 있게 남겨둔다.
  let finalFile = null;
  if (outcome.finalize) {
    try {
      finalFile = await finalizeDocument(doc.id, req.user.id);
      logAudit(req, AUDIT.FINALIZE, { fileId: finalFile.id, sha256: finalFile.sha256 }, doc.id);
    } catch (e) {
      console.error(`[approvals] ${doc.doc_no} 최종본 생성 실패:`, e);
      logAudit(req, AUDIT.FINALIZE, { error: e.message }, doc.id);
    }
  }

  res.json({
    ok: true,
    ...outcome,
    document: getDoc(doc.id),
    line: lineOf(doc.id, doc.round),
    finalFileId: finalFile?.id ?? null,
    finalizeWarning: outcome.finalize && !finalFile
      ? '결재는 완료되었지만 최종본 PDF 생성에 실패했습니다. 관리자에게 알려주세요.'
      : undefined,
  });
});

/** 최종본 재생성 (생성 실패했거나 도장이 잘못 찍힌 경우 관리자용) */
router.post('/:id/refinalize', async (req, res) => {
  const doc = requireRead(getDoc(req.params.id), req.user);
  if (req.user.role !== 'admin') throw new HttpError(403, '관리자만 사용할 수 있습니다.');
  if (doc.status !== 'approved') throw new HttpError(400, '결재 완료된 문서만 다시 만들 수 있습니다.');

  const file = await finalizeDocument(doc.id, req.user.id);
  logAudit(req, AUDIT.FINALIZE, { fileId: file.id, manual: true }, doc.id);
  res.json({ ok: true, fileId: file.id });
});

/** 결재선 저장용 즐겨찾기 — 자주 쓰는 결재선을 개인 설정에 담아둔다 */
router.get('/:id/suggest-line', (req, res) => {
  requireRead(getDoc(req.params.id), req.user);
  // 내가 최근에 올린 문서에서 실제로 썼던 결재선을 그대로 제안한다
  const recent = db
    .prepare(
      `SELECT id FROM documents
        WHERE drafter_id = ? AND status IN ('pending','approved') AND id <> ?
        ORDER BY submitted_at DESC LIMIT 1`,
    )
    .get(req.user.id, Number(req.params.id));
  if (!recent) return res.json({ line: [] });

  const doc = getDoc(recent.id);
  res.json({
    line: lineOf(recent.id, doc.round).map((s) => ({
      approverId: s.approver_id,
      stepNo: s.step_no,
      seq: s.seq,
      kind: s.kind,
      canArbitrate: !!s.can_arbitrate,
      approver_name: s.approver_name,
      approver_rank: s.approver_rank,
      approver_dept: s.approver_dept,
    })),
  });
});

export default router;
