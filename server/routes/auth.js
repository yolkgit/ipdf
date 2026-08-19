import { Router } from 'express';
import { db } from '../db.js';
import {
  AUDIT,
  clearLoginFail,
  clientIp,
  createSession,
  destroySession,
  hashPassword,
  logAudit,
  loginThrottle,
  recordLoginFail,
  requireLogin,
  verifyPassword,
} from '../auth.js';

const router = Router();

router.post('/login', (req, res) => {
  const empNo = String(req.body?.empNo || '').trim();
  const password = String(req.body?.password || '');
  if (!empNo || !password) return res.status(400).json({ error: '사번과 비밀번호를 입력하세요.' });

  const key = `${clientIp(req)}:${empNo}`;
  const locked = loginThrottle(key);
  if (locked) return res.status(429).json({ error: locked });

  const user = db.prepare(`SELECT * FROM users WHERE emp_no = ?`).get(empNo);

  // 계정이 없어도 있는 것처럼 같은 시간이 걸리게 해 사번 존재 여부가 새지 않게 한다
  const ok = user && user.active && verifyPassword(password, user.password_hash, user.salt);
  if (!ok) {
    if (!user) hashPassword(password, 'dummy-salt-for-timing');
    recordLoginFail(key);
    logAudit(req, AUDIT.LOGIN_FAIL, { empNo });
    return res.status(401).json({ error: '사번 또는 비밀번호가 올바르지 않습니다.' });
  }

  clearLoginFail(key);
  createSession(res, user, req);
  req.user = user;
  logAudit(req, AUDIT.LOGIN, { empNo });

  res.json({ user: publicUser(user), mustChangePassword: !!user.must_change_pw });
});

router.post('/logout', (req, res) => {
  if (req.user) logAudit(req, AUDIT.LOGOUT, {});
  destroySession(req, res);
  res.json({ ok: true });
});

router.get('/me', (req, res) => {
  if (!req.user) return res.json({ user: null });
  res.json({ user: req.user, mustChangePassword: !!req.user.must_change_pw });
});

router.post('/password', requireLogin, (req, res) => {
  const current = String(req.body?.current || '');
  const next = String(req.body?.next || '');
  if (next.length < 8) return res.status(400).json({ error: '새 비밀번호는 8자 이상이어야 합니다.' });

  const row = db.prepare(`SELECT password_hash, salt FROM users WHERE id = ?`).get(req.user.id);
  if (!verifyPassword(current, row.password_hash, row.salt)) {
    return res.status(400).json({ error: '현재 비밀번호가 올바르지 않습니다.' });
  }

  const { hash, salt } = hashPassword(next);
  db.prepare(`UPDATE users SET password_hash = ?, salt = ?, must_change_pw = 0 WHERE id = ?`).run(
    hash,
    salt,
    req.user.id,
  );
  // 비밀번호를 바꿨으면 다른 기기의 세션은 끊는다
  db.prepare(`DELETE FROM sessions WHERE user_id = ? AND sid <> ?`).run(req.user.id, req.sid ?? '');
  res.json({ ok: true });
});

function publicUser(u) {
  return {
    id: u.id,
    emp_no: u.emp_no,
    name: u.name,
    dept_id: u.dept_id,
    rank_title: u.rank_title,
    role: u.role,
    has_sign: !!u.sign_image,
    has_stamp: !!u.stamp_image,
  };
}

export default router;
