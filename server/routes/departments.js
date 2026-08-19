import { Router } from 'express';
import { db } from '../db.js';
import { AUDIT, logAudit, requireAdmin, requireLogin } from '../auth.js';

const router = Router();

/** 부서 목록을 트리로 (결재선 선택 UI가 트리를 그대로 쓴다) */
router.get('/', requireLogin, (_req, res) => {
  const rows = db
    .prepare(
      `SELECT d.*, (SELECT COUNT(*) FROM users u WHERE u.dept_id = d.id AND u.active = 1) AS user_count
         FROM departments d ORDER BY d.sort_order, d.name`,
    )
    .all();

  const byId = new Map(rows.map((r) => [r.id, { ...r, children: [] }]));
  const roots = [];
  for (const node of byId.values()) {
    const parent = node.parent_id != null ? byId.get(node.parent_id) : null;
    (parent ? parent.children : roots).push(node);
  }
  res.json({ tree: roots, flat: rows });
});

router.post('/', requireAdmin, (req, res) => {
  const name = String(req.body?.name || '').trim();
  if (!name) return res.status(400).json({ error: '부서명을 입력하세요.' });

  const parentId = req.body?.parentId ?? null;
  if (parentId != null && !db.prepare(`SELECT 1 FROM departments WHERE id = ?`).get(parentId)) {
    return res.status(400).json({ error: '상위 부서를 찾을 수 없습니다.' });
  }

  const info = db
    .prepare(`INSERT INTO departments (name, parent_id, sort_order) VALUES (?,?,?)`)
    .run(name, parentId, Number(req.body?.sortOrder) || 0);
  logAudit(req, AUDIT.DEPT_UPDATE, { op: 'create', id: info.lastInsertRowid, name });
  res.json({ id: info.lastInsertRowid });
});

router.patch('/:id', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const dept = db.prepare(`SELECT * FROM departments WHERE id = ?`).get(id);
  if (!dept) return res.status(404).json({ error: '부서를 찾을 수 없습니다.' });

  const name = req.body?.name != null ? String(req.body.name).trim() : dept.name;
  if (!name) return res.status(400).json({ error: '부서명을 입력하세요.' });

  let parentId = req.body?.parentId !== undefined ? req.body.parentId : dept.parent_id;
  if (parentId != null) {
    if (Number(parentId) === id) return res.status(400).json({ error: '자기 자신을 상위 부서로 지정할 수 없습니다.' });
    if (isDescendant(Number(parentId), id)) {
      return res.status(400).json({ error: '하위 부서를 상위 부서로 지정할 수 없습니다.' });
    }
  }

  db.prepare(`UPDATE departments SET name = ?, parent_id = ?, sort_order = ? WHERE id = ?`).run(
    name,
    parentId,
    req.body?.sortOrder != null ? Number(req.body.sortOrder) : dept.sort_order,
    id,
  );
  logAudit(req, AUDIT.DEPT_UPDATE, { op: 'update', id, name });
  res.json({ ok: true });
});

router.delete('/:id', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const users = db.prepare(`SELECT COUNT(*) AS n FROM users WHERE dept_id = ?`).get(id).n;
  if (users > 0) return res.status(400).json({ error: `소속 직원 ${users}명이 있어 삭제할 수 없습니다.` });

  const children = db.prepare(`SELECT COUNT(*) AS n FROM departments WHERE parent_id = ?`).get(id).n;
  if (children > 0) return res.status(400).json({ error: '하위 부서를 먼저 정리하세요.' });

  db.prepare(`DELETE FROM departments WHERE id = ?`).run(id);
  logAudit(req, AUDIT.DEPT_UPDATE, { op: 'delete', id });
  res.json({ ok: true });
});

/** candidate가 ancestor의 자손인지 (부서 트리에 순환이 생기는 것을 막는다) */
function isDescendant(candidate, ancestor) {
  const seen = new Set();
  let cur = candidate;
  while (cur != null && !seen.has(cur)) {
    if (cur === ancestor) return true;
    seen.add(cur);
    cur = db.prepare(`SELECT parent_id FROM departments WHERE id = ?`).get(cur)?.parent_id ?? null;
  }
  return false;
}

export default router;
