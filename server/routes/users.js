import { Router } from 'express';
import { db } from '../db.js';
import { AUDIT, hashPassword, logAudit, requireAdmin, requireLogin } from '../auth.js';
import { canRead } from '../access.js';
import { decodeImageDataUrl, HttpError } from '../storage.js';
import { USER_ROLE } from '../../shared/constants.mjs';

const router = Router();

const LIST_COLS = `u.id, u.emp_no, u.name, u.dept_id, u.rank_title, u.role, u.email, u.phone,
                   u.active, u.sort_order, d.name AS dept_name,
                   (u.sign_image IS NOT NULL) AS has_sign,
                   (u.stamp_image IS NOT NULL) AS has_stamp`;

// ─────────────────────────────  사용자 목록/관리  ─────────────────────────────

router.get('/users', requireLogin, (req, res) => {
  const includeInactive = req.query.all === '1' && req.user.role === USER_ROLE.ADMIN;
  const rows = db
    .prepare(
      `SELECT ${LIST_COLS} FROM users u LEFT JOIN departments d ON d.id = u.dept_id
        ${includeInactive ? '' : 'WHERE u.active = 1'}
        ORDER BY d.sort_order, d.name, u.sort_order, u.name`,
    )
    .all();
  res.json({ users: rows });
});

router.post('/users', requireAdmin, (req, res) => {
  const empNo = String(req.body?.empNo || '').trim();
  const name = String(req.body?.name || '').trim();
  const password = String(req.body?.password || '');
  if (!empNo || !name) return res.status(400).json({ error: '사번과 이름은 필수입니다.' });
  if (password.length < 8) return res.status(400).json({ error: '비밀번호는 8자 이상이어야 합니다.' });
  if (db.prepare(`SELECT 1 FROM users WHERE emp_no = ?`).get(empNo)) {
    return res.status(409).json({ error: '이미 사용 중인 사번입니다.' });
  }

  const { hash, salt } = hashPassword(password);
  const info = db
    .prepare(
      `INSERT INTO users (emp_no, name, dept_id, rank_title, role, password_hash, salt,
                          must_change_pw, email, phone, sort_order)
       VALUES (?,?,?,?,?,?,?,1,?,?,?)`,
    )
    .run(
      empNo,
      name,
      req.body?.deptId ?? null,
      String(req.body?.rankTitle || ''),
      req.body?.role === USER_ROLE.ADMIN ? USER_ROLE.ADMIN : USER_ROLE.USER,
      hash,
      salt,
      String(req.body?.email || ''),
      String(req.body?.phone || ''),
      Number(req.body?.sortOrder) || 0,
    );
  logAudit(req, AUDIT.USER_CREATE, { id: info.lastInsertRowid, empNo, name });
  res.json({ id: info.lastInsertRowid });
});

router.patch('/users/:id', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const user = db.prepare(`SELECT * FROM users WHERE id = ?`).get(id);
  if (!user) return res.status(404).json({ error: '사용자를 찾을 수 없습니다.' });

  const b = req.body ?? {};
  const active = b.active !== undefined ? (b.active ? 1 : 0) : user.active;
  const role = b.role !== undefined ? (b.role === USER_ROLE.ADMIN ? USER_ROLE.ADMIN : USER_ROLE.USER) : user.role;

  // 마지막 관리자를 잠그거나 강등시키면 아무도 관리할 수 없게 된다
  if ((user.role === USER_ROLE.ADMIN && role !== USER_ROLE.ADMIN) || (user.active && !active)) {
    const admins = db
      .prepare(`SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND active = 1 AND id <> ?`)
      .get(id).n;
    if (user.role === USER_ROLE.ADMIN && admins === 0) {
      return res.status(400).json({ error: '마지막 관리자는 비활성화하거나 권한을 낮출 수 없습니다.' });
    }
  }

  db.prepare(
    `UPDATE users SET name = ?, dept_id = ?, rank_title = ?, role = ?, email = ?, phone = ?,
                      sort_order = ?, active = ? WHERE id = ?`,
  ).run(
    b.name != null ? String(b.name).trim() : user.name,
    b.deptId !== undefined ? b.deptId : user.dept_id,
    b.rankTitle != null ? String(b.rankTitle) : user.rank_title,
    role,
    b.email != null ? String(b.email) : user.email,
    b.phone != null ? String(b.phone) : user.phone,
    b.sortOrder != null ? Number(b.sortOrder) : user.sort_order,
    active,
    id,
  );

  if (b.password) {
    if (String(b.password).length < 8) return res.status(400).json({ error: '비밀번호는 8자 이상이어야 합니다.' });
    const { hash, salt } = hashPassword(String(b.password));
    db.prepare(`UPDATE users SET password_hash = ?, salt = ?, must_change_pw = 1 WHERE id = ?`).run(hash, salt, id);
    db.prepare(`DELETE FROM sessions WHERE user_id = ?`).run(id); // 비번 리셋 시 기존 세션 무효화
  }
  if (!active) db.prepare(`DELETE FROM sessions WHERE user_id = ?`).run(id);

  logAudit(req, AUDIT.USER_UPDATE, { id, fields: Object.keys(b) });
  res.json({ ok: true });
});

