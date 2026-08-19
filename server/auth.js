import crypto from 'node:crypto';
import { db } from './db.js';
import { config } from './config.js';
import { AUDIT, USER_ROLE } from '../shared/constants.mjs';
import { log } from './audit.js';

const COOKIE = 'dhpdf_sid';
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };

// ─────────────────────────────  비밀번호  ─────────────────────────────

export function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(password, salt, SCRYPT.keylen, SCRYPT).toString('hex');
  return { hash, salt };
}

export function verifyPassword(password, storedHash, salt) {
  const { hash } = hashPassword(password, salt);
  const a = Buffer.from(hash, 'hex');
  const b = Buffer.from(storedHash, 'hex');
  // 길이가 다르면 timingSafeEqual이 던지므로 먼저 확인
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// ─────────────────────────────  세션  ─────────────────────────────

/** 세션 ID를 서버 비밀키로 서명해 쿠키 위조를 막는다. */
function sign(sid) {
  return crypto.createHmac('sha256', config.sessionSecret).update(sid).digest('base64url');
}

function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

export function createSession(res, user, req) {
  const sid = crypto.randomBytes(32).toString('base64url');
  const expires = new Date(Date.now() + config.sessionDays * 864e5);
  db.prepare(
    `INSERT INTO sessions (sid, user_id, ip, ua, expires_at) VALUES (?,?,?,?,?)`,
  ).run(sid, user.id, clientIp(req), (req.get('user-agent') || '').slice(0, 300), expires.toISOString());

  res.cookie(COOKIE, `${sid}.${sign(sid)}`, {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.isProd,
    expires,
    path: '/',
  });
  return sid;
}

export function destroySession(req, res) {
  const raw = parseCookies(req.get('cookie'))[COOKIE];
  if (raw) db.prepare(`DELETE FROM sessions WHERE sid = ?`).run(raw.split('.')[0]);
  res.clearCookie(COOKIE, { path: '/' });
}

/**
 * 요청마다 세션을 확인해 req.user를 채운다. 로그인 강제는 하지 않는다.
 * 만료 세션은 그때그때 지운다(별도 정리 작업 불필요).
 */
export function attachUser(req, _res, next) {
  req.user = null;
  const raw = parseCookies(req.get('cookie'))[COOKIE];
  if (!raw) return next();

  const [sid, sig] = raw.split('.');
  if (!sid || !sig) return next();

  // HMAC 비교는 타이밍 공격에 안전하게
  const expected = Buffer.from(sign(sid));
  const given = Buffer.from(sig);
  if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) return next();

  const row = db
    .prepare(
      `SELECT s.expires_at, u.*
         FROM sessions s JOIN users u ON u.id = s.user_id
        WHERE s.sid = ? AND u.active = 1`,
    )
    .get(sid);
  if (!row) return next();

  if (new Date(row.expires_at) < new Date()) {
    db.prepare(`DELETE FROM sessions WHERE sid = ?`).run(sid);
    return next();
  }

  delete row.password_hash;
  delete row.salt;
  delete row.expires_at;
  // 이미지 BLOB은 목록/본문에 실어 보내면 응답이 무거워진다. 별도 엔드포인트로 받는다.
  row.has_sign = !!row.sign_image;
  row.has_stamp = !!row.stamp_image;
  delete row.sign_image;
  delete row.stamp_image;

  req.user = row;
  req.sid = sid;
  next();
}

export function requireLogin(req, res, next) {
  if (!req.user) return res.status(401).json({ error: '로그인이 필요합니다.' });
  next();
}

export function requireAdmin(req, res, next) {
  if (!req.user) return res.status(401).json({ error: '로그인이 필요합니다.' });
  if (req.user.role !== USER_ROLE.ADMIN) {
    return res.status(403).json({ error: '관리자만 사용할 수 있습니다.' });
  }
  next();
}

/**
 * CSRF 방어: 상태를 바꾸는 요청은 반드시 X-Requested-With 헤더를 요구한다.
 * 이 헤더는 <form>이나 <img>로는 붙일 수 없고, 교차 출처 fetch는 프리플라이트에서 막힌다.
 */
export function requireXhr(req, res, next) {
  if (req.method === 'GET' || req.method === 'HEAD') return next();
  if (req.get('x-requested-with') !== 'dhpdf') {
    return res.status(403).json({ error: '잘못된 요청입니다.' });
  }
  next();
}

// ─────────────────────────────  로그인 시도 제한  ─────────────────────────────

const attempts = new Map(); // key(ip:empNo) → { count, until }
const MAX_ATTEMPTS = 5;
const LOCK_MS = 5 * 60 * 1000;

export function loginThrottle(key) {
  const rec = attempts.get(key);
  if (rec && rec.until > Date.now()) {
    const sec = Math.ceil((rec.until - Date.now()) / 1000);
    return `로그인 시도가 너무 많습니다. ${sec}초 후 다시 시도하세요.`;
  }
  return null;
}

export function recordLoginFail(key) {
  const rec = attempts.get(key) ?? { count: 0, until: 0 };
  rec.count += 1;
  if (rec.count >= MAX_ATTEMPTS) {
    rec.until = Date.now() + LOCK_MS;
    rec.count = 0;
  }
  attempts.set(key, rec);
}

export function clearLoginFail(key) {
  attempts.delete(key);
}

// ─────────────────────────────  유틸  ─────────────────────────────

export function clientIp(req) {
  return (req.ip || req.socket?.remoteAddress || '').replace(/^::ffff:/, '');
}

export function logAudit(req, action, detail = {}, docId = null) {
  log({
    docId,
    userId: req.user?.id ?? null,
    action,
    detail,
    ip: clientIp(req),
    ua: (req.get('user-agent') || '').slice(0, 300),
  });
}

export { AUDIT };
