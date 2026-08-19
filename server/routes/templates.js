import { Router } from 'express';
import { db } from '../db.js';
import { AUDIT, logAudit, requireAdmin, requireLogin } from '../auth.js';
import { HttpError, getFile, savePdf, sendPdf } from '../storage.js';
import { FILE_KIND } from '../../shared/constants.mjs';

const router = Router();

/** 기안 화면의 양식 선택 목록 */
router.get('/', requireLogin, (req, res) => {
  const all = req.query.all === '1' && req.user.role === 'admin';
  const rows = db
    .prepare(
      `SELECT t.*, f.orig_name AS file_name, f.page_count
         FROM templates t LEFT JOIN doc_files f ON f.id = t.file_id
        ${all ? '' : 'WHERE t.active = 1'}
        ORDER BY t.sort_order, t.category, t.name`,
    )
    .all()
    .map(({ default_line_json, ...rest }) => ({ ...rest, defaultLine: safeParse(default_line_json) }));
  res.json({ templates: rows });
});

router.post('/', requireAdmin, (req, res) => {
  const name = String(req.body?.name || '').trim();
  if (!name) throw new HttpError(400, '양식 이름을 입력하세요.');

  const info = db
    .prepare(
      `INSERT INTO templates (name, category, description, default_line_json, sort_order)
       VALUES (?,?,?,?,?)`,
    )
    .run(
      name,
      String(req.body?.category || '일반'),
      String(req.body?.description || ''),
      JSON.stringify(normalizeLine(req.body?.defaultLine)),
      Number(req.body?.sortOrder) || 0,
    );
  logAudit(req, AUDIT.TEMPLATE_UPDATE, { op: 'create', id: info.lastInsertRowid, name });
  res.json({ id: info.lastInsertRowid });
});

router.patch('/:id', requireAdmin, (req, res) => {
  const tpl = db.prepare(`SELECT * FROM templates WHERE id = ?`).get(Number(req.params.id));
  if (!tpl) throw new HttpError(404, '양식을 찾을 수 없습니다.');
  const b = req.body ?? {};

  db.prepare(
    `UPDATE templates SET name=?, category=?, description=?, default_line_json=?, active=?, sort_order=?
      WHERE id = ?`,
  ).run(
    b.name != null ? String(b.name).trim() || tpl.name : tpl.name,
    b.category != null ? String(b.category) : tpl.category,
    b.description != null ? String(b.description) : tpl.description,
    b.defaultLine !== undefined ? JSON.stringify(normalizeLine(b.defaultLine)) : tpl.default_line_json,
    b.active !== undefined ? (b.active ? 1 : 0) : tpl.active,
    b.sortOrder != null ? Number(b.sortOrder) : tpl.sort_order,
    tpl.id,
  );
  logAudit(req, AUDIT.TEMPLATE_UPDATE, { op: 'update', id: tpl.id });
  res.json({ ok: true });
});

/** 양식 PDF 업로드 (raw application/pdf) */
router.post('/:id/file', requireAdmin, async (req, res) => {
  const tpl = db.prepare(`SELECT * FROM templates WHERE id = ?`).get(Number(req.params.id));
  if (!tpl) throw new HttpError(404, '양식을 찾을 수 없습니다.');
  if (!Buffer.isBuffer(req.body) || !req.body.length) {
    throw new HttpError(400, 'PDF 본문이 비어 있습니다.');
  }

  // 템플릿 PDF는 어떤 문서에도 속하지 않으므로 doc_id 는 NULL
  const file = await savePdf({
    docId: null,
    kind: FILE_KIND.ORIGINAL,
    buf: req.body,
    origName: decodeURIComponent(String(req.query.name || `${tpl.name}.pdf`)),
    userId: req.user.id,
  });

  db.prepare(`UPDATE templates SET file_id = ? WHERE id = ?`).run(file.id, tpl.id);
  logAudit(req, AUDIT.TEMPLATE_UPDATE, { op: 'file', id: tpl.id, fileId: file.id });
  res.json({ fileId: file.id, pageCount: file.page_count });
});

/** 양식 미리보기 */
router.get('/:id/file', requireLogin, (req, res) => {
  const tpl = db.prepare(`SELECT file_id FROM templates WHERE id = ?`).get(Number(req.params.id));
  const file = tpl?.file_id ? getFile(tpl.file_id) : null;
  if (!file) throw new HttpError(404, '양식 파일이 없습니다.');
  sendPdf(res, file, { inline: true });
});

router.delete('/:id', requireAdmin, (req, res) => {
  // 이미 이 양식으로 기안된 문서가 있으면 지우지 않고 숨기기만 한다
  const used = db.prepare(`SELECT COUNT(*) AS n FROM documents WHERE template_id = ?`).get(Number(req.params.id)).n;
  if (used > 0) {
    db.prepare(`UPDATE templates SET active = 0 WHERE id = ?`).run(Number(req.params.id));
    return res.json({ ok: true, hidden: true, message: `${used}건이 이 양식으로 기안되어 비활성 처리했습니다.` });
  }
  db.prepare(`DELETE FROM templates WHERE id = ?`).run(Number(req.params.id));
  logAudit(req, AUDIT.TEMPLATE_UPDATE, { op: 'delete', id: Number(req.params.id) });
  res.json({ ok: true });
});

function normalizeLine(line) {
  if (!Array.isArray(line)) return [];
  return line
    .map((i, idx) => ({
      approverId: Number(i?.approverId),
      stepNo: Number(i?.stepNo) || idx + 1,
      seq: Number(i?.seq) || 0,
      kind: ['approve', 'agree', 'refer'].includes(i?.kind) ? i.kind : 'approve',
      canArbitrate: !!i?.canArbitrate,
    }))
    .filter((i) => Number.isInteger(i.approverId) && i.approverId > 0);
}

const safeParse = (j) => {
  try {
    return JSON.parse(j || '[]');
  } catch {
    return [];
  }
};

export default router;