// ─────────────────────────────  서명 / 도장 이미지  ─────────────────────────────

const imageRoute = (column) => (req, res) => {
  const row = db.prepare(`SELECT ${column} AS img FROM users WHERE id = ?`).get(Number(req.params.id));
  if (!row?.img) return res.status(404).end();
  res.setHeader('Content-Type', 'image/png');
  res.setHeader('Cache-Control', 'private, max-age=60');
  res.send(row.img);
};

router.get('/users/:id/sign', requireLogin, imageRoute('sign_image'));
router.get('/users/:id/stamp', requireLogin, imageRoute('stamp_image'));

/** 결재 당시 찍힌 도장 사본 — 결재선 패널에서 보여준다 */
router.get('/steps/:id/snapshot', requireLogin, (req, res) => {
  const row = db
    .prepare(
      `SELECT s.sign_snapshot AS img, s.doc_id FROM approval_steps s WHERE s.id = ?`,
    )
    .get(Number(req.params.id));
  if (!row?.img) return res.status(404).end();

  // 그 문서를 볼 수 있는 사람만 도장도 볼 수 있다
  const doc = db.prepare(`SELECT * FROM documents WHERE id = ?`).get(row.doc_id);
  if (!canRead(doc, req.user)) return res.status(403).end();

  res.setHeader('Content-Type', 'image/png');
  res.setHeader('Cache-Control', 'private, max-age=300');
  res.send(row.img);
});

const setMyImage = (column, label) => (req, res) => {
  const buf = decodeImageDataUrl(req.body?.dataUrl, label);
  db.prepare(`UPDATE users SET ${column} = ? WHERE id = ?`).run(buf, req.user.id);
  logAudit(req, AUDIT.USER_UPDATE, { self: true, field: column });
  res.json({ ok: true });
};

router.put('/me/sign', requireLogin, setMyImage('sign_image', '서명'));
router.put('/me/stamp', requireLogin, setMyImage('stamp_image', '도장'));

const clearMyImage = (column) => (req, res) => {
  db.prepare(`UPDATE users SET ${column} = NULL WHERE id = ?`).run(req.user.id);
  res.json({ ok: true });
};

router.delete('/me/sign', requireLogin, clearMyImage('sign_image'));
router.delete('/me/stamp', requireLogin, clearMyImage('stamp_image'));

// ─────────────────────────────  대결(위임)  ─────────────────────────────

router.get('/me/delegations', requireLogin, (req, res) => {
  const mine = db
    .prepare(
      `SELECT g.*, u.name AS delegate_name, u.rank_title AS delegate_rank
         FROM delegations g JOIN users u ON u.id = g.delegate_id
        WHERE g.user_id = ? ORDER BY g.start_date DESC`,
    )
    .all(req.user.id);
  const toMe = db
    .prepare(
      `SELECT g.*, u.name AS owner_name, u.rank_title AS owner_rank
         FROM delegations g JOIN users u ON u.id = g.user_id
        WHERE g.delegate_id = ? ORDER BY g.start_date DESC`,
    )
    .all(req.user.id);
  res.json({ mine, toMe });
});

router.post('/me/delegations', requireLogin, (req, res) => {
  const delegateId = Number(req.body?.delegateId);
  const start = String(req.body?.startDate || '');
  const end = String(req.body?.endDate || '');

  if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end)) {
    throw new HttpError(400, '날짜는 YYYY-MM-DD 형식이어야 합니다.');
  }
  if (end < start) throw new HttpError(400, '종료일이 시작일보다 빠릅니다.');
  if (delegateId === req.user.id) throw new HttpError(400, '자기 자신에게는 위임할 수 없습니다.');
  if (!db.prepare(`SELECT 1 FROM users WHERE id = ? AND active = 1`).get(delegateId)) {
    throw new HttpError(400, '위임받을 사람을 찾을 수 없습니다.');
  }

  const info = db
    .prepare(`INSERT INTO delegations (user_id, delegate_id, start_date, end_date, reason) VALUES (?,?,?,?,?)`)
    .run(req.user.id, delegateId, start, end, String(req.body?.reason || ''));
  res.json({ id: info.lastInsertRowid });
});

router.delete('/me/delegations/:id', requireLogin, (req, res) => {
  db.prepare(`DELETE FROM delegations WHERE id = ? AND user_id = ?`).run(Number(req.params.id), req.user.id);
  res.json({ ok: true });
});

export default router;
