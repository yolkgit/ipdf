import { Router } from 'express';
import { db, tx } from '../db.js';
import { AUDIT, logAudit, requireLogin } from '../auth.js';
import { canAnnotate, getDoc, requireRead } from '../access.js';
import { HttpError, originalFileOf } from '../storage.js';
import { ANNOT, MAX_IMAGE_BYTES } from '../../shared/constants.mjs';

const router = Router();
router.use(requireLogin);

const TYPES = new Set(Object.values(ANNOT));
const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);

router.get('/:id/annotations', (req, res) => {
  const doc = requireRead(getDoc(req.params.id), req.user);
  const file = originalFileOf(doc.id);
  if (!file) return res.json({ annotations: [], fileId: null });

  const rows = db
    .prepare(
      `SELECT a.*, u.name AS author_name
         FROM annotations a JOIN users u ON u.id = a.author_id
        WHERE a.doc_id = ? AND a.file_id = ?
        ORDER BY a.page, a.z, a.id`,
    )
    .all(doc.id, file.id)
    .map(({ data_json, ...rest }) => ({ ...rest, data: safeParse(data_json) }));

  res.json({ annotations: rows, fileId: file.id, pageCount: file.page_count });
});

/**
 * 주석 전체 교체.
 * 부분 갱신(PATCH) 대신 통째로 덮어쓰는 편이 편집기 상태와 어긋날 일이 없다.
 * 단, 내가 지울 수 없는 것(locked, 남이 단 주석)은 서버가 지켜 준다.
 */
router.put('/:id/annotations', (req, res) => {
  const doc = requireRead(getDoc(req.params.id), req.user);
  if (!canAnnotate(doc, req.user)) {
    throw new HttpError(403, '지금은 이 문서에 표시를 남길 수 없습니다.');
  }

  const file = originalFileOf(doc.id);
  if (!file) throw new HttpError(400, 'PDF를 먼저 첨부하세요.');

  const incoming = Array.isArray(req.body?.annotations) ? req.body.annotations : null;
  if (!incoming) throw new HttpError(400, 'annotations 배열이 필요합니다.');
  if (incoming.length > 2000) throw new HttpError(400, '주석이 너무 많습니다. (최대 2000개)');

  const clean = incoming.map((a, i) => {
    if (!TYPES.has(a?.type)) throw new HttpError(400, `${i + 1}번째 주석의 종류(${a?.type})를 알 수 없습니다.`);

    const page = Math.trunc(num(a.page, 1));
    if (page < 1 || page > file.page_count) {
      throw new HttpError(400, `${i + 1}번째 주석의 페이지 번호가 범위를 벗어났습니다.`);
    }

    const data = a.data && typeof a.data === 'object' ? a.data : {};
    const json = JSON.stringify(data);
    // data_json 안에 이미지 base64가 통째로 들어오는 경우가 있어 상한을 둔다
    if (json.length > MAX_IMAGE_BYTES * 1.4) {
      throw new HttpError(413, `${i + 1}번째 주석의 내용이 너무 큽니다.`);
    }

    return {
      id: Number.isInteger(a.id) && a.id > 0 ? a.id : null,
      page,
      type: a.type,
      x: num(a.x), y: num(a.y), w: num(a.w), h: num(a.h),
      rotation: num(a.rotation),
      z: Math.trunc(num(a.z, i)),
      json,
    };
  });

  const existing = db
    .prepare(`SELECT id, author_id, locked FROM annotations WHERE doc_id = ? AND file_id = ?`)
    .all(doc.id, file.id);
  const byId = new Map(existing.map((r) => [r.id, r]));
  const keptIds = new Set(clean.map((c) => c.id).filter(Boolean));
  const isAdmin = req.user.role === 'admin';

  // 남의 주석이나 잠긴 주석(결재 도장 등)은 사라지지 않도록 되살린다
  const protectedIds = existing
    .filter((r) => (r.locked || r.author_id !== req.user.id) && !isAdmin)
    .map((r) => r.id);

  tx(() => {
    const toDelete = existing
      .filter((r) => !keptIds.has(r.id) && !protectedIds.includes(r.id))
      .map((r) => r.id);
    if (toDelete.length) {
      db.prepare(
        `DELETE FROM annotations WHERE id IN (${toDelete.map(() => '?').join(',')})`,
      ).run(...toDelete);
    }

    const insert = db.prepare(
      `INSERT INTO annotations (doc_id, file_id, page, type, x, y, w, h, rotation, z, data_json, author_id)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    );
    const update = db.prepare(
      `UPDATE annotations SET page=?, type=?, x=?, y=?, w=?, h=?, rotation=?, z=?, data_json=?,
                              updated_at=datetime('now','localtime')
        WHERE id = ?`,
    );

    for (const c of clean) {
      const prev = c.id ? byId.get(c.id) : null;
      if (prev) {
        // 남의 것 / 잠긴 것은 수정도 막는다
        if (!isAdmin && (prev.locked || prev.author_id !== req.user.id)) continue;
        update.run(c.page, c.type, c.x, c.y, c.w, c.h, c.rotation, c.z, c.json, c.id);
      } else {
        insert.run(doc.id, file.id, c.page, c.type, c.x, c.y, c.w, c.h, c.rotation, c.z, c.json, req.user.id);
      }
    }
  })();

  logAudit(req, AUDIT.ANNOT_SAVE, { count: clean.length }, doc.id);

  const rows = db
    .prepare(
      `SELECT a.*, u.name AS author_name FROM annotations a JOIN users u ON u.id = a.author_id
        WHERE a.doc_id = ? AND a.file_id = ? ORDER BY a.page, a.z, a.id`,
    )
    .all(doc.id, file.id)
    .map(({ data_json, ...rest }) => ({ ...rest, data: safeParse(data_json) }));

  res.json({ annotations: rows });
});

function safeParse(json) {
  try {
    return JSON.parse(json || '{}');
  } catch {
    return {};
  }
}

export default router;
