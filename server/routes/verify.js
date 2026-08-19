/**
 * 위변조 검증 — 로그인 없이 쓸 수 있는 공개 엔드포인트.
 *
 * 최종본 PDF의 SHA-256 을 doc_files 에 저장해 두었으므로, 누가 보내 준 PDF가
 * 우리 시스템이 발행한 그 문서 그대로인지 해시만 비교하면 확인할 수 있다.
 * 1바이트만 달라도 해시가 완전히 달라진다.
 */
import { Router } from 'express';
import { db } from '../db.js';
import { HttpError, assertPdf, sha256 } from '../storage.js';
import { DOC_STATUS_LABEL } from '../../shared/constants.mjs';

const router = Router();

router.post('/', (req, res) => {
  if (!Buffer.isBuffer(req.body) || !req.body.length) {
    throw new HttpError(400, 'PDF 파일을 Content-Type: application/pdf 로 보내주세요.');
  }
  assertPdf(req.body);

  const hash = sha256(req.body);
  const file = db
    .prepare(
      `SELECT f.id, f.kind, f.orig_name, f.created_at, f.page_count, f.size,
              d.id AS doc_id, d.doc_no, d.title, d.status, d.round, d.closed_at,
              u.name AS drafter_name, u.rank_title AS drafter_rank, dp.name AS dept_name
         FROM doc_files f
         JOIN documents d ON d.id = f.doc_id
         JOIN users u ON u.id = d.drafter_id
         LEFT JOIN departments dp ON dp.id = d.dept_id
        WHERE f.sha256 = ?
        ORDER BY f.kind = 'final' DESC, f.created_at DESC
        LIMIT 1`,
    )
    .get(hash);

  if (!file) {
    return res.json({
      valid: false,
      sha256: hash,
      message:
        '이 시스템에서 발행한 문서와 일치하지 않습니다. 파일이 수정되었거나, 원래 다른 곳에서 만든 문서일 수 있습니다.',
    });
  }

  // 결재선은 "누가 승인했는지"가 검증의 핵심이므로 함께 보여준다
  const line = db
    .prepare(
      `SELECT s.step_no, s.kind, s.status, s.acted_at,
              u.name AS approver_name, u.rank_title AS approver_rank,
              a.name AS acted_by_name
         FROM approval_steps s
         JOIN users u ON u.id = s.approver_id
         LEFT JOIN users a ON a.id = s.acted_by
        WHERE s.doc_id = ? AND s.round = ? AND s.kind IN ('approve','agree')
        ORDER BY s.step_no, s.seq`,
    )
    .all(file.doc_id, file.round);

  res.json({
    valid: true,
    sha256: hash,
    isFinal: file.kind === 'final',
    message:
      file.kind === 'final'
        ? '정상 — 결재 완료된 원본 그대로입니다.'
        : '이 파일은 결재 완료본이 아니라 업로드된 원본과 일치합니다.',
    document: {
      doc_no: file.doc_no,
      title: file.title,
      status: file.status,
      statusLabel: DOC_STATUS_LABEL[file.status] ?? file.status,
      drafter: `${file.drafter_name}${file.drafter_rank ? ` ${file.drafter_rank}` : ''}`,
      dept: file.dept_name,
      closed_at: file.closed_at,
      issued_at: file.created_at,
      pages: file.page_count,
    },
    line: line.map((s) => ({
      step: s.step_no,
      name: s.approver_name,
      rank: s.approver_rank,
      status: s.status,
      actedAt: s.acted_at,
      onBehalfOf: s.acted_by_name && s.acted_by_name !== s.approver_name ? s.acted_by_name : null,
    })),
  });
});

export default router;
